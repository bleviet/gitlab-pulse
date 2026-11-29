# Master Architecture: GitLab Pulse

Version: 1.2  
Status: Current implementation reference (Python pipeline in sections 1-7, TypeScript monorepo in section 8)  
Scope: End-to-end data flow from GitLab ingestion through local analytics and dashboard rendering, and the TypeScript implementation that is replacing the Python backend.

## 1. Executive Summary

**GitLab Pulse** is a local-first analytics platform for GitLab issue data. It ingests issues from GitLab or synthetic local seed data, normalizes them into Parquet, enriches them with rules-based workflow and quality metadata, and serves them through a FastAPI API to a React/TypeScript single-page dashboard.

The architecture follows a layered data pipeline:

| Layer | Name | Path | Purpose |
| :---- | :---- | :---- | :---- |
| **Layer 0** | Raw | `data/raw/` | Audit copy of GitLab API issue payloads |
| **Layer 1** | Processed | `data/processed/` | Standardized technical mirror (`issues_*`, `milestones_*`, `labels_*`) |
| **Layer 2** | Analytics | `data/analytics/` | Enriched analytics dataset and quality hints |

The table and sections 2-7 describe the Python implementation (`app/`). A second implementation in TypeScript (`packages/core`, `apps/*`) is built and verified against it; it replaces the Python layers by one SQLite store and an engine, and adds desktop and VS Code variants. Python stays in the repository until the cutover checklist in `docs/plan/unified-multi-variant.md` is complete. Section 8 describes the TypeScript architecture and the reasons for its main decisions.

## 2. Layer 1: Data Acquisition

**Role:** Fetch issue data from GitLab and persist a clean technical mirror for downstream processing.

### 2.1 Implemented components

- `app/collector/orchestrator.py`: orchestration and CLI entry point
- `app/collector/rest_client.py`: issue, milestone, and label retrieval
- `app/collector/gql_client.py`: work-item hierarchy enrichment
- `app/collector/state.py`: incremental sync state management

### 2.2 Implemented behavior

1. Read project IDs from `--project-ids`, `PROJECT_IDS`, or previously tracked state.
2. Fetch changed issues incrementally using `updated_after` unless `--full-sync` is used.
3. Persist raw issue payloads into Layer 0.
4. Fetch hierarchy data through GraphQL when a project path is available.
5. Upsert issues into `data/processed/issues_{project_id}.parquet` on incremental sync; replace the file on full sync (the only way to drop issues deleted in GitLab).
6. Persist milestones and labels separately as full-refresh side datasets.
7. Update `data/state/sync_state.json`.

### 2.3 Notable operational edge case

If a project returns `404` but a matching `data/processed/issues_{project_id}.parquet` already exists, the collector treats that project as **local seeded data** and skips it instead of failing the full run. This preserves synthetic local demo data when those IDs remain in `PROJECT_IDS`.

## 3. Layer 2: Domain Logic and Validation

**Role:** Transform the Layer 1 mirror into analytics-ready issue data plus actionable quality hints.

### 3.1 Implemented components

- `app/processor/main.py`
- `app/processor/enricher.py`
- `app/processor/validator.py`
- `app/processor/rule_loader.py`

### 3.2 Implemented behavior

- Load all `issues_*.parquet` files from Layer 1
- Apply vectorized metrics enrichment
- Map classifications and workflow stages from YAML rules
- Perform **context explosion** so a single issue can appear in multiple logical contexts
- Validate issues against rule-driven quality expectations
- Write:
  - `data/analytics/issues_valid.parquet`
  - `data/analytics/data_quality.parquet`
  - `data/analytics/processing_errors.json`

### 3.3 Current quality model

Issues without matching contexts are handled in two ways:

- they remain in the main analytics dataset so reporting stays complete
- they also produce `MISSING_CONTEXT` quality hints so the assignment gap is visible

