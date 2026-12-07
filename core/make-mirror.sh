#!/bin/sh
# core/make-mirror.sh <core-release> <dir>: the directory an offline `install.sh --mirror <dir>` reads (INSTALL.md "New core").
# Run it on a connected machine with docker, curl and git's usual tools; copy <dir> to the server. It holds the release's manifest
# and install.sh, both updater binaries and one image archive per image the manifest names. Each image is pulled by its digest, tagged
# <repository>:mirror and saved under that tag, so `docker load` on the server leaves the digest reference resolvable.
set -eu
REPO="${AIDENHQ_DISTRO_REPO:-Aiden-HQ/aidenhq-distro}"
die() { printf 'error: %s\n' "$*" >&2; exit 1; }
[ $# -eq 2 ] || die "usage: sh core/make-mirror.sh core-<YYYY.M.D> <dir>"
NAME=$1 DIR=$2
case "$NAME" in core-[0-9]*) ;; *) die "'$NAME' is not a core release" ;; esac
command -v docker >/dev/null 2>&1 || die "docker is needed to pull and save the images"
command -v curl >/dev/null 2>&1 || die "curl is needed"
# Digest references survive docker save and load only on the containerd image store (the default of a new Docker 29 install).
docker info -f '{{.DriverStatus}}' 2>/dev/null | grep -q containerd.snapshotter || die "this Docker does not use the containerd image store, so its archives would lose the pinned digests"
rm -rf "$DIR/images"   # a rebuild never keeps the archives of an earlier one
mkdir -p "$DIR/images"
base="https://github.com/$REPO/releases/download/$NAME"
for f in "$NAME.json" install.sh aidenhq-updater-linux-amd64 aidenhq-updater-linux-arm64; do
  curl -fsSL --retry 3 -o "$DIR/$f" "$base/$f" || die "could not download $base/$f"
done
# The manifest's images: one `"key": "repository@sha256:<digest>"` line each, under "images".
sed -n '/^  "images": {/,/^  }/p' "$DIR/$NAME.json" | sed -n 's/^[[:space:]]*"[^"]*": "\([^"@]*@sha256:[0-9a-f]\{64\}\)".*/\1/p' >"$DIR/images.list"
[ -s "$DIR/images.list" ] || die "$NAME.json names no images"
n=0
while read -r ref; do
  repo=${ref%@*}
  n=$((n + 1))
  docker pull -q "$ref" >/dev/null || die "could not pull $ref"
  docker tag "$ref" "$repo:mirror"
  docker save -o "$DIR/images/$(printf '%03d' "$n").tar" "$repo:mirror" || die "could not save $ref"
  printf '    %s\n' "$ref"
done <"$DIR/images.list"
rm -f "$DIR/images.list"
if command -v sha256sum >/dev/null 2>&1; then isha=$(sha256sum "$DIR/install.sh" | cut -d' ' -f1); else isha=$(shasum -a 256 "$DIR/install.sh" | cut -d' ' -f1); fi
printf '    install.sh sha256 %s: compare it with the release page. It is the only check offline; run a copy you trust, not one that travelled in the mirror.\n' "$isha"
printf '    mirror for %s in %s (%s images)\n' "$NAME" "$DIR" "$n"
