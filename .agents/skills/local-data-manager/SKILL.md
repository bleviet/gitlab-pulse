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
- re-derive the dashboard after local data changes
- run a full local reset and rebuild workflow

## Entry point

The tools operate on `<DATA_DIR>/insights.db` (default `data/insights.db`), which is what `apps/server` reads. Run them from the repository root with Node 22; each command builds `packages/core` and `apps/server` first.

```bash
npm run data                                                   # interactive menu
```

The same actions are available as flags:

```bash
npm run data -- --action list
npm run data -- --action seed --project-ids 101,102,103 --count 1000 --inject-errors --seed 42
npm run data -- --action delete --project-ids 101 --clear-state
npm run data -- --action delete-all
npm run data -- --action process
npm run data -- --action reset --project-ids 101,102,103 --count 1000
npm run seed -- --count 1000 --inject-errors --seed 42
npm run export-demo                                            # demo payload, after `npm run build:demo -w @insights-for-gitlab/ui`
```

Flags: `--project-ids`, `--count`, `--inject-errors`, `--stress` (many labels, long descriptions and titles for performance tests), `--seed`, `--assignment-rate`, `--max-team-members`, `--dashboard-url-base`, `--data-path`, `--rules-path`, `--clear-analytics`, `--clear-state`, `--include-synced`, `--force`. `npm run seed -- --output <dir>` is the data directory that holds `insights.db`; there is no analytics layer, so `process` re-derives the dashboard and reports counts, and `--clear-state` resets the sync cursors in `insights.db`. Synced projects are protected unless `--force` is passed. `SEED_LOCAL_DATA=true` makes `apps/server` seed 1000 issues with injected errors at startup when the database has no issues. See `apps/server/README.md` for details.
