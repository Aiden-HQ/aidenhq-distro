#!/bin/sh
# Offline test of core/install.sh (the bootstrap): the release checks, the host refusals, --dry-run, the Mac path, with
# stubbed uname, df, curl, limactl and sudo and fixture manifests. Nothing is installed and nothing is downloaded.
#   sh core/test.sh            (any POSIX sh; also run under dash)
set -eu
here=$(cd "$(dirname "$0")" && pwd)
work=$(mktemp -d); trap 'rm -rf "$work"' EXIT
pass=0 fail=0
ok() { pass=$((pass + 1)); printf 'ok   %s\n' "$1"; }
bad() { fail=$((fail + 1)); printf 'FAIL %s\n' "$1"; }
sum() { if command -v sha256sum >/dev/null; then sha256sum "$1" | cut -d' ' -f1; else shasum -a 256 "$1" | cut -d' ' -f1; fi; }

stubs="$work/bin"; mkdir -p "$stubs" "$work/assets" "$work/log"
# A fake updater: it records that it ran (a marker file) and answers selftest.
cat >"$work/updater" <<EOF
#!/bin/sh
echo ran >"$work/log/updater-ran"
exit 0
EOF
chmod +x "$work/updater"
UP=$(sum "$work/updater")
REL=core-2026.12.20
mkmanifest() { # updater-sha
  cat >"$work/$REL.json" <<EOF
{
  "format": 1,
  "release": "$REL",
  "updater": {
    "linux-amd64": "sha256:$1",
    "linux-arm64": "sha256:$1"
  }
}
EOF
}
mkmanifest "$UP"
MSHA=$(sum "$work/$REL.json")
for a in amd64 arm64; do cp "$work/updater" "$work/assets/aidenhq-updater-linux-$a"; done
cp "$work/$REL.json" "$work/assets/$REL.json"

# A baked copy of the installer for this fixture release, and the stubs it needs.
sed -e "s/^DEFAULT_RELEASE=.*/DEFAULT_RELEASE=$REL/" -e "s/^RELEASE_SHA256=\"\"/RELEASE_SHA256=\"$MSHA\"/" -e 's/^RELEASE_COMMIT=""/RELEASE_COMMIT="0123456789012345678901234567890123456789"/' "$here/install.sh" >"$work/install.sh"
cat >"$stubs/uname" <<EOF
#!/bin/sh
case "\$1" in -s) echo "\${FAKE_OS:-Linux}" ;; -m) echo x86_64 ;; *) echo x ;; esac
EOF
cat >"$stubs/df" <<EOF
#!/bin/sh
printf 'Filesystem 1024-blocks Used Available Capacity Mounted\n/dev/x 1 1 %s 1%% /\n' "\${FAKE_DISK_KB:-200000000}"
EOF
cat >"$stubs/sudo" <<EOF
#!/bin/sh
[ "\$1" != -n ] || shift
echo "\$*" >>"$work/log/sudo"
exec "\$@"
EOF
# Docker's own usage for an installed host: images, containers, volumes and build cache, ~19 GB.
cat >"$stubs/docker" <<EOF
#!/bin/sh
case "\$1 \$2" in "system df") [ -z "\${FAKE_DOCKER_COLD:-}" ] || exit 1; printf '12.4GB\n2.1GB\n3.6GB\n330.2MB\n0B\n' ;; esac
exit 0
EOF
cat >"$stubs/limactl" <<EOF
#!/bin/sh
echo "\$*" >>"$work/log/limactl"
case "\$1" in
  --version) echo "limactl version 2.3.0" ;;
  list) [ ! -e "$work/log/vm-up" ] || echo Running ;;
  --tty=false) case "\$2" in start) cp "\$5" "$work/log/template.yaml"; : >"$work/log/vm-up" ;; esac ;;
  shell) case "\$*" in *aidenhq-install.env*) cat >>"$work/log/vm-stdin" ;; *) cat >/dev/null 2>&1 || : ;; esac ;;
esac
exit 0
EOF
cat >"$stubs/curl" <<EOF
#!/bin/sh
# Records every URL; downloads nothing, except a Lima tarball the test planted and the release's files from $work/assets.
out=""
while [ \$# -gt 0 ]; do case "\$1" in -o) out="\$2"; shift ;; https://*) echo "\$1" >>"$work/log/curl"; url="\$1" ;; esac; shift; done
case "\${url:-}" in */releases/download/core-*) f="$work/assets/\${url##*/}"; [ -f "\$f" ] && { cp "\$f" "\$out"; exit 0; } ;; esac
# The distro's compare API (whether a tag's commit is on main) and a release file at its tag's commit (\$work/tagged first, else the asset).
case "\${url:-}" in https://api.github.com/repos/*/compare/*) printf '{\n  "url": "x",\n  "status": "%s",\n  "files": [\n    {\n      "status": "added"\n    }\n  ]\n}\n' "\${FAKE_COMPARE:-ahead}" >"\$out"; exit 0 ;; esac
case "\${url:-}" in https://raw.githubusercontent.com/*/main/core/stable.json) [ -f "$work/stable.json" ] && { cp "$work/stable.json" "\${out:-/dev/stdout}"; exit 0; } ;; esac
case "\${url:-}" in https://raw.githubusercontent.com/*/core/releases/*.json) f="$work/tagged/\${url##*/}"; [ -f "\$f" ] || f="$work/assets/\${url##*/}"; [ -f "\$f" ] && { cp "\$f" "\$out"; exit 0; } ;; esac
case "\${url:-}" in *lima-vm/lima*) [ -f "$work/fake-lima.tgz" ] && { cp "$work/fake-lima.tgz" "\$out"; exit 0; } ;; esac
exit 1
EOF
# The privileged steps never run here: install and mv do nothing, and env records the updater's call (and runs anything else).
printf '#!/bin/sh\ncase "$*" in *aidenhq-install-*) printf "%%s\\n" "$@" >"%s/log/secrets-install" ;; esac\nexit 0\n' "$work" >"$stubs/install"
# A BIN under late-bin/ is made by the install of its updater (the cutover's), as on a legacy host that has none yet.
cat >>"$stubs/install" <<EOF
case "\$*" in *late-bin/aidenhq-updater.new) cp "$work/fake-bin/aidenhq-updater" "$work/late-bin/aidenhq-updater" ;; esac
EOF
sed -i.bak '/^exit 0$/d' "$stubs/install" && rm -f "$stubs/install.bak" && echo 'exit 0' >>"$stubs/install"
# id -u as a non-root user when FAKE_UID says so (the sudo path, whoever runs the suite).
cat >"$stubs/id" <<'EOF'
#!/bin/sh
if [ "$1" = -u ] && [ -n "${FAKE_UID:-}" ]; then echo "$FAKE_UID"; else exec /usr/bin/id "$@"; fi
EOF
printf '#!/bin/sh\nexit 0\n' >"$stubs/mv"
cat >"$stubs/env" <<EOF
#!/bin/sh
case "\$1" in AIDENHQ_SECRETS_FILE=*)
  for a in "\$@"; do printf '%s\n' "\$a"; done >"$work/log/updater-env"
  shift 10; printf '%s\n' "\$*" >>"$work/log/installs"
  # The closing lines every install prints: a new one-time setup link each run.
  [ -z "\${FAKE_INSTALL_FAIL:-}" ] || { echo "install failed at release: x"; exit 1; }
  # A published updater that replaced itself and then could not rerun (it spawned the replaced file's old path): the new binary is on disk.
  if [ -e "$work/self-replace-once" ]; then rm -f "$work/self-replace-once"; echo "# replaced" >>"\$BIN_FILE"; echo "ENOENT: posix_spawn '\$BIN_FILE (deleted)'"; exit 1; fi
  printf 'AIDENHQ_EXPOSURE=local\nAIDENHQ_SETUP_URL=http://board.example/setup#%s\n' "\$(wc -l <"$work/log/installs" | tr -d ' ')"
  # The updater's own pick: the next release in the fake channel, which the fake updater's status then reports as running.
  if [ -s "$work/st/stops" ]; then head -n 1 "$work/st/stops" >"$work/st/running"; tail -n +2 "$work/st/stops" >"$work/st/stops.next"; /bin/mv "$work/st/stops.next" "$work/st/stops"; fi
  exit 0 ;;
