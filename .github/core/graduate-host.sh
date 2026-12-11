#!/usr/bin/env bash
# shellcheck disable=SC2024  # redirects write the runner's own files
# The server's side of a core graduation (graduate-core.yml; README "Graduation"): a fresh Ubuntu 24.04 server, a
# GitHub-hosted runner or a throwaway VM given the same env, installed with a core release's own published installer exactly as
# a new user runs it, then checked. The owner's side (first run, a chat) is scenario.ts. Run as a user with passwordless sudo.
#   bash graduate-host.sh prepare              hosted runner only: room for the installer's 60 GB on /var/lib, quieter apt
#   bash graduate-host.sh install <release>    <release>'s install.sh from its GitHub release, --exposure local; records
#                                              <phase>_installed and keeps the setup link for scenario.ts
#   bash graduate-host.sh health <release>     the updater's state is good on <release>, every running AidenHQ container runs an
#                                              image <release>'s manifest names, and the board answers: records <phase>_healthy
#   bash graduate-host.sh update <release>     the installed updater moves the server to <release> (its owner verb, the path an
#                                              Update now takes after review), followed until its run settles: records upgraded
#   bash graduate-host.sh seed                 scenario.ts seed: data the update must carry; records <phase>_seeded
#   bash graduate-host.sh route <release>...   oldest-start phase: update to each release in order; on the last (the candidate) the
#                                              updater is killed at `migrated` and left to resume; records <phase>_updated
#   bash graduate-host.sh check-seed           the seeded data is intact (after a fresh sign-in): records <phase>_data
#   bash graduate-host.sh chat <label>         scenario.ts chat: records <phase>_chat
#   bash graduate-host.sh box-proof <release>  scenario.ts box-proof: records <phase>_box_proof (ok, failed or unjudged)
#   bash graduate-host.sh logs <dir>           the updater's state and journal and the containers' logs, for a failure
#   bash graduate-host.sh run <candidate> [<baseline>]   by hand: install (the baseline when given), first run, health, chat;
#                                              with a baseline, then update to the candidate, health, chat; then result
# PHASE (fresh or upgrade) names the checks; each check is $GRAD_DIR/checks/<name>.json ({ok, note}), each phase's seconds
# $GRAD_DIR/timings/<name>.json. Env: GRAD_DIR, PHASE, OPENROUTER_KEY (the installer seeds it), GRADUATE_OPENROUTER_KEY.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
: "${GRAD_DIR:=$HOME/graduate-core}" "${GITHUB_REPOSITORY:=Aiden-HQ/aidenhq-distro}" "${PHASE:=fresh}"
export GRAD_DIR GITHUB_REPOSITORY PHASE
[ -d "$GRAD_DIR" ] || mkdir -m 0700 "$GRAD_DIR"
UPDATER=${GRAD_UPDATER:-/usr/local/lib/aidenhq/aidenhq-updater}   # GRAD_UPDATER, GRAD_STATE: the flow test's fakes
STATE=${GRAD_STATE:-/var/lib/aidenhq/updater/state.json}
NEED_GB=70   # the installer refuses below 60 GB free on /var/lib; the update's images need room on top
log() { printf '%s %s\n' "$(date -u +%H:%M:%S)" "$*"; }
die() { echo "::error::$*"; exit 1; }
rec() { # name true|false [note]
  mkdir -p "$GRAD_DIR/checks"
  jq -nc --argjson ok "$([ "$2" = true ] && echo true || echo false)" --arg note "${3:-}" '{ok: $ok, note: ($note | gsub("[\r\n]+"; " ") | .[0:280])}' >"$GRAD_DIR/checks/$1.json"
  log "$([ "$2" = true ] && echo 'ok  ' || echo FAIL) $1${3:+: $3}"
}
# A check the harness cut short: recorded unjudged (ok null), so it blocks promotion without rejecting the candidate.
unjudged() { # name note
  mkdir -p "$GRAD_DIR/checks"
  jq -nc --arg note "harness: $2" '{ok: null, note: $note}' >"$GRAD_DIR/checks/$1.json"
  log "HARNESS $1: $2"
}
timing() { mkdir -p "$GRAD_DIR/timings"; echo "$2" >"$GRAD_DIR/timings/$1.json"; log "timing: $1 $2s"; }
gb() { df -Pk "$1" | awk 'NR==2 { print int($4 / 1048576) }'; }
core_name() { [[ "$1" =~ ^core-[0-9]{4}\.[0-9]{1,2}\.[0-9]{1,2}(\.[0-9]+)?$ ]] || die "'$1' is not a core release"; }
manifest() { # release: its published manifest, cached
  local f="$GRAD_DIR/$1.json"
  [ -s "$f" ] || curl -fsSL --retry 3 -o "$f" "https://github.com/$GITHUB_REPOSITORY/releases/download/$1/$1.json"
  echo "$f"
}

