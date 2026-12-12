#!/usr/bin/env bash
# The release's image scan: grype on each image this cut built (by digest, both published architectures), fixable High and Critical
# findings only. Findings are advisory: each is annotated (the run summary, and the findings file when one is given) and the cut goes
# on. A finding blocks only when it is a reachable release risk: grype reports it as known-exploited (CISA KEV), the one signal that
# someone is using the flaw against shipped software today. The product's accepted risks (.github/image-scan-accepted.yaml, an entry
# holds until a PR removes it; a dated one still expires) and its vulnerability exceptions (.github/image-scan-exceptions.yaml) are
# ignore rules: a known-exploited finding one of them names does not block.
#   scan-release-images.sh <image-inputs.json> <accepted.yaml> <exceptions.yaml> [<findings-file>]
# Exit 0: scanned, nothing known-exploited. 1: a known-exploited finding, or a scan that did not run.
set -u
inputs=$1 accepted=$2 exceptions=$3 findings=${4:-/dev/null}
refs=$(jq -r '.images | to_entries[] | .value | select(startswith("ghcr.io/aiden-hq/"))' "$inputs") || exit 1
[ -n "$refs" ] || { echo "::error::$inputs names no image this release built"; exit 1; }
# One flow-style entry per line, read up to its `reason` (free text may name anything). A dated entry past its date is no waiver
# (a rebuild on an older kernel still carries its dates); an undated one holds.
today=$(date -u +%F)
ids=$(for file in "$accepted" "$exceptions"; do
  grep -E '^[[:space:]]*- \{' "$file" | sed -E 's/, reason:.*//' | while IFS= read -r line; do
    id=$(printf '%s' "$line" | grep -Eo '(id|vulnerability): [A-Za-z0-9-]+' | head -n 1 | cut -d' ' -f2)
    exp=$(printf '%s' "$line" | grep -Eo 'expires: [0-9-]+' | cut -d' ' -f2)
    if [ -n "$id" ] && { [ -z "$exp" ] || [[ ! "$exp" < "$today" ]]; }; then echo "$id"; fi
  done
done | sort -u)
work=$(mktemp -d)
printf '%s\n' "$ids" | jq -R 'select(length > 0) | {vulnerability: .}' | jq -s '{ignore: .}' > "$work/config.yaml"
: > "$findings"
failed=0
for ref in $refs; do
  for arch in amd64 arm64; do
    if ! grype "registry:$ref" --platform "linux/$arch" --only-fixed -o json -c "$work/config.yaml" > "$work/out.json" 2> "$work/err.log"; then
      cat "$work/err.log"
      echo "::error::$ref ($arch): the scan did not run"; failed=1; continue
    fi
    # Names come from the image: keep them to plain characters so no output line is a workflow command.
    jq -r --arg ref "$ref" '.matches[] | select(.vulnerability.severity == "High" or .vulnerability.severity == "Critical")
      | [$ref, .vulnerability.severity, .vulnerability.id, .artifact.name, .artifact.version, (.vulnerability.fix.versions | join(",")),
         (if (.vulnerability.knownExploited // [] | length) > 0 then "KNOWN-EXPLOITED" else "-" end)]
      | map(tostring | gsub("[^A-Za-z0-9._+~:/@,-]"; "")) | join(" ")' "$work/out.json" | sort -u > "$work/found.txt"
    n=$(wc -l < "$work/found.txt" | tr -d ' ')
    x=$(grep -c ' KNOWN-EXPLOITED$' "$work/found.txt")
    echo "$ref ($arch): $n fixable High or Critical finding(s), $x known-exploited"
    [ "$n" = 0 ] || echo "::warning::$ref ($arch): $n fixable High or Critical finding(s) (advisory; see the run summary)"
    cat "$work/found.txt" >> "$findings"
    if [ "$x" != 0 ]; then
      grep ' KNOWN-EXPLOITED$' "$work/found.txt" | sed 's/^/  /'
      echo "::error::$ref ($arch): $x fixable finding(s) known to be exploited (CISA KEV), a reachable release risk"; failed=1
    fi
  done
done
sort -u -o "$findings" "$findings" 2>/dev/null
if [ -n "${GITHUB_STEP_SUMMARY:-}" ] && [ -s "$findings" ]; then
  { echo "### Fixable High and Critical findings (advisory; known-exploited ones block)"; echo '```'; cat "$findings"; echo '```'; } >> "$GITHUB_STEP_SUMMARY"
fi
rm -rf "$work"
exit "$failed"
