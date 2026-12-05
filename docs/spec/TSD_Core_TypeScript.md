# Technical Specification: Core (TypeScript)

**Status:** Implemented  
**Scope:** `packages/core` (`@insights-for-gitlab/core`): engine API, store schema, sync semantics, rule engine, golden fixtures. Rationale for the major decisions is in `docs/architecture/ARCH_Master.md`, section 8.

## 1. Entry points and adapters

| Import | Content |
| :---- | :---- |
| `@insights-for-gitlab/core` | Everything browser-safe: types, adapters, schema and store, GitLab client, sync, rules, dashboard, engine, host handlers. A test checks that its import graph has no `node:*` module |
| `@insights-for-gitlab/core/drivers/node-sqlite` | `NodeSqliteDriver` over `node:sqlite` (Node >= 22.5) |
| `@insights-for-gitlab/core/fs/node` | `NodeRuleFileStore` over `node:fs` |

Hosts supply four interfaces (`src/adapters.ts`):

- `HttpFetcher`: `(url, init?) => Promise<Response>`.
- `SqlDriver`: `exec`, `query`, `run`, `transaction(fn)`. All statements through the `tx` handle run on one connection; the transaction commits when `fn` resolves and rolls back when it throws.
- `SecretStore`: `get`, `set`, `delete`.
- `RuleFileStore`: `read`, `write` (atomic), `list`, `delete`, `history`. Names are relative `/` paths: `default.yaml` or `.history/<stem>-<stamp>.yaml`.

Every `SqlDriver` must pass `runSqlDriverConformance` (`packages/core/tests/driverConformance.ts`): commit, rollback on error, upsert semantics, parameter binding.

## 2. Store schema

`src/db/schema.ts` holds the SQL as a constant (`SCHEMA_SQL`) and `migrate(driver)`, which requests WAL, enables foreign keys, creates the tables idempotently, and records `schema_version` (currently 1). All timestamps are UTC ISO 8601 strings.

