# Technical Specification: Hosted Server (Node + Hono)

**Status:** Implemented  
**Scope:** `apps/server` (`@gitlab-pulse/server`): endpoints, configuration, SSE, admin, static serving and PWA, data tools. Details are in `apps/server/README.md`; rationale is in `docs/architecture/ARCH_Master.md`, sections 8.4 to 8.11.

## 1. Goal and structure

The server exposes the HTTP API (`TSD_Layer3_PresentationLayer.md`, section 2), which keeps the paths, request bodies, response shapes, status codes, and error messages of the earlier FastAPI server, on top of `PulseEngine` (`TSD_Core_TypeScript.md`). It is a thin shell: it holds no business logic and keeps no data outside `<DATA_DIR>`.

| File | Responsibility |
| :---- | :---- |
| `src/index.ts` | Startup: config, engine, scheduler, `serve`, graceful shutdown |
| `src/app.ts` | `createApp(engine, config)`, the Hono app; testable with `app.request(...)` |
| `src/config.ts`, `src/dotenv.ts` | Environment parsing, `.env` loading, startup guard |
| `src/admin.ts` | `/api/admin/*` session routes, `AdminSessions` |
| `src/rules.ts`, `src/ruleBody.ts` | Rule endpoints; the `RuleSetBody` conversion shared with core |
| `src/issues.ts` | `/api/gitlab/*` drawer endpoints |
| `src/pipeline.ts` | Admin jobs and the lock that serializes them |
| `src/static.ts`, `src/compress.ts` | SPA serving, gzip/brotli |
| `src/validation.ts`, `src/errors.ts`, `src/methods.ts` | 422 bodies, error envelope, 405 with `Allow` |
| `src/tools/` | Data tools (section 7) |

## 2. Endpoints

The contract suite (`packages/contract`) pins the API. Additions over the earlier FastAPI server are marked.

| Endpoint | Behavior |
| :---- | :---- |
| `GET /api/health` | `{"status":"ok","version","api_version"}` (**added**: `version`, `api_version`, currently `"1"`) |
| `GET /api/sync/status` | `SyncSchedulerStatus` |
| `GET /api/sync/events` | **New.** SSE, see section 4 |
| `GET /api/dashboard` | `DashboardPayload` |
| `GET /api/rules`, `GET /api/rules/{name}/text` | Rule sets and raw YAML; no authentication |
| `POST /api/admin/rules`, `PUT /api/admin/rules/{name}`, `PUT /api/admin/rules/{name}/text`, `DELETE /api/admin/rules/{name}` | Admin only; `409` on a stale revision; a `.history` snapshot on every write |
| `POST /api/admin/rules/{name}/preview` | `ImpactSummary` for a draft |
| `POST /api/admin/rules/{name}/import`, `.../import/preview` | **Added.** Create or replace a rule set from YAML text; the preview returns the `ImpactSummary` |
| `GET /api/admin/rules/{name}/versions`, `.../versions/{id}` | Earlier versions |
| `GET /api/admin/status`, `POST /api/admin/login`, `POST /api/admin/logout` | `pulse_admin_session` cookie |
| `POST /api/admin/run/collector`, `POST /api/admin/run/processor`, `POST /api/admin/clear-cache` | Section 5 |
| `GET /api/gitlab/user` | Validates `X-GitLab-Token` |
| `GET /api/gitlab/projects/{id}/issues/{iid}`, `.../labels`, `.../uploads/{secret}/{filename}` | Live reads (section 6) |
| `POST /api/gitlab/projects/{id}/issues/{iid}/notes`, `PUT .../labels` | Writes; need a user token. Labels are sent as given; GitLab decides how several labels of one scope are handled |
| `GET .../issues/{iid}/notes?before=` | Live read: the page of notes before a cursor (section 6) |
| `POST .../issues/{iid}/discussions/{discussion_id}/notes`, `PUT .../issues/{iid}/notes/{note_id}`, `DELETE .../issues/{iid}/notes/{note_id}` | Reply to a thread, edit and delete a note; need a user token (section 6) |
| `GET /api/gitlab/projects/{id}/issues/{iid}/edit`, `GET .../projects/{id}/members?query=`, `GET .../projects/{id}/milestones`, `POST .../projects/{id}/markdown`, `PUT .../issues/{iid}/assignees`, `PUT .../issues/{iid}/milestone`, `PUT .../issues/{iid}/description` | **New, TypeScript server only.** Issue editors, section 6; need a user token |
| `POST /api/gitlab/projects/{id}/sync` | `engine.sync({projectIds: [id]})`; never reconciles |
| `GET /`, `GET /*` | SPA fallback. Unknown `/api/*` is `404` JSON, a wrong method on a known path is `405` with `Allow` |

