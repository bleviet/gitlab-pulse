import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import {
  defaultRule,
  loadRules,
  parseRuleFile,
} from "../../src/rules/loader.js";
import type { DomainRule } from "../../src/rules/loader.js";

const here = dirname(fileURLToPath(import.meta.url));

function rule(text: string): DomainRule {
  const parsed = parseRuleFile("t.yaml", text);
  if (parsed.rule === null) {
    throw new Error(JSON.stringify(parsed.problems));
  }
  return parsed.rule;
}

/** Dicts (Maps and plain objects) as `[key, value]` entries, like generate.py. */
function ordered(value: unknown): unknown {
  if (value instanceof Map) {
    return [...(value as Map<unknown, unknown>)].map(([k, v]) => [k, ordered(v)]);
  }
  if (Array.isArray(value)) {
    return value.map(ordered);
  }
  if (value !== null && typeof value === "object") {
    return Object.entries(value).map(([k, v]) => [k, ordered(v)]);
  }
  return value;
}

describe("parity with Pydantic models", () => {
  const dumps = JSON.parse(
    readFileSync(join(here, "../golden/rule_dumps.json"), "utf8"),
  ) as { text: string; rule: unknown }[];

  it("covers the golden rule files", () => {
    expect(dumps.length).toBeGreaterThanOrEqual(15);
  });

  for (const [i, dump] of dumps.entries()) {
    const firstLine = dump.text.trim().split("\n")[0] ?? "";
    it(`#${i} ${firstLine}`, () => {
      const parsed = parseRuleFile("t.yaml", dump.text);
      if (dump.rule === null) {
        expect(parsed.rule).toBeNull();
      } else {
        expect(ordered(parsed.rule)).toEqual(dump.rule);
      }
    });
  }
});

describe("defaults", () => {
  it("builds the empty rule", () => {
    const r = defaultRule();
    expect(r.project_ids).toEqual([]);
    expect(r.team).toBe("default");
    expect(r.classification.size).toBe(0);
    expect(r.contexts).toEqual({
      method: null,
      patterns: [],
      rules: [],
      require_assignment: false,
    });
    expect(r.workflow.stages).toEqual([]);
    expect(r.validation.stale_threshold_days).toBe(30);
    expect(r.validation.max_cycle_time_days).toBe(90);
    expect(r.validation.required_labels.size).toBe(0);
    expect(r.colors).toEqual({});
  });

  it("treats empty, null, and blank documents as the default rule", () => {
    for (const text of ["", "# only a comment\n", "null\n", "{}\n", "[]\n"]) {
      expect(rule(text)).toEqual(defaultRule());
    }
  });

  it("fills field defaults inside nested models", () => {
    const r = rule(`
workflow:
  stages:
    - name: Only
contexts:
  rules:
    - name: Ctx
classification:
  type:
    Bug: {}
`);
    expect(r.workflow.stages).toEqual([
      { name: "Only", labels: [], type: "waiting", description: "" },
    ]);
    expect(r.contexts.rules).toEqual([{ name: "Ctx", labels: [], title: [] }]);
    expect(r.classification.get("type")?.get("Bug")).toEqual({ labels: [], title: [] });
  });

  it("ignores unknown fields", () => {
    expect(rule("team: x\nunknown: 1\n").team).toBe("x");
  });
});