The validator findings (`MISSING_LABEL`, `MISSING_FIELD`, `ORPHAN_TASK`, `EXCEEDS_CYCLE_TIME`, `MISSING_CONTEXT`) reach the dashboard as per-issue signals and hint texts. We chose to show them because a check whose result nobody sees is of little use: before this, only the rule editor preview counted them. `CONFLICTING_LABELS` is not shown separately, because the mixed classification hint already marks the same issues. `max_cycle_time_days` is checked on every row that has a cycle time. Only closed issues have one, so the check applies to closed issues, while the other checks stay on open issues, where the user can still act.

A project whose rules cannot be applied is dropped from the analytics output, as architecture rule 7 requires (fail per unit). The processor records each dropped project with a reason in `processing_errors.json`, so the failure is visible in the dashboard and not only in the log. The TypeScript engine reports the same list as `processing_errors` in the payload.

## 4. Layer 3: Presentation

**Role:** Serve Layer 2 analytics data via FastAPI (`app/dashboard/`) and render interactive views in a React/TypeScript SPA (`packages/ui/`).

### 4.1 Architecture rationale

We replaced Streamlit with a thin FastAPI backend and a React/TypeScript SPA so that filtering, fuzzy search, cross-chart selection, table/board paging, and sticky headers execute synchronously in browser memory without full-script reruns, iframe bridges, or polling intervals.

### 4.2 Active views

- **Overview workspace (`OverviewWorkspace`)**: single-viewport (`100vh`) workspace with a persistent Release Timeline rail, a `Charts` toggle (default ON; `?view=compact` when hidden), interactive SVG analytics cards (or `SummaryBar` quick-filter pills when charts are hidden), named filter chips, inline `Ctrl/Cmd+K` search, and the issue table/board.
- **Personal Appearance picker (`ThemePicker`)**: top-bar popover available to every user without authentication (including demo mode) to switch Dark/Light mode and per-user UI + chart themes (`Bahonavi Pulse`, `Catppuccin`, `Dracula`, `GitHub`, `Nord`, `Tokyo Night`, `Gruvbox`), stored in browser `localStorage`.
- **Direct Rule Edit Mode (`EditModeBar` + `RulePopover`)**: password-gated Lock/Unlock toggle in the top bar that places contextual `Edit` buttons directly on rule-backed panels (`Open Mix`, `Workflow State`, `Issue Quality Signals`, `ScopeBar`, and Board toolbar) plus a slim edit bar for `Impact`, `Contexts`, `Projects`, direct `YAML` editing, `Rule colours`, and `Earlier versions`.
- **Admin Operations modal**: password-gated cookie session for triggering the Layer 1 collector, Layer 2 processor, and server cache invalidation.

The legacy experimental Custom View layout builder has been removed.

### 4.3 Caching

`DashboardService` caches the prepared `DashboardPayload` in memory keyed on the modification timestamps (`st_mtime_ns`) of `issues_valid.parquet`, `data_quality.parquet`, `processing_errors.json`, `labels_*.parquet`, `sync_state.json`, and the active rule files, and supports explicit invalidation after admin runs.

### 4.4 Rule editing

Rules are edited directly on the dashboard via Lock/Unlock edit mode instead of requiring terminal YAML edits. We chose contextual panel popovers (anchored beside or below the panel being configured, matching the Unscheduled Milestones interaction) over a separate full-screen settings modal so the charts and issue board remain visible while editing and users do not have to map dashboard concepts to abstract settings tabs.

