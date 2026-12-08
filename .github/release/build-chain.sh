#!/usr/bin/env bash
# Builds and pushes one chain of release images for one platform (release.yml's images and bases jobs). Env: CHAIN (the plan's chain, JSON), ARCH, RUNNER_TEMP, GITHUB_REPOSITORY_OWNER.
set -eo pipefail
tar -C "$RUNNER_TEMP" -xzf "$RUNNER_TEMP/kernel.tgz"
cd "$RUNNER_TEMP/kernel"
owner=$(printf '%s' "$GITHUB_REPOSITORY_OWNER" | tr '[:upper:]' '[:lower:]')
out='{}'
# This week's layer cache, one tag per image and platform (the key's ISO week: a new week starts cold, so base images and apt
# packages are refreshed). A change to one image reuses its unchanged layers, so their digests stay the same and an upgrading
# install pulls only the layers that moved. The cache never decides whether an image is built (the key does); a cache that is
# missing or fails to push only costs time.
week=$(date -u +%G-W%V)
# The plan's KEY_VERSION (`epoch`, per image) is in the tag, so a forced rebuild starts from no cache. mode=min exports only the
# layers of the final image (already public in the release image), never a builder stage's source.
# Again, on the unpacked copy, before anything is built.
jq -e 'all(.[]; (.name | test("^[a-z0-9][a-z0-9._-]*$")) and (.key | test("^[0-9a-f]{32}$")) and (.context | test("^[A-Za-z0-9._/-]+$") and (startswith("/") | not) and (split("/") | index("..") | not)) and ((.base // "x") | test("^[a-z0-9][a-z0-9._-]*$")))' <<<"$CHAIN" >/dev/null \
  || { echo "::error::unsafe image name, key or context"; exit 1; }
jq -e 'all(.[]; (.contexts // {}) | type == "object" and all(to_entries[]; (.key | test("^[a-z0-9][a-z0-9._-]*\\z")) and (.value | type == "string" and test("^[A-Za-z0-9._/-]+\\z") and (startswith("/") | not) and (split("/") | index("..") | not))))' <<<"$CHAIN" >/dev/null \
  || { echo "::error::unsafe build context name or path"; exit 1; }
jq -e 'all(.[]; (.args // {}) | type == "object" and all(to_entries[]; (.key | test("^[A-Z][A-Z0-9_]*\\z")) and (.value | type == "string" and test("^[0-9a-f]{40}\\z"))))' <<<"$CHAIN" >/dev/null \
  || { echo "::error::unsafe build arg"; exit 1; }
jq -e 'all(.[]; (.dockerfile // "Dockerfile") | test("^[A-Za-z0-9._/-]+\\z") and (startswith("/") | not) and (split("/") | index("..") | not))' <<<"$CHAIN" >/dev/null \
  || { echo "::error::unsafe dockerfile path"; exit 1; }
for c in $(jq -r '.[] | .context, ((.contexts // {}) | .[])' <<<"$CHAIN"); do
  case "$(realpath -e "$c")" in "$PWD"|"$PWD"/*) ;; *) echo "::error::context $c leaves the kernel checkout"; exit 1 ;; esac
done
for f in $(jq -r '.[] | select(.dockerfile) | "\(.context)/\(.dockerfile)"' <<<"$CHAIN"); do
  case "$(realpath -e "$f")" in "$PWD"/*) ;; *) echo "::error::dockerfile $f leaves the kernel checkout"; exit 1 ;; esac
done
for i in $(seq 0 $(( $(jq length <<<"$CHAIN") - 1 ))); do
  name=$(jq -r ".[$i].name" <<<"$CHAIN"); ctx=$(jq -r ".[$i].context" <<<"$CHAIN"); key=$(jq -r ".[$i].key" <<<"$CHAIN")
  parent=$(jq -r ".[$i].base // empty" <<<"$CHAIN")
  epoch=$(jq -er ".[$i].epoch" <<<"$CHAIN")
  base=()
  # A Dockerfile outside the context's root (docker's -f is relative to the working directory, not the context).
  df=$(jq -r ".[$i].dockerfile // empty" <<<"$CHAIN")
  [ -z "$df" ] || base+=(-f "$ctx/$df")
  # Build args the plan set (`args`: the product commit, for a Dockerfile that declares ARG AIDENHQ_PRODUCT_SHA).
  while IFS= read -r a; do base+=(--build-arg "$a"); done < <(jq -r --argjson i "$i" '.[$i].args // {} | to_entries[] | "\(.key)=\(.value)"' <<<"$CHAIN")
  if [ -n "$parent" ]; then
    # The parent built earlier in this chain, else a shared base (a chain of its own, built by the bases job or an earlier run): its
    # registry tag for this platform, named by the key plan computed.
    pref=$(jq -er --arg p "$parent" '.[$p] // empty' <<<"$out" || true)
    if [ -z "$pref" ]; then
      pkey=$(jq -er ".[$i].base_key" <<<"$CHAIN")
      pdigest=$(docker buildx imagetools inspect "ghcr.io/$owner/$parent:k-$pkey-$ARCH" --format '{{json .Manifest}}' | jq -er .digest) \
        || { echo "::error::$parent isn't built for $ARCH (the base of $name)"; exit 1; }
      pref="ghcr.io/$owner/$parent@$pdigest"
    fi
    base+=(--build-arg "BASE=$pref")
  fi
  # Extra named contexts (a Dockerfile's `COPY --from=<name>`), relative to this kernel checkout; none for an image without `contexts`.
  while IFS= read -r a; do base+=(--build-context "$a"); done < <(jq -r --argjson i "$i" '.[$i].contexts // {} | to_entries[] | "\(.key)=\(.value)"' <<<"$CHAIN")
  img="ghcr.io/$owner/$name"; ref="$img:k-$key-$ARCH"
  if digest=$(docker buildx imagetools inspect "$ref" --format '{{json .Manifest}}' 2>/dev/null | jq -er .digest); then
    echo "reused $name ($ARCH): $ref"
  else
    # A brand-new package can be created by one platform leg a moment after the other leg's push is refused `denied`; retry that one
    # refusal, three attempts in total with a short backoff. Any other failure, or a still-denied third attempt, fails as before.
    log="$RUNNER_TEMP/push-$name-$ARCH.log"
    for attempt in 1 2 3; do
      if docker buildx build --platform "linux/$ARCH" --provenance=false --push -t "$ref" \
        --cache-from "type=registry,ref=$img:cache-$epoch-$week-$ARCH" --cache-to "type=registry,ref=$img:cache-$epoch-$week-$ARCH,mode=min,ignore-error=true" \
        --metadata-file "$RUNNER_TEMP/meta.json" "${base[@]}" "$ctx" 2>&1 | tee "$log"; then
        break
      fi
      if [ "$attempt" -eq 3 ] || ! grep -q denied "$log"; then
        echo "::error::push of $ref failed on attempt $attempt of 3"
        exit 1
      fi
      echo "push of $ref was denied (attempt $attempt of 3); retrying in $((attempt * 10))s"
      sleep $((attempt * 10))
    done
    digest=$(jq -er '."containerimage.digest"' "$RUNNER_TEMP/meta.json")
    echo "built $name ($ARCH): $ref"
  fi
  out=$(jq -c --arg n "$name" --arg r "$img@$digest" '. + {($n): $r}' <<<"$out")
done