esac
exec /usr/bin/env "\$@"
EOF
# tee never touches /run here: it records the bytes on stdin and the arguments.
cat >"$stubs/tee" <<EOF
#!/bin/sh
cat >"$work/log/tee-bytes"
for a in "\$@"; do printf '%s\n' "\$a"; done >"$work/log/tee-args"
exit 0
EOF
# The exit trap's rm of the secrets path is a no-op too; every other rm is the real one.
cat >"$stubs/rm" <<'EOF'
#!/bin/sh
case "$*" in *aidenhq-install-*) exit 0 ;; esac
exec /bin/rm "$@"
EOF
for c in sw_vers sysctl nc launchctl; do printf '#!/bin/sh\nexit 0\n' >"$stubs/$c"; done
cat >"$stubs/sw_vers" <<EOF
#!/bin/sh
echo 14.2
EOF
cat >"$stubs/sysctl" <<EOF
#!/bin/sh
case "\$2" in hw.ncpu) echo 8 ;; hw.memsize) echo 34359738368 ;; esac
EOF
printf '#!/bin/sh\nexit 1\n' >"$stubs/nc"
cat >"$stubs/launchctl" <<'EOF'
#!/bin/sh
case "$1" in print) exit 1 ;; esac
exit 0
EOF
chmod +x "$stubs"/*
printf 'MemTotal:       16000000 kB\n' >"$work/meminfo"
printf 'UBUNTU_CODENAME=noble\n' >"$work/os-release"
mkdir -p "$work/systemd"
run() { # args...: the baked installer with the stubs, fixture host files, the release assets behind the curl stub; output to $work/out
  PATH="$stubs:/usr/bin:/bin:/usr/sbin:/sbin" SYSTEMD_DIR="$work/systemd" MEMINFO="$work/meminfo" OS_RELEASE="$work/os-release" sh "${INSTALLER:-$work/install.sh}" "$@" >"$work/out" 2>&1 && rc=0 || rc=$?
  # A shell may keep an assignment made before a function call (INSTALLER=… run): it never reaches the next case.
  unset INSTALLER
  return "$rc"
}
has() { grep -q -- "$1" "$work/out"; }

# apt-get must exist for the "apt-based" check; a stub is enough.
printf '#!/bin/sh\nexit 0\n' >"$stubs/apt-get"; chmod +x "$stubs/apt-get"

# 1. A host that fits and a release that checks out: --dry-run passes and changes nothing.
rm -f "$work/log/updater-ran"
if run --dry-run && has "checks out" && [ ! -e "$work/log/updater-ran" ]; then ok "dry run: the release checks out, nothing is installed or run"; else bad "dry run: $(cat "$work/out")"; fi

# 2. A manifest whose sha256 differs from the baked one is refused.
cp "$work/$REL.json" "$work/assets/$REL.json.good"
printf '{ "release": "%s", "updater": {} }\n' "$REL" >"$work/assets/$REL.json"
if run --dry-run; then bad "a tampered manifest passed"; elif has "this installer was built with"; then ok "a manifest with another sha256 is refused"; else bad "tampered manifest: $(cat "$work/out")"; fi
cp "$work/assets/$REL.json.good" "$work/assets/$REL.json"

# 3. An updater binary whose sha256 differs from the manifest is refused, and never run.
printf '#!/bin/sh\necho ran >"%s/log/tampered-ran"\n' "$work" >"$work/assets/aidenhq-updater-linux-amd64"
chmod +x "$work/assets/aidenhq-updater-linux-amd64"
if run; then bad "a tampered updater passed"; elif has "refusing to run it" && [ ! -e "$work/log/tampered-ran" ]; then ok "an updater binary with another sha256 is refused before it runs"; else bad "tampered updater: $(cat "$work/out")"; fi
cp "$work/updater" "$work/assets/aidenhq-updater-linux-amd64"

# 3b. The owner's name reaches the updater whole (it holds a space), so the first-run page can prefill it.
if (AIDENHQ_OWNER_NAME="Ada Lovelace"; export AIDENHQ_OWNER_NAME; run) && grep -qx 'AIDENHQ_OWNER_NAME=Ada Lovelace' "$work/log/updater-env"; then ok "AIDENHQ_OWNER_NAME reaches the updater whole"; else bad "owner name: $(cat "$work/out") / $(cat "$work/log/updater-env" 2>/dev/null)"; fi

# 3b1. The telemetry opt-out and the host kind reach the updater (empty when unset, so the updater treats them as absent).
if (AIDENHQ_TELEMETRY=off; DO_NOT_TRACK=1; export AIDENHQ_TELEMETRY DO_NOT_TRACK; run) && grep -qx 'AIDENHQ_TELEMETRY=off' "$work/log/updater-env" && grep -qx 'DO_NOT_TRACK=1' "$work/log/updater-env" && grep -qx 'AIDENHQ_HOST_KIND=' "$work/log/updater-env"; then ok "AIDENHQ_TELEMETRY and DO_NOT_TRACK reach the updater"; else bad "telemetry env: $(cat "$work/out") / $(cat "$work/log/updater-env" 2>/dev/null)"; fi

# 3b2. The operator's SSH session reaches the updater (sudo drops SSH_CONNECTION), for the install and for --link, so a local
# install's printed tunnel names this host.
if (SSH_CONNECTION="198.51.100.2 51000 203.0.113.9 22"; export SSH_CONNECTION; run) && grep -qx 'AIDENHQ_SSH_CONNECTION=198.51.100.2 51000 203.0.113.9 22' "$work/log/updater-env"; then ok "SSH_CONNECTION reaches the updater as AIDENHQ_SSH_CONNECTION"; else bad "ssh connection: $(cat "$work/out") / $(cat "$work/log/updater-env" 2>/dev/null)"; fi
# shellcheck disable=SC2016 # expands in the generated updater, not here
printf '#!/bin/sh\nprintf "%%s\\n" "$AIDENHQ_SSH_CONNECTION" "$@" >"%s/log/link-env"\n' "$work" >"$work/fake-updater"; chmod +x "$work/fake-updater"
if (SSH_CONNECTION="198.51.100.2 51000 203.0.113.9 2222" BIN="$work/fake-updater"; export SSH_CONNECTION BIN; run --link) && [ "$(cat "$work/log/link-env")" = "$(printf '198.51.100.2 51000 203.0.113.9 2222\nlink')" ]; then ok "--link passes SSH_CONNECTION to the updater's link verb"; else bad "--link ssh connection: $(cat "$work/out") / $(cat "$work/log/link-env" 2>/dev/null)"; fi

# 3c. The key is written byte-for-byte by tee, never parsed by a shell or shown in argv: a quote and a $(...) survive as text.
secret="sk-or-v1-O'Brien-\$(touch $work/pwned)"
printf '%s' "$secret" >"$work/secret.expected"
rm -f "$work/log/tee-bytes" "$work/log/tee-args" "$work/log/updater-env" "$work/log/secrets-install" "$work/pwned"
if (OPENROUTER_KEY="$secret"; export OPENROUTER_KEY; run) && [ ! -e "$work/pwned" ] \
  && cmp -s "$work/secret.expected" "$work/log/tee-bytes" \
  && ! grep -q 'sk-or\|touch' "$work/log/tee-args" \
  && grep -qx -- '-m' "$work/log/secrets-install" && grep -qx -- '0600' "$work/log/secrets-install" \
  && grep -qx -- '/run/aidenhq-install-secrets' "$work/log/secrets-install" \
  && grep -qx 'AIDENHQ_SECRETS_FILE=/run/aidenhq-install-secrets' "$work/log/updater-env"; then
  ok "a key with a quote and a \$(...) reaches tee byte-for-byte, the file is made 0600, and the updater gets AIDENHQ_SECRETS_FILE"
else
  bad "secret write: $(cat "$work/out") / tee: $(cat "$work/log/tee-bytes" 2>/dev/null) / args: $(cat "$work/log/tee-args" 2>/dev/null) / install: $(cat "$work/log/secrets-install" 2>/dev/null) / env: $(cat "$work/log/updater-env" 2>/dev/null)"
fi

# 3d. TS_AUTHKEY goes to its own 0600 file by tee (never argv), and the updater is told where; --no-tailscale drops it.
rm -f "$work/log/tee-bytes" "$work/log/tee-args" "$work/log/updater-env" "$work/log/secrets-install"
if (TS_AUTHKEY="tskey-auth-xyz"; export TS_AUTHKEY; run) \
  && [ "$(cat "$work/log/tee-bytes")" = "tskey-auth-xyz" ] && ! grep -q tskey-auth "$work/log/tee-args" \
  && grep -qx -- '/run/aidenhq-install-tskey' "$work/log/secrets-install" \
  && grep -qx 'AIDENHQ_TS_AUTHKEY_FILE=/run/aidenhq-install-tskey' "$work/log/updater-env" && grep -qx 'AIDENHQ_SECRETS_FILE=' "$work/log/updater-env"; then
  ok "TS_AUTHKEY reaches its own root-only file and the updater, never argv, and the OpenRouter file is not made for it"
else bad "tskey: $(cat "$work/out") / $(cat "$work/log/updater-env" 2>/dev/null)"; fi
rm -f "$work/log/tee-bytes" "$work/log/updater-env"
if (TS_AUTHKEY="tskey-auth-xyz"; export TS_AUTHKEY; run --no-tailscale) && [ ! -e "$work/log/tee-bytes" ] && grep -qx 'AIDENHQ_TS_AUTHKEY_FILE=' "$work/log/updater-env"; then ok "--no-tailscale writes no Tailscale key"; else bad "no-tailscale key: $(cat "$work/out")"; fi

# 3e. The updater is told the baked release name, so it installs the release this installer was checked against.
run || true
if grep -qx -- "--release" "$work/log/updater-env" && grep -qx "$REL" "$work/log/updater-env"; then ok "the updater gets the baked release name"; else bad "release arg: $(cat "$work/log/updater-env" 2>/dev/null)"; fi

# 3f. A host that already runs the core is not pinned to the baked release: the updater's stop selection decides (a rerun on a host
#     below a stop must not jump past it).
rm -f "$work/log/updater-env"; : >"$work/core-state-rerun.json"
if (CORE_STATE="$work/core-state-rerun.json"; export CORE_STATE; run) && [ -s "$work/log/updater-env" ] && ! grep -qx -- "--release" "$work/log/updater-env" && ! grep -qx "$REL" "$work/log/updater-env"; then ok "a rerun on a core host leaves the release to the updater's stop selection"; else bad "rerun pin: $(cat "$work/out") / $(cat "$work/log/updater-env" 2>/dev/null)"; fi

# 4. Host refusals, each named: not systemd, not apt, not noble/resolute/trixie, little RAM, little disk.
rmdir "$work/systemd"
if run --dry-run; then bad "a non-systemd host passed"; elif has "does not run systemd"; then ok "a host without systemd is refused"; else bad "systemd: $(cat "$work/out")"; fi
mkdir -p "$work/systemd"
printf 'UBUNTU_CODENAME=jammy\n' >"$work/os-release"
if run --dry-run; then bad "jammy passed"; elif has "not supported: use Ubuntu 24.04 (noble), Ubuntu 26.04 (resolute) or Debian 13 (trixie)"; then ok "an unsupported release is refused"; else bad "os: $(cat "$work/out")"; fi
printf 'UBUNTU_CODENAME=resolute\n' >"$work/os-release"
if run --dry-run; then ok "resolute is accepted"; else bad "resolute refused: $(cat "$work/out")"; fi
# Debian sets VERSION_CODENAME only.
printf 'ID=debian\nVERSION_CODENAME=trixie\n' >"$work/os-release"
if run --dry-run; then ok "trixie is accepted"; else bad "trixie refused: $(cat "$work/out")"; fi
printf 'VERSION_CODENAME=bookworm\n' >"$work/os-release"
if run --dry-run; then bad "bookworm passed"; elif has "'bookworm' is not supported"; then ok "Debian 12 is refused by its VERSION_CODENAME"; else bad "bookworm: $(cat "$work/out")"; fi
printf 'UBUNTU_CODENAME=noble\n' >"$work/os-release"
printf 'MemTotal:       2000000 kB\n' >"$work/meminfo"
if run --dry-run; then bad "2 GB passed"; elif has "less than 6 GB of RAM"; then ok "less than 6 GB of RAM is refused"; else bad "ram: $(cat "$work/out")"; fi
printf 'MemTotal:       16000000 kB\n' >"$work/meminfo"
if (FAKE_DISK_KB=1000000; export FAKE_DISK_KB; run --dry-run); then bad "1 GB disk passed"; elif has "less than 60 GB free"; then ok "less than 60 GB of free disk is refused"; else bad "disk: $(cat "$work/out")"; fi
# A rerun on an installed host counts what it already holds in Docker toward the minimum: 52 GB free plus ~19 GB installed
# passes, while a fresh host (no updater at $BIN) at 52 GB free is still refused. A cold Docker falls back to the raw figure.
mkdir -p "$work/installed"; : >"$work/installed/aidenhq-updater"
if (BIN="$work/installed/aidenhq-updater"; export BIN; FAKE_DISK_KB=54525952; export FAKE_DISK_KB; run --dry-run) && ! has "less than 60 GB free"; then ok "a rerun at 52 GB free with 19 GB already installed passes the 60 GB minimum"; else bad "installed rerun: $(cat "$work/out")"; fi
if (BIN="$work/installed/aidenhq-updater"; export BIN; FAKE_DISK_KB=54525952; FAKE_DOCKER_COLD=1; export FAKE_DISK_KB FAKE_DOCKER_COLD; run --dry-run); then bad "a cold Docker let a 52 GB host pass"; elif has "less than 60 GB free"; then ok "with Docker unreadable, an installed host is checked on raw free space"; else bad "cold docker: $(cat "$work/out")"; fi
if (BIN="$work/none/aidenhq-updater"; export BIN; FAKE_DISK_KB=54525952; export FAKE_DISK_KB; run --dry-run); then bad "a fresh host at 52 GB passed"; elif has "less than 60 GB free on /var/lib (52 GB)"; then ok "a fresh host at 52 GB free is still refused with the existing message"; else bad "fresh 52 GB: $(cat "$work/out")"; fi
if (APT_GET=aidenhq-no-such-apt-get; export APT_GET; run --dry-run); then bad "a non-apt host passed"; elif has "not an apt-based system"; then ok "a host without apt is refused"; else bad "apt: $(cat "$work/out")"; fi

# 5. --one-click needs the setup token's hash.
if run --one-click --dry-run; then bad "--one-click without a hash passed"; elif has "needs --setup-token-hash"; then ok "--one-click without the token hash is refused"; else bad "one-click: $(cat "$work/out")"; fi
if run --exposure cloudflare --dry-run; then bad "--exposure cloudflare passed"; elif has "--exposure is auto, local, public or tailscale"; then ok "--exposure cloudflare is refused"; else bad "cloudflare: $(cat "$work/out")"; fi

# 5b. A legacy install (its kernel unit and checkout) asked for a release past a checkpoint (its manifest's min_from) is moved onto the
#     new core by the installer itself, through the cutover release that imports exactly the product it applied (the first in the
#     min_from chain whose manifest's `legacy` is <checkout>/data/applied-product), then taken on through the stops to the release.
#     The chain is PAST -> CK (no cutover) -> CUT (the cutover). A move the updater recorded and has not settled is carried on, never
#     started again. Nothing the installer says asks for a root or updater command.
CUT=core-2026.12.10.22 CK=core-2026.12.13 PAST=core-2026.12.27
LSHA=0123456789012345678901234567890123456789
sed "s/\"release\": \"$REL\"/\"release\": \"$CUT\",\n  \"legacy\": \"$LSHA\"/" "$work/$REL.json" >"$work/assets/$CUT.json"
sed "s/\"release\": \"$REL\"/\"release\": \"$CK\",\n  \"min_from\": \"$CUT\"/" "$work/$REL.json" >"$work/assets/$CK.json"
sed "s/\"release\": \"$REL\"/\"release\": \"$PAST\",\n  \"min_from\": \"$CK\"/" "$work/$REL.json" >"$work/assets/$PAST.json"
# The installer get.aidenhq.ai would serve once PAST is the newest: baked for PAST.
sed -e "s/^DEFAULT_RELEASE=.*/DEFAULT_RELEASE=$PAST/" -e "s/^RELEASE_SHA256=\"\"/RELEASE_SHA256=\"$(sum "$work/assets/$PAST.json")\"/" "$here/install.sh" >"$work/install-past.sh"
mkdir -p "$work/legacy-home/.config/systemd/user" "$work/legacy-home/aidenhq/ops" "$work/legacy-home/aidenhq/data" "$work/tagged" "$work/fake-bin"
: >"$work/legacy-home/.config/systemd/user/aidenhq-kernel.service"
LROOT="$work/legacy-home/aidenhq"
# The fake core updater: status reports $work/st/running; cutover records its call and, like the real verb, writes its journal
# (JSON.stringify(state, null, 2)) and, on a good move, the core's state file.
cat >"$work/fake-bin/aidenhq-updater" <<EOF
#!/bin/sh
printf '%s\n' "\$*" >>"$work/log/bin"
case "\$1" in
  selftest) exit 0 ;;
  status) [ ! -f "\$0.status-hook" ] || . "\$0.status-hook"; r=\$(cat "$work/st/running" 2>/dev/null); if [ -n "\$r" ]; then printf '{\n  "running": "%s",\n  "phase": "good"\n}\n' "\$r"; else printf '{\n  "running": null,\n  "phase": "none"\n}\n'; fi ;;
  cutover)
    ls -ld "\$CORE_DATA" | cut -c1-10 >>"$work/log/data-root-mode"
    case "\$*" in *--rollback*) end=rolled_back ;; *) end=\${FAKE_CUTOVER:-good} ;; esac
    printf '{\n  "phase": "%s",\n  "legacyRoot": "%s",\n  "owner": null,\n  "to": {\n    "format": 1,\n    "notes": {\n      "release": "core-2026.1.1"\n    },\n    "release": "%s"\n  },\n  "settled": true,\n  "why": "x"\n}\n' "\$end" "\$3" "\$5" >"$work/st/cutover.json"
    echo "cutover: \$end"
    [ "\$end" = good ] || exit 1
    : >"$work/st/state.json"; echo "\$5" >"$work/st/running" ;;
