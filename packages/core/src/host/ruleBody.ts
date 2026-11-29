/**
 * `RuleSetBody` of `app/dashboard/schemas.py`, its parser, and its conversion
 * to and from the core `DomainRule` (`rule_to_body` / `body_to_rule` in
 * `rules_api.py`). One implementation for the server and every standalone host.
 */

import { defaultRule } from "../rules/loader.js";
import type { ClassificationMatch, DomainRule } from "../rules/loader.js";
import type { RuleSetProblem } from "../rules/store.js";
import { anyDict, asObject, bool, dict, field, int, list, str } from "./parse.js";
import type { Issue, Loc, Parser } from "./parse.js";

export interface ClassificationValueBody {
  name: string;
  labels: string[];
  title: string[];
}

export interface ClassificationCategoryBody {
  name: string;
  values: ClassificationValueBody[];
}

export interface ContextRuleBody {
  name: string;
  labels: string[];
  title: string[];
}

export interface WorkflowStageBody {
  name: string;
  labels: string[];
  type: string;
  description: string;
}

export interface RuleSetBody {
  project_ids: number[];
  team: string;
  classification: ClassificationCategoryBody[];
  contexts: { rules: ContextRuleBody[]; require_assignment: boolean };
  workflow: { stages: WorkflowStageBody[] };
  validation: {
    required_labels: Record<string, string[]>;
    required_fields: Record<string, string[]>;
    stale_threshold_days: number;
    max_cycle_time_days: number;
  };
  colors: Record<string, unknown>;
}

const strings = list(str);

/** Wraps a field-by-field model parser into a `Parser`; any missing field yields undefined. */
function model<T>(build: (obj: Record<string, unknown>, loc: Loc, issues: Issue[]) => T | undefined): Parser<T> {
  return (value, loc, issues) => {
    const obj = asObject(value, loc, issues);
    return obj === undefined ? undefined : build(obj, loc, issues);
  };
}

const classificationValue = model<ClassificationValueBody>((o, loc, issues) => {
  const name = field(o, "name", loc, issues, str);
  const labels = field(o, "labels", loc, issues, strings, () => []);
  const title = field(o, "title", loc, issues, strings, () => []);
  return name === undefined || labels === undefined || title === undefined
    ? undefined
    : { name, labels, title };
});

const classificationCategory = model<ClassificationCategoryBody>((o, loc, issues) => {
  const name = field(o, "name", loc, issues, str);
  const values = field(o, "values", loc, issues, list(classificationValue), () => []);
  return name === undefined || values === undefined ? undefined : { name, values };
});

const contextRule = model<ContextRuleBody>((o, loc, issues) => {
  const name = field(o, "name", loc, issues, str);
  const labels = field(o, "labels", loc, issues, strings, () => []);
  const title = field(o, "title", loc, issues, strings, () => []);
  return name === undefined || labels === undefined || title === undefined
    ? undefined
    : { name, labels, title };
});

const contexts = model<RuleSetBody["contexts"]>((o, loc, issues) => {
  const rules = field(o, "rules", loc, issues, list(contextRule), () => []);
  const requireAssignment = field(o, "require_assignment", loc, issues, bool, () => false);
  return rules === undefined || requireAssignment === undefined
    ? undefined
    : { rules, require_assignment: requireAssignment };
});

const workflowStage = model<WorkflowStageBody>((o, loc, issues) => {
  const name = field(o, "name", loc, issues, str);
  const labels = field(o, "labels", loc, issues, strings, () => []);
  const type = field(o, "type", loc, issues, str, () => "waiting");
  const description = field(o, "description", loc, issues, str, () => "");
  return name === undefined ||
    labels === undefined ||
    type === undefined ||
    description === undefined
    ? undefined
    : { name, labels, type, description };
});

const workflow = model<RuleSetBody["workflow"]>((o, loc, issues) => {
  const stages = field(o, "stages", loc, issues, list(workflowStage), () => []);
  return stages === undefined ? undefined : { stages };
});

const validation = model<RuleSetBody["validation"]>((o, loc, issues) => {
  const requiredLabels = field(o, "required_labels", loc, issues, dict(strings), () => ({}));
  const requiredFields = field(o, "required_fields", loc, issues, dict(strings), () => ({}));
  const stale = field(o, "stale_threshold_days", loc, issues, int, () => 30);
  const cycle = field(o, "max_cycle_time_days", loc, issues, int, () => 90);
  return requiredLabels === undefined ||
    requiredFields === undefined ||
    stale === undefined ||
    cycle === undefined
    ? undefined
    : {
        required_labels: requiredLabels,
        required_fields: requiredFields,
        stale_threshold_days: stale,
        max_cycle_time_days: cycle,
      };
});

