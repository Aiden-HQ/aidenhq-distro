#!/usr/bin/env bash
# The graduation host's one entry point (README "Release graduation"): the standing test instance, a KVM VM on a server
# that may run other things (e.g. a live AidenHQ), asleep between runs. Installed root-owned as
# /usr/local/bin/aidenhq-graduation. The graduate workflow reaches it over SSH as the user `graduate`, whose one key's
# authorized_keys line is `restrict,command="/usr/local/bin/aidenhq-graduation ssh" <key>`: the key runs only the verbs
# below, and the code it sends through `vm` runs inside the VM, never on the host.
#   wake     boot the VM from its snapshot (the disk of the current latest release, installed, its owner signed up),
#            stopping and reverting any VM a cut-short run left. Every run starts from that state.
#   vm       stdin to `bash -s` as root inside the VM
#   save     the running VM, cleaned and shut down, becomes the new snapshot (a candidate that graduated)
#   sleep    stop the VM and put its disk back on the snapshot: the run's writes are gone at once
#   status   awake or asleep, and the snapshots
# As root, by hand, once: `setup` (the user, its sudo rule for the VM's unit, the unit, the VM's disk and cloud-init seed),
# then `wake` boots the new disk (no snapshot yet), the instance is installed through `vm` and `save` takes the first
# snapshot (README "The graduation host").
# The VM is the unit aidenhq-graduation-vm.service (User=graduate): QEMU's user-mode network (no bridge, no host firewall
# or Docker change), its SSH on a Unix socket only, no way to the host's own addresses, loopback or private networks
# (IPAddressDeny), capped CPU and memory (-smp, -m, MemoryMax) at a low CPU and IO weight, stopped after 45 minutes awake.
# Snapshots are the disk's only (qemu-img, taken offline after a clean shutdown): a cold boot to a ready instance (about 50 s)
# beat loading a RAM snapshot (74 s for 8 GB) and needs no room for the RAM. One snapshot at a time, named in `current`.
set -euo pipefail
HOME_DIR=/var/lib/aidenhq-graduation
D=$HOME_DIR/vm UNIT=aidenhq-graduation-vm.service SELF=/usr/local/bin/aidenhq-graduation
R=/run/aidenhqgraduation   # the VM's sockets: QEMU's forwarding rule takes an absolute path with no '-'

log() { printf '%s %s\n' "$(date -u +%H:%M:%S)" "$*" >&2; }
awake() { systemctl is-active --quiet "$UNIT"; }
to_vm() { ssh -i "$D/vm_key" -o ProxyCommand="socat - UNIX-CONNECT:$R/ssh.sock" -o BatchMode=yes -o ConnectTimeout=5 -o StrictHostKeyChecking=accept-new -o UserKnownHostsFile="$D/known_hosts" -o LogLevel=ERROR root@graduation "$@"; }
snap() { cat "$D/current" 2>/dev/null || true; }

setup() {
  [ "$(id -u)" = 0 ] || { echo "setup runs as root" >&2; exit 1; }
  apt-get install -y -q --no-install-recommends qemu-system-x86 qemu-utils cloud-image-utils socat >/dev/null
  # The VM's SSH is a Unix socket: QEMU's user network forwards to one only in newer releases (Ubuntu 26.04's 10.2 does).
  local probe; probe=$(timeout 3 qemu-system-x86_64 -machine none -display none -netdev user,id=p,hostfwd=unix:/tmp/aidenhqgradprobe.sock-:22 2>&1 || true)
  if grep -q "Invalid host forwarding" <<<"$probe"; then
    rm -f /tmp/aidenhqgradprobe.sock; echo "this QEMU can't forward to a Unix socket (hostfwd=unix:): use a newer one" >&2; exit 1
  fi
  rm -f /tmp/aidenhqgradprobe.sock
  getent passwd graduate >/dev/null || useradd --system --create-home --home-dir "$HOME_DIR" --shell /bin/bash --groups kvm graduate
  install -d -o graduate -g graduate -m 0750 "$D"
  printf 'graduate ALL=(root) NOPASSWD: /usr/bin/systemctl start %s, /usr/bin/systemctl stop %s\n' "$UNIT" "$UNIT" >/etc/sudoers.d/90-aidenhq-graduation
  chmod 0440 /etc/sudoers.d/90-aidenhq-graduation; visudo -cq
  # Every address of this host, beside loopback and the private ranges: the guest reaches the internet, never this server.
  local own; own=$(ip -o addr show scope global | awk '{ print $4 }' | tr '\n' ' ')
  cat >/etc/systemd/system/$UNIT <<EOF
[Unit]
Description=AidenHQ graduation test VM (aidenhq-graduation)
[Service]
User=graduate
Group=graduate
SupplementaryGroups=kvm
ExecStart=$SELF qemu
RuntimeDirectory=aidenhqgraduation
RuntimeDirectoryMode=0700
Nice=10
CPUWeight=20
IOWeight=20
IOSchedulingClass=best-effort
IOSchedulingPriority=7
MemoryMax=10G
RuntimeMaxSec=45min
IPAddressDeny=localhost link-local multicast 10.0.0.0/8 172.16.0.0/12 192.168.0.0/16 100.64.0.0/10 fc00::/7 $own
BindReadOnlyPaths=/run/systemd/resolve/resolv.conf:/etc/resolv.conf
ProtectSystem=strict
ReadWritePaths=$D
ProtectHome=yes
PrivateTmp=yes
NoNewPrivileges=yes
EOF
  systemctl daemon-reload
  [ -f "$D/disk.qcow2" ] || sudo -u graduate -H bash -c '
    set -euo pipefail; cd "$1"; B=https://cloud-images.ubuntu.com/releases/noble/release I=ubuntu-24.04-server-cloudimg-amd64.img
    curl -fsSL -o SHA256SUMS "$B/SHA256SUMS"; curl -fsSL -o "$I" "$B/$I"
    [ "$(awk -v i="$I" "\$2 == \"*\" i || \$2 == i { print \$1 }" SHA256SUMS)" = "$(sha256sum "$I" | cut -d" " -f1)" ] || { echo "$I: bad checksum" >&2; exit 1; }
    qemu-img convert -O qcow2 "$I" disk.qcow2 && rm -f "$I" && qemu-img resize -q disk.qcow2 66G
    [ -f vm_key ] || ssh-keygen -q -t ed25519 -N "" -f vm_key -C graduation-vm
    printf "#cloud-config\nhostname: graduation\ndisable_root: false\nusers:\n  - name: root\n    ssh_authorized_keys: [\"%s\"]\nssh_pwauth: false\n" "$(cat vm_key.pub)" >user-data
    printf "instance-id: graduation-1\nlocal-hostname: graduation\n" >meta-data
    cloud-localds seed.iso user-data meta-data' _ "$D"
  echo "set up; add the workflow's key to $HOME_DIR/.ssh/authorized_keys as: restrict,command=\"$SELF ssh\" <key>"
}

