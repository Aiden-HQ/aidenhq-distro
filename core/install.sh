#!/bin/sh
# core/install.sh: the new-core installer's bootstrap (POSIX sh). release-core.yml bakes DEFAULT_RELEASE, RELEASE_SHA256 and
# RELEASE_COMMIT into the copy it publishes (.github/core/tag.ts bake). It decides nothing about AidenHQ itself: it checks the
# host, fetches the release's manifest and the updater binary for this CPU, verifies both by sha256 BEFORE running anything it
# fetched, installs the updater and hands over to `aidenhq-updater install`, which does the rest. Nothing serves this file at
# get.aidenhq.ai serves the stable channel's newest release's baked copy (web/worker.js); each release's own asset URL serves its own.
#   --exposure <mode>      auto (default), local, public or tailscale (cloudflare: retired)  AIDENHQ_EXPOSURE
#   --domain <name>        the domain for a host still on cloudflare                      AIDENHQ_DOMAIN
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
#   --restore <backup>     restore a legacy backup directory with the product that made it   (needs PAPERCLIP_PASSWORD; see restore_legacy)
#   --legacy-release <name> run the restore with that legacy release's product instead of the backup's own pin (the restored instance keeps its pin)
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

EXPOSURE="${AIDENHQ_EXPOSURE:-auto}" DOMAIN="${AIDENHQ_DOMAIN:-}" NO_TS="${AIDENHQ_NO_TAILSCALE:-0}"
ONE_CLICK="${AIDENHQ_ONE_CLICK:-0}" TOKEN_HASH="${AIDENHQ_SETUP_TOKEN_HASH:-}" DRY=0 VERBOSE="${AIDENHQ_VERBOSE:-0}"
ACTION=install RESET_EMAIL="" RELEASE="" RELEASE_FILE="${AIDENHQ_RELEASE_FILE:-}"
RESTORE="" LEGACY_RELEASE=""
WORK=""

parse_args() {
  while [ $# -gt 0 ]; do
    case "$1" in
      --exposure) EXPOSURE="${2:?--exposure needs a mode}"; shift ;;
      --domain) DOMAIN="${2:?--domain needs a name}"; shift ;;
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
      --restore) ACTION=restore; RESTORE="${2:?--restore needs a backup directory}"; shift ;;
      --legacy-release) LEGACY_RELEASE="${2:?--legacy-release needs a name}"; shift ;;
      -h | --help) sed -n '2,/^set -eu/p' "$0" | sed '$d' | sed 's/^# \{0,1\}//'; exit 0 ;;
      *) die "unknown option $1 (see --help)" ;;
    esac
    shift
  done
  case "$EXPOSURE" in auto | local | public | tailscale | cloudflare) ;; *) die "--exposure is auto, local, public, tailscale or cloudflare" ;; esac
  [ "$EXPOSURE" != cloudflare ] || printf 'warning: the cloudflare exposure is retired: only a host already on it keeps it, and the updater refuses it for any other. Use tailscale or public\n' >&2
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
  have "${APT_GET:-apt-get}" || refuse "this is not an apt-based system (Ubuntu 24.04 is supported)"
  osr="${OS_RELEASE:-/etc/os-release}"
  if [ -r "$osr" ]; then
    # shellcheck disable=SC1090
    codename=$(. "$osr" && printf '%s' "${UBUNTU_CODENAME:-${VERSION_CODENAME:-}}")
    [ "$codename" = noble ] || refuse "'${codename:-unknown}' is not supported: use Ubuntu 24.04 (noble)"
  fi
  ram=$(awk '/^MemTotal:/ { print $2 }' "${MEMINFO:-/proc/meminfo}" 2>/dev/null || echo 0)
  [ "${ram:-0}" -ge "$MIN_RAM_KB" ] || refuse "less than 6 GB of RAM ($((${ram:-0} / 1024)) MB)"
  disk=$(df -Pk /var/lib 2>/dev/null | awk 'NR == 2 { print $4 }' || echo 0)
  disk=${disk:-0}
  if [ -e "$BIN" ]; then
    # A rerun: the minimum is for the install, and what this host already holds in Docker is part of it (installed_gb). Docker
    # missing, cold or unreadable contributes 0, so the check falls back to the raw free space and never fails on it.
    used_gb=$(installed_gb)
    used_kb=$((used_gb * 1024 * 1024))
    [ $((disk + used_kb)) -ge "$MIN_DISK_KB" ] || refuse "less than 60 GB free on /var/lib ($((disk / 1024 / 1024)) GB free, $((used_kb / 1024 / 1024)) GB already installed)"
  else
    [ "$disk" -ge "$MIN_DISK_KB" ] || refuse "less than 60 GB free on /var/lib ($((disk / 1024 / 1024)) GB)"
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

