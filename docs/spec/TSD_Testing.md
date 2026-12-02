# Technical Specification: Testing & Validation

**Status:** Current implementation reference  
**Scope:** Existing automated tests and supported local validation workflows.

## 1. Automated Test Suites

The repository has one TypeScript test suite per npm workspace, plus the HTTP contract suite. Test counts are not recorded here because they go stale; run a suite to see its current size. Every suite must stay green.

| Suite | Covers | Run from the repository root |
|---|---|---|
| `@insights-for-gitlab/core` (`packages/core/tests/`) | Store, driver conformance, GitLab client and sync tiers (mocked GitLab), engine, rule engine, regex translation, dashboard payload, host handlers, golden fixtures | `npm test -w @insights-for-gitlab/core` |
| `@insights-for-gitlab/ui` (`packages/ui/src/lib/__tests__/`) | Domain logic, URL contract, transports and bridge, host UI, service worker cache rules | `npm test -w @insights-for-gitlab/ui` |
| `@insights-for-gitlab/server` (`apps/server/tests/`) | Every route through `app.request(...)` on an in-memory engine and mocked `fetch`, config, static serving, shutdown, data tools | `npm test -w @insights-for-gitlab/server` |
| `@insights-for-gitlab/vscode` (`apps/vscode/tests/`) | Profiles, scheduler lock with simulated windows, RPC envelope, session, tree and status views against a hand-written `vscode` mock | `npm test -w @insights-for-gitlab/vscode` |
| `@insights-for-gitlab/desktop` (`apps/desktop/tests/`) | `TauriSqlDriver` conformance against a `node:sqlite` stand-in for `invoke`, rule file store, profiles, host handlers, boot wiring, entry checks | `npm test -w @insights-for-gitlab/desktop` |
| HTTP contract (`packages/contract/`) | HTTP tests against the built server on a mock GitLab (status codes, shapes, errors, admin flow, rules, GitLab endpoints, configuration), a second-sync scenario, and transport conformance across HTTP, Local, and Remote. Needs a built server | `npm run test:contract` |
| Rust (`apps/desktop/src-tauri/`) | Rust unit tests for the SQL, rules, secrets, and profile modules; compile and lint checks | Docker command in section 1.2 |
| VS Code integration (`apps/vscode/test-integration/`) | The packaged `.vsix` in a real VS Code; needs a display | `npm run test:integration -w @insights-for-gitlab/vscode` |

`npm test` at the root runs the `test` script of every workspace except the contract suite, which has no `test` script because it starts real server processes. `npm run test:contract` builds core and the server first. The contract suite skips itself with a visible message when the server is not built; a skipped suite is not a pass.

### 1.1 Type checks and builds

```bash
npm run typecheck                    # tsc --noEmit in every workspace
npm run build                        # build every workspace
npm run build:ui                     # UI type check and production build only
```

### 1.2 Golden fixtures and Rust

The golden fixtures were generated once from the Python implementation and are frozen; `packages/core` tests compare against them (`TSD_Core_TypeScript.md`, section 7). There is no generator. Change a fixture only when the intended behavior changes.

Rust tests and the compile check run in a container, so the Rust toolchain and the WebKit headers are not needed locally. Build the desktop UI first (`dist/` and `src-tauri/resources/rules/` must exist):

```bash
npm run build -w @insights-for-gitlab/desktop
docker run --rm -v "$PWD/apps/desktop:/w" -w /w/src-tauri rust:1-bookworm bash -c \
  "apt-get update && apt-get install -y libwebkit2gtk-4.1-dev libgtk-3-dev \
   libayatana-appindicator3-dev librsvg2-dev libssl-dev libdbus-1-dev pkg-config \
   && cargo test"
```

Use `cargo check` or `cargo clippy --all-targets` in place of `cargo test` for the compile and lint checks; repeat with `--no-default-features` and `--features updater` to cover the feature sets. `apps/desktop/README.md` records which of these were run when the app was built (as of 2026-11-29); no installer has been run on any OS.

## 2. Covered Surfaces

### 2.1 Sync

Tests verify:

- a missing remote project fails normally when no local data exists
- a missing remote project is skipped when matching local seeded data exists

### 2.2 Rule engine and validation

Tests verify:

- metric enrichment
- classification behavior
- validation failures for missing or conflicting labels
- distinct issue counting in quality summaries

### 2.3 Dashboard & Frontend Domain Logic

Tests verify:

- `/api/health`, `/api/dashboard`, and `/api/admin/*` endpoints and session auth
- `InsightsEngine` context collapsing, YAML palette resolution, and cache invalidation on rule and data changes
- issue hierarchy indentation, lane ordering, and priority ranking
- unified fuzzy scope search (`proj v14`), `Ctrl/Cmd+K` fuzzy issue search, URL query serialization (`f_*` / `g_*` / `view`), workflow state closed buckets, and milestone rail status calculations

### 2.4 Local demo tooling

Tests verify:

- seeder assignment-rate and team-size behavior
- seeded milestones without a due date (open and all-closed) with at most one due date per milestone title
- local issue URL generation
- local project discovery and deletion utilities
- overview quality-signal helpers

### 2.5 Sync, golden fixtures, drivers and hosts

- **Sync tiers** (`packages/core/tests/gitlab/sync.test.ts`, mocked GitLab): Tier 0 skips unchanged projects and chunks large lists; Tier 1 fetches only the delta, keeps an issue updated in the cursor's second, honors ETag `304`, queries hierarchy only for delta IIDs, and resumes after an aborted page; Tier 2 deletes only confirmed-gone issues and aborts when more than half of a project's issues look missing.
- **Golden fixtures** (`packages/core/tests/golden/`): rules, preview, and dashboard payload compared with the recorded output of the retired Python implementation after normalization. Intentional differences are noted in the test headers.
- **Contract** (`packages/contract/`): HTTP responses, a second-sync scenario, and transport conformance.
- **Drivers:** one conformance suite for every `SqlDriver`.
- **Hosts:** simulated-window lock tests (VS Code), `invoke` stand-in for the Rust commands (desktop), RPC envelope validation.

## 3. Supported Manual Validation Workflows

### 3.1 Server with synthetic data

```bash
npm ci
npm run build:ui
npm run seed -- --count 1000 --inject-errors --seed 42   # writes data/insights.db
npm run start:server                                      # :8501
```

`npm run data` is the interactive data manager, and `npm run export-demo` writes the static demo payload (`TSD_Server_Node.md`, section 8).

### 3.2 Live GitLab

Set `GITLAB_URL`, `GITLAB_TOKEN`, and `PROJECT_IDS` in `.env`, run `npm run start:server`, unlock Edit as admin, and run a sync (or set `SYNC_INTERVAL_MINUTES`).

### 3.3 VS Code extension and desktop app

```bash
npm run build -w @insights-for-gitlab/vscode && npm run package -w @insights-for-gitlab/vscode
code --install-extension apps/vscode/insights-for-gitlab-2026.1.0.vsix
cd apps/desktop && npm run tauri dev      # needs Rust and the OS WebView libraries
```

Check against a Local profile (a test GitLab and a PAT) and a Remote profile (a running server): the dashboard renders from the local database with the data age shown, a sync updates only changed issues, and the drawer shows images, SVG and Mermaid. With two VS Code windows open, the database stays intact and only one window runs the scheduler.

## 4. Notes on Scope

- This document describes the test surface that actually exists in the repository today. Suites that need a display (VS Code integration) or an OS toolchain (Rust, installers) are not part of `npm test`
- Performance goals remain useful as operational guidance, but they are not enforced by the automated test suite at this time
