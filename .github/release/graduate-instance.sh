#!/usr/bin/env bash
# shellcheck disable=SC2016,SC2024  # single-quoted programs run in another shell; redirects write the runner's own files
# The host's side of graduation's test instance: inside the standing VM (graduate.yml through graduate-remote.sh: begin,
# upgrade), on a fresh GitHub-hosted runner with no token (graduate-fresh.yml: the from-scratch install), or on a fresh Ubuntu
# VM given the same env (README "Release graduation", `run`): the service user, the disk,
# the baseline install with its own published installer, the upgrade by the installed updater, and the host
# checks after it. The owner's side (first run, a chat, the checks after the upgrade) is graduate-scenario.mjs.
#   bash graduate-instance.sh prepare                 service user (uid 1000, as Paperclip's image wants) and disk
#   bash graduate-instance.sh prepull-start           in the background: the candidate's images the baseline runs (prepull)
#   bash graduate-instance.sh install                 BASELINE's install.sh (checked against BASELINE_INSTALL_DIGEST)
#   bash graduate-instance.sh begin                   the standing instance (graduate-remote.sh): a clean run directory, the
#                                                     instance on BASELINE (moved there first if latest moved) and good
#   bash graduate-instance.sh upgrade                 TAG through the instance's own updater (AIDENHQ_UPDATE_CANDIDATE), or
#                                                     its installer run again when its file sets upgrade_from_previous: manual
#   bash graduate-instance.sh release-check           running release, kernel and images; generation
#   bash graduate-instance.sh result                  result.json, its verdict and the timings (graduate-checks.mjs)
#   bash graduate-instance.sh logs <dir>              what a failure needs, secrets redacted
#   bash graduate-instance.sh run                     every phase in order, then result (a manual VM run)
# Each check's outcome goes to $GRAD_DIR/checks/<name>.json and each phase's seconds to $GRAD_DIR/timings/<phase>.json
# (graduate-checks.mjs reads them). Every wait is bounded.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
: "${GRAD_DIR:=$HOME/graduate-run}" "${GITHUB_REPOSITORY:=Aiden-HQ/aidenhq-distro}"
export GRAD_DIR GITHUB_REPOSITORY
[ -d "$GRAD_DIR" ] || mkdir -m 0700 "$GRAD_DIR"
TMPD=${RUNNER_TEMP:-/tmp}
SVC=aidenhq SVC_HOME=/home/aidenhq
CO=$SVC_HOME/aidenhq INST=$SVC_HOME/aidenhq-instance STATE=$SVC_HOME/.local/state/aidenhq   # ops/setup.sh's AIDENHQ_STATE_DIR
NEED_GB=70   # the installer refuses below 60 GB free; the upgrade's images need room on top
log() { printf '%s %s\n' "$(date -u +%H:%M:%S)" "$*"; }
die() { echo "::error::$*"; exit 1; }
rec() { # name true|false [note]: its own file, as graduate-checks.mjs writeCheck
  mkdir -p "$GRAD_DIR/checks"
  jq -nc --argjson ok "$([ "$2" = true ] && echo true || echo false)" --arg note "${3:-}" '{ok: $ok, note: ($note | gsub("[\r\n]+"; " ") | .[0:280])}' >"$GRAD_DIR/checks/$1.json"
  log "$([ "$2" = true ] && echo 'ok  ' || echo FAIL) $1${3:+: $3}"
}
# What this test can't do (e.g. an owner's tap): a note only, never a decided check, and the `harness` mark, so the verdict
# is "harness" and the candidate stays pending without counting toward its rejection (graduate.mjs onFailure); exits.
harness() { # name note
  mkdir -p "$GRAD_DIR/checks"
  jq -nc --arg note "harness: $2" '{ok: null, note: ($note | gsub("[\r\n]+"; " ") | .[0:280])}' >"$GRAD_DIR/checks/$1.json"
  touch "$GRAD_DIR/harness"
  die "the test can't judge $TAG: $2"
}
timing() { # phase seconds
  mkdir -p "$GRAD_DIR/timings"; echo "$2" >"$GRAD_DIR/timings/$1.json"; echo "timing: $1 $2s"
}
svc_uid() { id -u "$SVC"; }
# As the service user, in its home, with its user systemd bus (setup enables lingering).
as_svc() { local u; u=$(svc_uid); sudo -u "$SVC" -H env XDG_RUNTIME_DIR="/run/user/$u" DBUS_SESSION_BUS_ADDRESS="unix:path=/run/user/$u/bus" bash -c 'cd "$HOME" && "$@"' _ "$@"; }
gb() { df -Pk "$1" | awk 'NR==2 { print int($4 / 1048576) }'; }
# A command line in the checkout, as the service user, with the checkout's .env exported (what the kernel reads); "$1".. are args.
in_co() { local c=$1; shift; as_svc bash -c 'cd ~/aidenhq && set -a && { [ ! -f .env ] || . ./.env; } && set +a && eval "$0"' "$c" "$@"; }
# A kernel record's "state rule" (kernel.db, read-only), empty when there is none.
record_state() {
  [ -n "$2" ] || return 0
  sudo node -e 'const { DatabaseSync } = require("node:sqlite"); const r = new DatabaseSync(process.argv[1], { readOnly: true }).prepare("SELECT state, rule FROM records WHERE id = ?").get(process.argv[2]); if (r) console.log(`${r.state} ${r.rule ?? ""}`)' "$1/kernel/kernel.db" "$2" 2>/dev/null || true
}
# A kernel record's reviewer verdict: "state<TAB>review_code<TAB>the review note's first line" (kernel.db, read-only), empty when
# there is none or an older kernel has no such columns. Same tolerance as record_state: an absent db is not a failure here.
record_review() {
  [ -n "$2" ] || return 0
  sudo node -e 'const { DatabaseSync } = require("node:sqlite"); const r = new DatabaseSync(process.argv[1], { readOnly: true }).prepare("SELECT state, review_code, review FROM records WHERE id = ?").get(process.argv[2]); if (r) console.log([r.state ?? "", r.review_code ?? "", String(r.review ?? "").split(/\r?\n/)[0].replace(/\t/g, " ").trim()].join("\t"))' "$1/kernel/kernel.db" "$2" 2>/dev/null || true
}
# The `upgraded` failure note: today's "TAG didn't install: why", then the record's reviewer verdict when its id is known —
# the kernel deletes `flight` from state.json when the record ends, so the id comes from $GRAD_DIR/flight-record. The record id
# and review_code go first and the review note's first line last, cut with … so the whole note stays inside rec()'s 280 chars.
upgraded_note() { # data tag why [record id]
  local head="$2 didn't install: $3" rv code line
  [ -n "${4:-}" ] || { printf '%s' "$head"; return 0; }
  rv=$(record_review "$1" "$4")
  IFS=$'\t' read -r _ code line <<<"$rv" || true
  jq -nr --arg tag "$2" --arg why "$3" --arg id "$4" --arg code "$code" --arg line "$line" '
    ($tag + " didn\u0027t install: ") as $tp
    | ($tp + $why) as $h
    | ("record " + $id + (if $code == "" then "" else " review_code " + $code end)) as $d
    | ($h + " (" + $d + ")") as $b
    # A why longer than the cap (the kernel allows 400): keep the tag, cut the why, and the record id and code still fit.
    | if ($b | length) > 280 then
        (280 - ($tp | length) - ($d | length) - 3) as $room
        | $tp + (if $room >= 2 then ($why[0:$room - 1] + "…") else "" end) + " (" + $d + ")"
      elif $line == "" then $b
      else
        ($h + " (" + $d + " review: " + $line + ")") as $f
        | if ($f | length) <= 280 then $f
          else (($f | length) - 280) as $over
            # No room left for one review character and the ellipsis: the record id and code alone.
            | if (($line | length) - $over) < 2 then $b
              else $h + " (" + $d + " review: " + ($line[0:($line | length) - $over - 1] + "…") + ")"
              end
          end
      end'
}
# The newest apply generation (ops/lib/generations.sh), as JSON ({} before any); good_on SHA: it is good on that product.
last_gen() { local g; g=$(sudo tail -1 "$STATE/generations.jsonl" 2>/dev/null || true); { [ -n "$g" ] && jq -c . <<<"$g" 2>/dev/null; } || echo '{}'; }
good_on() { [ "$(last_gen | jq -r '"\(.health) \(.product)"')" = "good $1" ]; }
# Where the kernel keeps its state: its checkout's .env over the defaults, as the kernel reads it (kernel/src/env.ts).
data_dir() { in_co 'node -e "console.log(require(\"node:path\").resolve(process.env.AIDENHQ_DATA_DIR || \"data\"))"'; }
# The candidate's release file, checked against the digest select read; its path.
candidate_file() {
  : "${TAG:?}" "${CANDIDATE_FILE_DIGEST:?}"
  local f="$TMPD/candidate-$TAG.json"
  [ -s "$f" ] || curl -fsSL --retry 3 -o "$f" "https://github.com/$GITHUB_REPOSITORY/releases/download/$TAG/$TAG.json"
  [ "sha256:$(sha256sum "$f" | cut -d' ' -f1)" = "$CANDIDATE_FILE_DIGEST" ] || { rm -f "$f"; die "$TAG.json isn't the asset select read"; }
  echo "$f"
}

