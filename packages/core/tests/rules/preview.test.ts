/**
 * Rule preview tests plus golden parity: fixtures in
 * `golden/preview/fixtures/` hold the `ImpactSummary` the Python
 * `summarize_impact` returned for synthetic issues and rule files. They were
 * generated once from the Python implementation before it was removed and are
 * frozen expectations, not regenerated. Values are compared after the normalization
 * `golden/parity.test.ts` uses: sorted keys, NaN as null, floats within 1e-9.
 */

import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import type { RawIssue } from "../../src/types.js";
import { loadRules, parseRuleFile } from "../../src/rules/loader.js";
import type { DomainRule, RuleFile } from "../../src/rules/loader.js";
import {
  CONFIGURATION_CONFLICT_MESSAGE,
  ConfigurationConflictError,
  previewImpact,
} from "../../src/rules/preview.js";
import type { CountChange, ImpactSummary } from "../../src/rules/preview.js";
import { effectiveDefaultName, parseRuleYaml } from "../../src/rules/store.js";

const NOW = new Date("2025-03-01T12:00:00Z");
const DAY = 86_400_000;

function ago(days: number): string {
  return new Date(NOW.getTime() - days * DAY).toISOString();
}

function issue(
  id: number,
  state: "opened" | "closed",
  labels: string[],
  title: string,
  days: number,
  projectId = 1,
): RawIssue {
  return {
    id,
    iid: id,
    project_id: projectId,
    title,
    state,
    created_at: ago(60),
    updated_at: ago(days),
    closed_at: state === "closed" ? NOW.toISOString() : null,
    labels,
    description: null,
    work_item_type: "ISSUE",
    parent_id: null,
    child_ids: [],
    web_url: null,
    assignee: "someone",
    milestone: null,
    milestone_id: null,
    milestone_due_date: null,
    milestone_start_date: null,
  };
}

const TODAY_YAML = `
project_ids: []
team: "default"
classification:
  type:
    Bug:
      labels: ["type::bug"]
workflow:
  stages:
    - name: "Review"
      labels: ["workflow::review"]
    - name: "Testing"
      labels: ["workflow::test"]
contexts:
  rules:
    - name: "A"
      labels: ["contains:project::A"]
    - name: "B"
      labels: ["contains:project::B"]
validation:
  stale_threshold_days: 30
`;

const P2_YAML =
  'project_ids: [2]\nclassification:\n  type:\n    Mine:\n      labels: ["only::mine"]\n';

const ROWS: RawIssue[] = [
  issue(1, "opened", ["type::bug", "workflow::review"], "Crash on start", 20),
  issue(2, "opened", ["kind::defect"], "Odd defect", 20),
  issue(3, "opened", ["workflow::review", "workflow::test", "project::A", "project::B"], "Multi", 20),
  issue(4, "closed", ["type::bug"], "Old bug", 20),
];

function load(text: string): DomainRule {
  const parsed = parseRuleFile("t.yaml", text);
  if (parsed.rule === null) throw new Error(JSON.stringify(parsed.problems));
  return parsed.rule;
}

interface Setup {
  projects: Map<number, RawIssue[]>;
  files: RuleFile[];
  draft: DomainRule;
}

function setup(): Setup {
  return {
    projects: new Map([[1, [...ROWS]]]),
    files: [{ name: "default.yaml", text: TODAY_YAML }],
    draft: load(TODAY_YAML),
  };
}

function preview(
  s: Setup,
  options: { name?: string; others?: Map<string, DomainRule>; saved?: DomainRule | null } = {},
): ImpactSummary {
  return previewImpact({
    issuesByProject: s.projects,
    current: loadRules(s.files),
    name: options.name ?? "default",
    draft: s.draft,
    others: options.others ?? new Map(),
    saved: options.saved ?? null,
    now: NOW,
  });
}

function triples(changes: CountChange[]): [string | null, number, number][] {
  return changes.map((c) => [c.name, c.before, c.after]);
}

function matchOf(rule: DomainRule, category: string, value: string) {
  const found = rule.classification.get(category)?.get(value);
  if (found === undefined) throw new Error(`no ${category}.${value}`);
  return found;
}

