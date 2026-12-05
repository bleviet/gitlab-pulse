import type { SqlDriver, SqlParam } from "../adapters.js";
import type {
  IssueDetailsCacheRow,
  IssueHistoryEvent,
  ProjectSyncRow,
  RawIssue,
  RawLabel,
  RawMergeRequest,
  RawMilestone,
} from "../types.js";

/** An open issue whose stage history is missing or was fetched for an older version of it. */
export interface PendingIssueHistory {
  id: number;
  project_id: number;
  iid: number;
  updated_at: string;
}

/** An open merge request whose links to issues were never read or were read for an older version of it. */
export interface PendingMergeRequestLinks {
  id: number;
  project_id: number;
  iid: number;
  updated_at: string;
}

type MergeRequestRow = Omit<RawMergeRequest, "draft" | "assignees" | "reviewers" | "issue_ids"> & {
  draft: number;
  assignees_json: string;
  reviewers_json: string;
  issue_ids_json: string;
};

type IssueRow = Omit<RawIssue, "labels" | "child_ids"> & { labels_json: string };

type ProjectPatch = Partial<Omit<ProjectSyncRow, "id" | "issue_count">>;

const PROJECT_PATCH_COLUMNS = [
  "path_with_namespace",
  "name",
  "last_issue_updated_at",
  "last_sync_at",
  "last_reconciled_at",
  "labels_etag",
  "milestones_etag",
  "last_delta_count",
  "last_error",
] as const satisfies readonly (keyof ProjectPatch)[];

const UPSERT_ISSUE_SQL = `
INSERT INTO issues (
  id, iid, project_id, title, description, state, created_at, updated_at,
  closed_at, labels_json, work_item_type, parent_id, web_url, assignee,
  milestone, milestone_id, milestone_due_date, milestone_start_date
) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
ON CONFLICT(id) DO UPDATE SET
  iid = excluded.iid,
  project_id = excluded.project_id,
  title = excluded.title,
  description = excluded.description,
  state = excluded.state,
  created_at = excluded.created_at,
  updated_at = excluded.updated_at,
  closed_at = excluded.closed_at,
  labels_json = excluded.labels_json,
  work_item_type = excluded.work_item_type,
  parent_id = excluded.parent_id,
  web_url = excluded.web_url,
  assignee = excluded.assignee,
  milestone = excluded.milestone,
  milestone_id = excluded.milestone_id,
  milestone_due_date = excluded.milestone_due_date,
  milestone_start_date = excluded.milestone_start_date`;

function issueParams(i: RawIssue): SqlParam[] {
  return [
    i.id,
    i.iid,
    i.project_id,
    i.title,
    i.description,
    i.state,
    i.created_at,
    i.updated_at,
    i.closed_at,
    JSON.stringify(i.labels),
    i.work_item_type,
    i.parent_id,
    i.web_url,
    i.assignee,
    i.milestone,
    i.milestone_id,
    i.milestone_due_date,
    i.milestone_start_date,
  ];
}

async function ensureProject(db: SqlDriver, projectId: number): Promise<void> {
  await db.run("INSERT OR IGNORE INTO projects (id) VALUES (?)", [projectId]);
}

async function refreshIssueCount(db: SqlDriver, projectId: number): Promise<void> {
  await ensureProject(db, projectId);
  await db.run(
    `UPDATE projects
     SET issue_count = (SELECT COUNT(*) FROM issues WHERE project_id = ?)
     WHERE id = ?`,
    [projectId, projectId],
  );
}

async function upsertIssuesOn(db: SqlDriver, issues: RawIssue[]): Promise<void> {
  const affected = new Set<number>();
  for (const issue of issues) {
    const prior = await db.query<{ project_id: number }>(
      "SELECT project_id FROM issues WHERE id = ?",
      [issue.id],
    );
    if (prior[0]) affected.add(prior[0].project_id);
    affected.add(issue.project_id);
    // A row with a new id but an existing (project_id, iid) replaces the old one.
    await db.run("DELETE FROM issues WHERE project_id = ? AND iid = ? AND id <> ?", [
      issue.project_id,
      issue.iid,
      issue.id,
    ]);
    await db.run(UPSERT_ISSUE_SQL, issueParams(issue));
  }
  for (const projectId of affected) {
    await refreshIssueCount(db, projectId);
  }
}

