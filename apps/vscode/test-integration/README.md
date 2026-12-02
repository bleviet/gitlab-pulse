# VS Code integration tests

`npm test` in this workspace runs the extension's logic against a hand-written
`vscode` mock. This suite runs the packaged extension in a real VS Code, so it
covers what the mock cannot: activation, contributed commands, the status bar,
`node:sqlite` in the editor's extension host, and the webview (CSP, asset
loading, and the RPC bridge).

## What it does

`run.mjs`:

1. builds the extension and `apps/server`, packages the `.vsix`, and bundles the
   suite (`suite/`) with esbuild into `test-integration/dist/`;
2. downloads VS Code (pinned to the oldest supported version, `engines.vscode`)
   into `.vscode-test/` and reuses it on later runs;
3. installs the `.vsix` into a throwaway extensions directory with a throwaway
   user-data directory, so an installed VS Code and its settings are never read
   or changed;
4. starts `apps/server` on a temp `DATA_DIR` with `SEED_LOCAL_DATA=true` and no
   GitLab configuration (the Remote profile's server);
5. starts the Extension Development Host on the installed copy and runs the
   mocha suite inside it.

The suite starts the mock GitLab from `packages/contract/src/mockGitLab.ts` (a
real HTTP server) as the Local profile's GitLab.

`extension.ts` returns a test API from `activate` only when the editor runs it
in `ExtensionMode.Test`; in normal use it exports nothing. The suite uses it to
create profiles through the same host handlers the webview calls, to read the
tree provider and the status bar text, and to see the RPC calls the webview
sends and the answers it gets.

## Running

On a machine with a display:

```bash
npm run test:integration -w @insights-for-gitlab/vscode
```

Headless, under Xvfb:

```bash
xvfb-run -a npm run test:integration -w @insights-for-gitlab/vscode
```

In Docker (builds in a read-write container, then runs the suite with the
repository mounted read-only; the VS Code download is cached in a named volume):

```bash
apps/vscode/test-integration/run-in-docker.sh
```

Options: `VSCODE_TEST_VERSION` (for example `stable`) to test another VS Code,
`VSCODE_TEST_CACHE` for the download directory, `SKIP_PREPARE=1` for the Docker
script to reuse earlier build output. `run.mjs --prepare-only` builds without
running; `--no-prepare` runs without building.

Set `INSIGHTS_IT_SCREENSHOT_DIR` (a host directory) for the Docker script to also
write PNGs of the dashboard webview (narrow editor with a long Remote badge,
issue drawer, sync popover over the drawer) from the Xvfb display; the display
size is `INSIGHTS_IT_SCREEN` (default `1100x720x24`). The sync pill is clicked at a
fixed position, so the screenshot step depends on that default size.

The editor is started with `--password-store=basic`: a container has no
keyring, and SecretStorage would otherwise fail.
