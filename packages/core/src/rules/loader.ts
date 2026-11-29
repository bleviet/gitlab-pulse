/**
 * YAML rule loading. Port of `app/processor/rule_loader.py`.
 *
 * Hosts supply the rule files as `{ name, text }` pairs (from a
 * `RuleFileStore`), so loading itself does no I/O. Validation mirrors the
 * Pydantic models field by field; problems are returned per file instead of
 * thrown, and a file with problems is skipped (architecture rule 7).
 *
 * YAML is parsed as YAML 1.1 (like PyYAML `safe_load`), and mappings are
 * parsed to `Map`s so that insertion order is preserved even for integer-like
 * keys, which plain objects would reorder. Insertion order is the
 * classification precedence.
 */

import { parseDocument } from "yaml";
import type { ScalarTag, Tags } from "yaml";

import { compilePythonRegex } from "./regex.js";

export interface ClassificationMatch {
  labels: string[];
  title: string[];
}

export interface LabelMappings {
  type: Map<string, string>;
  impact: Map<string, string>;
  severity: Map<string, string>;
  priority: Map<string, string>;
}

export interface TitlePatterns {
  type: Map<string, string[]>;
}

export interface ContextRule {
  name: string;
  labels: string[];
  title: string[];
}

export interface ContextPattern {
  prefix: string;
  alias: string;
}

export interface ContextConfig {
  method: string | null;
  patterns: ContextPattern[];
  rules: ContextRule[];
  require_assignment: boolean;
}

export interface StageConfig {
  name: string;
  labels: string[];
  type: string;
  description: string;
}

export interface WorkflowConfig {
  stages: StageConfig[];
}

export interface ValidationConfig {
  required_labels: Map<string, string[]>;
  required_fields: Map<string, string[]>;
  stale_threshold_days: number;
  max_cycle_time_days: number;
}

export interface DomainRule {
  project_ids: number[];
  team: string;
  label_mappings: LabelMappings;
  title_patterns: TitlePatterns;
  /** Category -> value -> match rules; both levels in insertion order. */
  classification: Map<string, Map<string, ClassificationMatch>>;
  contexts: ContextConfig;
  workflow: WorkflowConfig;
  validation: ValidationConfig;
  colors: Record<string, unknown>;
}

export type RuleProblemKind = "yaml" | "schema" | "conflict" | "unused_default" | "regex";

/**
 * One problem found in a rule file. `yaml`, `schema`, `conflict`, and
 * `unused_default` (a second file for all other projects) problems skip the
 * file; a `regex` problem only disables the offending pattern, which
 * then never matches (as Python does for patterns `re` rejects).
 */
export interface RuleProblem {
  file: string;
  kind: RuleProblemKind;
  /** Dotted location in the document, e.g. `classification.type.Bug.title.0`. */
  path: string;
  message: string;
}

export interface RuleFile {
  name: string;
  text: string;
}

export interface RuleParseResult {
  /** Null when the file has `yaml` or `schema` problems. */
  rule: DomainRule | null;
  problems: RuleProblem[];
}

export interface RuleSet {
  /** Rules by project id; key 0 is the global default rule. */
  rules: ReadonlyMap<number, DomainRule>;
  problems: readonly RuleProblem[];
  /** Project rule, else the global default rule, else null. */
  getRule(projectId: number): DomainRule | null;
  getDefaultRule(): DomainRule;
}

type Problems = Omit<RuleProblem, "file">[];

function fail(problems: Problems, path: string, message: string): undefined {
  problems.push({ kind: "schema", path, message });
  return undefined;
}

function at(path: string, key: string | number): string {
  return path === "" ? String(key) : `${path}.${key}`;
}

function asString(v: unknown, path: string, p: Problems): string | undefined {
  return typeof v === "string"
    ? v
    : fail(p, path, "Input should be a valid string");
}

function asInt(v: unknown, path: string, p: Problems): number | undefined {
  if (typeof v === "number" && Number.isInteger(v)) {
    return v;
  }
  if (typeof v === "string" && /^\s*[+-]?\d+\s*$/.test(v)) {
    return Number.parseInt(v, 10);
  }
  return fail(p, path, "Input should be a valid integer");
}