async function upsertProjectOn(
  db: SqlDriver,
  projectId: number,
  patch: ProjectPatch,
): Promise<void> {
  await ensureProject(db, projectId);
  const columns = PROJECT_PATCH_COLUMNS.filter((c) => patch[c] !== undefined);
  if (columns.length === 0) return;
  const assignments = columns.map((c) => `${c} = ?`).join(", ");
  const params = columns.map((c) => patch[c] as SqlParam);
  await db.run(`UPDATE projects SET ${assignments} WHERE id = ?`, [...params, projectId]);
}

/** Delimiters of the highlighted parts of a snippet; control characters never occur in markdown text. */
export const SNIPPET_MARK_START = "\u0002";
export const SNIPPET_MARK_END = "\u0003";

/** Most hits `searchIssueText` returns by default, and the cap of the dashboard search. */
export const ISSUE_TEXT_HIT_LIMIT = 200;

/** The shortest term the trigram index can match. */
const MIN_TEXT_TERM_LENGTH = 3;

/**
 * The FTS5 MATCH expression of a search query, or null when nothing in it can
 * be searched in descriptions. Label terms (`::` or a leading `~`) belong to
 * the client-side search, and terms under three characters have no trigram.
 * Each remaining term is a quoted string, all of them ANDed.
 */
export function issueTextMatch(query: string): string | null {
  const terms = query
    .split(/\s+/)
    .filter((term) => term !== "" && !term.includes("::") && !term.startsWith("~"))
    .filter((term) => [...term].length >= MIN_TEXT_TERM_LENGTH)
    .map((term) => `"${term.replaceAll('"', '""')}"`);
  return terms.length === 0 ? null : terms.join(" AND ");
}

function toIssue(row: IssueRow, childIds: number[]): RawIssue {
  const { labels_json, ...rest } = row;
  return { ...rest, labels: JSON.parse(labels_json) as string[], child_ids: childIds };
}

export class InsightsStore {
  constructor(private readonly driver: SqlDriver) {}

  /** Inserts or updates issues by global `id`. */
  async upsertIssues(issues: RawIssue[]): Promise<void> {
    if (issues.length === 0) return;
    await this.driver.transaction((tx) => upsertIssuesOn(tx, issues));
  }

  async deleteIssues(projectId: number, ids: number[]): Promise<void> {
    await this.driver.transaction(async (tx) => {
      for (const id of ids) {
        await tx.run("DELETE FROM issues WHERE project_id = ? AND id = ?", [projectId, id]);
      }
      await refreshIssueCount(tx, projectId);
    });
  }

  /**
   * Lists issues ordered by `id`. `parent_id` and `child_ids` are
   * project-scoped IIDs. `child_ids` is derived from `parent_id` within the same
   * project, sorted ascending. Children in other projects are not listed:
   * GraphQL reports them with ambiguous IIDs.
   */
  async listIssues(projectId?: number): Promise<RawIssue[]> {
    const scoped = projectId !== undefined;
    const params: SqlParam[] = scoped ? [projectId] : [];
    const rows = await this.driver.query<IssueRow>(
      `SELECT id, iid, project_id, title, description, state, created_at, updated_at,
              closed_at, labels_json, work_item_type, parent_id, web_url, assignee,
              milestone, milestone_id, milestone_due_date, milestone_start_date
       FROM issues ${scoped ? "WHERE project_id = ?" : ""} ORDER BY id`,
      params,
    );
    const links = await this.driver.query<{
      project_id: number;
      parent_iid: number;
      child_iid: number;
    }>(
      `SELECT p.project_id AS project_id, p.iid AS parent_iid, c.iid AS child_iid
       FROM issues c
       JOIN issues p ON c.project_id = p.project_id AND c.parent_id = p.iid
       ${scoped ? "WHERE p.project_id = ?" : ""}
       ORDER BY c.iid`,
      params,
    );
    const children = new Map<string, number[]>();
    for (const { project_id, parent_iid, child_iid } of links) {
      const key = `${project_id}:${parent_iid}`;
      const list = children.get(key);
      if (list) list.push(child_iid);
      else children.set(key, [child_iid]);
    }
    return rows.map((row) => toIssue(row, children.get(`${row.project_id}:${row.iid}`) ?? []));
  }

