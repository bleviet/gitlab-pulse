/**
 * `InsightsEngine`: the facade hosts (server, desktop, VS Code) call. It owns a
 * `InsightsStore`, the tiered sync, the rule files, the cached dashboard payload,
 * and the optional periodic scheduler. Nothing here touches Node, the DOM, or
 * VS Code APIs; hosts inject the driver, file store, and fetcher.
 */

import type { HttpFetcher, RuleFileStore, SqlDriver } from "./adapters.js";
import { migrate } from "./db/schema.js";
import { InsightsStore } from "./db/store.js";
import { buildDashboardPayload, buildSyncStatus } from "./dashboard/payload.js";
import type { DashboardPayload, SyncStatus } from "./dashboard/types.js";
import { GitLabClient } from "./gitlab/client.js";
import { SmartSyncEngine } from "./gitlab/sync.js";
import type { SyncProgress, SyncProject } from "./gitlab/sync.js";
import { loadRules } from "./rules/loader.js";
import type { DomainRule, RuleFile } from "./rules/loader.js";
import { previewImpact } from "./rules/preview.js";
import type { ImpactSummary } from "./rules/preview.js";
import { RuleSetNotFoundError, RuleStore } from "./rules/store.js";
import type { ProjectSyncRow, RawIssue } from "./types.js";

export interface InsightsEngineOptions {
  driver: SqlDriver;
  /** The user's rules directory. */
  ruleFiles: RuleFileStore;
  /** Read-only rules used while `ruleFiles` has no `*.yaml` file (`resolve_rules_path`). */
  templateRules?: RuleFileStore;
  fetch: HttpFetcher;
  /** `token` is null when the host has none; sync and server-side GitLab calls then fail. */
  gitlab: { baseUrl: string; token: string | null };
  /** The `PROJECT_IDS` setting. Empty means: use the projects that already synced. */
  projectIds: number[];
  /** Reported as `version` in the dashboard payload. */
  version: string;
  now?: () => Date;
  /**
   * Minimum time between Tier 2 reconciles of one project, measured from its
   * `last_reconciled_at`. Null or omitted: reconcile only when forced, plus once
   * for a project that was never reconciled.
   */
  reconcileIntervalMs?: number | null;
}

export interface InsightsSyncOptions {
  /**
   * Sync exactly these projects instead of every tracked one, like the
   * collector's `--project-ids`. Used for the per-project sync endpoint; the
   * caller checks `isTracked` first. Such a run reconciles only when
   * `reconcile` is true.
   */
  projectIds?: number[];
  /** Reconcile every project of the run now, regardless of the interval. */
  reconcile?: boolean;
  /** Stops the delta sync between pages; committed pages stay. */
  signal?: AbortSignal;
  onProgress?: (progress: SyncProgress) => void;
}

export interface SyncFailure {
  project_id: number;
  error: string;
}

export interface SyncSummary {
  /** Projects whose delta sync (Tier 1) ran to completion. */
  synced_projects: number[];
  /**
   * Projects Tier 0 found unchanged, plus seeded local projects GitLab does not
   * know. Projects an abort stopped appear in no list.
   */
  skipped_projects: number[];
  /** Projects whose delta sync or reconcile failed; the error is also in `projects.last_error`. */
  failed_projects: SyncFailure[];
  /** Projects reconciled successfully (Tier 2). */
  reconciled_projects: number[];
  /** Issues written by the delta sync. */
  updated_issues: number;
  /** Issues removed by reconcile. */
  deleted_issues: number;
}

export type InsightsEvent =
  | { type: "started" }
  | {
      type: "progress";
      done_projects: number;
      total_projects: number;
      updated_issues: number;
      current_project?: number;
    }
  | { type: "finished"; success: boolean; summary: SyncSummary };

export type InsightsListener = (event: InsightsEvent) => void;

