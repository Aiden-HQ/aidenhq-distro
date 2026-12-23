#!/bin/sh
# core/install.sh: the new-core installer's bootstrap (POSIX sh). release-core.yml bakes DEFAULT_RELEASE, RELEASE_SHA256 and
# RELEASE_COMMIT into the copy it publishes (.github/core/tag.ts bake). It decides nothing about AidenHQ itself: it checks the
# host, fetches the release's manifest and the updater binary for this CPU, verifies both by sha256 BEFORE running anything it
# fetched, installs the updater and hands over to `aidenhq-updater install`, which does the rest. A legacy install is first moved
# onto the new core through its cutover release (`aidenhq-updater cutover`), and a host below a stop is taken through every stop.
# get.aidenhq.ai serves the stable channel's newest release's baked copy (web/worker.js); each release's own asset URL serves its own.
#   --exposure <mode>      auto (default), local, public or tailscale  AIDENHQ_EXPOSURE
#   --no-tailscale         leave Tailscale out
#   --one-click            fail instead of falling back to local; needs --setup-token-hash AIDENHQ_ONE_CLICK=1
#   --setup-token-hash <h> sha256 hex of the setup token the caller holds                 AIDENHQ_SETUP_TOKEN_HASH
#   --dry-run              check the host and the release, change nothing
#   --non-interactive      never ask (the installer never asks; accepted for the callers that pass it)
#   --verbose              show the updater's own detail
#   --uninstall            stop AidenHQ and remove its service; its data, secrets and master key are kept
#   --link                 print a new one-time setup link
#   --reset <email>        end that owner's sessions and lift a lockout; prints a recovery link
#   --release <name>       a release other than the baked one (its manifest is then checked against the file at its tag only by the updater)
#   --release-file <file>  the manifest file (AIDENHQ_RELEASE_FILE)
#   AIDENHQ_TELEMETRY=off, DO_NOT_TRACK=1  opt out of product telemetry; passed to the updater (and into the Mac VM)
# Secrets (OPENROUTER_KEY, TS_AUTHKEY) are passed through root-only files under /run that are deleted afterwards, never argv.
set -eu

DEFAULT_RELEASE=core-unreleased
RELEASE_SHA256=""
RELEASE_COMMIT=""

REPO="${AIDENHQ_DISTRO_REPO:-Aiden-HQ/aidenhq-distro}"
BIN_DIR="${BIN_DIR:-/usr/local/lib/aidenhq}"
BIN="${BIN:-$BIN_DIR/aidenhq-updater}"
MIN_RAM_KB=$((6 * 1024 * 1024))
MIN_DISK_KB=$((60 * 1024 * 1024))

say() { printf '    %s\n' "$*"; }
die() { printf 'error: %s\n' "$*" >&2; exit 1; }
have() { command -v "$1" >/dev/null 2>&1; }

EXPOSURE="${AIDENHQ_EXPOSURE:-auto}" NO_TS="${AIDENHQ_NO_TAILSCALE:-0}"
ONE_CLICK="${AIDENHQ_ONE_CLICK:-0}" TOKEN_HASH="${AIDENHQ_SETUP_TOKEN_HASH:-}" DRY=0 VERBOSE="${AIDENHQ_VERBOSE:-0}"
ACTION=install RESET_EMAIL="" RELEASE="" RELEASE_FILE="${AIDENHQ_RELEASE_FILE:-}"
WORK=""

parse_args() {
  while [ $# -gt 0 ]; do
    case "$1" in
      --exposure) EXPOSURE="${2:?--exposure needs a mode}"; shift ;;
      --no-tailscale) NO_TS=1 ;;
      --one-click) ONE_CLICK=1 ;;
      --setup-token-hash) TOKEN_HASH="${2:?--setup-token-hash needs a value}"; shift ;;
      --dry-run) DRY=1 ;;
      --non-interactive) : ;;
      --verbose) VERBOSE=1 ;;
      --uninstall) ACTION=uninstall ;;
      --link) ACTION="link" ;;
      --reset) ACTION=reset; RESET_EMAIL="${2:?--reset needs an email}"; shift ;;
      --release) RELEASE="${2:?--release needs a name}"; shift ;;
      --release-file) RELEASE_FILE="${2:?--release-file needs a file}"; shift ;;
      -h | --help) sed -n '2,/^set -eu/p' "$0" | sed '$d' | sed 's/^# \{0,1\}//'; exit 0 ;;
      *) die "unknown option $1 (see --help)" ;;
    esac
    shift
  done
  case "$EXPOSURE" in auto | local | public | tailscale) ;; *) die "--exposure is auto, local, public or tailscale" ;; esac
  if [ "$ONE_CLICK" = 1 ]; then
    case "$TOKEN_HASH" in *[!0-9a-f]* | "") die "--one-click needs --setup-token-hash <64 hex characters>" ;; esac
    [ ${#TOKEN_HASH} = 64 ] || die "--one-click needs --setup-token-hash <64 hex characters>"
  fi
}

sha256_of() { # file: its sha256 hex
  if have sha256sum; then sha256sum "$1" | cut -d' ' -f1; else shasum -a 256 "$1" | cut -d' ' -f1; fi
}

# https only.
fetch() { # url dest
  case "$1" in https://*) ;; *) die "refusing to fetch $1: https only" ;; esac
  curl -fsSL --retry 3 --retry-delay 2 -o "$2" "$1" || die "could not download $1"
}

detect_arch() {
  case "$(uname -m)" in
    x86_64 | amd64) ARCH=amd64 ;;
    aarch64 | arm64) ARCH=arm64 ;;
    *) die "$(uname -m) is not supported: AidenHQ runs on amd64 and arm64" ;;
  esac
}

# AidenHQ's own Docker usage in whole GB (docker system df: images, containers, volumes, build cache); 0 without Docker.
# Never fails and never asks: a cold or unreadable Docker just adds nothing.
installed_gb() {
  have docker || { echo 0; return 0; }
  # A non-root shell outside the docker group can read it only through passwordless sudo; -n never prompts, and failing both
  # contributes 0.
  docker_df=$(docker system df --format '{{.Size}}' 2>/dev/null) || docker_df=$(sudo -n docker system df --format '{{.Size}}' 2>/dev/null) || docker_df=""
  printf '%s\n' "$docker_df" | awk '
    { v = $1 + 0; u = $1; sub(/^[0-9.]+/, "", u)
      if (u == "TB") v *= 1000; else if (u == "MB") v /= 1000; else if (u == "kB" || u == "KB") v /= 1000000; else if (u == "B") v = 0
      t += v }
    END { print int(t) }'
}

