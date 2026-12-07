#!/bin/sh
# core/install.sh: the new-core installer's bootstrap (POSIX sh). release-core.yml bakes DEFAULT_RELEASE, RELEASE_SHA256 and
# RELEASE_COMMIT into the copy it publishes (.github/core/tag.ts bake). It decides nothing about AidenHQ itself: it checks the
# host, fetches the release's manifest and the updater binary for this CPU, verifies both by sha256 BEFORE running anything it
# fetched, installs the updater and hands over to `aidenhq-updater install`, which does the rest. Nothing serves this file at
# get.aidenhq.ai while the legacy line is latest: it is run from a core release's own asset URL.
#   --exposure <mode>      auto (default), local, public, tailscale or cloudflare        AIDENHQ_EXPOSURE
#   --domain <name>        the domain for cloudflare                                      AIDENHQ_DOMAIN
#   --no-tailscale         leave Tailscale out
#   --one-click            fail instead of falling back to local; needs --setup-token-hash AIDENHQ_ONE_CLICK=1
#   --setup-token-hash <h> sha256 hex of the setup token the caller holds                 AIDENHQ_SETUP_TOKEN_HASH
#   --dry-run              check the host and the release, change nothing
#   --non-interactive      never ask (the installer never asks; accepted for the callers that pass it)
#   --verbose              show the updater's own detail
#   --uninstall            stop AidenHQ and remove its service; data and vault are kept
#   --link                 print a new one-time setup link
#   --reset <email>        end that owner's sessions and lift a lockout; prints a recovery link
#   --release <name>       a release other than the baked one (its manifest is then checked against the file at its tag only by the updater)
#   --release-file <file>  the manifest file (offline; AIDENHQ_RELEASE_FILE); --mirror <dir> gives every other byte offline
#   --restore <backup>     hand over to the legacy release the backup names                --legacy-release <name> when it cannot be read
# Secrets (OPENROUTER_KEY, TS_AUTHKEY) are passed through a root-only file under /run that is deleted afterwards.
set -eu

DEFAULT_RELEASE=core-unreleased
RELEASE_SHA256=""
RELEASE_COMMIT=""

REPO="${AIDENHQ_DISTRO_REPO:-Aiden-HQ/aidenhq-distro}"
BIN_DIR=/usr/local/lib/aidenhq
BIN="$BIN_DIR/aidenhq-updater"
MIN_RAM_KB=$((6 * 1024 * 1024))
MIN_DISK_KB=$((60 * 1024 * 1024))

say() { printf '    %s\n' "$*"; }
die() { printf 'error: %s\n' "$*" >&2; exit 1; }
have() { command -v "$1" >/dev/null 2>&1; }