/** The scheduler status of `GET /api/sync/status`; datetimes are ISO strings. */
export interface SchedulerStatus {
  enabled: boolean;
  interval_minutes: number;
  full_sync_interval_hours: number | null;
  running: boolean;
  last_started_at: string | null;
  last_finished_at: string | null;
  last_success: boolean | null;
  last_full_sync_at: string | null;
  next_run_at: string | null;
}

export interface SchedulerTimers {
  setTimeout(callback: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

export interface SchedulerOptions {
  /** Delay between the end of one run and the start of the next. */
  intervalMs: number;
  /**
   * Replaces the engine's reconcile interval (`FULL_SYNC_INTERVAL_HOURS`).
   * Null reconciles only when forced.
   */
  reconcileIntervalMs: number | null;
  /** Defaults to the global timers. */
  timers?: SchedulerTimers;
}

const MS_PER_MINUTE = 60_000;
const MS_PER_HOUR = 3_600_000;

const NO_PROJECTS_MESSAGE =
  "No PROJECT_IDS configured and no previously synced projects. " +
  "Set PROJECT_IDS for the initial sync.";

const globalTimers: SchedulerTimers = {
  setTimeout: (callback, ms) => setTimeout(callback, ms),
  clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function emptySummary(): SyncSummary {
  return {
    synced_projects: [],
    skipped_projects: [],
    failed_projects: [],
    reconciled_projects: [],
    updated_issues: 0,
    deleted_issues: 0,
  };
}

interface RuleSource {
  source: "user" | "template";
  files: RuleFile[];
}

/** What a sync run was asked to do; `scope` is sorted and unique, null for every tracked project. */
interface RunRequest {
  scope: readonly number[] | null;
  reconcile: boolean;
}

interface PendingRun extends RunRequest {
  promise: Promise<SyncSummary>;
}

/** Whether a run for `have` also does everything `want` asks for. */
function covers(have: RunRequest, want: RunRequest): boolean {
  if (want.reconcile && !have.reconcile) return false;
  if (have.scope === null) return true;
  const scope = have.scope;
  return want.scope !== null && want.scope.every((id) => scope.includes(id));
}

interface CachedDashboard {
  key: string;
  payload: Promise<DashboardPayload>;
}

interface SchedulerState {
  intervalMs: number;
  timers: SchedulerTimers;
  stopped: boolean;
  wake: (() => void) | null;
  timer: unknown;
  /** The engine's reconcile interval before `startScheduler` replaced it. */
  restoreReconcileMs: number | null;
  running: boolean;
  lastStartedAt: Date | null;
  lastFinishedAt: Date | null;
  lastSuccess: boolean | null;
  nextRunAt: Date | null;
}

export class InsightsEngine {
  /** Rule sets over `ruleFiles` with `templateRules` as the template (`RuleStore`). */
  readonly rules: RuleStore;

  private readonly driver: SqlDriver;
  private readonly store: InsightsStore;
  private readonly ruleFiles: RuleFileStore;
  private readonly templateRules: RuleFileStore | null;
  private readonly fetcher: HttpFetcher;
  private readonly gitlab: { baseUrl: string; token: string | null };
  /** Shared by the GitLab clients, so a project's group is looked up once. */
  private readonly groupIds = new Map<number, number | null>();
  private readonly projectIds: number[];
  private readonly version: string;
  private readonly now: () => Date;
  private reconcileIntervalMs: number | null;

  private readonly listeners = new Set<InsightsListener>();
  private cached: CachedDashboard | null = null;
  private inflight: Promise<SyncSummary> | null = null;
  private inflightRequest: RunRequest | null = null;
  private pendingRuns: PendingRun[] = [];
  private scheduler: SchedulerState | null = null;
  /** Runs between their `started` and `finished` events. */
  private activeRuns = 0;

  constructor(options: InsightsEngineOptions) {
    this.driver = options.driver;
    this.store = new InsightsStore(options.driver);
    this.ruleFiles = options.ruleFiles;
    this.templateRules = options.templateRules ?? null;
    this.fetcher = options.fetch;
    this.gitlab = options.gitlab;
    this.projectIds = [...new Set(options.projectIds)];
    this.version = options.version;
    this.now = options.now ?? (() => new Date());
    this.reconcileIntervalMs = options.reconcileIntervalMs ?? null;
    this.rules = new RuleStore(options.ruleFiles, {
      template: options.templateRules,
      now: this.now,
    });
  }

  /** Creates or upgrades the schema. Call once before any other method. */
  async init(): Promise<void> {
    await migrate(this.driver);
  }

  // ---- Dashboard ------------------------------------------------------------

  /**
   * Returns the dashboard payload, rebuilt only when its inputs changed. Every
   * call compares the active rule source
   * and file contents plus SQLite's `data_version` (which moves when another
   * connection or process commits) with the cached build. Writes through this
   * engine's own connection (sync commits, reconcile, single-issue sync) do not
   * move `data_version`, so they call `invalidate()` themselves, as do
   * `reprocess()` and callers that need a forced rebuild.
   */
  async getDashboard(): Promise<DashboardPayload> {
    const rules = await this.readRuleSource();
    const key = `${await this.dataVersion()}\0${rules.source}${rules.files
      .map((f) => `\0${f.name}\0${f.text}`)
      .join("")}`;
    if (this.cached?.key === key) return this.cached.payload;
    const entry: CachedDashboard = { key, payload: this.buildDashboard(rules) };
    this.cached = entry;
    entry.payload.catch(() => {
      if (this.cached === entry) this.cached = null;
    });
    return entry.payload;
  }

  /** Drops the cached payload; a build already running is not cached. */
  invalidate(): void {
    this.cached = null;
  }

  /** What `POST /api/admin/run/processor` does: processing is derived on read, so only the cache is dropped. */
  reprocess(): void {
    this.invalidate();
  }

  private async dataVersion(): Promise<number> {
    const rows = await this.driver.query<{ data_version: number }>("PRAGMA data_version");
    return rows[0]?.data_version ?? 0;
  }

  private async buildDashboard(rules: RuleSource): Promise<DashboardPayload> {
    const now = this.now();
    const [issues, labels, projects, histories, mergeRequests] = await Promise.all([
      this.store.listIssues(),
      this.store.listLabels(),
      this.store.listProjects(),
      this.store.listIssueHistories(),
      this.store.listMergeRequests(),
    ]);
    return buildDashboardPayload({
      issues,
      histories,
      mergeRequests,
      labels,
      ruleSet: loadRules(rules.files),
      now,
      syncStatus: this.toSyncStatus(projects),
      version: this.version,
    });
  }

  /**
   * An empty `projects` table means no sync ever ran, which maps to
   * `buildSyncStatus(null, ...)` ("No sync data"). Any rows (even failed projects) map to a project list.
   */
  private toSyncStatus(projects: readonly ProjectSyncRow[]): SyncStatus {
    if (projects.length === 0) return buildSyncStatus(null, null);
    return buildSyncStatus(
      projects.map((p) => ({
        project_id: p.id,
        last_updated_at: p.last_issue_updated_at,
        last_sync_at: p.last_sync_at,
        issue_count: p.issue_count,
        last_error: p.last_error,
      })),
      this.lastFullSyncAt(projects),
    );
  }

  /**
   * The oldest `last_reconciled_at` across the tracked projects that have
   * stored issues, or null when any of them was never reconciled (or none
   * qualifies). Reconcile is per project, and the data is only as verified as
   * its least recently verified project. A project without issues has nothing to
   * verify and is ignored.
   */
  private lastFullSyncAt(projects: readonly ProjectSyncRow[]): string | null {
    const tracked = this.trackedRows(projects).filter((p) => p.issue_count > 0);
    if (tracked.length === 0) return null;
    let oldest: string | null = null;
    for (const { last_reconciled_at: at } of tracked) {
      if (at === null) return null;
      if (oldest === null || Date.parse(at) < Date.parse(oldest)) oldest = at;
    }
    return oldest;
  }

  /** The stored rows of the tracked projects; configured ids that never synced have no row. */
  private trackedRows(projects: readonly ProjectSyncRow[]): ProjectSyncRow[] {
    return this.projectIds.length > 0
      ? projects.filter((p) => this.projectIds.includes(p.id))
      : projects.filter((p) => p.last_sync_at !== null);
  }

  /** Mirrors `resolve_rules_path`: the user's files, else the template's. */
  private async readRuleSource(): Promise<RuleSource> {
    let source: RuleSource["source"] = "user";
    let store = this.ruleFiles;
    let names = await store.list();
    if (names.length === 0 && this.templateRules !== null) {
      source = "template";
      store = this.templateRules;
      names = await store.list();
    }
    const files: RuleFile[] = [];
    for (const name of names) {
      const text = await store.read(name);
      if (text !== null) files.push({ name, text });
    }
    return { source, files };
  }

  /**
   * Compares the active rules with a draft of rule set `name` over the stored
   * issues, as `POST /api/admin/rules/{name}/preview` does. Validation of the
   * draft is the caller's job (`rules.validateDraft`).
   *
   * `/preview` requires the rule set to exist. With `allowNew`, a valid name
   * without a file previews as a new rule set (`saved` is null), which is what
   * the import preview does.
   *
   * @throws InvalidRuleSetNameError for a bad `name`
   * @throws RuleSetNotFoundError for an unknown `name` unless `allowNew`
   * @throws ConfigurationConflictError, RuleYamlParseError as `previewImpact`
   */
  async previewRule(
    name: string,
    draft: DomainRule | string,
    options: { allowNew?: boolean } = {},
  ): Promise<ImpactSummary> {
    try {
      await this.rules.checkExists(name);
    } catch (error) {
      if (!(options.allowNew && error instanceof RuleSetNotFoundError)) throw error;
    }
    const [issues, listing, rules] = await Promise.all([
      this.store.listIssues(),
      this.rules.listRuleSets(),
      this.readRuleSource(),
    ]);
    const issuesByProject = new Map<number, RawIssue[]>();
    for (const issue of issues) {
      const group = issuesByProject.get(issue.project_id);
      if (group) group.push(issue);
      else issuesByProject.set(issue.project_id, [issue]);
    }
    const others = new Map<string, DomainRule>();
    let saved: DomainRule | null = null;
    for (const stored of listing.ruleSets) {
      if (stored.name === name) saved = stored.rule;
      else others.set(stored.name, stored.rule);
    }
    return previewImpact({
      issuesByProject,
      current: loadRules(rules.files),
      name,
      draft,
      others,
      saved,
      now: this.now(),
    });
  }

  // ---- Live GitLab ----------------------------------------------------------

  /**
   * A client that uses `userToken` when given, else the configured token.
   *
   * @throws Error when neither token is available
   */
  gitlabClient(userToken?: string | null): GitLabClient {
    const token = userToken ? userToken : this.gitlab.token;
    if (!token) throw new Error("No GitLab token is configured.");
    return new GitLabClient({ baseUrl: this.gitlab.baseUrl, token, fetch: this.fetcher, groupIds: this.groupIds });
  }

  /** Whether the project has stored issues (`_is_tracked`). */
  isTracked(projectId: number): Promise<boolean> {
    return this.store.hasIssues(projectId);
  }

  /** Issues whose description matches `query`, with highlighted snippets (`InsightsStore.searchIssueText`). */
  searchIssueText(query: string, limit?: number): Promise<{ id: number; snippet: string }[]> {
    return this.store.searchIssueText(query, limit);
  }

  /** Ids of the issues whose description matches `query`, uncapped without `limit` (`InsightsStore.searchIssueTextIds`). */
  searchIssueTextIds(query: string, limit?: number): Promise<number[]> {
    return this.store.searchIssueTextIds(query, limit);
  }

  /** Snippets of `query` for the given issue ids (`InsightsStore.issueTextSnippets`). */
  issueTextSnippets(query: string, ids: readonly number[]): Promise<Map<number, string>> {
    return this.store.issueTextSnippets(query, ids);
  }

  /** The stored issue (with its description), or null when it is not in the store. */
  async getStoredIssue(projectId: number, iid: number): Promise<RawIssue | null> {
    const issues = await this.store.listIssues(projectId);
    return issues.find((issue) => issue.iid === iid) ?? null;
  }

  /** The stored project rows (id, path, sync state). */
  listStoredProjects(): Promise<ProjectSyncRow[]> {
    return this.store.listProjects();
  }

  /** Fetches one issue with its hierarchy into the store and drops the cached payload. */
  async syncSingleIssue(projectId: number, iid: number): Promise<RawIssue> {
    try {
      return await this.syncer().syncSingleIssue(projectId, iid);
    } finally {
      this.invalidate();
    }
  }

  // ---- Sync -----------------------------------------------------------------

  /**
   * Runs Tier 0 pre-flight, Tier 1 delta for the changed projects, then Tier 2
   * reconcile for projects where `reconcile` is set or the reconcile interval
   * elapsed. With `projectIds` the run covers exactly those projects and
   * reconciles only when `reconcile` is true.
   *
   * Single-flight: a call that the run in progress already covers (every
   * project it asks for, and reconcile if it asks for it) joins that run and
   * its result. Any other call waits for the run in progress (and earlier
   * waiting calls) and then triggers one run of its own; equal waiting calls
   * share it. So a restricted call during an unrestricted run joins it, a
   * restricted call during a run for other projects runs after it, and a
   * `reconcile: true` call during a run without reconcile gets one forced run
   * after it. A later caller's `signal` and `onProgress` are ignored (use
   * `subscribe`). Per-project failures are reported in the summary.
   *
   * @throws Error when no project is tracked, no token is configured, or the
   *   store fails
   */
  sync(options: InsightsSyncOptions = {}): Promise<SyncSummary> {
    const request: RunRequest = {
      scope:
        options.projectIds === undefined
          ? null
          : [...new Set(options.projectIds)].sort((a, b) => a - b),
      reconcile: options.reconcile === true,
    };
    if (this.inflight === null || this.inflightRequest === null) {
      return this.startSync(request, options);
    }
    if (covers(this.inflightRequest, request)) return this.inflight;
    const waiting = this.pendingRuns.find((p) => covers(p, request));
    if (waiting) return waiting.promise;

    const after = this.pendingRuns.at(-1)?.promise ?? this.inflight;
    const promise: Promise<SyncSummary> = after
      .catch(() => undefined)
      .then(() => {
        this.pendingRuns = this.pendingRuns.filter((p) => p.promise !== promise);
        return this.sync({
          reconcile: request.reconcile,
          ...(request.scope === null ? {} : { projectIds: [...request.scope] }),
        });
      });
    this.pendingRuns.push({ ...request, promise });
    return promise;
  }

  private startSync(request: RunRequest, options: InsightsSyncOptions): Promise<SyncSummary> {
    const run = this.runSync(options, request).finally(() => {
      this.inflight = null;
      this.inflightRequest = null;
    });
    this.inflight = run;
    this.inflightRequest = request;
    return run;
  }

  private async runSync(options: InsightsSyncOptions, request: RunRequest): Promise<SyncSummary> {
    const summary = emptySummary();
    const startedAt = this.now().getTime();
    this.emit({ type: "started" });
    this.activeRuns += 1;
    try {
      const tracked =
        request.scope === null
          ? await this.trackedProjects()
          : request.scope.map((id): SyncProject => ({ id }));
      if (tracked.length === 0) {
        throw new Error(request.scope === null ? NO_PROJECTS_MESSAGE : "No projects to sync.");
      }
      const syncer = this.syncer();

      const changed = await syncer.preflightCheck(tracked);
      const changedIds = new Set(changed.map((p) => p.id));
      const results = await syncer.syncDelta(changed, {
        signal: options.signal,
        onProgress: (progress) => {
          this.invalidate();
          options.onProgress?.(progress);
          this.emit({
            type: "progress",
            done_projects: progress.done_projects,
            total_projects: progress.total_projects,
            updated_issues: progress.updated_issues,
            ...(progress.current_project === null
              ? {}
              : { current_project: progress.current_project }),
          });
        },
      });
      const failed = new Set<number>();
      for (const result of results) {
        summary.updated_issues += result.updated_issues;
        if (result.error !== null) {
          failed.add(result.project_id);
          summary.failed_projects.push({ project_id: result.project_id, error: result.error });
        } else if (result.skipped) {
          summary.skipped_projects.push(result.project_id);
        } else if (!options.signal?.aborted || (await this.syncedSince(result.project_id, startedAt))) {
          summary.synced_projects.push(result.project_id);
        }
      }
      for (const project of tracked) {
        if (!changedIds.has(project.id)) summary.skipped_projects.push(project.id);
      }

      if (!options.signal?.aborted) {
        // Like the collector's `--project-ids`, a restricted run never reconciles unless forced.
        const due =
          request.scope !== null && !request.reconcile
            ? []
            : await this.dueForReconcile(
                tracked.filter((p) => !failed.has(p.id)),
                request.reconcile,
              );
        for (const result of await syncer.reconcile(due)) {
          summary.deleted_issues += result.deleted_issues;
          if (result.error !== null) {
            summary.failed_projects.push({ project_id: result.project_id, error: result.error });
          } else if (!result.skipped) {
            summary.reconciled_projects.push(result.project_id);
          }
        }
        // A project whose delta failed or was skipped (404, seeded data) is not visible: its 404s say nothing about the issues.
        const unreachable = new Set(
          results.filter((r) => r.error !== null || r.skipped).map((r) => r.project_id),
        );
        const reachable = tracked.filter((p) => !unreachable.has(p.id));
        await syncer.syncMergeRequests(reachable, options.signal);
        await syncer.syncIssueHistories(reachable, options.signal);
      }
      this.activeRuns -= 1;
      this.emit({ type: "finished", success: summary.failed_projects.length === 0, summary });
      return summary;
    } catch (error) {
      this.activeRuns -= 1;
      this.emit({ type: "finished", success: false, summary });
      throw error;
    } finally {
      this.invalidate();
    }
  }

  /** A delta stopped by an abort leaves `last_sync_at` untouched; a finished one sets it. */
  private async syncedSince(projectId: number, startedAt: number): Promise<boolean> {
    const at = (await this.store.getProject(projectId))?.last_sync_at ?? null;
    return at !== null && Date.parse(at) >= startedAt;
  }

  private syncer(): SmartSyncEngine {
    return new SmartSyncEngine({
      client: this.gitlabClient(),
      store: this.store,
      now: this.now,
    });
  }

  /** `projectIds` when set, else the stored projects that synced at least once (`get_tracked_projects`). */
  private async trackedProjects(): Promise<SyncProject[]> {
    if (this.projectIds.length > 0) return this.projectIds.map((id) => ({ id }));
    const rows = this.trackedRows(await this.store.listProjects());
    return rows.map((row) => ({
      id: row.id,
      ...(row.path_with_namespace ? { fullPath: row.path_with_namespace } : {}),
    }));
  }

  /**
   * A project is due when forced, when it was never reconciled, or when the reconcile interval has
   * elapsed since its last reconcile.
   */
  private async dueForReconcile(
    projects: readonly SyncProject[],
    forced: boolean,
  ): Promise<SyncProject[]> {
    if (forced) return [...projects];
    const interval = this.reconcileIntervalMs;
    const nowMs = this.now().getTime();
    const due: SyncProject[] = [];
    for (const project of projects) {
      const at = (await this.store.getProject(project.id))?.last_reconciled_at ?? null;
      if (at === null || (interval !== null && nowMs - Date.parse(at) >= interval)) {
        due.push(project);
      }
    }
    return due;
  }

  // ---- Events ---------------------------------------------------------------

  /** Registers a listener for sync events; returns the function that removes it. */
  subscribe(listener: InsightsListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(event: InsightsEvent): void {
    for (const listener of [...this.listeners]) {
      try {
        listener(event);
      } catch (error) {
        console.error(`Insights event listener failed: ${errorText(error)}`);
      }
    }
  }

  // ---- Scheduler ------------------------------------------------------------

  /**
   * Starts periodic syncs: the first run immediately, then `intervalMs` after
   * each run ends, so runs never overlap (`SyncScheduler.run_forever`).
   * Replaces a running scheduler. `reconcileIntervalMs` becomes the engine's
   * reconcile interval until `stopScheduler`; runs reconcile the projects whose
   * interval elapsed. `last_success` means the run did not throw: per-project
   * failures are in the summary and `projects.last_error`.
   */
  startScheduler(options: SchedulerOptions): void {
    if (!(options.intervalMs > 0)) throw new RangeError("intervalMs must be positive.");
    this.stopScheduler();
    const restoreReconcileMs = this.reconcileIntervalMs;
    this.reconcileIntervalMs = options.reconcileIntervalMs;
    const state: SchedulerState = {
      intervalMs: options.intervalMs,
      timers: options.timers ?? globalTimers,
      stopped: false,
      wake: null,
      timer: null,
      restoreReconcileMs,
      running: false,
      lastStartedAt: null,
      lastFinishedAt: null,
      lastSuccess: null,
      nextRunAt: null,
    };
    this.scheduler = state;
    void this.schedulerLoop(state);
  }

  /**
   * Stops the scheduler and restores the reconcile interval that was in effect
   * before `startScheduler`. A run in progress finishes; no further run starts.
   */
  stopScheduler(): void {
    const state = this.scheduler;
    if (state === null) return;
    state.stopped = true;
    state.nextRunAt = null;
    if (state.timer !== null) state.timers.clearTimeout(state.timer);
    state.wake?.();
    this.reconcileIntervalMs = state.restoreReconcileMs;
    this.scheduler = null;
  }

  /** Scheduler state in the shape of `GET /api/sync/status`. */
  async schedulerStatus(): Promise<SchedulerStatus> {
    const state = this.scheduler;
    if (state === null) {
      return {
        enabled: false,
        interval_minutes: 0,
        full_sync_interval_hours: null,
        running: false,
        last_started_at: null,
        last_finished_at: null,
        last_success: null,
        last_full_sync_at: null,
        next_run_at: null,
      };
    }
    const iso = (date: Date | null): string | null => (date === null ? null : date.toISOString());
    return {
      enabled: true,
      interval_minutes: state.intervalMs / MS_PER_MINUTE,
      full_sync_interval_hours:
        this.reconcileIntervalMs === null ? null : this.reconcileIntervalMs / MS_PER_HOUR,
      // A scheduled run counts as finished once its `finished` event fires,
      // so listeners that re-read the status on that event see `running: false`.
      running: state.running && this.activeRuns > 0,
      last_started_at: iso(state.lastStartedAt),
      last_finished_at: iso(state.lastFinishedAt),
      last_success: state.lastSuccess,
      last_full_sync_at: this.lastFullSyncAt(await this.store.listProjects()),
      next_run_at: iso(state.nextRunAt),
    };
  }

  private async schedulerLoop(state: SchedulerState): Promise<void> {
    while (!state.stopped) {
      state.running = true;
      state.nextRunAt = null;
      state.lastStartedAt = this.now();
      let success = false;
      try {
        await this.sync();
        success = true;
      } catch (error) {
        console.error(`Scheduled sync failed: ${errorText(error)}`);
      } finally {
        state.running = false;
        state.lastFinishedAt = this.now();
        state.lastSuccess = success;
      }
      if (state.stopped) return;
      state.nextRunAt = new Date(this.now().getTime() + state.intervalMs);
      await new Promise<void>((resolve) => {
        state.wake = resolve;
        state.timer = state.timers.setTimeout(resolve, state.intervalMs);
      });
      state.wake = null;
      state.timer = null;
    }
  }
}