const TRUE_STRINGS = new Set(["true", "t", "yes", "y", "on", "1"]);
const FALSE_STRINGS = new Set(["false", "f", "no", "n", "off", "0"]);

function asBool(v: unknown, path: string, p: Problems): boolean | undefined {
  if (typeof v === "boolean") {
    return v;
  }
  if (v === 0 || v === 1) {
    return v === 1;
  }
  if (typeof v === "string") {
    const s = v.toLowerCase();
    if (TRUE_STRINGS.has(s)) return true;
    if (FALSE_STRINGS.has(s)) return false;
  }
  return fail(p, path, "Input should be a valid boolean");
}

function asList<T>(
  v: unknown,
  path: string,
  p: Problems,
  item: (x: unknown, itemPath: string, p: Problems) => T | undefined,
): T[] | undefined {
  if (!Array.isArray(v)) {
    return fail(p, path, "Input should be a valid list");
  }
  const out: T[] = [];
  let ok = true;
  v.forEach((x: unknown, i) => {
    const parsed = item(x, at(path, i), p);
    if (parsed === undefined) {
      ok = false;
    } else {
      out.push(parsed);
    }
  });
  return ok ? out : undefined;
}

function asDict<T>(
  v: unknown,
  path: string,
  p: Problems,
  value: (x: unknown, valuePath: string, p: Problems) => T | undefined,
): Map<string, T> | undefined {
  if (!(v instanceof Map)) {
    return fail(p, path, "Input should be a valid dictionary");
  }
  const out = new Map<string, T>();
  let ok = true;
  for (const [k, x] of v as Map<unknown, unknown>) {
    if (typeof k !== "string") {
      fail(p, at(path, String(k)), "Input should be a valid string");
      ok = false;
      continue;
    }
    const parsed = value(x, at(path, k), p);
    if (parsed === undefined) {
      ok = false;
    } else {
      out.set(k, parsed);
    }
  }
  return ok ? out : undefined;
}

/** Reads a model field: `fallback()` when absent, else the parsed value. */
function field<T>(
  m: Map<unknown, unknown>,
  key: string,
  path: string,
  p: Problems,
  parse: (x: unknown, fieldPath: string, p: Problems) => T | undefined,
  fallback: () => T,
): T | undefined {
  if (!m.has(key)) {
    return fallback();
  }
  return parse(m.get(key), at(path, key), p);
}

function asModel<T>(
  v: unknown,
  path: string,
  p: Problems,
  build: (m: Map<unknown, unknown>) => T | undefined,
): T | undefined {
  if (!(v instanceof Map)) {
    return fail(p, path, "Input should be a valid dictionary or object");
  }
  return build(v as Map<unknown, unknown>);
}

function required<T>(
  m: Map<unknown, unknown>,
  key: string,
  path: string,
  p: Problems,
  parse: (x: unknown, fieldPath: string, p: Problems) => T | undefined,
): T | undefined {
  if (!m.has(key)) {
    return fail(p, at(path, key), "Field required");
  }
  return parse(m.get(key), at(path, key), p);
}

function strList(v: unknown, path: string, p: Problems): string[] | undefined {
  return asList(v, path, p, asString);
}

function parseClassificationMatch(
  v: unknown,
  path: string,
  p: Problems,
): ClassificationMatch | undefined {
  return asModel(v, path, p, (m) => {
    const labels = field(m, "labels", path, p, strList, () => []);
    const title = field(m, "title", path, p, strList, () => []);
    return labels && title ? { labels, title } : undefined;
  });
}

function parseContextRule(
  v: unknown,
  path: string,
  p: Problems,
): ContextRule | undefined {
  return asModel(v, path, p, (m) => {
    const name = required(m, "name", path, p, asString);
    const labels = field(m, "labels", path, p, strList, () => []);
    const title = field(m, "title", path, p, strList, () => []);
    return name !== undefined && labels && title
      ? { name, labels, title }
      : undefined;
  });
}

