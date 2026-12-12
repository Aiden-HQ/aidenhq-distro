#!/bin/sh
# Offline test of core/install.sh (the bootstrap): the release checks, the host refusals, --dry-run, the Mac path and --restore, with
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
  shell) cat >/dev/null 2>&1 || : ;;
esac
exit 0
EOF
cat >"$stubs/curl" <<EOF
#!/bin/sh
# Records every URL; downloads nothing, except a Lima tarball the test planted and the release's files from $work/assets.
out=""
while [ \$# -gt 0 ]; do case "\$1" in -o) out="\$2"; shift ;; https://*) echo "\$1" >>"$work/log/curl"; url="\$1" ;; esac; shift; done
case "\${url:-}" in */releases/download/core-*) f="$work/assets/\${url##*/}"; [ -f "\$f" ] && { cp "\$f" "\$out"; exit 0; } ;; esac
case "\${url:-}" in *lima-vm/lima*) [ -f "$work/fake-lima.tgz" ] && { cp "$work/fake-lima.tgz" "\$out"; exit 0; } ;; esac
exit 1
EOF
# The privileged steps never run here: install and mv do nothing, and env records the updater's call (and runs anything else).
printf '#!/bin/sh\ncase "$*" in *aidenhq-install-*) printf "%%s\\n" "$@" >"%s/log/secrets-install" ;; esac\nexit 0\n' "$work" >"$stubs/install"
printf '#!/bin/sh\nexit 0\n' >"$stubs/mv"
cat >"$stubs/env" <<EOF
#!/bin/sh
case "\$1" in AIDENHQ_SECRETS_FILE=*) for a in "\$@"; do printf '%s\n' "\$a"; done >"$work/log/updater-env"; exit 0 ;; esac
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
  PATH="$stubs:/usr/bin:/bin:/usr/sbin:/sbin" SYSTEMD_DIR="$work/systemd" MEMINFO="$work/meminfo" OS_RELEASE="$work/os-release" sh "$work/install.sh" "$@" >"$work/out" 2>&1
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

# 4. Host refusals, each named: not systemd, not apt, not noble, little RAM, little disk.
rmdir "$work/systemd"
if run --dry-run; then bad "a non-systemd host passed"; elif has "does not run systemd"; then ok "a host without systemd is refused"; else bad "systemd: $(cat "$work/out")"; fi
mkdir -p "$work/systemd"
printf 'UBUNTU_CODENAME=jammy\n' >"$work/os-release"
if run --dry-run; then bad "jammy passed"; elif has "not supported: use Ubuntu 24.04"; then ok "an unsupported release is refused"; else bad "os: $(cat "$work/out")"; fi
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

