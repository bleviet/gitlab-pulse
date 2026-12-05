# Technical Specification: Layer 1 - Data Acquisition Service

**Status:** Implemented  
**Scope:** GitLab ingestion and Layer 1 persistence in `packages/core`. The engine-level view (tiers, cursors, scheduler) is in `TSD_Core_TypeScript.md`; the rationale is in `docs/architecture/ARCH_Master.md`, section 8.5.

## 1. Components

### 1.1 Sync engine

`SmartSyncEngine` (`packages/core/src/gitlab/sync.ts`) coordinates a sync run, driven by `InsightsEngine.sync()` (`src/engine.ts`) or its scheduler:

1. Resolve the tracked project IDs from `PROJECT_IDS` (or the profile settings), else from the stored projects that synced successfully
2. Check each project cheaply (Tier 0), fetch changed issues by `updated_after` (Tier 1), and repair deletions and missed rows when due (Tier 2)
3. Enrich the fetched issues with GraphQL hierarchy data when possible
4. Upsert issues by `id` and advance the project cursor in one transaction per page
5. Refresh milestones and labels
6. Record the sync times and `last_error` per project

### 1.2 API client

`GitLabClient` (`src/gitlab/client.ts`):

- **REST:** issues, milestones, labels, and project path metadata
- **GraphQL:** work-item hierarchy using the project's full path, the aliased Tier 0 query, the Tier 2 id listing, and the issue details of the drawer

## 2. Sync Algorithm

1. **Check state:** read the `projects` row of each tracked project (cursor, `last_reconciled_at`, ETags, `last_error`)
2. **Tier 0 (pre-flight):** one aliased GraphQL query per chunk of 20 projects returns each project's newest `updatedAt`; projects not newer than the stored cursor are skipped
3. **Tier 1 (delta):** call REST with `updated_after` set to the stored cursor, unchanged. GitLab's filter is inclusive (`>=`), so issues updated in the same second as the cursor are fetched again and deduplicated by `id` on upsert
4. **Fetch side data:** milestones and labels independently, with `If-None-Match`
5. **Enrich hierarchy:** fetch parent/child work-item data through GraphQL for the delta IIDs when the project path resolves
6. **Persist:** upsert the page into `issues` and advance the cursor in one transaction
7. **Update state:** store the latest seen `updated_at` and the sync time (UTC) per project, and clear the project's `last_error`. A failed project keeps its cursor and gets `last_error` set to the error message
8. **Tier 2 (repair sweep):** when `last_reconciled_at` is older than `FULL_SYNC_INTERVAL_HOURS`, never set, or forced, list `id iid updatedAt` of the project, refetch issues that are missing locally or newer remotely, and delete issues that GitLab confirms are gone. `last_reconciled_at` is set only on success

## 3. Layer 1 Outputs

| Table | Behavior |
| :---- | :---- |
| `issues` | Upserted by issue `id` per page; Tier 2 deletes issues that no longer exist in GitLab |
| `milestones`, `labels` | Replaced per project when GitLab returns changed data (ETag) |
| `projects` | One row per project: path, cursor, `last_sync_at`, `last_reconciled_at`, ETags, `last_error` |
| `merge_requests` | The open merge requests of each tracked project, replaced per project when the list changed; the issues each relates to are read again only after it changed |
| `issue_history` | Label and reopen events of open issues, with the `updated_at` they were fetched for (stage entry time for `days_in_stage`) |
| `issue_details_cache` | Live issue details of the drawer |
| `schema_meta` | Schema version, managed by `migrate()` |

The database is one SQLite file per instance (`insights.db`, WAL). A write that is interrupted rolls back, so a page is either stored with its cursor or not at all.

## 4. Edge Cases

### 4.1 Project discovery

If `PROJECT_IDS` is omitted, the engine falls back to the stored projects whose last sync succeeded. This enables repeat syncs and admin-triggered syncs after the initial setup. A project that only has a recorded error (it never synced successfully) is not tracked, so a wrong ID is not retried forever.

### 4.2 Local seeded project preservation

If GitLab returns `404` for a project that already has stored issues, the sync treats it as local seeded data and skips it instead of failing the run.

### 4.3 Hierarchy enrichment fallback

GraphQL hierarchy enrichment is best-effort for the project path lookup. A failing hierarchy request for a page stops that page from being committed, so the next run retries it instead of storing partial hierarchy.

### 4.4 Failure isolation

A failing project (for example `403`) records `last_error` and the others continue. Concurrency is capped at 3 projects, `429` is retried after `Retry-After` (capped at 60 s), and a run can be aborted between pages.

## 5. Rationale

- **SQLite with one transaction per page:** rows and cursor are one atomic unit, so an interrupted import resumes from the last committed page.
- **Tiered sync:** a restart or a periodic job never has to re-download everything; see `ARCH_Master.md`, section 8.5.
- **Inclusive cursor:** re-fetching boundary issues costs little and avoids missing issues updated in the cursor's own second.