function parseContextPattern(
  v: unknown,
  path: string,
  p: Problems,
): ContextPattern | undefined {
  return asModel(v, path, p, (m) => {
    const prefix = required(m, "prefix", path, p, asString);
    const alias = required(m, "alias", path, p, asString);
    return prefix !== undefined && alias !== undefined
      ? { prefix, alias }
      : undefined;
  });
}

function parseContexts(
  v: unknown,
  path: string,
  p: Problems,
): ContextConfig | undefined {
  return asModel(v, path, p, (m) => {
    const method = field<string | null>(
      m,
      "method",
      path,
      p,
      (x, xp, pp) => (x === null ? null : asString(x, xp, pp)),
      () => null,
    );
    const patterns = field(
      m,
      "patterns",
      path,
      p,
      (x, xp, pp) => asList(x, xp, pp, parseContextPattern),
      () => [],
    );
    const rules = field(
      m,
      "rules",
      path,
      p,
      (x, xp, pp) => asList(x, xp, pp, parseContextRule),
      () => [],
    );
    const requireAssignment = field(
      m,
      "require_assignment",
      path,
      p,
      asBool,
      () => false,
    );
    if (
      method === undefined ||
      !patterns ||
      !rules ||
      requireAssignment === undefined
    ) {
      return undefined;
    }
    // Legacy prefix patterns become `contains:` label rules when no rules exist.
    if (patterns.length > 0 && rules.length === 0) {
      for (const pattern of patterns) {
        rules.push({
          name: pattern.alias,
          labels: [`contains:${pattern.prefix}`],
          title: [],
        });
      }
    }
    return {
      method,
      patterns,
      rules,
      require_assignment: requireAssignment,
    };
  });
}

function parseStage(
  v: unknown,
  path: string,
  p: Problems,
): StageConfig | undefined {
  return asModel(v, path, p, (m) => {
    const name = required(m, "name", path, p, asString);
    const labels = field(m, "labels", path, p, strList, () => []);
    const type = field(m, "type", path, p, asString, () => "waiting");
    const description = field(m, "description", path, p, asString, () => "");
    return name !== undefined && labels && type !== undefined && description !== undefined
      ? { name, labels, type, description }
      : undefined;
  });
}

function parseWorkflow(
  v: unknown,
  path: string,
  p: Problems,
): WorkflowConfig | undefined {
  return asModel(v, path, p, (m) => {
    const stages = field(
      m,
      "stages",
      path,
      p,
      (x, xp, pp) => asList(x, xp, pp, parseStage),
      () => [],
    );
    return stages ? { stages } : undefined;
  });
}

function parseValidation(
  v: unknown,
  path: string,
  p: Problems,
): ValidationConfig | undefined {
  return asModel(v, path, p, (m) => {
    const dictOfLists = (x: unknown, xp: string, pp: Problems) =>
      asDict(x, xp, pp, strList);
    const requiredLabels = field(
      m,
      "required_labels",
      path,
      p,
      dictOfLists,
      () => new Map<string, string[]>(),
    );
    const requiredFields = field(
      m,
      "required_fields",
      path,
      p,
      dictOfLists,
      () => new Map<string, string[]>(),
    );
    const stale = field(m, "stale_threshold_days", path, p, asInt, () => 30);
    const maxCycle = field(m, "max_cycle_time_days", path, p, asInt, () => 90);
    return requiredLabels && requiredFields && stale !== undefined && maxCycle !== undefined
      ? {
          required_labels: requiredLabels,
          required_fields: requiredFields,
          stale_threshold_days: stale,
          max_cycle_time_days: maxCycle,
        }
      : undefined;
  });
}

function parseLabelMappings(
  v: unknown,
  path: string,
  p: Problems,
): LabelMappings | undefined {
  return asModel(v, path, p, (m) => {
    const mapping = (key: string) =>
      field(
        m,
        key,
        path,
        p,
        (x, xp, pp) => asDict(x, xp, pp, asString),
        () => new Map<string, string>(),
      );
    const type = mapping("type");
    const impact = mapping("impact");
    const severity = mapping("severity");
    const priority = mapping("priority");
    return type && impact && severity && priority
      ? { type, impact, severity, priority }
      : undefined;
  });
}

