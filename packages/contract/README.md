# @gitlab-pulse/contract

The HTTP contract suite for the Python/FastAPI server and `apps/server`. It is
the cutover gate described in `docs/plan/unified-multi-variant.md`
("Behavioral Parity" and "Cutover Checklist"): one set of tests, run against
both servers, which both sync from the same mock GitLab.

The package is private and is not part of `npm test`, because it needs `uv` and
the Python environment.

## Running

```bash
uv sync                      # Python environment used by the Python target
npm ci
npm run test:contract        # builds core and server, then runs vitest here
```

To skip the build, run `npm run contract -w @gitlab-pulse/contract`. A single
file works with `npx vitest run tests/contract.test.ts` from this directory.

Each target skips itself with a visible message instead of failing when it
cannot run:

- Python: `uv` is not on `PATH`. The server starts with
  `uv run --no-sync --project <repo> python src/pythonServer.py`.
- TypeScript: `apps/server/dist/index.js` does not exist (run
  `npm run build -w @gitlab-pulse/server`).

The cutover checklist requires "no skipped tests", so a skipped target counts as
not passed.

## What runs

| File | Purpose |
|---|---|
| `tests/contract.test.ts` | `describe.each(["python", "ts"])`: one group per HTTP inventory row. Status codes, JSON shape (key sets and types), error envelopes and messages, admin cookie flow, rule create/update/text/import/preview/versions/delete with `409` on a stale revision, live GitLab endpoints with and without `X-GitLab-Token`, the tracked-project server-token fallback, confidential and internal-note filtering, upload content-type sniffing, SPA fallback versus `/api` 404, and the configuration variables (`GITLAB_DEFAULT_USER_TOKEN`, `GITLAB_TOKEN`, `PROJECT_IDS`, `SYNC_INTERVAL_MINUTES`, `FULL_SYNC_INTERVAL_HOURS`, `ADMIN_PASSWORD`). `/api/sync/events` and the issue editors (edit state, members, milestones, Markdown preview, assignee, milestone and description writes) are checked on the TypeScript server only; on the Python server the same routes must answer `404` or `405`. |
| `tests/crossParity.test.ts` | Starts both servers on one mock GitLab and compares responses after the golden normalization: `/api/dashboard`, `/api/rules`, rule text and revisions, issue detail, labels, uploads, error envelopes, preview `ImpactSummary`, and the second-sync scenario (change issues in GitLab, sync both, dashboards must reflect the change and still match). |
| `tests/transportConformance.test.ts` | Not a server comparison: runs every `PulseTransport` method through `HttpTransport` against `apps/server`, through `VsCodeBridgeTransport` over an in-memory loopback to core's local handlers, and through the same bridge to core's remote handlers (forwarding to a second `apps/server`). Results and `ApiError` status, message, and problems must be equal. Needs neither `uv` nor the built server (core, server, and UI run from source). See "Transport conformance". |
| `tests/mockGitLab.test.ts` | Checks the mock's own GitLab semantics. |

Both servers keep every file in a fresh temporary directory (`mkdtemp` under the
OS temp dir): the Python target runs with that directory as its working
directory (`data/` inside it, plus a symlink to the repository's `app/` so the
admin job paths resolve), the TypeScript target gets `DATA_DIR`. The repository
`data/` is never read or written. Server processes run in their own process
group and are killed on test teardown and on process exit.

## The mock GitLab

`src/mockGitLab.ts` is a real `node:http` server on a random localhost port,
backed by the dataset in `src/dataset.ts`:

- Projects 99 (`acme/web`, 14 issues, pages of 5) and 101 (`acme/api`, 12
  issues) are tracked. Project 103 is private and untracked; 104 always
  answers 403, 105 always 500.
- Labels with colours (project 99 and 101 both define `type::bug`, with
  different colours), milestones (active and closed), assignees, work item
  hierarchy (parent and children), a confidential issue, internal and system
  notes, a note list marked as truncated, and PNG, JPEG, GIF, WebP and SVG
  uploads including spoofed file names.
- REST: project GET, issues with `updated_after` (inclusive), `order_by`/`sort`,
  `per_page`/`page`, `iids[]`, `state`; single issue GET and PUT; notes GET and
  POST; labels and milestones with `ETag` and `If-None-Match`; uploads; `/user`.
  List responses carry `X-Page`, `X-Per-Page`, `X-Total`, `X-Total-Pages`,
  `X-Next-Page`, `X-Prev-Page` and `Link`.
