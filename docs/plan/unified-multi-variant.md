# Unified Multi-Variant GitLab Pulse Plan

> **Status:** The Python implementation (`app/`, `tools/`, `tests/`, `Dockerfile.python`) was removed from the repository by the commit "chore: remove the Python implementation". Mentions of Python below describe the plan and the state at the time they were written; they are history, not current instructions. The shipped rules template moved from `app/config/rules/` to `packages/core/templates/rules/`.

## Goal Description

Fix the daily cold-start and data-freshness problems in the current stack first, then, if standalone clients are wanted, refactor **GitLab Pulse** into a single TypeScript monorepo (`packages/core` + `packages/ui` + thin host shells) that ships three variants from one codebase:

1. **Hosted Web / Docker Server (+ installable PWA)** (`apps/server`): Replacement for the current FastAPI server, keeping API compatibility with the existing deployment. Target: a substantially smaller Docker image than the current Python image (to be measured, not assumed).
2. **Standalone Cross-Platform Desktop App** (`apps/desktop`): **Tauri v2** application (Windows `.msi`/`.exe`, macOS `.dmg`, Linux `.AppImage`/`.deb`) that renders from local SQLite on startup.
3. **Standalone VS Code Extension** (`apps/vscode`): Universal `.vsix` package for VS Code and the Open VSX-based editors (Cursor, Windsurf, Antigravity) with no external server required, an Activity Bar tree view, a Status Bar freshness indicator, PAT storage in `SecretStorage`, and Git branch creation from an issue.