prepare() {
  # The baseline's installer and host setup may predate the retry setting: a mirror's transient error (a 503) retries
  # instead of failing the install. The same file the product's host setup writes.
  echo 'Acquire::Retries "5";' | sudo tee /etc/apt/apt.conf.d/80-aidenhq-retries >/dev/null
  # GitHub's runner image puts its own user's XDG_RUNTIME_DIR (/run/user/1001) and XDG_CONFIG_HOME in /etc/environment, and
  # every user's systemd manager passes them to its units: the kernel's `systemd-run --user` then dials the runner's bus and
  # fails ("Failed to connect to bus: Permission denied"), so no kernel-launched apply could start. On a hosted runner only,
  # before the service user's manager first starts, drop them, as on a fresh server.
  [ "${GITHUB_ACTIONS:-}" != true ] || sudo sed -i '/^XDG_/d' /etc/environment
  # Hosted runner only: two things the installer's `apt-get upgrade` does here that no fresh server pays for, together about
  # 2 minutes of a 9-minute install in a measured run. The image's firefox package is a shim whose upgrade runs
  # `snap install firefox` (minutes of unsquashfs, never used here): held, apt skips it. needrestart scans and may restart
  # services after every package step: list only. Nothing here is used by the instance.
  if [ "${GITHUB_ACTIONS:-}" = true ]; then
    sudo apt-mark hold firefox >/dev/null 2>&1 || true
    if [ -d /etc/needrestart/conf.d ]; then echo "\$nrconf{restart} = 'l';" | sudo tee /etc/needrestart/conf.d/90-aidenhq-graduate.conf >/dev/null; fi
  fi
  # The service user as the installer makes it (ensure_user), made first so its uid is 1000: the stack runs as it (PUID) and
  # the pinned Paperclip image writes its own files as 1000 when it starts (distro #49). The installer finds it and keeps it.
  if ! id "$SVC" >/dev/null 2>&1; then
    # GitHub's ubuntu-24.04 image keeps its build user (packer) at uid and gid 1000: on a hosted runner only, move it aside
    # (it runs nothing) so the service user gets 1000, as on a fresh server.
    local other
    other=$(getent passwd 1000 | cut -d: -f1 || true)
    if [ -n "$other" ] && [ "${GITHUB_ACTIONS:-}" = true ] && ! pgrep -u 1000 >/dev/null; then
      sudo usermod -u 1990 "$other"
      ! getent group 1000 >/dev/null || sudo groupmod -g 1990 "$(getent group 1000 | cut -d: -f1)"
      log "moved $other off uid 1000 (to 1990)"
    fi
    if getent passwd 1000 >/dev/null; then
      echo "::warning::uid 1000 is $(getent passwd 1000 | cut -d: -f1) on this runner: $SVC gets another uid (Paperclip's image expects 1000)"
      sudo useradd -m -s /bin/bash "$SVC"
    else sudo useradd -m -u 1000 -s /bin/bash "$SVC"; fi
    sudo usermod -aG sudo "$SVC"
    echo "$SVC ALL=(ALL) NOPASSWD:ALL" | sudo tee "/etc/sudoers.d/90-aidenhq-$SVC" >/dev/null
    sudo chmod 0440 "/etc/sudoers.d/90-aidenhq-$SVC"
  fi
  log "service user $SVC uid $(svc_uid)"
  # The disk, as measured here: the installer's own minimum stays as it is for everyone; the runner makes room for it.
  local before mnt=none
  before=$(gb /); [ -d /mnt ] && mnt=$(gb /mnt)
  log "free before: / ${before} GB, /mnt ${mnt} GB"; df -h / /mnt 2>/dev/null || df -h /
  # Only on a GitHub-hosted runner: a VM's own files and images are never touched.
  if [ "${GITHUB_ACTIONS:-}" = true ] && [ "$(gb /)" -lt "$NEED_GB" ]; then
    # Preinstalled toolchains nothing here uses.
    sudo rm -rf /usr/local/lib/android /usr/share/dotnet /opt/ghc /usr/local/.ghcup /opt/hostedtoolcache/CodeQL /usr/share/swift \
      /usr/local/share/powershell /usr/local/share/chromium /opt/microsoft /opt/google /usr/local/julia* || true
    sudo docker image prune -af >/dev/null 2>&1 || true
    log "free after removing preinstalled toolchains: / $(gb /) GB"
  fi
  local moved=no
  if [ "${GITHUB_ACTIONS:-}" = true ] && [ "$(gb /)" -lt "$NEED_GB" ] && [ "$mnt" != none ] && [ "$(gb /mnt)" -ge "$NEED_GB" ]; then
    # Docker's and containerd's data and the service user's home (the checkout) on the runner's second disk, before any of
    # them is used by the install.
    sudo systemctl stop docker.socket docker containerd 2>/dev/null || true
    for d in /var/lib/docker /var/lib/containerd "$SVC_HOME"; do
      sudo mkdir -p "/mnt/grad$d" "$d"
      sudo cp -a "$d/." "/mnt/grad$d/" 2>/dev/null || true
      sudo mount --bind "/mnt/grad$d" "$d"
    done
    sudo systemctl start containerd docker 2>/dev/null || true
    moved=yes
  fi
  local dock=/var/lib/docker
  [ -d "$dock" ] || dock=/var/lib
  [ "$(gb "$dock")" -ge 60 ] && [ "$(gb "$SVC_HOME")" -ge 60 ] \
    || die "this runner has $(gb "$dock") GB free for Docker and $(gb "$SVC_HOME") GB for the checkout; the installer needs 60 GB (measured: / ${before} GB, /mnt ${mnt} GB at start)"
  local line
  line="Runner disk: / ${before} GB free at start, $(gb /) GB after cleanup; /mnt ${mnt} GB; data moved to /mnt: ${moved}."
  log "$line"; [ -z "${GITHUB_STEP_SUMMARY:-}" ] || echo "$line" >>"$GITHUB_STEP_SUMMARY"
}


