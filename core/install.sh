#!/bin/sh
# core/install.sh: the new-core installer's release-line placeholder. release-core.yml bakes DEFAULT_RELEASE, RELEASE_SHA256 and
# RELEASE_COMMIT into the copy it publishes (.github/core/tag.ts bake). The real installer (phase 7 Task 6's bootstrap, which
# needs the release image and the updater of phases 3b and 5) replaces the body of main(); until then a baked copy refuses to
# install. Nothing serves this file at get.aidenhq.ai: that serves GitHub's latest legacy release.
set -eu

DEFAULT_RELEASE=core-unreleased
RELEASE_SHA256=""
RELEASE_COMMIT=""

main() {
  echo "aidenhq: the new-core installer is not built yet ($DEFAULT_RELEASE, sha256 ${RELEASE_SHA256:-none}, commit ${RELEASE_COMMIT:-none}). Use https://get.aidenhq.ai." >&2
  exit 1
}

main "$@"
