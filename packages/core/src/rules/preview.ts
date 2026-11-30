/**
 * Dry-run impact preview of a draft rule set. Port of
 * `app/processor/preview.py`.
 *
 * Runs the processing pipeline on the issues of every governed project twice,
 * once with the rules in use today and once with the draft, and reports what
 * would change. Nothing is written.
 *
 * The result uses the snake_case field names of the `ImpactSummary` API
 * schema, so it can be returned as is.
 */

import type { RawIssue } from "../types.js";
import type { IssueRow } from "./enricher.js";
import { defaultRule } from "./loader.js";
import type { DomainRule, RuleSet } from "./loader.js";
import { matchText } from "./match.js";
import { processIssues } from "./process.js";
import { effectiveDefaultName, parseRuleYaml } from "./store.js";

export const UNMAPPED_LABEL_LIMIT = 100;
export const STALE_ROW_NAME = "STALE";

/** Message the dashboard returns with HTTP 409 for a `ConfigurationConflictError`. */
export const CONFIGURATION_CONFLICT_MESSAGE =
  "Two rule files claim the same project, so the effect cannot " +
  "be calculated. Ask the person who maintains the rule files " +
  "to fix this.";

/** Raised when two rule files claim the same project. Map to HTTP 409. */
export class ConfigurationConflictError extends Error {
  override name = "ConfigurationConflictError";

  constructor(message: string = CONFIGURATION_CONFLICT_MESSAGE) {
    super(message);
  }
}

export interface CountChange {
  name: string | null;
  before: number;
  after: number;
}

export interface UnmappedLabel {
  name: string;
  count: number;
}

export interface ImpactSummary {
  total_issues: number;
  project_ids: number[];
  types: CountChange[];
  impacts: CountChange[];
  priorities: CountChange[];
  stages: CountChange[];
  contexts: CountChange[];
  quality: CountChange[];
  unmapped_labels: UnmappedLabel[];
  unmapped_label_total: number;
  label_pattern_counts: Record<string, number>;
  title_pattern_counts: Record<string, number>;
}

export interface ImpactInput {
  /** Issues of every project, as in the `issues_<project_id>.parquet` files. */
  issuesByProject: ReadonlyMap<number, readonly RawIssue[]>;
  /** The rules in use today. */
  current: RuleSet;
  /** Name (file stem) of the rule set being edited. */
  name: string;
  /** The draft rule set, or its YAML text. */
  draft: DomainRule | string;
  /** The other stored rule sets by name, excluding the one being edited. */
  others: ReadonlyMap<string, DomainRule>;
  /**
   * The stored version of the rule set being edited, if any. Projects it lists
   * that the draft drops are compared against the default rules they would
   * fall back to.
   */
  saved?: DomainRule | null;
  /** Reference time for age, staleness, and days in stage. */
  now: Date;
}

type Counts = Map<string | null, number>;

function compareStrings(a: string, b: string): number {
  const x = Array.from(a);
  const y = Array.from(b);
  const common = Math.min(x.length, y.length);
  for (let i = 0; i < common; i += 1) {
    const diff = (x[i]?.codePointAt(0) ?? 0) - (y[i]?.codePointAt(0) ?? 0);
    if (diff !== 0) return diff;
  }
  return x.length - y.length;
}

/** Project ids in the order of their `issues_<id>.parquet` file names. */
function byFileName(ids: Iterable<number>): number[] {
  return [...ids].sort((a, b) =>
    compareStrings(`issues_${a}.parquet`, `issues_${b}.parquet`),
  );
}

function governedProjects(
  issues: ReadonlyMap<number, readonly RawIssue[]>,
  name: string,
  draft: DomainRule,
  others: ReadonlyMap<string, DomainRule>,
): number[] {
  if (
    draft.project_ids.length === 0 &&
    effectiveDefaultName(new Map([...others, [name, draft]])) !== name
  ) {
    return [];
  }
  const claimed = new Set<number>();
  for (const rule of others.values()) {
    for (const id of rule.project_ids) claimed.add(id);
  }
  return byFileName(issues.keys()).filter((id) =>
    draft.project_ids.length > 0
      ? draft.project_ids.includes(id)
      : !claimed.has(id),
  );
}