- GraphQL: the work item hierarchy query (Python's and the TypeScript client's
  shape), the aliased pre-flight query, the ID sweep query, and the issue detail
  query of the drawer.
- Tokens: `Authorization: Bearer` and `PRIVATE-TOKEN` are accepted. Tokens are
  `server-token`, `user-token` (alice), `other-user-token` and
  `default-user-token`. The mock logs every request with its token, so tests can
  assert which token a server used.
- Helpers for tests: `updateIssue`, `deleteIssue`, `tick`, `requests`.

All timestamps are `anchor - N days - 12 hours`, so day-granular metrics
(`age_days`, `days_in_stage`, staleness) are the same for both servers as long as
a run takes less than 12 hours. The Python processes run with `TZ=UTC`, because
the Python processor takes naive local time as "now".

## Loading the initial data

`ServerHandle.syncFromGitLab()` logs in as admin and calls
`POST /api/admin/run/collector`; for Python it then calls
`POST /api/admin/run/processor`, since Python has two jobs where the TypeScript
engine has one pipeline.

## Known differences

Differences found so far are recorded here and marked in the tests with
`itKnownDifference` (`src/known.ts`) or `it.fails`: the test passes while the
difference exists and turns red when it is fixed, so the marker must then be
removed. Anything not listed is a regression. All are on the TypeScript side.

| Area | Python | TypeScript | Test |
|---|---|---|---|
| `sync_status.projects[].issue_count` after a delta sync | Number of issues fetched in the last run (`update_project(issue_count=len(issues))`) | Issues stored for the project. The sync popover shows this number per project. | `crossParity.test.ts`, "issue_count is equal after a delta sync". Second-sync comparisons ignore this one field. |
| Upload file names `.`, `..`, `%2E%2E` | `422 "Invalid upload filename."` | `404 "API endpoint not found"`: URL normalization resolves the dot segments before routing. Browsers normalize them as well, so only raw clients can hit this. | `contract.test.ts`, "answers the file name ... with 422" |
| Traversal path `/%2e%2e/%2e%2e/etc/passwd` | `404` | `200` with the SPA `index.html`; no file outside the UI directory is served. The other encoded traversal paths give `404` on both. | `contract.test.ts`, "answers traversal paths with 404" |

## Transport conformance

`tests/transportConformance.test.ts` checks that the UI sees the same behavior
whichever way it reaches the data. Each of the three targets (`http`, `local`,
`remote`) has its own mock GitLab built from one fixed anchor, its own engine,
SQLite file, and rule directory, and the engines share one fixed clock. The cases
run in one fixed order against all three, so write cases leave them in the same
state and `generated_at`, sync times, and rule-history ids are equal without
scrubbing; only the mock's URL and the data directory are replaced. A case lists
the method, the inputs, the outcome it must have (a success or a status and
message), and, where Local intentionally differs, what Local does instead
(`local`, with a reason). The suite fails when a `PulseTransport` method has no
case, or has no success case or no error case (except the methods listed in
`NO_ERROR_PATH`).

Intentional differences, each asserted explicitly rather than skipped:

- A Local profile is always admin authenticated: `fetchAdminStatus`,
  `adminLogin`, and `adminLogout` answer `{authenticated: true}`, and admin calls
  never answer 401.
- A Local profile has no server token: GitLab reads that the server answers with
  its token (tracked projects, no user token) answer 401 in Local, and
  `server_write_enabled` is always `true`.
- `HttpTransport` has no `subscribeHostEvents`; the bridge transports do.
- Not asserted because it is an ordering detail: the Remote handlers check names
  and ids before sending, so a malformed name gets its 422 before the server's
  401 for an anonymous caller.

## Not covered here

- The default `ADMIN_PASSWORD` (`admin`) and the Phase 3 refusal to start with
  it: every instance is started with an explicit password.
- `SEED_LOCAL_DATA`: the Python seeder lives in `scripts/docker-entrypoint.sh`,
  outside the server.
- Deleted issues: `MockGitLab.deleteIssue` exists, but pruning is the Tier 2
  reconcile of the TypeScript engine and a full sync in Python, which are
  different mechanisms and are covered by the engine tests.