EXPOSURE="${AIDENHQ_EXPOSURE:-auto}" DOMAIN="${AIDENHQ_DOMAIN:-}" NO_TS="${AIDENHQ_NO_TAILSCALE:-0}"
ONE_CLICK="${AIDENHQ_ONE_CLICK:-0}" TOKEN_HASH="${AIDENHQ_SETUP_TOKEN_HASH:-}" DRY=0 VERBOSE="${AIDENHQ_VERBOSE:-0}"
ACTION=install RESET_EMAIL="" RELEASE="" RELEASE_FILE="${AIDENHQ_RELEASE_FILE:-}" MIRROR="${AIDENHQ_MIRROR:-}"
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
      --mirror) MIRROR="${2:?--mirror needs a directory}"; shift ;;
      --restore) ACTION=restore; RESTORE="${2:?--restore needs a backup file}"; shift ;;
      --legacy-release) LEGACY_RELEASE="${2:?--legacy-release needs a name}"; shift ;;
      -h | --help) sed -n '2,/^set -eu/p' "$0" | sed '$d' | sed 's/^# \{0,1\}//'; exit 0 ;;
      *) die "unknown option $1 (see --help)" ;;
    esac
    shift
  done
  case "$EXPOSURE" in auto | local | public | tailscale | cloudflare) ;; *) die "--exposure is auto, local, public, tailscale or cloudflare" ;; esac
  if [ "$ONE_CLICK" = 1 ]; then
    case "$TOKEN_HASH" in *[!0-9a-f]* | "") die "--one-click needs --setup-token-hash <64 hex characters>" ;; esac
    [ ${#TOKEN_HASH} = 64 ] || die "--one-click needs --setup-token-hash <64 hex characters>"
  fi
}

sha256_of() { # file: its sha256 hex
  if have sha256sum; then sha256sum "$1" | cut -d' ' -f1; else shasum -a 256 "$1" | cut -d' ' -f1; fi
}

# https only; a mirror directory (offline) or a release file replaces the download.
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

# Everything the host must be, checked before anything changes; every problem is listed, not just the first.
check_host() {
  refusals=""
  refuse() { refusals="${refusals}    - $*
"; }
  [ "$(uname -s)" = Linux ] || refuse "this is $(uname -s), not Linux"
  [ -d "${SYSTEMD_DIR:-/run/systemd/system}" ] || refuse "this host does not run systemd (the updater and the vault are systemd units)"
  have apt-get || refuse "this is not an apt-based system (Ubuntu 24.04 is supported)"
  osr="${OS_RELEASE:-/etc/os-release}"
  if [ -r "$osr" ]; then
    # shellcheck disable=SC1090
    codename=$(. "$osr" && printf '%s' "${UBUNTU_CODENAME:-${VERSION_CODENAME:-}}")
    [ "$codename" = noble ] || refuse "'${codename:-unknown}' is not supported: use Ubuntu 24.04 (noble)"
  fi
  ram=$(awk '/^MemTotal:/ { print $2 }' "${MEMINFO:-/proc/meminfo}" 2>/dev/null || echo 0)
  [ "${ram:-0}" -ge "$MIN_RAM_KB" ] || refuse "less than 6 GB of RAM ($((${ram:-0} / 1024)) MB)"
  disk=$(df -Pk /var/lib 2>/dev/null | awk 'NR == 2 { print $4 }' || echo 0)
  [ "${disk:-0}" -ge "$MIN_DISK_KB" ] || refuse "less than 60 GB free on /var/lib ($((${disk:-0} / 1024 / 1024)) GB)"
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
  elif [ -n "$MIRROR" ] && [ -d "$MIRROR" ]; then
    cp "$MIRROR/$NAME.json" "$WORK/$NAME.json"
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

get_updater() {
  ASSET="aidenhq-updater-linux-$ARCH"
  if [ -n "$MIRROR" ] && [ -d "$MIRROR" ]; then cp "$MIRROR/$ASSET" "$WORK/$ASSET"; else fetch "https://github.com/$REPO/releases/download/$NAME/$ASSET" "$WORK/$ASSET"; fi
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
write_secrets() {
  SECRETS=""
  if [ -n "${OPENROUTER_KEY:-}" ] || [ -n "${TS_AUTHKEY:-}" ]; then
    SECRETS=/run/aidenhq-install-secrets
    as_root sh -c "umask 077; : >'$SECRETS'; printf '%s' '${OPENROUTER_KEY:-}' >'$SECRETS'"
  fi
}

# `--restore <backup>`: a backup holds state the upgrade dump lacks. The legacy release it names is fetched as a git commit and checked
# by its own object identity (the commit sha is its content), then that product's own ops/setup.sh restores it. The new core's files
# are never touched; the importer of a later phase brings the restored instance across.
restore_legacy() {
  [ -f "$RESTORE" ] || die "$RESTORE is not a file"
  rel="$LEGACY_RELEASE"
  if [ -z "$rel" ]; then
    rel=$( { tar -xzOf "$RESTORE" --wildcards '*instance.yaml' 2>/dev/null || tar -xzOf "$RESTORE" '*instance.yaml' 2>/dev/null || :; } | sed -n 's/^release:[[:space:]]*\([A-Za-z0-9._-]*\).*/\1/p' | head -n 1)
  fi
  [ -n "$rel" ] || die "$RESTORE does not say which release made it: pass --legacy-release <name>"
  case "$rel" in v[0-9]*) ;; *) die "'$rel' is not a legacy release name" ;; esac
  fetch "https://github.com/$REPO/releases/download/$rel/$rel.json" "$WORK/legacy.json"
  commit=$(sed -n 's/^[[:space:]]*"kernel": "\([0-9a-f]\{40\}\)".*/\1/p' "$WORK/legacy.json" | head -n 1)
  repo=$(sed -n 's/^[[:space:]]*"kernel_repo": "\([A-Za-z0-9._\/-]*\)".*/\1/p' "$WORK/legacy.json" | head -n 1)
  [ -n "$commit" ] && [ -n "$repo" ] || die "$rel names no product commit"
  have git || as_root env DEBIAN_FRONTEND=noninteractive apt-get -y install git
  git init -q "$WORK/product"
  git -C "$WORK/product" fetch -q --depth 1 "https://github.com/$repo.git" "$commit" || die "could not fetch $repo at $commit"
  [ "$(git -C "$WORK/product" rev-parse FETCH_HEAD)" = "$commit" ] || die "the fetched commit is not $commit"
  git -C "$WORK/product" checkout -q FETCH_HEAD
  [ -f "$WORK/product/ops/setup.sh" ] || die "$rel's product has no ops/setup.sh"
  say "restoring $RESTORE with $rel's own setup ($commit)"
  as_root env AIDENHQ_USER="${SUDO_USER:-$(id -un)}" bash "$WORK/product/ops/setup.sh" --restore "$RESTORE"
}

# macOS: an Ubuntu 24.04 VM under Lima with only 3121 (the board) and 3130 (the apps) forwarded, and this same installer inside it.
mac() {
  have limactl || die "this Mac needs Lima (brew install lima); the installer then makes the Ubuntu VM and runs itself inside it"
  vm=aidenhq
  if limactl list --format '{{.Status}}' "$vm" 2>/dev/null | grep -q .; then
    say "the VM $vm exists"
  else
    [ "$DRY" = 1 ] && { say "dry run: would create the Lima VM $vm (Ubuntu 24.04, ports 3121 and 3130 forwarded)"; return 0; }
    limactl create --name "$vm" --tty=false template://ubuntu-24.04 \
      --set '.portForwards=[{"guestPort":3121,"hostPort":3121},{"guestPort":3130,"hostPort":3130}]' >/dev/null
  fi
  [ "$DRY" = 1 ] && { say "dry run: would start the VM and run the installer inside it"; return 0; }
  limactl start "$vm" >/dev/null 2>&1 || true
  limactl shell --workdir / "$vm" -- sh -c "curl -fsSL https://github.com/$REPO/releases/download/$DEFAULT_RELEASE/install.sh -o /tmp/aidenhq-install.sh && sh /tmp/aidenhq-install.sh $*" || die "the install inside the VM failed"
}

main() {
  parse_args "$@"
  if [ "$(uname -s)" = Darwin ]; then mac "$@"; return; fi
  WORK=$(mktemp -d)
  trap 'rm -rf "$WORK"; [ -z "${SECRETS:-}" ] || as_root rm -f "$SECRETS"' EXIT INT TERM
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
      as_root "$BIN" $exec_args
      return ;;
  esac
  check_host
  detect_arch
  get_release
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
  [ "$NAME" != "$DEFAULT_RELEASE" ] || [ -n "$RELEASE" ] || set -- "$@" --release "$NAME"
  # shellcheck disable=SC2154
  as_root env AIDENHQ_SECRETS_FILE="${SECRETS:-}" AIDENHQ_VERBOSE="$VERBOSE" ${AIDENHQ_OWNER_EMAIL:+AIDENHQ_OWNER_EMAIL="$AIDENHQ_OWNER_EMAIL"} "$BIN" "$@"
}

main "$@"