# Everything the host must be, checked before anything changes; every problem is listed, not just the first.
check_host() {
  refusals=""
  refuse() { refusals="${refusals}    - $*
"; }
  [ "$(uname -s)" = Linux ] || refuse "this is $(uname -s), not Linux"
  [ -d "${SYSTEMD_DIR:-/run/systemd/system}" ] || refuse "this host does not run systemd (the updater is a systemd unit)"
  have "${APT_GET:-apt-get}" || refuse "this is not an apt-based system (Ubuntu 24.04 or 26.04, or Debian 13, is supported)"
  osr="${OS_RELEASE:-/etc/os-release}"
  if [ -r "$osr" ]; then
    # shellcheck disable=SC1090
    codename=$(. "$osr" && printf '%s' "${UBUNTU_CODENAME:-${VERSION_CODENAME:-}}")
    case "$codename" in
      noble | resolute | trixie) ;;
      *) refuse "'${codename:-unknown}' is not supported: use Ubuntu 24.04 (noble), Ubuntu 26.04 (resolute) or Debian 13 (trixie)" ;;
    esac
  fi
  ram=$(awk '/^MemTotal:/ { print $2 }' "${MEMINFO:-/proc/meminfo}" 2>/dev/null || echo 0)
  [ "${ram:-0}" -ge "$MIN_RAM_KB" ] || refuse "less than 6 GB of RAM ($((${ram:-0} / 1024)) MB)"
  disk=$(df -Pk /var/lib 2>/dev/null | awk 'NR == 2 { print $4 }' || echo 0)
  disk=${disk:-0}
  DISK_SHORT=""
  if [ -e "$BIN" ]; then
    # A rerun: the minimum is for the install, and what this host already holds in Docker is part of it (installed_gb). Docker
    # missing, cold or unreadable contributes 0, so the check falls back to the raw free space and never fails on it.
    used_gb=$(installed_gb)
    used_kb=$((used_gb * 1024 * 1024))
    [ $((disk + used_kb)) -ge "$MIN_DISK_KB" ] || refuse "less than 60 GB free on /var/lib ($((disk / 1024 / 1024)) GB free, $((used_kb / 1024 / 1024)) GB already installed)"
  elif [ "$disk" -lt "$MIN_DISK_KB" ]; then
    # A legacy install this run moves onto the core counts like an installed core: its Docker usage is part of the install. Whether
    # the run moves it is known only once the release is read (plan_move): until then the shortfall is held, never waived.
    used_gb=0; [ -z "$(legacy_root)" ] || used_gb=$(installed_gb)
    used_kb=$((used_gb * 1024 * 1024))
    if [ "$used_kb" -gt 0 ] && [ $((disk + used_kb)) -ge "$MIN_DISK_KB" ]; then
      DISK_SHORT="less than 60 GB free on /var/lib ($((disk / 1024 / 1024)) GB)"
    else
      refuse "less than 60 GB free on /var/lib ($((disk / 1024 / 1024)) GB)"
    fi
  fi
  have curl || refuse "curl is missing"
  if [ -n "$refusals" ]; then
    printf 'error: this machine cannot run AidenHQ:\n%s' "$refusals" >&2
    exit 1
  fi
}

as_root() { if [ "$(id -u)" = 0 ]; then "$@"; else sudo "$@"; fi; }

# The manifest: fetched (or the given file), then its sha256 compared with the baked one BEFORE anything is read from it.
get_release() {
  NAME="${RELEASE:-$DEFAULT_RELEASE}"
  case "$NAME" in core-[0-9]*) ;; *) die "'$NAME' is not a core release (this installer is baked by release-core.yml)" ;; esac
  if [ -n "$RELEASE_FILE" ]; then
    cp "$RELEASE_FILE" "$WORK/$NAME.json"
  else
    fetch "https://github.com/$REPO/releases/download/$NAME/$NAME.json" "$WORK/$NAME.json"
  fi
  want="$RELEASE_SHA256"
  if [ -n "$RELEASE" ] && [ "$RELEASE" != "$DEFAULT_RELEASE" ]; then want=""; fi
  if [ -n "$want" ]; then
    got=$(sha256_of "$WORK/$NAME.json")
    [ "$got" = "$want" ] || die "the release file's sha256 is $got, not the $want this installer was built with: refusing to use it"
  else
    say "note: $NAME is not the release this installer was baked for; the updater verifies it against the file at its tag before installing"
  fi
  # The updater's digest for this CPU, from the manifest's own line (the file is cut with one key per line).
  UPDATER_SHA=$(sed -n "s/^[[:space:]]*\"linux-$ARCH\": \"sha256:\([0-9a-f]\{64\}\)\".*/\1/p" "$WORK/$NAME.json" | head -n 1)
  [ -n "$UPDATER_SHA" ] || die "$NAME.json names no updater binary for linux-$ARCH"
}

# The core updater's own directory: its state file, its lock and the cutover's journal.
STATE_FILE="${CORE_STATE:-/var/lib/aidenhq/updater/state.json}"
STATE_DIR=$(dirname "$STATE_FILE")
CORE_NAME_RE='^core-[0-9]\{4\}\.[0-9]\{1,2\}\.[0-9]\{1,2\}\(\.[0-9]\{1,\}\)\{0,1\}$'
is_core_name() { printf '%s\n' "$1" | grep -q "$CORE_NAME_RE"; }
# A root-only file's text. A dry run never prompts: it reads with `sudo -n`, and returns 1 when it could not.
root_cat() { # file
  if [ "$DRY" = 1 ] && [ "$(id -u)" != 0 ]; then cat "$1" 2>/dev/null || sudo -n cat "$1" 2>/dev/null; else as_root cat "$1" 2>/dev/null; fi
}
root_test() { # test-args...
  if [ "$DRY" = 1 ] && [ "$(id -u)" != 0 ]; then test "$@" 2>/dev/null || sudo -n test "$@" 2>/dev/null; else as_root test "$@"; fi
}

