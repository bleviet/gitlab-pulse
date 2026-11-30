# @gitlab-pulse/server

Node 22 + [Hono](https://hono.dev) HTTP server that exposes the GitLab Pulse
API from `@gitlab-pulse/core`'s `PulseEngine`. It replaces the FastAPI server in
`app/dashboard/` with the same paths, request bodies, response shapes, status
codes, and error messages, plus two additions (`GET /api/sync/events`,
`POST /api/admin/rules/{name}/import`). See
`docs/plan/unified-multi-variant.md` (Behavioral Parity) for the contract.

## Run

From the repository root, with Node 22 (see `.nvmrc`):

```bash
npm install
npm run start:server      # builds core + server, then runs apps/server/dist/index.js
npm run dev:server        # same, with tsc --watch and node --watch
```

The server loads a `.env` file from the working directory if there is one
(variables already in the environment win, like python-dotenv). Node's parser
differs from python-dotenv: there is no `${VAR}` interpolation, and a `.env`
file now also sets `HOST` and `PORT` (the Python CLI read those from the
environment only, because `load_dotenv()` ran after its argument parsing).

It logs one line with the bound URL. On SIGINT/SIGTERM it stops the scheduler,
ends event streams, stops accepting connections, waits up to 10 s for requests
in flight and up to 30 s for a running sync, and only then closes the database.
A second signal exits at once.

## Configuration

| Variable | Default | Meaning |
|---|---|---|
| `GITLAB_URL` | `https://gitlab.com` | GitLab base URL |
| `GITLAB_TOKEN` | none | Server token for sync and for reads of tracked projects |
| `GITLAB_DEFAULT_USER_TOKEN` | none | Server-side user token for drawer reads and writes |
| `PROJECT_IDS` | none | Comma-separated project IDs; falls back to projects that already synced |
| `ADMIN_PASSWORD` | `admin` | Admin password |
| `HOST`, `PORT` | `127.0.0.1`, `8501` | Bind address |
| `SYNC_INTERVAL_MINUTES` | unset | Enables the scheduler; unset, empty, or `<= 0` disables it; a non-number stops startup |
| `FULL_SYNC_INTERVAL_HOURS` | `24` | Hours between full checks of each project (Tier 2, see differences); `<= 0` runs a full check only for a project that never had one, or when forced |
| `DATA_DIR` | `data` | Database at `<DATA_DIR>/pulse.db`, rules at `<DATA_DIR>/rules` |
| `PULSE_RULES_TEMPLATE` | `app/config/rules` of the repository | Template rules used until the rules directory has a `*.yaml` |
| `PULSE_UI_DIST` | `packages/ui/dist` of the repository | Built SPA |
| `PULSE_ALLOW_DEFAULT_ADMIN_PASSWORD` | unset | `1` allows the default password on a non-loopback `HOST` |

Team-deployment guard: if `HOST` is not a loopback address (`127.x`, `::1`,
`localhost`) and `ADMIN_PASSWORD` is unset, empty, or `admin`, the server
refuses to start unless `PULSE_ALLOW_DEFAULT_ADMIN_PASSWORD=1`.

`SEED_LOCAL_DATA=true` seeds `--count 1000 --inject-errors` synthetic issues
(projects 101, 102, 103) at startup, before the server listens
(`scripts/docker-entrypoint.sh` does the same for the Python server). It is
skipped, with the reason logged, when `pulse.db` has a project or an issue,
when `<DATA_DIR>/processed/issues_*.parquet` exists (a Python deployment that
has not been migrated), or when `GITLAB_TOKEN` or `PROJECT_IDS` is set.

## Data tools

Ports of `tools/seeder.py`, `tools/local_data_manager.py`, and
`tools/export_demo_payload.py`. They work on `<data dir>/pulse.db` (the data
dir is `DATA_DIR`, default `data`) instead of Parquet files. From the
repository root, with Node 22; each command builds core and server first.

```bash
npm run seed -- --count 1000 --inject-errors --seed 42       # seed synthetic issues
npm run data                                                  # interactive menu
npm run data -- --action list                                 # detect projects
npm run data -- --action seed --project-ids 101,102 --count 500 --seed 7
npm run data -- --action delete --project-ids 101 --clear-state
npm run data -- --action process                              # derive and count valid / quality issues
npm run data -- --action reset --project-ids 101,102 --count 500
npm run data -- --action delete-all --include-synced          # also delete GitLab-synced projects
npm run data -- --action seed --project-ids 7 --force         # replace a synced project
npm run build:demo -w @gitlab-pulse/ui && npm run export-demo   # static demo payload, see below
```

`npm run seed` options (same as `seeder.py`): `--count`, `--projects` (default
`101,102,103`), `--inject-errors`, `--seed`, `--assignment-rate`,
`--max-team-members`, `--dashboard-url-base`, `--force`. `--output` is the data directory
that holds `pulse.db` (default `DATA_DIR` or `data`), not a Parquet directory.

`npm run data` takes `--action menu|list|seed|delete|delete-all|process|reset`
and the flags of `local_data_manager.py`: `--project-ids`, the seed options
above, `--data-path` (default `DATA_DIR` or `data`), `--rules-path` (default
`<data dir>/rules`, falling back to `app/config/rules`), `--clear-analytics`,
`--clear-state`, `--include-synced`, and `--force`. Like the Python tool, the command-line actions do not ask
for confirmation; only the interactive menu prompts (including "Also clear ...?"
for delete-all). Equivalent binaries are declared in `package.json`
(`pulse-seed`, `pulse-data`, `pulse-export-demo`).

How it differs from the Python tools:

- Seeded issues have `id == iid`, and `parent_id` is the parent's iid. Seeding
  a project replaces that project's rows; new IDs start above every issue of
  other projects, so seeding never overwrites them.
- Each seeded project gets a `projects` row (`path_with_namespace`
  `local/project-<id>`, cursor and sync times set to the seeding time), so the
  freshness UI shows a recent sync. The `list` output has a `source` column
  (`local` or `gitlab`); like the Python tool it lists every project with
  issues, synced ones included.
- Synced projects are protected. A project counts as synced when its
  `projects` row has a path other than `local/project-<id>`, or when it has
  issues but no `projects` row. `seed` and `reset` refuse to touch one and exit
  with an error unless `--force` is passed (`npm run seed` takes `--force`
  too); `reset` deletes the project first, so `--force` there discards the
  synced issues. `delete-all` removes seeded projects only; add
  `--include-synced` to delete every project with issues. `delete` acts on the
  `--project-ids` you name and needs neither flag. In the interactive menu,
  seed, reset, and delete-all ask for confirmation instead of taking flags.
- There is no analytics layer to clear. `process` re-derives the dashboard from
  the stored issues and prints the issue count and how many carry quality
  signals; `--clear-analytics` only prints a note. `--clear-state` resets the
  sync cursors (`last_issue_updated_at`, `last_sync_at`, `last_reconciled_at`,
  ETags, `last_error`) of the remaining projects, so the next sync starts over.
- Seeded issues carry no activity notes: the schema stores none. Text comes
  from small built-in word lists instead of Faker, so the content differs from
  the Python output; `--seed` makes the output reproducible for a given time.

`npm run export-demo` seeds 1000 issues (`--seed 42`, `--inject-errors`) into a
temporary database, builds the dashboard payload with the template rules in
`app/config/rules`, and writes it to `packages/ui/dist-demo/demo-data/dashboard.json`
(override with `--output`; `--count`, `--projects`, `--seed`,
`--dashboard-url-base` are available). Run `npm run build:demo -w @gitlab-pulse/ui`
first, because the Vite build empties `packages/ui/dist-demo/`. The file is
generated and gitignored.

## Layout

- `src/index.ts`: startup (engine, scheduler, listen, shutdown).
- `src/app.ts`: `createApp(engine, config)`, the Hono app; testable with
  `app.request(...)`.
- `src/config.ts`: environment parsing and the startup guard.
- `src/admin.ts`, `src/rules.ts`, `src/issues.ts`: the route groups of
  `admin.py`, `rules_api.py`, `issues_api.py`.
- `src/pipeline.ts`: admin jobs and the lock that serializes them.
- `src/static.ts`, `src/compress.ts`: SPA serving, gzip/brotli.
- `src/tools/`: `seed.ts`, `data.ts`, `exportDemo.ts` (the data tools),
  `seedIfEmpty.ts` (`SEED_LOCAL_DATA`).
- `src/validation.ts`, `src/ruleBody.ts`: FastAPI-style 422 validation and the
  `RuleSetBody` conversion.

## Differences from the FastAPI server

Everything not listed here is meant to behave identically.

Intentional:

- `GET /api/health` adds `version` and `api_version` (`"1"`).
- `GET /api/sync/events` (SSE, new): `event: <started|progress|finished>` with
  the engine event as JSON, a `: heartbeat` comment every 15 s.
- `POST /api/admin/rules/{name}/import` and
  `POST /api/admin/rules/{name}/import/preview` follow `RuleStore.importRuleSet`.
- `POST /api/gitlab/projects/{id}/sync` runs `engine.sync({ projectIds: [id] })`,
  which never reconciles.
- `run/collector` runs a sync (Tier 0/1, plus Tier 2 when due) instead of a
  subprocess. `AdminJobResponse` fields: `success: true`, `returncode: 0`, a
  per-project summary in `stdout`; a thrown error (for example no token or no
  projects) gives `success: false`, `returncode: 1`, the message in `stderr`.
  Like the Python collector, a project that fails does not fail the job.
- `run/processor` and every rule write re-derive the dashboard (cache drop);
  nothing is processed on disk, so `stdout` is a fixed sentence.
- `PROJECT_IDS`: empty entries are ignored, and a malformed value (`1,abc`)
  stops the server at startup. Python only failed when the collector ran.
- `FULL_SYNC_INTERVAL_HOURS` is the Tier 2 reconcile interval, not a full
  re-download; `last_full_sync_at` is the oldest per-project reconcile time.
- Validation errors of malformed request bodies use FastAPI's
  `{"detail": [{type, loc, msg, input}]}` shape, but values are not coerced
  (a string where an int is expected is rejected) and `msg` texts cover only
  the common cases.
- The password compare hashes both sides with SHA-256 before
  `timingSafeEqual`, so non-ASCII passwords work (Python's `compare_digest`
  raises on them).
- Datetimes in `/api/sync/status` have millisecond precision (`toISOString()`);
  Pydantic emits six fractional digits. Covered by the plan's "Timestamp
  precision" row.
- Static files get a weak validator pair (`ETag`, `Last-Modified`) like
  Starlette's, with different tag values. Responses ≥ 1000 bytes of text, JSON,
  JavaScript, or SVG are compressed with brotli (quality 4) or gzip; Starlette
  gzips every type.
- `Access-Control-Allow-Credentials: true` is sent on all responses, not only
  cross-origin ones.
- A JSON syntax error in a body is `json_invalid` with `loc: ["body", 0]` when
  V8 does not report the position (Python always gives it), and `ctx.error` has
  V8's wording.

Same as FastAPI, on purpose:

- A body is parsed as JSON only for `application/json` and `application/*+json`
  (FastAPI's `strict_content_type`; a request without a Content-Type is not
  parsed either). Anything else, such as the `text/plain` and
  `application/x-www-form-urlencoded` a cross-site HTML form can send, fails
  validation with 422 `model_attributes_type`, so such a form cannot post notes
  or labels as `GITLAB_DEFAULT_USER_TOKEN`. `POST /api/gitlab/projects/{id}/sync`
  has no body to validate; as in Python, with `GITLAB_DEFAULT_USER_TOKEN` set,
  any caller can trigger a sync.
- A wrong method on a path that exists is `405 {"detail": "Method Not Allowed"}`
  with an `Allow` header. When the UI is built, the SPA catch-all is a GET
  route, so any non-GET to an unknown path is 405 as well.
- Colour problems of a draft are exempt only when they equal the saved rule
  set's own colours (and nothing for a file that exists but cannot be loaded).
  Only `POST /api/admin/rules` (create) also accepts colours equal to any stored
  rule set. `import` and `import/preview` agree.

## Tests

```bash
npm test -w @gitlab-pulse/server
```

Tests call `app.request(...)` on an engine with an in-memory database, temporary
rule directories, and a mocked `fetch`; nothing listens on a port. `vitest` and
`tsc` resolve `@gitlab-pulse/core` to its sources, so no build is needed first.
