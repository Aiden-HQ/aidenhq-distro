#!/usr/bin/env bash
# The release's image scan: grype on each image this cut built (by digest, both published architectures), fixable High and Critical
# findings only. Findings are advisory: each is annotated (the run summary, and the findings file when one is given) and the cut goes
# on. A finding blocks only when it is a reachable release risk: grype reports it as known-exploited (CISA KEV), the one signal that
# someone is using the flaw against shipped software today. No waiver list applies: a fix exists (--only-fixed), so take it.
#   scan-release-images.sh <image-inputs.json> [<findings-file>]
# Exit 0: scanned, nothing known-exploited. 1: a known-exploited finding, or a scan that did not run.
set -u
inputs=$1
refs=$(jq -r '.images | to_entries[] | .value | select(startswith("ghcr.io/aiden-hq/"))' "$inputs") || exit 1
[ -n "$refs" ] || { echo "::error::$inputs names no image this release built"; exit 1; }
work=$(mktemp -d)
findings=${2:-$work/findings.txt}
# An explicit empty config: grype must not pick up an ignore rule from the runner (a waiver would hide a known-exploited finding).
echo "{}" > "$work/grype.yaml"
: > "$findings"
# One database for every scan: fetched here once (the scans would otherwise race to download it), never during them.
grype db update -c "$work/grype.yaml" || { echo "::error::grype's database update failed: the scan did not run"; exit 1; }
export GRYPE_DB_AUTO_UPDATE=false
i=0
for ref in $refs; do
  for arch in amd64 arm64; do i=$((i + 1)); echo "$i $ref $arch"; done
done > "$work/scans"
# Four at a time (images are large: more would crowd the runner's disk). Only a grype that exits 0 leaves <n>.ok, so a scan that
# failed, was killed or never started has not run. The results are read below, in the list's order.
# shellcheck disable=SC2016  # the inner sh expands these
xargs -n 3 -P 4 sh -c 'grype "registry:$2" --platform "linux/$3" --only-fixed -o json -c "$0/grype.yaml" > "$0/$1.json" 2> "$0/$1.err" && : > "$0/$1.ok"
  :' "$work" < "$work/scans"
failed=0
while read -r i ref arch; do
  if [ ! -e "$work/$i.ok" ]; then
    cat "$work/$i.err"
    echo "::error::$ref ($arch): the scan did not run"; failed=1; continue
  fi
  if ! jq -e '.matches | type == "array"' "$work/$i.json" > /dev/null; then echo "::error::$ref ($arch): grype's report is unreadable"; failed=1; continue; fi
  # Names come from the image: keep them to plain characters so no output line is a workflow command.
  jq -r --arg ref "$ref" '.matches[] | select(.vulnerability.severity == "High" or .vulnerability.severity == "Critical")
    | [$ref, .vulnerability.severity, .vulnerability.id, .artifact.name, .artifact.version, (.vulnerability.fix.versions // [] | join(",")),
       (if (.vulnerability.knownExploited // [] | length) > 0 then "KNOWN-EXPLOITED" else "-" end)]
    | map(tostring | gsub("[^A-Za-z0-9._+~:/@,-]"; "")) | join(" ")' "$work/$i.json" | sort -u > "$work/found.txt"
  n=$(wc -l < "$work/found.txt" | tr -d ' ')
  x=$(grep -c ' KNOWN-EXPLOITED$' "$work/found.txt")
  echo "$ref ($arch): $n fixable High or Critical finding(s), $x known-exploited"
  [ "$n" = 0 ] || echo "::warning::$ref ($arch): $n fixable High or Critical finding(s) (advisory; see the run summary)"
  cat "$work/found.txt" >> "$findings"
  if [ "$x" != 0 ]; then
    grep ' KNOWN-EXPLOITED$' "$work/found.txt" | sed 's/^/  /'
    echo "::error::$ref ($arch): $x fixable finding(s) known to be exploited (CISA KEV), a reachable release risk"; failed=1
  fi
done < "$work/scans"
sort -u -o "$findings" "$findings" 2>/dev/null
if [ -n "${GITHUB_STEP_SUMMARY:-}" ] && [ -s "$findings" ]; then
  { echo "### Fixable High and Critical findings (advisory; known-exploited ones block)"; echo '```'; cat "$findings"; echo '```'; } >> "$GITHUB_STEP_SUMMARY"
fi
rm -rf "$work"
exit "$failed"