# A legacy install (its instance repo and checkout under a user's home) has reached no core release, so a release that declares a
# checkpoint (`min_from`, the manifest's own field) is out of its reach: it moves onto the new core first, through the cutover
# release that imports exactly what it runs, and this installer performs that move itself. Once the core's state file exists this
# host is a core host: the updater's own min_from rule governs it.
legacy_root() {
  ! root_test -e "$STATE_FILE" || return 0
  # Read as root: the legacy owner's home is often closed to the user running this installer (drwxr-x---).
  for h in ${LEGACY_HOMES:-/home/* /root}; do
    # Legacy's kernel unit is the sign of the install, wherever its checkout is (ops/setup.sh records a custom one in aidenhq-checkout.env).
    root_test -f "$h/.config/systemd/user/aidenhq-kernel.service" || continue
    dir=$(root_cat "$h/.config/aidenhq-checkout.env" | sed -n 's/^AIDENHQ_DIR=//p' | head -n 1)
    dir="${dir:-$h/aidenhq}"
    # The unit can outlive the install: the checkout must still be there.
    root_test -d "$dir/ops" || continue
    printf '%s' "$dir"; return 0
  done
}

# The cutover's journal (`cutover.json`, written by the updater as JSON.stringify(state, null, 2)), read under the updater's own lock
# (flock on <dir>/lock, which the cutover verb and every update hold) so it is never read mid-step. Sets J_PHASE, J_SETTLED, J_ROOT
# and J_TO; J_PHASE is empty when no move is recorded. A dry run never makes the lock file: without one it reads unlocked.
read_journal() {
  J_PHASE="" J_SETTLED="" J_ROOT="" J_TO=""
  root_test -e "$STATE_DIR/cutover.json" || { [ "$DRY" != 1 ] || [ "$(id -u)" = 0 ] || sudo -n true 2>/dev/null || say "note: the updater's records need root to read; the real run checks them"; return 0; }
  if [ "$DRY" = 1 ] && ! root_test -e "$STATE_DIR/lock"; then
    journal=$(root_cat "$STATE_DIR/cutover.json") || journal=""
  elif [ "$DRY" = 1 ] && [ "$(id -u)" != 0 ]; then
    journal=$(sudo -n flock -w 120 "$STATE_DIR/lock" cat "$STATE_DIR/cutover.json" 2>/dev/null) || journal=""
  else
    journal=$(as_root flock -w 120 "$STATE_DIR/lock" cat "$STATE_DIR/cutover.json") \
      || die "an update is running on this server and holds the updater's lock past two minutes: this installer changed nothing. Run the same install line again once it has finished"
  fi
  J_PHASE=$(printf '%s\n' "$journal" | sed -n 's/^  "phase": "\([a-z_]*\)",\{0,1\}$/\1/p' | head -n 1)
  J_SETTLED=$(printf '%s\n' "$journal" | sed -n -e 's/^  "settled": true,\{0,1\}$/true/p' -e 's/^  "settled": false,\{0,1\}$/false/p' | head -n 1)
  J_ROOT=$(printf '%s\n' "$journal" | sed -n 's/^  "legacyRoot": "\(.*\)",\{0,1\}$/\1/p' | head -n 1)
  # `to` is the target release's manifest: its own top-level `release` is one level in.
  J_TO=$(printf '%s\n' "$journal" | awk '/^  "to": \{/ { t = 1; next } t && /^  [}"]/ { exit } t && /^    "release": "/ { sub(/^    "release": "/, ""); sub(/",?$/, ""); print; exit }')
  case "$J_PHASE" in
    checked | installed | precopied | frozen | imported | ingress_stopped | verified | reopening | good | rolled_back | failed | failed_forward | failed_hard) ;;
    *) die "the updater's record of a move onto the new core ($STATE_DIR/cutover.json) does not read: this installer changed nothing" ;;
  esac
  case "$J_ROOT" in "" | *\\*) die "the updater's record of a move onto the new core names no legacy checkout it can read: this installer changed nothing" ;; esac
  is_core_name "$J_TO" || die "the updater's record of a move onto the new core names no core release: this installer changed nothing"
  case "$J_SETTLED" in true | false) ;; *) die "the updater's record of a move onto the new core does not say whether it settled: this installer changed nothing" ;; esac
}

# Cutover releases re-cut with a fix (recut-core.yml; a published release is never edited), as `<cut>=<re-cut>` pairs: a move found
# to go through <cut> goes through <re-cut> once that is published and names the same legacy product. core-2026.12.10.25 leaves
# legacy's Drive index, which the new core keys by account, behind instead of rolling the move back, and no longer restarts a
# module that waits on a slow data copy.
RECUTS="${RECUTS-core-2026.12.10.22=core-2026.12.10.25}"

# Whether core release $1 sorts after $2 (core-YYYY.M.D[.N], each part numeric).
core_after() { # a b
  printf '%s %s\n' "${1#core-}" "${2#core-}" | awk '{ n = split($1, a, "."); m = split($2, b, "."); for (i = 1; i <= 4; i++) { x = (i <= n) ? a[i] + 0 : -1; y = (i <= m) ? b[i] + 0 : -1; if (x != y) exit !(x > y) } exit 1 }'
}

# The re-cut of cutover release $1 for legacy product $2, when one is published, imports that product and is no newer than the
# requested release ($NAME: a host is never moved past it); else $1.
recut_of() { # cut applied-product
  for pair in $RECUTS; do
    [ "${pair%%=*}" = "$1" ] || continue
    re="${pair#*=}"
    ! core_after "$re" "$NAME" || break
    curl -fsSL --retry 3 --retry-delay 2 -o "$WORK/$re.json" "https://github.com/$REPO/releases/download/$re/$re.json" 2>/dev/null || { rm -f "$WORK/$re.json"; break; }
    [ "$(sed -n 's/^  "legacy": "\([0-9a-f]\{40\}\)",\{0,1\}$/\1/p' "$WORK/$re.json" | head -n 1)" = "$2" ] || break
    printf '%s\n' "$re"; return 0
  done
  printf '%s\n' "$1"
}

# The release that moves this legacy install onto the new core: the first in the requested release's `min_from` chain whose manifest
# names, as its `legacy` product, exactly the product this install last applied (<legacy root>/data/applied-product, the sha the
# importer checks), or its re-cut (recut_of). A checkpoint only holds the hop back and need not carry the cutover itself; the chain
# ends at one.
# Sets CUT, and CHAIN: the releases after CUT up to the requested one, oldest first.
cutover_release() { # first-release applied-product
  cur="$1"; hops=0; CHAIN=""; seen=""
  while :; do
    hops=$((hops + 1))
    [ "$hops" -le 50 ] || break
    [ -f "$WORK/$cur.json" ] || fetch "https://github.com/$REPO/releases/download/$cur/$cur.json" "$WORK/$cur.json"
    carries=$(sed -n 's/^  "legacy": "\([0-9a-f]\{40\}\)",\{0,1\}$/\1/p' "$WORK/$cur.json" | head -n 1)
    [ -z "$carries" ] || seen="$carries"
    if [ "$carries" = "$2" ]; then CUT=$(recut_of "$cur" "$2"); return 0; fi
    CHAIN="$cur${CHAIN:+ $CHAIN}"
    nxt=$(sed -n 's/^[[:space:]]*"min_from": "\(core-[0-9.]*\)".*/\1/p' "$WORK/$cur.json" | head -n 1)
    [ -n "$nxt" ] && [ "$nxt" != "$cur" ] || break
    cur="$nxt"
  done
  [ -n "$seen" ] && die "this server runs a legacy AidenHQ ($LROOT) at product $(printf '%.12s' "$2"), and no release on the way to $NAME imports that product (the cutover found imports $(printf '%.12s' "$seen")): it can't be moved onto the new core by $NAME yet. Nothing was changed"
  die "no published release carries the legacy cutover any more: this server's legacy AidenHQ ($LROOT) can't be moved onto the new core by $NAME. Nothing was changed"
}

# A release's updater, verified the way the bridge's own cutover runner does (ops/vm/cutover-run.sh): the release's tag, whose commit
# must be on the distro's main; its manifest as cut at that commit, which must name this release; the binary's sha256 against it;
# then its selftest, BEFORE it is installed. Sets TAGGED to the manifest at the tag.
tagged_updater() { # release
  have git || die "git is missing, and moving this server onto the new core reads $1's tag with it: nothing was changed"
  tag=$(git -c protocol.allow=never -c protocol.https.allow=always ls-remote "https://github.com/$REPO.git" "refs/tags/$1" "refs/tags/$1^{}" | sort -k2 | tail -n 1 | cut -f1) \
    || die "the tag of $1 could not be read from github.com: nothing was changed"
  printf '%s\n' "$tag" | grep -q '^[0-9a-f]\{40\}$' || die "$1 has no tag on $REPO: nothing was changed"
  fetch "https://api.github.com/repos/$REPO/compare/$tag...main" "$WORK/compare-$1.json"
  # The comparison's own status is its first `status` key (its commits and files come after it).
  st=$(tr -d '\n\r\t ' <"$WORK/compare-$1.json" | grep -o '"status":"[a-z]*"' | head -n 1)
  case "$st" in '"status":"ahead"' | '"status":"identical"') ;; *) die "$1's commit $(printf '%.12s' "$tag") is not on $REPO's main: nothing was changed" ;; esac
  TAGGED="$WORK/tagged-$1.json"
  fetch "https://raw.githubusercontent.com/$REPO/$tag/core/releases/$1.json" "$TAGGED"
  grep -q "^  \"release\": \"$1\",\{0,1\}\$" "$TAGGED" || die "the release file of $1 at its tag names another release: nothing was changed"
  want=$(sed -n "s/^[[:space:]]*\"linux-$ARCH\": \"sha256:\([0-9a-f]\{64\}\)\".*/\1/p" "$TAGGED" | head -n 1)
  [ -n "$want" ] || die "$1's release file names no updater binary for linux-$ARCH: nothing was changed"
  asset="aidenhq-updater-linux-$ARCH"
  fetch "https://github.com/$REPO/releases/download/$1/$asset" "$WORK/$1-$asset"
  got=$(sha256_of "$WORK/$1-$asset")
  [ "$got" = "$want" ] || die "$1's updater binary's sha256 is $got, not the $want its release file names: refusing to run it. Nothing was changed"
  chmod 0755 "$WORK/$1-$asset"
  "$WORK/$1-$asset" selftest --dir "$WORK/state-$1" >/dev/null 2>&1 || die "$1's updater binary failed its selftest: nothing was changed"
  as_root install -d -m 0755 "$BIN_DIR"
  as_root install -m 0755 "$WORK/$1-$asset" "$BIN.new"
  as_root mv -f "$BIN.new" "$BIN"
}

