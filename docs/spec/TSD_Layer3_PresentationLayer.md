# Technical Specification: Layer 3 - Presentation Layer (FastAPI + React/TypeScript)

**Version:** 3.0  
**Status:** Implemented

## 1. Overview

Layer 3 provides a fast, client-reactive presentation architecture split into two cleanly bounded parts:

- **Backend API (`app/dashboard/`)**: A thin FastAPI server that reads Layer 2 Parquet datasets, collapses context rows, resolves YAML theme palettes and stage metadata, and exposes compressed JSON endpoints plus static SPA serving.
- **Frontend SPA (`packages/ui/`)**: A React + TypeScript application bundled with Vite that performs filtering, fuzzy search, chart aggregation, table/board paging, and SVG chart rendering directly in browser memory.

The legacy Streamlit UI, Plotly wrapper layer, and experimental Custom View builder have been removed.

The same HTTP API is also implemented by the TypeScript server `apps/server` (`TSD_Server_Node.md`), which serves this SPA from SQLite data, and the SPA runs unchanged inside the VS Code extension and the desktop app through the host seam (`TSD_Hosts.md`). Both servers are checked by one contract suite (`packages/contract`) until the Python backend is retired. Everything below describes the Python server unless noted.

## 2. Backend Architecture (`app/dashboard/`)

| Module | Responsibility |
|---|---|
| `schemas.py` | Frozen Pydantic v2 DTOs (`IssueItem`, `DashboardPayload`, `AdminJobResponse`, etc.) |
| `data_loader.py` | Parquet readers (`issues_valid.parquet`, `data_quality.parquet`, `labels_*.parquet`), the `processing_errors.json` reader and the `sync_state.json` loader |
| `utils.py` | Assignee/label normalization, quality signals and hints, hierarchy DFS sort |
| `palettes.py` | Theme-aware light/dark semantic color maps merged with YAML rule overrides. The overrides and the leading stage order come from the default rule set, identified by its empty `project_ids` list (falling back to `team: default`), because the team name is editable |
| `service.py` | `DashboardService` with mtime-keyed payload caching and thread-safe invalidation |
| `admin.py` | Cookie-authenticated `/api/admin/*` endpoints running Layer 1/2 pipeline scripts; `AdminSessions` token store shared with the rules router |
| `issues_api.py` | `/api/gitlab/*` endpoints for the issue drawer: live issue details, project labels, comments, label changes, and a single-project sync. Reads use the user's token or the server token; writes require the user's token |
| `gitlab_client.py` | `GitLabIssueClient` (`httpx`, GraphQL for issue details, REST for the user, labels, notes and label updates) and `GitLabApiError` |
| `rules_api.py` | Rule editor endpoints: converts between `DomainRule` and the list-based API model, validates, saves through `RuleStore`, and re-runs the processor |
| `server.py` | FastAPI app factory with GZip compression, CORS for Vite dev, and SPA fallback serving |
| `__main__.py` | Uvicorn CLI entry point (`uv run python -m app.dashboard`, default port `8501`) |

### 2.1 HTTP API Surface