Every standalone variant supports **Local Standalone mode** (direct GitLab API + local SQLite) and **Remote Server mode** (connect to a hosted Pulse URL like a team or self-hosted instance) via a profile switcher. Every instance is fully isolated: it owns its data and its rules, and nothing is shared or synchronized between instances (see [Instance Model](#instance-model)).

The new implementation must keep every current feature working the same way; [Behavioral Parity](#behavioral-parity) lists them and how each is verified.

Size, latency, and bandwidth figures in this document are **targets** to verify with measurements, not established results.

```mermaid
flowchart TD
    subgraph Core["Shared Monorepo Core (TypeScript)"]
        CORE["@gitlab-pulse/core\nGitLab API · Smart Sync · SQLite Store · YAML Rule Engine · Analytics"]
        UI["@gitlab-pulse/ui\nReact 19 Dashboard · Charts · Board · Drawer · Freshness Bar"]
    end

    subgraph Hosts["Thin Host Shells (No Business Logic)"]
        WEB["apps/server\nNode 22 + Hono + SQLite + PWA\n(Docker / self-hosted / team)"]
        DESK["apps/desktop\nTauri v2 (Rust plugins only:\nHTTP, SQLite, Keyring, FS, Updater)"]
        VSC["apps/vscode\nVS Code Extension Host\n(Webview + TreeView + Git + SecretStorage)"]
    end

    CORE --> WEB
    CORE --> DESK
    CORE --> VSC
    UI --> WEB
    UI --> DESK
    UI --> VSC
    WEB -. "Remote Server Profile (optional)" .-> DESK
    WEB -. "Remote Server Profile (optional)" .-> VSC
```

---

## Problem Statement

The current stack already persists incremental sync cursors: `app/collector/state.py` writes `last_updated_at` per project to `data/state/sync_state.json`, `app/collector/orchestrator.py` passes it as `updated_after`, and `app/collector/rest_client.py` fetches with `order_by=updated_at&sort=asc`. The concrete gaps are smaller than a rewrite:

1. `app/dashboard/scheduler.py` keeps `_last_full_sync_at` only in memory, and `_next_is_full()` returns `True` when it is `None`. Every process restart therefore forces one full sync.
2. `app/collector/rest_client.py` adds one second to `updated_after` to make the filter exclusive. Issues updated in the same second as the stored cursor are skipped permanently.
3. `frontend/src/components/TopBar.tsx` shows `syncStatus.last_sync` only in a hover tooltip, so the age of the data is not visible.

The hosted server does not shut down daily, so the "daily PC shutdown" scenario only applies to locally run instances and to the proposed standalone desktop and VS Code variants. Gaps 1-3 are fixed in Phase 0 without the rewrite. The monorepo rewrite (Phases 1-5) is justified only if standalone clients are wanted, and is gated by an explicit decision after Phase 0.

---

## User Review Required

> [!IMPORTANT]
> **Decision gate after Phase 0**: Phases 1-5 port roughly 6,200 lines of Python (pandas pipeline, rule engine, collector, FastAPI) to TypeScript. Proceed only if a standalone desktop or VS Code client is a real requirement. If it is not, Phase 0 alone addresses the cold-start and freshness problems.

> [!IMPORTANT]
> **Python Backend Retirement Strategy**: Phases 1-3 build `@gitlab-pulse/core` and `apps/server` alongside the existing Python `app/` directory and validate behavioral parity using golden fixture tests generated from the current Python processor. Only after `apps/server` passes all parity checks, the Python tools are ported (see Phase 3), and the server runs cleanly on the staging server is the Python `app/` code retired, in a separate cleanup commit.

> [!IMPORTANT]
> **SQLite Driver Choice Across Hosts** (each choice has an open risk, resolved by the Phase 4 spike before committing to a host):
> - `apps/server` (Node 22): built-in `node:sqlite` (or `better-sqlite3`). Synchronous API, real transactions, WAL.
> - `apps/desktop` (Tauri v2): **decided: custom Rust commands over `rusqlite` (feature `bundled`), not `tauri-plugin-sql`.** The plugin's sqlx pool may serve two JavaScript calls on different connections, so a `BEGIN` ... `COMMIT` sequence from JavaScript is not atomic. Rust keeps ONE connection per open database behind a `Mutex` (`sql_open`, `sql_exec`, `sql_run`, `sql_query`, `sql_close`; WAL and `busy_timeout = 5000` set on open), and the JavaScript `TauriSqlDriver` serializes every call and every transaction through one FIFO, like `NodeSqliteDriver`, implementing `transaction` as `BEGIN IMMEDIATE` / `COMMIT` / `ROLLBACK` on that connection. It passes the shared conformance suite (run in the desktop tests against a mocked `invoke` backed by `node:sqlite`). `sql_open` takes a profile id instead of a path, so the WebView can only open `<app data>/profiles/<id>/pulse.db`. Parameters and values are JSON: `null`, strings, and numbers as themselves, BLOBs as `{"$blob": "<base64>"}`, and integers outside the safe range (and every JavaScript `bigint`) as `{"$int": "<decimal>"}`. The driver cannot detect use of the outer driver inside its own transaction callback (no async-context tracking in a WebView); such a call waits forever, so core must use the `tx` handle, which it does. See `apps/desktop/README.md`.
> - `apps/vscode`: **decided: `node:sqlite`** through core's `NodeSqliteDriver`. VS Code 1.101 and later run extensions on Electron 35 (Node 22.14), which provides it, so `engines.vscode` is `^1.101.0`. `sql.js` was rejected: its in-memory database is rewritten as a whole file on save and has no WAL, which would force a single-writer design. Editors on an older Electron (some Cursor and Windsurf builds) can still install the extension; `node:sqlite` is imported only when a Local profile opens, and when it is missing Local profiles show a clear error while Remote profiles keep working. Several windows share one `pulse.db` in WAL mode with `PRAGMA busy_timeout = 5000` set by the extension when it constructs the driver (core is unchanged). A lock file in `globalStorageUri` (stale after 2 minutes without a heartbeat) decides which single window runs the auto-sync scheduler; the others read and reload on change. See `apps/vscode/README.md`.
>
> All drivers implement the same `SqlDriver` interface and must pass one shared conformance test suite (transactions, rollback on error, upsert semantics, concurrent access behavior).

> [!WARNING]
> **Build Toolchain for Tauri v2 Desktop Installers**: Building `apps/desktop` locally requires Rust (`rustup`) plus OS webview dev headers (`libwebkit2gtk-4.1-dev` on Linux, Xcode CLT on macOS, MSVC Build Tools on Windows). Cross-platform installers are built in **GitHub Actions** on tagged releases so local development on WSL/macOS stays lightweight.

### Open Questions
- `data/ai/chat_*.parquet` exists while `app/ai/` holds only `__pycache__`. Is there an AI/chat feature (current or planned) that needs a migration path or a place in the new architecture?
- If the decision gate passes, which standalone variant ships first (desktop or VS Code)? Building both at once doubles the host-specific risk; this plan assumes one first, then the other.

---

## Instance Model

An **instance** is one dataset plus one rule set: the hosted server is one instance, and each Local profile in a desktop app or VS Code extension is one instance. Instances share nothing.

| | Hosted server | Local profile | Remote profile |
|---|---|---|---|
| What it is | An instance | An instance | A client window onto a server instance; not an instance itself |
| Data | `data/pulse.db`, synced with the server's `GITLAB_TOKEN` | `profiles/<id>/pulse.db`, synced with the user's own PAT | None stored locally; reads the server's API |
| Rules | `data/rules/`, edited by the server admin | `profiles/<id>/rules/`, edited by the local user | The server's rules; read-only unless logged in as server admin |
| GitLab visibility | Whatever the server token can see | Exactly what the user can see in GitLab | Same as the server |

Rationale: sharing rules or data between instances needs rule overlays, client-side rule evaluation, base-revision tracking, three-way merges, and push conflict handling. Isolation removes all of that, keeps architecture rule 8 (enrichment runs where the data is), and makes every number on screen traceable to exactly one rule set.

Consequences:
- **Per-profile storage.** Each Local profile has its own directory under the host's app data dir (`profiles/<id>/pulse.db`, `profiles/<id>/rules/`, `profiles/<id>/rules/.history/`). Issue IDs, project IDs, and rule `project_ids` from different GitLab instances never collide, and deleting a profile deletes its directory.
- **Visible instance identity.** The profile badge in the TopBar and the Sync Popover always shows which instance is displayed (`Local · Work` or `Remote · pulse.example.com`). Two instances with different rules show different numbers for the same issues by design; the badge makes that explicit.
- **Rule export/import (copy, not sync).** A rule file can be downloaded as YAML from any instance (including through a Remote profile) and imported into another instance. Import goes through the normal `RuleStore` validation and revision path and creates a `.history` snapshot of any file it replaces. There is no link to the source afterwards.
- **Multiple users on one server.** All users of a hosted server see the server's rules and data. Per-user differences are limited to client-side presentation state (filters in URL parameters, saved views, theme, value mode) stored in the browser, as today. Personal rule overlays on a shared server are out of scope.
- **API version check.** Clients and servers update independently. `GET /api/health` returns the server version and API version; a Remote profile refuses to connect, with a clear message, when the server's API version is outside the range the client supports.
- **GitLab load.** Every Local profile polls GitLab independently. With Tier 0 an idle poll costs one GraphQL request per project chunk, but the default 5-minute interval multiplied by the number of users should be acceptable to the GitLab administrator; the interval is configurable per profile.

---

## Phase 0: Fixes in the Current Stack

Delivers the user-visible part of this plan without the rewrite. Follows the normal `/orchestrate` workflow.

#### [MODIFY] `app/collector/state.py` & `app/dashboard/scheduler.py`
- Persist `last_full_sync_at` in `data/state/sync_state.json` (atomic write, as `state.py` already does). The scheduler reads it on startup, so a restart no longer forces a full sync when the last full sync is within `FULL_SYNC_INTERVAL_HOURS`.
- Add a regression test in `tests/test_scheduler.py`: a scheduler constructed with a recent persisted full-sync timestamp starts with an incremental run.

#### [MODIFY] `app/collector/rest_client.py` & `app/collector/orchestrator.py`
- Remove the `+1 second` offset and pass the stored cursor to `updated_after` unchanged (GitLab's filter is inclusive). Re-fetched boundary issues are deduplicated by issue ID when merging into `issues_<project_id>.parquet`.
- Add a failing reproduction test first: an issue updated in the same second as the cursor must be fetched on the next incremental sync.

#### [MODIFY] `app/collector/rest_client.py` (optional)
- Store `ETag` values for labels and milestones per project in `sync_state.json` and send `If-None-Match`; skip the rewrite of `labels_<id>.parquet` / `milestones_<id>.parquet` on `304 Not Modified`.

#### [MODIFY] `/api/sync/status` + `frontend/src/components/TopBar.tsx`
- Extend the sync status response with structured fields (`last_sync_at`, `last_full_sync_at`, `running`, per-project `last_updated_at` and `last_error`), keeping the existing `status`/`last_sync` strings for compatibility.
- Add `SyncFreshnessPill` and `SyncPopover` as described in [Visible Database Freshness UX](#visible-database-freshness-ux-topbar--popover). These components carry over unchanged into `@gitlab-pulse/ui` if the rewrite proceeds.

---

## Intelligent Sync & Local Database Architecture (Phases 1+)

### Cold-Start & Multi-Tier Sync Flow

```mermaid
sequenceDiagram
    participant U as User
    participant UI as Pulse UI
    participant DB as Local SQLite (WAL)
    participant SYNC as Smart Sync Engine
    participant GL as GitLab API

    U->>UI: Open app after PC boot (next morning)
    UI->>DB: Read cached issues + project freshness
    DB-->>UI: Render board, charts & pill ("Updated 15h ago")
    Note over UI: App is interactive from cache (also offline)

    UI->>SYNC: Trigger background sync (after first paint)
    UI-->>U: Pill updates to "Syncing..."

    SYNC->>GL: Tier 0: batched GraphQL pre-flight (chunked over projects)
    GL-->>SYNC: Latest updatedAt per project

    loop Only projects with new activity
        SYNC->>GL: Tier 1: REST issues?updated_after=cursor&order_by=updated_at&sort=asc (per page)
        SYNC->>GL: Labels & Milestones with If-None-Match (ETag -> 304 if unchanged)
        SYNC->>GL: GraphQL hierarchy ONLY for delta IIDs
        SYNC->>DB: Upsert delta rows + persist cursor per page (one transaction)
        SYNC-->>UI: Emit progress ("2/3 projects · 9 updated") -> live refresh
    end

    alt Every 24h or manual "Full Check" (> FULL_SYNC_INTERVAL_HOURS since last_reconciled_at)
        SYNC->>GL: Tier 2: ID-only sweep
        SYNC->>DB: Delete locally removed/moved issue IDs
    end

    SYNC-->>UI: Done -> Pill updates to "Fresh · just now"
```

### Sync Guarantees
- **Stale-While-Revalidate Cold Start**: The UI paints from `pulse.db` without a blocking spinner and works offline (VPN down, airplane mode).
- **Persisted Cursors & Reconcile Timestamps**: `last_issue_updated_at` and `last_reconciled_at` live in the SQLite `projects` table, so a restart never triggers an unnecessary full sync.
- **Inclusive Cursors with Idempotent Upserts**: `updated_after` is sent unchanged (inclusive). Boundary issues are re-fetched and upserted by `id`, so no update made in the same second as the cursor is lost.
- **Tier 0 Batched Pre-Flight**: One aliased GraphQL query checks `issues(first: 1, sort: UPDATED_DESC) { nodes { updatedAt } }` for a chunk of projects. Projects are split into chunks sized to stay under GitLab's query complexity limit. Unchanged projects cost no issue fetches and no DB writes.
- **Resumable Page-Level Checkpoints**: Pages are fetched in ascending `updated_at` order and each 100-issue page is committed together with its cursor in one transaction, so an interrupted initial import resumes from the last committed page.
- **ETag Caching on Labels & Milestones**: `labels_etag` and `milestones_etag` per project; GitLab returns `304 Not Modified` when unchanged.
- **Hierarchy from a Single Source**: Only `parent_id` is stored per issue; child lists are derived by querying `parent_id` at read time. Re-parenting a child updates the child's `updated_at`, but not necessarily the old or new parent's, so storing child lists on the parent would go stale under delta sync.
- **Tier 2 Repair Sweep**: Replaces periodic full syncs with a GraphQL sweep, once every 24 hours per project by default (`FULL_SYNC_INTERVAL_HOURS` on the server; fixed 24 hours in VS Code and desktop), of `id iid updatedAt` per issue. Issues missing locally or newer remotely are refetched by IID (this repairs rows skipped by offset pagination or committed without hierarchy). Issues missing remotely are confirmed one by one with REST and deleted only on `404` (or when GitLab returns them under another project or id). If more than half of a project's stored issues (and at least 20) look missing, nothing is deleted and the project records an error. Stored rows are read before the remote sweep so issues created during the sweep are never deleted.
- **Tier 3 Drawer Cache & Write-Through**: Opening an issue renders any cached detail from `issue_details_cache` while refreshing HTML/notes in the background; posting a comment or editing labels updates that single issue row instead of re-running the pipeline.
- **Wake & Rate-Limit Handling**: Background Tier 0+1 sync on app startup (if age `> 2m`), on OS wake/window focus after `> 10m` idle, and on a background timer (`5m` default while open). At most 3 concurrent project syncs; honors `Retry-After`.

### Visible Database Freshness UX (`TopBar` + Popover)
Replace the tooltip-only refresh icon with an always-visible **Freshness Pill** (relative age re-rendered every 30s):
- **Fresh (`< 15m`)**: Green dot · `Updated 3m ago`
- **Aging (`15m - 24h`)**: Neutral dot · `Updated 6h ago`
- **Stale (`> 24h`)**: Amber badge · `Stale · 2d ago`
- **Syncing**: Spinner · `Syncing 2/3 · 14 updated` (non-blocking)
- **Offline / Error**: Muted/red badge · `Offline · 18h ago` (or `Sync error · 4h ago`)

Colors come from `tokens.css` / `colors.ts` per the theming rules in `AGENTS.md`.

Clicking the pill opens a **Database & Sync Popover** showing:
- Active profile badge (`Local · gitlab.company.com` or `Remote · pulse.example.com`)
- Per-project table: project name, issue count, last updated age, last delta count, error details if any
- Last deletion reconciliation timestamp (`Full check: 3d ago`)
- Actions: **Sync now (Delta)**, **Full reconcile**, **Pause/Resume auto-sync**, **Switch profile / settings**

---

## Proposed Changes (Phases 1-5, after the decision gate)

### Monorepo Workspace Layout

Convert the repository to an npm workspace monorepo while keeping git history intact. Target layout after Phase 3:

```text
gitlab-pulse/
├── package.json                 # Workspace root scripts (dev, test, build:all)
├── packages/
│   ├── core/                    # @gitlab-pulse/core (pure TS, no host coupling)
│   │   ├── src/
│   │   │   ├── types.ts         # Shared domain & API contracts
│   │   │   ├── adapters.ts      # HttpFetcher, SqlDriver, SecretStore, RuleFileStore
│   │   │   ├── db/
│   │   │   │   ├── schema.sql   # SQLite schema + migrations
│   │   │   │   └── store.ts     # PulseStore (upserts, cursors, details cache)
│   │   │   ├── gitlab/
│   │   │   │   ├── client.ts    # REST + GraphQL + upload sniffing + ETag
│   │   │   │   └── sync.ts      # SmartSyncEngine + progress events
│   │   │   ├── rules/
│   │   │   │   ├── loader.ts    # YAML parse + legacy migration + Python regex translation
│   │   │   │   ├── enricher.ts  # Metrics, classification, contexts, stages
│   │   │   │   ├── validator.ts # Quality signals & hints
│   │   │   │   ├── store.ts     # Revisioned YAML store + .history snapshots
│   │   │   │   └── preview.ts   # ImpactSummary diff preview
│   │   │   ├── dashboard.ts     # DashboardPayload builder + in-memory cache
│   │   │   └── engine.ts        # PulseEngine facade
│   │   ├── tools/               # Ported seeder, local data manager, demo payload export
│   │   └── tests/               # Unit, driver conformance, golden Python-parity tests
│   └── ui/                      # @gitlab-pulse/ui (moved from frontend/ in Phase 3)
│       └── src/
│           ├── lib/transport.ts # PulseTransport interface + implementations
│           ├── components/
│           │   ├── SyncFreshnessPill.tsx
│           │   ├── SyncPopover.tsx
│           │   └── ProfileSwitcher.tsx
│           └── ...              # Existing React components & charts
├── apps/
│   ├── server/                  # Hosted Web / Docker / PWA (Node 22 + Hono)
│   ├── desktop/                 # Tauri v2 Desktop App (small Rust shell + TS)
│   └── vscode/                  # Standalone VS Code Extension (.vsix)
└── app/                         # Existing Python backend (retained until Phase 3 parity)
```

Phase 3d moved `frontend/` to `packages/ui` (`git mv`, history kept); the Dockerfile, `setup.sh`, `app/dashboard/server.py`, the workflows, and the docs now use the new path. Before that, `frontend/` stayed in place as the `@gitlab-pulse/ui` workspace member. `app/dashboard/server.py` (`_DEFAULT_FRONTEND_DIST`), the `Dockerfile`, and `setup.sh` all hard-code `frontend/`, so the directory is moved in the same change that switches the Docker image to `apps/server`.

---

### Phase 1: `@gitlab-pulse/core` - SQLite Store, Smart Sync, and Rule Engine

#### [NEW] `packages/core/src/db/schema.sql`
Normalized SQLite schema (WAL mode where the driver supports it, single `pulse.db` file):

```sql
CREATE TABLE IF NOT EXISTS schema_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS projects (
  id INTEGER PRIMARY KEY,
  path_with_namespace TEXT NOT NULL DEFAULT '',
  name TEXT NOT NULL DEFAULT '',
  last_issue_updated_at TEXT,
  last_sync_at TEXT,
  last_reconciled_at TEXT,
  labels_etag TEXT,
  milestones_etag TEXT,
  issue_count INTEGER NOT NULL DEFAULT 0,
  last_delta_count INTEGER NOT NULL DEFAULT 0,
  last_error TEXT
);

CREATE TABLE IF NOT EXISTS issues (
  id INTEGER PRIMARY KEY,
  iid INTEGER NOT NULL,
  project_id INTEGER NOT NULL,
  title TEXT NOT NULL,
  description TEXT,
  state TEXT NOT NULL CHECK (state IN ('opened', 'closed')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  closed_at TEXT,
  labels_json TEXT NOT NULL DEFAULT '[]',
  work_item_type TEXT NOT NULL DEFAULT 'ISSUE',
  parent_id INTEGER,
  web_url TEXT,
  assignee TEXT,
  milestone TEXT,
  milestone_id INTEGER,
  milestone_due_date TEXT,
  milestone_start_date TEXT,
  UNIQUE (project_id, iid)
);
CREATE INDEX IF NOT EXISTS idx_issues_project_updated ON issues(project_id, updated_at);
CREATE INDEX IF NOT EXISTS idx_issues_state ON issues(state);
CREATE INDEX IF NOT EXISTS idx_issues_parent ON issues(parent_id);

CREATE TABLE IF NOT EXISTS milestones (
  id INTEGER PRIMARY KEY,
  iid INTEGER NOT NULL,
  project_id INTEGER NOT NULL,
  title TEXT NOT NULL,
  state TEXT NOT NULL,
  start_date TEXT,
  due_date TEXT,
  updated_at TEXT,
  web_url TEXT
);

CREATE TABLE IF NOT EXISTS labels (
  project_id INTEGER NOT NULL,
  name TEXT NOT NULL,
  color TEXT NOT NULL,
  text_color TEXT NOT NULL DEFAULT '#FFFFFF',
  PRIMARY KEY (project_id, name)
);

CREATE TABLE IF NOT EXISTS issue_details_cache (
  project_id INTEGER NOT NULL,
  iid INTEGER NOT NULL,
  payload_json TEXT NOT NULL,
  fetched_at TEXT NOT NULL,
  PRIMARY KEY (project_id, iid)
);
```

There is no full-text search table: search, filtering, and pagination run client-side over the dashboard payload (architecture rule 8), so nothing would query it. All timestamps are stored as UTC ISO 8601 strings.

#### [NEW] `packages/core/src/adapters.ts`
Host-agnostic interfaces so `@gitlab-pulse/core` runs the same way in Node 22, the Tauri WebView, and the VS Code Extension Host:
- `HttpFetcher`: `(url: string, init?: RequestInit) => Promise<Response>` (Node `fetch`, Tauri `@tauri-apps/plugin-http` `fetch`, or VS Code Node `fetch`).
- `SqlDriver`: Minimal async interface (`exec`, `query<T>`, `run`, `transaction(fn)`). `transaction` must run all statements on one connection and roll back on error; this is the contract the driver conformance suite tests.
- `SecretStore`: `get(key) / set(key, value) / delete(key)` (OS keychain via `keyring` in Tauri, `context.secrets` in VS Code, env vars on the server).
- `RuleFileStore`: Read/write/list/history for YAML rule files (`fs/promises` in Node/VS Code, `tauri-plugin-fs` in Tauri). Writes are atomic (temp file + rename), matching architecture rule 6.

#### [NEW] `packages/core/src/gitlab/client.ts` & `packages/core/src/gitlab/sync.ts`
- Port REST & GraphQL calls from `app/collector/rest_client.py`, `app/collector/gql_client.py`, and `app/dashboard/gitlab_client.py`, plus the upload magic-byte/SVG sniffer from `app/dashboard/issues_api.py`.
- Implement `SmartSyncEngine`:
  - `preflightCheck(projectIds)`: batched GraphQL query for the latest `updatedAt` per project, chunked to stay under GitLab's query complexity limit.
  - `syncDelta(projectIds, opts)`: page-by-page REST fetch with inclusive `updated_after` and ascending `updated_at` order, ETag `If-None-Match` on labels/milestones, delta-only GraphQL hierarchy batching (100 IIDs/batch), upsert + cursor commit in one transaction per page, and `onProgress` callbacks.
  - `reconcile(projects)`: the Tier 2 repair sweep described above.
  - `syncSingleIssue(projectId, iid)`: write-through update after drawer comment/label edits.
  - Concurrency limiter (max 3 projects in parallel), `AbortSignal` cancellation, and `429 Retry-After` backoff.
  - A failing project is recorded in `projects.last_error` and skipped (architecture rule 7).

#### [NEW] `packages/core/src/rules/*` & `packages/core/src/dashboard.ts`
- Port `app/processor/rule_loader.py`, `enricher.py`, `validator.py`, `rule_store.py`, `preview.py`, and `app/dashboard/service.py` + `palettes.py` + `utils.py` to strict TypeScript.
- Preserve matching precedence (`exact:`, `contains:`, `regex:`, insertion-order classification, workflow stages, closed-issue `"Done"` override, legacy `label_mappings` / `title_patterns` / `severity` migration, and YAML `.history` versioning).
- **Python regex compatibility**: existing rule files use Python syntax, for example `regex:(?i)\bgo\b` in `packages/core/templates/rules/default.yaml`. JavaScript `RegExp` rejects a leading `(?i)`. The loader translates the supported subset (leading inline flags `(?i)`, `(?m)`, `(?s)` to `RegExp` flags; `(?P<name>...)` to `(?<name>...)`; `(?P=name)` to `\k<name>`) and rejects any other unsupported construct with a per-rule validation error instead of failing the whole file. Rule files saved under `data/rules/` are tested against the translator before cutover.
- Golden parity suite: export outputs from the Python processor on synthetic datasets and compare against `@gitlab-pulse/core` on a **normalized** form of `DashboardPayload` and `ImpactSummary`: keys sorted, timestamps normalized to UTC ISO 8601, `NaN`/`None` mapped to `null`, and floats compared with an explicit tolerance. Exact byte equality is not expected because pandas and JavaScript differ in float rounding and datetime formatting.

---

### Phase 2: `@gitlab-pulse/ui` - Transport Layer and Profiles

#### [MODIFY] `frontend/` (registered as workspace member `@gitlab-pulse/ui`, not moved yet)
Keeps all existing Vitest tests (191 at the time of writing) and the Mermaid/SVG/resizable-drawer features working. The Python server keeps serving `frontend/dist` during this phase.

#### [NEW] `frontend/src/lib/transport.ts` & [MODIFY] `frontend/src/lib/api.ts`
- `PulseTransport` (`frontend/src/lib/transport.ts`) has one method per data operation of the old `api.ts` plus `importRuleText`/`previewRuleImport` and an optional `subscribeHostEvents`. `api.ts` keeps its exported function names and delegates to the active transport (`setTransport`), so call sites did not change.
- Profile management is not part of the transport: it is a separate `PulseHost` interface (`frontend/src/lib/host.ts`: profiles, GitLab validation, project discovery, optional `createBranch`), present only in the desktop and VS Code shells. With no host set, the hosted web UI is unchanged.
- Transports:
  1. `HttpTransport(baseUrl = "")`: used by Web/Docker/PWA. Remote Server profiles in Desktop & VS Code route the same requests through the host process (no CORS, admin cookie held by the host).
  2. `VsCodeBridgeTransport(post, onMessage)` (`frontend/src/lib/bridge.ts`): typed JSON-RPC over `postMessage` with per-call timeout, binary payloads as base64, and a push channel for sync/theme events. Used by the VS Code webview and by the desktop shell (the engine runs in the host side of the bridge).
  3. The in-process engine adapter lives in the host shells, not in the UI package: each host implements the bridge handlers on top of `PulseEngine` (Local profile) or `HttpTransport` against a server (Remote profile).
- Keep `IS_DEMO` static JSON mode working unchanged.

#### [NEW] `ProfileSwitcher.tsx` & `OnboardingModal.tsx`
- First-run flow for Standalone Desktop & VS Code:
  - Choose **Connect directly to GitLab (Local DB)** or **Connect to a GitLab Pulse Server**.
  - Local mode: enter GitLab URL + PAT (validated via `GET /api/v4/user`, saved to the OS keychain / `SecretStorage`), search and select projects (`GET /api/v4/projects?membership=true`), pick the sync cadence (default 5 min, auto-sync on startup & wake), and start the initial sync while the UI opens.
  - Multiple saved profiles (e.g., `Work (Local)`, `Team Server (Remote)`) switchable from the top bar. Each Local profile gets its own storage directory (see [Instance Model](#instance-model)).
  - A new Local profile starts with the shipped `default.yaml` template, or with rule files imported via **Import rules (YAML)**.

#### [NEW] Rule export/import
- **Export** downloads a rule file as YAML from the rule edit mode (any instance, including through a Remote profile).
- **Import** (Local profiles, or server admins) validates the file with the rule loader, shows the `ImpactSummary` preview, and saves it through `RuleStore` with a `.history` snapshot of any replaced file.

---

### Phase 3: Hosted Web Server & PWA (`apps/server`) + Docker Migration

#### [NEW] `apps/server/src/index.ts`
- Thin Node 22 + Hono HTTP server wiring `PulseEngine` (SQLite + `fs` YAML rules + env config) to every existing REST endpoint:
  - `GET /api/health`, `GET /api/dashboard`, `GET /api/sync/status`, `GET /api/sync/events` (SSE sync progress)
  - `POST /api/admin/*`, `/api/rules/*`, `/api/gitlab/*` (preserving `GITLAB_DEFAULT_USER_TOKEN`, `ADMIN_PASSWORD`, `SYNC_INTERVAL_MINUTES`, `FULL_SYNC_INTERVAL_HOURS`, and SVG/raster upload sniffing).
  - Response schemas match `app/dashboard/schemas.py` (architecture rule 9); the shared contract suite asserts this (see [Behavioral Parity](#behavioral-parity)).
  - `GET /api/health` adds `version` and `api_version` fields (additive, backward compatible) for the Remote profile version check.
  - In team deployments the server refuses to start with the default `ADMIN_PASSWORD` (`admin`) unless an explicit opt-out is set for local evaluation. The current fallback to `admin` stays available for local single-user runs.
- **Remote clients**: Desktop and VS Code webviews call the server from `tauri://localhost` / `vscode-webview://` origins. Either the server enables CORS for those origins, or the hosts route Remote-profile requests through their own `HttpFetcher` (extension host / Tauri HTTP plugin) so no CORS is needed. Preferred: route through the host, and keep server CORS closed. Remote profiles use the same authentication as the browser UI today: read endpoints are open, admin endpoints use the `ADMIN_PASSWORD` login and session cookie (held by the host), and drawer reads/writes send the user's PAT as `X-GitLab-Token`.
- Serve the built UI static files with gzip/brotli and SPA fallback.

#### [NEW] `manifest.webmanifest` & `sw.ts` (in the UI package)
- PWA manifest (`display: "standalone"`, theme colors, SVG/PNG icons) and an app-shell Service Worker so a hosted HTTPS instance (like `https://pulse.example.com`) can be installed from the browser.

#### [MOVE] `frontend/` -> `packages/ui/`
- Done in the same change as the Docker switch, together with updates to `Dockerfile`, `setup.sh`, `AGENTS.md` commands, and any remaining path references.

#### [MODIFY] [Dockerfile](../../Dockerfile)
- Replace the Python 3.11 + `uv` stage with a `node:22-alpine` runtime serving `apps/server` + `packages/ui/dist`. Measure image size and boot time and record them here.
- Done (Phase 3d): `Dockerfile` is the Node image (4 stages: deps, build, production deps, runtime; non-root `node` user; `HEALTHCHECK` on `/api/health`); the Python image was `Dockerfile.python` for rollback (removed). Measured locally: Node image 176 MB versus 497 MB for the Python image; the container answers `/api/health` about 0.5 s after `docker run`, including seeding 1000 synthetic issues with `SEED_LOCAL_DATA=true`.
- Startup migration: existing `data/rules/*.yaml` are used as-is (after passing the regex translator check). Parquet data and `data/state/sync_state.json` are **not** migrated; the existing server gets one full sync into `data/pulse.db` once `SYNC_INTERVAL_MINUTES` is set or an admin runs a sync (the first start does not sync by itself). Keep `SEED_LOCAL_DATA` unset there; `seedIfEmpty` also skips seeding when `data/processed/issues_*.parquet` exists or `GITLAB_TOKEN`/`PROJECT_IDS` is set. This is acceptable for a server instance and avoids a one-off Parquet reader in Node.

#### [PORT] Python tools (done)
- `tools/seeder.py`, `tools/local_data_manager.py`, and `tools/export_demo_payload.py` read and write Parquet. Port them to `packages/core/tools/` against `pulse.db` before retiring Python. `export_demo_payload` produces the `IS_DEMO` static payload, so demo mode breaks without it. Update the `local-data-manager` skill and `scripts/docker-entrypoint.sh` (`SEED_LOCAL_DATA`) accordingly.

#### [REMOVE] Python backend (separate commit)
- [x] Done: legacy Python `app/`, `pyproject.toml`, `uv.lock`, Python `tests/`, the Python tools, `Dockerfile.python` and `scripts/docker-entrypoint.sh` were removed in a dedicated commit. The maintainer decided to remove them before the one-week staging soak (the one open item of the [Cutover Checklist](#cutover-checklist)) was complete, so the "only after every item" condition was waived. The golden fixtures stay as frozen expectations and the contract suite now runs against `apps/server` only.

---

### Phase 4: First Standalone Variant (spike, then build)

Before building either host, run a short spike that answers the driver risks from [User Review Required](#user-review-required), each with a test in the driver conformance suite:
- `tauri-plugin-sql`: does a JavaScript-side transaction run on one connection? If not, add the Rust batch-transaction command.
- VS Code: is `node:sqlite` available in the extension host of the supported VS Code / Cursor / Windsurf versions? If not, implement the `sql.js` single-writer lock and test two windows writing concurrently.

Then build the variant chosen in [Open Questions](#open-questions). The other variant follows as Phase 5.

#### Desktop (`apps/desktop` - Tauri v2)

##### [NEW] `apps/desktop/src-tauri/`
Built in Phase 5 (see `apps/desktop/README.md` for the details and what is not verified). As built, differing from the first draft of this plan:
- Small Rust shell (`Cargo.toml`, `src/lib.rs` plus one module per concern, `tauri.conf.json`):
  - `tauri-plugin-http` (feature `cookies`): CORS-free GitLab and Remote-server requests, and the Remote admin session cookie kept by the Rust client. The GitLab URL is user-defined, so the capability allows `https://*:*` and `http://*:*` (the `:*` is needed for non-default ports); this is a deliberate trade-off (the WebView only loads bundled UI code) and is documented in the app README. Core's remote handlers tolerate a `Response` that hides `Set-Cookie`.
  - SQLite: custom commands over `rusqlite` instead of `tauri-plugin-sql`, see the SQLite driver note above. One database per Local profile at `<app data>/profiles/<id>/pulse.db`, where the app data directory is named after the bundle identifier (`io.github.bleviet.gitlab-pulse`).
  - Rule files: custom commands instead of `tauri-plugin-fs`, confined to `profiles/<id>/rules` (rejecting names that escape it), atomic writes, `.history/` snapshots. The template rules are a bundled resource read through the same code.
  - `keyring` crate: `secret_get`, `secret_set`, `secret_delete` (service `gitlab-pulse`, keys `token.<profileId>`) using Windows Credential Manager, macOS Keychain, and Linux Secret Service.
  - `tauri-plugin-window-state`, `tauri-plugin-single-instance` (two processes would share one database), `tauri-plugin-dialog` (update prompt; the rule export uses a Rust command that opens the save dialog itself), `tauri-plugin-process`, and `tauri-plugin-updater` (registered only in builds with the `updater` cargo feature, which CI enables when the signing secrets exist).
  - Tray (cargo feature `tray`, on by default) with status (`Pulse · Updated 4m ago`), Show, *Sync Now*, and *Quit*. Because `PulseEngine` runs in the WebView, closing the window hides it instead of destroying it, so background sync and tray *Sync Now* keep working.
- `apps/desktop/src/main.tsx` replaces the UI package's entry in the desktop build only (a Vite resolver in `apps/desktop/vite.config.ts`; `packages/ui` is unchanged apart from the service worker guard). It calls `bootDesktop()`, which wires `TauriSqlDriver`, `TauriRuleFileStore`, `TauriSecretStore`, and the plugin-http `fetch` into `PulseEngine` (Local profile) or `createRemoteHandlers` (Remote profile) behind an in-memory loopback for `VsCodeBridgeTransport`, attaches focus/visibility wake-sync hooks, and mounts `@gitlab-pulse/ui`'s `App`.

##### [NEW] `.github/workflows/release-desktop.yml`
- Superseded: `.github/workflows/release.yml` now builds the desktop app and the VS Code extension on one `vYYYY.NN` tag (see `docs/variants/how-to/build-from-source.md`). The tag pattern below is the original plan.
- Matrix build via `tauri-apps/tauri-action` on git tags `desktop-v*`:
  - `windows-latest` -> `.msi` & `.exe` (NSIS)
  - `macos-latest` -> `.dmg` (Apple silicon only; originally planned as universal)
  - `ubuntu-22.04` -> `.AppImage` & `.deb`
- Publishes a draft release. Updater artifacts and `latest.json` (`tauri-plugin-updater`) are produced only when `TAURI_SIGNING_PRIVATE_KEY` and `PULSE_UPDATER_PUBKEY` exist.

#### VS Code Extension (`apps/vscode`)

##### [NEW] `apps/vscode/package.json` & `apps/vscode/src/extension.ts`
- **Extension Host (Node.js)**:
  - Runs `PulseEngine` in the Extension Host using Node `fetch`, the SQLite driver chosen by the spike (one database per Local profile at `context.globalStorageUri/profiles/<id>/pulse.db`), `context.secrets` for GitLab PATs (keyed by profile), and `fs/promises` for YAML rules in `context.globalStorageUri/profiles/<id>/rules/`.
  - Only one window owns sync and writes at a time (lock in `globalStorageUri`); other windows read and refresh when the owner signals a change.
  - Remote Server profiles use `HttpTransport` with requests routed through the extension host.
  - **Commands**: `GitLab Pulse: Open Dashboard`, `GitLab Pulse: Sync Now`, `GitLab Pulse: Full Check`, `GitLab Pulse: Switch Profile`, `GitLab Pulse: Configure Connection`.
  - **Activity Bar TreeView (`gitlabPulse.issuesView`)**: grouped by *Assigned to Me*, *Priority 1 / Urgent*, and *Stale Issues*; clicking an item opens the dashboard Webview on that issue's drawer.
  - **Status Bar Item**: shows freshness (`$(pulse) Pulse · 4m ago` or `$(sync~spin) Pulse · Syncing 2/3`); clicking opens the dashboard or triggers sync.
  - **Git Integration (`vscode.git` API)**: *"Create branch"* action in the Issue Drawer (e.g., creates and checks out `126-showcase-images-mermaid-diagrams` from the current HEAD) and a *"Copy `#iid`"* button.
  - **Theme Integration**: tracks `vscode.window.activeColorTheme` (`light`/`dark`) and forwards changes to the Webview.
- **Webview Panel (`apps/vscode/src/webview.ts`)**:
  - Hosts the compiled `@gitlab-pulse/ui` bundle with a strict CSP (`script-src 'nonce-...'`, `img-src blob: data: https:`) and `retainContextWhenHidden: true`.
  - Bridges `PulseTransport` RPC calls and `blob` image/SVG upload transfers over `postMessage`.
- **Packaging**: bundled with `esbuild` + `vsce package` into a universal `.vsix` (no native binaries). Release workflow `.github/workflows/release.yml` (one `vYYYY.NN` tag for all variants) publishes to both the Visual Studio Marketplace and **Open VSX** (Cursor, Windsurf, and Antigravity install from Open VSX).

---

### Phase 5: Second Standalone Variant

Build whichever of desktop / VS Code was not built in Phase 4, reusing the driver conformance suite and transports.

---

## Documentation

Each phase updates the docs it invalidates, in the same change:
- **Phase 0**: `README.md` and `docs/spec/TSD_Layer1_DataAcqusitionService.md` (persisted full-sync timestamp, inclusive cursor, ETags), `docs/spec/TSD_Layer3_PresentationLayer.md` (freshness pill, sync status fields).
- **Phases 1-3**: rewrite `docs/architecture/ARCH_Master.md` and the `docs/spec/TSD_*.md` layer specs for the SQLite/TypeScript architecture, and replace the Python-specific parts of `AGENTS.md` (commands, `uv`, pandas vectorization and Pydantic rules) with their TypeScript equivalents. The architecture doc records the rationale for the major decisions: why TypeScript over keeping Python (one language shared by server, desktop, and extension hosts), why Tauri over Electron (smaller installers and memory footprint, at the cost of a Rust toolchain), why SQLite over Parquet (row-level upserts and transactional cursors instead of whole-file rewrites), and the per-host SQLite driver choice.
- **Phases 4-5**: user guides for installing and configuring each standalone variant in `docs/guidelines/`.

---

## Behavioral Parity

Requirement: for the hosted server, every feature below behaves the same after the rewrite as it does in the Python version today, unless a row says otherwise. "Same" means the same response schema, status codes, error bodies, and observable side effects. Every row names the test that proves it.

### HTTP API Inventory

| Endpoint | Current behavior to keep | Verified by |
|---|---|---|
| `GET /api/health` | Health response; new `version`/`api_version` fields are additive only | Contract suite |
| `GET /api/sync/status` | `SyncSchedulerStatus` fields; Phase 0 additions are additive only | Contract suite |
| `GET /api/dashboard` | `DashboardPayload` (contexts collapsed, palettes and stage metadata resolved) | Contract suite + golden parity |
| `GET /api/rules`, `GET /api/rules/{name}/text` | Rule set listing and raw YAML text | Contract suite |
| `POST /api/admin/rules`, `PUT /api/admin/rules/{name}`, `PUT /api/admin/rules/{name}/text`, `DELETE /api/admin/rules/{name}` | Admin-only create/update/delete, revision check with `409` on conflict, `.history` snapshot on every write | Contract suite |
| `GET /api/admin/rules/{name}/versions`, `GET /api/admin/rules/{name}/versions/{version_id}` | Version listing and restore source | Contract suite |
| `POST /api/admin/rules/{name}/preview` | `ImpactSummary` for an unsaved rule edit | Contract suite + golden parity |
| `GET /api/admin/status`, `POST /api/admin/login`, `POST /api/admin/logout` | `pulse_admin_session` cookie, constant-time password check, `401` on wrong password | Contract suite |
| `POST /api/admin/run/collector`, `POST /api/admin/run/processor` | Python runs these as separate subprocesses. The new engine has one sync+enrich pipeline, so both endpoints are kept for compatibility: `run/collector` triggers a delta sync followed by enrichment, `run/processor` re-runs enrichment on stored data without contacting GitLab. Both return `AdminJobResponse`. | Contract suite (schema), engine tests (semantics) |
| `POST /api/admin/clear-cache` | Clears the dashboard payload cache | Contract suite |
| `GET /api/gitlab/user` | Validates the `X-GitLab-Token` header against GitLab | Contract suite (mocked GitLab) |
| `GET /api/gitlab/projects/{id}/issues/{iid}` | Issue detail; user token, else `GITLAB_DEFAULT_USER_TOKEN`, else server token only for tracked projects, without internal notes and confidential issues | Contract suite (mocked GitLab) |
| `GET /api/gitlab/projects/{id}/labels` | Project labels | Contract suite (mocked GitLab) |
| `GET /api/gitlab/projects/{id}/uploads/{secret}/{filename}` | Upload proxy with magic-byte/SVG content-type sniffing | Contract suite with PNG, JPEG, GIF, WebP, SVG, and spoofed-extension fixtures |
| `POST /api/gitlab/projects/{id}/issues/{iid}/notes`, `PUT /api/gitlab/projects/{id}/issues/{iid}/labels` | Writes require a user token (header or default); `401` otherwise | Contract suite (mocked GitLab) |
| `POST /api/gitlab/projects/{id}/sync` | Single-project sync after a write | Contract suite (mocked GitLab) |
| `GET /`, `GET /{path}` | SPA fallback; unknown `/api/*` paths return `404` JSON, not the SPA | Contract suite |

The token messages (`"A personal GitLab access token is required for this action."` etc.) and the mapping of GitLab errors to status codes in `issues_api.py` are part of the contract.

### Configuration Inventory

| Variable | Current behavior to keep |
|---|---|
| `GITLAB_URL` | GitLab base URL, default `https://gitlab.com` |
| `GITLAB_TOKEN` | Server token for collection and read fallback |
| `GITLAB_DEFAULT_USER_TOKEN` | Optional server-side user token for drawer reads/writes |
| `PROJECT_IDS` | Projects to sync; falls back to previously synced projects, errors when neither exists |
| `ADMIN_PASSWORD` | Admin password, default `admin` (team-deployment guard added in Phase 3) |
| `HOST`, `PORT` | Bind address, defaults `127.0.0.1` and `8501` |
| `SYNC_INTERVAL_MINUTES` | Enables the in-app scheduler; unset, empty, or `<= 0` disables it |
| `FULL_SYNC_INTERVAL_HOURS` | Default 24. In the new engine this maps to the Tier 2 reconcile interval instead of a full re-download; the documented meaning changes and the README says so |
| `SEED_LOCAL_DATA` | Seeds synthetic data on first start when no data exists |

### Pipeline and UI Behavior

| Area | Current behavior to keep | Verified by |
|---|---|---|
| Collector output | Same issue, milestone, label, and hierarchy fields for the same GitLab responses | Collector parity tests: recorded GitLab REST/GraphQL fixtures fed to both the Python collector and `SmartSyncEngine`, comparing normalized Parquet rows with SQLite rows |
| Failure isolation | A failing project (e.g. `403`) is logged and skipped; a malformed rule file skips that team (architecture rule 7) | Engine tests |
| Rule resolution | `data/rules/` takes over from the shipped template as soon as it contains a `*.yaml`; `project_ids` scoping; rules without `project_ids` act as the global default | Golden parity |
| Enrichment & validation | Classification precedence, stages, closed-issue `Done` override, legacy migration, quality hints, metrics | Golden parity |
| URL contract | `view`, `summary`, `f_*` query parameters (architecture rule 9) | Existing Vitest tests, run against every transport |
| Filters, search, pagination, charts | Run client-side with unchanged interaction semantics | Existing Vitest tests |
| Drawer | Mermaid rendering, SVG/raster uploads, resizable width persisted, comments and label edits | Existing Vitest tests + manual staging-server check |
| Browser state | `pulse_theme`, `pulse_value_mode`, `pulse_gitlab_token` in `localStorage` keep their keys, so existing users keep their settings | Vitest |
| Demo mode | `IS_DEMO` static payload from the ported export tool | UI build in demo mode |

### Test Strategy for Parity
- **One contract suite, two servers (while Python existed; it now runs against `apps/server` only).** The HTTP contract tests are written once, against a base URL, and run against both the Python FastAPI server and `apps/server` in CI for the whole time both exist. A test that passes on Python and fails on the new server blocks the cutover. Responses are compared after the same normalization as the golden tests.
- **Transport conformance.** One suite runs the same operations through `HttpTransport` and `VsCodeBridgeTransport` (backed by the host-side handlers over `PulseEngine`) and asserts identical results and error shapes, so the UI behaves the same in every host.
- **Known differences are written down.** Any intentional difference is listed below and in the README; anything not listed is a regression.

### Known Differences from the Python Implementation
Historical: the Python implementation has been removed. The table records how the TypeScript implementation differs from it, which explains the golden fixtures and several API behaviors.

| Area | Python | TypeScript core / new server | Why |
|---|---|---|---|
| `FULL_SYNC_INTERVAL_HOURS` | Interval between full re-downloads | Interval between Tier 2 repair sweeps; a never-reconciled project is reconciled once even when the interval is disabled | Delta sync plus repair sweep replaces full syncs |
| Same-second cursor | `+1 s` offset skipped issues updated in the cursor's second (fixed in Phase 0 for Python too) | Inclusive cursor, idempotent upserts | Bug fix |
| Preflight precision | n/a | GraphQL `updatedAt` has second precision; an update in the cursor's own second is picked up by the next change or the repair sweep | GitLab API limit |
| Hierarchy fetch errors | Logged, page stored without hierarchy | HTTP/network errors fail the page (retried next run); GraphQL `errors` are treated as "no hierarchy" like Python | No full sync left to repair lost hierarchy |
| Child IDs | GraphQL child IIDs, including children in other projects | Derived from `parent_id` within the same project; cross-project children are not listed | Re-parenting would otherwise leave stale lists under delta sync |
| Project order in the payload | Filesystem glob order | Ascending project id | Deterministic |
| Rule file `project_ids` conflict | `RuleLoader` raises `ConfigurationConflictError`; the whole rule load fails and every project fails processing | Later file skipped with a `conflict` problem; the other files still apply. Preview still returns `409` with the same message. `GET /api/rules` lists the skipped file in `load_errors` with the same reason text on both servers (`Project <id> is claimed by both '<a>' and '<b>'. '<b>' has no effect until the conflict is resolved.`), so only the processing outcome differs | Architecture rule 7 |
| A second rule file with an empty `project_ids` | `RuleLoader` keeps the first file as the default and ignores the others without a message; `RuleStore` flags the others in `load_errors` | The loader skips it with an `unused_default` problem; `GET /api/rules` flags it in `load_errors` with the same text as Python | Same outcome; the reason is visible on both servers |
| Python-only regex syntax | Evaluated by `re` | Translated where safe; untranslatable patterns (e.g. `(?x)`, scoped flags, possessive quantifiers) never match and are reported as a problem on that pattern | JS `RegExp` cannot express them |
| Python-invalid regex accepted by JS | Never match (`re.error`) | A few constructs JS accepts (`\b*`, variable-width lookbehind) do match | Low impact; no working Python rule depends on them |
| `now` for metrics | Naive local `datetime.now()` labelled UTC | True UTC instant | Python is off by the host's UTC offset on non-UTC hosts |
| Timestamp precision | Microseconds | Milliseconds | JS `Date` |
| Seeded local project 404 | Skipped quietly | Skipped quietly when the project has stored issues | Same rule, SQLite-based check |
| Rule YAML error text | PyYAML / Pydantic wording | Same paths and prefixes; detail text from the `yaml` library | Different parsers |
| Rule import preview | n/a (new) | `POST /api/admin/rules/{name}/import/preview` on both servers | New feature |
| Admin job output | `run/collector` / `run/processor` return the subprocess stdout/stderr | `run/collector` returns a per-project sync summary in `stdout`; `run/processor` only drops the payload cache (enrichment runs on read) and returns a fixed sentence | No subprocesses in the new engine |
| `PROJECT_IDS` parsing | Empty entries raise at collector run time | Empty entries ignored; a malformed value stops the server at startup | Fail early |
| `.env` loading | python-dotenv, read after `HOST`/`PORT` were taken from the environment | `process.loadEnvFile()` (no `${VAR}` interpolation); `.env` `HOST`/`PORT` take effect | Node built-in |
| Admin password guard | Default `admin` accepted everywhere | Non-loopback `HOST` with an unset, empty or `admin` password refuses to start unless `PULSE_ALLOW_DEFAULT_ADMIN_PASSWORD=1` | Team deployments |
| Malformed request bodies | FastAPI 422 with coercion of compatible types | Same 422 envelope; values are not coerced and `msg` covers the common cases only | No Pydantic |
| Compression | GZip for every content type ≥ 1000 bytes | Brotli or gzip for text, JSON, JS and SVG ≥ 1000 bytes; event streams excluded | SSE must not be buffered |
| Static validators | Starlette ETag/Last-Modified | Different validator values; `304` supported | Implementation detail |
| CORS header | `Access-Control-Allow-Credentials` only on cross-origin responses | Sent on every response | Harmless |
| Sync events | n/a (new) | `GET /api/sync/events` (SSE) | New feature |
| Editing assignees, milestone and description from the issue panel | Read-only: no routes for these fields | `GET .../issues/{iid}/edit`, `GET .../projects/{id}/members`, `GET .../projects/{id}/milestones`, `POST .../projects/{id}/markdown`, `PUT .../issues/{iid}/assignees`, `PUT .../issues/{iid}/milestone`, `PUT .../issues/{iid}/description`; user token only, never the server token | New feature. The UI asks `.../edit` once an issue loads and hides the editors when it fails, so the Python server needs no change |
| Stale description edit | n/a | `PUT .../description` carries the `updated_at` the user loaded and answers `409` when GitLab's differs | GitLab has no conditional update; an edit between the check and the write is not detected |
| One label per scope | Labels are sent as chosen | Adding a scoped label (`scope::value`) also removes the issue's other labels of that scope in the same update, on every GitLab tier. Two labels of one scope in the same add list are refused with `422`. The read of the current labels and the update are two requests, so a concurrent same-scope change in GitLab between them can leave two labels (rare) | GitLab enforces it on paid tiers only; the Python server is unchanged |
| Health | `{"status":"ok"}` | Adds `version` and `api_version` | Remote profile version check |
| `sync_status.projects[].issue_count` | Number of issues fetched in the last collector run | Number of issues stored for the project (the last run's count is `last_delta_count` in the database) | The sync popover labels the column as the project's issue count |
| Upload file name `.` / `..` | `422 "Invalid upload filename."` | `404` (dot segments are normalized before routing) | Only raw HTTP clients can send these; no file access either way |
| Encoded traversal on SPA paths (`/%2e%2e/...`) | `404` | SPA `index.html` (`200`) | Normalized to a SPA route; no file outside the UI dist is served |

### Cutover Checklist
Python was to be removed only when all of these held. It was removed before the last item was done (see "[REMOVE] Python backend").
- [x] Contract suite passes against both servers with no skipped tests. (2026-11-29: `npm run test:contract` 318 passed, both targets ran; the remaining `itKnownDifference` markers correspond to rows in "Known Differences".)
- [x] Golden parity and collector parity suites pass. (2026-11-29: golden suites in `packages/core/tests/golden/**` green; collector parity covered by `packages/contract/tests/crossParity.test.ts` (removed with the Python implementation), which syncs both servers from the same mock GitLab and compares dashboards after a first and a second sync.)
- [x] Transport conformance suite passes. (2026-11-29: `packages/contract/tests/transportConformance.test.ts`, 104 tests over `HttpTransport`, the bridge to core local handlers, and the bridge to core remote handlers; Local-profile differences are asserted explicitly.)
- [x] All existing Vitest tests pass in the moved `packages/ui`. (2026-11-29: 310 passed.)
- [x] Every saved rule file in `data/rules/` on the staging server passes the regex translator check. (2026-11-29: fetched read-only from `https://pulse.example.com/api/rules` and `/api/rules/default/text`; the staging server has one rule set, `default`, which `loadRules` from `@gitlab-pulse/core` loads with 0 problems. It has no active `regex:` matchers; its 5 commented examples are the template examples already covered by `packages/core/tests/rules/regex.test.ts`.)
- [x] Ported seeder, local data manager, and demo export produce working data. (2026-11-29: `apps/server/tests/tools.*`; `SEED_LOCAL_DATA=true` start served 1000 issues locally and in the Node Docker image.)
- [ ] `apps/server` has run on the staging server for at least one week of normal use without regressions reported, including at least one Tier 2 reconcile.
- [x] Confidential-issue check done: confirm whether `/api/dashboard` currently includes confidential issues collected with the server token, and make the new server behave the same way (or document a deliberate change). Result: both servers include them, with the same behavior and no deliberate change. `packages/contract/tests/groups/public.ts` ("includes confidential issues collected with the server token") runs against the Python and the TypeScript server and asserts that `/api/dashboard` contains the confidential issue 99#9 collected with the server token (run on 2026-11-29 with `vitest -t "includes confidential issues"`: 2 passed, one per server). The drawer withholds the detail from server-token reads with `403 "Connect your GitLab account to view this confidential issue."` on both (`packages/contract/tests/groups/gitlabLive.ts`).
- [x] README, `AGENTS.md`, `ARCH_Master.md`, and the `TSD_*` specs are updated. (2026-11-29: ARCH_Master section 8, `TSD_Core_TypeScript.md`, `TSD_Server_Node.md`, `TSD_Hosts.md`, Layer specs, `TSD_Testing.md`.)
- [x] Live sync against a staging GitLab at `https://gitlab.example.com` (new engine vs Python collector, plus the first repair sweep). 2026-11-29, on the staging server after deploying the Node image: the first scheduled run synced projects 1, 2, 3 (747 issues, no project errors) and completed the first Tier 2 repair sweep (`last_full_sync_at` set, `last_success: true`). Compared with the Python server's last Parquet snapshot (taken seconds before the switch): all 747 Python issues are present (nothing deleted by the sweep), 4 further issues were created after the snapshot, and of the 723 issues unchanged since the snapshot 721 match on iid, project, title, state, type, parent, milestone, labels, created/closed dates. The 2 differences (ids 300 and 278) are stale rows in the Python data; GitLab's API returns exactly what the new server stores. Both are the same-second cursor bug fixed in Phase 0, which the old Python image on the staging server still had.

---

## Verification Plan

### Automated Tests
0. **Phase 0 (Python stack)**:
   - `uv run pytest` including the new scheduler persistence and same-second cursor regression tests; `uv run ruff check` / `uv run mypy` on touched files.
   - `cd frontend && npm test` with new `SyncFreshnessPill` / `SyncPopover` tests; `npm run build`.
1. **Core & Golden Parity Suite (`packages/core`)**:
   - `npm test -w @gitlab-pulse/core`
   - Golden parity tests comparing normalized Python `app/processor/` + `DashboardService` outputs against `@gitlab-pulse/core` on synthetic datasets (labels, title patterns, regex contexts, workflow stages, stale/cycle-time math, quality hints, YAML rule save/revision conflict/version restore, preview diffs).
   - Regex translator tests covering every `regex:` pattern in `packages/core/templates/rules/` and the local `data/rules/`, plus rejection of unsupported constructs.
   - `SqlDriver` conformance suite run against every driver (transaction atomicity, rollback, upsert, concurrent-writer behavior).
   - Smart Sync engine tests (mocked GitLab REST + GraphQL):
     - Tier 0 skips projects with unchanged `updatedAt` (0 issue calls) and chunks large project lists.
     - Tier 1 fetches only delta issues, does not lose an issue updated in the same second as the cursor, respects ETag `304` on labels/milestones, queries GraphQL hierarchy only for delta IIDs, and resumes cleanly after a simulated mid-page abort.
     - Re-parenting a child is reflected in both the old and new parent's derived child lists after a delta sync.
     - Tier 2 prunes deleted issue IDs without re-downloading issue bodies.
     - Persisted cursors survive engine restart without triggering a full sync.
2. **Shared UI Suite (`@gitlab-pulse/ui`)**:
   - `npm test -w @gitlab-pulse/ui` (all existing Vitest tests + tests for `ProfileSwitcher`, `OnboardingModal`, and `PulseTransport` adapters).
   - `npm run build -w @gitlab-pulse/ui` (`tsc --noEmit && vite build`).
3. **Server Integration Suite (`apps/server`)**:
   - Shared HTTP contract suite from [Behavioral Parity](#behavioral-parity), run against both the Python server and `apps/server`, plus `/api/sync/events` (new server only).
   - Collector parity and transport conformance suites.
   - Instance isolation tests: two Local profiles against two mocked GitLab instances with overlapping issue and project IDs keep separate data and rules; rule export/import round-trips a file and creates a `.history` snapshot; a Remote profile rejects a server with an unsupported `api_version`.
   - Ported tools: seeder and demo payload export produce a dataset the UI renders in `IS_DEMO` mode.
4. **VS Code Extension Packaging & Smoke Tests (`apps/vscode`)**:
   - `npm run build -w @gitlab-pulse/vscode && npx vsce package` (clean universal `.vsix`, driver persistence, single-writer lock with two simulated windows, RPC bridge tests).
5. **Desktop Build Check (`apps/desktop`)**:
   - `npm run build -w @gitlab-pulse/desktop` (frontend + TypeScript checks) and Tauri Rust build check (`cargo check` / `tauri build` in the CI matrix).

### Manual Verification
1. **Phase 0 on a local instance**: run a sync, restart the server, confirm the next scheduled run is incremental and the pill shows the correct age.
2. **Staging Server Deployment (Phase 3)**:
   - Deploy the `apps/server` Node image to your staging server.
   - Verify `https://pulse.example.com` matches the Python version, renders PNG/SVG/Mermaid showcase issues, shows the Freshness Pill, and offers PWA installation in Chrome/Edge. Record measured image size and boot time.
3. **Daily PC Shutdown / Offline Scenario (Desktop & VS Code)**:
   - Sync a project, close the app/VS Code, disconnect the network (or point at an unreachable URL), reopen: verify the board renders from `pulse.db` with an `Offline · Xm ago` pill. Record the measured time to first paint.
   - Reconnect, change 2 issues in GitLab, reopen/refocus: verify Tier 0 skips unchanged projects, Tier 1 updates only the 2 changed issues, and the pill updates to `Fresh · just now` without blocking interaction.
4. **VS Code Extension End-to-End**:
   - Install the generated `.vsix` via `code --install-extension`, test a Local Standalone profile against `https://gitlab.example.com` and a Remote Server profile against `https://pulse.example.com`, verify the TreeView, Status Bar age, Issue Drawer (PNG/SVG/Mermaid + comments), Git branch creation, and two open windows not corrupting `pulse.db`.