Errors use `{"detail": ...}`. Validation errors of request bodies use the `[{type, loc, msg, input}]` shape but are not coerced: a string where an integer is expected is rejected, and `msg` covers the common cases only. A body is parsed as JSON only for `application/json` and `application/*+json`, so a cross-site HTML form cannot post as `GITLAB_DEFAULT_USER_TOKEN`. CORS allows `http://localhost:5173` and `http://127.0.0.1:5173` (Vite dev) with credentials.

## 3. Configuration inventory

| Variable | Default | Meaning |
| :---- | :---- | :---- |
| `GITLAB_URL` | `https://gitlab.com` | GitLab base URL |
| `GITLAB_TOKEN` | none | Server token for sync and for reads of tracked projects |
| `GITLAB_DEFAULT_USER_TOKEN` | none | Server-side user token for drawer reads and writes |
| `PROJECT_IDS` | none | Comma-separated project IDs; falls back to projects that already synced. Empty entries are ignored; a malformed value stops startup |
| `ADMIN_PASSWORD` | `admin` | Admin password |
| `HOST`, `PORT` | `127.0.0.1`, `8501` | Bind address |
| `SYNC_INTERVAL_MINUTES` | unset | Enables the scheduler; unset, empty, or `<= 0` disables it; a non-number stops startup |
| `FULL_SYNC_INTERVAL_HOURS` | `24` | Tier 2 reconcile interval, not a full re-download; `<= 0` reconciles only when never reconciled or forced |
| `DATA_DIR` | `data` | `pulse.db` at `<DATA_DIR>/pulse.db`, rules at `<DATA_DIR>/rules` |
| `PULSE_RULES_TEMPLATE` | `packages/core/templates/rules` | Template rules, used until the rules directory has a `*.yaml` |
| `PULSE_UI_DIST` | `packages/ui/dist` | Built SPA |
| `PULSE_ALLOW_DEFAULT_ADMIN_PASSWORD` | unset | `1` allows the default password on a non-loopback `HOST` |
| `SEED_LOCAL_DATA` | unset | `true` seeds 1000 synthetic issues (projects 101 to 103) before listening, unless `pulse.db` has data, `data/processed/issues_*.parquet` (left by a deployment from before the TypeScript server) exists, or `GITLAB_TOKEN` or `PROJECT_IDS` is set |

A `.env` file in the working directory is loaded with `process.loadEnvFile()` (variables already in the environment win; no `${VAR}` interpolation; `HOST` and `PORT` from `.env` take effect). Startup guard: if `HOST` is not loopback and `ADMIN_PASSWORD` is unset, empty, or `admin`, the server refuses to start unless `PULSE_ALLOW_DEFAULT_ADMIN_PASSWORD=1`.

On SIGINT or SIGTERM the server stops the scheduler, ends event streams, stops accepting connections, waits up to 10 s for requests and up to 30 s for a running sync, then closes the database. A second signal exits immediately.

## 4. Server-sent events

`GET /api/sync/events` streams `engine.subscribe(...)` as `event: <started|progress|finished>` with the engine event as JSON `data`, a `: connected` comment on open, and a `: heartbeat` comment every 15 s. Headers: `Content-Type: text/event-stream`, `Cache-Control: no-cache`, `X-Accel-Buffering: no`. Event streams are excluded from compression so they are not buffered, and are closed at shutdown through an abort signal.

## 5. Admin

- **Session.** `POST /api/admin/login` compares SHA-256 digests of both passwords with `timingSafeEqual` (so non-ASCII passwords work and lengths do not leak) and sets the `pulse_admin_session` cookie. Admin routes answer `401 "Admin authentication required."` without a valid session. Sessions are in memory.
- **`run/collector`** runs a sync (Tier 0 and 1, plus Tier 2 when due) instead of a subprocess. The `AdminJobResponse` has `success: true`, `returncode: 0` and a per-project summary in `stdout`; a thrown error (no token, no projects) gives `success: false`, `returncode: 1` and the message in `stderr`. A project that fails does not fail the job.
- **`run/processor`** and every rule write only drop the payload cache, because enrichment runs on read. `stdout` is a fixed sentence.
- The collector job, the processor step (also run after each rule write), and the per-project sync run under one lock (`PipelineJobs`).

