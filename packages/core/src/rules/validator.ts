/**
 * Validation hints for open issues. Port of `app/processor/validator.py`.
 *
 * Hygiene checks apply to open issues; closed issues pass through them, but a
 * closed issue whose cycle time exceeds the limit is flagged (only a closed
 * issue has a cycle time). All issues stay in `valid`; each finding adds a
 * copy of the row to `quality`.
 */

import type { DomainRule } from "./loader.js";
import { hasAnyLabel } from "./match.js";
import type { IssueRow } from "./enricher.js";

export const ErrorCodes = {
  MISSING_LABEL: "MISSING_LABEL",
  MISSING_FIELD: "MISSING_FIELD",
  CONFLICTING_LABELS: "CONFLICTING_LABELS",
  STALE_WITHOUT_UPDATE: "STALE_WITHOUT_UPDATE",
  ORPHAN_TASK: "ORPHAN_TASK",
  EXCEEDS_CYCLE_TIME: "EXCEEDS_CYCLE_TIME",
  MISSING_CONTEXT: "MISSING_CONTEXT",
} as const;

export interface QualityRow extends IssueRow {
  error_code: string;
  error_message: string;
}

export interface ValidationResult {
  valid: IssueRow[];
  quality: QualityRow[];
}

/** Python raises KeyError('issue_type') here; this says what is wrong. */
const MISSING_TYPE_MESSAGE = (setting: string): string =>
  `${setting} needs a type classification, but the rule set defines none.`;

const TYPE_LABEL_PREFIXES = ["type::bug", "type::feature", "type::task"];

function countTypeLabels(labels: readonly string[]): number {
  return labels.filter((label) =>
    TYPE_LABEL_PREFIXES.some((prefix) => label.startsWith(prefix)),
  ).length;
}

export function validateIssues(
  rows: readonly IssueRow[],
  rule: DomainRule,
): ValidationResult {
  if (rows.length === 0) {
    return { valid: [], quality: [] };
  }

  const open = rows.filter((row) => row.state === "opened");
  const closed = rows.filter((row) => row.state !== "opened");
  const maxCycle = rule.validation.max_cycle_time_days;
  const overCycleTime: QualityRow[] = rows
    .filter((row) => typeof row.cycle_time === "number" && row.cycle_time > maxCycle)
    .map((row) => ({
      ...row,
      error_code: ErrorCodes.EXCEEDS_CYCLE_TIME,
      error_message: `Cycle time ${row.cycle_time} d exceeds ${maxCycle} d`,
    }));
  if (open.length === 0) {
    return { valid: [...rows], quality: overCycleTime };
  }

  const columns = new Set(Object.keys(open[0] ?? {}));
  const findings: { row: IssueRow; code: string; message: string }[] = [];
  const flag = (row: IssueRow, code: string, message: string): void => {
    findings.push({ row, code, message });
  };

  for (const [issueType, patterns] of rule.validation.required_labels) {
    if (!columns.has("issue_type")) {
      throw new Error(MISSING_TYPE_MESSAGE("required_labels"));
    }
    const ofType = open.filter((row) => row.issue_type === issueType);
    for (const pattern of patterns) {
      for (const row of ofType) {
        if (!hasAnyLabel(row.labels, [pattern])) {
          flag(row, ErrorCodes.MISSING_LABEL, `Missing required label: ${pattern}`);
        }
      }
    }
  }

  for (const [issueType, fields] of rule.validation.required_fields) {
    if (!columns.has("issue_type")) {
      throw new Error(MISSING_TYPE_MESSAGE("required_fields"));
    }
    const ofType = open.filter((row) => row.issue_type === issueType);
    if (ofType.length === 0) {
      continue;
    }
    for (const column of fields) {
      if (!columns.has(column)) {
        continue;
      }
      for (const row of ofType) {
        const value = row[column];
        if (value === null || value === undefined || value === "") {
          flag(row, ErrorCodes.MISSING_FIELD, `Missing ${column} (required for ${issueType})`);
        }
      }
    }
  }

  for (const row of open) {
    if (countTypeLabels(row.labels) > 1) {
      flag(row, ErrorCodes.CONFLICTING_LABELS, "Issue has conflicting type labels");
    }
  }

  // `parent_id` is the parent's project-scoped IID, not its global id.
  const knownIids = new Set(rows.map((row) => `${row.project_id}:${row.iid}`));
  for (const row of open) {
    const parentId = row.parent_id;
    if (
      row.work_item_type === "TASK" &&
      parentId !== null &&
      !knownIids.has(`${row.project_id}:${parentId}`)
    ) {
      flag(row, ErrorCodes.ORPHAN_TASK, `Task references non-existent parent: ${parentId}`);
    }
  }

  return {
    valid: [...open, ...closed],
    quality: [
      ...findings.map(({ row, code, message }) => ({
        ...row,
        error_code: code,
        error_message: message,
      })),
      ...overCycleTime,
    ],
  };
}
