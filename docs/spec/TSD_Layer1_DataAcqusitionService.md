# Technical Specification: Layer 1 - Data Acquisition Service

**Status:** Implemented  
**Scope:** Current collector behavior for GitLab ingestion and Layer 1 persistence. The TypeScript equivalent (SQLite store and tiered sync) is specified in `TSD_Core_TypeScript.md`; this document describes the Python collector.

## 1. Components

### 1.1 Ingestion Orchestrator

`app/collector/orchestrator.py` coordinates the collection pipeline:

1. Resolve project IDs from CLI, environment, or tracked sync state
2. Fetch issues incrementally unless `--full-sync` is set
3. Persist raw issue payloads to Layer 0
4. Enrich issues with GraphQL hierarchy data when possible
5. Upsert Layer 1 issue parquet files on incremental sync, replace them on full sync
6. Persist milestone and label parquet side datasets
7. Update sync state

### 1.2 API Clients

- **REST client:** fetches issues, milestones, labels, and project path metadata
- **GraphQL client:** fetches work-item hierarchy using the project's full path

## 2. Sync Algorithm

1. **Check State:** read `data/state/sync_state.json`
2. **Fetch Issues:** call REST with `updated_after` set to the stored cursor, unchanged, unless running full sync. GitLab's filter is inclusive (`>=`), so issues updated in the same second as the cursor are fetched again and deduplicated by `id` when merged into Layer 1
3. **Persist Raw:** save raw issue payloads to `data/raw/`
4. **Fetch Side Data:** fetch milestones and labels independently
5. **Enrich Hierarchy:** fetch parent/child work-item data through GraphQL when project path resolution succeeds
6. **Persist Layer 1:** upsert `data/processed/issues_{project_id}.parquet` on incremental sync; on full sync replace it (deleting it when no issues are returned)
7. **Update State:** store latest seen `updated_at`, issue counts, and the sync time (tz-aware UTC) per project, and clear the project's `last_error`. A failed project keeps its cursor and gets `last_error` set to the error message. After a full sync run, `last_full_sync_at` is stored once at the top level of `sync_state.json`, even if individual projects failed, so the dashboard scheduler does not repeat a full sync after a restart. Naive timestamps in older state files are read as UTC

## 3. Layer 1 Outputs

| File | Behavior |
| :---- | :---- |
| `issues_{project_id}.parquet` | Upserted by issue `id` on incremental sync; fully replaced on full sync (the only way to drop issues deleted in GitLab) |
| `milestones_{project_id}.parquet` | Full replace on each sync |
| `labels_{project_id}.parquet` | Full replace on each sync |

Writes are performed atomically through temporary files before rename.

## 4. Current Edge Cases

### 4.1 Incremental project discovery

If `PROJECT_IDS` is omitted, the collector falls back to previously tracked projects from sync state. This enables repeat syncs and admin-triggered syncs after the initial setup. A project that only has a recorded error (it never synced successfully) is not tracked, so a wrong ID is not retried forever.

### 4.2 Local seeded project preservation

If GitLab returns `404` for a project but `data/processed/issues_{project_id}.parquet` already exists, the orchestrator marks that project as skipped local data instead of failing the overall run.

### 4.3 Hierarchy enrichment fallback

GraphQL hierarchy enrichment is best-effort. If project path lookup fails, issue sync still proceeds using REST data only.

## 5. Rationale

- **Parquet with Snappy:** fast columnar reads for downstream analytics
- **Pydantic-backed schema normalization:** predictable typing at the ingestion boundary
- **Incremental sync state:** reduces repeated GitLab API load during normal operation

## 6. TypeScript Equivalent

`packages/core` (`SmartSyncEngine`, `PulseStore`) replaces this layer in the TypeScript implementation. The behavior changes relative to this document:

- Issues, milestones, labels, and cursors are rows in one SQLite file (`pulse.db`) instead of Parquet files and `sync_state.json`; a page of issues and the project cursor are committed in one transaction.
- The sync is tiered: a batched GraphQL pre-flight, a delta fetch with the same inclusive cursor, and a repair sweep (`FULL_SYNC_INTERVAL_HOURS` is its interval) instead of `--full-sync`. The sweep refetches issues missing locally or newer remotely and deletes issues that GitLab confirms are gone, with guards against mass deletion.
- There is no Layer 0 audit copy.

See `docs/architecture/ARCH_Master.md`, section 8.5, for the rationale.