- `GET /api/health` -> `{"status": "ok"}`
- `GET /api/sync/status` -> `SyncSchedulerStatus` (`enabled`, `interval_minutes`, `full_sync_interval_hours`, `running`, `last_started_at`, `last_finished_at`, `last_success`, `last_full_sync_at`, `next_run_at`). `last_full_sync_at` is read from `sync_state.json`, so it survives a restart. The TypeScript server adds `version` and `api_version` to `/api/health` and `GET /api/sync/events` (`TSD_Server_Node.md`).
- `GET /api/dashboard` -> `DashboardPayload` (issues with collapsed `contexts`, `filter_options`, `label_styles`, `stages`, `palettes`, `sync_status`, `version`, `generated_at`, `processing_errors`). `processing_errors` is a list of `{project_id, message}`, one per project the processor dropped in its last run (read from `data/analytics/processing_errors.json`; empty when none). The message starts with `The rules of team '<team>' could not be applied:`. The UI shows it in a banner and on the project row of the sync popover (`Not shown: <message>`). Each issue carries `quality_signals` and `quality_hints`. Besides the built-in hygiene hints for open issues (`UNASSIGNED_OWNER`, `MISSING_MILESTONE`, `MIXED_CLASSIFICATION`), they include the validator findings in `SURFACED_FINDING_CODES` (`MISSING_LABEL`, `MISSING_FIELD`, `ORPHAN_TASK`, `EXCEEDS_CYCLE_TIME`, `MISSING_CONTEXT`), read from `data_quality.parquet` and shown whatever the issue state; the hint is the finding's `error_message`, once per distinct message. `CONFLICTING_LABELS` is left out because `MIXED_CLASSIFICATION` already covers it. `sync_status` keeps the display strings `status` and `last_sync` and adds `last_sync_at` (latest project sync time), `last_full_sync_at`, and `projects` (per project: `project_id`, `last_updated_at`, `last_sync_at`, `issue_count`, `last_error`, sorted by `project_id`), all read from `sync_state.json`
- `GET /api/admin/status` -> `{"authenticated": bool}`
- `POST /api/admin/login` -> verifies `ADMIN_PASSWORD` and sets an `HttpOnly`, `SameSite=lax` cookie (`pulse_admin_session`)
- `POST /api/admin/logout` -> revokes session token and clears cookie
- `POST /api/admin/run/collector` -> executes `app/collector/orchestrator.py` and invalidates payload cache on success
- `POST /api/admin/run/processor` -> executes `app/processor/main.py` and invalidates payload cache on success
- `POST /api/admin/clear-cache` -> clears the cached payload
- `GET /api/rules` -> `RuleSetsResponse` (every rule set with its `revision`, files that failed to load or have no effect, as `load_errors` (file name to reason), the name of the effective default rule set in `default_name`, and whether the rules come from the `template` or the `user` directory). No authentication; rules contain no secrets.
- `PUT /api/admin/rules/{name}` -> validates and saves one existing rule set, runs `app/processor/main.py`, and invalidates the payload cache. `401` without an admin session, `404` for an unknown rule set, `409` when the submitted `revision` is stale, `422` with `{"message", "problems": [{"path", "message"}]}` when validation fails. A `200` response carries the saved rule set and the processor job result; `job.success` is `false` when the rules were saved but processing failed.
- `POST /api/admin/rules/{name}/preview` -> `{problems, impact}` for a draft of one existing rule set. Runs the same validation as a save; when the draft has problems, `impact` is `null`. Otherwise `impact` is the Layer 2 `ImpactSummary` (before/after issue counts, per-pattern match counts, labels no rule uses). Writes nothing, does not take the pipeline lock, and runs in a worker thread. Previews run one at a time under their own lock, and a preview whose client has already disconnected is skipped, so requests superseded by further typing do not queue up CPU work in the thread pool that also starts the processor. `401` without an admin session, `404` for an unknown rule set, `409` when the saved rule files claim the same project twice.
- `POST /api/admin/rules` -> creates a rule set from `{rule}`; the server derives the file name from the team name. Validated against every existing rule set, so a project that already belongs to another rule set or a second default is rejected with `422`. Runs the processor like a save.
- `DELETE /api/admin/rules/{name}?revision=...` -> archives and removes a rule set and runs the processor. The effective default rule set cannot be deleted (`422`), because projects without their own rule set would lose their rules, and neither can the last remaining rule set, because an empty `data/rules/` would hand control back to the shipped template without telling anyone.
- `GET /api/admin/rules/{name}/versions` and `GET /api/admin/rules/{name}/versions/{id}` -> earlier versions of a rule set (history copies and the shipped template) and the content of one. There is no restore endpoint; the UI saves a loaded version through `PUT`.
- `GET /api/rules/{name}/text` -> `{path, text, revision}`: the stored YAML file of one rule set and the revision of that text. The revision is returned even when the file cannot be parsed, so the UI can open and save a broken file (`PUT /api/admin/rules/{name}/text`). No authentication, like `GET /api/rules`.
- `POST /api/admin/rules/{name}/import` with `{text}` -> creates or replaces a rule set from YAML text (rule import from another instance). The name must be a safe file stem (`422` otherwise); the text goes through the same parse and validation as a text save (`422`), a replaced file is archived to `.history/`, then the processor runs. Returns the same body as a save. `401` without an admin session.
- `POST /api/admin/rules/{name}/import/preview` with `{text}` -> `{problems, impact}` like `/preview`, for a rule set that may not exist yet (`409` when the saved rule files claim the same project twice). Writes nothing.
- `PUT /api/admin/rules/{name}/text` -> parses and validates raw `{revision, text}` YAML (`422` on syntax, schema, or rule problems; `409` on stale revision; `401` without admin session), writes it via `RuleStore.write_text()` preserving comments and formatting, runs `app/processor/main.py`, and invalidates the payload cache.