function parseTitlePatterns(
  v: unknown,
  path: string,
  p: Problems,
): TitlePatterns | undefined {
  return asModel(v, path, p, (m) => {
    const type = field(
      m,
      "type",
      path,
      p,
      (x, xp, pp) => asDict(x, xp, pp, strList),
      () => new Map<string, string[]>(),
    );
    return type ? { type } : undefined;
  });
}

function parseClassification(
  v: unknown,
  path: string,
  p: Problems,
): Map<string, Map<string, ClassificationMatch>> | undefined {
  return asDict(v, path, p, (category, categoryPath, pp) =>
    asDict(category, categoryPath, pp, parseClassificationMatch),
  );
}

/** Converts parsed YAML (Maps) to plain JSON-like objects. */
function toPlain(v: unknown): unknown {
  if (v instanceof Map) {
    const out: Record<string, unknown> = {};
    for (const [k, x] of v as Map<unknown, unknown>) {
      out[String(k)] = toPlain(x);
    }
    return out;
  }
  if (Array.isArray(v)) {
    return v.map(toPlain);
  }
  return v;
}

function parseColors(
  v: unknown,
  path: string,
  p: Problems,
): Record<string, unknown> | undefined {
  const dict = asDict(v, path, p, (x) => x);
  return dict === undefined ? undefined : (toPlain(dict) as Record<string, unknown>);
}

/** Moves legacy `label_mappings` / `title_patterns` into `classification`. */
function migrateLegacyMappings(
  classification: Map<string, Map<string, ClassificationMatch>>,
  labelMappings: LabelMappings,
  titlePatterns: TitlePatterns,
): void {
  const matchRule = (category: string, value: string): ClassificationMatch => {
    let values = classification.get(category);
    if (values === undefined) {
      values = new Map();
      classification.set(category, values);
    }
    let rule = values.get(value);
    if (rule === undefined) {
      rule = { labels: [], title: [] };
      values.set(value, rule);
    }
    return rule;
  };

  const legacyLabels: [string, Map<string, string>][] = [
    ["type", labelMappings.type],
    ["impact", labelMappings.impact],
    ["impact", labelMappings.severity],
    ["priority", labelMappings.priority],
  ];
  for (const [category, mapping] of legacyLabels) {
    for (const [label, value] of mapping) {
      matchRule(category, value).labels.push(label);
    }
  }
  for (const [typeName, keywords] of titlePatterns.type) {
    const rule = matchRule("type", typeName);
    for (const keyword of keywords) {
      rule.title.push(`contains:${keyword}`);
    }
  }
}

function buildDomainRule(
  m: Map<unknown, unknown>,
  p: Problems,
): DomainRule | undefined {
  const path = "";
  const projectIds = field(
    m,
    "project_ids",
    path,
    p,
    (x, xp, pp) => asList(x, xp, pp, asInt),
    () => [],
  );
  const team = field(m, "team", path, p, asString, () => "default");
  const labelMappings = field(m, "label_mappings", path, p, parseLabelMappings, () => ({
    type: new Map<string, string>(),
    impact: new Map<string, string>(),
    severity: new Map<string, string>(),
    priority: new Map<string, string>(),
  }));
  const titlePatterns = field(m, "title_patterns", path, p, parseTitlePatterns, () => ({
    type: new Map<string, string[]>(),
  }));
  const classification = field(
    m,
    "classification",
    path,
    p,
    parseClassification,
    () => new Map<string, Map<string, ClassificationMatch>>(),
  );
  const contexts = field(m, "contexts", path, p, parseContexts, () => ({
    method: null,
    patterns: [],
    rules: [],
    require_assignment: false,
  }));
  const workflow = field(m, "workflow", path, p, parseWorkflow, () => ({
    stages: [],
  }));
  const validation = field(m, "validation", path, p, parseValidation, () => ({
    required_labels: new Map<string, string[]>(),
    required_fields: new Map<string, string[]>(),
    stale_threshold_days: 30,
    max_cycle_time_days: 90,
  }));
  const colors = field(m, "colors", path, p, parseColors, () => ({}));

  if (
    !projectIds ||
    team === undefined ||
    !labelMappings ||
    !titlePatterns ||
    !classification ||
    !contexts ||
    !workflow ||
    !validation ||
    !colors
  ) {
    return undefined;
  }

  if (classification.size === 0) {
    migrateLegacyMappings(classification, labelMappings, titlePatterns);
  }
  let finalClassification = classification;
  if (classification.has("severity") && !classification.has("impact")) {
    finalClassification = new Map(
      [...classification].map(([k, v]) => [k === "severity" ? "impact" : k, v]),
    );
  }

  return {
    project_ids: projectIds,
    team,
    label_mappings: labelMappings,
    title_patterns: titlePatterns,
    classification: finalClassification,
    contexts,
    workflow,
    validation,
    colors,
  };
}

