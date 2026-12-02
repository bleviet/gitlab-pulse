#!/usr/bin/env bash
# Builds the e2e image and runs the desktop end-to-end test in it. The repository
# is mounted read-only; cargo, the build output, and the npm cache live in named
# volumes, so repeated runs only recompile what changed.
#
#   apps/desktop/e2e/run-in-docker.sh
#
# Screenshots and logs of the run are written to apps/desktop/e2e/artifacts/.
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
repo="$(cd "$here/../../.." && pwd)"
image="${INSIGHTS_E2E_IMAGE:-insights-for-gitlab-desktop-e2e}"

mkdir -p "$here/artifacts"
docker build -t "$image" "$here"
exec docker run --rm \
  -v "$repo:/src:ro" \
  -v "$here/artifacts:/artifacts" \
  -v insights-e2e-cargo-registry:/usr/local/cargo/registry \
  -v insights-e2e-cargo-git:/usr/local/cargo/git \
  -v insights-e2e-cargo-target:/cache/target \
  -v insights-e2e-npm-cache:/cache/npm \
  "$image" bash /src/apps/desktop/e2e/in-container.sh
