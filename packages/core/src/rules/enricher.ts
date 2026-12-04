/**
 * Metrics, classification, workflow stage, and context explosion.
 *
 * A column exists only when its step created it (for example `issue_type`
 * only when the rule classifies a `type` category).
 */

import type { IssueHistoryEvent, IssueState, RawIssue } from "../types.js";
import type { DomainRule } from "./loader.js";
import { hasAnyLabel, matchText } from "./match.js";

export type Cell =
  | string
  | number
  | boolean
  | null
  | readonly string[]
  | readonly number[];

/** One output row; dynamic columns come from classification categories. */
export interface IssueRow {
  id: number;
  iid: number;
  project_id: number;
  title: string;
  state: IssueState;
  created_at: string;
  updated_at: string;
  closed_at: string | null;
  labels: readonly string[];
  description: string | null;
  work_item_type: string;
  parent_id: number | null;
  child_ids: readonly number[];
  web_url: string | null;
  assignee: string | null;
  milestone: string | null;
  milestone_id: number | null;
  milestone_due_date: string | null;
  milestone_start_date: string | null;
  [column: string]: Cell | undefined;
}

const MS_PER_DAY = 86_400_000;
const HAS_ZONE = /(?:Z|[+-]\d{2}(?::?\d{2})?)$/i;

/** Parses an ISO 8601 timestamp; zone-less values are taken as UTC. */
export function parseUtcMs(value: string): number {
  const text = value.trim().replace(" ", "T");
  const zoned = text.includes("T") && !HAS_ZONE.test(text) ? `${text}Z` : text;
  const ms = Date.parse(zoned);
  if (Number.isNaN(ms)) {
    throw new Error(`Cannot parse timestamp: ${value}`);
  }
  return ms;
}

function toUtcIso(value: string): string {
  return new Date(parseUtcMs(value)).toISOString();
}

function toUtcIsoOrNull(value: string | null): string | null {
  return value === null ? null : toUtcIso(value);
}

/** Whole days, rounded toward negative infinity (pandas `.dt.days`). */
function daysBetween(laterMs: number, earlierMs: number): number {
  return Math.floor((laterMs - earlierMs) / MS_PER_DAY);
}

/** Normalizes timestamps to UTC and adds `age_days`, `cycle_time`, `is_stale`. */
export function enrichMetrics(
  issues: readonly RawIssue[],
  rule: DomainRule,
  now: Date,
): IssueRow[] {
  const nowMs = now.getTime();
  const staleThreshold = rule.validation.stale_threshold_days;

  return issues.map((issue) => {
    const createdMs = parseUtcMs(issue.created_at);
    const updatedMs = parseUtcMs(issue.updated_at);
    const closedMs = issue.closed_at === null ? null : parseUtcMs(issue.closed_at);
    return {
      ...issue,
      created_at: new Date(createdMs).toISOString(),
      updated_at: new Date(updatedMs).toISOString(),
      closed_at: closedMs === null ? null : new Date(closedMs).toISOString(),
      milestone_due_date: toUtcIsoOrNull(issue.milestone_due_date),
      milestone_start_date: toUtcIsoOrNull(issue.milestone_start_date),
      age_days: daysBetween(nowMs, createdMs),
      cycle_time: closedMs === null ? null : daysBetween(closedMs, createdMs),
      is_stale:
        issue.state === "opened" &&
        daysBetween(nowMs, updatedMs) > staleThreshold,
    };
  });
}

/**
 * Assigns the first matching value of each classification category (insertion
 * order is precedence) and sets `team`. A rule without classification leaves
 * the rows untouched, without a `team` column.
 */
export function applyClassification(
  rows: readonly IssueRow[],
  rule: DomainRule,
): IssueRow[] {
  if (rows.length === 0 || rule.classification.size === 0) {
    return [...rows];
  }

  const columns = new Map<string, (string | null)[]>();
  for (const [category, values] of rule.classification) {
    const column: (string | null)[] = rows.map(() => null);
    for (const [valueName, match] of values) {
      rows.forEach((row, i) => {
        if (column[i] !== null) {
          return;
        }
        const labelMatch = hasAnyLabel(row.labels, match.labels);
        const titleMatch =
          match.title.length > 0 &&
          match.title.some((pattern) => matchText(row.title, pattern));
        if (labelMatch || titleMatch) {
          column[i] = valueName;
        }
      });
    }
    columns.set(category === "type" ? "issue_type" : category, column);
  }

  return rows.map((row, i) => {
    const out: IssueRow = { ...row };
    for (const [name, column] of columns) {
      out[name] = column[i] ?? null;
    }
    out.team = rule.team;
    return out;
  });
}

/**
 * Ranks `priority` by the position of its value in the rule's
 * `classification.priority`; unset or unknown priorities are null.
 */
export function enrichPriorityRank(
  rows: readonly IssueRow[],
  rule: DomainRule,
): IssueRow[] {
  const priorities = rule.classification.get("priority");
  const ranks = new Map<string, number>(
    [...(priorities?.keys() ?? [])].map((name, i) => [name, i]),
  );
  return rows.map((row) => {
    const priority = row.priority;
    return {
      ...row,
      priority_rank:
        typeof priority === "string" ? (ranks.get(priority) ?? null) : null,
    };
  });
}

/**
 * When the issue entered the stage it has now, replayed backwards from its
 * current labels. `stageOf` maps labels to a stage (the same first-match
 * logic as the row's stage). Events of one timestamp are undone as a group
 * before the stage is compared, because GitLab swaps a scoped label as a
 * remove and an add at one instant. The walk ends at the first group that
 * changes the stage or reopens the issue (before a reopen it was Done); its
 * time is the entry time. Without such a group the issue has been in the
 * stage since `createdAt`.
 */