  /**
   * Issues whose description contains every searchable term of `query`, best
   * match first, each with a snippet whose hits are wrapped in
   * {@link SNIPPET_MARK_START} and {@link SNIPPET_MARK_END}. Empty when the
   * query has no searchable term or the SQLite build has no FTS5.
   */
  async searchIssueText(query: string, limit = ISSUE_TEXT_HIT_LIMIT): Promise<{ id: number; snippet: string }[]> {
    const match = issueTextMatch(query);
    if (match === null) return [];
    try {
      return await this.driver.query<{ id: number; snippet: string }>(
        `SELECT rowid AS id, snippet(issues_fts, 0, ?, ?, '…', 12) AS snippet
         FROM issues_fts WHERE issues_fts MATCH ? ORDER BY rank LIMIT ?`,
        [SNIPPET_MARK_START, SNIPPET_MARK_END, match, limit],
      );
    } catch (error) {
      if (error instanceof Error && /no such table/i.test(error.message)) return [];
      throw error;
    }
  }

  /** Ids of the issues whose description matches `query`, best match first; no snippets, no cap unless `limit` is given. */
  async searchIssueTextIds(query: string, limit?: number): Promise<number[]> {
    const match = issueTextMatch(query);
    if (match === null) return [];
    try {
      const rows = await this.driver.query<{ id: number }>(
        `SELECT rowid AS id FROM issues_fts WHERE issues_fts MATCH ? ORDER BY rank${limit === undefined ? "" : " LIMIT ?"}`,
        limit === undefined ? [match] : [match, limit],
      );
      return rows.map((row) => row.id);
    } catch (error) {
      if (error instanceof Error && /no such table/i.test(error.message)) return [];
      throw error;
    }
  }

  /** The snippets of `query` for the given issue ids only, keyed by issue id. */
  async issueTextSnippets(query: string, ids: readonly number[]): Promise<Map<number, string>> {
    const match = issueTextMatch(query);
    const snippets = new Map<number, string>();
    if (match === null || ids.length === 0) return snippets;
    try {
      const rows = await this.driver.query<{ id: number; snippet: string }>(
        `SELECT rowid AS id, snippet(issues_fts, 0, ?, ?, '…', 12) AS snippet
         FROM issues_fts WHERE issues_fts MATCH ? AND rowid IN (${ids.map(() => "?").join(", ")})`,
        [SNIPPET_MARK_START, SNIPPET_MARK_END, match, ...ids],
      );
      for (const row of rows) snippets.set(row.id, row.snippet);
    } catch (error) {
      if (error instanceof Error && /no such table/i.test(error.message)) return snippets;
      throw error;
    }
    return snippets;
  }

  async replaceLabels(projectId: number, labels: RawLabel[]): Promise<void> {
    await this.driver.transaction(async (tx) => {
      await tx.run("DELETE FROM labels WHERE project_id = ?", [projectId]);
      for (const l of labels) {
        await tx.run(
          `INSERT INTO labels (project_id, id, name, color, text_color, description)
           VALUES (?, ?, ?, ?, ?, ?)`,
          [projectId, l.id, l.name, l.color, l.text_color ?? "#FFFFFF", l.description],
        );
      }
    });
  }

  async listLabels(projectId?: number): Promise<RawLabel[]> {
    const scoped = projectId !== undefined;
    return this.driver.query<RawLabel>(
      `SELECT id, name, color, description, project_id, text_color
       FROM labels ${scoped ? "WHERE project_id = ?" : ""} ORDER BY project_id, name`,
      scoped ? [projectId] : [],
    );
  }