- **YAML stays the storage format.** New teams are still new rule files (architecture rule "extend, don't modify"), and the processor is unchanged. Users can edit either through the compact form popovers or directly in the **YAML** popover (`PUT /api/admin/rules/{name}/text`), which validates and writes raw YAML while preserving comments and formatting.
- **User rules live in `data/rules/`; `app/config/rules/` is a template.** Rules saved from the UI must survive a Docker image rebuild and must not leave a git checkout modified. The template is used until the first save, which copies it.
- **Locked by default; unlocking requires the admin session.** Clicking **Edit** in the top bar opens a compact password prompt if not signed in; once authenticated, edit handles appear on the dashboard panels. Rules remain readable via `GET /api/rules` without authentication because they contain no secrets.
- **Saving applies.** A save validates, writes atomically, keeps the replaced file in `data/rules/.history/`, runs the processor, and invalidates the payload cache, so the user never has to know that a separate processing step exists.
- **Consequences are shown inline before saving.** While editing, the browser asks `/api/admin/rules/{name}/preview` for a dry run of the draft shortly after each change and renders live before/after issue counts directly on each rule row (plus amber outlines on patterns that match zero issues). The numbers come from the same Layer 2 pipeline code as a real processor run, so what is previewed is what a save produces.
- **One rule set per team, one default.** A rule set lists its projects; the rule set with no project list covers everything else and cannot be deleted. This keeps the existing file-per-team model and gives every project exactly one answer to "which rules apply to me".
- **Recent saves can be undone.** The 20 most recent earlier versions of each rule set are kept. They are loaded back into the editor as unsaved changes instead of being restored directly, so the user sees the effect first and the change goes through the same validation and processing as any other.
- **Suggestions and label inventory come from the data.** The label picker and **Suggest** helper read the labels already loaded in the dashboard payload (`label_styles`, `issues[].labels`) and propose rows from GitLab's scoped label form (`scope::value`, including both `impact::` and `severity::` for Impact).
- **Personal themes are separate from shared rules.** Shared rule colours live in the default rule YAML (`colors.light` / `colors.dark`), while each user's visual theme (Catppuccin, Dracula, GitHub, Nord, Tokyo Night, Gruvbox, or Bahonavi Pulse in Dark/Light) is stored strictly in browser `localStorage` and requires no admin access.

### 4.5 Issue drawer and the write path to GitLab

Until the issue drawer, Pulse only read from GitLab. Clicking an issue title now opens a drawer that shows live GitLab details and lets the user comment and change labels through `/api/gitlab/*` (`app/dashboard/issues_api.py`, `app/dashboard/gitlab_client.py`). This is the first write path to GitLab; the collector and processor remain read-only and unchanged.