prepare() {
  [ "${GITHUB_ACTIONS:-}" = true ] || { log "not a hosted runner: nothing to prepare"; return 0; }
  echo 'Acquire::Retries "5";' | sudo tee /etc/apt/apt.conf.d/80-aidenhq-retries >/dev/null
  # The image's firefox shim upgrades through snap (minutes, never used) and needrestart restarts services after each package
  # step: held and list-only, as graduate-instance.sh does.
  sudo apt-mark hold firefox >/dev/null 2>&1 || true
  if [ -d /etc/needrestart/conf.d ]; then echo "\$nrconf{restart} = 'l';" | sudo tee /etc/needrestart/conf.d/90-aidenhq-graduate.conf >/dev/null; fi
  # The runner's own XDG_* in /etc/environment would leak into every user's systemd manager.
  sudo sed -i '/^XDG_/d' /etc/environment
  local before mnt=none
  before=$(gb /var/lib); [ -d /mnt ] && mnt=$(gb /mnt)
  log "free before: /var/lib ${before} GB, /mnt ${mnt} GB"
  if [ "$(gb /var/lib)" -lt "$NEED_GB" ]; then
    sudo rm -rf /usr/local/lib/android /usr/share/dotnet /opt/ghc /usr/local/.ghcup /opt/hostedtoolcache/CodeQL /usr/share/swift \
      /usr/local/share/powershell /usr/local/share/chromium /opt/microsoft /opt/google /usr/local/julia* || true
    sudo docker image prune -af >/dev/null 2>&1 || true
  fi
  # The installer measures /var/lib, where Docker, the vault and the database live: on the runner's second disk when the first
  # is still short. Everything holding files there is stopped first; nothing of the install has run yet.
  if [ "$(gb /var/lib)" -lt "$NEED_GB" ] && [ "$mnt" != none ] && [ "$mnt" -ge "$NEED_GB" ]; then
    sudo systemctl stop docker.socket docker containerd snapd.socket snapd 2>/dev/null || true
    sudo mkdir -p /mnt/varlib
    sudo cp -a /var/lib/. /mnt/varlib/
    sudo mount --bind /mnt/varlib /var/lib
    sudo systemctl start containerd docker 2>/dev/null || true
  fi
  [ "$(gb /var/lib)" -ge 60 ] || die "this runner has $(gb /var/lib) GB free on /var/lib; the installer needs 60 (at start: ${before} GB, /mnt ${mnt} GB)"
  local line; line="Runner disk: /var/lib ${before} GB free at start, $(gb /var/lib) GB now; /mnt ${mnt} GB."
  log "$line"; [ -z "${GITHUB_STEP_SUMMARY:-}" ] || echo "$line" >>"$GITHUB_STEP_SUMMARY"
}

