import { buildLabelInventory } from "./labelInventory";
import { matchesPattern, ruleLabelPatterns } from "./rulePatterns";
import { isBacklogWord, SUGGEST_SCOPES, suggestRows, type SuggestSection } from "./ruleSuggestions";
import type { IssueItem, RuleSetBody, RuleSetItem, UnmappedLabel } from "./types";

export interface SetupNudge {
  /** Distinct labels on issues that no rule of the issue's rule set uses. */
  count: number;
  /** Rule section whose suggestions are shown first. */
  section: SuggestSection;
}

const DISMISS_PREFIX = "insights_setup_banner_dismissed:";
const SECTIONS = Object.keys(SUGGEST_SCOPES) as SuggestSection[];
const SECTION_ORDER: SuggestSection[] = ["type", "priority", "stages", "impact"];

/**
 * Labels on `issues` that no classification, stage or context pattern of `rule`
 * matches, except the words Backlog already covers (To Do, open, ...).
 */
export function unmappedLabels(issues: IssueItem[], rule: RuleSetBody): UnmappedLabel[] {
  const patterns = ruleLabelPatterns(rule);
  return buildLabelInventory(issues, {})
    .filter(
      (item) =>
        !isBacklogWord(item.name) && !patterns.some((pattern) => matchesPattern(pattern, item.name)),
    )
    .map(({ name, count }) => ({ name, count }));
}

function isUnclassified(issue: IssueItem): boolean {
  return !issue.issue_type && issue.priority === "Unset" && issue.stage === "Backlog";
}

/** The rule set that judges issues of each project: the one claiming it, else the default. */
function ruleSetResolver(
  ruleSets: RuleSetItem[],
  defaultName: string | null,
): (projectId: number) => RuleSetItem | undefined {
  const byProject = new Map<number, RuleSetItem>();
  for (const set of ruleSets) {
    for (const id of set.rule.project_ids) byProject.set(id, set);
  }
  const fallback = ruleSets.find((set) => set.name === defaultName);
  return (projectId) => byProject.get(projectId) ?? fallback;
}

/**
 * The issues the rule set `name` judges. `projectIds` are the projects it
 * claims while being edited, replacing the saved ones; they win over the
 * claims of other rule sets.
 */
export function issuesGovernedBy(
  issues: IssueItem[],
  ruleSets: RuleSetItem[],
  defaultName: string | null,
  name: string,
  projectIds: number[],
): IssueItem[] {
  const current = ruleSets.find((set) => set.name === name);
  if (!current) return [];
  const edited = { ...current, rule: { ...current.rule, project_ids: projectIds } };
  const resolve = ruleSetResolver(
    [...ruleSets.filter((set) => set !== current), edited],
    defaultName,
  );
  return issues.filter((issue) => resolve(issue.project_id)?.name === name);
}

/**
 * Decides whether to offer rule setup. Each issue is judged against the rule
 * set of its project, or the default rule set. The nudge needs an unmapped
 * label and one of: a suggestion scope (`type::`, `status::`, ...) would
 * propose it, or most open issues carry no type, priority or stage.
 */
export function computeSetupNudge(
  issues: IssueItem[],
  ruleSets: RuleSetItem[],
  defaultName: string | null,
): SetupNudge | null {
  const resolve = ruleSetResolver(ruleSets, defaultName);
  const governed = new Map<RuleSetItem, IssueItem[]>();
  for (const issue of issues) {
    const set = resolve(issue.project_id);
    if (set) governed.set(set, [...(governed.get(set) ?? []), issue]);
  }

  const unmapped = new Set<string>();
  const suggested: Record<SuggestSection, number> = { type: 0, impact: 0, priority: 0, stages: 0 };
  for (const [set, group] of governed) {
    const missing = unmappedLabels(group, set.rule);
    for (const { name } of missing) unmapped.add(name);
    const names = new Set(missing.map((label) => label.name));
    const inventory = buildLabelInventory(group, {}).filter((item) => names.has(item.name));
    for (const section of SECTIONS) suggested[section] += suggestRows(section, set.rule, inventory).length;
  }
  if (unmapped.size === 0) return null;

  const section = SECTION_ORDER.reduce((best, next) => (suggested[next] > suggested[best] ? next : best));
  const open = issues.filter((issue) => issue.state === "opened");
  const mostlyUnclassified = open.filter(isUnclassified).length * 2 > open.length;
  if (suggested[section] === 0 && !mostlyUnclassified) return null;
  return { count: unmapped.size, section };
}

/** Identifies the current rules, so a dismissal lapses once any rule set is saved. */
export function setupDismissKey(ruleSets: RuleSetItem[]): string {
  return ruleSets.map((set) => `${set.name}@${set.revision}`).join("|");
}

export function isSetupDismissed(key: string): boolean {
  try {
    return localStorage.getItem(DISMISS_PREFIX + key) === "1";
  } catch {
    return false;
  }
}

export function dismissSetup(key: string): void {
  try {
    localStorage.setItem(DISMISS_PREFIX + key, "1");
  } catch {
    // ignore storage restriction
  }
}
