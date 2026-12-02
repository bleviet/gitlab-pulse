/**
 * `RuleSetBody` and its conversion to and from the core `DomainRule`. The
 * implementation is shared with the standalone hosts and lives in
 * `@insights-for-gitlab/core`.
 */

export { bodyToRule, duplicateClassificationProblems, ruleSetBody, ruleToBody } from "@insights-for-gitlab/core";
export type { RuleSetBody } from "@insights-for-gitlab/core";