# A legacy install (its instance repo and checkout under a user's home) has reached no core release, so a release that declares a
# checkpoint (`min_from`, the manifest's own field) is out of its reach: it moves onto the new core only through that checkpoint's
# cutover. Once the core's state file exists this host is a core host: the updater's own min_from rule governs it.
legacy_root() {
  [ ! -e "${CORE_STATE:-/var/lib/aidenhq/updater/state.json}" ] || return 0
  for h in ${LEGACY_HOMES:-/home/* /root}; do
    # Legacy's kernel unit is the sign of the install, wherever its checkout is (ops/setup.sh records a custom one in aidenhq-checkout.env).
    [ -f "$h/.config/systemd/user/aidenhq-kernel.service" ] || continue
    dir=$(sed -n 's/^AIDENHQ_DIR=//p' "$h/.config/aidenhq-checkout.env" 2>/dev/null | head -n 1)
    dir="${dir:-$h/aidenhq}"
    # The unit can outlive the install: the checkout must still be there.
    [ -d "$dir/ops" ] || continue
    printf '%s' "$dir"; return 0
  done
}
# The release that carries the legacy cutover (its manifest names "legacy"): the requested release itself, else the first one found by
# following `min_from` (a checkpoint only holds the hop back and need not carry it, but the chain ends at one).
cutover_release() { # first-release: prints the release, or dies when no release in the chain carries the cutover
  cur="$1"; hops=0
  while :; do
    hops=$((hops + 1))
    [ "$hops" -le 50 ] || die "no published release carries the legacy cutover any more: this server's legacy AidenHQ can't be moved onto the new core by $NAME"
    [ -f "$WORK/$cur.json" ] || fetch "https://github.com/$REPO/releases/download/$cur/$cur.json" "$WORK/$cur.json"
    if grep -q '^[[:space:]]*"legacy": "' "$WORK/$cur.json"; then printf '%s' "$cur"; return 0; fi
    nxt=$(sed -n 's/^[[:space:]]*"min_from": "\(core-[0-9.]*\)".*/\1/p' "$WORK/$cur.json" | head -n 1)
    [ -n "$nxt" ] && [ "$nxt" != "$cur" ] || die "no published release carries the legacy cutover any more: this server's legacy AidenHQ can't be moved onto the new core by $NAME"
    cur="$nxt"
  done
}
check_checkpoint() {
  MIN_FROM=$(sed -n 's/^[[:space:]]*"min_from": "\(core-[0-9.]*\)".*/\1/p' "$WORK/$NAME.json" | head -n 1)
  [ -n "$MIN_FROM" ] || return 0
  LROOT=$(legacy_root)
  [ -z "$LROOT" ] || {
    CUT=$(cutover_release "$NAME") || exit 1
    cmd="aidenhq-updater cutover --legacy-root '$(printf '%s' "$LROOT" | sed "s/'/'\\\\''/g")' --release $CUT"
    [ "$CUT" != "$NAME" ] || die "this server runs a legacy AidenHQ ($LROOT), and $NAME carries the cutover itself: it moves onto the new core through its own updater, not this installer. Run $NAME's own updater: $cmd"
    die "$NAME needs $MIN_FROM installed first, and this server runs a legacy AidenHQ ($LROOT): it moves onto the new core through the cutover release $CUT. Run $CUT's own updater: $cmd"
  }
}

# The cloudflare exposure is retired. A host still on it (its stored exposure, or a switch in progress toward or from it) must switch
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
  dir=$(dirname "${CORE_STATE:-/var/lib/aidenhq/updater/state.json}")
  for f in exposure.json switch.json; do
    if state_has_tunnel "$dir/$f"; then
      die "$NAME no longer ships cloudflared, and this host still serves the board through a Cloudflare tunnel: switch the exposure to tailscale or public first (the Board access setting), then run this installer again"
    fi
  done
}