function removedProjects(
  issues: ReadonlyMap<number, readonly RawIssue[]>,
  draft: DomainRule,
  saved: DomainRule | null,
): number[] {
  if (saved === null) return [];
  const kept = new Set(draft.project_ids);
  return [...new Set(saved.project_ids)]
    .filter((id) => !kept.has(id) && issues.has(id))
    .sort((a, b) => a - b);
}

function cellKey(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "number" && Number.isNaN(value)) return null;
  return String(value);
}

/** Distinct issue ids per value of `column`; empty when no row has the column. */
function distinctCounts(rows: readonly IssueRow[], column: string): Counts {
  if (!rows.some((row) => column in row)) return new Map();
  const ids = new Map<string | null, Set<number>>();
  for (const row of rows) {
    const key = cellKey(row[column]);
    const set = ids.get(key) ?? new Set<number>();
    set.add(row.id);
    ids.set(key, set);
  }
  return new Map([...ids].map(([key, set]) => [key, set.size]));
}

function staleCount(valid: readonly IssueRow[]): Counts {
  const ids = new Set<number>();
  for (const row of valid) {
    if (row.is_stale === true && row.state === "opened") ids.add(row.id);
  }
  return ids.size > 0 ? new Map([[STALE_ROW_NAME, ids.size]]) : new Map();
}

function changes(
  before: Counts,
  after: Counts,
  draftOrder: Iterable<string>,
  trailing: readonly string[] = [],
): CountChange[] {
  const names = new Set([...before.keys(), ...after.keys()]);
  const ordered: (string | null)[] = [];
  for (const name of draftOrder) {
    if (names.has(name) && !ordered.includes(name)) ordered.push(name);
  }
  ordered.push(
    ...[...names]
      .filter(
        (n): n is string =>
          n !== null && !ordered.includes(n) && !trailing.includes(n),
      )
      .sort(compareStrings),
  );
  for (const name of trailing) {
    if (names.has(name) && !ordered.includes(name)) ordered.push(name);
  }
  if (names.has(null)) ordered.push(null);
  return ordered
    .map((name) => ({
      name,
      before: before.get(name) ?? 0,
      after: after.get(name) ?? 0,
    }))
    .filter((change) => change.before > 0 || change.after > 0);
}

function labelPatterns(draft: DomainRule): string[] {
  const patterns: string[] = [];
  for (const values of draft.classification.values()) {
    for (const match of values.values()) patterns.push(...match.labels);
  }
  for (const stage of draft.workflow.stages) patterns.push(...stage.labels);
  for (const context of draft.contexts.rules) patterns.push(...context.labels);
  return patterns;
}

function titlePatterns(draft: DomainRule): string[] {
  const patterns: string[] = [];
  for (const values of draft.classification.values()) {
    for (const match of values.values()) patterns.push(...match.title);
  }
  for (const context of draft.contexts.rules) patterns.push(...context.title);
  return patterns;
}

function matchingLabels(
  labels: Iterable<string>,
  patterns: readonly string[],
): Set<string> {
  const matched = new Set<string>();
  for (const label of labels) {
    if (patterns.some((pattern) => matchText(label, pattern))) matched.add(label);
  }
  return matched;
}

function newRecord(): Record<string, number> {
  return Object.create(null) as Record<string, number>;
}

/**
 * Compares today's rules with a draft over the issues of the projects the
 * draft governs.
 *
 * @throws ConfigurationConflictError when two rule files claim the same
 *   project and there are projects to process
 * @throws RuleYamlParseError when `draft` is text that cannot be parsed
 */