/** The rule used when no rule file applies (`DomainRule()` in Python). */
export function defaultRule(): DomainRule {
  const problems: Problems = [];
  const rule = buildDomainRule(new Map(), problems);
  if (rule === undefined) {
    throw new Error("default rule failed validation");
  }
  return rule;
}

function* regexPatterns(rule: DomainRule): Generator<[string, string]> {
  for (const [category, values] of rule.classification) {
    for (const [value, match] of values) {
      const base = `classification.${category}.${value}`;
      for (const [i, pattern] of match.labels.entries()) {
        yield [`${base}.labels.${i}`, pattern];
      }
      for (const [i, pattern] of match.title.entries()) {
        yield [`${base}.title.${i}`, pattern];
      }
    }
  }
  for (const [i, ctx] of rule.contexts.rules.entries()) {
    for (const [j, pattern] of ctx.labels.entries()) {
      yield [`contexts.rules.${i}.labels.${j}`, pattern];
    }
    for (const [j, pattern] of ctx.title.entries()) {
      yield [`contexts.rules.${i}.title.${j}`, pattern];
    }
  }
  for (const [i, stage] of rule.workflow.stages.entries()) {
    for (const [j, pattern] of stage.labels.entries()) {
      yield [`workflow.stages.${i}.labels.${j}`, pattern];
    }
  }
  for (const [issueType, patterns] of rule.validation.required_labels) {
    for (const [j, pattern] of patterns.entries()) {
      yield [`validation.required_labels.${issueType}.${j}`, pattern];
    }
  }
}

function regexProblems(rule: DomainRule): Problems {
  const problems: Problems = [];
  for (const [path, pattern] of regexPatterns(rule)) {
    if (!pattern.startsWith("regex:")) {
      continue;
    }
    const compiled = compilePythonRegex(pattern.slice("regex:".length));
    if (!compiled.ok) {
      problems.push({
        kind: "regex",
        path,
        message: `Unsupported regex ${JSON.stringify(pattern)}: ${compiled.message}`,
      });
    }
  }
  return problems;
}

const PY_YAML_BOOL_TAG = "tag:yaml.org,2002:bool";
const PY_YAML_TRUE = /^(?:[Yy]es|YES|[Tt]rue|TRUE|[Oo]n|ON)$/;
const PY_YAML_FALSE = /^(?:[Nn]o|NO|[Ff]alse|FALSE|[Oo]ff|OFF)$/;
const PY_YAML_FLOAT =
  /^(?:[-+]?[0-9][0-9_]*\.[0-9_]*(?:[eE][-+][0-9]+)?|[-+]?\.[0-9][0-9_]*(?:[eE][-+][0-9]+)?)$/;

/**
 * Narrows the YAML 1.1 scalars to what PyYAML resolves: `y`/`n` are strings
 * (not booleans) and a float needs a dot, so `1e3` stays a string.
 */
function pyYamlScalars(tags: Tags): Tags {
  return tags
    .filter((t) => typeof t === "string" || !("format" in t && t.format === "EXP"))
    .map((t) => {
      if (typeof t === "string") {
        return t;
      }
      const tag = t as ScalarTag;
      if (tag.tag === PY_YAML_BOOL_TAG) {
        return {
          ...tag,
          test: tag.identify?.(true) ? PY_YAML_TRUE : PY_YAML_FALSE,
        };
      }
      if (tag.tag === "tag:yaml.org,2002:float" && !tag.test?.test(".inf")) {
        return { ...tag, test: PY_YAML_FLOAT };
      }
      return t;
    });
}

