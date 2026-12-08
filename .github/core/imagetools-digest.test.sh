#!/bin/sh
# Test of .github/core/imagetools-digest.sh with a stub docker first on PATH: a registry read that answers "not found" on its
# first two attempts and the digest on the third still prints the digest, and a read that never resolves exits non-zero with
# the failing read's own stderr (a genuine absence must still fail the job). The retry keys on `imagetools inspect`'s exit
# status and rejects an empty digest, so a read that prints a digest but exits non-zero, and one that exits 0 with nothing on
# stdout, are both failures and are retried. RETRY_SLEEP=0 keeps the waits out of the test.
#   sh .github/core/imagetools-digest.test.sh
set -eu
here=$(cd "$(dirname "$0")" && pwd)
work=$(mktemp -d); trap 'rm -rf "$work"' EXIT
pass=0 fail=0
ok() { pass=$((pass + 1)); printf 'ok   %s\n' "$1"; }
bad() { fail=$((fail + 1)); printf 'FAIL %s\n' "$1"; }
verdict() { # 1: ok|bad decided by the caller, 2: name; the evidence is in $work/out and $work/err
  if [ "$1" = ok ]; then ok "$2"; else bad "$2"; sed 's/^/     /' "$work/out" "$work/err"; fi
}

DIGEST=sha256:1111111111111111111111111111111111111111111111111111111111111111
mkdir -p "$work/bin"
# The stub: it counts its calls in $STUB_CALLS and answers "not found" until $STUB_SUCCEEDS (0: never), then prints the
# manifest JSON `imagetools inspect --format '{{json .Manifest}}'` would print. Like the real read, a missing tag is a
# non-zero exit with ERROR on stderr. STUB_MODE=digest-fail emits a valid digest and then exits non-zero (only the exit
# status can catch it); STUB_MODE=empty-ok exits 0 with nothing on stdout (only the empty-digest check can catch it).
cat >"$work/bin/docker" <<EOS
#!/bin/sh
n=0
[ ! -f "\$STUB_CALLS" ] || n=\$(cat "\$STUB_CALLS")
n=\$((n + 1))
printf '%s\n' "\$n" >"\$STUB_CALLS"
if [ "\$n" -ge "\$STUB_SUCCEEDS" ] && [ "\$STUB_SUCCEEDS" -gt 0 ]; then
  printf '{"digest": "$DIGEST"}\n'
  exit 0
fi
case "\${STUB_MODE:-}" in
  digest-fail) printf '{"digest": "$DIGEST"}\n'; exit 1 ;;
  empty-ok) exit 0 ;;
esac
printf 'ERROR: %s: not found\n' "\$*" >&2
exit 1
EOS
chmod +x "$work/bin/docker"

run() { # STUB_SUCCEEDS [STUB_MODE]: run the script once, keeping stdout, stderr and the stub's call count apart
  rm -f "$work/calls" "$work/out" "$work/err"
  if PATH="$work/bin:$PATH" STUB_CALLS="$work/calls" STUB_SUCCEEDS="$1" STUB_MODE="${2:-}" RETRY_SLEEP=0 \
    sh "$here/imagetools-digest.sh" ghcr.io/aiden-hq/aidenhq:core-2026.12.8.3 >"$work/out" 2>"$work/err"; then rc=0; else rc=$?; fi
  if [ -f "$work/calls" ]; then calls=$(cat "$work/calls"); else calls=0; fi
}

run 3
if [ "$rc" = 0 ] && [ "$(cat "$work/out")" = "$DIGEST" ]; then r=ok; else r=bad; fi
verdict "$r" "a not-found-then-success read prints the digest and passes"
if [ "$calls" = 3 ]; then r=ok; else r=bad; fi
verdict "$r" "the retried read is the third attempt ($calls of 3)"

run 0
if [ "$rc" != 0 ]; then r=ok; else r=bad; fi
verdict "$r" "a read that never resolves exits non-zero"
if [ ! -s "$work/out" ]; then r=ok; else r=bad; fi
verdict "$r" "a read that never resolves prints no digest"
if grep -q 'not found' "$work/err"; then r=ok; else r=bad; fi
verdict "$r" "a read that never resolves names the last attempt's own failure"
if [ "$calls" = 5 ]; then r=ok; else r=bad; fi
verdict "$r" "a read that never resolves stops at the bounded attempt count ($calls of 5)"

run 3 digest-fail
if [ "$rc" = 0 ] && [ "$(cat "$work/out")" = "$DIGEST" ] && [ "$calls" = 3 ]; then r=ok; else r=bad; fi
verdict "$r" "a read that prints a digest but exits non-zero is retried (exit status alone decides)"

run 0 empty-ok
if [ "$rc" != 0 ] && [ ! -s "$work/out" ] && [ "$calls" = 5 ]; then r=ok; else r=bad; fi
verdict "$r" "a read that exits 0 with an empty digest is a failure, not an empty digest"

printf '%s passed, %s failed\n' "$pass" "$fail"
[ "$fail" = 0 ]