get_updater() {
  ASSET="aidenhq-updater-linux-$ARCH"
  fetch "https://github.com/$REPO/releases/download/$NAME/$ASSET" "$WORK/$ASSET"
  got=$(sha256_of "$WORK/$ASSET")
  [ "$got" = "$UPDATER_SHA" ] || die "the updater binary's sha256 is $got, not the $UPDATER_SHA the manifest names: refusing to run it"
  chmod 0755 "$WORK/$ASSET"
  # Only now is a fetched file run: it must read its own state file (selftest) before it is installed.
  "$WORK/$ASSET" selftest --dir "$WORK/state" >/dev/null 2>&1 || die "the updater binary failed its selftest"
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

# `--restore <backup>`: <backup> is a legacy backup directory (scripts/backup.sh, format 3). It carries the instance repo as
# instance.bundle, whose `product:` pin (a sha, short or full) names the legacy product that made it; --legacy-release <name> names a
# legacy release instead. That product is fetched as a git commit and checked by its own object identity (the commit sha is its
# content), then ITS ops/setup.sh restores the backup onto this host, as the service user (AIDENHQ_USER, else the sudo user) in
# $AIDENHQ_DIR (default ~/aidenhq; one already there must be a clean checkout of that commit, as a failed run leaves). The vault is not in a backup: PAPERCLIP_PASSWORD (the old vault's
# paperclip_owner_password) is required, and OWNER_EMAIL, OWNER_NAME and OPENROUTER_KEY are read from AIDENHQ_OWNER_EMAIL (else the
# backed-up instance), AIDENHQ_OWNER_NAME and OPENROUTER_KEY. The new core's files are never touched; the importer of a later
# phase brings the restored instance across.
legacy_pin() { # sets LEGACY_REPO and LEGACY_PIN, and OWNER_EMAIL_FROM_BACKUP when the backup names one
  LEGACY_REPO=Aiden-HQ/AidenHQ LEGACY_PIN="" OWNER_EMAIL_FROM_BACKUP=""
  if [ -n "$LEGACY_RELEASE" ]; then
    case "$LEGACY_RELEASE" in v[0-9]*) ;; *) die "'$LEGACY_RELEASE' is not a legacy release name" ;; esac
    fetch "https://github.com/$REPO/releases/download/$LEGACY_RELEASE/$LEGACY_RELEASE.json" "$WORK/legacy.json"
    LEGACY_PIN=$(sed -n 's/^[[:space:]]*"kernel": "\([0-9a-f]\{40\}\)".*/\1/p' "$WORK/legacy.json" | head -n 1)
    LEGACY_REPO=$(sed -n 's/^[[:space:]]*"kernel_repo": "\([A-Za-z0-9._\/-]*\)".*/\1/p' "$WORK/legacy.json" | head -n 1)
    [ -n "$LEGACY_PIN" ] && [ -n "$LEGACY_REPO" ] || die "$LEGACY_RELEASE names no product commit"
  fi
  [ -f "$RESTORE/instance.bundle" ] || return 0
  have git || as_root env DEBIAN_FRONTEND=noninteractive apt-get -y install git
  git clone -q "$RESTORE/instance.bundle" "$WORK/instance" 2>/dev/null || die "$RESTORE/instance.bundle is not a readable git bundle"
  yaml=$(git -C "$WORK/instance" show HEAD:instance.yaml 2>/dev/null) || die "the instance repo in $RESTORE has no instance.yaml"
  OWNER_EMAIL_FROM_BACKUP=$(printf '%s\n' "$yaml" | sed -n 's/^[[:space:]]*owner_email:[[:space:]]*"\{0,1\}\([^" #]*\)"\{0,1\}.*/\1/p' | head -n 1)
  [ -n "$LEGACY_PIN" ] && return 0
  LEGACY_PIN=$(printf '%s\n' "$yaml" | sed -n 's/^product:[[:space:]]*"\{0,1\}\([0-9a-f]\{7,40\}\)"\{0,1\}.*/\1/p' | head -n 1)
  r=$(printf '%s\n' "$yaml" | sed -n 's/^[[:space:]]*product_repo:[[:space:]]*"\{0,1\}\([A-Za-z0-9._\/-]*\)"\{0,1\}.*/\1/p' | head -n 1)
  [ -z "$r" ] || LEGACY_REPO="$r"
}