export const ruleSetBody: Parser<RuleSetBody> = model<RuleSetBody>((o, loc, issues) => {
  const projectIds = field(o, "project_ids", loc, issues, list(int), () => []);
  const team = field(o, "team", loc, issues, str, () => "default");
  const classification = field(o, "classification", loc, issues, list(classificationCategory), () => []);
  const ctx = field(o, "contexts", loc, issues, contexts);
  const flow = field(o, "workflow", loc, issues, workflow);
  const checks = field(o, "validation", loc, issues, validation);
  const colors = field(o, "colors", loc, issues, anyDict, () => ({}));
  return projectIds === undefined ||
    team === undefined ||
    classification === undefined ||
    ctx === undefined ||
    flow === undefined ||
    checks === undefined ||
    colors === undefined
    ? undefined
    : {
        project_ids: projectIds,
        team,
        classification,
        contexts: ctx,
        workflow: flow,
        validation: checks,
        colors,
      };
});

function mapToRecord(map: ReadonlyMap<string, string[]>): Record<string, string[]> {
  return Object.fromEntries([...map].map(([key, values]) => [key, [...values]]));
}

export function ruleToBody(rule: DomainRule): RuleSetBody {
  return {
    project_ids: [...rule.project_ids],
    team: rule.team,
    classification: [...rule.classification].map(([category, values]) => ({
      name: category,
      values: [...values].map(([name, match]) => ({
        name,
        labels: [...match.labels],
        title: [...match.title],
      })),
    })),
    contexts: {
      rules: rule.contexts.rules.map((c) => ({
        name: c.name,
        labels: [...c.labels],
        title: [...c.title],
      })),
      require_assignment: rule.contexts.require_assignment,
    },
    workflow: {
      stages: rule.workflow.stages.map((s) => ({
        name: s.name,
        labels: [...s.labels],
        type: s.type,
        description: s.description,
      })),
    },
    validation: {
      required_labels: mapToRecord(rule.validation.required_labels),
      required_fields: mapToRecord(rule.validation.required_fields),
      stale_threshold_days: rule.validation.stale_threshold_days,
      max_cycle_time_days: rule.validation.max_cycle_time_days,
    },
    colors: { ...rule.colors },
  };
}

function recordToMap(record: Record<string, string[]>): Map<string, string[]> {
  return new Map(Object.entries(record).map(([key, values]) => [key, [...values]]));
}

export function bodyToRule(body: RuleSetBody): DomainRule {
  const rule = defaultRule();
  return {
    ...rule,
    project_ids: [...body.project_ids],
    team: body.team,
    classification: new Map(
      body.classification.map((category) => [
        category.name,
        new Map<string, ClassificationMatch>(
          category.values.map((value) => [
            value.name,
            { labels: [...value.labels], title: [...value.title] },
          ]),
        ),
      ]),
    ),
    contexts: {
      ...rule.contexts,
      rules: body.contexts.rules.map((c) => ({
        name: c.name,
        labels: [...c.labels],
        title: [...c.title],
      })),
      require_assignment: body.contexts.require_assignment,
    },
    workflow: {
      stages: body.workflow.stages.map((s) => ({
        name: s.name,
        labels: [...s.labels],
        type: s.type,
        description: s.description,
      })),
    },
    validation: {
      required_labels: recordToMap(body.validation.required_labels),
      required_fields: recordToMap(body.validation.required_fields),
      stale_threshold_days: body.validation.stale_threshold_days,
      max_cycle_time_days: body.validation.max_cycle_time_days,
    },
    colors: { ...body.colors },
  };
}

/** Problems for a draft whose category or value names repeat (`_duplicate_classification_problems`). */
export function duplicateClassificationProblems(body: RuleSetBody): RuleSetProblem[] {
  const problems: RuleSetProblem[] = [];
  const seenCategories = new Set<string>();
  for (const category of body.classification) {
    if (seenCategories.has(category.name)) {
      problems.push({
        path: `classification.${category.name}.name`,
        message: `There is more than one category named '${category.name}'.`,
      });
    }
    seenCategories.add(category.name);
    const seenValues = new Set<string>();
    category.values.forEach((value, index) => {
      if (seenValues.has(value.name)) {
        problems.push({
          path: `classification.${category.name}.${index}.name`,
          message: `There is more than one value named '${value.name}' in '${category.name}'.`,
        });
      }
      seenValues.add(value.name);
    });
  }
  return problems;
}
