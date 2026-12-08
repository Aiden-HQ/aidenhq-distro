#!/bin/sh
# imagetools-digest <image ref>: the digest of a multi-arch image's manifest, read back with `imagetools inspect`.
#   sh .github/core/imagetools-digest.sh ghcr.io/aiden-hq/aidenhq:core-2026.12.8.2
# `imagetools create` reports its push done, and a registry read of that same tag can still answer "not found" for a moment
# after it (release-core run 48054769808, issue #222). So the read is retried up to 5 attempts with a short backoff
# (2, 4, 8, 16 s), and the digest is printed on stdout. A genuine absence still fails the job: after the last attempt the
# script exits non-zero with that attempt's own stderr, so the reason a read never resolved is in the log.
# The retry keys on `imagetools inspect`'s own exit status, not jq's: jq 1.6 exits 0 on empty input, so a failed read that
# wrote nothing must not pass for a digest.
# RETRY_SLEEP overrides every wait in seconds (the test sets it to 0); unset means the real backoff above.
set -u
ref=${1:?usage: imagetools-digest.sh <image ref>}
attempts=5
out=$(mktemp) || exit 1
err=$(mktemp) || { rm -f "$out"; exit 1; }
trap 'rm -f "$out" "$err"' EXIT

backoff() { # seconds to wait after failed attempt $1 (1-based): 2, 4, 8, 16
  if [ -n "${RETRY_SLEEP:-}" ]; then printf '%s' "$RETRY_SLEEP"; return; fi
  case "$1" in
    1) printf 2 ;;
    2) printf 4 ;;
    3) printf 8 ;;
    *) printf 16 ;;
  esac
}

digest=''
attempt=1
while :; do
  if docker buildx imagetools inspect "$ref" --format '{{json .Manifest}}' >"$out" 2>"$err" \
    && digest=$(jq -er .digest <"$out" 2>>"$err") && [ -n "$digest" ]; then
    printf '%s\n' "$digest"
    exit 0
  fi
  [ ! -s "$err" ] || sed 's/^/imagetools-digest: /' "$err" >&2
  if [ "$attempt" -ge "$attempts" ]; then
    printf 'imagetools-digest: %s: no digest after %s attempts\n' "$ref" "$attempts" >&2
    exit 1
  fi
  wait=$(backoff "$attempt")
  printf 'imagetools-digest: %s: attempt %s of %s failed; retrying in %ss\n' "$ref" "$attempt" "$attempts" "$wait" >&2
  sleep "$wait"
  attempt=$((attempt + 1))
done