restore_legacy() {
  [ -d "$RESTORE" ] || die "$RESTORE is not a backup directory (scripts/backup.sh writes one)"
  [ -f "$RESTORE/MANIFEST" ] || die "$RESTORE is not an AidenHQ backup (no MANIFEST)"
  RESTORE=$(cd "$RESTORE" && pwd)
  [ -n "${PAPERCLIP_PASSWORD:-}" ] || die "a restore needs PAPERCLIP_PASSWORD: the old vault's paperclip_owner_password (a backup holds no secrets)"
  svc="${AIDENHQ_USER:-${SUDO_USER:-$(id -un)}}"
  case "$svc" in root | *[!a-z0-9_-]* | "") die "AidenHQ runs as a normal user: set AIDENHQ_USER" ;; esac
  id -u "$svc" >/dev/null 2>&1 || die "no user $svc on this host: create it, or set AIDENHQ_USER"
  dir="${AIDENHQ_DIR:-$(getent passwd "$svc" | cut -d: -f6)/aidenhq}"
  legacy_pin
  [ -n "$LEGACY_PIN" ] || die "$RESTORE does not say which product made it: pass --legacy-release <name>"
  email="${AIDENHQ_OWNER_EMAIL:-$OWNER_EMAIL_FROM_BACKUP}"
  [ -n "$email" ] || die "the backup names no owner email: set AIDENHQ_OWNER_EMAIL"
  for v in "$email" "${AIDENHQ_OWNER_NAME:-}" "${OPENROUTER_KEY:-}" "$PAPERCLIP_PASSWORD"; do
    case "$v" in *\'* | *'