describe("legacy migration", () => {
  it("migrates label_mappings and title_patterns when classification is empty", () => {
    const r = rule(`
label_mappings:
  type: {"type::bug": Bug, "bug-label": Bug}
  impact: {"impact::low": Low}
  severity: {"sev::1": Critical}
  priority: {"prio::1": P1}
title_patterns:
  type:
    Bug: [crash, fix]
    Chore: [deps]
`);
    expect(ordered(r.classification)).toEqual([
      ["type", [
        ["Bug", [["labels", ["type::bug", "bug-label"]], ["title", ["contains:crash", "contains:fix"]]]],
        ["Chore", [["labels", []], ["title", ["contains:deps"]]]],
      ]],
      ["impact", [
        ["Low", [["labels", ["impact::low"]], ["title", []]]],
        ["Critical", [["labels", ["sev::1"]], ["title", []]]],
      ]],
      ["priority", [
        ["P1", [["labels", ["prio::1"]], ["title", []]]],
      ]],
    ]);
  });

  it("keeps explicit classification and ignores legacy mappings", () => {
    const r = rule(`
classification:
  type:
    Bug: {labels: [b]}
label_mappings:
  type: {"x": Other}
`);
    expect([...r.classification.keys()]).toEqual(["type"]);
    expect([...(r.classification.get("type")?.keys() ?? [])]).toEqual(["Bug"]);
  });

  it("renames a severity category to impact when impact is absent", () => {
    const r = rule(`
classification:
  type: {Bug: {labels: [b]}}
  severity: {High: {labels: [h]}}
  priority: {P1: {labels: [p]}}
`);
    expect([...r.classification.keys()]).toEqual(["type", "impact", "priority"]);
  });

  it("keeps severity when impact is also present", () => {
    const r = rule(`
classification:
  impact: {High: {labels: [h]}}
  severity: {Low: {labels: [l]}}
`);
    expect([...r.classification.keys()]).toEqual(["impact", "severity"]);
  });

  it("migrates context patterns to contains: label rules only without rules", () => {
    const migrated = rule(`
contexts:
  patterns:
    - {prefix: "rnd::", alias: "R&D"}
`);
    expect(migrated.contexts.rules).toEqual([
      { name: "R&D", labels: ["contains:rnd::"], title: [] },
    ]);
    const explicit = rule(`
contexts:
  patterns:
    - {prefix: "rnd::", alias: "R&D"}
  rules:
    - {name: Own}
`);
    expect(explicit.contexts.rules.map((r) => r.name)).toEqual(["Own"]);
  });
});

describe("ordering and YAML dialect", () => {
  it("preserves insertion order of integer-like keys", () => {
    const r = rule(`
classification:
  priority:
    "10": {labels: [a]}
    "2": {labels: [b]}
    "1": {labels: [c]}
`);
    expect([...(r.classification.get("priority")?.keys() ?? [])]).toEqual(["10", "2", "1"]);
  });

  it("keeps the first position and last value of duplicate keys, like PyYAML", () => {
    const r = rule(`
classification:
  type:
    A: {labels: [a1]}
    B: {labels: [b]}
    A: {labels: [a2]}
`);
    const type = r.classification.get("type");
    expect([...(type?.keys() ?? [])]).toEqual(["A", "B"]);
    expect(type?.get("A")?.labels).toEqual(["a2"]);
  });

  it("reads YAML 1.1 booleans like PyYAML", () => {
    expect(rule("contexts:\n  require_assignment: yes\n").contexts.require_assignment).toBe(true);
    expect(rule("contexts:\n  require_assignment: off\n").contexts.require_assignment).toBe(false);
  });

  it("resolves aliases and merge keys", () => {
    const r = rule(`
classification:
  type:
    A: &m {labels: [x]}
    B: *m
`);
    expect(r.classification.get("type")?.get("B")?.labels).toEqual(["x"]);
  });

  it("resolves scalars like PyYAML: y/n and exponent-without-dot are strings", () => {
    expect(rule("team: y\n").team).toBe("y");
    expect(rule("team: n\n").team).toBe("n");
    expect(rule("team: 1e3\n").team).toBe("1e3");
    expect(rule("team: 1.5e3\n").team).toBe("1.5e3");
    expect(rule("contexts:\n  require_assignment: Yes\n").contexts.require_assignment).toBe(true);
    expect(rule("contexts:\n  require_assignment: ON\n").contexts.require_assignment).toBe(true);
    // 1.5e+3 is a float in PyYAML, which a string field rejects.
    expect(parseRuleFile("t.yaml", "team: 1.5e+3\n").rule).toBeNull();
  });

  it("keeps colors as a plain nested object", () => {
    const r = rule(`
colors:
  light: {bug: "#ff0000"}
  dark: {bug: "#00ff00"}
`);
    expect(r.colors).toEqual({ light: { bug: "#ff0000" }, dark: { bug: "#00ff00" } });
  });
});