#### GitLab issue endpoints (`/api/gitlab/*`)

The user's personal access token arrives in the `X-GitLab-Token` request header. It is used for that request only and is never logged or stored. The GitLab base URL is `GITLAB_URL` (default `https://gitlab.com`) and the server token is `GITLAB_TOKEN`, both read at request time.

- Read endpoints use the user token when the header is present and non-empty. Otherwise they use the server token, but only for projects Pulse tracks (`issues_<project_id>.parquet` exists in the processed directory); for other projects the response is `401 "A personal GitLab access token is required for this project."`, and with no server token it is `401 "No GitLab token available."`. Internal notes are included, and confidential issues are served, only when the user token is used; a confidential issue read with the server token returns `403 "Connect your GitLab account to view this confidential issue."`.
- Write endpoints (and `GET /api/gitlab/user`) require the header: `401 "A personal GitLab access token is required for this action."` otherwise. The server token is never used for writes.
- GitLab `401`, `403` and `404` responses are passed through with a short message (`"GitLab rejected the access token."`, `"GitLab denied this action for your account."`, `"Not found in GitLab."`); any other failure, including network errors and GraphQL `errors`, becomes `502 "GitLab request failed."`.

- `GET /api/gitlab/user` -> `GitLabUser` of the token's owner; used to validate a token.
- `GET /api/gitlab/projects/{project_id}/issues/{iid}` -> `IssueDetailResponse` (description HTML, author, assignees, labels with colors, milestone, timestamps, the newest 100 notes sorted oldest first, `notes_truncated` when earlier notes exist). One GraphQL request.
- `GET /api/gitlab/projects/{project_id}/labels` -> `list[IssueLabel]`, including group labels; follows GitLab's `X-Next-Page` pagination.
- `GET /api/gitlab/projects/{project_id}/uploads/{secret}/{filename}` -> the bytes of a project upload, read with the read-token rule (`GET /api/v4/projects/{id}/uploads/{secret}/{filename}`, GitLab 17.4 or later). `secret` must be 32 lowercase hex characters (`422` otherwise). Only `image/png`, `image/jpeg`, `image/gif`, `image/webp`, `image/avif`, `image/bmp` and `image/svg+xml` are served; the type comes from the upstream header or, for generic types (`application/octet-stream`, or `text/plain` for `.svg`), from magic bytes or the SVG root element (a `.svg` name is required for SVG). Anything else, including HTML, returns `415 "Only image uploads can be shown in GitLab Pulse."`. The response carries the resolved media type, `X-Content-Type-Options: nosniff`, `Content-Security-Policy: sandbox; default-src 'none'` and `Cache-Control: private, max-age=300`, plus `Content-Disposition: attachment` for SVG. The restrictions exist because the response comes from the Pulse origin, where the user's token is stored.
- `POST /api/gitlab/projects/{project_id}/issues/{iid}/notes` with `{body}` (non-blank, else `422`) -> adds the comment and returns the refreshed `IssueDetailResponse`.
- `PUT /api/gitlab/projects/{project_id}/issues/{iid}/labels` with `{add, remove}` (at least one entry, else `422`) -> updates labels and returns the refreshed `IssueDetailResponse`.
- `POST /api/gitlab/projects/{project_id}/sync` -> `404 "Project is not tracked by GitLab Pulse."` unless `issues_{project_id}.parquet` exists; then checks that the user token can read the project (`GET /api/v4/projects/{id}`, GitLab `401`/`403`/`404` are passed through), runs the collector with `--project-ids {project_id}` and then, only if that succeeded, the processor, both through `run_pipeline_step` (pipeline lock, cache cleared). Returns `{"success": bool}`.