  async replaceMilestones(projectId: number, milestones: RawMilestone[]): Promise<void> {
    await this.driver.transaction(async (tx) => {
      await tx.run("DELETE FROM milestones WHERE project_id = ?", [projectId]);
      for (const m of milestones) {
        await tx.run(
          `INSERT INTO milestones (
             id, iid, project_id, title, description, state, start_date, due_date,
             created_at, updated_at, web_url
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            m.id,
            m.iid,
            projectId,
            m.title,
            m.description,
            m.state,
            m.start_date,
            m.due_date,
            m.created_at,
            m.updated_at,
            m.web_url,
          ],
        );
      }
    });
  }

  async listMilestones(projectId?: number): Promise<RawMilestone[]> {
    const scoped = projectId !== undefined;
    return this.driver.query<RawMilestone>(
      `SELECT id, iid, project_id, title, description, state, due_date, start_date,
              created_at, updated_at, web_url
       FROM milestones ${scoped ? "WHERE project_id = ?" : ""} ORDER BY id`,
      scoped ? [projectId] : [],
    );
  }

  /**
   * Replaces the open merge requests of a project in one transaction. A row that
   * still exists keeps its `issue_ids` and `issues_updated_at` (the links are read
   * again only once it changed); those of the given rows are ignored.
   */
  async replaceMergeRequests(projectId: number, mergeRequests: RawMergeRequest[]): Promise<void> {
    await this.driver.transaction(async (tx) => {
      const kept = new Map(
        (
          await tx.query<{ id: number; issue_ids_json: string; issues_updated_at: string | null }>(
            "SELECT id, issue_ids_json, issues_updated_at FROM merge_requests WHERE project_id = ?",
            [projectId],
          )
        ).map((row) => [row.id, row]),
      );
      await tx.run("DELETE FROM merge_requests WHERE project_id = ?", [projectId]);
      for (const m of mergeRequests) {
        const links = kept.get(m.id);
        await tx.run(
          `INSERT INTO merge_requests (
             id, iid, project_id, title, draft, author, assignees_json, reviewers_json, reference,
             web_url, created_at, updated_at, issue_ids_json, issues_updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            m.id,
            m.iid,
            projectId,
            m.title,
            m.draft ? 1 : 0,
            m.author,
            JSON.stringify(m.assignees),
            JSON.stringify(m.reviewers),
            m.reference,
            m.web_url,
            m.created_at,
            m.updated_at,
            links?.issue_ids_json ?? "[]",
            links?.issues_updated_at ?? null,
          ],
        );
      }
    });
  }

  /** The stored open merge requests, ordered by `id`. */
  async listMergeRequests(projectId?: number): Promise<RawMergeRequest[]> {
    const scoped = projectId !== undefined;
    const rows = await this.driver.query<MergeRequestRow>(
      `SELECT id, iid, project_id, title, draft, author, assignees_json, reviewers_json, reference,
              web_url, created_at, updated_at, issue_ids_json, issues_updated_at
       FROM merge_requests ${scoped ? "WHERE project_id = ?" : ""} ORDER BY id`,
      scoped ? [projectId] : [],
    );
    return rows.map(({ draft, assignees_json, reviewers_json, issue_ids_json, ...rest }) => ({
      ...rest,
      draft: draft !== 0,
      assignees: JSON.parse(assignees_json) as string[],
      reviewers: JSON.parse(reviewers_json) as string[],
      issue_ids: JSON.parse(issue_ids_json) as number[],
    }));
  }

  /** How many open merge requests are stored for the project, and the newest `updated_at` among them. */
  async mergeRequestState(projectId: number): Promise<{ count: number; newest_updated_at: string | null }> {
    const rows = await this.driver.query<{ count: number; newest_updated_at: string | null }>(
      `SELECT COUNT(*) AS count, MAX(updated_at) AS newest_updated_at
       FROM merge_requests WHERE project_id = ?`,
      [projectId],
    );
    return rows[0] ?? { count: 0, newest_updated_at: null };
  }

  /** Merge requests of the given projects whose links were never read or are older than the merge request, newest first. */
  async listMergeRequestsNeedingLinks(
    projectIds: readonly number[],
    limit: number,
  ): Promise<PendingMergeRequestLinks[]> {
    if (projectIds.length === 0) return [];
    return this.driver.query<PendingMergeRequestLinks>(
      `SELECT id, project_id, iid, updated_at
       FROM merge_requests
       WHERE project_id IN (${projectIds.map(() => "?").join(", ")})
         AND (issues_updated_at IS NULL OR issues_updated_at <> updated_at)
       ORDER BY updated_at DESC, id
       LIMIT ?`,
      [...projectIds, limit],
    );
  }

  /** Stores the issues a merge request relates to as of `mergeRequestUpdatedAt`. */
  async saveMergeRequestLinks(
    id: number,
    mergeRequestUpdatedAt: string,
    issueIds: readonly number[],
  ): Promise<void> {
    await this.driver.run(
      "UPDATE merge_requests SET issue_ids_json = ?, issues_updated_at = ? WHERE id = ?",
      [JSON.stringify(issueIds), mergeRequestUpdatedAt, id],
    );
  }

  async getProject(projectId: number): Promise<ProjectSyncRow | null> {
    const rows = await this.driver.query<ProjectSyncRow>(
      "SELECT * FROM projects WHERE id = ?",
      [projectId],
    );
    return rows[0] ?? null;
  }

