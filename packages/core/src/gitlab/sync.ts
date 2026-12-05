import type { InsightsStore } from "../db/store.js";
import type { IssueHistoryEvent, RawIssue, RawMergeRequest } from "../types.js";
import type { GitLabClient } from "./client.js";
import { GitLabApiError, PREFLIGHT_CHUNK_SIZE } from "./client.js";

const DEFAULT_CONCURRENCY = 3;
/** Below this many stored issues the per-row REST confirmation is the only delete guard. */
const MASS_DELETE_MIN_ROWS = 20;
/**
 * Most issues whose stage history one run fetches, over all projects. Each
 * issue costs two requests, so the backlog of an existing database (every open
 * issue lacks a history) is worked off over several runs, newest first, instead
 * of one run that spends thousands of requests.
 */
const HISTORY_ISSUES_PER_RUN = 500;
/**
 * Most merge requests whose links to issues one run reads, over all projects. Each costs
 * one or two requests, so the backlog of an existing database is worked off over several runs.
 */
const MERGE_REQUEST_LINKS_PER_RUN = 200;
/** Most reads of one project's merge request list in a run, when it changes while it is read. */
const MERGE_REQUEST_READS = 3;

/** A project to sync. `fullPath` is looked up (and stored) when omitted. */
export interface SyncProject {
  id: number;
  fullPath?: string;
}

export interface SyncProgress {
  done_projects: number;
  total_projects: number;
  updated_issues: number;
  current_project: number | null;
}

export interface SyncOptions {
  /** Stops between pages; committed pages and the cursor stay intact. */
  signal?: AbortSignal;
  onProgress?: (progress: SyncProgress) => void;
}

export interface ProjectSyncResult {
  project_id: number;
  updated_issues: number;
  /** Set when the project failed; it is also stored in `projects.last_error`. */
  error: string | null;
  /** Set when GitLab has no such project but local issues exist (seeded data). */
  skipped?: true;
}

export interface ReconcileResult {
  project_id: number;
  /** Issues fetched again because they were missing locally or newer remotely. */
  refetched_issues: number;
  deleted_issues: number;
  error: string | null;
  skipped?: true;
}

