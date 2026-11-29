# Master Architecture: GitLab Pulse

Version: 1.1  
Status: Current implementation reference  
Scope: End-to-end data flow from GitLab ingestion through local analytics and dashboard rendering.

## 1. Executive Summary

**GitLab Pulse** is a local-first analytics platform for GitLab issue data. It ingests issues from GitLab or synthetic local seed data, normalizes them into Parquet, enriches them with rules-based workflow and quality metadata, and serves them through a FastAPI API to a React/TypeScript single-page dashboard.

The architecture follows a layered data pipeline:

| Layer | Name | Path | Purpose |
| :---- | :---- | :---- | :---- |
| **Layer 0** | Raw | `data/raw/` | Audit copy of GitLab API issue payloads |
| **Layer 1** | Processed | `data/processed/` | Standardized technical mirror (`issues_*`, `milestones_*`, `labels_*`) |
| **Layer 2** | Analytics | `data/analytics/` | Enriched analytics dataset and quality hints |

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

### 3.3 Current quality model

Issues without matching contexts are handled in two ways:

- they remain in the main analytics dataset so reporting stays complete
- they also produce `MISSING_CONTEXT` quality hints so the assignment gap is visible

## 4. Layer 3: Presentation

**Role:** Serve Layer 2 analytics data via FastAPI (`app/dashboard/`) and render interactive views in a React/TypeScript SPA (`frontend/`).

### 4.1 Architecture rationale

We replaced Streamlit with a thin FastAPI backend and a React/TypeScript SPA so that filtering, fuzzy search, cross-chart selection, table/board paging, and sticky headers execute synchronously in browser memory without full-script reruns, iframe bridges, or polling intervals.

### 4.2 Active views

- **Overview workspace (`OverviewWorkspace`)**: single-viewport (`100vh`) workspace with a persistent Release Timeline rail, a `Charts` toggle (default ON; `?view=compact` when hidden), interactive SVG analytics cards (or `SummaryBar` quick-filter pills when charts are hidden), named filter chips, inline `Ctrl/Cmd+K` search, and the issue table/board.
- **Personal Appearance picker (`ThemePicker`)**: top-bar popover available to every user without authentication (including demo mode) to switch Dark/Light mode and per-user UI + chart themes (`Bahonavi Pulse`, `Catppuccin`, `Dracula`, `GitHub`, `Nord`, `Tokyo Night`, `Gruvbox`), stored in browser `localStorage`.
- **Direct Rule Edit Mode (`EditModeBar` + `RulePopover`)**: password-gated Lock/Unlock toggle in the top bar that places contextual `Edit` buttons directly on rule-backed panels (`Open Mix`, `Workflow State`, `Issue Quality Signals`, `ScopeBar`, and Board toolbar) plus a slim edit bar for `Impact`, `Contexts`, `Projects`, direct `YAML` editing, `Rule colours`, and `Earlier versions`.
- **Admin Operations modal**: password-gated cookie session for triggering the Layer 1 collector, Layer 2 processor, and server cache invalidation.

The legacy experimental Custom View layout builder has been removed.

### 4.3 Caching

`DashboardService` caches the prepared `DashboardPayload` in memory keyed on the modification timestamps (`st_mtime_ns`) of `issues_valid.parquet`, `labels_*.parquet`, `sync_state.json`, and the active rule files, and supports explicit invalidation after admin runs.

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
- **Uploads go through a proxy.** Images in GitLab descriptions and comments are upload URLs on the GitLab origin. A browser requests them cross-site from the Pulse origin without GitLab credentials, so they do not load for private projects. `GET /api/gitlab/projects/{id}/uploads/{secret}/{filename}` fetches them with the same read-token rule as the other reads (GitLab's project uploads API, GitLab 17.4 or later) and the browser shows them as object URLs; on failure the image falls back to the direct GitLab URL. The response is served from the Pulse origin, where the user's token is kept in `localStorage`, so only raster image types are passed through (`image/svg+xml`, HTML and anything else get `415`), with `nosniff` and a `sandbox` CSP, so no active content is ever served from that origin.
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