describe("previewImpact", () => {
  it("moves issues from unset to type when a label is added", () => {
    const s = setup();
    matchOf(s.draft, "type", "Bug").labels.push("kind::defect");
    const impact = preview(s);
    expect(triples(impact.types)).toEqual([
      ["Bug", 2, 3],
      [null, 2, 1],
    ]);
    expect(impact.total_issues).toBe(4);
    expect(impact.project_ids).toEqual([1]);
  });

  it("puts Backlog first and Done last when stages are reordered", () => {
    const s = setup();
    s.draft.workflow.stages.reverse();
    expect(triples(preview(s).stages)).toEqual([
      ["Backlog", 1, 1],
      ["Testing", 0, 1],
      ["Review", 2, 1],
      ["Done", 1, 1],
    ]);
  });

  it("raises the stale count when the threshold drops", () => {
    const s = setup();
    s.draft.validation.stale_threshold_days = 10;
    expect(triples(preview(s).quality)).toEqual([["STALE", 0, 3]]);
  });

  it("counts distinct issue ids when contexts explode", () => {
    const impact = preview(setup());
    expect(triples(impact.contexts)).toEqual([
      ["A", 1, 1],
      ["B", 1, 1],
      [null, 3, 3],
    ]);
    expect(impact.types.reduce((sum, c) => sum + c.after, 0)).toBe(4);
  });

  it("skips claimed projects for a default draft", () => {
    const s = setup();
    s.projects.set(2, [issue(20, "opened", [], "Other", 1, 2)]);
    s.projects.set(3, [issue(30, "opened", [], "Third", 1, 3)]);
    const impact = preview(s, { others: new Map([["x", parseRuleYaml("project_ids: [2]")]]) });
    expect(impact.project_ids).toEqual([1, 3]);
    expect(impact.total_issues).toBe(5);
  });

  it("governs the explicit project ids", () => {
    const s = setup();
    s.projects.set(2, [issue(20, "opened", [], "Other", 1, 2)]);
    s.draft.project_ids = [2, 99];
    const impact = preview(s);
    expect(impact.project_ids).toEqual([2]);
    expect(impact.total_issues).toBe(1);
  });

  it("uses the project specific rule for the before side", () => {
    const s = setup();
    s.projects.set(2, [issue(20, "opened", ["only::mine"], "Other", 1, 2)]);
    s.files.push({ name: "p2.yaml", text: P2_YAML });
    s.draft.project_ids = [2];
    expect(triples(preview(s).types)).toEqual([
      ["Mine", 1, 0],
      [null, 0, 1],
    ]);
  });

  it("counts pattern hits", () => {
    const s = setup();
    const bug = matchOf(s.draft, "type", "Bug");
    bug.title = ["contains:Crash", "regex:^Old", "contains:zzz"];
    bug.labels = ["type::bug", "exact:none", "regex:^workflow::"];
    s.draft.validation.required_labels = new Map([["Bug", ["contains:kind"]]]);
    const impact = preview(s);
    expect(impact.label_pattern_counts["type::bug"]).toBe(2);
    expect(impact.label_pattern_counts["exact:none"]).toBe(0);
    expect(impact.label_pattern_counts["regex:^workflow::"]).toBe(2);
    expect(impact.label_pattern_counts["contains:kind"]).toBe(1);
    expect(impact.label_pattern_counts["contains:project::A"]).toBe(1);
    expect({ ...impact.title_pattern_counts }).toEqual({
      "contains:Crash": 1,
      "regex:^Old": 1,
      "contains:zzz": 0,
    });
  });

  it("sorts unmapped labels by count then name and caps them", () => {
    const s = setup();
    const many = Array.from({ length: 120 }, (_, i) => `lbl${String(i).padStart(3, "0")}`);
    s.projects.set(1, [
      ...ROWS,
      issue(5, "opened", many, "Many", 1),
      issue(6, "opened", ["kind::defect"], "Dup", 1),
    ]);
    const impact = preview(s);
    expect(impact.unmapped_label_total).toBe(121);
    expect(impact.unmapped_labels).toHaveLength(100);
    expect(impact.unmapped_labels[0]).toEqual({ name: "kind::defect", count: 2 });
    expect(impact.unmapped_labels.slice(1, 4).map((u) => u.name)).toEqual([
      "lbl000",
      "lbl001",
      "lbl002",
    ]);
    expect(impact.unmapped_labels.map((u) => u.name)).not.toContain("workflow::review");
  });

  it("omits rows without any issues and does not modify its inputs", () => {
    const s = setup();
    s.draft.classification.get("type")?.set("Feature", { labels: ["type::feature"], title: [] });
    s.draft.workflow.stages.push({ name: "Empty", labels: ["nope"], type: "waiting", description: "" });
    s.draft.contexts.rules.push({ name: "Unused", labels: ["nope"], title: [] });
    const before = JSON.stringify([...s.projects]);
    const impact = preview(s);
    const names = (changes: CountChange[]) => changes.map((c) => c.name);
    expect(names(impact.types)).not.toContain("Feature");
    expect(names(impact.stages)).not.toContain("Empty");
    expect(names(impact.contexts)).not.toContain("Unused");
    expect(JSON.stringify([...s.projects])).toBe(before);
  });

  it("governs nothing for a default draft sorting after another default", () => {
    const s = setup();
    s.files.push({ name: "a_team.yaml", text: "team: a_team\n" });
    const impact = preview(s, { others: new Map([["a_team", load("team: a_team\n")]]) });
    expect(impact.project_ids).toEqual([]);
    expect(impact.total_issues).toBe(0);
    expect(impact.types).toEqual([]);
    expect(impact.stages).toEqual([]);
    expect(impact.contexts).toEqual([]);
  });

  it("governs everything for a default draft sorting before another default", () => {
    const s = setup();
    s.files.push({ name: "z_team.yaml", text: "team: z_team\n" });
    const impact = preview(s, { others: new Map([["z_team", load("team: z_team\n")]]) });
    expect(impact.project_ids).toEqual([1]);
    expect(impact.total_issues).toBe(4);
  });

  it("is not blocked by another default when the draft has explicit projects", () => {
    const s = setup();
    s.draft.project_ids = [1];
    const impact = preview(s, { name: "z_team", others: new Map([["a_team", load("team: x")]]) });
    expect(impact.project_ids).toEqual([1]);
  });

  describe("removed projects", () => {
    function removal(withDefault: boolean) {
      const s = setup();
      s.projects.set(2, [issue(20, "opened", ["only::mine"], "Other", 1, 2)]);
      s.files.push({ name: "p2.yaml", text: P2_YAML });
      const saved = load(P2_YAML);
      s.draft = load(P2_YAML);
      s.draft.project_ids = [99];
      const others = withDefault ? new Map([["default", load(TODAY_YAML)]]) : new Map<string, DomainRule>();
      return preview(s, { name: "p2", others, saved });
    }

    it("previews the fallback to the default rules", () => {
      const impact = removal(true);
      expect(impact.project_ids).toEqual([2]);
      expect(impact.total_issues).toBe(1);
      expect(triples(impact.types)).toEqual([
        ["Mine", 1, 0],
        [null, 0, 1],
      ]);
      expect({ ...impact.label_pattern_counts }).toEqual({ "only::mine": 0 });
    });

    it("falls back to the empty rule without any default", () => {
      expect(triples(removal(false).types)).toEqual([["Mine", 1, 0]]);
    });
  });

  it("still governs an added project", () => {
    const s = setup();
    s.projects.set(2, [issue(20, "opened", ["only::mine"], "Other", 1, 2)]);
    const saved = parseRuleYaml("project_ids: [99]");
    s.draft = parseRuleYaml("project_ids: [99, 2]");
    const impact = preview(s, {
      name: "p2",
      others: new Map([["default", load(TODAY_YAML)]]),
      saved,
    });
    expect(impact.project_ids).toEqual([2]);
    expect(impact.total_issues).toBe(1);
  });

  it("accepts the draft as YAML text", () => {
    const s = setup();
    const withText = previewImpact({
      issuesByProject: s.projects,
      current: loadRules(s.files),
      name: "default",
      draft: TODAY_YAML.replace("stale_threshold_days: 30", "stale_threshold_days: 10"),
      others: new Map(),
      now: NOW,
    });
    expect(triples(withText.quality)).toEqual([["STALE", 0, 3]]);
  });

  it("throws a typed conflict error with the dashboard message", () => {
    const s = setup();
    s.files = [
      { name: "a.yaml", text: "project_ids: [1]\nteam: a\n" },
      { name: "b.yaml", text: "project_ids: [1]\nteam: b\n" },
    ];
    expect(() => preview(s, { name: "c" })).toThrow(ConfigurationConflictError);
    expect(() => preview(s, { name: "c" })).toThrow(CONFIGURATION_CONFLICT_MESSAGE);
    expect(CONFIGURATION_CONFLICT_MESSAGE).toBe(
      "Two rule files claim the same project, so the effect cannot be calculated. " +
        "Ask the person who maintains the rule files to fix this.",
    );
  });

  it("uses the file name order for the effective default", () => {
    const sets = new Map<string, DomainRule>([
      ["a", parseRuleYaml("project_ids: [1]")],
      ["b", parseRuleYaml("")],
      ["a-b", parseRuleYaml("")],
      ["a1", parseRuleYaml("")],
    ]);
    expect(effectiveDefaultName(sets)).toBe("a-b");
  });
});

