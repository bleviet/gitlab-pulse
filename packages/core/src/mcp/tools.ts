/**
 * The read-only tools of the MCP server. Every tool answers from the dashboard
 * payload and the SQLite store through `McpEngine`; none calls GitLab.
 */

import type { DashboardPayload, IssueItem } from "../dashboard/types.js";
import { issueSearchText } from "../host/checks.js";
import { SNIPPET_MARK_END, SNIPPET_MARK_START } from "../db/store.js";
import type { InsightsEngine } from "../engine.js";
import { parseUtcMs } from "../rules/enricher.js";
import { Args, ToolInputError } from "./args.js";
import { matchIssues } from "./search.js";

export type McpEngine = Pick<
  InsightsEngine,
  "getDashboard" | "searchIssueTextIds" | "issueTextSnippets" | "getStoredIssue" | "listStoredProjects"
>;

export interface McpToolContext {
  engine: McpEngine;
  now: () => Date;
}

export interface McpTool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  run(args: unknown, context: McpToolContext): Promise<Record<string, unknown>>;
}

const DEFAULT_LIMIT = 25;
const MAX_LIMIT = 100;
const TOP_ASSIGNEES = 10;
const MS_PER_DAY = 86_400_000;

const LIMIT_SCHEMA = {
  type: "integer",
  minimum: 1,
  maximum: MAX_LIMIT,
  default: DEFAULT_LIMIT,
  description: "Maximum number of issues to return.",
};

function schema(properties: Record<string, unknown>, required: string[] = []): Record<string, unknown> {
  return { type: "object", properties, required, additionalProperties: false };
}

function sameText(a: string | null, b: string): boolean {
  return a !== null && a.toLowerCase() === b.toLowerCase();
}

function syncedAt(payload: DashboardPayload): string | null {
  return payload.sync_status.last_sync_at;
}

function brief(issue: IssueItem): Record<string, unknown> {
  return {
    project_id: issue.project_id,
    iid: issue.iid,
    title: issue.title,
    state: issue.state,
    web_url: issue.web_url,
    stage: issue.stage,
    priority: issue.priority,
    assignee: issue.assignee,
    milestone: issue.milestone,
    labels: issue.labels,
    updated_at: issue.updated_at,
    is_stale: issue.is_stale,
    quality_signals: issue.quality_signals,
  };
}

/** The query, checked like the dashboard search box (not blank, at most 500 characters). */
function searchQuery(raw: string | undefined): string | undefined {
  if (raw === undefined) return undefined;
  try {
    return issueSearchText(raw, "query");
  } catch (error) {
    throw new ToolInputError(error instanceof Error ? error.message : "query is invalid.");
  }
}

function plainSnippet(snippet: string): string {
  return snippet.replaceAll(SNIPPET_MARK_START, "**").replaceAll(SNIPPET_MARK_END, "**");
}

/** The parent's iid when the parent is an issue of the same project; epics and other projects' issues give null. */
function sameProjectParent(payload: DashboardPayload, issue: IssueItem): number | null {
  const parent = issue.parent_id;
  if (parent === null) return null;
  return payload.issues.some((other) => other.project_id === issue.project_id && other.iid === parent) ? parent : null;
}

function newestFirst(a: IssueItem, b: IssueItem): number {
  return b.updated_at.localeCompare(a.updated_at);
}

function countBy(issues: readonly IssueItem[], key: (issue: IssueItem) => string): Record<string, number> {
  const counts = new Map<string, number>();
  for (const issue of issues) {
    const name = key(issue);
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  return Object.fromEntries([...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])));
}