`GET /api/rules` also returns `palette_defaults` (the built-in light and dark colours from `palettes.py`), so the colours editor shows the effective colour and can reset an override without keeping a second copy of the brand palette in the frontend.

Problems on `project_ids` and on `colors` are reported only when that part of the rule set changed in the request. Both can be wrong in hand-written files without being editable on the screen the user is on (colours are edited only in the default rule set), and an unrelated edit must not be blocked by them.

The rule API represents `classification` as ordered lists (`[{name, values: [{name, labels, title}]}]`) rather than the nested mapping used in YAML. Order decides which value wins and how priorities rank, and JavaScript re-orders object keys that look like integers (a priority named `1`), so a mapping cannot carry the order to the browser reliably.

Two checks live in `rules_api.py` rather than in `validate_rule_set()`. Duplicate classification category or value names are detected on the list form before conversion, because the mapping would silently collapse them. Project conflicts between rule sets are reported only when the submitted `project_ids` differ from the stored ones, so a conflict that already exists in hand-written files does not block edits to other fields.

Pipeline runs triggered through the admin endpoints and through a rule save are serialised with one lock so two processor runs cannot write the analytics files at the same time.

## 3. Frontend Architecture (`packages/ui/src/`)

| Area | Modules |
|---|---|
| `styles/` | Self-hosted fonts (`fonts.css`), dark/light CSS variables and per-user `[data-color-theme]` palettes (`tokens.css`), layout and component styles (`global.css`) |
| `lib/` | Pure TypeScript domain logic (`types.ts`, `colors.ts`, `uiThemes.ts`, `search.ts`, `scopeSearch.ts`, `facets.ts`, `summary.ts`, `timeline.ts`, `board.ts`, `analytics.ts`, `api.ts`), plus the rule editor helpers (`rulePatterns.ts`, `labelInventory.ts`, `projectInventory.ts`, `ruleDraft.ts`, `ruleImpact.ts`, `ruleColors.ts`, `ruleSuggestions.ts`, `ruleLoadErrors.ts`, `setupNudge.ts`) |
| `components/charts/` | Responsive SVG charts (`ReleaseTimeline`, `PriorityDonut`, `QualitySignalsChart`, `UnscheduledMilestonesChart`, `DailyVelocityChart`, `WorkflowStateRow`) |
| `components/` | `TopBar`, `ThemePicker`, `ScopeBar`, `OverviewWorkspace`, `SummaryBar`, `IssueSearchInput`, `IssuePanel`, `IssueTable`, `IssueBoard`, `IssueDrawer`, `AdminModal`, `ProcessingErrorBanner` (lists the projects in `processing_errors` below the top bar) |
| `components/settings/` | `useRuleEditor` (Lock/Unlock edit mode state), `EditModeBar` (slim edit bar; lists every entry of `load_errors`, with an **Edit YAML** button for files that cannot be read), `BrokenFileEditor` (the YAML editor for such a file, saved against the revision from `GET /api/rules/{name}/text`), `RulePopover` & `RuleEditorPopover` (anchored panel popovers), `MatcherInput` (label picker + inline `/regex/`), `InlineColorDot`, `ClassificationEditor`, `StagesEditor`, `ContextsEditor`, `QualityEditor`, `ProjectsEditor`, `ColorsEditor`, `HistoryPanel`, `TextView` (direct YAML editor), `NewRuleSetDialog` |

### 3.1 Rationale for Client-Side Filtering & SVG Charts

Because GitLab Pulse typically operates on thousands of issues per workspace, shipping the collapsed issue payload once (~100 KB gzipped) lets every summary pill click, chart slice selection, search keystroke, column sort, and page switch complete in a few milliseconds on the client without network round-trips or server re-execution.

### 3.2 Issue drawer

