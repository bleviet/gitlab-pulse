# @insights-for-gitlab/contract

The HTTP contract suite for `apps/server`: one set of tests that pins status
codes, response shapes, error envelopes and messages, and behavior of the public
API, with the server syncing from a mock GitLab. It is the regression gate for
the HTTP API that the UI and the host variants depend on (see "HTTP API
Inventory" in `docs/plan/unified-multi-variant.md`).

The package is private and is not part of `npm test`, because it starts real
server processes.

## Running

```bash
npm ci
npm run test:contract        # builds core and server, then runs vitest here
```

To skip the build, run `npm run contract -w @insights-for-gitlab/contract`. A single
file works with `npx vitest run tests/contract.test.ts` from this directory.

The server suites skip themselves with a visible message instead of failing when
`apps/server/dist/index.js` does not exist (run
`npm run build -w @insights-for-gitlab/server`). A skipped suite is not a pass.

## What runs

| File | Purpose |
|---|---|
| `tests/contract.test.ts` | One group per HTTP inventory row. Status codes, JSON shape (key sets and types), error envelopes and messages, admin cookie flow, rule create/update/text/import/preview/versions/delete with `409` on a stale revision, live GitLab endpoints with and without `X-GitLab-Token`, the tracked-project server-token fallback, confidential and internal-note filtering, upload content-type sniffing, SPA fallback versus `/api` 404, the configuration variables (`GITLAB_DEFAULT_USER_TOKEN`, `GITLAB_TOKEN`, `PROJECT_IDS`, `SYNC_INTERVAL_MINUTES`, `FULL_SYNC_INTERVAL_HOURS`, `ADMIN_PASSWORD`), `/api/sync/events`, and the issue editors (edit state, members, milestones, Markdown preview, assignee, milestone and description writes). |
| `tests/secondSync.test.ts` | Changes issues in the mock GitLab and syncs again: the dashboard reflects the changes, the hierarchy survives the delta sync, and a sync without changes leaves the payload unchanged. |
| `tests/transportConformance.test.ts` | Runs every `InsightsTransport` method through `HttpTransport` against `apps/server`, through `VsCodeBridgeTransport` over an in-memory loopback to core's local handlers, and through the same bridge to core's remote handlers (forwarding to a second `apps/server`). Results and `ApiError` status, message, and problems must be equal. Core, server, and UI run from source. See "Transport conformance". |
| `tests/mockGitLab.test.ts` | Checks the mock's own GitLab semantics. |

Each server keeps its files in a fresh temporary directory (`mkdtemp` under the
OS temp dir, passed as `DATA_DIR`). The repository `data/` is never read or
written. Server processes run in their own process group and are killed on test
teardown and on process exit.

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
  POST; labels and milestones with `ETag` and `If-None-Match`; uploads; `/user`; the lists of
  the open merge requests of a project (`/projects/{id}/merge_requests`, newest update first, with
  `references`, `author`, `assignees` and `reviewers`) and the issues one relates to
  (`.../merge_requests/{iid}/related_issues`); the to-dos (`/todos`, and
  `POST /todos/{id}/mark_as_done`, which needs the `api` scope).
  List responses carry `X-Page`, `X-Per-Page`, `X-Total`, `X-Total-Pages`,
  `X-Next-Page`, `X-Prev-Page` and `Link`.
- GraphQL: the work item hierarchy query, the aliased pre-flight query, the ID
  sweep query, and the issue detail query of the drawer.
- Tokens: `Authorization: Bearer` and `PRIVATE-TOKEN` are accepted. Tokens are
  `server-token`, `user-token` (alice), `other-user-token` and
  `default-user-token`. The mock logs every request with its token, so tests can
  assert which token a server used.
- Helpers for tests: `updateIssue`, `deleteIssue`, `tick`, `requests`.

All timestamps are `anchor - N days - 12 hours`, so day-granular metrics
(`age_days`, `days_in_stage`, staleness) are stable as long as a run takes less
than 12 hours. The server runs with `TZ=UTC`.

## Loading the initial data

`ServerHandle.syncFromGitLab()` logs in as admin and calls
`POST /api/admin/run/collector`, which runs the whole pipeline.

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
(`local`, with a reason). The suite fails when a `InsightsTransport` method has no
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

- The default `ADMIN_PASSWORD` (`admin`) and the refusal to start with it:
  every instance is started with an explicit password.
- `SEED_LOCAL_DATA`: startup seeding is covered by the server's own tests.
- Deleted issues: `MockGitLab.deleteIssue` exists, but pruning is the reconcile
  step of the engine and is covered by the engine tests.