esac
exit 0
EOF
chmod +x "$work/fake-bin/aidenhq-updater"
# The util-linux flock and git ls-remote: flock records the lock it took and runs the command; ls-remote answers a tag's commit.
cat >"$stubs/flock" <<EOF
#!/bin/sh
[ "\$1" != -w ] || shift 2
echo "\$1" >>"$work/log/flock"; shift
exec "\$@"
EOF
cat >"$stubs/git" <<EOF
#!/bin/sh
echo "\$*" >>"$work/log/git"
for a in "\$@"; do case "\$a" in refs/tags/*) [ -n "\${FAKE_NO_TAG:-}" ] || printf '%s\trefs/tags/%s\n' fedcba9876543210fedcba9876543210fedcba98 "\${a#refs/tags/}"; exit 0 ;; esac; done
exit 0
EOF
chmod +x "$stubs/flock" "$stubs/git"
# The core data root the move opens (/var/lib/aidenhq on a host): a work directory here.
CORE_DATA="$work/data-default"; export CORE_DATA
# shellcheck disable=SC2012 # the mode string of one known directory
mode() { ls -ld "$1" | cut -c1-10; }
journal() { # phase settled root to: a journal as the updater writes it
  printf '{\n  "phase": "%s",\n  "legacyRoot": "%s",\n  "owner": null,\n  "connections": {},\n  "to": {\n    "format": 1,\n    "release": "%s",\n    "updater": {\n      "linux-amd64": "sha256:%s"\n    }\n  },\n  "manifestSha256": "%s",\n  "settled": %s,\n  "last": null,\n  "why": null\n}\n' "$1" "$3" "$4" "$UP" "$MSHA" "$2" >"$work/st/cutover.json"
}
# A fresh legacy host: no core state, the legacy checkout at LSHA, the fake channel holding CK then PAST after the cutover.
fresh_legacy() {
  rm -rf "$work/st" "$work/log/bin" "$work/log/installs" "$work/log/git" "$work/log/curl" "$work/log/updater-env" "$work/log/flock"
  mkdir -p "$work/st"; printf '%s\n%s\n' "$CK" "$PAST" >"$work/st/stops"
  printf '%s\n' "$LSHA" >"$LROOT/data/applied-product"
}
legacy() { (LEGACY_HOMES="$work/legacy-home" CORE_STATE="$work/st/state.json" BIN="$work/fake-bin/aidenhq-updater"; export LEGACY_HOMES CORE_STATE BIN; run "$@") && rc=0 || rc=$?; unset INSTALLER; return "$rc"; }
no_command_text() { ! grep -v '^cutover: ' "$work/out" | grep -q 'sudo \|aidenhq-updater '; }

fresh_legacy
if INSTALLER="$work/install-past.sh" legacy \
  && [ "$(grep -c '^cutover ' "$work/log/bin")" = 1 ] && grep -qx "cutover --legacy-root $LROOT --release $CUT" "$work/log/bin" \
  && grep -q "refs/tags/$CUT" "$work/log/git" && grep -q "compare/fedcba9876543210fedcba9876543210fedcba98...main" "$work/log/curl" \
  && grep -q "raw.githubusercontent.com/.*/fedcba9876543210fedcba9876543210fedcba98/core/releases/$CUT.json" "$work/log/curl" \
  && [ "$(cat "$work/log/installs")" = "$(printf 'install --exposure auto\ninstall --exposure auto\ninstall --exposure auto')" ] \
  && [ "$(cat "$work/st/running")" = "$PAST" ] && no_command_text \
  && [ "$(grep -c '^AIDENHQ_SETUP_URL=' "$work/out")" = 1 ] && [ "$(tail -n 1 "$work/out")" = "AIDENHQ_SETUP_URL=http://board.example/setup#3" ]; then
  ok "a legacy host is moved through the cutover release (its updater checked at its tag), then taken through the stops to the newest; one setup link"
