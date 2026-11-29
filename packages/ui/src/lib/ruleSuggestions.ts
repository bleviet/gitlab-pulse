import type { LabelInventoryItem } from "./labelInventory";
import { getCategory, setCategoryValues } from "./ruleDraft";
import { matchesPattern, parsePattern, ruleLabelPatterns, serializePattern } from "./rulePatterns";
import type { MatcherRule, RuleSetBody, SectionId, WorkflowStage } from "./types";

export type SuggestSection = "type" | "impact" | "priority" | "stages";
export type StageKind = "active" | "waiting" | "completed";

export interface Suggestion {
  name: string;
  label: string;
  count: number;
  existingRowIndex: number | null;
  kind?: StageKind;
}

export const SUGGEST_SCOPES: Record<SuggestSection, string[]> = {
  type: ["type", "kind"],
  impact: ["impact", "severity", "sev"],
  priority: ["priority", "prio"],
  stages: ["workflow", "status", "stage", "state"],
};

const IMPACT_RANK: string[][] = [
  ["critical", "blocker"],
  ["high", "major"],
  ["medium", "normal"],
  ["low", "minor", "trivial"],
];

const STAGE_RANK: string[][] = [
  ["backlog", "todo", "to do", "ready", "open"],
  ["design", "architecture", "analysis", "refinement"],
  ["doing", "in progress", "implementation", "development", "dev", "coding"],
  ["review", "mr open"],
  ["test", "testing", "qa", "verify", "validation"],
  ["done", "closed", "released", "complete", "completed"],
];

const COMPLETED = ["done", "closed", "released", "complete", "completed"];
const WAITING = [
  "review",
  "test",
  "testing",
  "qa",
  "verify",
  "validation",
  "blocked",
  "waiting",
  "ready",
  "backlog",
  "todo",
  "to do",
  "open",
];

const TYPE_WORDS: Record<string, string> = {
  bug: "Bug",
  defect: "Bug",
  fault: "Bug",
  feature: "Feature",
  enhancement: "Feature",
  story: "Feature",
  "user story": "Feature",
  task: "Task",
  chore: "Task",
  maintenance: "Task",
  epic: "Epic",
  incident: "Incident",
};

const PRIORITY_WORDS: Record<string, string> = {
  urgent: "P1",
  critical: "P1",
  "high priority": "P2",
  "medium priority": "P3",
  "low priority": "P4",
};

const SEVERITY_WORDS: Record<string, string> = {
  critical: "Critical",
  blocker: "Critical",
  high: "High",
  major: "High",
  medium: "Medium",
  normal: "Medium",
  low: "Low",
  minor: "Low",
  trivial: "Low",
};
const SEVERITY_LEVELS = ["Critical", "High", "Medium", "Low"];
const SEVERITY_ALONE = ["blocker", "major", "minor", "trivial"];

const STAGE_WORDS: Record<string, [string, StageKind]> = {
  doing: ["In Progress", "active"],
  "in progress": ["In Progress", "active"],
  wip: ["In Progress", "active"],
  implementation: ["Implementation", "active"],
  development: ["Implementation", "active"],
  review: ["Review", "waiting"],
  "code review": ["Review", "waiting"],
  "in review": ["Review", "waiting"],
  qa: ["Testing", "waiting"],
  testing: ["Testing", "waiting"],
  test: ["Testing", "waiting"],
  verification: ["Testing", "waiting"],
  blocked: ["Blocked", "waiting"],
  "on hold": ["On Hold", "waiting"],
  waiting: ["Waiting", "waiting"],
  done: ["Done", "completed"],
  closed: ["Done", "completed"],
  resolved: ["Done", "completed"],
  released: ["Released", "completed"],
};

interface Proposal {
  name: string;
  kind?: StageKind;
}

const BACKLOG_WORDS = ["backlog", "todo", "to do", "open"];

/**
 * Whether a label only says "not started": issues without a stage are in
 * Backlog already, so such a label needs no row. A `scope::` counts only when
 * the scope names a stage (`status::todo`).
 */
export function isBacklogWord(label: string): boolean {
  const at = label.indexOf("::");
  const value = at > 0 ? label.slice(at + 2) : label;
  if (at > 0 && !SUGGEST_SCOPES.stages.includes(label.slice(0, at).toLowerCase())) return false;
  return BACKLOG_WORDS.includes(value.toLowerCase().replace(/[-_:\s]+/g, " ").trim());
}

function lookup(table: Record<string, string>, word: string): string | undefined {
  return Object.hasOwn(table, word) ? table[word] : undefined;
}

/** Proposes a row for a label without a `scope::`, from the whole label only. */
function vocabulary(section: SuggestSection, label: string): Proposal | null {
  const word = label.toLowerCase().replace(/[-_:\s]+/g, " ").trim();
  if (section === "type") {
    const name = lookup(TYPE_WORDS, word);
    return name ? { name } : null;
  }
  if (section === "priority") {
    const level = /^(?:p|prio|priority) ?([1-4])$/.exec(word);
    const name = level ? `P${level[1]}` : lookup(PRIORITY_WORDS, word);
    return name ? { name } : null;
  }
  if (section === "impact") {
    const prefixed = /^(?:severity|sev|impact) ?(.+)$/.exec(word)?.[1];
    const name = prefixed
      ? /^[1-4]$/.test(prefixed)
        ? SEVERITY_LEVELS[Number(prefixed) - 1]
        : lookup(SEVERITY_WORDS, prefixed)
      : SEVERITY_ALONE.includes(word)
        ? lookup(SEVERITY_WORDS, word)
        : undefined;
    return name ? { name } : null;
  }
  if (!Object.hasOwn(STAGE_WORDS, word)) return null;
  const [name, kind] = STAGE_WORDS[word];
  return { name, kind };
}