| Table | Key | Content |
| :---- | :---- | :---- |
| `schema_meta` | `key` | Schema version |
| `projects` | `id` | `path_with_namespace`, `name`, `last_issue_updated_at` (cursor), `last_sync_at`, `last_reconciled_at`, `labels_etag`, `milestones_etag`, `issue_count`, `last_delta_count`, `last_error` |
| `issues` | `id`; unique `(project_id, iid)` | Issue fields, `labels_json`, `work_item_type`, `parent_id` (parent's project-scoped IID), milestone fields. Indexes on `(project_id, updated_at)`, `state`, `parent_id` |
| `milestones` | `id` | Per-project milestones |
| `labels` | `(project_id, name)` | Colors per project |
| `merge_requests` | `id` (global id); index on `project_id` | The open merge requests of the tracked projects only: `iid`, `title`, `draft`, `author`, `assignees_json` and `reviewers_json` (usernames), `reference` (full, `group/project!12`), `web_url`, `created_at`, `updated_at`, `issue_ids_json` (global ids of the issues it relates to) and `issues_updated_at` (the `updated_at` the links were read for, `NULL` until then). Added to existing databases by `CREATE TABLE IF NOT EXISTS`, `schema_version` stays 1 |
| `issue_history` | `issue_id` (references `issues`, `ON DELETE CASCADE`) | `issue_updated_at` and `events_json`: the label changes and reopenings of an open issue (`IssueHistoryEvent[]`) as of that `updated_at`; `events_json` is `NULL` when GitLab has none to give (404). Added to existing databases by `CREATE TABLE IF NOT EXISTS`, `schema_version` stays 1 |
| `issue_details_cache` | `(project_id, iid)` | Drawer detail payload and `fetched_at` |
| `issues_fts` | `rowid` = `issues.id` | FTS5 index over `issues.description` (external content, `tokenize='trigram'`), kept in step with `issues` by `AFTER INSERT`, `AFTER DELETE` and `AFTER UPDATE OF description` triggers |

`issues_fts` is created by `migrate` apart from `SCHEMA_SQL`, because a SQLite build without FTS5 must still open the database: when `CREATE VIRTUAL TABLE` fails, the table and triggers are skipped and text search returns no hits. When the table is created on a database that already has issues, `migrate` runs the FTS5 `rebuild` command once, so existing descriptions are searchable without a resync. `schema_version` stays 1: the change only adds objects and `migrate` creates them when missing. We chose a trigram FTS5 index over scanning descriptions in the client because descriptions are not part of the dashboard payload (they would add a lot of size to a payload shipped once and cached), and trigrams give case-insensitive substring matching, which is what the issue search already does on titles; the external-content table stores no second copy of the text. The cost is that a term of fewer than 3 characters cannot match.

`InsightsStore` (`src/db/store.ts`): `upsertIssues`, `deleteIssues`, `listIssues`, `replaceLabels`, `replaceMilestones`, `replaceMergeRequests` (replaces a project's rows in one transaction and keeps `issue_ids` and `issues_updated_at` of rows that still exist), `listMergeRequests`, `mergeRequestState` (count and newest `updated_at` of a project), `listMergeRequestsNeedingLinks` (rows whose `issues_updated_at` is `NULL` or differs from `updated_at`, newest first, with a limit), `saveMergeRequestLinks`, `getProject`, `listProjects`, `upsertProject`, `hasIssues`, `searchIssueText`, `searchIssueTextIds`, `issueTextSnippets`, `listIssuesNeedingHistory` (open issues without a history row or with one stored for another `updated_at`, newest first, with a limit), `saveIssueHistory`, `listIssueHistories` (only open issues with events whose `issue_updated_at` equals the issue's `updated_at`, by issue id), `getIssueDetails`, `putIssueDetails`, and `commitIssuePage`, which upserts a page and advances the cursor in one transaction. `issue_count` is maintained from the stored issues and cannot be set. `searchIssueText(query, limit = ISSUE_TEXT_HIT_LIMIT)` (200) splits the query on whitespace, drops label terms (`::` or a leading `~`, handled client-side) and terms under 3 characters, quotes each remaining term as an FTS5 string (a `"` is doubled, so operators in the query are text) and ANDs them; it returns `{id, snippet}` ordered by rank, where the snippet comes from `snippet()` with the control characters U+0002 and U+0003 around hits, never HTML. `searchIssueTextIds(query, limit?)` returns only the ranked ids (uncapped without `limit`), and `issueTextSnippets(query, ids)` the snippets of the given ids only; the dashboard uses these two because `snippet()` dominates the cost of a search. No searchable term, or no FTS5, gives `[]`. `child_ids` is not stored: it is derived from `parent_id` within the same project on read, so cross-project children are not listed.

## 3. Sync engine semantics

`SmartSyncEngine` (`src/gitlab/sync.ts`) over `GitLabClient` (`src/gitlab/client.ts`). Callers compose `syncDelta(await preflightCheck(projects))`.

- **`preflightCheck` (Tier 0).** One aliased GraphQL query per chunk of 20 projects (`PREFLIGHT_CHUNK_SIZE`) returns each project's newest issue `updatedAt`. A project is returned as changed when it has no cursor, GitLab did not return it, its chunk query failed, or its newest `updatedAt` is later than the cursor at second precision.
- **`syncDelta` (Tier 1).** Per project: refresh the path over REST, then page through `issues` with `updated_after=<cursor>` (unchanged, inclusive), `order_by=updated_at&sort=asc`, 100 per page. For each page, hierarchy is fetched by GraphQL for that page's IIDs (batches of 100; an HTTP or network error fails the page, GraphQL `errors` mean "no hierarchy"), then `commitIssuePage` stores the page and cursor atomically. After the last page, labels and milestones are fetched with `If-None-Match` and replaced only when GitLab does not answer `304` (a failure there only logs), and `last_sync_at`, `last_delta_count`, and `last_error = null` are stored. A failing project stores `last_error` and does not stop the others. A GitLab `404` for a project with stored issues is skipped as seeded local data. `AbortSignal` stops between pages.
- **`reconcile` (Tier 2).** Per project: read stored issues, list remote `id iid updatedAt`, refetch (with hierarchy) the issues that are missing locally or newer remotely, then delete stored issues missing remotely after a per-issue REST check. Guards: deletion only on REST `404` or when the issue is returned under another project or id; abort without changes when a project with at least 20 stored issues has more than half of them missing; stored rows are read before the remote listing; `last_reconciled_at` is set only on success. The cursor is not touched.
- **`syncIssueHistories`.** Called by the engine after the repair sweep, when the run was not aborted, for the tracked projects whose delta neither failed nor was skipped (a hidden or seeded project answers `404` for every issue). Takes the open issues that `listIssuesNeedingHistory` returns (at most `HISTORY_ISSUES_PER_RUN` = 500 over all projects, newest first, because each issue costs two requests and an existing database has no histories yet), fetches `GitLabClient.listIssueHistory` (REST `resource_label_events` and `resource_state_events`, every page, 429 retried, events of a deleted label skipped, only `reopened` state events kept) with the engine's concurrency, and stores the result with the issue's `updated_at`. A `404` stores `NULL` events. Any other error logs one warning and ends that project for the run; other projects continue. It never rejects and never sets `last_error`, like the labels and milestones fetch.
- **`syncMergeRequests`.** Called by the engine right before `syncIssueHistories`, with the same tracked projects whose delta neither failed nor was skipped. It runs for every one of them, also those pre-flight skipped, because merge requests change on their own (a review request, a new draft) without any issue changing. It runs on every sync, normally once a minute, so an unchanged project must cost one request and no write. Per project it reads page 1 of `GET /projects/{id}/merge_requests?state=opened&order_by=updated_at&sort=desc&per_page=100`. When `X-Total` equals the stored count and the first row's `updated_at` equals the newest stored one (compared as instants; both empty counts as equal), nothing changed: it stops there, reads no further page and writes nothing to the database. (The engine invalidates its cached payload at the end of every run, so this saves writes and requests, not a payload rebuild.) Otherwise it follows the other pages one by one, collects the rows by id, and replaces the project's rows in one transaction with `replaceMergeRequests`; a page that fails leaves the stored rows alone. GitLab pages by offset and the list moves while it is read: a merge request updated meanwhile moves to the top and shows on two pages, which also shifts the rows below it so that one is skipped, and one merged or closed meanwhile shifts the next page so that an open one is skipped. Both are detected: a later page reports another `X-Total` than page 1, or a row that was already collected; the rows are then discarded and the list is read again from page 1, `MERGE_REQUEST_READS` = 3 reads at most. A changed `X-Total` is never stored: a list that still changes then throws (one warning, stored rows kept, the next run retries). A repeated id on the last read is stored, because on a busy project it would otherwise discard every read and the project would never be stored; the list is then at most a row short, which the page 1 check notices on the next run (another count). Without this, the shifted list would be stored and the page 1 check would then keep it, because count and newest `updated_at` match it. A `403` or `404` on the first page means the project has none (merge requests are disabled or not visible): stored rows are deleted, if there are any. Then it reads the links of the rows `listMergeRequestsNeedingLinks` returns, at most `MERGE_REQUEST_LINKS_PER_RUN` = 200 over all projects, newest first: `GitLabClient.listMergeRequestIssueIds` reads `.../merge_requests/{iid}/related_issues` (every page), falls back to `.../closes_issues` on `404` (older GitLab), and gives `[]` on a second `404`; entries without an integer `id` (external trackers) are skipped. The links are stored with the merge request's `updated_at`, so they are read again only after the merge request changed. Any other error logs one warning and ends that project for the run (also its link reads); other projects continue. It never rejects and never sets `last_error`, like the labels and histories. We keep only open merge requests and decide on page 1 by `X-Total` and the newest `updated_at` instead of storing an ETag per project, so no new column in `projects` is needed. Given a stored list that GitLab really had, a merge request that was opened, closed, merged, or edited changes one of the two, so the check does not miss it; it is a check against the stored list, not proof about the pages of one read, which is why a read that changed while it ran is repeated.
- **`syncSingleIssue`.** Fetches one issue with hierarchy and upserts it without moving the cursor, because moving it would skip other issues updated earlier. For an open issue it also refreshes the issue's history; a failure there only logs.
- **Limits.** At most 3 projects in parallel. `429` is retried up to 3 times after `Retry-After` (seconds, capped at 60); live drawer calls do not retry.

## 4. InsightsEngine

`InsightsEngine` (`src/engine.ts`) is the facade a host calls. Options: `driver`, `ruleFiles`, optional `templateRules`, `fetch`, `gitlab: {baseUrl, token}`, `projectIds`, `version`, optional `now` and `reconcileIntervalMs`.

| Method | Behavior |
| :---- | :---- |
| `init()` | Runs `migrate` |
| `sync({projectIds?, reconcile?, signal?, onProgress?})` | Single-flight: concurrent callers share one run and its `SyncSummary`. A `reconcile: true` call during a run without reconcile triggers exactly one forced run after it. `projectIds` restricts the run (and never reconciles unless forced). Per-project failures are in the summary; the call rejects only when no project is tracked, no token is set, or the store fails |
| `subscribe(listener)` | Receives `started`, `progress`, `finished` events |
| `getDashboard()` | `DashboardPayload` (with `merge_requests`, the stored open merge requests, newest update first), cached until the rule source, rule file contents, or SQLite `PRAGMA data_version` change; the engine's own writes invalidate explicitly. `invalidate()` and `reprocess()` force a rebuild |
| `searchIssueText(query, limit?)`, `searchIssueTextIds(query, limit?)`, `issueTextSnippets(query, ids)` | `InsightsStore` search over the local database, with snippets, ids only, or snippets of the given ids; no GitLab call |
| `rules`, `previewRule(name, draft, {allowNew?})` | The `RuleStore` and the impact preview |
| `gitlabClient(userToken?)`, `isTracked(projectId)`, `syncSingleIssue(projectId, iid)` | Back the live issue endpoints |
| `startScheduler({intervalMs, reconcileIntervalMs})`, `stopScheduler()`, `schedulerStatus()` | In-process scheduler; status has the fields of `SyncSchedulerStatus` (`GET /api/sync/status`) |

Tracked projects are `projectIds`, else the stored projects with a successful sync. A project is reconciled when forced, when it was never reconciled, or when `reconcileIntervalMs` has elapsed since its `last_reconciled_at`. The payload's `last_full_sync_at` is the oldest `last_reconciled_at` of the tracked projects that have issues.

## 5. Rule engine

The Layer 2 modules, in `src/rules/`. They were ported from the Python implementation, which has been removed; the note on each module says what carries over.

| Module | Notes |
| :---- | :---- |
| `loader.ts` | YAML parse with the `yaml` library, legacy `label_mappings`, `title_patterns`, `severity` migration, project scoping, default rule resolution. A bad file is a problem on that file, not a failure of the load. A file that lists a project an earlier file claims is skipped with a `conflict` problem, (the earlier Python loader raised and failed the whole load). A second file with an empty `project_ids` is skipped as a default with an `unused_default` problem (it never had an effect; Python only keeps the first). Both problems carry the user-facing reason that `RuleStore.listRuleSets()` returns as `load_errors` |
| `enricher.ts`, `process.ts` | Metrics, classification (first match wins, insertion order), priority rank, workflow stages, closed-issue `Done` override, context explosion |
| `validator.ts` | Quality codes, with these hint texts (for example `Missing <field> (required for <type>)`, `Cycle time <n> d exceeds <limit> d`). Hygiene checks run for open issues; `EXCEEDS_CYCLE_TIME` runs for every row with a cycle time, so it flags closed issues. `required_labels` or `required_fields` without an `issue_type` column throws `<setting> needs a type classification, but the rule set defines none.` `ORPHAN_TASK` compares a task's `parent_id` (a project-scoped IID) with the `(project_id, iid)` pairs of all issues, open and closed; this was also fixed in Python (`app/processor/validator.py`), which used to compare it with global ids |
| `store.ts` | Revisions (SHA-256), `.history/` snapshots (newest 20), template seeding, text save, import, versions. Reads and writes the same files as the earlier Python `RuleStore`, so existing rule directories keep their revisions. `listRuleSets()` adds files with no effect to its errors; `readText()` returns the revision; `listVersions()` hides history copies equal to the template file |
| `preview.ts` | `previewImpact` / `ImpactSummary` |
| `regex.ts`, `match.ts` | See below |

Dates are normalized to UTC; `now` is passed in instead of read from the clock.

### 5.1 Python regex translation

Rule files use Python `re` syntax in `regex:` matchers. `translatePythonRegex` (`src/rules/regex.ts`) produces a Unicode-mode `RegExp` with `search` semantics:

- Leading inline flags `(?i)`, `(?m)`, `(?s)` become `RegExp` flags (`(?u)` is accepted and ignored); `(?P<n>...)` becomes `(?<n>...)` and `(?P=n)` becomes `\k<n>`; `(?#...)` comments are dropped.
- `\d`, `\w`, `\b`, `\B` are rewritten to be Unicode-aware like Python 3 `str` patterns; `.`, `$`, and `(?m)` `^`/`$` follow Python's newline rules.
- Escapes, lone `{`, `}`, `]`, and `{,n}` quantifiers that Python accepts and a Unicode `RegExp` rejects are rewritten.
- Rejected with a message: `(?x)` and other unsupported flags, scoped flags `(?i:...)`, flags not at the start, atomic groups, conditional groups, possessive quantifiers, `\N{name}`, `\W` inside a character set, and the other constructs `re` itself rejects. A rejected pattern never matches and is reported as a problem on that pattern.

A few constructs JavaScript accepts and Python rejects (`\b*`, variable-width lookbehind) do match; this is listed under Known Differences in the plan.

## 6. Dashboard payload

`src/dashboard/payload.ts` builds the payload in memory: per-project rule resolution and `processIssues`, context collapsing, label styles, stage metadata, palettes (`palettes.ts`, with YAML overrides), and sync status from the `projects` table (`last_sync_at` is the latest project sync; per-project `issue_count` is the stored count, not the last run's). Projects are ordered by id. A project whose `processIssues` throws is left out of the rows and reported in `processing_errors` as `{project_id, message}` with the message `The rules of team '<team>' could not be applied: <cause>`, which Python writes to `processing_errors.json`. Validator findings other than `CONFLICTING_LABELS` are kept from the quality rows and turned into `quality_signals` and `quality_hints` by `computeIssueSignalsAndHints()` (`dashboard/utils.ts`), like `DashboardService` does with `data_quality.parquet`.

## 7. Golden fixtures

The fixtures under `packages/core/tests/golden/` are frozen expectations. They were generated once from the Python implementation (its processor, dashboard service, rule store, and `re.search`) on hand-written, deterministic datasets, committed, and then the Python code and the generator scripts were removed. TypeScript is compared against them. See `packages/core/tests/golden/README.md`.

| Fixtures | Hold | Checked by |
| :---- | :---- | :---- |
| `golden/fixtures/*.json`, `regex_cases.json`, `rule_dumps.json` | Rows from `process_issues`, and how `re.search` treats a pattern table | `golden/parity.test.ts`, `rules/regex.test.ts`, `rules/loader.test.ts` |
| `golden/dashboard/fixtures/*.json` | The `DashboardPayload` over multi-project data | `golden/dashboard/parity.test.ts` |
| `golden/preview/fixtures/*.json`, `store_compat.json`, `dump_cases.json`, `validate_cases.json`, `parse_cases.json` | `ImpactSummary`, files a Python `RuleStore` left on disk, validation results | `rules/preview.test.ts`, `rules/store.test.ts` |

Comparison is on normalized values: sorted keys, UTC ISO timestamps, `NaN` and `None` as `null`, floats with a tolerance. Byte equality is not expected (pandas and JavaScript differ in float rounding and datetime formatting). Change a fixture only when the intended behavior changes on purpose, and review the diff.

## 8. Host handlers

`src/host/` implements the handler map every bridge host and the server share: `createLocalHandlers(engine, {token})`, `createRemoteHandlers({baseUrl, fetch, token})`, argument checks (`checks.ts`: positive integer ids, 32-hex upload secrets, single-segment file names, `http(s)` URLs without credentials, string lists, untrusted rule bodies), and error mapping to the status codes and messages of the rule and issue endpoints (`errors.ts`). See `TSD_Hosts.md`.

## 9. Not ported

- Layer 0 (`data/raw/*.json`): there is no audit copy of API payloads.
- Parquet and `sync_state.json` readers: data of the earlier Python server is not migrated; the first sync imports into `insights.db`.
- Seeded issues carry no activity notes, because the schema stores none.