describe("validation problems", () => {
  function problems(text: string): { kind: string; path: string }[] {
    return parseRuleFile("t.yaml", text).problems.map(({ kind, path }) => ({ kind, path }));
  }

  it("reports YAML syntax errors", () => {
    const result = parseRuleFile("bad.yaml", "team: [unclosed\n");
    expect(result.rule).toBeNull();
    expect(result.problems[0]).toMatchObject({ file: "bad.yaml", kind: "yaml" });
  });

  it("rejects unknown and Python-specific tags like PyYAML safe_load", () => {
    for (const text of ["team: !foo bar\n", "team: !!python/object:os.system x\n"]) {
      const result = parseRuleFile("t.yaml", text);
      expect(result.rule).toBeNull();
      expect(result.problems[0]).toMatchObject({ file: "t.yaml", kind: "yaml" });
    }
    expect(rule("team: !!str 5\n").team).toBe("5");
  });

  it("reports an excessive alias count as a yaml problem instead of throwing", () => {
    const aliases = Array.from({ length: 150 }, () => "[*a]").join(", ");
    const bomb = `x: &a [1, 2, 3]\ny: [${aliases}]\n`;
    const result = parseRuleFile("bomb.yaml", bomb);
    expect(result.rule).toBeNull();
    expect(result.problems).toHaveLength(1);
    expect(result.problems[0]).toMatchObject({ file: "bomb.yaml", kind: "yaml" });
    expect(result.problems[0]?.message).toMatch(/alias/i);

    const set = loadRules([
      { name: "a.yaml", text: "team: ok\n" },
      { name: "bomb.yaml", text: bomb },
    ]);
    expect(set.getRule(1)?.team).toBe("ok");
    expect(set.problems.map((p) => [p.file, p.kind])).toEqual([["bomb.yaml", "yaml"]]);
  });

  it("rejects a non-mapping document", () => {
    expect(problems("- a\n- b\n")).toEqual([{ kind: "schema", path: "" }]);
  });

  it.each([
    ["team: 5\n", "team"],
    ["project_ids: x\n", "project_ids"],
    ["project_ids: [1, abc]\n", "project_ids.1"],
    ["classification:\n  type:\n    Bug: not-a-mapping\n", "classification.type.Bug"],
    ["classification:\n  type:\n    Bug: {labels: oops}\n", "classification.type.Bug.labels"],
    ["classification:\n  type:\n    Bug: {labels: [1]}\n", "classification.type.Bug.labels.0"],
    ["contexts:\n  rules:\n    - labels: [a]\n", "contexts.rules.0.name"],
    ["contexts:\n  require_assignment: maybe\n", "contexts.require_assignment"],
    ["workflow:\n  stages:\n    - {labels: [a]}\n", "workflow.stages.0.name"],
    ["validation:\n  stale_threshold_days: 1.5\n", "validation.stale_threshold_days"],
    ["validation:\n  required_labels: {Bug: contains}\n", "validation.required_labels.Bug"],
    ["classification:\n  1: {}\n", "classification.1"],
    ["classification:\n", "classification"],
    ["colors: red\n", "colors"],
  ])("rejects %j", (text, path) => {
    const result = parseRuleFile("t.yaml", text);
    expect(result.rule).toBeNull();
    expect(result.problems.map((p) => p.path)).toContain(path);
    expect(result.problems.every((p) => p.kind === "schema")).toBe(true);
  });

  it("coerces numeric strings and integral floats to int like Pydantic", () => {
    const r = rule('project_ids: ["12", 13.0]\nvalidation:\n  stale_threshold_days: "7"\n');
    expect(r.project_ids).toEqual([12, 13]);
    expect(r.validation.stale_threshold_days).toBe(7);
  });

  it("flags unsupported regex patterns without skipping the file", () => {
    const result = parseRuleFile(
      "r.yaml",
      `
classification:
  type:
    Bug:
      labels: ["regex:a*+", "regex:(?i)ok"]
contexts:
  rules:
    - name: C
      title: ["regex:(?x) a"]
workflow:
  stages:
    - name: S
      labels: ["regex:(?>a)"]
validation:
  required_labels:
    Bug: ["regex:(?i:a)"]
`,
    );
    expect(result.rule).not.toBeNull();
    expect(result.problems.map((p) => [p.kind, p.path])).toEqual([
      ["regex", "classification.type.Bug.labels.0"],
      ["regex", "contexts.rules.0.title.0"],
      ["regex", "workflow.stages.0.labels.0"],
      ["regex", "validation.required_labels.Bug.0"],
    ]);
    expect(result.problems[0]?.message).toContain("possessive");
  });

  it("flags regex patterns that come from legacy mappings", () => {
    const result = parseRuleFile("r.yaml", 'label_mappings:\n  type: {"regex:(": Bug}\n');
    expect(result.problems.map((p) => p.path)).toEqual(["classification.type.Bug.labels.0"]);
  });
});