# A move the updater recorded comes first, before this installer checks the host or fetches its release: one stopped part-way (legacy
# frozen or stopped) is carried on, on the release and checkout it recorded, never started afresh, and needs nothing from GitHub when
# its updater is installed. A recorded rollback that failed runs again. A dry run only says so.
recover_move() {
  MOVE="" CUT="" CHAIN="" LROOT=""
  read_journal
  [ -n "$J_PHASE" ] || return 0
  case "$J_PHASE/$J_SETTLED" in
    failed/* | rolled_back/true) return 0 ;;  # stopped before anything changed, or rolled back whole: a new attempt may start
    good/true) retire_trigger; return 0 ;;    # moved: a core host
    failed_hard/*) MOVE=rollback ;;
    *) MOVE=resume ;;
  esac
  LROOT="$J_ROOT" CUT="$J_TO"
  if [ "$DRY" = 1 ]; then
    case "$MOVE" in
      resume) say "a move of $LROOT onto the new core ($CUT) is recorded at $J_PHASE: a real run carries it on, then takes the release line to the newest" ;;
      rollback) say "a move of $LROOT onto the new core ($CUT) is recorded as a rollback that failed: a real run runs the rollback again" ;;
    esac
    MOVE=recorded   # never planned again as a fresh move
    return 0
  fi
  run_move
  MOVE=""
}

# A legacy install with no move recorded, asked for a release past a checkpoint: MOVE=fresh, through CUT. Decided before anything changes.
plan_move() {
  [ -z "$MOVE" ] || return 0
  MIN_FROM=$(sed -n 's/^[[:space:]]*"min_from": "\(core-[0-9.]*\)".*/\1/p' "$WORK/$NAME.json" | head -n 1)
  [ -n "$MIN_FROM" ] || return 0
  LROOT=$(legacy_root)
  [ -n "$LROOT" ] || return 0
  applied=$(root_cat "$LROOT/data/applied-product" | tr -d ' \n') || applied=""
  printf '%s\n' "$applied" | grep -q '^[0-9a-f]\{40\}$' \
    || die "this server runs a legacy AidenHQ ($LROOT), but it records no product it applied ($LROOT/data/applied-product): it can't be moved onto the new core. Nothing was changed"
  cutover_release "$NAME" "$applied"
  MOVE=fresh
  [ "$DRY" != 1 ] || say "this server runs a legacy AidenHQ ($LROOT): a real run moves it onto the new core through $CUT (its updater checked against the release file at its tag first), then takes ${CHAIN:-no further release}"
}

# The legacy bridge's root trigger (ops/units/aidenhq-cutover.*, kept by the move) removes itself only when it ran the move. After a
# move this installer ran, it would answer a request legacy left behind at the next boot with that request's older updater: it goes,
# as the trigger's own cleanup does it.
retire_trigger() {
  [ "$DRY" != 1 ] || return 0
  units="${UNIT_DIR:-/etc/systemd/system}"
  as_root test -e "$units/aidenhq-cutover.service" || as_root test -e "$units/aidenhq-cutover.path" || return 0
  as_root systemctl disable --now aidenhq-cutover.path aidenhq-cutover.service >/dev/null 2>&1 || :
  as_root rm -f "$units/aidenhq-cutover.path" "$units/aidenhq-cutover.service" "${CUTOVER_RUNNER:-/usr/local/sbin/aidenhq-cutover}"
  as_root systemctl daemon-reload >/dev/null 2>&1 || :
}