## 6. GitLab drawer endpoints

Same rules as `TSD_Layer3_PresentationLayer.md`: reads use the user token (`X-GitLab-Token`, else `GITLAB_DEFAULT_USER_TOKEN`), else the server token for tracked projects only; writes and `GET /api/gitlab/user` need a user token. Internal notes and confidential issues are served only with a user token; a confidential issue read with the server token is `403 "Connect your GitLab account to view this confidential issue."`. The issue detail carries `server_write_enabled` (true when `GITLAB_DEFAULT_USER_TOKEN` is set).

**Issue editors.** All sixteen routes need a user token and never use the server token (`401` otherwise). Reads: `.../edit` returns `{description, updated_at, assignees: [{id, ...}], milestone_id, due_date, weight, weight_available}` from `GET /api/v4/projects/{id}/issues/{iid}` (raw Markdown, normalized `updated_at`; `weight_available` is true only when the REST issue has a `weight` key, which GitLab Free omits, and the UI then hides the weight row); `.../members?query=` searches `GET /projects/{id}/members/all` (inherited members included) and keeps `state: active`, three pages of 100 at most; `.../milestones` lists `GET /projects/{id}/milestones` with `include_ancestors=true` only (GitLab rejects it together with the older `include_parent_milestones`; instances before 16.7 list project milestones only) for `state=active` and `state=closed`, active first by due date, each with `from_group`; `POST .../markdown` with `{text}` renders through `POST /api/v4/markdown` with `gfm: true` and the project's full path and returns `{html}`. Writes use `PUT /api/v4/projects/{id}/issues/{iid}` and return the refreshed `IssueDetailResponse` like the label write: `{assignee_ids}` (distinct positive ids, at most 100, empty list unassigns; GitLab Free keeps only the first, so the UI sends newly ticked people first, and the refreshed detail shows what it kept), `{milestone_id}` (positive id, or `null` sent to GitLab as `0` to clear), `PUT .../state` with `{state_event: "close" | "reopen"}` (sent as `state_event`), `PUT .../due-date` with `{due_date}` (a real `YYYY-MM-DD` date, or `null` sent to GitLab as `due_date: null` to clear; other strings, including `""`, are `422`), `PUT .../title` with `{title}` (trimmed, 1 to 255 characters, otherwise `422`; sent to GitLab as `title`), `PUT .../weight` with `{weight}` (integer of 0 or more, or `null` to clear; GitLab Free ignores it), `{description, updated_at}` (at most 1,048,576 characters).

**Field conflict checks.** The assignees, milestone, due date, weight and title writes take an optional second value, the one the editor started from: `expected_assignee_ids` (same rules as `assignee_ids`), `expected_milestone_id` (positive id or `null`), `expected_due_date` (a real date or `null`), `expected_weight` (integer of 0 or more, or `null`) and `expected_title` (trimmed, 1 to 255 characters). The key is optional, because API clients written before it exist: when it is absent nothing is checked and the write is last-write-wins as before. When it is present the route validates it like the new value (`422`), reads the issue with one `GET /api/v4/projects/{id}/issues/{iid}`, compares only that field and writes only on a match. Assignees are compared as a set of ids, the milestone by id, a missing `weight` key counts as `null`, and the title as GitLab stores it. A mismatch writes nothing and answers `409` with `{"detail": {"message": "This field was changed in GitLab since you opened it.", "conflict": {"field": ..., "current": ...}}}`. `field` is `assignees`, `milestone`, `due_date`, `weight` or `title`; `current` is GitLab's value in the shape of the edit state: `[{id, name, username, avatar_url, web_url}]` for the assignees, `{id, title}` or `null` for the milestone, a date string or `null`, an integer or `null`, a string. A client that wants to overwrite anyway resends the same write with `expected_*` set to `current`. The state write has no check: closing an issue that someone else already closed is harmless. The description keeps its own check on `updated_at`, which answers a plain `409` without a `conflict`. The host handlers take the value as `{value}` (so `null` differs from "not sent") before the user token, and a `HostError` carries `conflict` over the bridge of the VS Code and desktop hosts and from a Remote profile's server. GitLab has no conditional update, so the check is a read followed by a write: a change that lands between the `GET` and the `PUT` is overwritten without notice. A Remote profile (and the VS Code and desktop hosts that use one) forwards `expected_*` as is; an older Pulse server ignores keys it does not know, so against it the check is silently skipped and the write is last-write-wins. The Remote handlers check the `conflict` of a `409` the same way the UI does and drop a malformed one. Closing the window would need a precondition on the `PUT` itself, which GitLab does not offer for issues.

