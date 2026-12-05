/** Row-level operations on the seeded projects of a `insights.db`, shared by the seeder and the data manager. */

import type { SqlDriver, SqlParam } from "@insights-for-gitlab/core";

import { UsageError } from "./cli.js";

export interface LocalProjectSummary {
  projectId: number;
  issueCount: number;
  openCount: number;
  closedCount: number;
  assignedCount: number;
  uniqueAssignees: number;
  /** `local` for seeded projects (`local/...` path), `gitlab` for synced ones. */
  source: "local" | "gitlab";
}

export interface DeletedProject {
  projectId: number;
  issues: number;
  milestones: number;
  labels: number;
}

const LOCAL_PATH_PREFIX = "local/";

export const localProjectPath = (projectId: number): string => `${LOCAL_PATH_PREFIX}project-${projectId}`;

/** Projects with at least one stored issue, ordered by ID. */
export async function discoverLocalProjects(driver: SqlDriver): Promise<LocalProjectSummary[]> {
  const rows = await driver.query<{
    project_id: number;
    issue_count: number;
    open_count: number;
    closed_count: number;
    assigned_count: number;
    unique_assignees: number;
    path: string | null;
  }>(
    `SELECT i.project_id AS project_id,
            COUNT(*) AS issue_count,
            SUM(i.state = 'opened') AS open_count,
            SUM(i.state = 'closed') AS closed_count,
            SUM(i.assignee IS NOT NULL) AS assigned_count,
            COUNT(DISTINCT i.assignee) AS unique_assignees,
            p.path_with_namespace AS path
     FROM issues i LEFT JOIN projects p ON p.id = i.project_id
     GROUP BY i.project_id ORDER BY i.project_id`,
  );
  return rows.map((row) => ({
    projectId: row.project_id,
    issueCount: row.issue_count,
    openCount: row.open_count,
    closedCount: row.closed_count,
    assignedCount: row.assigned_count,
    uniqueAssignees: row.unique_assignees,
    source: (row.path ?? "").startsWith(LOCAL_PATH_PREFIX) ? "local" : "gitlab",
  }));
}

/**
 * The given projects that hold data synced from GitLab: a project row with a
 * non-local path, or issues without a project row. Seeding them would replace
 * real data.
 */
export async function findSyncedProjects(driver: SqlDriver, projectIds: readonly number[]): Promise<number[]> {
  const synced: number[] = [];
  for (const projectId of new Set(projectIds)) {
    const params: SqlParam[] = [projectId];
    const project = await driver.query<{ path: string | null }>(
      "SELECT path_with_namespace AS path FROM projects WHERE id = ?",
      params,
    );
    const hasIssues = (await driver.query("SELECT 1 FROM issues WHERE project_id = ? LIMIT 1", params)).length > 0;
    const isSynced = project[0] ? !(project[0].path ?? "").startsWith(LOCAL_PATH_PREFIX) : hasIssues;
    if (isSynced) synced.push(projectId);
  }
  return synced;
}

/** Refuses to replace synced projects unless `force`. */
export async function assertNoSyncedProjects(
  driver: SqlDriver,
  projectIds: readonly number[],
  force: boolean,
): Promise<void> {
  if (force) return;
  const synced = await findSyncedProjects(driver, projectIds);
  if (synced.length > 0) {
    throw new UsageError(
      `Project(s) ${synced.join(", ")} hold data synced from GitLab; seeding would replace it. Pass --force to proceed.`,
    );
  }
}

async function count(driver: SqlDriver, table: string, projectId: number): Promise<number> {
  const rows = await driver.query<{ n: number }>(
    `SELECT COUNT(*) AS n FROM ${table} WHERE project_id = ?`,
    [projectId],
  );
  return rows[0]?.n ?? 0;
}

/**
 * Removes everything stored for the projects: issues, milestones, labels,
 * merge requests, cached issue details, and the sync row.
 *
 * @returns One entry per project that had any stored data.
 */
export async function deleteProjectData(
  driver: SqlDriver,
  projectIds: readonly number[],
): Promise<DeletedProject[]> {
  return driver.transaction(async (tx) => {
    const deleted: DeletedProject[] = [];
    for (const projectId of projectIds) {
      const params: SqlParam[] = [projectId];
      const summary: DeletedProject = {
        projectId,
        issues: await count(tx, "issues", projectId),
        milestones: await count(tx, "milestones", projectId),
        labels: await count(tx, "labels", projectId),
      };
      const known = await tx.query("SELECT 1 FROM projects WHERE id = ?", params);
      await tx.run("DELETE FROM issues WHERE project_id = ?", params);
      await tx.run("DELETE FROM milestones WHERE project_id = ?", params);
      await tx.run("DELETE FROM merge_requests WHERE project_id = ?", params);
      await tx.run("DELETE FROM labels WHERE project_id = ?", params);
      await tx.run("DELETE FROM issue_details_cache WHERE project_id = ?", params);
      await tx.run("DELETE FROM projects WHERE id = ?", params);
      if (summary.issues + summary.milestones + summary.labels > 0 || known.length > 0) deleted.push(summary);
    }
    return deleted;
  });
}
