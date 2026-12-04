/**
 * Layer 2 pipeline for one project.
 */

import type { IssueHistoryEvent, RawIssue } from "../types.js";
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
 * issues. `now` is the true UTC instant and the
 * reference for `age_days`, staleness, and `days_in_stage`. `histories`
 * (stage events by issue id) lets `days_in_stage` ignore edits that did not
 * change the stage.
 */
export function processIssues(
  issues: readonly RawIssue[],
  rule: DomainRule,
  now: Date,
  histories: ReadonlyMap<number, readonly IssueHistoryEvent[]> = new Map(),
): ProcessResult {
  let rows = enrichMetrics(issues, rule, now);
  rows = applyClassification(rows, rule);
  rows = enrichPriorityRank(rows, rule);
  rows = enrichWorkflowStage(rows, rule, now, histories);

  const { exploded, orphans } = explodeContexts(rows, rule);
  const result = validateIssues(exploded, rule);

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