'*) die "an owner email, name or secret for the restore holds a quote or a newline" ;; esac
  done
  have git || as_root env DEBIAN_FRONTEND=noninteractive apt-get -y install git
  # A full clone: a short pin resolves locally and the commit is its own proof. Not a treeless one: legacy setup makes root's copy
  # with `git clone --no-local` from this checkout, and a partial clone cannot serve the blobs it never fetched.
  git clone -q --no-checkout "https://github.com/$LEGACY_REPO.git" "$WORK/product" || die "could not fetch $LEGACY_REPO"
  commit=$(git -C "$WORK/product" rev-parse --verify "$LEGACY_PIN^{commit}" 2>/dev/null) || die "$LEGACY_REPO has no commit $LEGACY_PIN"
  case "$commit" in "$LEGACY_PIN"*) ;; *) die "$LEGACY_PIN resolved to $commit" ;; esac
  git -C "$WORK/product" -c advice.detachedHead=false checkout -q --detach "$commit"
  [ -f "$WORK/product/ops/setup.sh" ] || die "the product at $commit has no ops/setup.sh"
  # setup reads KEY=value lines; the file is private and deleted with $WORK.
  conf="$WORK/person.env"
  (umask 077; {
    printf "AIDENHQ_USER='%s'\nOWNER_EMAIL='%s'\nPAPERCLIP_PASSWORD='%s'\n" "$svc" "$email" "$PAPERCLIP_PASSWORD"
    [ -z "${AIDENHQ_OWNER_NAME:-}" ] || printf "OWNER_NAME='%s'\n" "$AIDENHQ_OWNER_NAME"
    [ -z "${OPENROUTER_KEY:-}" ] || printf "OPENROUTER_KEY='%s'\n" "$OPENROUTER_KEY"
  } >"$conf")
  # The checkout setup restores into: the verified product, owned by the service user, its origin the product repo. One a failed
  # run left (setup may stop on an input it names, such as --exposure) is reused when it is exactly that commit, so the retry works.
  if [ -e "$dir" ]; then
    if [ "$(git -C "$dir" rev-parse HEAD 2>/dev/null)" != "$commit" ] || ! git -C "$dir" diff --quiet HEAD -- 2>/dev/null; then
      die "$dir exists and is not a clean checkout of $commit: restore onto a clean host, or set AIDENHQ_DIR"
    fi
  else
    as_root cp -a "$WORK/product" "$dir"
    as_root chown -R "$svc" "$dir"
  fi
  set -- --checkout "$dir" --config "$conf" --unattended --restore "$RESTORE"
  [ "$EXPOSURE" = auto ] || set -- "$@" --exposure "$EXPOSURE"
  [ -z "$DOMAIN" ] || set -- "$@" --domain "$DOMAIN"
  say "restoring $RESTORE with the product at ${commit%"${commit#????????????}"} (own setup, into $dir)"
  # Run from the verified root-owned copy, not the checkout the service user can write.
  as_root env AIDENHQ_USER="$svc" bash "$WORK/product/ops/setup.sh" "$@" || return $?
  say "restored. A backup holds no live database and no vault, so the databases come back by hand: Paperclip from paperclip.dump, then the warehouse (put the old vault's apps/warehouse/ files back, run ops/aidenhq-apply, ops/app-deploy.sh deploy warehouse, then pg_restore warehouse.dump: the product's modules/warehouse/apps/warehouse/AGENTS.md, Restore)"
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
    [ "$ACTION" != restore ] || die "restore from inside the Linux host: the Mac's VM has no access to the backup (copy it to the VM, then run this installer there)"
    mac "$@"; return
  fi
  case "$ACTION" in
    restore) check_host; restore_legacy; return ;;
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
  check_host
  detect_arch
  get_release
  check_checkpoint
  check_tunnel
  if [ "$DRY" = 1 ]; then
    say "dry run: $NAME (distro commit ${RELEASE_COMMIT:-unbaked}) checks out: manifest sha256 verified, updater linux-$ARCH sha256 $UPDATER_SHA; nothing was installed"
    return 0
  fi
  get_updater
  write_secrets
  set -- install --exposure "$EXPOSURE"
  [ -z "$DOMAIN" ] || set -- "$@" --domain "$DOMAIN"
  [ "$NO_TS" != 1 ] || set -- "$@" --no-tailscale
  [ "$ONE_CLICK" != 1 ] || set -- "$@" --one-click --setup-token-hash "$TOKEN_HASH"
  [ -z "$RELEASE" ] || set -- "$@" --release "$RELEASE"
  # A fresh host installs the release this installer was baked for. A host that already runs the core (its state file exists, in a directory only root reads) is left
  # to the updater's own selection: it takes every stop on its way, so a rerun never jumps past one (a pinned name would).
  [ "$NAME" != "$DEFAULT_RELEASE" ] || [ -n "$RELEASE" ] || as_root test -e "${CORE_STATE:-/var/lib/aidenhq/updater/state.json}" || set -- "$@" --release "$NAME"
  # shellcheck disable=SC2154
  as_root env AIDENHQ_SECRETS_FILE="${SECRETS:-}" AIDENHQ_TS_AUTHKEY_FILE="${TS_KEY_FILE:-}" AIDENHQ_VERBOSE="$VERBOSE" AIDENHQ_OWNER_EMAIL="${AIDENHQ_OWNER_EMAIL:-}" AIDENHQ_OWNER_NAME="${AIDENHQ_OWNER_NAME:-}" AIDENHQ_SSH_CONNECTION="${SSH_CONNECTION:-}" "$BIN" "$@"
}

main "$@"