// --- golden parity -------------------------------------------------------------

interface Fixture {
  name: string;
  now: string;
  rules: RuleFile[];
  issues_by_project: Record<string, RawIssue[]>;
  edit: string;
  draft_text: string;
  expected_error: string | null;
  expected: ImpactSummary | null;
}

const fixturesDir = join(dirname(fileURLToPath(import.meta.url)), "../golden/preview/fixtures");
const fixtures: Fixture[] = readdirSync(fixturesDir)
  .filter((file) => file.endsWith(".json"))
  .sort()
  .map((file) => JSON.parse(readFileSync(join(fixturesDir, file), "utf8")) as Fixture);

const REL_TOLERANCE = 1e-9;

function normalize(value: unknown): unknown {
  if (typeof value === "number") return Number.isNaN(value) ? null : value;
  if (Array.isArray(value)) return value.map(normalize);
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([k, v]) => [k, normalize(v)]),
    );
  }
  return value ?? null;
}

function firstDifference(actual: unknown, expected: unknown, path: string): string | null {
  if (typeof actual === "number" && typeof expected === "number") {
    const scale = Math.max(Math.abs(actual), Math.abs(expected));
    return Math.abs(actual - expected) <= REL_TOLERANCE * scale ? null : `${path}: ${actual} != ${expected}`;
  }
  if (Array.isArray(actual) && Array.isArray(expected)) {
    if (actual.length !== expected.length) return `${path}: length ${actual.length} != ${expected.length}`;
    for (let i = 0; i < actual.length; i += 1) {
      const diff = firstDifference(actual[i], expected[i], `${path}[${i}]`);
      if (diff !== null) return diff;
    }
    return null;
  }
  if (
    actual !== null && expected !== null &&
    typeof actual === "object" && typeof expected === "object" &&
    !Array.isArray(actual) && !Array.isArray(expected)
  ) {
    const a = actual as Record<string, unknown>;
    const e = expected as Record<string, unknown>;
    for (const key of [...new Set([...Object.keys(a), ...Object.keys(e)])].sort()) {
      if (!(key in a)) return `${path}.${key}: missing in TypeScript`;
      if (!(key in e)) return `${path}.${key}: not in the fixture`;
      const diff = firstDifference(a[key], e[key], `${path}.${key}`);
      if (diff !== null) return diff;
    }
    return null;
  }
  return Object.is(actual, expected) ? null : `${path}: ${JSON.stringify(actual)} != ${JSON.stringify(expected)}`;
}

