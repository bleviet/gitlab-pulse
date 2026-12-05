/**
 * Dashboard payload builder: per-project rule resolution and `processIssues`
 * in memory, then context collapsing, normalization, and palette resolution,
 * plus label loading and the sync summary.
 */

import { parseUtcMs } from "../rules/enricher.js";
import { processIssues } from "../rules/index.js";
import type { DomainRule, IssueRow, QualityRow, RuleSet } from "../rules/index.js";
import type { IssueHistoryEvent, RawIssue, RawLabel, RawMergeRequest } from "../types.js";
import { findDefaultRule, resolvePalettes } from "./palettes.js";
import type {
  DashboardPayload,
  FilterOptions,
  IssueItem,
  LabelStyle,
  MergeRequestItem,
  ProjectSyncSummary,
  StageMeta,
  SyncStatus,
} from "./types.js";
import type { IssueFinding } from "./utils.js";
import {
  SURFACED_FINDING_CODES,
  compareCodePoints,
  computeIssueSignalsAndHints,
  isMissing,
  isoUtc,
  normalizeAssigneeLabels,
  normalizeIssueLabels,
  toIntList,
  toIsoUtc,
  toOptInt,
  toOptStr,
} from "./utils.js";

export interface DashboardPayloadInput {
  /** Issues of all projects. */
  issues: readonly RawIssue[];
  labels: readonly RawLabel[];
  ruleSet: RuleSet;
  /** Reference time for ages, staleness, and `generated_at`. */
  now: Date;
  syncStatus: SyncStatus;
  version: string;
  /** Stage events by issue id (`days_in_stage`); issues without an entry fall back to `updated_at`. */
  histories?: ReadonlyMap<number, readonly IssueHistoryEvent[]>;
  /** Open merge requests of all projects; listed newest update first. Default none. */
  mergeRequests?: readonly RawMergeRequest[];
}

export interface ProjectFailure {
  project_id: number;
  message: string;
}

export interface ProcessedProjects {
  /** Valid rows of all projects that processed, in ascending project id order. */
  rows: IssueRow[];
  /** Validator findings of the same projects, in validator order. */
  quality: QualityRow[];
  failures: ProjectFailure[];
}

/**
 * Runs the Layer 2 pipeline per project with the project's rule, else the
 * global default rule, else the built-in default. A project whose processing
 * throws is reported in `failures` and contributes no rows (architecture
 * rule 7).
 */
export function processAllProjects(
  issues: readonly RawIssue[],
  ruleSet: RuleSet,
  now: Date,
  histories: ReadonlyMap<number, readonly IssueHistoryEvent[]> = new Map(),
): ProcessedProjects {
  const byProject = new Map<number, RawIssue[]>();
  for (const issue of issues) {
    const group = byProject.get(issue.project_id);
    if (group === undefined) {
      byProject.set(issue.project_id, [issue]);
    } else {
      group.push(issue);
    }
  }

  const rows: IssueRow[] = [];
  const quality: QualityRow[] = [];
  const failures: ProjectFailure[] = [];
  for (const projectId of [...byProject.keys()].sort((a, b) => a - b)) {
    const rule = ruleSet.getRule(projectId) ?? ruleSet.getDefaultRule();
    try {
      const result = processIssues(byProject.get(projectId) ?? [], rule, now, histories);
      rows.push(...result.valid);
      quality.push(...result.quality);
    } catch (error) {
      const cause = error instanceof Error ? error.message : String(error);
      failures.push({
        project_id: projectId,
        message: `The rules of team '${rule.team}' could not be applied: ${cause}`,
      });
    }
  }
  return { rows, quality, failures };
}

/**
 * Label colors by name. Labels are taken in file name order of
 * `labels_<project_id>` (a string sort, so project 1000 precedes 101); later
 * projects and later rows overwrite earlier ones.
 */
export function buildLabelStyles(labels: readonly RawLabel[]): Record<string, LabelStyle> {
  const fileName = (label: RawLabel): string => `labels_${label.project_id}.parquet`;
  const ordered = [...labels].sort((a, b) => compareCodePoints(fileName(a), fileName(b)));
  const styles = new Map<string, LabelStyle>();
  for (const label of ordered) {
    styles.set(String(label.name), {
      color: label.color ?? "#FFFFFF",
      text_color: label.text_color ?? "#000000",
    });
  }
  return Object.fromEntries(styles);
}

/** Unique stages across the rules, the default rule's first (`_extract_stages`). */
export function extractStages(rules: ReadonlyMap<number, DomainRule>): StageMeta[] {
  const defaultRule = findDefaultRule(rules);
  const ordered =
    defaultRule === null
      ? [...rules.values()]
      : [defaultRule, ...[...rules.values()].filter((rule) => rule !== defaultRule)];
  const stages: StageMeta[] = [];
  const seen = new Set<string>();
  for (const rule of ordered) {
    for (const stage of rule.workflow.stages) {
      if (!seen.has(stage.name)) {
        seen.add(stage.name);
        stages.push({ name: stage.name, type: stage.type, description: stage.description });
      }
    }
  }
  return stages;
}