const searchIssues: McpTool = {
  name: "search_issues",
  description:
    "Search the synced issues. `query` works like the dashboard search box: a term with `::` or a leading `~` " +
    "is an exact label name (`~bug`, `priority::1`); other words must appear in the title, stage, days in stage, priority, " +
    "contexts, milestone, assignee, or iid, and the description is searched too. Filters narrow the result. " +
    "Use list_values to see valid filter values.",
  inputSchema: schema({
    query: { type: "string", description: "Search text; omit to list the most recently updated issues." },
    state: { type: "string", enum: ["opened", "closed", "all"], default: "opened" },
    label: { type: "string", description: "Exact label name, case-insensitive." },
    milestone: { type: "string", description: "Exact milestone title, case-insensitive." },
    stage: { type: "string", description: "Exact workflow stage name, case-insensitive." },
    assignee: { type: "string", description: "Exact assignee name, case-insensitive." },
    project_id: { type: "integer", minimum: 1, description: "GitLab project id." },
    limit: LIMIT_SCHEMA,
  }),
  async run(raw, { engine }) {
    const args = new Args(raw, ["query", "state", "label", "milestone", "stage", "assignee", "project_id", "limit"]);
    const query = searchQuery(args.string("query"));
    const state = args.enumValue("state", ["opened", "closed", "all"], "opened");
    const label = args.string("label");
    const milestone = args.string("milestone");
    const stage = args.string("stage");
    const assignee = args.string("assignee");
    const projectId = args.integer("project_id", 1, Number.MAX_SAFE_INTEGER);
    const limit = args.integer("limit", 1, MAX_LIMIT) ?? DEFAULT_LIMIT;

    const payload = await engine.getDashboard();
    const candidates = payload.issues.filter(
      (issue) =>
        (state === "all" || issue.state === state) &&
        (label === undefined || issue.labels.some((name) => sameText(name, label))) &&
        (milestone === undefined || sameText(issue.milestone, milestone)) &&
        (stage === undefined || sameText(issue.stage, stage)) &&
        (assignee === undefined || sameText(issue.assignee, assignee)) &&
        (projectId === undefined || issue.project_id === projectId),
    );
    const recent = [...candidates].sort(newestFirst);
    let matches = recent;
    if (query !== undefined) matches = matchIssues(recent, query, await engine.searchIssueTextIds(query));
    const page = matches.slice(0, limit);
    const snippets =
      query === undefined
        ? new Map<number, string>()
        : await engine.issueTextSnippets(query, page.map((issue) => issue.id));
    return {
      synced_at: syncedAt(payload),
      total_matches: matches.length,
      issues: page.map((issue) => {
        const snippet = snippets.get(issue.id);
        return snippet === undefined ? brief(issue) : { ...brief(issue), description_snippet: plainSnippet(snippet) };
      }),
    };
  },
};

const getIssue: McpTool = {
  name: "get_issue",
  description:
    "Get one issue with its stored description, labels, stage, contexts, milestone, assignee, dates, parent (only when it is an " +
    "issue of the same project) and children (iids), and quality signals with hints. Comments are not synced, so they are " +
    "not available.",
  inputSchema: schema(
    {
      project_id: { type: "integer", minimum: 1, description: "GitLab project id." },
      iid: { type: "integer", minimum: 1, description: "Issue number within the project." },
    },
    ["project_id", "iid"],
  ),
  async run(raw, { engine }) {
    const args = new Args(raw, ["project_id", "iid"]);
    const projectId = args.requiredInteger("project_id");
    const iid = args.requiredInteger("iid");
    const payload = await engine.getDashboard();
    const issue = payload.issues.find((item) => item.project_id === projectId && item.iid === iid);
    if (issue === undefined) throw new ToolInputError(`No synced issue ${iid} in project ${projectId}.`);
    const stored = await engine.getStoredIssue(projectId, iid);
    return {
      synced_at: syncedAt(payload),
      project_id: issue.project_id,
      iid: issue.iid,
      title: issue.title,
      state: issue.state,
      web_url: issue.web_url,
      description: stored?.description ?? null,
      work_item_type: issue.work_item_type,
      issue_type: issue.issue_type,
      labels: issue.labels,
      contexts: issue.contexts,
      team: issue.team,
      stage: issue.stage,
      stage_type: issue.stage_type,
      days_in_stage: issue.days_in_stage,
      priority: issue.priority,
      impact: issue.impact,
      assignee: issue.assignee,
      milestone: issue.milestone,
      milestone_due_date: issue.milestone_due_date,
      created_at: issue.created_at,
      updated_at: issue.updated_at,
      closed_at: issue.closed_at,
      age_days: issue.age_days,
      cycle_time: issue.cycle_time,
      is_stale: issue.is_stale,
      parent_iid: sameProjectParent(payload, issue),
      child_iids: issue.child_ids,
      quality_signals: issue.quality_signals,
      quality_hints: issue.quality_hints,
    };
  },
};

