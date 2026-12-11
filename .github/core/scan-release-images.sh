#!/usr/bin/env bash
# The release's image scan: grype on each image this cut built (by digest, both published architectures) with the product's policy
# (--only-fixed --fail-on high). The product's accepted risks (.github/image-scan-accepted.yaml) and its vulnerability exceptions
# (.github/image-scan-exceptions.yaml) are ignore rules; any other fixable high finding in a shipped image fails the release.
#   scan-release-images.sh <image-inputs.json> <accepted.yaml> <exceptions.yaml>
set -u
inputs=$1 accepted=$2 exceptions=$3
refs=$(jq -r '.images | to_entries[] | .value | select(startswith("ghcr.io/aiden-hq/"))' "$inputs") || exit 1
[ -n "$refs" ] || { echo "::error::$inputs names no image this release built"; exit 1; }
# One flow-style entry per line, read up to its `reason` (free text may name anything). A dated entry past its date is no waiver
# (a rebuild on an older kernel still carries its dates); an undated one holds. The ids cover every image scanned here.
today=$(date -u +%F)
ids=$(for file in "$accepted" "$exceptions"; do
  grep -E '^[[:space:]]*- \{' "$file" | sed -E 's/, reason:.*//' | while IFS= read -r line; do
    id=$(printf '%s' "$line" | grep -Eo '(id|vulnerability): [A-Za-z0-9-]+' | head -n 1 | cut -d' ' -f2)
    exp=$(printf '%s' "$line" | grep -Eo 'expires: [0-9-]+' | cut -d' ' -f2)
    if [ -n "$id" ] && { [ -z "$exp" ] || [[ ! "$exp" < "$today" ]]; }; then echo "$id"; fi
  done
done | sort -u)
config=$(mktemp --suffix=.yaml)
printf '%s\n' "$ids" | jq -R 'select(length > 0) | {vulnerability: .}' | jq -s '{ignore: .}' > "$config"
failed=0
for ref in $refs; do
  for arch in amd64 arm64; do
    echo "::group::$ref ($arch)"
    # grype's output names packages from the images: no workflow commands inside it.
    token=$(head -c 16 /dev/urandom | od -An -tx1 | tr -d ' \n')
    echo "::stop-commands::$token"
    grype "registry:$ref" --platform "linux/$arch" --only-fixed --fail-on high -c "$config"
    rc=$?
    echo "::$token::"
    echo "::endgroup::"
    case $rc in
      0) ;;
      2) echo "::error::$ref ($arch): a fixable high or critical vulnerability no accepted risk covers"; failed=1 ;;
      *) echo "::error::$ref ($arch): the scan did not run (exit $rc)"; failed=1 ;;
    esac
  done
done
rm -f "$config"
exit "$failed"
