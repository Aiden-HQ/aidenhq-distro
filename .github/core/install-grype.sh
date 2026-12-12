#!/bin/sh
# install-grype.sh: the pinned grype (the version the product's CI pins), checked by sha256, onto PATH of this Linux amd64 runner.
# One place for the release's image scan (release-core) and the daily one (scan-latest-images).
set -eu
GRYPE_VERSION=0.122.1 # released 2026-11-18
GRYPE_SHA256=f1ba7e2917ee1395618de20a98da0aa7c0fb1788927797651047c50502a37538 # grype_0.122.1_linux_amd64.tar.gz
curl -sSfL -o "$RUNNER_TEMP/grype.tgz" "https://github.com/anchore/grype/releases/download/v${GRYPE_VERSION}/grype_${GRYPE_VERSION}_linux_amd64.tar.gz"
echo "${GRYPE_SHA256}  $RUNNER_TEMP/grype.tgz" | sha256sum -c -
tar xzf "$RUNNER_TEMP/grype.tgz" -C "$RUNNER_TEMP" grype
sudo install -m 0755 "$RUNNER_TEMP/grype" /usr/local/bin/grype