# The core data root (/var/lib/aidenhq) is root:root 0700 on a core host, and the move can make it so. The cutover's updater copies
# the ported local modules as the legacy owner out of <data root>/cutover/local-port (legacy-host.ts instanceGit commit), which that
# owner can't reach through a 0700 root: the precopy failed and rolled back every time (AidenHQ #4397). While the move runs it is
# 0711 (traverse only: nothing in it becomes listable or readable); once the move settles it is 0700 again, as a fresh core install
# leaves it, or when the verb made no move at all. Only a root a run opened is closed.
open_data_root() {
  data_root="${CORE_DATA:-/var/lib/aidenhq}" opened=0
  if ! as_root test -d "$data_root"; then
    as_root mkdir -m 0711 "$data_root"; opened=1
  else
    case "$(as_root ls -ld "$data_root" | cut -c1-10)/$MOVE" in
      drwx------/*) as_root chmod 0711 "$data_root"; opened=1 ;;
      # A recorded move the last run opened the root for and that stopped part-way: this run closes it once the move settles.
      drwx--x--x/resume | drwx--x--x/rollback) opened=1 ;;
    esac
  fi
}
close_data_root() {
  [ "$opened" = 1 ] || return 0
  as_root chmod 0700 "$data_root"
}

# Runs the cutover verb and judges the result from the updater's own record (the verb's last line is also a progress line).
run_move() {
  [ -n "$MOVE" ] || return 0
  case "$MOVE" in
    fresh) tagged_updater "$CUT"; say "moving this server's legacy AidenHQ ($LROOT) onto the new core through $CUT" ;;
    resume | rollback) [ -x "$BIN" ] || tagged_updater "$CUT"; say "carrying on the recorded move of $LROOT onto the new core ($CUT)" ;;
  esac
  set -- cutover --legacy-root "$LROOT" --release "$CUT"
  [ "$MOVE" != rollback ] || set -- "$@" --rollback
  open_data_root
  if as_root "$BIN" "$@"; then code=0; else code=$?; fi
  read_journal
  case "$J_PHASE/$J_SETTLED" in good/true | rolled_back/true | failed/* | /*) close_data_root ;; esac
  [ "$J_PHASE/$J_SETTLED" != good/true ] || { say "this server now runs the new core ($CUT)"; retire_trigger; return 0; }
  case "$J_PHASE/$J_SETTLED" in
    rolled_back/true) die "the move onto the new core stopped and was rolled back: the legacy AidenHQ runs as it did before. Running the same install line again tries the move again" ;;
    failed/*) die "the move onto the new core stopped before it changed anything (the updater's last line above says why): the legacy AidenHQ runs as before" ;;
    failed_hard/*) die "the move onto the new core stopped, and putting the legacy AidenHQ back did not finish (the updater's last line above says why). Running the same install line again runs the rollback again" ;;
    /*) die "the move onto the new core did not start (the updater's last line above says why): nothing was changed" ;;
    *) die "the move onto the new core stopped at '$J_PHASE' (exit $code; the updater's last line above says why). Running the same install line again carries it on from there" ;;
  esac
}

# The cloudflare exposure is gone. A host still on it (its stored exposure, or a switch in progress toward or from it) must switch
# to tailscale or public before it takes a release that no longer ships cloudflared: that release would leave the board without its
# route, and the updater would be replaced before it could say so. Data-driven on the target's manifest (an `images.cloudflared` line).
# A dry run never prompts: it reads the root-only state with `sudo -n` and says so when it could not.
state_has_tunnel() { # file
  if [ "$DRY" = 1 ] && [ "$(id -u)" != 0 ]; then
    [ -e "$1" ] || sudo -n test -e "$1" 2>/dev/null || { [ "${tunnel_note:-}" = 1 ] || say "note: the exposure state needs root to read; the real run checks it"; tunnel_note=1; return 1; }
    sudo -n grep -Eq '"mode"[[:space:]]*:[[:space:]]*"cloudflare"' "$1" 2>/dev/null
  else
    as_root grep -Eq '"mode"[[:space:]]*:[[:space:]]*"cloudflare"' "$1" 2>/dev/null
  fi
}
check_tunnel() {
  grep -q '^[[:space:]]*"cloudflared": "' "$WORK/$NAME.json" && return 0
  dir="$STATE_DIR"
  for f in exposure.json switch.json; do
    if state_has_tunnel "$dir/$f"; then
      die "$NAME no longer ships cloudflared, and this host still serves the board through a Cloudflare tunnel: switch the exposure to tailscale or public first (the Board access setting), then run this installer again"
    fi
  done
}

# The updater binary for this release, verified into the work directory: fetched, its sha256 checked against the manifest, then its
# selftest (only now is a fetched file run: it must read its own state file). Installed by install_updater, after any move.
fetch_updater() {
  ASSET="aidenhq-updater-linux-$ARCH"
  fetch "https://github.com/$REPO/releases/download/$NAME/$ASSET" "$WORK/$ASSET"
  got=$(sha256_of "$WORK/$ASSET")
  [ "$got" = "$UPDATER_SHA" ] || die "the updater binary's sha256 is $got, not the $UPDATER_SHA the manifest names: refusing to run it"
  chmod 0755 "$WORK/$ASSET"
  "$WORK/$ASSET" selftest --dir "$WORK/state" >/dev/null 2>&1 || die "the updater binary failed its selftest"
}
install_updater() {
  as_root install -d -m 0755 "$BIN_DIR"
  as_root install -m 0755 "$WORK/$ASSET" "$BIN.new"
  as_root mv -f "$BIN.new" "$BIN"
}

# Secrets travel in a root-only file in /run, never in the process list or the environment of a long-lived process.
# The key goes over stdin to a root tee: never through sh -c's text or any argv, where ps and /proc would show it. The file is made
# root-only by install first, so its mode never depends on the umask sudo or PAM hands the root command.
put_secret() { # file value
  as_root install -m 0600 /dev/null "$1"
  printf '%s' "$2" | as_root tee "$1" >/dev/null
}
# Two files: the OpenRouter key (the bare key, which is all the updater reads from it) and the Tailscale auth key (`tailscale up` reads it).
write_secrets() {
  SECRETS="" TS_KEY_FILE=""
  if [ -n "${OPENROUTER_KEY:-}" ]; then SECRETS=/run/aidenhq-install-secrets; put_secret "$SECRETS" "$OPENROUTER_KEY"; fi
  if [ -n "${TS_AUTHKEY:-}" ] && [ "$NO_TS" != 1 ]; then TS_KEY_FILE=/run/aidenhq-install-tskey; put_secret "$TS_KEY_FILE" "$TS_AUTHKEY"; fi
}

# macOS: AidenHQ's gates need Linux (bwrap user namespaces, gVisor, systemd, AppArmor), so a Mac gets an Ubuntu 24.04
# VM under Lima (Apple's Virtualization framework) and this same installer runs inside it. Only the browser ports are forwarded, to this
# Mac's localhost: the board (3121) and the apps' gate (3130). Never uses sudo.
LIMA_VERSION=2.3.0 LIMA_MIN=2.0.0   # v2.3.0 published 2026-11-06; an existing limactl at LIMA_MIN or newer is used
LIMA_SHA256_arm64=b7af444bd8f91d3c307477e562f2cf3bd7595d62b9429185e4fa841563578cfc
LIMA_SHA256_x86_64=d58bc7d6b8158d638720d8c8fdb17eb58527dfead6a29a5b60f48a35ee4a65a6
UBUNTU_IMG=https://cloud-images.ubuntu.com/releases/noble/release-20261017/ubuntu-24.04-server-cloudimg   # 2026-10-17
UBUNTU_SHA256_arm64=50e24e1fb79e89116e939d90aa7738f7af48c442fa1bc2510131e0b39c50348e
UBUNTU_SHA256_amd64=04e8f2461a16a44e78a370284471f29616cdd9baf1893df25807b71f985b6c94
VM=aidenhq VM_AGENT=ai.aidenhq.vm

ver_ge() { awk -v a="$1" -v b="$2" 'BEGIN { n = split(a, x, "."); m = split(b, y, "."); if (m > n) n = m
  for (i = 1; i <= n; i++) { if (x[i] + 0 > y[i] + 0) exit 0; if (x[i] + 0 < y[i] + 0) exit 1 } exit 0 }'; }
vm_state() { [ -x "${LIMACTL:-}" ] && "$LIMACTL" list --format '{{.Status}}' "$VM" 2>/dev/null || :; }   # '' = no VM
vm_sh() { "$LIMACTL" shell --workdir / "$VM" "$@"; }

mac_template() {
  cat <<EOF
# AidenHQ's VM, made by install.sh. Resize (stopped): limactl edit $VM --cpus N --memory GB --disk GB (the disk only grows).
minimumLimaVersion: $LIMA_MIN
vmType: vz
images:
- location: $IMG
  arch: $IMG_ARCH
  digest: sha256:$IMG_SHA256
cpus: $VM_CPUS
memory: ${VM_MEM}GiB
disk: ${VM_DISK}GiB
# Nothing of the Mac is shared: agent computers run in here.
mounts: []
user:
  uid: 1000
containerd:
  system: false
  user: false
# The browser listeners only (the board and the apps' gate), to this Mac's localhost; every other guest port stays in the VM.
portForwards:
- guestPort: 3121
  hostIP: 127.0.0.1
- guestPort: 3130
  hostIP: 127.0.0.1
- guestIP: 127.0.0.1
  guestPortRange: [1, 65535]
  proto: any
  ignore: true
- guestIP: 0.0.0.0
  guestPortRange: [1, 65535]
  proto: any
  ignore: true
EOF
}

mac_detect() {
  macos=$(sw_vers -productVersion 2>/dev/null) || die "can't read the macOS version (sw_vers)"
  [ "${macos%%.*}" -ge 13 ] 2>/dev/null || die "macOS $macos is too old: AidenHQ's VM (Lima on Apple's Virtualization framework) needs macOS 13 or later"
  case "$(uname -m)" in
    arm64) MARCH=arm64 IMG_ARCH=aarch64 IMG=$UBUNTU_IMG-arm64.img IMG_SHA256=$UBUNTU_SHA256_arm64 LIMA_SHA256=$LIMA_SHA256_arm64 ;;
    x86_64) MARCH=x86_64 IMG_ARCH=x86_64 IMG=$UBUNTU_IMG-amd64.img IMG_SHA256=$UBUNTU_SHA256_amd64 LIMA_SHA256=$LIMA_SHA256_x86_64 ;;
    *) die "CPU architecture $(uname -m) isn't supported (Apple silicon and Intel Macs are)." ;;
  esac
  LIMA_HOME="${LIMA_HOME:-$HOME/.lima}"; export LIMA_HOME
  LIMACTL=""
  for c in "$HOME/.aidenhq/lima/bin/limactl" "$(command -v limactl 2>/dev/null || :)"; do   # ours first, then PATH (Homebrew)
    [ -n "$c" ] && [ -x "$c" ] || continue
    have_v=$("$c" --version 2>/dev/null | awk '{ print $NF }')
    if ver_ge "${have_v:-0}" "$LIMA_MIN"; then LIMACTL=$c; break; fi
  done
}

# Half the cores (4..8) and half the memory (8..16 GB, leaving macOS at least 4), a 100 GB disk; AIDENHQ_VM_CPUS / _MEMORY / _DISK override.
mac_size() {
  for x in "${AIDENHQ_VM_CPUS:-}" "${AIDENHQ_VM_MEMORY:-}" "${AIDENHQ_VM_DISK:-}"; do
    case "$x" in *[!0-9]*) die "AIDENHQ_VM_CPUS, AIDENHQ_VM_MEMORY and AIDENHQ_VM_DISK are whole numbers, not '$x'" ;; esac
  done
  cores=$(sysctl -n hw.ncpu) ram_gb=$(($(sysctl -n hw.memsize) / 1073741824))
  c=$((cores / 2)); [ "$c" -lt 4 ] && c=4; [ "$c" -gt 8 ] && c=8; [ "$c" -gt "$cores" ] && c=$cores
  m=$((ram_gb / 2)); [ "$m" -lt 8 ] && m=8; [ "$m" -gt 16 ] && m=16; [ "$m" -gt $((ram_gb - 4)) ] && m=$((ram_gb - 4))
  VM_CPUS=${AIDENHQ_VM_CPUS:-$c} VM_MEM=${AIDENHQ_VM_MEMORY:-$m} VM_DISK=${AIDENHQ_VM_DISK:-100}
  [ "$VM_CPUS" -ge 4 ] || die "the VM would get $VM_CPUS CPU(s); AidenHQ needs at least 4"
  [ "$VM_MEM" -ge 6 ] || die "this Mac ($ram_gb GB) can give the VM only $VM_MEM GB of memory; AidenHQ needs 6 GB (8 recommended)"
  [ "$VM_DISK" -ge 60 ] || die "a $VM_DISK GB VM disk is too small; AidenHQ needs 60 GB"
  if [ -z "$(vm_state)" ]; then
    for p in 3121 3130; do
      if nc -z 127.0.0.1 "$p" >/dev/null 2>&1; then die "port $p on this Mac is taken (lsof -nP -iTCP:$p): AidenHQ's VM forwards it there"; fi
    done
  fi
}

# Lima itself, pinned: downloaded over https and its sha256 checked before it is unpacked or run.
mac_lima() {
  say "Lima (the VM manager)"
  if [ -n "$LIMACTL" ]; then say "Lima $have_v: $LIMACTL"; return 0; fi
  url="https://github.com/lima-vm/lima/releases/download/v$LIMA_VERSION/lima-$LIMA_VERSION-Darwin-$MARCH.tar.gz"
  LIMACTL="$HOME/.aidenhq/lima/bin/limactl"
  if [ "$DRY" = 1 ]; then say "would install Lima $LIMA_VERSION into ~/.aidenhq/lima from $url (sha256 checked)"; return 0; fi
  fetch "$url" "$WORK/lima.tgz"
  got=$(sha256_of "$WORK/lima.tgz")
  [ "$got" = "$LIMA_SHA256" ] || die "the Lima download's digest $got isn't the pinned $LIMA_SHA256"
  rm -rf "$HOME/.aidenhq/lima"; mkdir -p "$HOME/.aidenhq/lima"
  tar -xzf "$WORK/lima.tgz" -C "$HOME/.aidenhq/lima" || die "can't unpack Lima into ~/.aidenhq/lima"
  say "installed Lima $LIMA_VERSION into ~/.aidenhq/lima (digest checked)"
}

# The LaunchAgent starts the VM at login (launchd owns it), under `caffeinate -s` when AIDENHQ_KEEP_AWAKE=1 (or kept from the last run).
mac_agent_plist() {
  awake=""; [ "$AWAKE" = 1 ] && awake='<string>/usr/bin/caffeinate</string><string>-s</string>'
  case "$LIMACTL$LIMA_HOME$HOME" in *[\&\<\>]*) die "a path with &, < or > can't go in a launchd plist: $LIMACTL" ;; esac
  cat <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$VM_AGENT</string>
  <key>EnvironmentVariables</key>
  <dict><key>LIMA_HOME</key><string>$LIMA_HOME</string><key>PATH</key><string>$(dirname "$LIMACTL"):/usr/bin:/bin:/usr/sbin:/sbin</string></dict>
  <key>ProgramArguments</key>
  <array>$awake<string>$LIMACTL</string><string>start</string><string>$VM</string><string>--foreground</string></array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>
  <key>StandardOutPath</key><string>$HOME/.aidenhq/vm.log</string>
  <key>StandardErrorPath</key><string>$HOME/.aidenhq/vm.log</string>
  <key>ProcessType</key><string>Background</string>
</dict>
</plist>
EOF
}

mac_vm() {
  say "Linux VM '$VM' (Ubuntu 24.04 on Apple's Virtualization framework)"
  plist="$HOME/Library/LaunchAgents/$VM_AGENT.plist"
  case "${AIDENHQ_KEEP_AWAKE:-}" in
    1 | true | yes) AWAKE=1 ;;
    0 | false | no) AWAKE=0 ;;
    *) if [ -f "$plist" ] && grep -q caffeinate "$plist"; then AWAKE=1; else AWAKE=0; fi ;;
  esac
  if [ -z "$(vm_state)" ]; then
    say "making it: $VM_CPUS CPUs, $VM_MEM GB memory, a $VM_DISK GB disk (a sparse file in $LIMA_HOME/$VM)"
    mac_template >"$WORK/$VM.yaml"
    [ "$DRY" = 1 ] && { say "would make the VM from $WORK/$VM.yaml (the first start downloads Ubuntu 24.04, digest checked)"; return 0; }
    "$LIMACTL" --tty=false start --name "$VM" "$WORK/$VM.yaml" || die "Lima couldn't make the VM"
  else
    say "exists ($(vm_state)); its size stays as made (resize: limactl stop $VM; limactl edit $VM --cpus N --memory GB --disk GB)"
  fi
  [ "$DRY" = 1 ] && { say "would write $plist (start at login) and load it"; return 0; }
  mac_agent_plist >"$WORK/plist"
  dom="gui/$(id -u)" changed=1
  [ -f "$plist" ] && cmp -s "$WORK/plist" "$plist" && changed=0
  if [ "$changed" = 1 ]; then
    if launchctl bootout "$dom/$VM_AGENT" >/dev/null 2>&1; then
      n=0; while launchctl print "$dom/$VM_AGENT" >/dev/null 2>&1 && [ "$n" -lt 60 ]; do sleep 1; n=$((n + 1)); done
    fi
    mkdir -p "$(dirname "$plist")" "$HOME/.aidenhq"; cp "$WORK/plist" "$plist"
  fi
  if ! launchctl print "$dom/$VM_AGENT" >/dev/null 2>&1; then
    [ "$(vm_state)" != Running ] || "$LIMACTL" --tty=false stop "$VM"
    launchctl bootstrap "$dom" "$plist" || die "launchctl couldn't load $plist"
  elif [ "$(vm_state)" != Running ]; then launchctl kickstart "$dom/$VM_AGENT"; fi
  n=0
  until [ "$(vm_state)" = Running ] && vm_sh true >/dev/null 2>&1 </dev/null; do
    n=$((n + 1)); [ "$n" -le 120 ] || die "the VM didn't come up in 10 minutes: see ~/.aidenhq/vm.log and $LIMA_HOME/$VM/ha.stderr.log"
    sleep 5
  done
  say "running; starts at login ($plist)"
}

# shellcheck disable=SC2016  # the single-quoted programs run in the VM
# This installer runs inside the VM: this very file when it is the baked copy, else the release's own asset. Secrets go over the VM's
# stdin into a 0600 file it sources and shreds, never argv.
mac_inner() {
  src="$0"
  if ! grep -q '^RELEASE_SHA256="[0-9a-f]\{64\}"' "$src" 2>/dev/null; then
    fetch "https://github.com/$REPO/releases/download/$DEFAULT_RELEASE/install.sh" "$WORK/install.sh"; src="$WORK/install.sh"
  fi
  (umask 077; : >"$WORK/secrets")
  printf 'AIDENHQ_HOST_KIND="mac-vm"\n' >>"$WORK/secrets"
  for k in AIDENHQ_TELEMETRY DO_NOT_TRACK; do
    eval "v=\${$k:-}"
    case "$v" in "" | *[!A-Za-z0-9._-]*) ;; *) printf '%s="%s"\n' "$k" "$v" >>"$WORK/secrets" ;; esac   # optional: an unusual value is left out
  done
  for k in OPENROUTER_KEY TS_AUTHKEY; do
    eval "v=\${$k:-}"
    [ -z "$v" ] || { case "$v" in *[!A-Za-z0-9._:@/+=-]*) die "$k holds a character the installer will not pass to the VM" ;; esac; printf '%s="%s"\n' "$k" "$v" >>"$WORK/secrets"; }
  done
  vm_sh sh -c 'cat >"$HOME/.aidenhq-install.sh"' <"$src" || die "can't copy the installer into the VM"
  vm_sh sh -c 'umask 077; cat >"$HOME/.aidenhq-install.env"' <"$WORK/secrets" || die "can't copy the secrets into the VM"
  rm -f "$WORK/secrets"
  w='f=$HOME/.aidenhq-install.env; set -a; . "$f"; set +a; shred -u "$f" 2>/dev/null || rm -f "$f"; exec sh "$HOME/.aidenhq-install.sh" "$@"'
  vm_sh sh -c "$w" aidenhq-install "$@" || die "the install in the VM stopped. The VM stays; fix the cause and run the same command again."
}

mac() {
  mac_detect
  mac_size
  mac_lima
  mac_vm
  [ "$DRY" = 1 ] && { say "dry run: the Linux installer would now run inside the VM"; return 0; }
  mac_inner "$@"
  say "The VM: $LIMACTL shell $VM (a shell in it), $LIMACTL stop $VM. It starts when you log in (launchd agent $VM_AGENT)."
}

main() {
  parse_args "$@"
  WORK=$(mktemp -d)
  trap 'rm -rf "$WORK"; [ -z "${SECRETS:-}" ] || as_root rm -f "$SECRETS"; [ -z "${TS_KEY_FILE:-}" ] || as_root rm -f "$TS_KEY_FILE"' EXIT INT TERM
  if [ "$(uname -s)" = Darwin ]; then
    mac "$@"; return
  fi
  case "$ACTION" in
    uninstall | link | reset)
      [ -x "$BIN" ] || die "AidenHQ's updater is not installed here ($BIN)"
      case "$ACTION" in
        uninstall) exec_args="install --uninstall" ;;
        link) exec_args="link" ;;
        reset) exec_args="reset $RESET_EMAIL" ;;
      esac
      # shellcheck disable=SC2086
      as_root env AIDENHQ_SSH_CONNECTION="${SSH_CONNECTION:-}" "$BIN" $exec_args
      return ;;
  esac
  detect_arch
  recover_move
  check_host
  get_release
  plan_move
  # Only a legacy install this run moves (or carries on moving) may count its own Docker usage toward the disk minimum.
  case "$MOVE" in fresh | recorded) DISK_SHORT="" ;; esac
  [ -z "$DISK_SHORT" ] || { printf 'error: this machine cannot run AidenHQ:\n    - %s\n' "$DISK_SHORT" >&2; exit 1; }
  [ -n "$MOVE" ] || check_tunnel
  if [ "$DRY" = 1 ]; then
    say "dry run: $NAME (distro commit ${RELEASE_COMMIT:-unbaked}) checks out: manifest sha256 verified, updater linux-$ARCH sha256 $UPDATER_SHA; nothing was installed"
    return 0
  fi
  fetch_updater
  # A legacy install is moved onto the new core first, and the run then goes on to the release.
  if [ -n "$MOVE" ]; then run_move; check_tunnel; fi
  install_updater
  write_secrets
  set -- install --exposure "$EXPOSURE"
  [ "$NO_TS" != 1 ] || set -- "$@" --no-tailscale
  [ "$ONE_CLICK" != 1 ] || set -- "$@" --one-click --setup-token-hash "$TOKEN_HASH"
  # A fresh host installs the release this installer was baked for. A host that already runs the core (its state file exists, in a
  # directory only root reads) is left to the updater's own selection, which takes one release per run and never jumps past a stop
  # (a pinned name would): it runs again while it moves, so the host ends on the newest release in this one run.
  if ! as_root test -e "$STATE_FILE"; then
    if [ -n "$RELEASE" ]; then set -- "$@" --release "$RELEASE"; elif [ "$NAME" = "$DEFAULT_RELEASE" ]; then set -- "$@" --release "$NAME"; fi
    updater_step "$@"
    return 0
  fi
  if [ -n "$RELEASE" ]; then
    # A named release on a core host: the stops up to its own checkpoint first, then the release itself.
    MIN_FROM=$(sed -n 's/^[[:space:]]*"min_from": "\(core-[0-9.]*\)".*/\1/p' "$WORK/$NAME.json" | head -n 1)
    [ -z "$MIN_FROM" ] || take_stops "$MIN_FROM" "$@"
    updater_step "$@" --release "$RELEASE"
    return 0
  fi
  take_stops "" "$@"
  [ ! -s "$WORK/closing" ] || cat "$WORK/closing"
}