export interface SmartSyncEngineOptions {
  client: GitLabClient;
  store: InsightsStore;
  now?: () => Date;
  /** Maximum projects processed in parallel. Default 3. */
  concurrency?: number;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Compares at second precision: GraphQL timestamps have no fractional seconds. */
function truncateToSecond(iso: string): number {
  return Math.floor(Date.parse(iso) / 1000);
}

/** Whether two optional timestamps are the same instant; both absent counts as the same. */
function sameTime(a: string | null | undefined, b: string | null | undefined): boolean {
  if (a === null || a === undefined || b === null || b === undefined) return (a ?? null) === (b ?? null);
  return Date.parse(a) === Date.parse(b);
}

/** Runs `fn` over `items` with at most `limit` in flight; results keep input order. */
async function mapLimit<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < items.length) {
      const index = next++;
      results[index] = await fn(items[index] as T);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

/**
 * Tiered sync of GitLab projects into a `InsightsStore`: Tier 0 pre-flight,
 * Tier 1 delta per page with persisted cursors, Tier 2 repair sweep.
 * Callers compose `syncDelta(await preflightCheck(projects))`; `syncDelta`
 * syncs exactly the projects it is given.
 */
export class SmartSyncEngine {
  private readonly client: GitLabClient;
  private readonly store: InsightsStore;
  private readonly now: () => Date;
  private readonly concurrency: number;

  constructor(options: SmartSyncEngineOptions) {
    this.client = options.client;
    this.store = options.store;
    this.now = options.now ?? (() => new Date());
    this.concurrency = options.concurrency ?? DEFAULT_CONCURRENCY;
  }

  /**
   * Tier 0: returns the projects whose newest issue is later than the stored
   * cursor. A project without a cursor, one GitLab does not return, and every
   * project of a chunk whose query fails count as changed, so Tier 1 decides
   * and reports the real error. Timestamps compare at second precision
   * because GraphQL `updatedAt` has no fractional seconds; an update within
   * the cursor's own second is picked up by the next change in the project.
   */
  async preflightCheck(projects: readonly SyncProject[]): Promise<SyncProject[]> {
    const resolved = await mapLimit(projects, this.concurrency, async (project) => {
      try {
        return { project: { id: project.id, fullPath: await this.resolvePath(project) } };
      } catch (error) {
        console.warn(`Could not resolve path for project ${project.id}: ${errorText(error)}`);
        return { project };
      }
    });
    const changed = new Set<number>();
    const byPath = new Map<string, SyncProject>();
    for (const { project } of resolved) {
      if (project.fullPath) byPath.set(project.fullPath, project);
      else changed.add(project.id);
    }
    const paths = [...byPath.keys()];
    for (let i = 0; i < paths.length; i += PREFLIGHT_CHUNK_SIZE) {
      const chunk = paths.slice(i, i + PREFLIGHT_CHUNK_SIZE);
      let latest: Map<string, string | null>;
      try {
        latest = await this.client.latestIssueUpdates(chunk);
      } catch (error) {
        console.warn(`Pre-flight query failed: ${errorText(error)}`);
        for (const path of chunk) changed.add((byPath.get(path) as SyncProject).id);
        continue;
      }
      for (const path of chunk) {
        const project = byPath.get(path) as SyncProject;
        const cursor = (await this.store.getProject(project.id))?.last_issue_updated_at ?? null;
        const newest = latest.get(path);
        if (newest === undefined || cursor === null) changed.add(project.id);
        else if (newest !== null && truncateToSecond(newest) > truncateToSecond(cursor)) {
          changed.add(project.id);
        }
      }
    }
    return resolved.map(({ project }) => project).filter((p) => changed.has(p.id));
  }

  /**
   * Tier 1: fetches issues updated since each project's cursor and commits
   * every page with its cursor in one transaction. A failing project is
   * recorded in `last_error` and skipped; the others continue.
   */
  async syncDelta(
    projects: readonly SyncProject[],
    options: SyncOptions = {},
  ): Promise<ProjectSyncResult[]> {
    const { signal, onProgress } = options;
    let doneProjects = 0;
    let updatedIssues = 0;
    const emit = (current: number | null): void =>
      onProgress?.({
        done_projects: doneProjects,
        total_projects: projects.length,
        updated_issues: updatedIssues,
        current_project: current,
      });

    const client = signal ? this.client.withSignal(signal) : this.client;
    const results = await mapLimit(projects, this.concurrency, async (project) => {
      if (signal?.aborted) return null;
      emit(project.id);
      const result = await this.syncProject(client, project, signal, (count) => {
        updatedIssues += count;
        emit(project.id);
      });
      doneProjects += 1;
      emit(project.id);
      return result;
    });
    return results.filter((r): r is ProjectSyncResult => r !== null);
  }

  /**
   * Tier 2 repair sweep. There is no periodic full sync, so this repairs what
   * delta sync can miss. Per project it reads the stored issues first (so an
   * issue a concurrent delta adds during the sweep is never mistaken for a
   * deletion), lists every remote `id iid updatedAt`, then
   * - refetches issues that are missing locally or newer remotely (with
   *   hierarchy, without touching the cursor), and
   * - deletes stored issues missing remotely once REST confirms 404 or a
   *   different project (moved).
   * If a project with at least 20 stored issues has more than half of them
   * missing, nothing is changed and the project records an error: that
   * pattern means a bad listing, not real deletions. Smaller projects rely on
   * the per-row confirmation alone. A failed sweep or confirmation changes nothing.
   * `last_reconciled_at` is set only on success.
   */
  async reconcile(projects: readonly SyncProject[]): Promise<ReconcileResult[]> {
    return mapLimit(projects, this.concurrency, (project) => this.reconcileProject(project));
  }

  /**
   * Fetches one issue with its hierarchy and upserts it. The project cursor
   * is left alone: moving it to this issue's `updated_at` would skip other
   * issues updated before it.
   */
  async syncSingleIssue(projectId: number, iid: number): Promise<RawIssue> {
    const issue = await this.client.getIssue(projectId, iid);
    const fullPath = await this.refreshPath(this.client, { id: projectId });
    await this.applyHierarchy(this.client, fullPath, [issue]);
    await this.store.upsertIssues([issue]);
    if (issue.state === "opened") {
      try {
        await this.refreshHistory(this.client, issue);
      } catch (error) {
        console.warn(`Failed to fetch history of issue ${projectId}#${iid}: ${errorText(error)}`);
      }
    }
    return issue;
  }

  /**
   * Fetches the stage history of open issues that have none or whose history
   * is older than the issue, at most {@link HISTORY_ISSUES_PER_RUN} per run,
   * newest first. A 404 stores "no events" so the issue is not asked again until
   * it changes. Any other error logs one warning and ends that project for this
   * run; the other projects continue. Like labels and milestones, a failure
   * never fails the sync and is not recorded in `last_error`.
   */
  async syncIssueHistories(projects: readonly SyncProject[], signal?: AbortSignal): Promise<void> {
    const client = signal ? this.client.withSignal(signal) : this.client;
    const stopped = new Set<number>();
    try {
      const pending = await this.store.listIssuesNeedingHistory(
        projects.map((p) => p.id),
        HISTORY_ISSUES_PER_RUN,
      );
      await mapLimit(pending, this.concurrency, async (issue) => {
        if (signal?.aborted || stopped.has(issue.project_id)) return;
        try {
          await this.refreshHistory(client, issue);
        } catch (error) {
          if (signal?.aborted || stopped.has(issue.project_id)) return;
          stopped.add(issue.project_id);
          console.warn(`Failed to fetch issue history for project ${issue.project_id}: ${errorText(error)}`);
        }
      });
    } catch (error) {
      console.warn(`Failed to fetch issue histories: ${errorText(error)}`);
    }
  }

  /**
   * Keeps the open merge requests of the projects current. They change on their own, not with
   * the issues, so this runs for every reachable project, also those pre-flight skipped, and
   * every minute. Page 1 decides: when its `X-Total` equals the stored count and its newest
   * `updated_at` equals the newest stored one, the list is taken as unchanged and no further
   * page is read and nothing is written (the database stays untouched; the engine drops its
   * cached payload at the end of every run anyway). This holds as long as the stored rows are
   * a list GitLab really had, which {@link refreshMergeRequests} makes sure of. Otherwise all
   * pages are read and the stored rows are replaced in one transaction; a page that fails
   * leaves them alone. A 403 or 404 on the list means the project has none (merge
   * requests are disabled or not visible), so its stored rows are deleted.
   *
   * Then the links to issues of at most {@link MERGE_REQUEST_LINKS_PER_RUN} merge requests that
   * are new or changed are read, newest first. Any other error logs one warning and ends that
   * project for this run; like labels and histories it never fails the sync and is not
   * recorded in `last_error`.
   */
  async syncMergeRequests(projects: readonly SyncProject[], signal?: AbortSignal): Promise<void> {
    const client = signal ? this.client.withSignal(signal) : this.client;
    const stopped = new Set<number>();
    const stop = (projectId: number, error: unknown): void => {
      if (signal?.aborted || stopped.has(projectId)) return;
      stopped.add(projectId);
      console.warn(`Failed to sync merge requests of project ${projectId}: ${errorText(error)}`);
    };
    try {
      await mapLimit(projects, this.concurrency, async (project) => {
        if (signal?.aborted) return;
        try {
          await this.refreshMergeRequests(client, project.id);
        } catch (error) {
          stop(project.id, error);
        }
      });
      if (signal?.aborted) return;
      const pending = await this.store.listMergeRequestsNeedingLinks(
        projects.map((p) => p.id).filter((id) => !stopped.has(id)),
        MERGE_REQUEST_LINKS_PER_RUN,
      );
      await mapLimit(pending, this.concurrency, async (mergeRequest) => {
        if (signal?.aborted || stopped.has(mergeRequest.project_id)) return;
        try {
          const issueIds = await client.listMergeRequestIssueIds(mergeRequest.project_id, mergeRequest.iid);
          await this.store.saveMergeRequestLinks(mergeRequest.id, mergeRequest.updated_at, issueIds);
        } catch (error) {
          stop(mergeRequest.project_id, error);
        }
      });
    } catch (error) {
      console.warn(`Failed to sync merge requests: ${errorText(error)}`);
    }
  }

  /**
   * GitLab pages by offset and the list moves while it is read: a merge request updated meanwhile
   * moves to the top and appears on two pages, one merged or closed meanwhile shifts the next page
   * so that an open one is skipped. Rows are therefore collected by id, and when a later page
   * reports another `X-Total` than page 1, or a row already collected, the rows are discarded and
   * the list is read again from page 1, {@link MERGE_REQUEST_READS} reads at most. Storing a
   * shifted list would also make the page 1 check below (count and newest `updated_at`) keep the
   * wrong rows for good, so a changed `X-Total` never stores. A repeated id on the last read does:
   * on a busy project it would otherwise discard every read, and a list at most one row short
   * is better than none (the next run sees another count or newest time and reads again). A list
   * whose `X-Total` keeps changing throws, so the stored rows stay and the next run tries again.
   */
  private async refreshMergeRequests(client: GitLabClient, projectId: number): Promise<void> {
    const stored = await this.store.mergeRequestState(projectId);
    for (let read = 0; read < MERGE_REQUEST_READS; read++) {
      const rows = new Map<number, RawMergeRequest>();
      let total: number | null = null;
      let pages = 0;
      let moved = false;
      try {
        for await (const page of client.listMergeRequestPages(projectId)) {
          if (pages === 0) {
            if (page.total === stored.count && sameTime(page.items[0]?.updated_at, stored.newest_updated_at)) return;
            total = page.total;
          } else if (page.total !== total) {
            moved = true;
            break;
          }
          pages += 1;
          // A row already collected means the list shifted under the read (one updated meanwhile moved
          // to the top), so the rows below it were skipped: read again.
          moved = read < MERGE_REQUEST_READS - 1 && page.items.some((mergeRequest) => rows.has(mergeRequest.id));
          if (moved) break;
          for (const mergeRequest of page.items) rows.set(mergeRequest.id, mergeRequest);
        }
      } catch (error) {
        const none = error instanceof GitLabApiError && (error.status === 403 || error.status === 404);
        if (pages > 0 || !none) throw error;
        if (stored.count > 0) await this.store.replaceMergeRequests(projectId, []);
        return;
      }
      if (!moved) {
        await this.store.replaceMergeRequests(projectId, [...rows.values()]);
        return;
      }
    }
    throw new Error(`the merge request list changed during ${MERGE_REQUEST_READS} reads`);
  }

  private async refreshHistory(
    client: GitLabClient,
    issue: { id: number; project_id: number; iid: number; updated_at: string },
  ): Promise<void> {
    let events: IssueHistoryEvent[] | null;
    try {
      events = await client.listIssueHistory(issue.project_id, issue.iid);
    } catch (error) {
      if (!(error instanceof GitLabApiError) || error.status !== 404) throw error;
      events = null;
    }
    await this.store.saveIssueHistory(issue.id, issue.updated_at, events);
  }

  private async reconcileProject(project: SyncProject): Promise<ReconcileResult> {
    const client = this.client;
    try {
      const fullPath = await this.refreshPath(client, project);
      const stored = await this.store.listIssues(project.id);
      const remote = await client.listIssueSweep(fullPath);

      const storedById = new Map(stored.map((i) => [i.id, i]));
      const remoteIds = new Set(remote.map((r) => r.id));
      const missing = stored.filter((i) => !remoteIds.has(i.id));
      if (stored.length >= MASS_DELETE_MIN_ROWS && missing.length * 2 > stored.length) {
        throw new Error(
          `Full check stopped: ${missing.length} of ${stored.length} stored issues are missing ` +
            "from GitLab; nothing was changed.",
        );
      }

      const stale = remote.filter((r) => {
        const local = storedById.get(r.id);
        return !local || truncateToSecond(r.updated_at) > truncateToSecond(local.updated_at);
      });
      const refetched = await client.listIssuesByIids(
        project.id,
        stale.map((r) => r.iid),
      );
      await this.applyHierarchy(client, fullPath, refetched);
      await this.store.upsertIssues(refetched);

      const gone: number[] = [];
      await mapLimit(missing, this.concurrency, async (row) => {
        try {
          const current = await client.getIssue(project.id, row.iid);
          if (current.project_id !== project.id || current.id !== row.id) gone.push(row.id);
        } catch (error) {
          if (!(error instanceof GitLabApiError) || error.status !== 404) throw error;
          gone.push(row.id);
        }
      });
      if (gone.length > 0) await this.store.deleteIssues(project.id, gone);
      await this.store.upsertProject(project.id, {
        last_reconciled_at: this.now().toISOString(),
      });
      return {
        project_id: project.id,
        refetched_issues: refetched.length,
        deleted_issues: gone.length,
        error: null,
      };
    } catch (error) {
      if (await this.isSeededLocalProject(project.id, error)) {
        return { project_id: project.id, refetched_issues: 0, deleted_issues: 0, error: null, skipped: true };
      }
      return this.recordFailure(project.id, error, { refetched_issues: 0, deleted_issues: 0 });
    }
  }

  private async syncProject(
    client: GitLabClient,
    project: SyncProject,
    signal: AbortSignal | undefined,
    onPage: (count: number) => void,
  ): Promise<ProjectSyncResult> {
    let updated = 0;
    try {
      const fullPath = await this.refreshPath(client, project);
      const cursor = (await this.store.getProject(project.id))?.last_issue_updated_at ?? undefined;
      if (signal?.aborted) return { project_id: project.id, updated_issues: 0, error: null };
      for await (const issues of client.listIssuePages(project.id, cursor)) {
        if (issues.length > 0) {
          await this.applyHierarchy(client, fullPath, issues);
          const newest = issues.reduce((max, i) => (i.updated_at > max ? i.updated_at : max), "");
          await this.store.commitIssuePage(project.id, issues, newest);
          updated += issues.length;
          onPage(issues.length);
        }
        if (signal?.aborted) return { project_id: project.id, updated_issues: updated, error: null };
      }
      await this.syncLabelsAndMilestones(client, project.id);
      await this.store.upsertProject(project.id, {
        last_sync_at: this.now().toISOString(),
        last_delta_count: updated,
        last_error: null,
      });
      return { project_id: project.id, updated_issues: updated, error: null };
    } catch (error) {
      if (signal?.aborted) return { project_id: project.id, updated_issues: updated, error: null };
      if (await this.isSeededLocalProject(project.id, error)) {
        return { project_id: project.id, updated_issues: 0, error: null, skipped: true };
      }
      return this.recordFailure(project.id, error, { updated_issues: updated });
    }
  }

  /** Labels and milestones are lightweight; like the collector, a failure only logs. */
  private async syncLabelsAndMilestones(client: GitLabClient, projectId: number): Promise<void> {
    const stored = await this.store.getProject(projectId);
    try {
      const labels = await client.listLabels(projectId, stored?.labels_etag);
      if (labels.status === "ok") {
        await this.store.replaceLabels(projectId, labels.items);
        await this.store.upsertProject(projectId, { labels_etag: labels.etag });
      }
    } catch (error) {
      console.warn(`Failed to fetch labels for project ${projectId}: ${errorText(error)}`);
    }
    try {
      const milestones = await client.listMilestones(projectId, stored?.milestones_etag);
      if (milestones.status === "ok") {
        await this.store.replaceMilestones(projectId, milestones.items);
        await this.store.upsertProject(projectId, { milestones_etag: milestones.etag });
      }
    } catch (error) {
      console.warn(`Failed to fetch milestones for project ${projectId}: ${errorText(error)}`);
    }
  }

  /** Sets `work_item_type`, `parent_id` and `child_ids` from GraphQL, by IID. Throws on failure. */
  private async applyHierarchy(
    client: GitLabClient,
    fullPath: string,
    issues: RawIssue[],
  ): Promise<void> {
    const hierarchy = await client.fetchHierarchy(
      fullPath,
      issues.map((i) => i.iid),
    );
    for (const issue of issues) {
      const found = hierarchy.get(issue.iid);
      if (!found) continue;
      issue.work_item_type = found.work_item_type;
      issue.parent_id = found.parent_id;
      issue.child_ids = found.child_ids;
    }
  }

  /** Fetches the current path over REST (projects can be renamed or moved) and stores it. */
  private async refreshPath(client: GitLabClient, project: SyncProject): Promise<string> {
    const info = await client.getProject(project.id);
    await this.store.upsertProject(project.id, {
      path_with_namespace: info.path_with_namespace,
      name: info.name,
    });
    return info.path_with_namespace;
  }

  /**
   * Returns a path for the pre-flight query without a request when one is known:
   * a stale path only makes GitLab return no project, which counts as changed.
   */
  private async resolvePath(project: SyncProject): Promise<string> {
    const stored = await this.store.getProject(project.id);
    const known = project.fullPath || stored?.path_with_namespace;
    if (known) {
      if (known !== stored?.path_with_namespace) {
        await this.store.upsertProject(project.id, { path_with_namespace: known });
      }
      return known;
    }
    const info = await this.client.getProject(project.id);
    await this.store.upsertProject(project.id, {
      path_with_namespace: info.path_with_namespace,
      name: info.name,
    });
    return info.path_with_namespace;
  }

  /**
   * A GitLab 404 for a project with stored issues is treated as seeded local
   * data and skipped quietly, like `_should_skip_missing_project` (rule 7).
   */
  private async isSeededLocalProject(projectId: number, error: unknown): Promise<boolean> {
    if (!(error instanceof GitLabApiError) || error.status !== 404) return false;
    const stored = await this.store.getProject(projectId);
    if (!stored || stored.issue_count === 0) return false;
    console.warn(`Skipping project ${projectId}: not found in GitLab, keeping local data.`);
    return true;
  }

  /** Records the failure in `last_error`; a store error here must not reject the whole run. */
  private async recordFailure<T extends object>(
    projectId: number,
    error: unknown,
    partial: T,
  ): Promise<{ project_id: number; error: string } & T> {
    const message = errorText(error);
    console.error(`Failed to sync project ${projectId}: ${message}`);
    try {
      await this.store.upsertProject(projectId, { last_error: message });
    } catch (storeError) {
      console.error(`Could not record error for project ${projectId}: ${errorText(storeError)}`);
    }
    return { project_id: projectId, error: message, ...partial };
  }
}