# 5b. A release past a checkpoint (its manifest's min_from) is refused on a legacy install, which is sent to the cutover release: the
#     first release in the min_from chain whose manifest names "legacy". A host with no legacy install, a core host (its state file
#     exists) and a release with no min_from are not refused. The chain is PAST -> CK (no cutover) -> CUT (the cutover).
CUT=core-2026.12.10.22 CK=core-2026.12.13 PAST=core-2026.12.27
sed "s/\"release\": \"$REL\"/\"release\": \"$CUT\",\n  \"legacy\": \"0123456789012345678901234567890123456789\"/" "$work/$REL.json" >"$work/assets/$CUT.json"
sed "s/\"release\": \"$REL\"/\"release\": \"$CK\",\n  \"min_from\": \"$CUT\"/" "$work/$REL.json" >"$work/assets/$CK.json"
sed "s/\"release\": \"$REL\"/\"release\": \"$PAST\",\n  \"min_from\": \"$CK\"/" "$work/$REL.json" >"$work/assets/$PAST.json"
mkdir -p "$work/legacy-home/.config/systemd/user" "$work/legacy-home/aidenhq/ops"; : >"$work/legacy-home/.config/systemd/user/aidenhq-kernel.service"
legacy() { (LEGACY_HOMES="$work/legacy-home" CORE_STATE="$work/no-core-state.json"; export LEGACY_HOMES CORE_STATE; run "$@"); }
rm -f "$work/log/updater-ran"
if legacy --release "$PAST" --release-file "$work/assets/$PAST.json"; then bad "a legacy install jumped past the checkpoint"
elif has "$PAST needs $CK installed first" && has "aidenhq-updater cutover --legacy-root '$work/legacy-home/aidenhq' --release $CUT" && ! has "release $CK" && [ ! -e "$work/log/updater-ran" ]; then ok "a legacy install is refused a release past the checkpoint and sent to the cutover release the min_from chain ends at"; else bad "legacy past checkpoint: $(cat "$work/out")"; fi
BR=core-2026.12.10.23
sed "s/\"release\": \"$CUT\",/\"release\": \"$BR\",\n  \"min_from\": \"$CUT\",/" "$work/assets/$CUT.json" >"$work/assets/$BR.json"
if legacy --release "$BR" --release-file "$work/assets/$BR.json"; then bad "a legacy install jumped past the cutover"
elif has "aidenhq-updater cutover --legacy-root '$work/legacy-home/aidenhq' --release $BR"; then ok "a requested release that itself carries the cutover is the one named"; else bad "requested bridge: $(cat "$work/out")"; fi
if legacy --release "$CK" --release-file "$work/assets/$CK.json"; then bad "a legacy install jumped past the cutover"
elif has "aidenhq-updater cutover --legacy-root '$work/legacy-home/aidenhq' --release $CUT"; then ok "a checkpoint that names the cutover release directly sends the legacy install there"; else bad "legacy one hop: $(cat "$work/out")"; fi
sed "s/\"release\": \"$CUT\",/\"release\": \"$CUT\",\n  \"legacy_gone\": 1,/;/\"legacy\":/d" "$work/assets/$CUT.json" >"$work/assets/$CUT.json.nolegacy"
cp "$work/assets/$CUT.json" "$work/assets/$CUT.json.good"; cp "$work/assets/$CUT.json.nolegacy" "$work/assets/$CUT.json"
if legacy --release "$PAST" --release-file "$work/assets/$PAST.json"; then bad "a legacy install was let through when no release carries the cutover"
elif has "no published release carries the legacy cutover any more" && ! has "cutover --legacy-root"; then ok "when no release in the chain carries the cutover, a legacy install is told so"; else bad "no cutover in chain: $(cat "$work/out")"; fi
cp "$work/assets/$CUT.json.good" "$work/assets/$CUT.json"
if legacy --dry-run --release "$PAST" --release-file "$work/assets/$PAST.json"; then bad "the dry run let a legacy install past the checkpoint"; elif has "needs $CK installed first"; then ok "the dry run refuses it too"; else bad "legacy dry run: $(cat "$work/out")"; fi
if (CORE_STATE="$work/no-core-state.json"; LEGACY_HOMES="$work/none"; export CORE_STATE LEGACY_HOMES; run --dry-run --release "$PAST" --release-file "$work/assets/$PAST.json"); then ok "a host with no legacy install installs a release past the checkpoint"; else bad "fresh past checkpoint: $(cat "$work/out")"; fi
: >"$work/core-state.json"
if (LEGACY_HOMES="$work/legacy-home" CORE_STATE="$work/core-state.json"; export LEGACY_HOMES CORE_STATE; run --dry-run --release "$PAST" --release-file "$work/assets/$PAST.json"); then ok "a core host with a legacy leftover is left to the updater's own rule"; else bad "core host: $(cat "$work/out")"; fi
mkdir -p "$work/my aiden/ops"; printf 'AIDENHQ_DIR=%s\n' "$work/my aiden" >"$work/legacy-home/.config/aidenhq-checkout.env"
if legacy --release "$PAST" --release-file "$work/assets/$PAST.json"; then bad "a legacy install with a custom checkout jumped"; elif has "aidenhq-updater cutover --legacy-root '$work/my aiden' --release $CUT"; then ok "a legacy install with a custom checkout is found by its unit and told that checkout"; else bad "custom checkout: $(cat "$work/out")"; fi
printf 'AIDENHQ_DIR=%s\n' "$work/gone" >"$work/legacy-home/.config/aidenhq-checkout.env"
if legacy --dry-run --release "$PAST" --release-file "$work/assets/$PAST.json"; then ok "a leftover legacy unit with no checkout does not block an install"; else bad "leftover unit: $(cat "$work/out")"; fi
if legacy --dry-run; then ok "a release with no min_from is installable on a legacy host"; else bad "checkpoint release: $(cat "$work/out")"; fi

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