/** Parses and validates one rule file's YAML text. Never throws. */
export function parseRuleFile(name: string, text: string): RuleParseResult {
  const withFile = (problems: Problems): RuleProblem[] =>
    problems.map((problem) => ({ file: name, ...problem }));

  const doc = parseDocument(text, {
    version: "1.1",
    uniqueKeys: false,
    customTags: pyYamlScalars,
  });
  // PyYAML safe_load rejects unknown tags; the yaml package only warns.
  const tagWarnings = doc.warnings.filter((w) => w.code === "TAG_RESOLVE_FAILED");
  const yamlErrors = [...doc.errors, ...tagWarnings];
  if (yamlErrors.length > 0) {
    return {
      rule: null,
      problems: withFile(
        yamlErrors.map((e) => ({ kind: "yaml", path: "", message: e.message })),
      ),
    };
  }

  let data: unknown;
  try {
    data = doc.toJS({ mapAsMap: true });
  } catch (error) {
    // Raised when a document exceeds the alias limit (billion-laughs guard).
    return {
      rule: null,
      problems: withFile([
        {
          kind: "yaml",
          path: "",
          message: error instanceof Error ? error.message : String(error),
        },
      ]),
    };
  }
  const isEmpty =
    !data || (data instanceof Map && data.size === 0) ||
    (Array.isArray(data) && data.length === 0);
  const problems: Problems = [];
  const rule = isEmpty
    ? defaultRule()
    : asModel(data, "", problems, (m) => buildDomainRule(m, problems));
  if (rule === undefined) {
    return { rule: null, problems: withFile(problems) };
  }
  return { rule, problems: withFile(regexProblems(rule)) };
}

/**
 * Loads every `*.yaml` file in name order (like `RuleLoader._load_all`).
 *
 * Differences from Python: a file that fails to parse or claims a project id
 * already claimed by an earlier file is skipped with a problem; Python skips
 * unparsable files the same way but aborts the whole load on a conflict.
 */
export function loadRules(files: readonly RuleFile[]): RuleSet {
  const rules = new Map<number, DomainRule>();
  const claimedBy = new Map<number, string>();
  const problems: RuleProblem[] = [];
  let defaultFile: string | null = null;

  const yamlFiles = files
    .filter((f) => f.name.endsWith(".yaml"))
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));

  for (const file of yamlFiles) {
    const parsed = parseRuleFile(file.name, file.text);
    problems.push(...parsed.problems);
    const rule = parsed.rule;
    if (rule === null) {
      continue;
    }

    const seenInFile = new Set<number>();
    const conflict = rule.project_ids.find((id) => {
      if (claimedBy.has(id) || seenInFile.has(id)) {
        return true;
      }
      seenInFile.add(id);
      return false;
    });
    if (conflict !== undefined) {
      problems.push({
        file: file.name,
        kind: "conflict",
        path: "project_ids",
        message: `Project ${conflict} is claimed by both '${claimedBy.get(conflict) ?? file.name}' and '${file.name}'`,
      });
      continue;
    }

    for (const id of rule.project_ids) {
      claimedBy.set(id, file.name);
      rules.set(id, rule);
    }
    if (rule.project_ids.length === 0) {
      if (defaultFile === null) {
        defaultFile = file.name;
        rules.set(0, rule);
      } else {
        problems.push({
          file: file.name,
          kind: "unused_default",
          path: "project_ids",
          message:
            `'${file.name}' applies to all other projects, like '${defaultFile}', which comes first. ` +
            `'${file.name}' has no effect until it lists project ids or '${defaultFile}' does.`,
        });
      }
    }
  }

  return {
    rules,
    problems,
    getRule: (projectId) => rules.get(projectId) ?? rules.get(0) ?? null,
    getDefaultRule: defaultRule,
  };
}