# Waits until this address has room in GitHub's unauthenticated API limit (an older updater's verification takes about ten calls;
# `/rate_limit` itself is free): when fewer than 20 calls are left, or <force> (a refusal already said so), until the reset. All
# waits of a job share one budget of 65 minutes ($GRAD_DIR/api-waited), which the workflow's step and job limits carry on top of
# the work. A refusal whose reset can't be read waits 5 minutes.
api_room() { # [force]
  local r remaining="" reset="" wait waited left
  r=$(curl -fsS --max-time 20 https://api.github.com/rate_limit 2>/dev/null) || r=""
  remaining=$(jq -r '.resources.core.remaining // empty' <<<"$r" 2>/dev/null || true); reset=$(jq -r '.resources.core.reset // empty' <<<"$r" 2>/dev/null || true)
  if [[ "$remaining" =~ ^[0-9]+$ && "$reset" =~ ^[0-9]+$ ]]; then
    [ -n "${1:-}" ] || [ "$remaining" -lt 20 ] || return 0
    wait=$((reset - $(date +%s) + 5)); [ "$wait" -gt 0 ] || wait=1
  else
    [ -n "${1:-}" ] || return 0
    remaining=unknown; wait=300
  fi
  waited=$(cat "$GRAD_DIR/api-waited" 2>/dev/null || echo 0); left=$((3900 - waited))
  [ "$left" -gt 0 ] || { log "GitHub's API has $remaining calls left for this address; the job's 65 minutes of waiting are spent"; return 0; }
  [ "$wait" -le "$left" ] || wait=$left
  log "GitHub's API has $remaining calls left for this address: waiting ${wait} s for its reset"
  echo $((waited + wait)) >"$GRAD_DIR/api-waited"
  sleep "$wait"
}

install_release() {
  local rel=$1 t=$SECONDS out="$GRAD_DIR/install-$1.log" url
  core_name "$rel"
  curl -fsSL --retry 3 -o "$GRAD_DIR/install-$rel.sh" "https://github.com/$GITHUB_REPOSITORY/releases/download/$rel/install.sh"
  grep -q "^DEFAULT_RELEASE=$rel\$" "$GRAD_DIR/install-$rel.sh" || die "$rel's install.sh is not baked for $rel"
  log "installing $rel with its own installer (sha256 $(sha256sum "$GRAD_DIR/install-$rel.sh" | cut -c1-16)…)"
  # As a new user runs it: the published file through sh; the key and owner email from the environment (the installer keeps the
  # key out of argv). Local exposure: a runner or a throwaway VM has no tailnet and no inbound route.
  # The key reaches sudo through the environment it preserves by name, never argv (sudo's log records the command line).
  # Older updaters read GitHub's API unauthenticated (60 calls an hour per address, shared by every job on a hosted runner's
  # address): a 403 or 429 from it is the runner's limit, never the release's. The install waits for the address's limit to reset
  # (api_room) before it starts and again after such a refusal; its own 40 minutes don't count those waits.
  local rc=0 try limited="" end
  api_room; end=$((SECONDS + 2400))
  for try in 1 2 3; do
    rc=0
    OPENROUTER_KEY="${OPENROUTER_KEY:-}" AIDENHQ_OWNER_EMAIL=owner@example.com AIDENHQ_OWNER_NAME="Graduation Owner" \
      sudo --preserve-env=OPENROUTER_KEY,AIDENHQ_OWNER_EMAIL,AIDENHQ_OWNER_NAME \
      timeout $((end - SECONDS)) sh "$GRAD_DIR/install-$rel.sh" --exposure local --no-tailscale --non-interactive >"$out" 2>&1 || rc=$?
    limited=$([ "$rc" != 0 ] && grep -oE 'GET https://api\.github\.com/[^ ]*: (403|429)' "$out" | tail -n 1 || true)
    [ -n "$limited" ] && [ "$try" -lt 3 ] && [ $((end - SECONDS)) -gt 600 ] || break
    log "GitHub's API refused the installer ($limited)"
    local before=$SECONDS; api_room 1; end=$((end + SECONDS - before))
  done
  if [ "$rc" = 124 ]; then unjudged "${PHASE}_installed" "$rel's installer didn't finish in 40 minutes"
  elif [ -n "$limited" ]; then unjudged "${PHASE}_installed" "GitHub's API rate-limited $rel's installer on this runner ($limited)"
  elif [ "$rc" = 0 ]; then
    url=$(sed -n 's/^AIDENHQ_SETUP_URL=//p' "$out" | tail -n 1)
    if [ -n "$url" ]; then
      printf '%s\n' "$url" >"$GRAD_DIR/setup-url"; chmod 0600 "$GRAD_DIR/setup-url"
      rec "${PHASE}_installed" true "$rel installed; board $(sed -n 's/^AIDENHQ_BOARD_URL=//p' "$out" | tail -n 1)"
    else rec "${PHASE}_installed" false "$rel's installer exited 0 but printed no AIDENHQ_SETUP_URL"; fi
  else
    rec "${PHASE}_installed" false "$rel's installer failed: $(grep -v '^AIDENHQ_PROGRESS' "$out" | tail -n 3 | tr '\n' ' ')"
  fi
  sed 's/token=[A-Za-z0-9_-]*/token=…/g' "$out" | grep -v -i 'recovery key' || true
  timing "${PHASE}_install_${rel//./_}" $((SECONDS - t))
  jq -e '.ok' "$GRAD_DIR/checks/${PHASE}_installed.json" >/dev/null
}

health() { # release [check name]
  local rel=$1 name=${2:-${PHASE}_healthy} st running phase m bad="" n=0 board end
  core_name "$rel"
  m=$(manifest "$rel")
  # The updater settles after its run; give it up to 5 minutes to say good.
  end=$((SECONDS + 300))
  while :; do
    st=$(sudo "$UPDATER" status 2>/dev/null || echo '{}')
    running=$(jq -r '.running // ""' <<<"$st"); phase=$(jq -r '.phase // ""' <<<"$st")
    { [ "$running" = "$rel" ] && [ "$phase" = good ]; } || [ "$SECONDS" -ge "$end" ] && break
    sleep 5
  done
  [ "$running" = "$rel" ] && [ "$phase" = good ] || { rec "$name" false "the updater says ${running:-nothing} in phase ${phase:-unknown}, not $rel good"; return 1; }
  # Every container of the install (compose project labels) runs an image its manifest names, by digest.
  while read -r cname image; do
    n=$((n + 1))
    jq -e --arg i "$image" '[.images[]] | index($i) != null' "$m" >/dev/null || bad="$bad $cname=$image"
  done < <(sudo docker ps -q --filter label=com.docker.compose.project | xargs -r sudo docker inspect --format '{{.Name}} {{.Config.Image}}')
  [ "$n" -gt 0 ] || { rec "$name" false "no AidenHQ container is running"; return 1; }
  [ -z "$bad" ] || { rec "$name" false "images not in $rel's manifest:${bad}"; return 1; }
  board=$(jq -r '.exposure.url // empty' <<<"$st"); board=${board:-http://127.0.0.1:3121}
  curl -fsSk -o /dev/null --max-time 20 "$board/api/sign-in" || { rec "$name" false "the board at $board doesn't answer"; return 1; }
  rec "$name" true "$rel good; $n containers on its images; the board answers"
}

# The installed updater's `update <release>` into <out>; its exit code is the function's. The updater refuses at once while its lock
# is held (the kernel's settings push after first sign-up, or the previous hop's, holds it for seconds): retried for up to 5 minutes,
# then the refusal stands.
run_update() { # release out
  local rc=0 busy=$((SECONDS + 300))
  while :; do
    rc=0
    sudo timeout 2400 "$UPDATER" update "$1" >"$2" 2>&1 || rc=$?
    [ "$rc" != 0 ] && grep -q 'another updater command is running' "$2" && [ "$SECONDS" -lt "$busy" ] || break
    log "updater lock busy; retrying"; sleep 5
  done
  return "$rc"
}

# One update to <release>, followed until its run settles, recorded as <name>. <final> false: a stop on the way, not the candidate,
# whose failure is unjudged (it blocks the release, never rejects it).
update_to() { # release name final(true|false)
  local rel=$1 name=$2 final=$3 t=$SECONDS out="$GRAD_DIR/update-$1.log" rc=0
  core_name "$rel"
  run_update "$rel" "$out" || rc=$?
  cat "$out"
  if [ "$rc" = 0 ]; then settle "$rel" $((t + ${GRAD_UPDATE_SECONDS:-2400})) "$(tail -n 1 "$out")" "$name" "$final"
  elif [ "$rc" = 124 ]; then unjudged "$name" "the update to $rel didn't return in 40 minutes"
  else verdict "$name" "$final" "$(tail -n 3 "$out" | tr '\n' ' ')"; fi
  jq -e '.ok' "$GRAD_DIR/checks/$name.json" >/dev/null
}

# A failed check: the candidate's own (final) rejects; a stop on the way only blocks.
verdict() { # name final(true|false) note
  if [ "$2" = true ]; then rec "$1" false "$3"; else unjudged "$1" "$3 (a stop on the way, not the candidate)"; fi
}

update() {
  local t=$SECONDS rc=0
  update_to "$1" upgraded true || rc=$?
  timing upgrade $((SECONDS - t))
  return "$rc"
}

# The command's success is not the update's end: an updater that replaced itself hands the run to its restarted service and returns
# at once, and the service pulls, migrates and starts in the background. The run is followed in the state, within the update's own
# 40 minutes: good on <release> passes, a failed phase fails, still on its way when time is up is unjudged.
settle() { # release deadline(SECONDS) note name final(true|false)
  local rel=$1 end=$2 note=$3 name=$4 final=$5 st running phase
  while :; do
    st=$(sudo "$UPDATER" status 2>/dev/null || echo '{}')
    running=$(jq -r '.running // ""' <<<"$st" 2>/dev/null || true); phase=$(jq -r '.phase // ""' <<<"$st" 2>/dev/null || true)
    # Good is passed once settled: the updater records good before its finishing steps (module services, route, prune) and marks
    # the run settled after them; status does not carry the mark, so the state file is read.
    if [ "$running" = "$rel" ] && [ "$phase" = good ] && [ "$(sudo jq -r '.settled // false' "$STATE" 2>/dev/null || true)" = true ]; then
      rec "$name" true "$note"; return 0
    fi
    case "$phase" in failed*) verdict "$name" "$final" "the run to $rel ended $phase (${running:-nothing} running)"; return 0 ;; esac
    [ "$SECONDS" -lt "$end" ] || { unjudged "$name" "the run to $rel didn't settle in 40 minutes (${running:-nothing} in phase ${phase:-unknown}, settled: $(sudo jq -r '.settled // false' "$STATE" 2>/dev/null || echo unknown))"; return 0; }
    sleep "${GRAD_POLL:-5}"
  done
}

seed() {
  local r
  r=$(bun "$here/scenario.ts" seed | tail -n 1) || true
  if jq -e '.ok == true' <<<"$r" >/dev/null 2>&1; then rec "${PHASE}_seeded" true "$(jq -r .note <<<"$r")"
  else rec "${PHASE}_seeded" false "$(jq -r '.note // empty' <<<"$r" 2>/dev/null || echo "$r")"; fi
  jq -e '.ok' "$GRAD_DIR/checks/${PHASE}_seeded.json" >/dev/null
}

check_seed() {
  local r
  r=$(bun "$here/scenario.ts" check-seed | tail -n 1) || true
  if jq -e '.ok == true' <<<"$r" >/dev/null 2>&1; then rec "${PHASE}_data" true "$(jq -r .note <<<"$r")"
  else rec "${PHASE}_data" false "$(jq -r '.note // empty' <<<"$r" 2>/dev/null || echo "$r")"; fi
  jq -e '.ok' "$GRAD_DIR/checks/${PHASE}_data.json" >/dev/null
}

# A root watcher that kills the updater the moment the state file reads `migrated`, and leaves `$1` as its mark. The phase lasts
# well under a second on a fast host, shorter than a poll of `updater status` (a process start, then a sleep), so the file is read
# in a loop with shell builtins only (a read per ~20 ms, no process started) and the kill is the watcher's, not the poller's.
# It ends at its own deadline (`$3`, epoch seconds) or when `$2` exists. The updater writes the state file by rename, so every
# read is a whole file.
watch_migrated() { # mark stopfile deadline(epoch)
  sudo bash -c '
    f=$1; mark=$2; stop=$3; end=$4; mkfifo "$mark.tick" && exec {tick}<> "$mark.tick" && rm -f "$mark.tick" || exit 1
    while [ ! -e "$stop" ] && [ "$(printf "%(%s)T" -1)" -lt "$end" ]; do
      { s=$(<"$f"); } 2>/dev/null || s=""
      if [[ $s =~ \"phase\"[[:space:]]*:[[:space:]]*\"migrated\" ]] && pkill -KILL -x aidenhq-updater; then : >"$mark"; exit 0; fi
      read -r -t 0.02 -u "$tick" _ || true
    done' _ "$STATE" "$1" "$2" "$3"
}

# One hop with the updater killed the moment its state reads `migrated`: the updater writes a phase before it runs it, so the
# migration is about to run or running, and the kill (systemd stops the unit's whole group) stops the migrator before it commits.
# Its own restart must resume the run and reach good on <release>. A hop whose release carries a new updater binary is finished by the service, not
# by the command, so the state is followed, never the command. A hop that never saw the kill is never passed: it is unjudged (it
# blocks the release, never rejects it), with whether the state file recorded `migrated` at all. A run that stays short of good on
# a stop that is not the candidate is not the candidate's failure either (unjudged: it blocks, never rejects).
kill_hop() { # release final(true|false)
  api_room   # before this hop's timers start
  local rel=$1 final=$2 out="$GRAD_DIR/update-$1.log" st phase running killed=0 pid="" wpid="" end=$((SECONDS + 2400)) busy=$((SECONDS + 300))
  local mark="$GRAD_DIR/killed-$1" stop="$GRAD_DIR/watch-stop-$1" seen
  core_name "$rel"
  rm -f "$mark" "$stop"
  fail() { verdict "${PHASE}_updated" "$final" "$1"; }
  watch_migrated "$mark" "$stop" "$(( $(date +%s) + 2400 ))" & wpid=$!
  while [ "$SECONDS" -lt "$end" ]; do
    if [ -z "$pid" ]; then sudo timeout 2400 "$UPDATER" update "$rel" >"$out" 2>&1 & pid=$!; fi
    st=$(sudo "$UPDATER" status 2>/dev/null || echo '{}')
    running=$(jq -r '.running // ""' <<<"$st" 2>/dev/null || true); phase=$(jq -r '.phase // ""' <<<"$st" 2>/dev/null || true)
    if [ -e "$mark" ]; then break; fi
    if { [ "$running" = "$rel" ] && [ "$phase" = good ]; }; then break; fi
    case "$phase" in failed*) break ;; esac
    if ! kill -0 "$pid" 2>/dev/null; then
      # The previous hop's settings push may still hold the updater's lock (as in run_update): retried for up to 5 minutes.
      if grep -q 'another updater command is running' "$out" 2>/dev/null && [ "$SECONDS" -lt "$busy" ]; then log "updater lock busy; retrying"; pid=""; sleep 5; continue; fi
    fi
    sleep "${GRAD_POLL:-1}"
  done
  touch "$stop"; wait "$wpid" 2>/dev/null || true
  [ -z "$pid" ] || wait "$pid" 2>/dev/null || true
  if [ -e "$mark" ]; then killed=1; log "killed the updater at migrated on the way to $rel"; fi
  if [ "$killed" = 0 ]; then
    seen=$(sudo jq -r '.phases.migrated // empty' "$STATE" 2>/dev/null || true)
    case "$phase" in
      failed*) fail "the run on the way to $rel ended $phase before migrated" ;;
      *) unjudged "${PHASE}_updated" "the updater never showed migrated on the way to $rel (${phase:-no state} when polling ended; the state file $([ -n "$seen" ] && echo did || echo did not) record the phase)" ;;
    esac
    return 1
  fi
  sudo systemctl start aidenhq-updater || true
  end=$((SECONDS + 1800))
  while :; do
    st=$(sudo "$UPDATER" status 2>/dev/null || echo '{}')
    running=$(jq -r '.running // ""' <<<"$st"); phase=$(jq -r '.phase // ""' <<<"$st")
    [ "$running" = "$rel" ] && [ "$phase" = good ] && return 0
    case "$phase" in failed*) fail "after the kill the run on the way to $rel ended $phase"; return 1 ;; esac
    [ "$SECONDS" -lt "$end" ] || { fail "30 minutes after the kill the updater says ${running:-nothing} in phase ${phase:-unknown}, not $rel good"; return 1; }
    sleep "${GRAD_POLL:-5}"
  done
}

