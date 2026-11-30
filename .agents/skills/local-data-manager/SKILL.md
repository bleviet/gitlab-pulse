---
name: local-data-manager
description: Terminal workflow for detecting, inspecting, seeding, deleting, and rebuilding local synthetic project data for dashboard testing and validation.
---

# Local Data Manager

## Purpose

The Local Data Manager provides a fast local workflow for creating, validating, resetting, and removing synthetic project data used by the dashboard.

It is designed for development and testing scenarios where you want to work with realistic issue data without depending on live GitLab API responses.

## Use this skill when

Use this skill when you need to:

- inspect which local projects already exist
- see issue totals for each detected local project
- create or reseed synthetic project data
- simulate assignment coverage and realistic team sizes
- delete selected local projects or wipe all local seeded data
- rebuild analytics after local data changes
- run a full local reset and rebuild workflow

## Entry point

Start the Local Data Manager with:

```bash
uv run python tools/local_data_manager.py
```

This opens an interactive menu. The same actions are available as flags:

```bash
uv run python tools/local_data_manager.py --action list
uv run python tools/local_data_manager.py --action seed --project-ids 101,102,103 --count 1000 --inject-errors --seed 42
uv run python tools/local_data_manager.py --action delete --project-ids 101 --clear-analytics --clear-state
uv run python tools/local_data_manager.py --action delete-all
uv run python tools/local_data_manager.py --action process
uv run python tools/local_data_manager.py --action reset --project-ids 101,102,103 --count 1000
uv run python tools/seeder.py --count 1000 --inject-errors --seed 42
```

## TypeScript tools (`apps/server`)

The Python commands above operate on the Python server's Parquet data (`data/processed/`, `data/analytics/`). The TypeScript ports operate on `<DATA_DIR>/pulse.db` (default `data/pulse.db`), which is what `apps/server` reads. Until the Python backend is retired, use the commands that match the server you run. Run them from the repository root with Node 22; each command builds `packages/core` and `apps/server` first.

```bash
npm run data                                                   # interactive menu
npm run data -- --action list
npm run data -- --action seed --project-ids 101,102,103 --count 1000 --inject-errors --seed 42
npm run data -- --action delete --project-ids 101 --clear-state
npm run data -- --action delete-all
npm run data -- --action process
npm run data -- --action reset --project-ids 101,102,103 --count 1000
npm run seed -- --count 1000 --inject-errors --seed 42
npm run export-demo                                            # demo payload, after `npm run build:demo -w @gitlab-pulse/ui`
```

Flags match the Python tool (`--project-ids`, `--count`, `--inject-errors`, `--seed`, `--assignment-rate`, `--max-team-members`, `--dashboard-url-base`, `--data-path`, `--rules-path`, `--clear-analytics`, `--clear-state`). Differences: `npm run seed --output` is the data directory that holds `pulse.db`; there is no analytics layer, so `process` re-derives the dashboard and reports counts, and `--clear-state` resets the sync cursors in `pulse.db`. `SEED_LOCAL_DATA=true` makes `apps/server` seed 1000 issues with injected errors at startup when the database has no issues. See `apps/server/README.md` for details.
