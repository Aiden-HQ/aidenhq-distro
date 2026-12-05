#!/usr/bin/env bash
# Graduation on the standing test instance (graduate.yml test and settle jobs; README "Release graduation"): a VM on the
# graduation host that runs the current latest release, reached only through the host's entry point
# (graduation-host.sh, as the user `graduate`, one verb per SSH call). The workflow's checkout (main) is sent into the VM and
# runs there; nothing of a release runs on the runner or the host.
#   bash graduate-remote.sh wake          the VM, from its snapshot of latest
#   bash graduate-remote.sh run           in the VM: begin, the candidate's pre-pull, upgrade, smoke (graduate-instance.sh,
#                                         graduate-scenario.mjs)
#   bash graduate-remote.sh collect       the checks, timings and marks the VM wrote, into $GRAD_DIR for `result` (also after
#                                         a run cut short)
#   bash graduate-remote.sh logs <dir>    the VM's logs for a failure, secrets redacted (graduate-instance.sh logs)
#   bash graduate-remote.sh settle        the test passed (TEST_RESULT) and GitHub's latest is TAG: the VM becomes the new
#                                         snapshot; otherwise it sleeps and the next wake is back on the old latest
# What comes back from the VM (the candidate's code ran there) is data: `name base64` lines, each name checked against a fixed
# pattern and each file capped, written only to paths the runner chooses; never an archive.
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
# In the VM: each regular file under $1 matching the find expression after it, as `relative-name base64` lines on fd 3 (the
# last 2 MB of a longer one).
SEND='send() { local d=$1; shift; (cd "$d" 2>/dev/null && find . -type f "$@" -printf "%P\n" | while IFS= read -r f; do printf "%s %s\n" "$f" "$(tail -c 2000000 "$f" | base64 -w0)"; done) >&3; }'
receive() { # dir name-pattern byte-cap: the `name base64` lines on stdin, each written only when its name matches
  local n b
  while read -r n b; do
    [[ "$n" =~ $2 ]] || { log "ignored a returned file: ${n:0:60}"; continue; }
    mkdir -p "$1/$(dirname "$n")"; base64 -d <<<"$b" 2>/dev/null | head -c "$3" >"$1/$n" || true
  done
}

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
    vm_script '
      g=.github/release
      bash $g/graduate-instance.sh begin && bash $g/graduate-instance.sh prepull-start && bash $g/graduate-instance.sh upgrade \
        && node $g/graduate-scenario.mjs smoke' | host vm ;;
  collect)
    : "${TAG:?}"
    [ -d "$GRAD_DIR" ] || mkdir -m 0700 "$GRAD_DIR"
    rm -rf "$GRAD_DIR/checks"
    vm_script "$SEND"'; send "$GRAD_DIR" \( -path "./checks/*" -o -path "./timings/*" -o -name harness -o -name reached-candidate \)' | host vm \
      | receive "$GRAD_DIR" '^((checks|timings)/[a-z][a-z0-9_]{0,39}\.json|harness|reached-candidate)$' 4096 ;;
  logs)
    dir=${2:?logs <dir>}; mkdir -p "$dir"
    vm_script "$SEND"'; bash .github/release/graduate-instance.sh logs /root/grad-logs >/dev/null 2>&1; send /root/grad-logs; rm -rf /root/grad-logs' \
      | host vm | receive "$dir" '^[A-Za-z0-9_.-]{1,80}$' 2097152 ;;
  settle)
    : "${TAG:?}"
    [ "${TEST_RESULT:-}" = success ] || { log "the test didn't pass: the VM sleeps"; host sleep; exit; }
    latest=$(curl -fsS -H "authorization: Bearer ${GH_TOKEN:?}" -H "accept: application/vnd.github+json" \
      "https://api.github.com/repos/${GITHUB_REPOSITORY:-Aiden-HQ/aidenhq-distro}/releases/latest" | jq -r .tag_name)
    if [ "$latest" = "$TAG" ]; then log "$TAG is latest: the VM becomes the new snapshot"; host save
    else log "latest is $latest, not $TAG: the VM sleeps; the next wake is back on $latest's snapshot"; host sleep; fi ;;
  *) echo "usage: graduate-remote.sh wake | run | collect | logs <dir> | settle" >&2; exit 2 ;;
esac