**Comment threads, edits and older notes.** Four routes, each returning what the call says. `GET .../issues/{iid}/notes?before={cursor}` follows the read-token rule, hides internal notes and refuses a confidential issue for the server token like the detail, and returns `{notes, notes_truncated, notes_cursor}` from `notes(last: 100, before: $before)`. The three writes need a user token and return the refreshed `IssueDetailResponse`: `POST .../issues/{iid}/discussions/{discussion_id}/notes` with `{body}` calls `POST /api/v4/projects/{id}/issues/{iid}/discussions/{discussion_id}/notes`, `PUT .../issues/{iid}/notes/{note_id}` with `{body}` calls the matching GitLab `PUT`, and `DELETE .../issues/{iid}/notes/{note_id}` the matching `DELETE`. `body` is a non-blank string, `discussion_id` is 40 lowercase hex characters, `note_id` is a positive integer and `cursor` is `[A-Za-z0-9+/=_-]{1,500}`; anything else is `422` before any GitLab request, with the message of the host check (`The discussion id must be 40 lowercase hex characters.`, `The cursor is not a valid page cursor.`), so Local, Remote and HTTP show the same text. Whether a user may edit or delete a note is not decided by Pulse: the detail reports `can_edit` from GitLab's `userPermissions.adminNote`, and a write on a note GitLab refuses is a pass-through `403`, an unknown note or discussion `404`. The host handlers are `fetchIssueNotesBefore`, `replyToIssueNote`, `updateIssueNote` and `deleteIssueNote`. These routes were written from the GraphQL schema and the REST API documentation and tested against the mock, not against each GitLab version.

**Linked items and child items.** Five more writes return the refreshed `IssueDetailResponse` too. `POST .../issues/{iid}/links` with `{target_project_id, target_issue_iid, link_type}` (`link_type` is `relates_to`, `blocks` or `is_blocked_by`; ids are positive integers) calls `POST /api/v4/projects/{id}/issues/{iid}/links`, and `DELETE .../issues/{iid}/links/{issue_link_id}` calls the matching GitLab `DELETE` (`issue_link_id` is on every `linked_items` entry). `POST .../issues/{iid}/children` with `{child_iid}` adds an existing issue of the same project, `POST .../children/new` with `{title}` (trimmed, 1 to 255 characters) creates a task under the issue, and `DELETE .../children/{child_iid}` detaches a child. There is no REST API for work item hierarchy, so these use GraphQL: the issue's work item id is `gid://gitlab/WorkItem/<issue id>` (a work item has the id of its issue, read with `GET /api/v4/projects/{id}/issues/{iid}`), add is `workItemUpdate` with `hierarchyWidget: {childrenIds: [child]}`, remove is `workItemUpdate` on the child with `hierarchyWidget: {parentId: null}`, and create is `workItemCreate` with `namespacePath` (the project's `path_with_namespace`), `title`, `workItemTypeId` and `hierarchyWidget: {parentId}`. The Task type id comes from `namespace(fullPath:) { workItemTypes(name: TASK) { nodes { id } } }` (inline enum value, so it works on GitLab 17 and 18). `workItemCreate` with `namespacePath` needs a GitLab version that has that input; older versions took `projectPath` and are not supported. This was written from the GraphQL schema and tested against the mock, not against each GitLab version. Children are named by IID, never by id, so the server finds both work item ids itself and a child must be in the same project. Pulse does not pre-check cycles or the license: GitLab's refusal is passed on. A GitLab `400`, `403` (with a message of its own, not the bare "403 Forbidden"), `409` or `422` on the link calls, and any GraphQL `errors` or mutation `errors: [String]`, become `422` with GitLab's message (cut to 300 characters), for example `Blocked issues not available for current license` for a blocking link on GitLab Free, or `Issue(s) already assigned`. Other failures keep the usual pass-through statuses. The host handlers are `addIssueLink`, `removeIssueLink`, `addChildItem`, `createChildTask` and `removeChildItem`. The description write reads the issue first and answers `409 "This issue was changed in GitLab since you opened it. Reload to see the latest version."` when `updated_at` differs from the one the client loaded. `PUT .../labels` sends `add` and `remove` to GitLab as given: Pulse neither removes nor refuses other labels of the same scope (Free allows several, paid plans keep one). Milestones from the active and closed requests are de-duplicated by id. The Python server has none of these routes; the UI treats a failing `.../edit` as "no editors". Local and Remote profiles reach the same operations through the host handlers (`fetchIssueEditState`, `fetchProjectMembers`, `fetchProjectMilestones`, `previewIssueMarkdown`, `updateIssueAssignees`, `updateIssueMilestone`, `updateIssueState`, `updateIssueDueDate`, `updateIssueWeight`, `updateIssueDescription`), which validate ids, lists and lengths before any request.