else bad "legacy move: $(cat "$work/out") / bin: $(cat "$work/log/bin" 2>/dev/null) / installs: $(cat "$work/log/installs" 2>/dev/null)"; fi
if [ -s "$work/log/flock" ] && grep -qx "$work/st/lock" "$work/log/flock"; then ok "the journal is read again under the updater's lock after the move"; else bad "journal lock: $(cat "$work/log/flock" 2>/dev/null)"; fi

# A named release on a legacy host: the move, the stops up to its own checkpoint, then the release itself.
fresh_legacy
if legacy --release "$PAST" --release-file "$work/assets/$PAST.json" && grep -qx "cutover --legacy-root $LROOT --release $CUT" "$work/log/bin" \
  && [ "$(cat "$work/log/installs")" = "$(printf 'install --exposure auto\ninstall --exposure auto --release %s' "$PAST")" ]; then
  ok "a named release past the checkpoint: the move, the stop before it, then the release"
else bad "named release: $(cat "$work/out") / installs: $(cat "$work/log/installs" 2>/dev/null)"; fi

# A requested release that carries the cutover itself is the one moved through.
BR=core-2026.12.10.23
sed "s/\"release\": \"$CUT\",/\"release\": \"$BR\",\n  \"min_from\": \"$CUT\",/" "$work/assets/$CUT.json" >"$work/assets/$BR.json"
fresh_legacy; : >"$work/st/stops"
if legacy --release "$BR" --release-file "$work/assets/$BR.json" && grep -qx "cutover --legacy-root $LROOT --release $BR" "$work/log/bin"; then ok "a requested release that itself carries the cutover is the one moved through"; else bad "requested bridge: $(cat "$work/out")"; fi