export function previewImpact(input: ImpactInput): ImpactSummary {
  const { issuesByProject, current, name, others, now } = input;
  const draft =
    typeof input.draft === "string" ? parseRuleYaml(input.draft) : input.draft;
  const saved = input.saved ?? null;

  const governed = governedProjects(issuesByProject, name, draft, others);
  const removed = removedProjects(issuesByProject, draft, saved);
  const defaultName = effectiveDefaultName(others);
  // A removed project falls back to the other default rule set; the empty
  // rule applies when there is none (`DomainRule()` in Python).
  const fallback =
    (defaultName !== null ? others.get(defaultName) : undefined) ?? defaultRule();
  const governedSet = new Set(governed);

  const projects = [...governed, ...removed];
  if (projects.length > 0 && current.problems.some((p) => p.kind === "conflict")) {
    throw new ConfigurationConflictError();
  }

  const rawIssues: RawIssue[] = [];
  const allIssues = new Set<number>();
  const beforeValid: IssueRow[] = [];
  const beforeQuality: IssueRow[] = [];
  const afterValid: IssueRow[] = [];
  const afterQuality: IssueRow[] = [];
  for (const projectId of projects) {
    const issues = issuesByProject.get(projectId) ?? [];
    for (const issue of issues) allIssues.add(issue.id);
    if (governedSet.has(projectId)) rawIssues.push(...issues);
    const today = current.getRule(projectId) ?? current.getDefaultRule();
    const before = processIssues(issues, today, now);
    beforeValid.push(...before.valid);
    beforeQuality.push(...before.quality);
    const after = processIssues(
      issues,
      governedSet.has(projectId) ? draft : fallback,
      now,
    );
    afterValid.push(...after.valid);
    afterQuality.push(...after.quality);
  }

  const change = (column: string, order: Iterable<string>): CountChange[] =>
    changes(
      distinctCounts(beforeValid, column),
      distinctCounts(afterValid, column),
      order,
    );

  const qualityBefore = distinctCounts(beforeQuality, "error_code");
  for (const [key, count] of staleCount(beforeValid)) qualityBefore.set(key, count);
  const qualityAfter = distinctCounts(afterQuality, "error_code");
  for (const [key, count] of staleCount(afterValid)) qualityAfter.set(key, count);

  const idsByLabel = new Map<string, Set<number>>();
  for (const issue of rawIssues) {
    for (const label of issue.labels) {
      const ids = idsByLabel.get(label) ?? new Set<number>();
      ids.add(issue.id);
      idsByLabel.set(label, ids);
    }
  }
  const countIds = (labels: Iterable<string>): number => {
    const ids = new Set<number>();
    for (const label of labels) {
      for (const id of idsByLabel.get(label) ?? []) ids.add(id);
    }
    return ids.size;
  };

  const draftLabelPatterns = labelPatterns(draft);
  const required = [...draft.validation.required_labels.values()].flat();
  const labelPatternCounts = newRecord();
  for (const pattern of new Set([...draftLabelPatterns, ...required])) {
    labelPatternCounts[pattern] = countIds(
      matchingLabels(idsByLabel.keys(), [pattern]),
    );
  }

  const mapped = matchingLabels(idsByLabel.keys(), draftLabelPatterns);
  const unmapped = [...idsByLabel]
    .filter(([label]) => !mapped.has(label))
    .map(([label, ids]): UnmappedLabel => ({ name: label, count: ids.size }))
    .sort((a, b) => b.count - a.count || compareStrings(a.name, b.name));

  const titles: string[] = [];
  const seenTitles = new Set<number>();
  for (const issue of rawIssues) {
    if (seenTitles.has(issue.id)) continue;
    seenTitles.add(issue.id);
    titles.push(issue.title);
  }
  const titlePatternCounts = newRecord();
  for (const pattern of new Set(titlePatterns(draft))) {
    titlePatternCounts[pattern] = titles.filter(
      (title) => typeof title === "string" && matchText(title, pattern),
    ).length;
  }

  return {
    total_issues: allIssues.size,
    project_ids: [...projects].sort((a, b) => a - b),
    types: change("issue_type", draft.classification.get("type")?.keys() ?? []),
    impacts: change("impact", draft.classification.get("impact")?.keys() ?? []),
    priorities: change(
      "priority",
      draft.classification.get("priority")?.keys() ?? [],
    ),
    stages: changes(
      distinctCounts(beforeValid, "stage"),
      distinctCounts(afterValid, "stage"),
      ["Backlog", ...draft.workflow.stages.map((stage) => stage.name)],
      ["Done"],
    ),
    contexts: change(
      "context_group",
      draft.contexts.rules.map((context) => context.name),
    ),
    quality: changes(qualityBefore, qualityAfter, []),
    unmapped_labels: unmapped.slice(0, UNMAPPED_LABEL_LIMIT),
    unmapped_label_total: unmapped.length,
    label_pattern_counts: labelPatternCounts,
    title_pattern_counts: titlePatternCounts,
  };
}