# Each hop is performed by its target's own updater: the installed one replaces itself with the target's at `verified`, before
# anything is stopped, and that binary pulls, migrates and resumes. So only the hop into the candidate runs an updater a fix can
# still reach, and only that hop is killed; the stops on the way (released updaters, frozen) are plain updates followed to good.
route() { # release...: every stop in order, the candidate last
  local t=$SECONDS rel
  [ "$#" -gt 0 ] || die "route <release>..."
  local last=${*: -1}
  for rel in "${@:1:$#-1}"; do api_room; update_to "$rel" "${PHASE}_updated" false || { timing route $((SECONDS - t)); return 1; }; done
  kill_hop "$last" true || { timing route $((SECONDS - t)); return 1; }
  rec "${PHASE}_updated" true "$* reached good, the updater killed at migrated on the way to $last"
  timing route $((SECONDS - t))
}

chat() {
  local label=$1 t=$SECONDS r
  r=$(bun "$here/scenario.ts" chat "$label" | tail -n 1) || true
  if jq -e '.ok == true' <<<"$r" >/dev/null 2>&1; then rec "${PHASE}_chat_${label}" true "$(jq -r .note <<<"$r")"
  else rec "${PHASE}_chat_${label}" false "$(jq -r '.note // empty' <<<"$r" 2>/dev/null || echo "$r")"; fi
  timing "${PHASE}_chat_${label}" $((SECONDS - t))
  jq -e '.ok' "$GRAD_DIR/checks/${PHASE}_chat_${label}.json" >/dev/null
}