# A published re-cut of the cutover release (RECUTS) that imports the same product is the one moved through; one that imports another
# product, or is not published yet, leaves the move on the cutover release itself.
RE=core-2026.12.10.26
sed "s/\"release\": \"$CUT\",/\"release\": \"$RE\",/" "$work/assets/$CUT.json" >"$work/assets/$RE.json"
fresh_legacy
if INSTALLER="$work/install-past.sh" legacy && grep -qx "cutover --legacy-root $LROOT --release $RE" "$work/log/bin" && grep -q "refs/tags/$RE" "$work/log/git" \
  && [ "$(cat "$work/st/running")" = "$PAST" ]; then ok "a published re-cut of the cutover release is the one moved through, then the stops to the newest"
else bad "re-cut move: $(cat "$work/out") / bin: $(cat "$work/log/bin" 2>/dev/null)"; fi
sed "s/\"legacy\": \"$LSHA\"/\"legacy\": \"$(printf '%040d' 7)\"/" "$work/assets/$CUT.json" | sed "s/\"release\": \"$CUT\",/\"release\": \"$RE\",/" >"$work/assets/$RE.json"
fresh_legacy
if INSTALLER="$work/install-past.sh" legacy && grep -qx "cutover --legacy-root $LROOT --release $CUT" "$work/log/bin"; then ok "a re-cut that imports another product leaves the move on the cutover release"; else bad "re-cut, other product: $(cat "$work/out")"; fi
# A legacy host that names a release older than the re-cut is moved through the cutover release, never past what it asked for.
sed "s/\"release\": \"$CUT\",/\"release\": \"$RE\",/" "$work/assets/$CUT.json" >"$work/assets/$RE.json"
fresh_legacy; : >"$work/st/stops"
sed "s/\"release\": \"$REL\"/\"release\": \"$BR\",\n  \"min_from\": \"$CUT\"/" "$work/$REL.json" >"$work/before-re.json"
if legacy --release "$BR" --release-file "$work/before-re.json" && grep -qx "cutover --legacy-root $LROOT --release $CUT" "$work/log/bin"; then ok "a requested release older than the re-cut is moved through the cutover release, never past it"; else bad "requested release before the re-cut: $(cat "$work/out")"; fi
rm -f "$work/assets/$RE.json"

# The dry run on a legacy host says what a real run does, and changes nothing (no tag read, no updater, no move, no install).
fresh_legacy
if INSTALLER="$work/install-past.sh" legacy --dry-run && has "moves it onto the new core through $CUT" && has "checks out" \
  && [ ! -e "$work/log/bin" ] && [ ! -e "$work/log/git" ] && [ ! -e "$work/log/installs" ] && [ ! -e "$work/st/lock" ] && no_command_text; then
  ok "the dry run on a legacy host names the move and changes nothing"
else bad "legacy dry run: $(cat "$work/out") / bin: $(cat "$work/log/bin" 2>/dev/null)"; fi

# A recorded move the updater has not settled is carried on, on the release and checkout it recorded (the legacy unit is gone and the
# core state file exists by then), and never started again: no tag read, no updater download, one cutover.
fresh_legacy; : >"$work/st/state.json"; : >"$work/st/lock"; journal reopening false "$LROOT" "$CUT"; echo "$CUT" >"$work/st/running"
if (LEGACY_HOMES="$work/none" CORE_STATE="$work/st/state.json" BIN="$work/fake-bin/aidenhq-updater"; export LEGACY_HOMES CORE_STATE BIN; INSTALLER="$work/install-past.sh" run) \
  && [ "$(grep -c '^cutover ' "$work/log/bin")" = 1 ] && grep -qx "cutover --legacy-root $LROOT --release $CUT" "$work/log/bin" \
  && [ ! -e "$work/log/git" ] && ! grep -q "download/$CUT/aidenhq-updater" "$work/log/curl" && grep -qx "$work/st/lock" "$work/log/flock" \
  && [ "$(cat "$work/st/running")" = "$PAST" ] && no_command_text; then
  ok "an unsettled recorded move is carried on (its recorded release and checkout, read under the lock), then on to the newest"
else bad "resume: $(cat "$work/out") / bin: $(cat "$work/log/bin" 2>/dev/null) / git: $(cat "$work/log/git" 2>/dev/null)"; fi
# The recorded move is carried on before anything else: a release this installer can't fetch doesn't hold it up.
sed -e "s/^DEFAULT_RELEASE=.*/DEFAULT_RELEASE=core-2026.12.30/" -e "s/^RELEASE_SHA256=\"\"/RELEASE_SHA256=\"$(printf '%064d' 0)\"/" "$here/install.sh" >"$work/install-gone.sh"
fresh_legacy; : >"$work/st/state.json"; journal frozen false "$LROOT" "$CUT"
if (LEGACY_HOMES="$work/none" CORE_STATE="$work/st/state.json" BIN="$work/fake-bin/aidenhq-updater"; export LEGACY_HOMES CORE_STATE BIN; INSTALLER="$work/install-gone.sh" run); then bad "a release that can't be fetched passed"
elif grep -qx "cutover --legacy-root $LROOT --release $CUT" "$work/log/bin" && has "could not download"; then ok "a recorded move is carried on before the release is fetched"
else bad "resume first: $(cat "$work/out") / bin: $(cat "$work/log/bin" 2>/dev/null)"; fi
# Once moved, the legacy bridge's root trigger goes, as its own cleanup does it.
fresh_legacy; mkdir -p "$work/units"; : >"$work/units/aidenhq-cutover.service"; : >"$work/units/aidenhq-cutover.path"; : >"$work/cutover-runner"
printf '#!/bin/sh\necho "$*" >>"%s/log/systemctl"\n' "$work" >"$stubs/systemctl"; chmod +x "$stubs/systemctl"; rm -f "$work/log/systemctl"
if (UNIT_DIR="$work/units" CUTOVER_RUNNER="$work/cutover-runner"; export UNIT_DIR CUTOVER_RUNNER; INSTALLER="$work/install-past.sh" legacy) \
  && [ ! -e "$work/units/aidenhq-cutover.service" ] && [ ! -e "$work/units/aidenhq-cutover.path" ] && [ ! -e "$work/cutover-runner" ] \
  && grep -qx "disable --now aidenhq-cutover.path aidenhq-cutover.service" "$work/log/systemctl"; then ok "after the move the legacy bridge's trigger is disabled and removed"
else bad "trigger: $(cat "$work/out") / $(cat "$work/log/systemctl" 2>/dev/null)"; fi
rm -f "$stubs/systemctl"
fresh_legacy; journal verified false "$LROOT" "$CUT"
if INSTALLER="$work/install-past.sh" legacy --dry-run && has "is recorded at verified" && ! has "moves it onto the new core through" && [ ! -e "$work/log/bin" ]; then ok "the dry run names a recorded move and changes nothing"; else bad "resume dry run: $(cat "$work/out")"; fi

# A rollback that failed (failed_hard) runs its rollback again; the run then stops, saying legacy runs as before.
fresh_legacy; journal failed_hard true "$LROOT" "$CUT"
if INSTALLER="$work/install-past.sh" legacy; then bad "a failed_hard move went on to install"
elif grep -qx "cutover --legacy-root $LROOT --release $CUT --rollback" "$work/log/bin" && has "rolled back" && [ ! -e "$work/log/installs" ] && no_command_text; then ok "a recorded failed rollback is run again, and the run stops saying so"
else bad "failed_hard: $(cat "$work/out") / bin: $(cat "$work/log/bin" 2>/dev/null)"; fi

# A move that stops (here: rolled back) ends the run with a plain line and no command to type; nothing is installed after it.
fresh_legacy
if (FAKE_CUTOVER=rolled_back; export FAKE_CUTOVER; INSTALLER="$work/install-past.sh" legacy); then bad "a rolled-back move went on"
elif has "was rolled back" && [ ! -e "$work/log/installs" ] && no_command_text; then ok "a move that rolls back stops the run plainly, with no command to type"
else bad "rolled back: $(cat "$work/out")"; fi