const listAttention: McpTool = {
  name: "list_attention",
  description:
    "List issues that need attention: stale ones (no recent activity), ones with data-quality signals (for " +
    "example no assignee or milestone, mixed labels), or both. Each issue carries its signal names and hints.",
  inputSchema: schema({
    kind: { type: "string", enum: ["stale", "quality", "all"], default: "all" },
    limit: LIMIT_SCHEMA,
  }),
  async run(raw, { engine }) {
    const args = new Args(raw, ["kind", "limit"]);
    const kind = args.enumValue("kind", ["stale", "quality", "all"], "all");
    const limit = args.integer("limit", 1, MAX_LIMIT) ?? DEFAULT_LIMIT;
    const payload = await engine.getDashboard();
    const flagged = payload.issues
      .filter(
        (issue) =>
          (kind !== "quality" && issue.is_stale) || (kind !== "stale" && issue.quality_signals.length > 0),
      )
      .sort(newestFirst);
    return {
      synced_at: syncedAt(payload),
      total_matches: flagged.length,
      issues: flagged.slice(0, limit).map((issue) => ({ ...brief(issue), quality_hints: issue.quality_hints })),
    };
  },
};

const summarize: McpTool = {
  name: "summarize",
  description:
    "Count issues, optionally for one milestone, team, or context (exact name, case-insensitive). Returns counts " +
    "by state; for open issues also counts by stage, priority, and issue type, the top 10 assignees, and the " +
    "number of stale, quality-flagged, and overdue ones (milestone due date passed).",
  inputSchema: schema({
    milestone: { type: "string", description: "Exact milestone title." },
    team: { type: "string", description: "Team name from the rules." },
    context: { type: "string", description: "Context name from the rules." },
  }),
  async run(raw, { engine, now }) {
    const args = new Args(raw, ["milestone", "team", "context"]);
    const milestone = args.string("milestone");
    const team = args.string("team");
    const context = args.string("context");
    const payload = await engine.getDashboard();
    const scoped = payload.issues.filter(
      (issue) =>
        (milestone === undefined || sameText(issue.milestone, milestone)) &&
        (team === undefined || sameText(issue.team, team)) &&
        (context === undefined || issue.contexts.some((name) => sameText(name, context))),
    );
    const open = scoped.filter((issue) => issue.state === "opened");
    const nowMs = now().getTime();
    const assignees = Object.entries(countBy(open, (issue) => issue.assignee))
      .slice(0, TOP_ASSIGNEES)
      .map(([name, count]) => ({ assignee: name, open_issues: count }));
    return {
      synced_at: syncedAt(payload),
      filters: { milestone: milestone ?? null, team: team ?? null, context: context ?? null },
      total_issues: scoped.length,
      by_state: countBy(scoped, (issue) => issue.state),
      open: {
        by_stage: countBy(open, (issue) => issue.stage),
        by_priority: countBy(open, (issue) => issue.priority || "Unset"),
        by_issue_type: countBy(open, (issue) => issue.issue_type ?? "(none)"),
        top_assignees: assignees,
        stale: open.filter((issue) => issue.is_stale).length,
        with_quality_signals: open.filter((issue) => issue.quality_signals.length > 0).length,
        overdue: open.filter(
          (issue) =>
            issue.milestone_due_date !== null && parseUtcMs(issue.milestone_due_date) + MS_PER_DAY <= nowMs,
        ).length,
      },
    };
  },
};

const listValues: McpTool = {
  name: "list_values",
  description:
    "List the values that filters accept: projects (id and path), milestones, workflow stages, teams, contexts, " +
    "and label names. Call it first when you do not know exact names.",
  inputSchema: schema({}),
  async run(raw, { engine }) {
    new Args(raw, []);
    const [payload, projects] = await Promise.all([engine.getDashboard(), engine.listStoredProjects()]);
    const labels = new Set<string>(Object.keys(payload.label_styles));
    for (const issue of payload.issues) for (const name of issue.labels) labels.add(name);
    return {
      synced_at: syncedAt(payload),
      projects: projects.map((project) => ({ id: project.id, path: project.path_with_namespace })),
      milestones: payload.filter_options.milestones,
      stages: payload.stages.map((stage) => stage.name),
      teams: payload.filter_options.teams,
      contexts: payload.filter_options.contexts,
      labels: [...labels].sort((a, b) => a.localeCompare(b)),
    };
  },
};

export const MCP_TOOLS: readonly McpTool[] = [searchIssues, getIssue, listAttention, summarize, listValues];
