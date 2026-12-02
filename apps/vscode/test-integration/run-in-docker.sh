#!/usr/bin/env bash
# Runs the VS Code integration suite headless in Docker (Xvfb).
#
#   apps/vscode/test-integration/run-in-docker.sh
#
# Two containers share one image:
#   1. prepare  repo mounted read-write: builds, packages the .vsix, bundles the tests,
#               downloads VS Code into the cache volume (skip with SKIP_PREPARE=1)
#   2. run      repo mounted read-only: installs the .vsix into a temp extensions dir and
#               runs the suite under xvfb-run
# Both run as the calling user, so no root-owned files appear in the checkout.
#
# Environment:
#   VSCODE_TEST_VERSION  VS Code version to download (default: the minimum in run.mjs)
#   VSCODE_CACHE_VOLUME  docker volume that caches the download (default: insights-for-gitlab-vscode-test)
#   SKIP_PREPARE         set to 1 to reuse the artifacts of an earlier run
#   INSIGHTS_IT_SCREENSHOT_DIR  host directory to write dashboard screenshots to (default: none)
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
repo="$(cd "$here/../../.." && pwd)"
image="insights-for-gitlab-vscode-it"
volume="${VSCODE_CACHE_VOLUME:-insights-for-gitlab-vscode-test}"

docker build --quiet --tag "$image" "$here" >/dev/null

common=(
  --rm
  --init
  --user "$(id -u):$(id -g)"
  --env HOME=/home/it
  --tmpfs /home/it:mode=1777
  --env CI=1
  --env VSCODE_TEST_CACHE=/vscode-cache
  --volume "$volume:/vscode-cache"
  --workdir /repo
)
if [[ -n "${VSCODE_TEST_VERSION:-}" ]]; then
  common+=(--env "VSCODE_TEST_VERSION=$VSCODE_TEST_VERSION")
fi

run_extra=()
if [[ -n "${INSIGHTS_IT_SCREENSHOT_DIR:-}" ]]; then
  mkdir -p "$INSIGHTS_IT_SCREENSHOT_DIR"
  run_extra+=(--volume "$(cd "$INSIGHTS_IT_SCREENSHOT_DIR" && pwd):/shots" --env INSIGHTS_IT_SCREENSHOT_DIR=/shots)
fi

if [[ "${SKIP_PREPARE:-0}" != "1" ]]; then
  docker run "${common[@]}" --volume "$repo:/repo" "$image" \
    npm run build:integration -w @insights-for-gitlab/vscode
fi

docker run "${common[@]}" "${run_extra[@]}" --volume "$repo:/repo:ro" --tmpfs /tmp:exec,mode=1777 --shm-size 1g "$image" \
  xvfb-run -a -s "-screen 0 ${INSIGHTS_IT_SCREEN:-1100x720x24}" npm run test:integration -w @insights-for-gitlab/vscode -- --no-prepare