# A settled move (good) is a core host: no move, the updater's own selection.
fresh_legacy; : >"$work/st/state.json"; journal good true "$LROOT" "$CUT"; echo "$PAST" >"$work/st/running"
if INSTALLER="$work/install-past.sh" legacy && { [ ! -e "$work/log/bin" ] || ! grep -q '^cutover' "$work/log/bin"; }; then ok "a settled move is left alone"; else bad "settled: $(cat "$work/out")"; fi

# A journal that does not read is never taken for "no move".
fresh_legacy; printf '{ "phase": ' >"$work/st/cutover.json"
if INSTALLER="$work/install-past.sh" legacy; then bad "an unreadable journal passed"; elif has "does not read" && [ ! -e "$work/log/bin" ]; then ok "an unreadable journal stops the run, nothing changed"; else bad "bad journal: $(cat "$work/out")"; fi

# The cutover must import exactly what this host applied; a tag off the distro's main, or an updater whose sha256 differs from the
# release file at the tag, is refused before anything runs.
fresh_legacy; printf '%s\n' 1111111111111111111111111111111111111111 >"$LROOT/data/applied-product"
if INSTALLER="$work/install-past.sh" legacy; then bad "a cutover for another product was taken"
elif has "no release on the way to $PAST imports that product" && [ ! -e "$work/log/bin" ] && [ ! -e "$work/log/git" ] && no_command_text; then ok "a cutover release for another legacy product is not used"
else bad "product mismatch: $(cat "$work/out")"; fi
fresh_legacy; rm -f "$LROOT/data/applied-product"
if INSTALLER="$work/install-past.sh" legacy; then bad "a legacy host with no applied product moved"; elif has "records no product it applied" && [ ! -e "$work/log/bin" ]; then ok "a legacy host that records no applied product is told so, nothing changed"; else bad "no product: $(cat "$work/out")"; fi
fresh_legacy
if (FAKE_COMPARE=behind; export FAKE_COMPARE; INSTALLER="$work/install-past.sh" legacy); then bad "a tag off main passed"; elif has "is not on" && [ ! -e "$work/log/bin" ]; then ok "a cutover release whose tag is not on main is refused before anything runs"; else bad "off main: $(cat "$work/out")"; fi
fresh_legacy
if (FAKE_NO_TAG=1; export FAKE_NO_TAG; INSTALLER="$work/install-past.sh" legacy); then bad "an untagged release passed"; elif has "has no tag" && [ ! -e "$work/log/bin" ]; then ok "a cutover release with no tag is refused"; else bad "no tag: $(cat "$work/out")"; fi
fresh_legacy; sed "s/sha256:$UP/sha256:$(printf '%064d' 0)/" "$work/assets/$CUT.json" >"$work/tagged/$CUT.json"
if INSTALLER="$work/install-past.sh" legacy; then bad "an updater the tagged release file does not name passed"; elif has "refusing to run it" && [ ! -e "$work/log/bin" ]; then ok "the cutover's updater is checked against the release file at its tag"; else bad "tagged digest: $(cat "$work/out")"; fi
rm -f "$work/tagged/$CUT.json"

# When no release in the chain carries the cutover, the legacy install is told so.
sed "/\"legacy\":/d" "$work/assets/$CUT.json" >"$work/assets/$CUT.json.nolegacy"
cp "$work/assets/$CUT.json" "$work/assets/$CUT.json.good"; cp "$work/assets/$CUT.json.nolegacy" "$work/assets/$CUT.json"
fresh_legacy
if INSTALLER="$work/install-past.sh" legacy; then bad "a legacy install was let through when no release carries the cutover"
elif has "no published release carries the legacy cutover any more" && [ ! -e "$work/log/bin" ] && no_command_text; then ok "when no release in the chain carries the cutover, a legacy install is told so"; else bad "no cutover in chain: $(cat "$work/out")"; fi
cp "$work/assets/$CUT.json.good" "$work/assets/$CUT.json"

# Not a legacy host, a core host with a legacy leftover, a leftover unit without its checkout, a release with no checkpoint.
if (CORE_STATE="$work/no-core-state.json"; LEGACY_HOMES="$work/none"; export CORE_STATE LEGACY_HOMES; run --dry-run --release "$PAST" --release-file "$work/assets/$PAST.json"); then ok "a host with no legacy install installs a release past the checkpoint"; else bad "fresh past checkpoint: $(cat "$work/out")"; fi
: >"$work/core-state.json"
if (LEGACY_HOMES="$work/legacy-home" CORE_STATE="$work/core-state.json"; export LEGACY_HOMES CORE_STATE; run --dry-run --release "$PAST" --release-file "$work/assets/$PAST.json") && ! has "new core through"; then ok "a core host with a legacy leftover is left to the updater's own rule"; else bad "core host: $(cat "$work/out")"; fi
mkdir -p "$work/my aiden/ops" "$work/my aiden/data"; printf '%s\n' "$LSHA" >"$work/my aiden/data/applied-product"; printf 'AIDENHQ_DIR=%s\n' "$work/my aiden" >"$work/legacy-home/.config/aidenhq-checkout.env"
fresh_legacy
if INSTALLER="$work/install-past.sh" legacy && grep -qx "cutover --legacy-root $work/my aiden --release $CUT" "$work/log/bin"; then ok "a legacy install with a custom checkout is found by its unit and moved from that checkout"; else bad "custom checkout: $(cat "$work/out") / $(cat "$work/log/bin" 2>/dev/null)"; fi
printf 'AIDENHQ_DIR=%s\n' "$work/gone" >"$work/legacy-home/.config/aidenhq-checkout.env"
if legacy --dry-run --release "$PAST" --release-file "$work/assets/$PAST.json" && ! has "new core through"; then ok "a leftover legacy unit with no checkout does not block an install"; else bad "leftover unit: $(cat "$work/out")"; fi
rm -f "$work/legacy-home/.config/aidenhq-checkout.env"
if legacy --dry-run && ! has "new core through"; then ok "a release with no min_from is installable on a legacy host"; else bad "checkpoint release: $(cat "$work/out")"; fi

# A core host below a stop: one installer run takes every stop to the newest (the updater's own pick each time, never a pinned name).
rm -rf "$work/st" "$work/log/installs"; mkdir -p "$work/st"; : >"$work/st/state.json"; echo "$CUT" >"$work/st/running"; printf '%s\n%s\n' "$CK" "$PAST" >"$work/st/stops"
if (CORE_STATE="$work/st/state.json" BIN="$work/fake-bin/aidenhq-updater" LEGACY_HOMES="$work/none"; export CORE_STATE BIN LEGACY_HOMES; INSTALLER="$work/install-past.sh" run) \
  && [ "$(cat "$work/log/installs")" = "$(printf 'install --exposure auto\ninstall --exposure auto\ninstall --exposure auto')" ] && [ "$(cat "$work/st/running")" = "$PAST" ] \
  && [ "$(grep -c '^AIDENHQ_SETUP_URL=' "$work/out")" = 1 ] && has 'AIDENHQ_SETUP_URL=http://board.example/setup#3'; then
  ok "a core host below a stop takes every stop to the newest in one run, and shows only the last run's setup link"
else bad "core stops: $(cat "$work/out") / $(cat "$work/log/installs" 2>/dev/null)"; fi
# A channel tip that can't be read again once reached is unknown: the updater's pick decides (here it moves on to NEXT).
rm -rf "$work/st" "$work/log/installs"; mkdir -p "$work/st"; : >"$work/st/state.json"; echo "$CUT" >"$work/st/running"; printf '%s\n%s\n' "$CK" core-2026.12.29 >"$work/st/stops"
printf '{\n  "newest": "%s",\n  "stops": []\n}\n' "$CK" >"$work/stable.json"
cat >"$work/fake-bin/aidenhq-updater.status-hook" <<EOF
rm -f "$work/stable.json"
EOF
if (CORE_STATE="$work/st/state.json" BIN="$work/fake-bin/aidenhq-updater" LEGACY_HOMES="$work/none"; export CORE_STATE BIN LEGACY_HOMES; INSTALLER="$work/install-past.sh" run) \
  && [ "$(cat "$work/st/running")" = core-2026.12.29 ]; then ok "a channel tip that can't be read again is not taken as reached"
