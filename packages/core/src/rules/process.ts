/**
 * Layer 2 pipeline for one project. Port of `process_issues` in
 * `app/processor/main.py`.
 */

import type { RawIssue } from "../types.js";
import {
  applyClassification,
  enrichMetrics,
  enrichPriorityRank,
  enrichWorkflowStage,
  explodeContexts,
} from "./enricher.js";
import type { IssueRow } from "./enricher.js";
import type { DomainRule } from "./loader.js";
import { ErrorCodes, validateIssues } from "./validator.js";
import type { QualityRow } from "./validator.js";

export interface ProcessResult {
  valid: IssueRow[];
  quality: QualityRow[];
}

/**
 * Enriches, classifies, explodes by context, and validates one project's
 * issues. `now` replaces Python's implicit `datetime.now()` and is the
 * reference for `age_days`, staleness, and `days_in_stage`.
 */
export function processIssues(
  issues: readonly RawIssue[],
  rule: DomainRule,
  now: Date,
): ProcessResult {
  let rows = enrichMetrics(issues, rule, now);
  rows = applyClassification(rows, rule);
  rows = enrichPriorityRank(rows, rule);
  rows = enrichWorkflowStage(rows, rule, now);

  const { exploded, orphans, rebuilt } = explodeContexts(rows, rule);
  const result = validateIssues(exploded, rule, {
    parentIdIsFloat: issues.some((issue) => issue.parent_id === null),
    cycleTimeIsFloat: rebuilt && exploded.some((row) => row.cycle_time === null),
  });

  // Orphans stay in the dataset and are flagged, without further validation.
  const orphanRows = orphans.map((row) => ({
    ...row,
    context: null,
    context_group: null,
  }));
  return {
    valid: [...result.valid, ...orphanRows],
    quality: [
      ...result.quality,
      ...orphanRows.map((row) => ({
        ...row,
        error_code: ErrorCodes.MISSING_CONTEXT,
        error_message: "Issue not assigned to any context/project",
      })),
    ],
  };
}