  /** Lists every project row ordered by id. */
  async listProjects(): Promise<ProjectSyncRow[]> {
    return this.driver.query<ProjectSyncRow>("SELECT * FROM projects ORDER BY id");
  }

  /** Whether the project has at least one stored issue. */
  async hasIssues(projectId: number): Promise<boolean> {
    const rows = await this.driver.query<{ found: number }>(
      "SELECT 1 AS found FROM issues WHERE project_id = ? LIMIT 1",
      [projectId],
    );
    return rows.length > 0;
  }

  /**
   * Creates the project row if missing and applies the given fields. Fields
   * left `undefined` are untouched; `null` clears nullable fields.
   * `issue_count` is maintained from the stored issues and cannot be set.
   */
  async upsertProject(projectId: number, patch: ProjectPatch): Promise<void> {
    await upsertProjectOn(this.driver, projectId, patch);
  }

  /**
   * Upserts one page of issues and advances the project's
   * `last_issue_updated_at` cursor in a single transaction: either both are
   * stored or neither is.
   */
  async commitIssuePage(
    projectId: number,
    issues: RawIssue[],
    cursor: string,
  ): Promise<void> {
    await this.driver.transaction(async (tx) => {
      await upsertIssuesOn(tx, issues);
      await upsertProjectOn(tx, projectId, { last_issue_updated_at: cursor });
    });
  }

  /**
   * Open issues of the given projects whose history row is missing or was
   * stored for another `updated_at`, newest `updated_at` first.
   */
  async listIssuesNeedingHistory(
    projectIds: readonly number[],
    limit: number,
  ): Promise<PendingIssueHistory[]> {
    if (projectIds.length === 0) return [];
    return this.driver.query<PendingIssueHistory>(
      `SELECT i.id AS id, i.project_id AS project_id, i.iid AS iid, i.updated_at AS updated_at
       FROM issues i LEFT JOIN issue_history h ON h.issue_id = i.id
       WHERE i.state = 'opened'
         AND i.project_id IN (${projectIds.map(() => "?").join(", ")})
         AND (h.issue_id IS NULL OR h.issue_updated_at <> i.updated_at)
       ORDER BY i.updated_at DESC, i.id
       LIMIT ?`,
      [...projectIds, limit],
    );
  }

  /** Stores the history of one issue as of `issueUpdatedAt`; `null` events mean GitLab has none to give. */
  async saveIssueHistory(
    issueId: number,
    issueUpdatedAt: string,
    events: readonly IssueHistoryEvent[] | null,
  ): Promise<void> {
    await this.driver.run(
      `INSERT INTO issue_history (issue_id, issue_updated_at, events_json)
       VALUES (?, ?, ?)
       ON CONFLICT(issue_id) DO UPDATE SET
         issue_updated_at = excluded.issue_updated_at,
         events_json = excluded.events_json`,
      [issueId, issueUpdatedAt, events === null ? null : JSON.stringify(events)],
    );
  }

  /**
   * The usable histories by issue id: open issues only, with events, and only
   * where the history was stored for the issue's current `updated_at`.
   */
  async listIssueHistories(): Promise<Map<number, IssueHistoryEvent[]>> {
    const rows = await this.driver.query<{ issue_id: number; events_json: string }>(
      `SELECT h.issue_id AS issue_id, h.events_json AS events_json
       FROM issue_history h JOIN issues i ON i.id = h.issue_id
       WHERE i.state = 'opened'
         AND h.events_json IS NOT NULL
         AND h.issue_updated_at = i.updated_at`,
    );
    return new Map(
      rows.map((row) => [row.issue_id, JSON.parse(row.events_json) as IssueHistoryEvent[]]),
    );
  }

  async getIssueDetails(
    projectId: number,
    iid: number,
  ): Promise<IssueDetailsCacheRow | null> {
    const rows = await this.driver.query<IssueDetailsCacheRow>(
      `SELECT project_id, iid, payload_json, fetched_at
       FROM issue_details_cache WHERE project_id = ? AND iid = ?`,
      [projectId, iid],
    );
    return rows[0] ?? null;
  }

  async putIssueDetails(row: IssueDetailsCacheRow): Promise<void> {
    await this.driver.run(
      `INSERT INTO issue_details_cache (project_id, iid, payload_json, fetched_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(project_id, iid) DO UPDATE SET
         payload_json = excluded.payload_json,
         fetched_at = excluded.fetched_at`,
      [row.project_id, row.iid, row.payload_json, row.fetched_at],
    );
  }
}