# The release the core runs now (`aidenhq-updater status`); empty when it can't tell.
running_release() {
  as_root "$BIN" status 2>/dev/null | sed -n 's/^  "running": "\(core-[0-9.]*\)",\{0,1\}$/\1/p' | head -n 1
}
# The installed updater's `install` for one step. An updater that replaced its own binary runs the same command again by the new one;
# a published updater whose rerun fails (it spawns the replaced file's old path) leaves the new binary on disk, so the step runs again
# by it, at most twice more. Any other failure stops the installer.
updater_step() {
  tries=0
  while :; do
    pre=$(sha256_of "$BIN" 2>/dev/null) || pre=""
    rc=0; updater "$@" || rc=$?
    [ "$rc" != 0 ] || return 0
    post=$(sha256_of "$BIN" 2>/dev/null) || post=""
    tries=$((tries + 1))
    [ -n "$post" ] && [ "$post" != "$pre" ] && [ "$tries" -le 2 ] || return "$rc"
    say "the updater replaced itself for this step; running the step again with the new one"
  done
}
# The updater's own `install`, with what the installer passes it; a failed run stops the installer.
updater() {
  # shellcheck disable=SC2154
  as_root env AIDENHQ_SECRETS_FILE="${SECRETS:-}" AIDENHQ_TS_AUTHKEY_FILE="${TS_KEY_FILE:-}" AIDENHQ_VERBOSE="$VERBOSE" AIDENHQ_OWNER_EMAIL="${AIDENHQ_OWNER_EMAIL:-}" AIDENHQ_OWNER_NAME="${AIDENHQ_OWNER_NAME:-}" AIDENHQ_SSH_CONNECTION="${SSH_CONNECTION:-}" AIDENHQ_TELEMETRY="${AIDENHQ_TELEMETRY:-}" DO_NOT_TRACK="${DO_NOT_TRACK:-}" AIDENHQ_HOST_KIND="${AIDENHQ_HOST_KIND:-}" "$BIN" "$@"
}
channel_tip() {
  curl -fsSL --retry 2 "https://raw.githubusercontent.com/$REPO/main/core/stable.json" 2>/dev/null | sed -n 's/^[[:space:]]*"newest": "\(core-[0-9.]*\)".*/\1/p' | head -n 1 || :
}
# One updater install whose closing lines (the board's address and the one-time setup link, which every run issues afresh and so
# voids the one before) are held back in $WORK/closing rather than shown: the caller shows the last run's only.
updater_held() {
  rm -f "$WORK/closing.new"
  { rc=0; updater_step "$@" || rc=$?; echo "$rc" >"$WORK/rc"; } \
    | awk -v f="$WORK/closing.new" 'held || /^[[:space:]]*(The board listens on this server only|AIDENHQ_EXPOSURE=)/ { held = 1; print >f; next } { print; fflush() }'
  rc=$(cat "$WORK/rc")
  if [ "$rc" = 0 ]; then
    [ ! -e "$WORK/closing.new" ] || cat "$WORK/closing.new" >"$WORK/closing"
    return 0
  fi
  # A failed run that issued no link of its own leaves the last good run's standing.
  if [ -s "$WORK/closing.new" ]; then cat "$WORK/closing.new"; elif [ -s "$WORK/closing" ]; then cat "$WORK/closing"; fi
  return "$rc"
}
# Runs the updater's install (its own pick: the next stop, else the newest) while the running release moves. With `until`, only
# while the host runs a release older than it (and at most until then); without, until the pick stays put, so a host already on the
# newest release is still repaired by one run.
take_stops() { # until install-args...
  stop_at="$1"; shift
  # The channel's newest (core/stable.json on main), read again once reached: nothing is left to take. Only a stop condition, never
  # a pick; unread, the loop runs until the updater's pick stays put.
  tip=""; [ -n "$stop_at" ] || tip=$(channel_tip)
  n=0
  while [ "$n" -lt 30 ]; do
    n=$((n + 1))
    before=$(running_release)
    if [ -n "$stop_at" ]; then
      [ -n "$before" ] && ! ver_ge "${before#core-}" "${stop_at#core-}" || return 0
    fi
    updater_held "$@" || return
    after=$(running_release)
    [ -n "$after" ] && [ "$after" != "$before" ] || return 0
    [ -z "$stop_at" ] || ! ver_ge "${after#core-}" "${stop_at#core-}" || return 0
    if [ -n "$tip" ] && ver_ge "${after#core-}" "${tip#core-}"; then
      tip=$(channel_tip)
      if [ -n "$tip" ] && ver_ge "${after#core-}" "${tip#core-}"; then return 0; fi
    fi
    say "now on $after; taking the next release"
  done
}

main "$@"