`IssueDrawer` (`packages/ui/src/components/IssueDrawer.tsx`) is a non-modal right-side panel (`min(560px, 100vw)`). From `1280px` the main content reserves its width; below that it overlays. Its open state is the URL parameter `issue=<issue id>` (a positive integer; other values are ignored). Opening an issue pushes a history entry so Back closes the drawer; every other URL update replaces the current entry. The issue is looked up in the unfiltered payload, so a shared link works regardless of filters, and when the id is not in the loaded payload the drawer is not rendered and the parameter is dropped from the URL.

The Pulse section is rendered from the `IssueItem` without a request. The GitLab section calls `GET /api/gitlab/projects/{project_id}/issues/{iid}` and sanitizes the returned HTML with DOMPurify (`lib/gitlabHtml.ts`): lazy `data-src` images get their real `src`, relative links and images are resolved against the issue's `web_url` (so `#anchor` links stay on the issue page), inline `style` attributes are removed, and links open in a new tab with `rel="noopener noreferrer"`. The token is kept in `localStorage` under `pulse_gitlab_token` (`lib/gitlabToken.ts`); a stored token is validated once with `GET /api/gitlab/user` and cleared on `401`. After a successful comment or label change the drawer calls `POST /api/gitlab/projects/{project_id}/sync` in the background and reloads the dashboard payload when it succeeds. In demo mode only the header and the Pulse section are rendered and nothing is fetched.

Once the detail has loaded, the Pulse section collapses to a compact strip under the header (stage, `{n}d in stage`, `{n}d old`, stale marker, quality hints, parent and child links); the milestone title and due date appear in the GitLab facts. While loading, on error, and in demo mode the full Pulse fact list is shown instead. Rendered GitLab HTML goes through one component (`GitLabHtml`): `sanitizeGitLabHtml` rewrites same-origin upload images (`.../uploads/<32 hex>/<file>`, recognised by `parseUploadPath`) to `data-upload-*` attributes without `src`, and the component fetches each through `fetchIssueUpload` (the upload endpoint above, with `X-GitLab-Token`), sets the image to an object URL, falls back to the direct GitLab URL on failure, and revokes the object URLs on cleanup. The wrapping link still points at GitLab.

### 3.3 Demo mode

`npm run build:demo` runs Vite with `--mode demo`, `--base /gitlab-pulse/demo/` and `--outDir dist-demo`. `IS_DEMO` (`packages/ui/src/lib/api.ts`, `import.meta.env.MODE === "demo"`) changes the following:

- `fetchDashboard()` reads `${import.meta.env.BASE_URL}demo-data/dashboard.json` instead of `/api/dashboard`.
- `App` does not call `fetchAdminStatus` and does not render `AdminModal`, `EditModeBar`, or `RuleEditorPopover`.
- `TopBar` hides the refresh/sync button, the Edit lock button, and the Ops/admin button, keeps `ThemePicker` available for every demo visitor, and shows a "Demo · synthetic data" chip linking to the README quick start.
- Public assets use the Vite base: the logo path uses `BASE_URL`, and Vite rewrites the favicon links in `index.html` and the font URLs in `fonts.css`.

The normal build (base `/`) is unaffected. The snapshot is produced by `tools/export_demo_payload.py`.

### 3.4 PWA (hosted build only)

The hosted build ships `public/manifest.webmanifest` (name "GitLab Pulse", `display: standalone`, dark `tokens.css` colours `#050811`, icons from `public/static/`) and an app-shell service worker (`src/sw.ts`). `vite.config.ts` builds `sw.ts` as its own entry to `dist/sw.js` and the `pulsePwa` plugin writes the precache list (`index.html`, the files `index.html` loads, the manifest, PNG/SVG icons, the woff2 font) and a content-hash version into it, so `sw.js` changes with every build. `src/lib/swCache.ts` holds the routing and cache-naming rules: navigations are network-first with the cached `index.html` as fallback, `assets/` and `static/` are cache-first, `/api/*` is never handled, and caches named `pulse-shell-<version>` from older builds are deleted on activate. `src/lib/registerSw.ts` registers it only in production mode, outside demo mode and the VS Code webview, over HTTPS or on `localhost`. The demo and VS Code builds drop the manifest link from `index.html`.