export function stageEntryTime(
  events: readonly IssueHistoryEvent[],
  currentLabels: readonly string[],
  stageOf: (labels: readonly string[]) => number,
  createdAt: string,
): string {
  const labels = new Set(currentLabels);
  const current = stageOf(currentLabels);
  const newestFirst = events
    .map((event) => ({ event, ms: parseUtcMs(event.created_at) }))
    .sort((a, b) => b.ms - a.ms);
  for (let start = 0; start < newestFirst.length; ) {
    const ms = newestFirst[start]?.ms;
    let reopened = false;
    for (; newestFirst[start]?.ms === ms; start++) {
      const event = (newestFirst[start] as (typeof newestFirst)[number]).event;
      if (event.kind === "reopened") reopened = true;
      else if (event.action === "add") labels.delete(event.label);
      else labels.add(event.label);
    }
    if (reopened || stageOf([...labels]) !== current) return new Date(ms as number).toISOString();
  }
  return createdAt;
}

/**
 * Sets `stage`, `stage_type`, `stage_order`, and `days_in_stage`. The first
 * stage whose labels match wins; closed issues become "Done" after the last
 * stage, but only when the rule defines stages.
 *
 * `days_in_stage` counts from `closed_at` for a closed issue and from the
 * stage entry replayed from `histories` (by issue id) for an open one. An
 * open issue without a history falls back to `updated_at`, which can only be
 * too low: any edit or comment moves it.
 */
export function enrichWorkflowStage(
  rows: readonly IssueRow[],
  rule: DomainRule,
  now: Date,
  histories: ReadonlyMap<number, readonly IssueHistoryEvent[]> = new Map(),
): IssueRow[] {
  const stages = rule.workflow.stages;
  if (rows.length === 0 || stages.length === 0) {
    return rows.map((row) => ({
      ...row,
      stage: "Backlog",
      stage_type: "waiting",
      stage_order: 0,
      days_in_stage: 0,
    }));
  }

  const nowMs = now.getTime();
  const stageIndex = (labels: readonly string[]): number =>
    stages.findIndex((stage) => hasAnyLabel(labels, stage.labels));
  const enteredAt = (row: IssueRow): string => {
    if (row.state === "closed") return row.closed_at ?? row.updated_at;
    const events = histories.get(row.id);
    return events === undefined
      ? row.updated_at
      : stageEntryTime(events, row.labels, stageIndex, row.created_at);
  };
  const staged = rows.map((row) => {
    const index = stageIndex(row.labels);
    const stage = stages[index];
    return {
      ...row,
      stage: stage?.name ?? "Backlog",
      stage_type: stage?.type ?? "waiting",
      stage_order: stage === undefined ? 0 : index + 1,
      days_in_stage: daysBetween(nowMs, parseUtcMs(enteredAt(row))),
    };
  });

  if (!staged.some((row) => row.state === "closed")) {
    return staged;
  }
  const doneOrder =
    staged.reduce((max, row) => Math.max(max, row.stage_order), 0) + 1;
  return staged.map((row) =>
    row.state === "closed"
      ? { ...row, stage: "Done", stage_type: "completed", stage_order: doneOrder }
      : row,
  );
}

export interface ContextExplosion {
  exploded: IssueRow[];
  /** Issues matching no context rule when `require_assignment` is set. */
  orphans: IssueRow[];
}

interface ContextMatch {
  context: string;
  group: string;
}

function matchContexts(row: IssueRow, rule: DomainRule): ContextMatch[] {
  const labels = row.labels.filter((label) => label !== "");
  const seen = new Set<string>();
  const matches: ContextMatch[] = [];
  const add = (context: string, group: string): void => {
    const key = JSON.stringify([context, group]);
    if (!seen.has(key)) {
      seen.add(key);
      matches.push({ context, group });
    }
  };

  for (const ctx of rule.contexts.rules) {
    for (const pattern of ctx.labels) {
      for (const label of labels) {
        if (matchText(label, pattern)) {
          add(label, ctx.name);
        }
      }
    }
    for (const pattern of ctx.title) {
      if (matchText(row.title, pattern)) {
        // Title matches use the rule name to avoid high-cardinality contexts.
        add(ctx.name, ctx.name);
      }
    }
  }
  return matches;
}

/**
 * Data explosion: one row per matched context. Rows matching nothing keep a
 * null context, or become orphans when `require_assignment` is set.
 *
 * Preserved quirk: when every row is an orphan, `exploded` holds all
 * rows with null context in addition to `orphans` holding them again.
 */
export function explodeContexts(
  rows: readonly IssueRow[],
  rule: DomainRule,
): ContextExplosion {
  const withoutContext = (row: IssueRow): IssueRow => ({
    ...row,
    context: null,
    context_group: null,
  });

  if (rows.length === 0 || rule.contexts.rules.length === 0) {
    return { exploded: rows.map(withoutContext), orphans: [] };
  }

  const exploded: IssueRow[] = [];
  const orphans: IssueRow[] = [];
  for (const row of rows) {
    const matches = matchContexts(row, rule);
    if (matches.length > 0) {
      for (const m of matches) {
        exploded.push({ ...row, context: m.context, context_group: m.group });
      }
    } else if (rule.contexts.require_assignment) {
      orphans.push({ ...row });
    } else {
      exploded.push(withoutContext(row));
    }
  }

  return {
    exploded: exploded.length > 0 ? exploded : rows.map(withoutContext),
    orphans,
  };
}