# 6b. Without limactl, Lima is downloaded, and a download whose sha256 is not the pinned one is refused before it is unpacked.
mv "$stubs/limactl" "$work/limactl.stub"
printf 'not lima\n' >"$work/fake-lima.tgz"
if (FAKE_OS=Darwin; HOME="$work/home2"; export FAKE_OS HOME; mkdir -p "$HOME"; run); then bad "a tampered Lima passed"; elif has "isn't the pinned"; then ok "a Lima download with another sha256 is refused"; else bad "lima: $(cat "$work/out")"; fi
if [ ! -e "$work/home2/.aidenhq/lima/bin/limactl" ] && grep -q 'github.com/lima-vm/lima/releases/download/v2.3.0/lima-2.3.0-Darwin' "$work/log/curl"; then ok "Lima is fetched from its pinned release and never unpacked unchecked"; else bad "lima url: $(cat "$work/log/curl")"; fi
rm -f "$work/fake-lima.tgz"; mv "$work/limactl.stub" "$stubs/limactl"

# 7. --restore of a real backup: a directory carrying instance.bundle. The pinned product (a short sha) is fetched and checked, and ITS
#    setup runs with --config, --unattended, --checkout and --restore <the directory>. Git is real; github.com is redirected to a local repo.
prod="$work/gh/Aiden-HQ/AidenHQ.git"; mkdir -p "$work/src/ops" "$work/gh/Aiden-HQ"
git init -q "$work/src"
cat >"$work/src/ops/setup.sh" <<SETUP
#!/bin/bash
printf '%s\n' "\$@" >"$work/log/setup-args"
conf=""; prev=""; for a in "\$@"; do [ "\$prev" = --config ] && conf="\$a"; prev="\$a"; done
cat "\$conf" >"$work/log/setup-conf"
SETUP
git -C "$work/src" add -A; git -C "$work/src" -c user.name=t -c user.email=t@example.com -c commit.gpgsign=false commit -q -m product
SHORT=$(git -C "$work/src" rev-parse HEAD | cut -c1-12)
git clone -q --bare "$work/src" "$prod"; git -C "$prod" config uploadpack.allowFilter true
mkinst() { # yaml-first-line: a backup directory $work/backup with the instance repo bundled
  rm -rf "$work/inst" "$work/backup"; mkdir -p "$work/inst" "$work/backup"; git init -q "$work/inst"
  printf '%s\nsettings:\n  owner_email: "owner@example.com"\n' "$1" >"$work/inst/instance.yaml"
  git -C "$work/inst" add -A; git -C "$work/inst" -c user.name=t -c user.email=t@example.com -c commit.gpgsign=false commit -q -m i
  git -C "$work/inst" bundle create -q "$work/backup/instance.bundle" --all; printf 'format=3\n' >"$work/backup/MANIFEST"
}
# restore: the installer as the current user, github.com redirected to the local product repo, into a fresh directory.
restore() {
  rm -rf "$work/aidenhq" "$work/log/setup-args" "$work/log/setup-conf"
  GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0="url.$work/gh/.insteadOf" GIT_CONFIG_VALUE_0=https://github.com/ \
    AIDENHQ_USER=$(id -un) AIDENHQ_DIR="$work/aidenhq" PAPERCLIP_PASSWORD="${PW-pw}" AIDENHQ_OWNER_NAME="Ada Lovelace" run "$@"
}
mkinst "product: $SHORT"
if restore --restore "$work/backup" --exposure local; then ok "--restore reads the pin (a short sha) from the backup's instance bundle"; else bad "restore: $(cat "$work/out")"; fi
if grep -qx -- '--unattended' "$work/log/setup-args" && grep -qx -- '--config' "$work/log/setup-args" && grep -qx -- "$work/backup" "$work/log/setup-args" && grep -qx -- '--exposure' "$work/log/setup-args" && grep -qx -- '--checkout' "$work/log/setup-args"; then ok "setup gets --config, --unattended, --checkout and the backup directory"; else bad "setup args: $(cat "$work/log/setup-args" 2>/dev/null)"; fi
if grep -q "^PAPERCLIP_PASSWORD='pw'" "$work/log/setup-conf" && grep -q "^OWNER_EMAIL='owner@example.com'" "$work/log/setup-conf" && grep -q "^OWNER_NAME='Ada Lovelace'" "$work/log/setup-conf" && [ -d "$work/aidenhq/.git" ]; then ok "the config carries the password, the backed-up owner and the name; the checkout exists"; else bad "setup conf: $(cat "$work/log/setup-conf" 2>/dev/null)"; fi
# A retry after setup stopped on an input it named: the checkout the first run made is reused (it is that commit, clean).
rm -f "$work/log/setup-args"
again() { GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0="url.$work/gh/.insteadOf" GIT_CONFIG_VALUE_0=https://github.com/ AIDENHQ_USER=$(id -un) AIDENHQ_DIR="$work/aidenhq" PAPERCLIP_PASSWORD=pw run "$@"; }
if again --restore "$work/backup" --exposure local && [ -s "$work/log/setup-args" ]; then ok "--restore reuses the clean checkout a first run left"; else bad "retry: $(cat "$work/out")"; fi
echo dirty >>"$work/aidenhq/ops/setup.sh"
if again --restore "$work/backup" --exposure local; then bad "a changed checkout passed"; elif has "not a clean checkout"; then ok "--restore refuses a checkout that is not that commit, clean"; else bad "dirty: $(cat "$work/out")"; fi
if (FAKE_OS=Darwin; export FAKE_OS; run --restore "$work/backup"); then bad "a Mac restore passed"; elif has "restore from inside the Linux host"; then ok "a restore on a Mac is refused before the VM starts"; else bad "mac restore: $(cat "$work/out")"; fi
mkinst "product: 0000000000000"
if restore --restore "$work/backup"; then bad "an unknown pin passed"; elif has "has no commit"; then ok "--restore of a pin the product does not have is refused"; else bad "unknown pin: $(cat "$work/out")"; fi
mkinst "nothing: here"
if restore --restore "$work/backup"; then bad "a backup that names no product passed"; elif has "pass --legacy-release"; then ok "--restore of a backup that names no product asks for --legacy-release"; else bad "no product: $(cat "$work/out")"; fi
rm -f "$work/log/curl"
restore --restore "$work/backup" --legacy-release v2026.12.4 >/dev/null 2>&1 || true
if grep -q 'v2026.12.4/v2026.12.4.json' "$work/log/curl" 2>/dev/null; then ok "--legacy-release names the release by hand"; else bad "legacy-release: $(cat "$work/log/curl" 2>/dev/null)"; fi
if restore --restore "$work/backup.tgz"; then bad "a file passed as a backup"; elif has "is not a backup directory"; then ok "--restore wants a backup directory"; else bad "file: $(cat "$work/out")"; fi
if PW="" restore --restore "$work/backup"; then bad "no password passed"; elif has "needs PAPERCLIP_PASSWORD"; then ok "--restore without PAPERCLIP_PASSWORD is refused"; else bad "password: $(cat "$work/out")"; fi

printf '\n%s passed, %s failed\n' "$pass" "$fail"
[ "$fail" = 0 ]
