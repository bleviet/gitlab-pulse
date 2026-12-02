#!/usr/bin/env bash
# Runs inside the e2e image: copies the repository (mounted read-only at /src),
# builds the app and the Insights server, then runs the WebDriver test on a virtual
# display with a Secret Service. Started by run-in-docker.sh.
set -euo pipefail

export CARGO_TARGET_DIR=/cache/target
export npm_config_cache=/cache/npm
export CI=true

rsync -a --delete \
  --exclude=.git --exclude=.env --exclude=node_modules --exclude=dist --exclude=/data \
  --exclude=/apps/desktop/e2e/artifacts --exclude=src-tauri/target --exclude=src-tauri/resources \
  /src/ /work/
cd /work

npm ci --no-audit --no-fund
npm run build -w @insights-for-gitlab/core
npm run build -w @insights-for-gitlab/server
# `--no-bundle`: only the binary. `tauri build` (not `cargo build`) enables
# custom-protocol, so the binary serves the embedded UI instead of the dev server.
(cd apps/desktop && npm run tauri -- build --debug --no-bundle)

export INSIGHTS_DESKTOP_BIN="$CARGO_TARGET_DIR/debug/insights-for-gitlab-desktop"
export INSIGHTS_E2E_ARTIFACTS=/artifacts

# A session bus and an unlocked login keyring: the real Secret Service the app talks to.
# (An empty password does not create the keyring without a graphical prompter.)
exec dbus-run-session -- bash -c '
  set -euo pipefail
  printf "%s" e2e-keyring | gnome-keyring-daemon --unlock --components=secrets > /dev/null
  exec xvfb-run -a -s "-screen 0 1920x1080x24" npm run test:e2e -w @insights-for-gitlab/desktop
'
