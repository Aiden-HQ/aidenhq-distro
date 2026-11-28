#!/bin/sh
# install-codex.sh: the pinned Codex CLI (the listing audit's engine), checked by sha256, on this runner.
# Codex 0.171.0 (released 2026-11-20), the official static release binary. Prints the bin directory as its last line
# (prepend it to PATH); with GITHUB_PATH set (Actions) it is added to PATH for later steps too.
set -eu
V=0.171.0
case "$(uname -s)-$(uname -m)" in
  Linux-x86_64) f=codex-x86_64-unknown-linux-musl sum=01baa2e47809f8597be5b2f8abd4e4dfe3fb5bcb6e504c2fbaaad97056c15e8d ;;
  *) echo "install-codex: no pinned Codex for $(uname -s) $(uname -m)" >&2; exit 1 ;;
esac
dir="${RUNNER_TEMP:-$(mktemp -d)}/codex-$V"
if [ ! -x "$dir/bin/codex" ]; then
  rm -rf "$dir"; mkdir -p "$dir/bin"
  curl -fsSL -o "$dir/$f.tar.gz" "https://github.com/openai/codex/releases/download/rust-v$V/$f.tar.gz"
  got=$(sha256sum "$dir/$f.tar.gz" | cut -d' ' -f1)
  [ "$got" = "$sum" ] || { echo "install-codex: $f.tar.gz sha256 is $got, not the pinned $sum" >&2; exit 1; }
  tar -xzf "$dir/$f.tar.gz" -C "$dir/bin"
  mv "$dir/bin/$f" "$dir/bin/codex"
  chmod +x "$dir/bin/codex"
fi
[ -z "${GITHUB_PATH:-}" ] || echo "$dir/bin" >> "$GITHUB_PATH"
echo "$dir/bin"