# The candidate's images that the baseline runs, pulled by digest while the baseline installs and its scenario runs, so the
# upgrade's apply mostly restarts (its own `compose pull --policy missing` fetches whatever isn't here yet). Only images of a
# repository the baseline itself pulled: nearly every image changes with each cut, and the release file also lists images
# this install never runs. Started after prepare (Docker's data is where it stays) and only pulls a repository the
# installer has already pulled, so it never takes disk before the installer's own disk check. It never records a check or
# fails the run: anything it misses, the apply pulls.
prepull_start() {
  ( candidate_file >/dev/null ) || { log "no pre-pull: the candidate's release file didn't load (the apply pulls everything)"; return 0; }
  setsid nohup bash "$here/graduate-instance.sh" prepull >"$GRAD_DIR/prepull.log" 2>&1 </dev/null &
  log "pre-pulling $TAG's images in the background (prepull.log)"
}
prepull() {
  local f t0=$SECONDS end=$((SECONDS + 120 * 60)) last=0 pulled=0 ref repo present todo
  declare -A tries=()
  f=$(candidate_file)
  # Until the install has ended and a pass after it found nothing left to pull (2 hours at most).
  while [ "$SECONDS" -lt "$end" ]; do
    [ -f "$GRAD_DIR/install.done" ] && last=$((last + 1))
    todo=()
    if present=$(sudo docker images --format '{{.Repository}}' 2>/dev/null | sort -u) && [ -n "$present" ]; then
      while IFS= read -r ref; do
        repo=${ref%@*}
        grep -qxF "$repo" <<<"$present" || continue
        sudo docker image inspect "$ref" >/dev/null 2>&1 && continue
        [ "${tries[$ref]:-0}" -lt 3 ] || continue
        tries[$ref]=$((${tries[$ref]:-0} + 1)); todo+=("$ref")
      done < <(jq -r '.images // {} | .[]' "$f" | sort -u)
    fi
    if [ "${#todo[@]}" -gt 0 ]; then
      log "pulling ${#todo[@]}: ${todo[*]##*/}"
      printf '%s\n' "${todo[@]}" | xargs -P 6 -I{} sh -c 'sudo docker pull -q "$1" >/dev/null 2>&1 || echo "pull failed (retried next pass): $1"' _ {}
      pulled=$((pulled + ${#todo[@]}))
    elif [ "$last" -ge 2 ]; then break
    else sleep 10; fi
  done
  log "done: $pulled pulls in $((SECONDS - t0))s"
  timing prepull $((SECONDS - t0))
  touch "$GRAD_DIR/prepull.done"
}

install_baseline() {
  : "${BASELINE:?}" "${BASELINE_INSTALL_DIGEST:?}"
  local d="$TMPD/baseline-installer"
  mkdir -p "$d"; chmod 0755 "$d"
  curl -fsSL --retry 3 -o "$d/install.sh" "https://github.com/$GITHUB_REPOSITORY/releases/download/$BASELINE/install.sh"
  [ "sha256:$(sha256sum "$d/install.sh" | cut -d' ' -f1)" = "$BASELINE_INSTALL_DIGEST" ] || die "$BASELINE's install.sh isn't the published asset select read"
  chmod 0644 "$d/install.sh"
  log "installing $BASELINE with its own installer (non-interactive, no Tailscale)"
  # The model key reaches the installer in its environment only (sudo keeps that one variable); the installer writes it to
  # setup's root-only config file. Never on a command line.
  local rc=0
  (cd / && sudo --preserve-env=OPENROUTER_KEY env AIDENHQ_USER="$SVC" AIDENHQ_OWNER_EMAIL=owner@example.com \
    AIDENHQ_OWNER_NAME="Graduation Owner" AIDENHQ_TIMEZONE=UTC sh "$d/install.sh" --non-interactive --no-tailscale) \
    >"$GRAD_DIR/install.log" 2>&1 </dev/null || rc=$?
  touch "$GRAD_DIR/install.done"
  # The log without the one-time setup token.
  sed -E 's/(token=)[A-Za-z0-9_-]+/\1REDACTED/g' "$GRAD_DIR/install.log" | grep -E '^(==>|    |AIDENHQ_PROGRESS|error|Install stopped)' | tail -150 || true
  [ "$rc" = 0 ] || { rec baseline_installed false "the installer exited $rc"; exit 1; }
  sed -n 's/^AIDENHQ_SETUP_URL=//p' "$GRAD_DIR/install.log" | tail -1 >"$GRAD_DIR/setup-url"
  [ -s "$GRAD_DIR/setup-url" ] || { rec baseline_installed false "no AIDENHQ_SETUP_URL line"; exit 1; }
  # The installer recreates Paperclip and the board just before it prints the link, and returns without waiting for them
  # (setup.sh up to at least 2026.11.19.9). An owner opens the link minutes later, this test within a second: in runs
  # 44622279180 and 44624263587 the board's first call met a Paperclip 3 seconds old ("fetch failed"). Both healthy first.
  local st='' hend=$((SECONDS + 5 * 60))
  until [ "$st" = healthy ]; do
    st=$(in_co 'docker compose ps -q paperclip board | xargs -r docker inspect -f "{{.State.Health.Status}}"' 2>/dev/null | sort -u | tr '\n' ' ' | sed 's/ $//')
    [ "$st" = healthy ] && break
    [ "$SECONDS" -lt "$hend" ] || { rec baseline_installed false "Paperclip and the board weren't healthy 5 minutes after the install (${st:-no containers})"; exit 1; }
    sleep 1
  done
  if sudo grep -Eq "^release: \{ *name: \"?${BASELINE//./\\.}\"?" "$INST/instance.yaml"; then rec baseline_installed true "$BASELINE"
  else rec baseline_installed false "instance.yaml doesn't pin $BASELINE"; exit 1; fi
}

# The upgrade an owner makes for a release whose file says `upgrade_from_previous: "manual"` (the baseline's updater can't land
# it): the candidate's own published installer, run again on the instance (INSTALL.md "Upgrades"), checked against the asset
# digest select read (IDENTITY).
upgrade_by_installer() {
  : "${IDENTITY:?}"
  local d="$TMPD/candidate-installer" want t=$SECONDS rc=0
  want=$(jq -er '.assets["install.sh"]' <<<"$IDENTITY")
  mkdir -p "$d"; chmod 0755 "$d"
  curl -fsSL --retry 3 -o "$d/install.sh" "https://github.com/$GITHUB_REPOSITORY/releases/download/$TAG/install.sh"
  [ "sha256:$(sha256sum "$d/install.sh" | cut -d' ' -f1)" = "$want" ] || die "$TAG's install.sh isn't the published asset select read"
  chmod 0644 "$d/install.sh"
  log "upgrading to $TAG by running its installer again (its release file sets upgrade_from_previous: manual)"
  (cd / && sudo --preserve-env=OPENROUTER_KEY env AIDENHQ_USER="$SVC" AIDENHQ_OWNER_EMAIL=owner@example.com \
    AIDENHQ_OWNER_NAME="Graduation Owner" AIDENHQ_TIMEZONE=UTC sh "$d/install.sh" --non-interactive --no-tailscale) \
    >"$GRAD_DIR/upgrade-install.log" 2>&1 </dev/null || rc=$?
  sed -E 's/(token=)[A-Za-z0-9_-]+/\1REDACTED/g' "$GRAD_DIR/upgrade-install.log" | grep -E '^(==>|    |AIDENHQ_PROGRESS|error|Install stopped)' | tail -80 || true
  [ "$rc" = 0 ] || { rec upgraded false "$TAG's installer, run again, exited $rc"; exit 1; }
  timing upgrade_install $((SECONDS - t)); t=$SECONDS
  await_good "$KERNEL" || true; timing upgrade_generation $((SECONDS - t))
  if good_on "$KERNEL"; then rec upgraded true "$TAG installed by running its installer again (upgrade_from_previous: manual); generation $(last_gen | jq -r .n) good"
  else rec upgraded false "the apply generation isn't good on ${KERNEL:0:12}: $(last_gen)"; exit 1; fi
}

# The instance's updater, asked for `release` by name (candidate: yes for a pre-release, with AIDENHQ_UPDATE_CANDIDATE), until
# its check prepares it: verified and prepared as any release. A hop it prepares on the way (a graduated release, when the
# checkpoint moved) is installed first. GitHub's API, unauthenticated, may be rate-limited (403/429) on a shared address: asked
# again for 10 minutes, then the infrastructure's failure (no check recorded: incomplete, never the candidate's). Any other
# answer is asked again every 2 seconds within the same 10 minutes. Returns 1 with the last answer in $prep_out.
prep_out=''
prepare_release() { # data release yes|no
  local got end=$((SECONDS + 10 * 60))
  settled "$1"
  while :; do
    prep_out=$(in_co 'if [ "$2" = yes ]; then export AIDENHQ_UPDATE_CANDIDATE="$1"; fi; node --disable-warning=ExperimentalWarning kernel/src/updates.ts check "$1" graduate' "$2" "$3" 2>&1) || true
    log "check: $prep_out"
    got=$(sed -n 's/^release \(v\{0,1\}[0-9.]*\) prepared .*/\1/p' <<<"$prep_out" | head -1)
    if [ -n "$got" ] && [ "$got" != "$2" ]; then
      log "hop: $got first"; file_now "$1" "$got"; await_install "$1" "$got"
      end=$((SECONDS + 10 * 60)); continue
    fi
    [ "$got" = "$2" ] && return 0
    if [ "$SECONDS" -ge "$end" ]; then
      grep -qE 'answered (403|429)' <<<"$prep_out" && die "GitHub's API rate-limited the instance's updater for 10 minutes (infrastructure, not $2): $prep_out"
      return 1
    fi
    if grep -qE 'answered (403|429)' <<<"$prep_out"; then sleep 30; else sleep 2; fi
  done
}
# The instance settled before a release is asked for (5 minutes): no update prepared or filed, no apply running, the last
# generation good. A release prepared while an apply still moves the instance's main fails to land, and an older kernel then
# drops it (run 47549170562).
settled() { # data
  local st end=$((SECONDS + 5 * 60))
  while :; do
    st=$(sudo cat "$1/updates/state.json" 2>/dev/null || echo '{}')
    if [ -z "$(jq -r '(.ready.release // "") + (.flight.record // "")' <<<"$st")" ] && ! pgrep -f apply-config-work.sh >/dev/null \
      && [ "$(last_gen | jq -r .health)" = good ]; then return 0; fi
    [ "$SECONDS" -lt "$end" ] || die "the instance didn't settle in 5 minutes (an update or apply still running): $(jq -c '{ready: (.ready.release // null), flight, error}' <<<"$st") last generation: $(last_gen)"
    sleep 1
  done
}
# The owner's Update now for the release the check just prepared (graduate-scenario.mjs file-now), so the kernel files it at
# once instead of at its next updates pass (every 5 minutes). Only while it is prepared and not yet filed (a kernel that
# files at once has already); a failure here is logged and the pass files it.
file_now() { # data release
  local st; st=$(sudo cat "$1/updates/state.json" 2>/dev/null || echo '{}')
  [ "$(jq -r '.ready.release // ""' <<<"$st")" = "$2" ] && [ -z "$(jq -r '.flight.record // ""' <<<"$st")" ] || return 0
  node "$here/graduate-scenario.mjs" file-now "$2" || log "Update now for $2 didn't go through: the kernel's next updates pass files it"
}
# A prepared release, followed to its end through the AI reviewer or panel: installed (0) or not (the kernel's why in
# $why_out, 1), within 20 minutes. A record that waits on the owner (Tier 2 on its merits, e.g. new module authority under a
# baseline that keeps it the owner's) needs a tap this test doesn't make: the run stops there as the harness's limit.
why_out=''
follow_release() { # data release [timing-phase-for-filing]
  local st='{}' rec_state='' shown=0 end=$((SECONDS + 20 * 60)) filed='' rec_id='' saved_rec='' t=$SECONDS gone=0
  while [ "$SECONDS" -lt "$end" ]; do
    st=$(sudo cat "$1/updates/state.json" 2>/dev/null || echo '{}')
    [ "$(jq -r '.last.release // ""' <<<"$st")" = "$2" ] && break
    # Neither prepared, filed nor asked for again (a moved main is re-asked), and not ended: the kernel dropped it (e.g. re-prepared on a moved main without the
    # candidate's name). Said within seconds, as the harness's limit (the baseline's kernel, never the candidate's failure).
    if [ "$(jq -r --arg r "$2" '[.ready.release, .flight.release, .asking.release] | index($r) != null' <<<"$st")" = true ]; then gone=0
    elif [ $((gone += 1)) -ge 15 ]; then harness upgraded "the instance's kernel dropped $2 before it ended (not prepared, not filed): $(jq -c '{ready: (.ready.release // null), flight, last, error}' <<<"$st")"; fi
    rec_id=$(jq -r '.flight.record // ""' <<<"$st")
    if [ -z "$filed" ] && [ -n "$rec_id" ] && [ -n "${3:-}" ]; then filed=1; timing "$3" $((SECONDS - t)); fi
    # The record id survives the kernel deleting `flight` from state.json when the record ends (kernel/src/updates.ts
    # follow(), `delete s.flight`), so the failure note can still name the card's reviewer verdict.
    if [ -n "$rec_id" ] && [ "$rec_id" != "$saved_rec" ]; then printf '%s\n' "$rec_id" >"$GRAD_DIR/flight-record"; saved_rec=$rec_id; fi
    rec_state=$(record_state "$1" "$rec_id")
    [ "${rec_state%% *}" != owner ] || harness upgraded "the update's record $rec_id waits on the owner's approval (rule ${rec_state#* }) after the AI review; the baseline $BASELINE makes this move the owner's"
    if [ $((SECONDS - shown)) -ge 60 ]; then log "waiting: $(jq -c '{ready: (.ready.release // null), flight: (.flight | if . then {release, record} else null end), error}' <<<"$st") record: ${rec_state:-none}"; shown=$SECONDS; fi
    sleep 1
  done
  if [ "$(jq -r '.last.release // ""' <<<"$st")" != "$2" ]; then why_out="the update record didn't end within 20 minutes (record: ${rec_state:-none}): $(jq -c '{flight, error}' <<<"$st")"; return 1; fi
  [ "$(jq -r .last.outcome <<<"$st")" = installed ] && return 0
  saved_rec=$(cat "$GRAD_DIR/flight-record" 2>/dev/null || true)
  why_out=$(upgraded_note "$1" "$2" "$(jq -r '.last.why // "?"' <<<"$st")" "${saved_rec:-$rec_id}")
  return 1
}
# A hop (a release that already graduated) on the way: installed, or the run stops before the candidate was touched (no
# reached-candidate: an issue, never the candidate's rejection).
await_install() { # data release
  follow_release "$1" "$2" || die "the hop to $2 didn't install: $why_out"
}
# The apply generation settled good on `kernel` (5 minutes).
await_good() { # kernel
  local end=$((SECONDS + 5 * 60))
  until good_on "$1" || [ "$SECONDS" -ge "$end" ]; do sleep 1; done
  good_on "$1"
}

# The standing instance (graduate-remote.sh), each run: a clean run directory beside the owner's session, and the instance
# on the baseline with a good generation. One the latest moved past (a release graduated by hand) is moved to it first by
# its own updater, as any install would be.
begin() {
  : "${BASELINE:?}"
  rm -rf "$GRAD_DIR/checks" "$GRAD_DIR/timings"
  rm -f "$GRAD_DIR"/{harness,reached-candidate,flight-record,result.json,prepull.done,prepull.log}
  touch "$GRAD_DIR/install.done"   # prepull: no install to wait for
  local data pin product
  data=$(data_dir)
  pin=$(sudo sed -n 's/^release: *{ *name: *"\{0,1\}\([^",]*\).*/\1/p' "$INST/instance.yaml")
  if [ "$pin" != "$BASELINE" ]; then
    log "the standing instance runs ${pin:-no release}, latest is $BASELINE: moving it there first"
    prepare_release "$data" "$BASELINE" no || { rec baseline_installed false "its updater didn't prepare $BASELINE: $prep_out"; exit 1; }
    file_now "$data" "$BASELINE"
    follow_release "$data" "$BASELINE" || { rec baseline_installed false "$why_out"; exit 1; }
    timing catch_up $((SECONDS - t0))
  fi
  product=$(sudo sed -n 's/^product: *//p' "$INST/instance.yaml")
  if await_good "$product"; then rec baseline_installed true "$BASELINE, generation $(last_gen | jq -r .n) good"
  else rec baseline_installed false "the standing instance's generation isn't good on $BASELINE: $(last_gen)"; exit 1; fi
}

upgrade() {
  : "${TAG:?}" "${KERNEL:?}"
  if [ "$(jq -r '.upgrade_from_previous // ""' "$here/../../releases/$TAG.json" 2>/dev/null)" = manual ]; then upgrade_by_installer; return; fi
  # The bootstrap: a baseline whose updater can't prepare a named pre-release can't be upgraded this way (select checks it too).
  sudo grep -q AIDENHQ_UPDATE_CANDIDATE "$CO/kernel/src/updates.ts" \
    || { rec upgraded false "baseline predates graduation; graduate one release by hand"; die "baseline predates graduation; graduate one release by hand (README \"Release graduation\")"; }
  local data t=$SECONDS
  data=$(data_dir)
  rm -f "$GRAD_DIR/flight-record"   # never a previous run's record id
  log "pre-pull: $([ -f "$GRAD_DIR/prepull.done" ] && echo 'done' || echo "still running (the apply pulls the rest)"): $(tail -1 "$GRAD_DIR/prepull.log" 2>/dev/null || echo 'no log')"
  # The first `v` release: an updater from before the bridge never lists it, so it is first asked for the bridge by name (a plain
  # Update now of a graduated release), and the candidate run starts from there. The baseline's own night may have installed it.
  if [ -n "${BRIDGE:-}" ] && [ "$(sudo cat "$data/updates/state.json" 2>/dev/null | jq -r '.last.release // ""')" != "$BRIDGE" ]; then
    prepare_release "$data" "$BRIDGE" no || die "the baseline's updater didn't prepare the bridge $BRIDGE: $prep_out"
    file_now "$data" "$BRIDGE"; await_install "$data" "$BRIDGE"
    timing upgrade_bridge $((SECONDS - t)); t=$SECONDS
  fi
  prepare_release "$data" "$TAG" yes || { rec upgraded false "the updater didn't prepare $TAG: $prep_out"; exit 1; }
  touch "$GRAD_DIR/reached-candidate"
  timing upgrade_prepare $((SECONDS - t)); t=$SECONDS
  file_now "$data" "$TAG"
  follow_release "$data" "$TAG" upgrade_filed || { rec upgraded false "$why_out"; exit 1; }
  timing upgrade_install $((SECONDS - t)); t=$SECONDS
  await_good "$KERNEL" || true; timing upgrade_generation $((SECONDS - t))
  if good_on "$KERNEL"; then rec upgraded true "$TAG installed by the updater; generation $(last_gen | jq -r .n) good"
  else rec upgraded false "the apply generation isn't good on ${KERNEL:0:12}: $(last_gen)"; exit 1; fi
}

# After the upgrade (graduate-scenario.mjs smoke runs these beside its own checks, each within its bound).
release_check() {
  : "${TAG:?}" "${TAG_SHA:?}" "${KERNEL:?}"
  # What runs: the instance's main pins the candidate, the checkout is its kernel, every AidenHQ image running is one the
  # candidate's release file names by digest.
  local inst head why='' f
  inst=$(as_svc bash -c 'cd ~/aidenhq-instance && git fetch -q origin main && git show origin/main:instance.yaml')
  head=$(as_svc git -C "$CO" rev-parse HEAD)
  grep -qx "product: $KERNEL" <<<"$inst" || why+="instance.yaml's product isn't ${KERNEL:0:12}; "
  grep -Eq "^release: \{ *name: \"?${TAG//./\\.}\"?,.* sha: $TAG_SHA *\}" <<<"$inst" || why+="instance.yaml's release isn't $TAG at ${TAG_SHA:0:12}; "
  [ "$head" = "$KERNEL" ] || why+="the checkout is at ${head:0:12}; "
  as_svc systemctl --user is-active --quiet aidenhq-kernel || why+="the kernel unit isn't active; "
  f=$(candidate_file)
  local want ids id digests repo n=0
  want=$(jq -r '.images // {} | .[]' "$f" | sort -u)
  # By the image each container runs, through its registry digests: docker ps's image column shows whatever name the
  # engine prefers (a bare name, a short id), never reliably the digest the container was created from.
  ids=$(sudo docker ps -q | xargs -r sudo docker inspect -f '{{.Image}}' | sort -u)
  if [ -n "$want" ]; then
    while IFS= read -r id; do
      [ -n "$id" ] || continue
      digests=$(sudo docker image inspect -f '{{range .RepoDigests}}{{println .}}{{end}}' "$id")
      repo=$(sudo docker image inspect -f '{{range .RepoTags}}{{println .}}{{end}}' "$id" | sed 's/:[^:/]*$//' | head -1)
      [ -n "$repo" ] || { repo=${digests%%$'\n'*}; repo=${repo%%@*}; }
      case "$repo" in
        ghcr.io/aiden-hq/*)
          if grep -qxFf <(printf '%s\n' "$want") <<<"$digests"; then n=$((n + 1)); else why+="running $repo (${id:7:12}) isn't one of $TAG's images; "; fi ;;
      esac
    done <<<"$ids"
    [ "$n" -gt 0 ] || why+="no container runs one of $TAG's images; "
  fi
  if [ -z "$why" ]; then rec running_release true "$TAG, kernel ${KERNEL:0:12}, $n running images by digest"; else rec running_release false "$why"; fi
  if good_on "$KERNEL"; then rec generation_good true "generation $(last_gen | jq -r .n)"; else rec generation_good false "last generation: $(last_gen)"; fi
}
result() {
  : "${IDENTITY:?}" "${BASELINE:?}"
  node "$here/graduate-checks.mjs" result
}

logs() {
  local out=$1; mkdir -p "$out"
  cp "$GRAD_DIR"/{install.log,prepull.log} "$out/" 2>/dev/null || true
  for d in checks timings; do [ ! -d "$GRAD_DIR/$d" ] || for f in "$GRAD_DIR/$d"/*.json; do cp "$f" "$out/$d-$(basename "$f")" || true; done; done
  if id "$SVC" >/dev/null 2>&1; then
    for u in aidenhq-kernel aidenhq-runner aidenhq-computers; do as_svc journalctl --user -u "$u" --no-pager -n 3000 >"$out/$u.log" 2>&1 || true; done
    sudo cat "$CO/data/updates/state.json" >"$out/updates-state.json" 2>/dev/null || true
    sudo sh -c "cat '$STATE/generations.jsonl'; ls -t '$STATE'/apply-*.log 2>/dev/null | head -3 | xargs -r tail -n 400" >"$out/generations.log" 2>&1 || true
    sudo docker ps -a --format '{{.Names}}\t{{.Image}}\t{{.Status}}' >"$out/containers.txt" 2>&1 || true
    for s in paperclip board apps-mcp; do
      sudo docker logs --tail 300 "$(sudo docker ps -aq --filter "label=com.docker.compose.service=$s" | head -1)" >"$out/$s.log" 2>&1 || true
    done
    # The kernel's jobs (state, exit, final message, the tail of each engine log), the model ledger (every call's status:
    # a refused key or a spend cap shows here) and the write records (an update's authority lines and the reviewer's note),
    # from kernel.db, read-only.
    sudo node -e '
      const { DatabaseSync } = require("node:sqlite"), fs = require("node:fs");
      const db = new DatabaseSync(process.argv[1], { readOnly: true }), q = (s) => { try { return db.prepare(s).all(); } catch (e) { return [{ error: e.message }]; } };
      for (const j of q("SELECT id, agent, task, state, exit, final, why, usage, log FROM jobs ORDER BY at")) {
        let tail = ""; try { tail = fs.readFileSync(j.log, "utf8").slice(-3000); } catch {}
        console.log(JSON.stringify({ ...j, final: String(j.final ?? "").slice(0, 600) }) + (tail ? `\n--- ${j.log} (tail)\n${tail}\n---` : ""));
      }
      console.log("=== model calls"); for (const c of q("SELECT at, agent_id, kind, component, model, input, output, cost_usd, ms, status FROM calls ORDER BY at")) console.log(JSON.stringify(c));
      // Every write record (the kernel.apply of an update among them): args (authority lines), tier, rule, the card the
      // reviewer read, its verdict and note.
      console.log("=== records"); for (const r of q("SELECT id, kind, state, tier, panel, rule, review_code, args, card, review, outcome, decided_by FROM records ORDER BY created_at")) console.log(JSON.stringify(r));
    ' "$(data_dir)/kernel/kernel.db" >"$out/kernel-jobs.log" 2>&1 || true
  fi
  df -h >"$out/df.txt" 2>&1 || true
  # The model key and the setup token, wherever they landed; the session (account, authenticator) is never copied.
  node -e '
    const fs = require("node:fs"), path = require("node:path"), k = process.env.GRADUATE_OPENROUTER_KEY || "";
    for (const f of fs.readdirSync(process.argv[1])) {
      const p = path.join(process.argv[1], f); let t = fs.readFileSync(p, "utf8");
      if (k) t = t.split(k).join("REDACTED"); t = t.replace(/(token=)[A-Za-z0-9_-]+/g, "$1REDACTED").replace(/sk-or-[A-Za-z0-9-]{20,}/g, "REDACTED");
      fs.writeFileSync(p, t);
    }' "$out"
}

# Every phase as the workflow's test job runs them, then the result; exits 0 only when it passed. A fresh VM, once.
run() {
  local v rc=0 me="$here/graduate-instance.sh"
  for v in TAG TAG_SHA KERNEL BASELINE BASELINE_INSTALL_DIGEST CANDIDATE_FILE_DIGEST IDENTITY OPENROUTER_KEY; do
    [ -n "${!v:-}" ] || die "$v is not set (README \"Release graduation\", manual runs)"
  done
  export TAG TAG_SHA KERNEL BASELINE BASELINE_INSTALL_DIGEST CANDIDATE_FILE_DIGEST IDENTITY OPENROUTER_KEY
  export GRADUATE_OPENROUTER_KEY="${GRADUATE_OPENROUTER_KEY:-$OPENROUTER_KEY}"
  { bash "$me" prepare && bash "$me" prepull-start && bash "$me" install && node "$here/graduate-scenario.mjs" baseline \
    && bash "$me" upgrade && node "$here/graduate-scenario.mjs" smoke; } || rc=$?
  bash "$me" result
  [ "$rc" = 0 ] && jq -e .passed "$GRAD_DIR/result.json" >/dev/null
}

cmd=${1:-}
t0=$SECONDS
case "$cmd" in
  prepare|install|begin|upgrade|release-check) trap 'timing "${cmd//-/_}" $((SECONDS - t0))' EXIT ;;
esac
case "$cmd" in
  prepare) prepare ;;
  prepull-start) prepull_start ;;
  prepull) prepull ;;
  install) install_baseline ;;
  begin) begin ;;
  upgrade) upgrade ;;
  release-check) release_check ;;
  result) result ;;
  logs) logs "${2:?logs <dir>}" ;;
  run) run ;;
  *) echo "usage: graduate-instance.sh prepare | prepull-start | install | begin | upgrade | release-check | result | logs <dir> | run" >&2; exit 2 ;;
esac
