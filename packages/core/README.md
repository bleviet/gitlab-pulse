# @gitlab-pulse/core

Host-agnostic core of GitLab Pulse: domain types, the SQLite schema and
`PulseStore`, the GitLab client and tiered sync, the rule engine, the dashboard
payload builder, the `PulseEngine` facade, and the adapter interfaces
(`HttpFetcher`, `SqlDriver`, `SecretStore`, `RuleFileStore`) that each host
implements. It contains no Node-, browser-, or VS Code-specific code outside
`src/drivers/` and `src/fs/`.

See `docs/plan/unified-multi-variant.md` for where this package fits.

## Layout

- `src/types.ts`: `RawIssue`, `RawMilestone`, `RawLabel`, `ProjectSyncRow`,
  `IssueDetailsCacheRow`. Timestamps are ISO 8601 UTC strings.
- `src/adapters.ts`: adapter interfaces only.
- `src/db/schema.ts`: schema SQL as a string constant and `migrate(driver)`.
- `src/db/store.ts`: `PulseStore`. `parent_id` and `child_ids` are
  project-scoped IIDs, as in the Python collector. `child_ids` is derived from
  `parent_id` within the same project on read; cross-project children (which
  the Python collector lists from GraphQL with ambiguous IIDs) are not listed; `commitIssuePage` upserts a page and advances the
  project cursor in one transaction.
- `src/drivers/nodeSqlite.ts`: `NodeSqliteDriver` over `node:sqlite`
  (Node >= 22.5). Exposed as `@gitlab-pulse/core/drivers/node-sqlite` so hosts
  that do not run on Node never import `node:sqlite`.
- `src/engine.ts`: `PulseEngine`, the facade hosts call (see below).

- `src/host/`: what every bridge host (VS Code, the desktop app) and the server
  share. `createLocalHandlers(engine, { token })` and
  `createRemoteHandlers({ baseUrl, fetch, token })` implement one method per
  UI `PulseTransport` operation (`TransportHandlers`, defined structurally
  here; hosts assign it to their own bridge type). Arguments are checked first
  (`checks`: positive integer ids, 32-hex upload secrets, one-segment file names,
  http(s) URLs, string lists), and failures are a `HostError` with the status and
  message of `rules_api.py` / `issues_api.py` (`mapStoreError`, `mapGitLabError`,
  `problemsError`). `ruleToBody`, `bodyToRule`, and the `ruleSetBody` parser
  (`parse`) are shared with `apps/server`, which wraps a `HostError` in its
  `{"detail": ...}` envelope.

## Entry points

- `@gitlab-pulse/core`: everything browser-safe (types, adapters, schema and
  store, GitLab client/sync/uploads, rules, dashboard, engine). A test checks
  that its import graph has no `node:*` module.
- `@gitlab-pulse/core/drivers/node-sqlite`: `NodeSqliteDriver` (`node:sqlite`).
- `@gitlab-pulse/core/fs/node`: `NodeRuleFileStore` (`node:fs`).

## PulseEngine

```ts
import { PulseEngine } from "@gitlab-pulse/core";
import { NodeSqliteDriver } from "@gitlab-pulse/core/drivers/node-sqlite";
import { NodeRuleFileStore } from "@gitlab-pulse/core/fs/node";

const engine = new PulseEngine({
  driver: new NodeSqliteDriver("data/pulse.db"),
  ruleFiles: new NodeRuleFileStore("data/rules"),
  templateRules: new NodeRuleFileStore("app/config/rules"),
  fetch: globalThis.fetch,
  gitlab: { baseUrl: "https://gitlab.example.com", token: process.env.GITLAB_TOKEN ?? null },
  projectIds: [101, 102],      // empty: use projects that already synced
  version: "2026.1.0",
  reconcileIntervalMs: 24 * 3_600_000,
});
await engine.init();
await engine.sync();                       // Tier 0 preflight, Tier 1 delta, Tier 2 reconcile when due
const payload = await engine.getDashboard(); // cached until data or rules change
engine.startScheduler({ intervalMs: 5 * 60_000, reconcileIntervalMs: 24 * 3_600_000 });
```

- `sync({ reconcile?, signal?, onProgress? })` is single-flight: concurrent
  callers share one run and its `SyncSummary`; a later caller's `signal` and
  `onProgress` are ignored. A `reconcile: true` call that arrives during a run
  without reconcile triggers exactly one forced run after it. `projectIds`
  restricts a run to those projects (the per-project sync endpoint): it joins a
  run that already covers them, otherwise it waits for the run in progress. Per-project
  failures are in the summary; the call rejects only when no project is
  tracked, no token is set, or the store fails. `subscribe(listener)` receives `started`, `progress`, and
  `finished` events.
- Tracked projects are `projectIds`, else the stored projects with a successful
  sync (the `PROJECT_IDS` fallback of the Python collector).
- Reconcile (the old full sync) runs for a project when forced, when it was
  never reconciled, or when `reconcileIntervalMs` has elapsed since its
  `last_reconciled_at` (a null interval means only the first two). The
  dashboard's `last_full_sync_at` is the oldest `last_reconciled_at` of the
  tracked projects that have issues.
- `getDashboard()` reuses its cached payload only while the active rule source
  and rule file contents and SQLite's `PRAGMA data_version` are unchanged, so
  hand edits to rule files and commits from other connections are picked up.
  The engine's own writes (sync, reconcile, single-issue sync) do not move
  `data_version` and invalidate explicitly; `invalidate()` and `reprocess()`
  force a rebuild.
- `rules` is a `RuleStore`; `previewRule(name, draft)` runs `previewImpact` over
  the stored issues (`{ allowNew: true }` previews a valid name without a file as
  a new rule set, for the import preview). `gitlabClient(userToken?)`, `isTracked(projectId)`, and
  `syncSingleIssue(projectId, iid)` back the live issue endpoints.
- `schedulerStatus()` returns the `SyncSchedulerStatus` shape of
  `app/dashboard/schemas.py`. `last_success` is false only when a run threw;
  per-project failures do not change it. `stopScheduler()` restores the
  reconcile interval that `startScheduler` replaced.

## Tests

From the repository root, with Node 22 (see `.nvmrc`):

```bash
npm install
npm run typecheck
npm test
```

`tests/driverConformance.ts` exports `runSqlDriverConformance(name, makeDriver)`,
the suite every `SqlDriver` implementation must pass (transaction commit,
rollback on error, upsert semantics, parameter binding). Add a new driver by
calling it from a test file with a factory that returns a fresh empty database.