else bad "tip refresh: $(cat "$work/out") / $(cat "$work/log/installs" 2>/dev/null)"; fi
rm -f "$work/fake-bin/aidenhq-updater.status-hook"
# A channel that moved past the release this installer was made for: the run follows it to the channel's newest.
rm -rf "$work/st" "$work/log/installs"; mkdir -p "$work/st"; : >"$work/st/state.json"; echo "$CUT" >"$work/st/running"; printf '%s\n%s\n%s\n' "$CK" "$PAST" core-2026.12.29 >"$work/st/stops"
printf '{\n  "newest": "core-2026.12.29",\n  "stops": []\n}\n' >"$work/stable.json"
if (CORE_STATE="$work/st/state.json" BIN="$work/fake-bin/aidenhq-updater" LEGACY_HOMES="$work/none"; export CORE_STATE BIN LEGACY_HOMES; INSTALLER="$work/install-past.sh" run) \
  && [ "$(wc -l <"$work/log/installs" | tr -d ' ')" = 3 ] && [ "$(cat "$work/st/running")" = core-2026.12.29 ]; then ok "a channel past the baked release is followed to its newest, and the run stops there"
else bad "channel ahead: $(cat "$work/out") / $(cat "$work/log/installs" 2>/dev/null)"; fi
rm -f "$work/stable.json"

# A hop whose updater replaced itself and then failed to rerun runs again by the new binary; the run goes on to the newest.
rm -rf "$work/st" "$work/log/installs"; mkdir -p "$work/st"; : >"$work/st/state.json"; echo "$CUT" >"$work/st/running"; printf '%s\n%s\n' "$CK" "$PAST" >"$work/st/stops"
cp "$work/fake-bin/aidenhq-updater" "$work/fake-bin/aidenhq-updater.orig"; : >"$work/self-replace-once"
if (CORE_STATE="$work/st/state.json" BIN="$work/fake-bin/aidenhq-updater" BIN_FILE="$work/fake-bin/aidenhq-updater" LEGACY_HOMES="$work/none"; export CORE_STATE BIN BIN_FILE LEGACY_HOMES; INSTALLER="$work/install-past.sh" run) \
  && has "the updater replaced itself" && [ "$(cat "$work/st/running")" = "$PAST" ]; then ok "a hop whose updater replaced itself and failed to rerun is run again by the new binary"
else bad "self-replace: $(cat "$work/out")"; fi
cp "$work/fake-bin/aidenhq-updater.orig" "$work/fake-bin/aidenhq-updater"; rm -f "$work/self-replace-once"

# A legacy install is found through root even when its owner's home is closed to the user running the installer, and its Docker
# usage counts toward the disk minimum like an installed core's (52 GB free plus ~19 GB installed passes).
rm -f "$work/log/sudo"; rm -rf "$work/late-bin"; mkdir -p "$work/late-bin"; fresh_legacy
if (FAKE_DISK_KB=54525952 FAKE_UID=1000 LEGACY_HOMES="$work/legacy-home" CORE_STATE="$work/st/state.json" BIN="$work/late-bin/aidenhq-updater"; export FAKE_DISK_KB FAKE_UID LEGACY_HOMES CORE_STATE BIN; INSTALLER="$work/install-past.sh" run) && grep -qx "cutover --legacy-root $LROOT --release $CUT" "$work/log/bin" \
  && grep -q "test -f $work/legacy-home/.config/systemd/user/aidenhq-kernel.service" "$work/log/sudo" && grep -q "cat $LROOT/data/applied-product" "$work/log/sudo"; then
  ok "a legacy install is read through root, and its Docker usage counts toward the disk minimum"
else bad "legacy via root/disk: $(cat "$work/out") / $(cat "$work/log/sudo" 2>/dev/null | tail -5)"; fi
# ... but only when this run moves it: a release with no checkpoint installs beside legacy, on the raw free space.
rm -rf "$work/late-bin"; mkdir -p "$work/late-bin"; fresh_legacy
if (FAKE_DISK_KB=54525952 LEGACY_HOMES="$work/legacy-home" CORE_STATE="$work/st/state.json" BIN="$work/late-bin/aidenhq-updater"; export FAKE_DISK_KB LEGACY_HOMES CORE_STATE BIN; INSTALLER="$work/install.sh" run --dry-run); then bad "a legacy host not being moved got its Docker usage credited: $(cat "$work/out")"
elif has "less than 60 GB free on /var/lib (52 GB)"; then ok "a legacy host not being moved is checked on raw free space"; else bad "legacy no move disk: $(cat "$work/out")"; fi

# A hop that fails stops the run, failing.
rm -rf "$work/st" "$work/log/installs"; mkdir -p "$work/st"; : >"$work/st/state.json"; echo "$CUT" >"$work/st/running"; printf '%s\n' "$CK" >"$work/st/stops"
if (CORE_STATE="$work/st/state.json" BIN="$work/fake-bin/aidenhq-updater" LEGACY_HOMES="$work/none" FAKE_INSTALL_FAIL=1; export CORE_STATE BIN LEGACY_HOMES FAKE_INSTALL_FAIL; run --release "$PAST" --release-file "$work/assets/$PAST.json"); then bad "a failed hop passed"
elif has "install failed at release" && [ "$(wc -l <"$work/log/installs" | tr -d ' ')" = 1 ]; then ok "a failed hop stops the run"; else bad "failed hop: $(cat "$work/out")"; fi

# The core data root is traverse-only (0711) while the move runs, so the legacy owner can copy the ported modules out of it, and
# 0700 again once the move settles (AidenHQ #4397's precopy failure); a root the move would make is made 0711 first.
mkdir -p "$work/data-root"; chmod 0700 "$work/data-root"; rm -f "$work/log/data-root-mode"
fresh_legacy
if (CORE_DATA="$work/data-root"; export CORE_DATA; INSTALLER="$work/install-past.sh" legacy) && [ "$(cat "$work/log/data-root-mode")" = drwx--x--x ] \
  && [ "$(mode "$work/data-root")" = drwx------ ]; then ok "the data root is 0711 during the move and 0700 after it"
else bad "data root: $(cat "$work/log/data-root-mode" 2>/dev/null) / $(mode "$work/data-root")"; fi
rm -rf "$work/data-root"; rm -f "$work/log/data-root-mode"
fresh_legacy
if (CORE_DATA="$work/data-root"; export CORE_DATA; FAKE_CUTOVER=rolled_back; export FAKE_CUTOVER; INSTALLER="$work/install-past.sh" legacy); then bad "a rolled-back move passed"
elif [ "$(cat "$work/log/data-root-mode")" = drwx--x--x ] && [ "$(mode "$work/data-root")" = drwx------ ]; then ok "a data root the move needs is made 0711, and 0700 once the move rolled back"
else bad "made data root: $(cat "$work/log/data-root-mode" 2>/dev/null) / $(ls -ld "$work/data-root" 2>&1)"; fi
# A move stopped part-way leaves the root open for the resume.
chmod 0700 "$work/data-root"; rm -f "$work/log/data-root-mode"
fresh_legacy
if (CORE_DATA="$work/data-root"; export CORE_DATA; FAKE_CUTOVER=frozen; export FAKE_CUTOVER; INSTALLER="$work/install-past.sh" legacy); then bad "a stopped move passed"
elif [ "$(mode "$work/data-root")" = drwx--x--x ] && has "stopped at 'frozen'"; then ok "a move stopped part-way keeps the data root traversable for its resume"
else bad "stopped root: $(cat "$work/out") / $(mode "$work/data-root")"; fi
# ... and the resume that settles it closes the root again.
rm -f "$work/log/bin"; mkdir -p "$work/st"; : >"$work/st/state.json"
if (CORE_DATA="$work/data-root"; export CORE_DATA; INSTALLER="$work/install-past.sh" legacy) && grep -q "^cutover .*--release $CUT" "$work/log/bin" && [ "$(mode "$work/data-root")" = drwx------ ]; then ok "the resume that settles the move closes the data root again"
else bad "resume closes root: $(cat "$work/out") / $(mode "$work/data-root")"; fi
rm -rf "$work/data-root"
# A previous attempt that rolled back (settled) starts a fresh move, whatever staging it left behind.
fresh_legacy; journal rolled_back true "$LROOT" "$CUT"; mkdir -p "$work/st/cutover/local-port/modules"
if INSTALLER="$work/install-past.sh" legacy && grep -qx "cutover --legacy-root $LROOT --release $CUT" "$work/log/bin" && grep -q "refs/tags/$CUT" "$work/log/git"; then ok "after a settled rollback a fresh move starts"
else bad "after rollback: $(cat "$work/out")"; fi

