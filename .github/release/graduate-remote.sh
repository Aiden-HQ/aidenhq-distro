#!/usr/bin/env bash
# Graduation on the standing test instance (graduate.yml test and settle jobs; README "Release graduation"): a VM on the
# graduation host that runs the current latest release, reached only through the host's entry point
# (graduation-host.sh, as the user `graduate`, one verb per SSH call). The workflow's checkout (main) is sent into the VM and
# runs there; nothing of a release runs on the runner or the host.
#   bash graduate-remote.sh wake          the VM, from its snapshot of latest
#   bash graduate-remote.sh run           in the VM: begin, the candidate's pre-pull, upgrade, smoke (graduate-instance.sh,
#                                         graduate-scenario.mjs); its checks and timings land in $GRAD_DIR for `result`
#   bash graduate-remote.sh logs <dir>    the VM's logs for a failure, secrets redacted (graduate-instance.sh logs)
#   bash graduate-remote.sh settle        GitHub's latest is TAG (it graduated): the VM becomes the new snapshot; otherwise
#                                         it sleeps and the next wake is back on the old latest
# Env: GRADUATE_HOST, GRADUATE_SSH_KEY_FILE, GRADUATE_KNOWN_HOSTS_FILE (the `releases` environment's secrets, written to
# files by the job), GRAD_DIR, and select's TAG, TAG_SHA, KERNEL, BASELINE, CANDIDATE_FILE_DIGEST, IDENTITY.
# shellcheck disable=SC2016  # the single-quoted bodies run in the VM
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
: "${GRAD_DIR:?}" "${GRADUATE_HOST:?}" "${GRADUATE_SSH_KEY_FILE:?}" "${GRADUATE_KNOWN_HOSTS_FILE:?}"
log() { printf '%s %s\n' "$(date -u +%H:%M:%S)" "$*" >&2; }
host() { # verb [stdin]
  ssh -i "$GRADUATE_SSH_KEY_FILE" -o UserKnownHostsFile="$GRADUATE_KNOWN_HOSTS_FILE" -o StrictHostKeyChecking=yes -o BatchMode=yes \
    -o ConnectTimeout=20 -o ServerAliveInterval=15 -o LogLevel=ERROR "graduate@$GRADUATE_HOST" "$1"
}
timing() { mkdir -p "$GRAD_DIR/timings"; echo "$2" >"$GRAD_DIR/timings/$1.json"; echo "timing: $1 $2s"; }

# The script the VM runs as root: this checkout's release scripts and the run's env, then `body`. Its own output goes to
# stderr (the job log); fd 3 carries what comes back.
vm_script() { # body
  local v
  echo 'set -uo pipefail; exec 3>&1 1>&2'
  echo 'rm -rf /root/graduate-src && mkdir -p /root/graduate-src && cd /root/graduate-src && base64 -d <<"GRAD_B64" | tar xz'
  git -C "$here/../.." archive --format=tar.gz HEAD .github/release releases | base64
  echo 'GRAD_B64'
  echo 'export GRAD_DIR=/root/graduate'
  for v in TAG TAG_SHA KERNEL BASELINE CANDIDATE_FILE_DIGEST IDENTITY; do printf 'export %s=%q\n' "$v" "${!v:-}"; done
  echo 'export BRIDGE=""'   # the standing instance is on latest: no bridge
  printf '%s\n' "$1"
}

case "${1:-}" in
  wake) t=$SECONDS; host wake; timing wake $((SECONDS - t)) ;;
  run)
    : "${TAG:?}" "${TAG_SHA:?}" "${KERNEL:?}" "${BASELINE:?}" "${CANDIDATE_FILE_DIGEST:?}" "${IDENTITY:?}"
    [ -d "$GRAD_DIR" ] || mkdir -m 0700 "$GRAD_DIR"
    out="$GRAD_DIR/vm-out" rc=0
    vm_script '
      g=.github/release rc=0
      { bash $g/graduate-instance.sh begin && bash $g/graduate-instance.sh prepull-start && bash $g/graduate-instance.sh upgrade \
        && node $g/graduate-scenario.mjs smoke; } || rc=$?
      cd "$GRAD_DIR" && tar cz checks timings $(ls harness reached-candidate 2>/dev/null) 2>/dev/null | base64 -w0 >&3
      exit $rc' | host vm >"$out" || rc=$?
    # The checks and timings the VM wrote (also after a failed phase); the runner's own `result` reads them.
    rm -rf "$GRAD_DIR/checks"
    if [ -s "$out" ]; then base64 -d <"$out" | tar xz -C "$GRAD_DIR"; else log "nothing came back from the VM"; fi
    rm -f "$out"
    exit "$rc" ;;
  logs)
    dir=${2:?logs <dir>}; mkdir -p "$dir"
    vm_script 'GRAD_DIR=/root/graduate bash .github/release/graduate-instance.sh logs /root/grad-logs >/dev/null 2>&1; tar cz -C /root/grad-logs . | base64 -w0 >&3; rm -rf /root/grad-logs' \
      | host vm | base64 -d | tar xz -C "$dir" ;;
  settle)
    : "${TAG:?}"
    latest=$(curl -fsS -H "authorization: Bearer ${GH_TOKEN:?}" -H "accept: application/vnd.github+json" \
      "https://api.github.com/repos/${GITHUB_REPOSITORY:-Aiden-HQ/aidenhq-distro}/releases/latest" | jq -r .tag_name)
    if [ "$latest" = "$TAG" ]; then log "$TAG is latest: the VM becomes the new snapshot"; host save
    else log "latest is $latest, not $TAG: the VM sleeps; the next wake is back on $latest's snapshot"; host sleep; fi ;;
  *) echo "usage: graduate-remote.sh wake | run | logs <dir> | settle" >&2; exit 2 ;;
esac
