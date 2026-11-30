/**
 * `RuleSetBody` of `app/dashboard/schemas.py` and its conversion to and from
 * the core `DomainRule`. The implementation is shared with the standalone
 * hosts and lives in `@gitlab-pulse/core`.
 */

export { bodyToRule, duplicateClassificationProblems, ruleSetBody, ruleToBody } from "@gitlab-pulse/core";
export type { RuleSetBody } from "@gitlab-pulse/core";