function runFixture(fixture: Fixture): ImpactSummary {
  const others = new Map<string, DomainRule>();
  let saved: DomainRule | null = null;
  for (const file of fixture.rules) {
    const name = file.name.replace(/\.yaml$/, "");
    const rule = load(file.text);
    if (name === fixture.edit) saved = rule;
    else others.set(name, rule);
  }
  return previewImpact({
    issuesByProject: new Map(
      Object.entries(fixture.issues_by_project).map(([id, issues]) => [Number(id), issues]),
    ),
    current: loadRules(fixture.rules),
    name: fixture.edit,
    draft: parseRuleYaml(fixture.draft_text),
    others,
    saved,
    now: new Date(fixture.now),
  });
}

describe("golden parity with the recorded Python preview", () => {
  it("has fixtures", () => {
    expect(fixtures.length).toBeGreaterThanOrEqual(15);
  });

  for (const fixture of fixtures) {
    if (fixture.expected === null) {
      it(`${fixture.name}: fails like the recorded Python run (${fixture.expected_error})`, () => {
        expect(fixture.expected_error).toBe("ConfigurationConflictError");
        expect(() => runFixture(fixture)).toThrow(ConfigurationConflictError);
      });
      continue;
    }
    const expected = fixture.expected;
    it(`${fixture.name}: same ImpactSummary`, () => {
      const actual = runFixture(fixture);
      expect(firstDifference(normalize(actual), normalize(expected), "impact")).toBeNull();
    });
  }
});