# The release proof: ok, failed, or unjudged (an inconclusive proof, no provider set up), which blocks without rejecting.
box_proof() { # release
  local rel=$1 t=$SECONDS r
  core_name "$rel"
  r=$(bun "$here/scenario.ts" box-proof "$rel" | tail -n 1) || true
  if jq -e '.ok == true' <<<"$r" >/dev/null 2>&1; then rec "${PHASE}_box_proof" true "$(jq -r .note <<<"$r")"
  elif jq -e '.ok == false' <<<"$r" >/dev/null 2>&1; then rec "${PHASE}_box_proof" false "$(jq -r .note <<<"$r")"
  else unjudged "${PHASE}_box_proof" "$(jq -r '.note // empty' <<<"$r" 2>/dev/null || echo "$r")"; fi
  timing "${PHASE}_box_proof" $((SECONDS - t))
  jq -e '.ok == true' "$GRAD_DIR/checks/${PHASE}_box_proof.json" >/dev/null
}

first_run() {
  [ -s "$GRAD_DIR/setup-url" ] || die "no setup link (the install didn't finish)"
  if bun "$here/scenario.ts" first-run "$(cat "$GRAD_DIR/setup-url")"; then rec "${PHASE}_first_run" true "owner signed up and signed in"
  else rec "${PHASE}_first_run" false "first run failed (see the job log)"; return 1; fi
}