# The unit's process.
qemu() {
  exec qemu-system-x86_64 -name graduation -machine q35,accel=kvm -cpu host -smp 6 -m 8G \
    -drive file="$D/disk.qcow2",if=virtio,cache=none,discard=unmap \
    -drive file="$D/seed.iso",media=cdrom,readonly=on \
    -netdev "user,id=n0,hostfwd=unix:$R/ssh.sock-:22" -device virtio-net-pci,netdev=n0 -device virtio-rng-pci \
    -display none
}

verb=${1:-}
if [ "$verb" = ssh ]; then
  # The forced command: one verb, no arguments.
  verb=${SSH_ORIGINAL_COMMAND:-}
  case "$verb" in wake|vm|save|sleep|status) ;; *) echo "verbs: wake | vm | save | sleep | status" >&2; exit 2 ;; esac
fi
case "$verb" in
  setup) setup; exit ;;
  qemu) qemu ;;
  vm) awake || { log "the VM is asleep: wake it first"; exit 1; }; to_vm bash -s; exit ;;   # no lock: a run's own steps
esac
[ "$(id -un)" = graduate ] || { echo "run it as graduate (sudo -u graduate $SELF $verb)" >&2; exit 1; }
cd "$D"
exec 9>"$D/.lock"
flock -w 900 9 || { log "another wake, save or sleep holds the VM"; exit 1; }
t0=$SECONDS
revert() { local s; s=$(snap); [ -z "$s" ] || qemu-img snapshot -a "$s" "$D/disk.qcow2"; }
case "$verb" in
  wake)
    ! awake || sudo -n systemctl stop "$UNIT"
    revert
    sudo -n systemctl start "$UNIT"
    end=$((SECONDS + 180))
    until to_vm true 2>/dev/null; do
      awake || { log "the VM stopped (journalctl -u $UNIT on the host)"; exit 1; }
      [ "$SECONDS" -lt "$end" ] || { log "the VM didn't answer in 3 minutes"; exit 1; }
      sleep 0.2
    done
    s=$(snap); log "awake from ${s:-its disk (no snapshot yet)} in $((SECONDS - t0))s" ;;
  save)
    awake || { log "the VM is asleep: nothing to save"; exit 1; }
    # The smallest snapshot, holding nothing of this run: its checks and scripts (graduate-remote.sh's /root/graduate and
    # /root/graduate-src; the owner's session stays), images and build cache nothing runs; the freed blocks back to the host
    # (discard=unmap); then a clean shutdown.
    to_vm 'cd /root/graduate && rm -rf checks timings harness reached-candidate flight-record result.json prepull.log prepull.done /root/graduate-src; docker image prune -af >/dev/null; docker builder prune -af >/dev/null; journalctl --vacuum-size=50M >/dev/null 2>&1; fstrim / >/dev/null; systemctl poweroff' || true
    end=$((SECONDS + 120))
    while awake && [ "$SECONDS" -lt "$end" ]; do sleep 0.5; done
    awake && { log "the VM didn't shut down in 2 minutes: nothing saved"; sudo -n systemctl stop "$UNIT"; exit 1; }
    # A new name first; the old snapshot goes only once the new one is on the disk and named in `current`.
    old=$(snap) new="s$(date -u +%Y%m%d%H%M%S)"
    qemu-img snapshot -c "$new" "$D/disk.qcow2"
    printf '%s\n' "$new" >"$D/current.tmp"
    mv "$D/current.tmp" "$D/current"
    for o in $(qemu-img snapshot -l "$D/disk.qcow2" | awk 'NR > 2 { print $2 }'); do [ "$o" = "$new" ] || qemu-img snapshot -d "$o" "$D/disk.qcow2"; done
    log "saved as $new (was ${old:-none}) in $((SECONDS - t0))s" ;;
  sleep)
    ! awake || sudo -n systemctl stop "$UNIT"
    revert
    log "asleep on $(snap) in $((SECONDS - t0))s" ;;
  status) if awake; then echo awake; else echo asleep; fi; echo "snapshot: $(snap)"; qemu-img snapshot -l -U "$D/disk.qcow2" ;;
  *) echo "usage: aidenhq-graduation wake | vm | save | sleep | status (graduate); setup (root)" >&2; exit 2 ;;
esac