- **Writes use the acting user's token.** The browser stores a personal access token (`api` scope) in `localStorage` and sends it in an `X-GitLab-Token` header. Using the user's own token makes GitLab attribute comments and label changes to the person who made them, which a shared server token could not do. The server uses the token for the request only and neither logs nor persists it. Write endpoints reject requests without the header; the server token is never used for writes.
- **Reads fall back to the server token, for tracked projects only.** Without a user token, details of projects Pulse already tracks (an `issues_<id>.parquet` exists in `data/processed/`) are read with `GITLAB_TOKEN` so the drawer is useful to everyone. For any other project a user token is required, so the endpoints cannot be used as an anonymous proxy for everything the server token can read. Internal notes are dropped and confidential issues are refused (`403`, "Connect your GitLab account..."), because the server token's access should not reveal to every viewer what only the viewer's own permissions allow.
- **Details are fetched live, not stored in Parquet.** Descriptions and comments change constantly and are only read when someone looks at one issue. Copying them through the collector would add volume and staleness to Layer 1 for data the analytics do not use. One GraphQL query per opened issue returns the description, labels and the newest 100 notes; if there are earlier ones, the drawer says so and points to GitLab.
- **A single-project incremental sync follows each write.** Comments change `updated_at` (which drives the stale flag) and label edits change stages. After a successful write the browser calls `POST /api/gitlab/projects/{id}/sync`. The endpoint only accepts projects Pulse already tracks and checks that the user's own token can read the project (`GET /api/v4/projects/{id}`), so it cannot be used to make the server token fetch arbitrary projects. It runs the collector for that project and then the processor through the same locked pipeline step as the admin buttons, and clears the dashboard cache. If the sync fails, the drawer says the board will update on the next sync.
- **Compact Pulse strip.** Once the live details have loaded, GitLab already shows assignees, labels and milestone, so the drawer reduces the Pulse data to what GitLab cannot tell (stage and days in stage, age, stale flag, quality hints, parent/child navigation). The full fact list remains the fallback while loading, when GitLab is unavailable (the normal state for seeded data), and in demo mode, where it is the only content.
- **Uploads go through a proxy.** Images in GitLab descriptions and comments are upload URLs on the GitLab origin. A browser requests them cross-site from the Pulse origin without GitLab credentials, so they do not load for private projects. `GET /api/gitlab/projects/{id}/uploads/{secret}/{filename}` fetches them with the same read-token rule as the other reads (GitLab's project uploads API, GitLab 17.4 or later) and the browser shows them as object URLs; on failure the image falls back to the direct GitLab URL. The response is served from the Pulse origin, where the user's token is kept in `localStorage`, so only image types are passed through (raster formats and SVG; HTML and anything else get `415`), with `nosniff` and a `sandbox` CSP, and SVG additionally with `Content-Disposition: attachment`. The browser renders them through `<img>` object URLs, where an SVG cannot run scripts.
- **Layering.** The code lives in Layer 3 and is not imported by the collector or processor; it talks to the GitLab API directly with `httpx`.

## 5. Local Data Tooling

The repository supports a fully local demo and validation workflow:

- `tools/seeder.py` creates synthetic Layer 1 issue data directly
- `tools/local_data_manager.py` can inspect, seed, delete, process, and reset local synthetic projects

This allows dashboard and processor testing without a live GitLab connection.

## 6. Operational Notes

- The app is designed for internal or local use, not direct public internet exposure.
- Admin actions are password-gated via `HttpOnly` session cookies (`ADMIN_PASSWORD`), but broader production auth should still be handled externally.
- Personal GitLab access tokens for the issue drawer travel in a request header, so deploy behind HTTPS or on a trusted network.
- The architecture is intentionally local-first: persistent files in `data/` are part of normal operation, not just temporary artifacts.

## 7. Static Demo on GitHub Pages

The public demo at `https://bleviet.github.io/gitlab-pulse/demo/` is the same SPA built with `vite build --mode demo`, reading a static JSON snapshot (`demo-data/dashboard.json`) instead of `GET /api/dashboard`. We chose a snapshot because the SPA already does all filtering and charting client-side from one payload, so a static host is enough: there is no server to run or pay for and no admin endpoint exposed. `tools/export_demo_payload.py` writes the snapshot from `DashboardService` after the workflow (`.github/workflows/pages.yml`) seeds and processes synthetic data. The workflow also runs weekly because the seeded dates are relative to the day it runs, so the demo would otherwise age. Jekyll stays as the builder for `docs/` so the existing homepage and documentation behave as before; the demo build is copied into `docs/demo/` before Jekyll runs. Deployment uses `actions/deploy-pages`, so the repository's Pages source must be set to "GitHub Actions" (Settings, Pages); with the legacy "Deploy from a branch" source the demo is never published, because `docs/demo/` is gitignored.

## 8. TypeScript Architecture (Monorepo)

### 8.1 Status and scope

One TypeScript code base now implements what Layers 0-3 do in Python, and ships four variants from it: a hosted server (Docker, installable PWA), a VS Code extension, and a Tauri desktop app, next to the existing browser UI. The Python backend (`app/`, `tools/`, `tests/`) is kept until the cutover checklist in `docs/plan/unified-multi-variant.md` is done; both servers run against one HTTP contract suite until then. Specs: `docs/spec/TSD_Core_TypeScript.md`, `TSD_Server_Node.md`, `TSD_Hosts.md`.

### 8.2 Workspace layout

npm workspaces (`package.json` at the root; Node 22, see `.nvmrc`).

| Path | Package | Role |
| :---- | :---- | :---- |
| `packages/core` | `@gitlab-pulse/core` | Host-agnostic engine: SQLite schema and `PulseStore`, GitLab client, tiered sync, rule engine, dashboard payload builder, `PulseEngine` facade, host handlers. No Node-specific code outside `src/drivers/` and `src/fs/` |
| `packages/ui` | `@gitlab-pulse/ui` | The React/TypeScript SPA (moved from `frontend/`). Talks to a `PulseTransport` and, in desktop and VS Code, a `PulseHost` |
| `packages/contract` | `@gitlab-pulse/contract` | Private HTTP contract suite run against the Python and the TypeScript server on one mock GitLab. Not part of `npm test` |
| `apps/server` | `@gitlab-pulse/server` | Node 22 + Hono server that exposes the FastAPI paths on top of `PulseEngine`; serves the built UI |
| `apps/vscode` | `@gitlab-pulse/vscode` | VS Code extension: webview, tree view, status bar, Git, profiles |
| `apps/desktop` | `@gitlab-pulse/desktop` | Tauri v2 shell: Rust commands for SQLite, rule files, keychain, tray |

Dependencies point downward, as in the Python layers: `core` imports nothing from `ui` or `apps/*`; `ui` does not import `core`; each app depends on `core` and builds on the `ui` bundle. The two packages meet only at the host seam (8.6), which each side declares structurally so neither imports the other.

### 8.3 Instance model

An instance is one dataset plus one rule set: the hosted server, or one Local profile of a desktop app or VS Code extension. Instances share nothing. A Remote profile is a client window onto a server instance, not an instance.

We chose isolation over sharing rules or data between instances because sharing needs rule overlays, client-side rule evaluation, base-revision tracking, three-way merges, and push conflict handling. Isolation removes all of that, keeps enrichment next to the data (architecture rule 8), and means every number on screen comes from exactly one rule set. The costs are accepted deliberately: two instances with different rules show different numbers for the same issue (the profile badge in the top bar says which instance is displayed), every Local profile polls GitLab on its own, and moving rules between instances is a copy through rule export and import, not a link. Per-profile storage is `profiles/<id>/pulse.db` and `profiles/<id>/rules/` under the host's data directory; deleting a profile deletes the directory. Clients check `api_version` from `GET /api/health` before connecting to a server.

### 8.4 Storage: SQLite instead of Parquet

The TypeScript store is one SQLite file per instance (`pulse.db`, WAL), written by `PulseStore`; tables are `projects`, `issues`, `milestones`, `labels`, `issue_details_cache`, `schema_meta`. There are no Layer 0-2 files: the dashboard payload is derived from stored issues and the rule files on read and cached (8.5).

We chose SQLite over Parquet because Parquet files are immutable: every sync rewrote a whole `issues_<id>.parquet` (and the processor rewrote `issues_valid.parquet`) to change a handful of rows, and the cursor lived in a separate JSON file, so rows and cursor were never one atomic unit. SQLite gives row-level upserts by `id`, and one transaction per fetched page that stores the page and advances the project cursor together, so an interrupted import resumes from the last committed page and an inclusive cursor can safely re-fetch boundary issues. It also runs inside a Tauri WebView (through Rust) and the VS Code extension host without a Python or pandas runtime. What is given up: the columnar analytics layout, and the raw JSON audit copy (Layer 0), which has no equivalent. Only `parent_id` is stored for hierarchy; child lists are derived at read time, because re-parenting a child changes the child's `updated_at` but not necessarily the parents', so child lists stored on the parent would go stale under delta sync.

### 8.5 Sync: tiers instead of full syncs

`SmartSyncEngine` (`packages/core/src/gitlab/sync.ts`) replaces the "incremental unless `--full-sync`" model with tiers, so a daily restart or a periodic job never has to re-download everything.

| Tier | What | Cost |
| :---- | :---- | :---- |
| 0 | One aliased GraphQL query per chunk of projects returns each project's newest `updatedAt`; projects not newer than the stored cursor are skipped | One request per chunk of 20 projects, no writes |
| 1 | Per changed project: REST `issues?updated_after=<cursor>&order_by=updated_at&sort=asc`, hierarchy by GraphQL for the delta IIDs only, page and cursor committed in one transaction; labels and milestones with `If-None-Match` | Proportional to the delta |
| 2 | Repair sweep (`reconcile`), when `last_reconciled_at` is older than `FULL_SYNC_INTERVAL_HOURS`, never set, or forced | One GraphQL listing of `id iid updatedAt` per project |

The cursor is sent unchanged (GitLab's filter is inclusive), so boundary issues are fetched again and upserted by `id`; the Python `+1 second` offset skipped issues updated in the cursor's second. Tier 0 compares at second precision because GraphQL timestamps have no fractions, so an update inside the cursor's own second is picked up by the next change or the repair sweep.

The repair sweep exists because delta sync cannot see deletions or moves and can miss rows (offset pagination can skip rows while issues change; a page can be committed without hierarchy). It refetches issues that are missing locally or newer remotely, and deletes issues missing remotely. Because a wrong delete is unrecoverable until the next full import, the deletion path has guards:

- Stored rows are read before the remote listing, so an issue created during the sweep is never mistaken for a deletion.
- Each issue missing remotely is confirmed with REST and deleted only on `404`, or when GitLab returns it under another project or id.
- If a project has at least 20 stored issues and more than half look missing, nothing is changed and the project records an error: that pattern indicates a bad listing, not real deletions.
- A failed sweep or confirmation changes nothing, and `last_reconciled_at` is set only on success.

Failures are per project (architecture rule 7): a failing project records `projects.last_error` and the others continue. A GitLab `404` for a project that has stored issues is treated as seeded local data. Concurrency is capped at 3 projects, `429` is retried after `Retry-After` (capped at 60 s), and a run can be aborted between pages. Cursors and `last_reconciled_at` live in the `projects` table, so a restart never forces a full sync.

### 8.6 Engine, rule engine, and the host seam

**Enrichment on read.** `PulseEngine.getDashboard()` loads stored issues, runs the ported Layer 2 pipeline (`rules/`: loader, enricher, validator, store, preview) with the active rules, and builds the same `DashboardPayload` as FastAPI. The result is cached until the SQLite `PRAGMA data_version`, the rule source, or the rule file contents change, or the engine invalidates it after its own writes. Existing rule files are used unchanged: Python regex syntax in `regex:` matchers is translated to `RegExp` (leading inline flags, `(?P<name>...)`, Unicode-aware `\d \w \b`, Python's `.` and `$` semantics), and constructs with no safe equivalent make that pattern never match and are reported on it, instead of failing the file. Equivalence with the Python processor is checked with golden fixtures that Python generates and TypeScript compares after normalization (sorted keys, UTC timestamps, `NaN` to `null`, float tolerance); see `TSD_Core_TypeScript.md`.

**Host seam.** `PulseTransport` (`packages/ui/src/lib/transport.ts`) has one method per data operation the UI needs. `HttpTransport` is used by the browser and the PWA. `PulseHost` (`packages/ui/src/lib/host.ts`) is separate and exists only in desktop and VS Code: profiles, GitLab validation, project discovery, optional `createBranch` and `saveTextFile`. In those shells the UI uses `VsCodeBridgeTransport` (`packages/ui/src/lib/bridge.ts`), a JSON-RPC over `postMessage` with per-call timeouts, base64 binary results, and a push channel for sync and theme events. The host side of the bridge is a handler map (`TransportHandlers`, `packages/core/src/host/types.ts`) implemented once in core: `createLocalHandlers(engine, { token })` for Local profiles and `createRemoteHandlers({ baseUrl, fetch, token })` for Remote profiles. `apps/server` reuses the same argument checks, error mapping, and rule-body conversion, so status codes and messages cannot drift between the server and the hosts. Each shell assigns core's handler map to the UI's bridge type, so the compiler checks that the two agree.

We put the seam in the transport and handlers, not in the UI, so the UI has no knowledge of where data comes from, and the same unit tests run against every transport. Profile management is a separate interface because the hosted web UI has no profiles.

### 8.7 SQLite drivers per host

Core depends on a small `SqlDriver` interface (`exec`, `query`, `run`, `transaction`) whose contract is that a transaction runs all its statements on one connection and rolls back on error. Every driver must pass one conformance suite (`packages/core/tests/driverConformance.ts`).

- **Server and VS Code: `node:sqlite`** through `NodeSqliteDriver`. It is built into Node 22, so there is no native module to compile per platform, and it gives synchronous transactions and WAL. VS Code 1.101 and later run extensions on Electron 35 (Node 22.14), so `engines.vscode` is `^1.101.0`. We rejected `sql.js` for the extension because its database lives in memory and is rewritten as a whole file on save, which is the Parquet problem again, loses WAL, and forces a single-writer design. Editors on an older Electron can still install the extension: `node:sqlite` is imported only when a Local profile opens, and Remote profiles keep working.
- **Desktop: custom Rust commands over `rusqlite`** (feature `bundled`) with one connection per open database behind a `Mutex`, instead of `tauri-plugin-sql`. The plugin uses a connection pool, so the `BEGIN` and `COMMIT` of a JavaScript transaction can run on different connections and the per-page commit would not be atomic. The JavaScript `TauriSqlDriver` serializes every call and every transaction through one queue and sends `BEGIN IMMEDIATE` / `COMMIT` / `ROLLBACK` on that connection. Rust also lets the app confine what the WebView can open: `sql_open` takes a profile id, not a path.

### 8.8 Why TypeScript

The standalone variants need the sync engine, rule engine, and dashboard builder to run on the user's machine without a server. The three runtimes involved (a Node server, a Tauri WebView, a VS Code extension host) are all JavaScript runtimes, and the UI was already TypeScript, so one language lets the same core run in all three and share its types with the UI. Keeping Python would have meant shipping a Python runtime and pandas inside an extension and a desktop installer, or maintaining two implementations of the rule semantics. The costs: porting about 6,200 lines of Python, and semantic gaps that need explicit handling. These are Python regex syntax (translator above), pandas float and datetime behavior (parity tests with tolerances), and the loss of vectorization as a design rule, which is replaced by plain loops over typed row objects. Intentional differences are listed in the plan's "Known Differences" table and in the contract package README.

### 8.9 Why Tauri over Electron

Both would run the same WebView-hosted UI. We chose Tauri v2 because it uses the operating system's WebView instead of bundling Chromium and Node, which gives smaller installers and lower memory use, and because its Rust side is a small, auditable boundary: the WebView can call only the commands the app defines, and those confine their own arguments (8.7, `TSD_Hosts.md`). The costs are a Rust toolchain for building, and rendering differences between WebView2, WKWebView, and WebKitGTK. Size and memory advantages are expected from the architecture, not measured here, and the desktop app has not yet been run as an installer (see `apps/desktop/README.md`, "Not verified").

### 8.10 Why Hono for the server

`apps/server` must reproduce the FastAPI paths, status codes, and error bodies. Hono handlers take and return the Web-standard `Request` and `Response`, which are the same types core's `HttpFetcher` uses, so the server is tested without opening a port (`app.request(...)`), the SSE endpoint is a plain `ReadableStream`, and the dependency is small (the Node adapter is one extra package). Express and Fastify would work, but they build on Node-specific request and response objects, which would add an adapter layer for tests and streaming without a benefit for this API. Hono was picked on these properties; there is no recorded benchmark comparing frameworks.

### 8.11 Deployment and operations

The `Dockerfile` builds a `node:22-alpine` image that runs `apps/server` with the built UI; the Python image is kept as `Dockerfile.python` for rollback. The plan records a local measurement of 176 MB for the Node image against 497 MB for the Python image. Data lives in `data/pulse.db` and `data/rules/`. Parquet data and `sync_state.json` are not migrated: a deployment switching from Python gets one full import into `pulse.db` on the first sync, and existing `data/rules/*.yaml` files are used as they are. Configuration variables are those of the Python server plus `DATA_DIR` and a few `PULSE_*` variables; see `TSD_Server_Node.md`. The security notes in section 6 apply unchanged, and the server refuses to bind a non-loopback `HOST` with the default admin password unless `PULSE_ALLOW_DEFAULT_ADMIN_PASSWORD=1`.