logs() {
  local dir=${1:?logs <dir>}
  mkdir -p "$dir"
  sudo "$UPDATER" status >"$dir/status.json" 2>&1 || true
  sudo cat "$STATE" >"$dir/state.json" 2>&1 || true
  sudo journalctl -u aidenhq-updater --no-pager -n 2000 >"$dir/updater.log" 2>&1 || true
  sudo docker ps -a --format '{{.Names}} {{.Image}} {{.Status}}' >"$dir/containers.txt" 2>&1 || true
  for c in $(sudo docker ps -a --filter label=com.docker.compose.project --format '{{.Names}}'); do sudo docker logs --tail 500 "$c" >"$dir/$c.log" 2>&1 || true; done
  cp "$GRAD_DIR"/install-*.log "$GRAD_DIR"/update-*.log "$dir/" 2>/dev/null || true
  # The teammates and modules as the database holds them: a chat refused for its teammate is read from here.
  local pg; pg=$(sudo docker ps --filter label=com.docker.compose.service=postgres --format '{{.Names}}' | head -n 1)
  [ -z "$pg" ] || sudo docker exec "$pg" sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "select key, module, enabled, internal from core.agents order by key" -c "select * from core.modules order by 1"' >"$dir/db.txt" 2>&1 || true
  # Secrets never leave: the setup token and the model key are scrubbed from everything collected.
  sudo chown -R "$(id -u)" "$dir"
  find "$dir" -type f -exec sed -i -e 's/token=[A-Za-z0-9_-]*/token=…/g' -e 's/sk-or-[A-Za-z0-9_-]*/sk-or-…/g' {} +
}

case "${1:-}" in
  prepare) prepare ;;
  install) install_release "${2:?install <release>}" ;;
  first-run) first_run ;;
  health) health "${2:?health <release> [check name]}" "${3:-}" ;;
  update) update "${2:?update <release>}" ;;
  chat) chat "${2:?chat <label>}" ;;
  box-proof) box_proof "${2:?box-proof <release>}" ;;
  seed) seed ;;
  route) shift; route "$@" ;;
  check-seed) check_seed ;;
  logs) logs "${2:-}" ;;
  run)
    cand=${2:?run <candidate> [<baseline>]} base=${3:-}
    if [ -z "$base" ]; then
      PHASE=fresh; install_release "$cand" && first_run && health "$cand" && chat first && box_proof "$cand"
    else
      PHASE=upgrade; install_release "$base" && first_run && health "$base" baseline_healthy && update "$cand" && health "$cand" && chat after && box_proof "$cand"
    fi ;;
  *) sed -n '2,/^set -euo/p' "$0" | sed '$d'; exit 2 ;;
esac