export interface ProjectSyncInput {
  project_id: number;
  last_updated_at: string | null;
  last_sync_at: string | null;
  issue_count: number;
  last_error: string | null;
}

/** Serializes a timestamp as a UTC datetime with a `Z` suffix. */
function utcZ(value: string | null): string | null {
  return value === null ? null : isoUtc(parseUtcMs(value)).replace("+00:00", "Z");
}

/**
 * Sync summary from per-project sync state. Port of `get_sync_status` and the
 * `SyncStatus` assembly in `_build_payload`. `projects` is null when no sync
 * state exists at all.
 */
export function buildSyncStatus(
  projects: readonly ProjectSyncInput[] | null,
  lastFullSyncAt: string | null,
): SyncStatus {
  if (projects === null) {
    return {
      status: "No sync data",
      last_sync: "Never",
      last_sync_at: null,
      last_full_sync_at: null,
      projects: [],
    };
  }

  const sorted = [...projects].sort((a, b) => a.project_id - b.project_id);
  const synced = sorted
    .map((p) => p.last_sync_at)
    .filter((value): value is string => value !== null && value !== "");
  let latest: string | null = null;
  for (const value of synced) {
    if (latest === null || parseUtcMs(value) > parseUtcMs(latest)) {
      latest = value;
    }
  }

  let status = `${sorted.length} projects`;
  let lastSync = "Never";
  if (sorted.length === 0) {
    status = "No projects synced";
  } else if (latest !== null) {
    // The wall-clock time of the stored string, in its own offset.
    const wall = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}):(\d{2})/.exec(latest);
    lastSync = wall === null ? latest : `${wall[1]} ${wall[2]}:${wall[3]}`;
  }

  const summaries: ProjectSyncSummary[] = sorted.map((p) => ({
    project_id: p.project_id,
    last_updated_at: utcZ(p.last_updated_at),
    last_sync_at: utcZ(p.last_sync_at),
    issue_count: p.issue_count,
    last_error: p.last_error,
  }));
  return {
    status,
    last_sync: lastSync,
    last_sync_at: utcZ(latest),
    last_full_sync_at: utcZ(lastFullSyncAt),
    projects: summaries,
  };
}

function normalizePriority(value: unknown): string {
  if (isMissing(value)) {
    return "Unset";
  }
  const text = String(value).trim();
  return ["", "none", "nan", "<na>"].includes(text.toLowerCase()) ? "Unset" : text;
}

/** Context names per issue id, deduplicated in first-seen order. */
function collapseContexts(rows: readonly IssueRow[]): Map<number, string[]> {
  const result = new Map<number, string[]>();
  for (const row of rows) {
    const id = toOptInt(row.id);
    if (id === null || isMissing(row.context)) {
      continue;
    }
    const context = String(row.context).trim();
    if (context === "") {
      continue;
    }
    const contexts = result.get(id);
    if (contexts === undefined) {
      result.set(id, [context]);
    } else if (!contexts.includes(context)) {
      contexts.push(context);
    }
  }
  return result;
}

/** Sorted distinct non-blank values of a column (not trimmed). */
function distinctValues(rows: readonly IssueRow[], column: string): string[] {
  const values = new Set<string>();
  for (const row of rows) {
    const value = row[column];
    if (!isMissing(value) && String(value).trim() !== "") {
      values.add(String(value));
    }
  }
  return [...values].sort(compareCodePoints);
}

function dateBounds(rows: readonly IssueRow[]): { min: string | null; max: string | null } {
  let min: number | null = null;
  let max: number | null = null;
  for (const row of rows) {
    const iso = toIsoUtc(row.created_at);
    if (iso === null) {
      continue;
    }
    const ms = parseUtcMs(iso);
    min = min === null ? ms : Math.min(min, ms);
    max = max === null ? ms : Math.max(max, ms);
  }
  const day = (ms: number | null): string | null =>
    ms === null ? null : new Date(ms).toISOString().slice(0, 10);
  return { min: day(min), max: day(max) };
}

/** Distinct surfaced validator findings per issue id, in validator order. */
function collectFindings(quality: readonly QualityRow[]): Map<number, IssueFinding[]> {
  const result = new Map<number, IssueFinding[]>();
  for (const row of quality) {
    if (!SURFACED_FINDING_CODES.includes(row.error_code)) {
      continue;
    }
    const id = toOptInt(row.id);
    if (id === null) {
      continue;
    }
    const findings = result.get(id) ?? [];
    if (!findings.some((f) => f.code === row.error_code && f.message === row.error_message)) {
      findings.push({ code: row.error_code, message: row.error_message });
    }
    result.set(id, findings);
  }
  return result;
}