/** Proposes a row for a `scope::value` label whose scope belongs to the section. */
function scoped(section: SuggestSection, label: string): Proposal | null {
  const at = label.indexOf("::");
  const value = label.slice(at + 2);
  if (!SUGGEST_SCOPES[section].includes(label.slice(0, at).toLowerCase()) || value === "") return null;
  const name = displayName(section, value);
  if (name === "" || (section === "stages" && isBacklogWord(label))) return null;
  return section === "stages" ? { name, kind: stageKind(value) } : { name };
}

export function isSuggestSection(section: SectionId): section is SuggestSection {
  return section in SUGGEST_SCOPES;
}

function rankOf(table: string[][], word: string): number {
  const index = table.findIndex((words) => words.includes(word));
  return index === -1 ? table.length : index;
}

function spaced(value: string): string {
  return value.replace(/[-_]+/g, " ").trim().toLowerCase();
}

function displayName(section: SuggestSection, value: string): string {
  if (section === "priority" && /^\d+$/.test(value)) return `P${Number(value)}`;
  return value
    .replace(/[-_]+/g, " ")
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(" ");
}

function rowsOf(section: SuggestSection, rule: RuleSetBody): Array<{ name: string; labels: string[] }> {
  return section === "stages" ? rule.workflow.stages : getCategory(rule, section);
}

function isCovered(label: string, rows: Array<{ labels: string[] }>): boolean {
  return rows.some((row) =>
    row.labels.some((raw) => {
      const { mode, value } = parsePattern(raw);
      if (mode === "exact") return value === label;
      if (mode === "contains") return label.includes(value);
      return false;
    }),
  );
}

function stageKind(value: string): StageKind {
  const word = spaced(value);
  if (COMPLETED.includes(word)) return "completed";
  if (WAITING.includes(word)) return "waiting";
  return "active";
}

function compare(section: SuggestSection, a: Suggestion, b: Suggestion): number {
  const wa = spaced(a.name);
  const wb = spaced(b.name);
  if (section === "impact") {
    return rankOf(IMPACT_RANK, wa) - rankOf(IMPACT_RANK, wb) || a.name.localeCompare(b.name);
  }
  if (section === "stages") {
    return rankOf(STAGE_RANK, wa) - rankOf(STAGE_RANK, wb) || a.name.localeCompare(b.name);
  }
  if (section === "priority") {
    const na = /^p\d+$/i.test(a.name) ? Number(a.name.slice(1)) : null;
    const nb = /^p\d+$/i.test(b.name) ? Number(b.name.slice(1)) : null;
    if (na !== null || nb !== null) {
      if (na === null) return 1;
      if (nb === null) return -1;
      return na - nb;
    }
    return rankOf(IMPACT_RANK, wa) - rankOf(IMPACT_RANK, wb) || a.name.localeCompare(b.name);
  }
  return a.name.localeCompare(b.name);
}

export function suggestRows(
  section: SuggestSection,
  rule: RuleSetBody,
  inventory: LabelInventoryItem[],
): Suggestion[] {
  const rows = rowsOf(section, rule);
  const suggestions: Suggestion[] = [];
  for (const item of inventory) {
    const proposal = item.name.includes("::")
      ? item.name.indexOf("::") > 0
        ? scoped(section, item.name)
        : null
      : vocabulary(section, item.name);
    if (!proposal || item.count === 0 || isCovered(item.name, rows)) continue;
    const existing = rows.findIndex(
      (r) => r.name.trim().toLowerCase() === proposal.name.toLowerCase(),
    );
    suggestions.push({
      name: proposal.name,
      label: item.name,
      count: item.count,
      existingRowIndex: existing === -1 ? null : existing,
      ...(proposal.kind ? { kind: proposal.kind } : {}),
    });
  }
  return suggestions.sort((a, b) => compare(section, a, b));
}

/**
 * Labels used on issues that no rule of `rule` matches, except `exclude` and
 * the words Backlog already covers, most used first.
 */
export function otherUnmappedLabels(
  rule: RuleSetBody,
  inventory: LabelInventoryItem[],
  exclude: string[],
): LabelInventoryItem[] {
  const patterns = ruleLabelPatterns(rule);
  const skipped = new Set(exclude);
  return inventory
    .filter(
      (item) =>
        item.count > 0 &&
        !skipped.has(item.name) &&
        !isBacklogWord(item.name) &&
        !patterns.some((pattern) => matchesPattern(pattern, item.name)),
    )
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
}

export function applySuggestions(
  section: SuggestSection,
  rule: RuleSetBody,
  chosen: Suggestion[],
): RuleSetBody {
  const rows: Array<MatcherRule | WorkflowStage> = [...rowsOf(section, rule)] as Array<
    MatcherRule | WorkflowStage
  >;
  for (const suggestion of chosen) {
    const pattern = serializePattern({ mode: "exact", value: suggestion.label });
    let index = rows.findIndex((r) => r.name.trim().toLowerCase() === suggestion.name.toLowerCase());
    if (index === -1) {
      rows.push(
        section === "stages"
          ? { name: suggestion.name, labels: [], type: suggestion.kind ?? "active", description: "" }
          : { name: suggestion.name, labels: [], title: [] },
      );
      index = rows.length - 1;
    }
    const target = rows[index];
    if (!target.labels.includes(pattern)) {
      rows[index] = { ...target, labels: [...target.labels, pattern] };
    }
  }
  if (section === "stages") {
    return { ...rule, workflow: { ...rule.workflow, stages: rows as WorkflowStage[] } };
  }
  return setCategoryValues(rule, section, rows as MatcherRule[]);
}