# No line of the installer's own tells the user to run a root or updater command.
msgs=$(grep -oE '(say|die|refuse) "[^"]*"' "$here/install.sh")
if printf '%s\n' "$msgs" | grep -qE 'sudo |aidenhq-updater '; then bad "an installer message names a root or updater command: $(printf '%s\n' "$msgs" | grep -E 'sudo |aidenhq-updater ')"; else ok "no installer message names a root or updater command"; fi

# 5c. The cloudflare exposure is gone: a host whose stored exposure (or open switch, either side) is cloudflare is refused a release
#     that no longer ships cloudflared before the updater binary is fetched or replaced; a release that still pins cloudflared, and a
#     host on tailscale, are not refused. The fixture releases carry no cloudflared pin, like the first one after the checkpoint.
NEXT=core-2026.12.28
sed "s/\"release\": \"$REL\"/\"release\": \"$NEXT\",\n  \"images\": {\n    \"cloudflared\": \"docker.io\/cloudflare\/cloudflared@sha256:0\"\n  }/" "$work/$REL.json" >"$work/assets/$NEXT.json"
mkdir -p "$work/tun"; : >"$work/tun/state.json"
tun() { (CORE_STATE="$work/tun/state.json"; export CORE_STATE; run "$@"); }
tunnel_refused() { # why: the run is refused, and no updater was downloaded
  rm -f "$work/log/curl" "$work/log/updater-env"
  if tun; then bad "$1: a tunnel host took a release without cloudflared"
  elif has "switch the exposure to tailscale or public first" && ! grep -q 'aidenhq-updater-linux' "$work/log/curl" && [ ! -e "$work/log/updater-env" ]; then ok "$1: refused before the updater binary is fetched or replaced"
  else bad "$1: $(cat "$work/out")"; fi
}
printf '{\n  "mode": "cloudflare",\n  "domain": "example.test"\n}\n' >"$work/tun/exposure.json"
tunnel_refused "a stored cloudflare exposure"
if tun --dry-run; then bad "the dry run let a tunnel host through"; elif has "switch the exposure to tailscale or public first"; then ok "the dry run reports the required exposure switch"; else bad "tunnel dry run: $(cat "$work/out")"; fi
printf '{\n  "mode": "tailscale",\n  "name": "h.ts.net",\n  "ip": "100.64.0.1"\n}\n' >"$work/tun/exposure.json"
rm -f "$work/log/curl" "$work/log/updater-env"
if tun && [ -s "$work/log/updater-env" ]; then ok "a host on tailscale takes a release without cloudflared"; else bad "tailscale host: $(cat "$work/out")"; fi
printf '{\n  "previous": {\n    "mode": "cloudflare",\n    "domain": "example.test"\n  },\n  "next": {\n    "mode": "tailscale",\n    "name": "h.ts.net",\n    "ip": "100.64.0.1"\n  }\n}\n' >"$work/tun/switch.json"
tunnel_refused "a switch open away from cloudflare"
printf '{\n  "previous": {\n    "mode": "tailscale",\n    "name": "h.ts.net",\n    "ip": "100.64.0.1"\n  },\n  "next": {\n    "mode": "cloudflare",\n    "domain": "example.test"\n  }\n}\n' >"$work/tun/switch.json"
tunnel_refused "a switch open toward cloudflare"
printf '{\n  "mode": "cloudflare",\n  "domain": "example.test"\n}\n' >"$work/tun/exposure.json"
rm -f "$work/log/curl" "$work/log/updater-env"
if tun --release "$NEXT" --release-file "$work/assets/$NEXT.json" && [ -s "$work/log/updater-env" ]; then ok "a tunnel host takes a release that still pins cloudflared"; else bad "pinned cloudflared: $(cat "$work/out")"; fi
rm -f "$work/tun/exposure.json" "$work/tun/switch.json"

# 6. The Mac path makes the Lima VM with only 3121 and 3130 forwarded (an existing limactl is used), and starts it at login.
mkdir -p "$work/home"
(FAKE_OS=Darwin; HOME="$work/home"; export FAKE_OS HOME; run) || true
if grep -q 'guestPort: 3121' "$work/log/template.yaml" 2>/dev/null && grep -q 'guestPort: 3130' "$work/log/template.yaml" && ! grep -q 'guestPort: 3120\|guestPort: 8200\|guestPort: 5432' "$work/log/template.yaml" && grep -q 'vmType: vz' "$work/log/template.yaml" && [ -f "$work/home/Library/LaunchAgents/ai.aidenhq.vm.plist" ]; then ok "the Mac path forwards only 3121 and 3130 into the VM and starts it at login"; else bad "mac: $(cat "$work/log/template.yaml" 2>/dev/null | head -5)"; fi

if grep -qx 'AIDENHQ_HOST_KIND="mac-vm"' "$work/log/vm-stdin" 2>/dev/null; then ok "the Mac path tells the updater inside the VM its host kind is mac-vm"; else bad "mac host kind: not in the VM's env file"; fi
# The same installer runs in the VM with the same arguments: a legacy install in the VM takes the same move.
rm -f "$work/log/limactl"
(FAKE_OS=Darwin; HOME="$work/home"; export FAKE_OS HOME; run --release "$PAST") || true
if grep -q "exec sh \"\$HOME/.aidenhq-install.sh\" \"\$@\" aidenhq-install --release $PAST\$" "$work/log/limactl" 2>/dev/null; then ok "the Mac path runs this installer in the VM with the same arguments"; else bad "mac args: $(cat "$work/log/limactl" 2>/dev/null)"; fi
rm -f "$work/log/vm-stdin"
(FAKE_OS=Darwin; HOME="$work/home"; AIDENHQ_TELEMETRY=off; DO_NOT_TRACK=1; export FAKE_OS HOME AIDENHQ_TELEMETRY DO_NOT_TRACK; run) || true
if grep -qx 'AIDENHQ_TELEMETRY="off"' "$work/log/vm-stdin" 2>/dev/null && grep -qx 'DO_NOT_TRACK="1"' "$work/log/vm-stdin"; then ok "the Mac path passes the telemetry opt-out into the VM"; else bad "mac telemetry: not in the VM's env file"; fi

# 6b. Without limactl, Lima is downloaded, and a download whose sha256 is not the pinned one is refused before it is unpacked.
mv "$stubs/limactl" "$work/limactl.stub"
printf 'not lima\n' >"$work/fake-lima.tgz"
if (FAKE_OS=Darwin; HOME="$work/home2"; export FAKE_OS HOME; mkdir -p "$HOME"; run); then bad "a tampered Lima passed"; elif has "isn't the pinned"; then ok "a Lima download with another sha256 is refused"; else bad "lima: $(cat "$work/out")"; fi
if [ ! -e "$work/home2/.aidenhq/lima/bin/limactl" ] && grep -q 'github.com/lima-vm/lima/releases/download/v2.3.0/lima-2.3.0-Darwin' "$work/log/curl"; then ok "Lima is fetched from its pinned release and never unpacked unchecked"; else bad "lima url: $(cat "$work/log/curl")"; fi
rm -f "$work/fake-lima.tgz"; mv "$work/limactl.stub" "$stubs/limactl"

printf '\n%s passed, %s failed\n' "$pass" "$fail"
[ "$fail" = 0 ]