function toItem(
  row: IssueRow,
  assignee: string,
  hasImpactColumn: boolean,
  contextsById: ReadonlyMap<number, string[]>,
  findingsById: ReadonlyMap<number, IssueFinding[]>,
  nowIso: string,
): IssueItem {
  const issueId = toOptInt(row.id) ?? 0;
  const state: "opened" | "closed" = (toOptStr(row.state) ?? "opened") === "closed" ? "closed" : "opened";
  const labels = normalizeIssueLabels(row.labels);
  const milestone = toOptStr(row.milestone);
  const { signals, hints } = computeIssueSignalsAndHints(
    state,
    labels,
    assignee,
    milestone,
    findingsById.get(issueId) ?? [],
  );
  const createdAt = toIsoUtc(row.created_at) ?? nowIso;
  const stale = row.is_stale;

  return {
    id: issueId,
    iid: toOptInt(row.iid) ?? 0,
    project_id: toOptInt(row.project_id) ?? 0,
    title: toOptStr(row.title) ?? "",
    state,
    created_at: createdAt,
    updated_at: toIsoUtc(row.updated_at) ?? createdAt,
    closed_at: toIsoUtc(row.closed_at),
    labels,
    contexts: contextsById.get(issueId) ?? [],
    work_item_type: toOptStr(row.work_item_type) ?? "ISSUE",
    parent_id: toOptInt(row.parent_id),
    child_ids: toIntList(row.child_ids),
    web_url: toOptStr(row.web_url),
    assignee,
    milestone,
    milestone_id: toOptInt(row.milestone_id),
    milestone_due_date: toIsoUtc(row.milestone_due_date),
    milestone_start_date: toIsoUtc(row.milestone_start_date),
    age_days: toOptInt(row.age_days) ?? 0,
    cycle_time: toOptInt(row.cycle_time),
    is_stale: isMissing(stale) ? false : Boolean(stale),
    issue_type: toOptStr(row.issue_type),
    impact: toOptStr(hasImpactColumn ? row.impact : row.severity),
    priority: normalizePriority(row.priority),
    priority_rank: toOptInt(row.priority_rank),
    team: toOptStr(row.team),
    stage: toOptStr(row.stage) ?? "Backlog",
    stage_type: toOptStr(row.stage_type),
    stage_order: toOptInt(row.stage_order) ?? 999,
    days_in_stage: toOptInt(row.days_in_stage) ?? 0,
    quality_signals: signals,
    quality_hints: hints,
  };
}

function toMergeRequestItems(mergeRequests: readonly RawMergeRequest[]): MergeRequestItem[] {
  return mergeRequests
    .map((m) => ({
      id: m.id,
      iid: m.iid,
      project_id: m.project_id,
      title: m.title,
      reference: m.reference,
      web_url: m.web_url,
      draft: m.draft,
      author: m.author,
      assignees: m.assignees,
      reviewers: m.reviewers,
      created_at: m.created_at,
      updated_at: m.updated_at,
      issue_ids: m.issue_ids,
    }))
    .sort((a, b) => Date.parse(b.updated_at) - Date.parse(a.updated_at) || b.id - a.id);
}

/** Builds the `GET /api/dashboard` response from raw issues and labels. */
export function buildDashboardPayload(input: DashboardPayloadInput): DashboardPayload {
  const { ruleSet, now } = input;
  const { rows, quality, failures } = processAllProjects(input.issues, ruleSet, now, input.histories);
  const nowIso = isoUtc(now.getTime());

  const base = {
    label_styles: buildLabelStyles(input.labels),
    stages: extractStages(ruleSet.rules),
    palettes: resolvePalettes(ruleSet.rules),
    sync_status: input.syncStatus,
    version: input.version,
    generated_at: nowIso,
    processing_errors: failures,
    merge_requests: toMergeRequestItems(input.mergeRequests ?? []),
  };

  if (rows.length === 0) {
    const filterOptions: FilterOptions = {
      teams: [],
      contexts: [],
      milestones: [],
      min_date: null,
      max_date: null,
    };
    return { issues: [], filter_options: filterOptions, ...base };
  }

  const columns = new Set<string>();
  for (const row of rows) {
    for (const column of Object.keys(row)) {
      columns.add(column);
    }
  }

  const bounds = columns.has("created_at") ? dateBounds(rows) : { min: null, max: null };
  const filterOptions: FilterOptions = {
    teams: columns.has("team") ? distinctValues(rows, "team") : [],
    contexts: columns.has("context") ? distinctValues(rows, "context") : [],
    milestones: columns.has("milestone") ? distinctValues(rows, "milestone") : [],
    min_date: bounds.min,
    max_date: bounds.max,
  };

  const contextsById = collapseContexts(rows);
  const findingsById = collectFindings(quality);
  const seenIds = new Set<number>();
  const unique = rows.filter((row) => {
    if (seenIds.has(row.id)) {
      return false;
    }
    seenIds.add(row.id);
    return true;
  });
  const assignees = normalizeAssigneeLabels(unique.map((row) => row.assignee));
  const hasImpactColumn = columns.has("impact");

  return {
    issues: unique.map((row, i) =>
      toItem(row, assignees[i] ?? "Unassigned", hasImpactColumn, contextsById, findingsById, nowIso),
    ),
    filter_options: filterOptions,
    ...base,
  };
}
