# How-to Guides: Developing, Extending, and Running Layer 3

Task-focused recipes for working with the FastAPI + React/TypeScript dashboard.

## Run the Built Dashboard Locally

1. Ensure `packages/ui/dist/` has been built:
   ```bash
   npm ci && npm run build:ui
   ```
2. Start the FastAPI server (defaults to `127.0.0.1:8501`):
   ```bash
   uv run python -m app.dashboard
   ```
   Optional flags:
   ```bash
   uv run python -m app.dashboard --host 0.0.0.0 --port 8501
   ```

## Run the Hot-Reload Development Loop

Use two terminals so API and UI changes reload independently:

1. Terminal 1 — FastAPI with auto-reload on `:8501`:
   ```bash
   uv run python -m app.dashboard --reload
   ```
2. Terminal 2 — Vite dev server on `:5173` (proxies `/api/*` to `:8501`):
   ```bash
   npm run dev:ui
   ```
3. Open `http://127.0.0.1:5173`. Rebuild `packages/ui/dist/` with `npm run build` before serving directly from `:8501`.

## Run All Tests, Linters, and Type Checks

Backend (from repository root):
```bash
uv run pytest
uv run ruff check app/dashboard/ tests/test_dashboard_api.py tests/test_dashboard_service.py tests/test_local_data_tools.py tests/test_validator.py
uv run mypy app/dashboard/
```

Frontend (from the repository root):
```bash
npm run typecheck -w @gitlab-pulse/ui
npm test -w @gitlab-pulse/ui
npm run build:ui
```

## Expose a New Parquet Column in the API and UI

1. Verify Layer 2 emits the column in `data/analytics/issues_valid.parquet`.
2. Add the typed field to `IssueItem` in `app/dashboard/schemas.py`.
3. Extract and pass the column in `DashboardService._build_payload()` inside `app/dashboard/service.py` using `_col_list(unique_df, "<column_name>")`.
4. Add the matching property to `IssueItem` in `packages/ui/src/lib/types.ts`.
5. Render or sort on the field in `packages/ui/src/components/IssueTable.tsx` or `IssueBoard.tsx`.
6. Add coverage in `tests/test_dashboard_service.py` and rebuild `packages/ui/dist/`.

## Add a New Filter Facet and URL Parameter

1. Add the field to `IssueFacets` in `packages/ui/src/lib/types.ts`.
2. Register the key in `FACET_KEYS`, validate it inside `cleanFacets()`, apply the filter predicate in `applyFacets()`, and emit a chip label in `buildFacetChips()` inside `packages/ui/src/lib/facets.ts`.
3. Trigger updates via `onChangeFacets` (in `IssuePanel.tsx`) or `onSetChartFilter` (in `OverviewWorkspace.tsx`).
4. Add unit tests in `packages/ui/src/lib/__tests__/facets.test.ts` verifying filtering, URL serialization (`f_<key>`), and malformed-value rejection.

## Override Semantic Data Colors via YAML Rules

While unlocked in rule edit mode, click the inline colour dot on any Type, Priority, or Impact row, open **More -> Rule colours** (default rule set only), or click **YAML** to edit the YAML directly. By hand on disk:

1. Edit or create a team YAML file in the active rules directory: `data/rules/` once it contains rule files (after the first save from the dashboard), otherwise `app/config/rules/` (see `app/config/rules/default.yaml` for the schema).
2. Add hex overrides under `colors.light` and `colors.dark` for keys such as `p1`, `p2`, `p3`, `bug`, `feature`, `ms_on_track`, or `ms_overdue`.
3. Reload the dashboard (or click `Clear Cache & Reload` in Admin Operations); `DashboardService` detects the YAML `st_mtime_ns` change automatically.

## Run Pipeline Steps via Admin Operations

1. Click **Ops** (or **Admin**) in the top-right navigation bar.
2. Enter `ADMIN_PASSWORD` (default `admin`).
3. Click **Run Collector (L1)** or **Run Processor (L2)**. On exit code `0`, the backend clears the `DashboardService` cache and the SPA reloads `/api/dashboard` automatically.

## Build and Run With Docker

```bash
cp .env.example .env
docker compose up --build
```

`Dockerfile.python` is the Python image (the default `Dockerfile` runs the Node server, see the README). Its multi-stage build builds `packages/ui/dist/` in `node:22-slim`, copies it into the `python:3.11-slim` runtime image, seeds synthetic data when `SEED_LOCAL_DATA=true` and `data/processed/` is empty, and starts Uvicorn on port `8501`.