describe("loadRules", () => {
  const a = "project_ids: [1]\nteam: a\n";
  const b = "project_ids: [2, 3]\nteam: b\n";
  const global = "team: global\n";

  it("resolves project rules, then the global default, then null", () => {
    const set = loadRules([
      { name: "b.yaml", text: b },
      { name: "a.yaml", text: a },
      { name: "g.yaml", text: global },
    ]);
    expect(set.getRule(1)?.team).toBe("a");
    expect(set.getRule(3)?.team).toBe("b");
    expect(set.getRule(99)?.team).toBe("global");
    expect(set.getDefaultRule().team).toBe("default");
    expect(set.problems).toEqual([]);

    const scoped = loadRules([{ name: "a.yaml", text: a }]);
    expect(scoped.getRule(99)).toBeNull();
    expect(loadRules([]).getRule(1)).toBeNull();
  });

  it("uses the first default file in name order and ignores non-yaml names", () => {
    const set = loadRules([
      { name: "z.yaml", text: "team: second\n" },
      { name: "m.yaml", text: "team: first\n" },
      { name: "a.txt", text: "team: ignored\n" },
      { name: "a.yml", text: "team: ignored\n" },
    ]);
    expect(set.getRule(5)?.team).toBe("first");
  });

  it("skips malformed files and keeps the others", () => {
    const set = loadRules([
      { name: "a.yaml", text: a },
      { name: "bad.yaml", text: "team: [\n" },
      { name: "bad2.yaml", text: "team: 5\n" },
    ]);
    expect(set.getRule(1)?.team).toBe("a");
    expect(set.problems.map((p) => [p.file, p.kind])).toEqual([
      ["bad.yaml", "yaml"],
      ["bad2.yaml", "schema"],
    ]);
  });

  it("skips a file claiming a project id that an earlier file owns", () => {
    const set = loadRules([
      { name: "a.yaml", text: a },
      { name: "b.yaml", text: "project_ids: [1, 5]\nteam: dup\n" },
    ]);
    expect(set.getRule(1)?.team).toBe("a");
    expect(set.getRule(5)).toBeNull();
    expect(set.problems).toEqual([
      {
        file: "b.yaml",
        kind: "conflict",
        path: "project_ids",
        message: "Project 1 is claimed by both 'a.yaml' and 'b.yaml'",
      },
    ]);
  });

  it("reports a second file for all other projects as unused", () => {
    const set = loadRules([
      { name: "a.yaml", text: "team: first\n" },
      { name: "b.yaml", text: "team: second\n" },
    ]);
    expect(set.getRule(1)?.team).toBe("first");
    expect(set.problems).toEqual([
      {
        file: "b.yaml",
        kind: "unused_default",
        path: "project_ids",
        message:
          "'b.yaml' applies to all other projects, like 'a.yaml', which comes first. " +
          "'b.yaml' has no effect until it lists project ids or 'a.yaml' does.",
      },
    ]);
  });

  it("treats a project id repeated inside one file as a conflict", () => {
    const set = loadRules([{ name: "a.yaml", text: "project_ids: [7, 7]\n" }]);
    expect(set.getRule(7)).toBeNull();
    expect(set.problems[0]?.kind).toBe("conflict");
  });

  it("loads the shipped default.yaml as the global default", () => {
    const text = readFileSync(join(here, "../../../../app/config/rules/default.yaml"), "utf8");
    const set = loadRules([{ name: "default.yaml", text }]);
    expect(set.problems).toEqual([]);
    const r = set.getRule(42);
    expect([...(r?.classification.keys() ?? [])]).toEqual(["type", "impact", "priority"]);
    expect(r?.contexts.rules.map((c) => c.name)).toEqual(["ProjectA", "ProjectB"]);
    expect(r?.workflow.stages.map((s) => s.name)).toEqual([
      "Architecture", "Implementation", "Review", "Testing", "Done",
    ]);
  });
});