**Confidential issues in `/api/dashboard`.** The dashboard payload includes confidential issues that the server token can read; only the drawer withholds their detail from server-token reads. This is pinned by the contract suite (`packages/contract/tests/groups/public.ts`, "includes confidential issues collected with the server token").

Uploads: the secret must be 32 lowercase hex characters, the file name one path segment. The content type is taken from GitLab's header or, for generic types, from magic bytes (PNG, JPEG, GIF, WebP, AVIF, BMP) or the SVG root element (`.svg` names only). Other content is `415`. Responses carry `X-Content-Type-Options: nosniff`, `Content-Security-Policy: sandbox; default-src 'none'`, `Cache-Control: private, max-age=300`, and `Content-Disposition: attachment` for SVG. User tokens are used for the request only and are never logged or stored.

## 7. Static files, PWA, compression

- `src/static.ts` serves `PULSE_UI_DIST`: `/assets/*` and `/static/*` from their directories (traversal is rejected), `index.html` with `Cache-Control: no-cache` for `/` and as the SPA fallback, other files as found, with weak `ETag` and `Last-Modified` validators and `304`. Missing files with an asset extension are `404`, not the SPA. Without a built UI, `/` answers a JSON notice.
- PWA files come from the UI build: `manifest.webmanifest`, `sw.js`, and icons are served like any other file. The service worker is network-first for navigations, cache-first for `assets/` and `static/`, never handles `/api/*`, and registers only over HTTPS or on `localhost` (see `TSD_Layer3_PresentationLayer.md`, section 3.4).
- `src/compress.ts` compresses text, JSON, JavaScript and SVG responses of at least 1000 bytes with brotli (quality 4) or gzip.

## 8. Data tools

Command line tools working on `<DATA_DIR>/pulse.db`. Run from the repository root; each builds core and server first.

| Command | Purpose |
| :---- | :---- |
| `npm run seed -- --count 1000 --inject-errors --seed 42` | Seed synthetic issues (`--projects`, `--assignment-rate`, `--max-team-members`, `--dashboard-url-base`, `--force`, `--output <data dir>`) |
| `npm run data` | Interactive menu; `-- --action list\|seed\|delete\|delete-all\|process\|reset` with `--project-ids`, `--data-path`, `--rules-path`, `--clear-state`, `--include-synced`, `--force` |
| `npm run build:demo -w @gitlab-pulse/ui && npm run export-demo` | Writes the static `IS_DEMO` payload to `packages/ui/dist-demo/demo-data/dashboard.json` |

Seeded projects get a `projects` row with path `local/project-<id>`. Projects synced from GitLab are protected: `seed` and `reset` refuse them without `--force`, and `delete-all` skips them without `--include-synced`. There is no analytics layer, so `process` re-derives the dashboard and prints counts.

## 9. Behavior notes

The API behavior notes are in `apps/server/README.md`. In short: the admin job semantics and `FULL_SYNC_INTERVAL_HOURS` meaning above; `sync_status.projects[].issue_count` is the stored count; millisecond timestamp precision; uncoerced validation; compression and static validators; a few URL-normalization cases (`.`/`..` upload names answer `404`, an encoded traversal path under the SPA answers `index.html`). The differences from the earlier FastAPI server are recorded as history in the "Known Differences" table of `docs/plan/unified-multi-variant.md`.

## 10. Tests

`npm test -w @gitlab-pulse/server` calls `app.request(...)` on an engine with an in-memory database, temporary rule directories, and a mocked `fetch`; no port is opened. `npm run test:contract` runs the contract suite against the built server and a mock GitLab.
