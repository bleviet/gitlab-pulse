import { describe, expect, it } from "vitest";

import { extractStages } from "../../src/dashboard/payload.js";
import { defaultPalettes, findDefaultRule, resolvePalettes } from "../../src/dashboard/palettes.js";
import { parseRuleFile } from "../../src/rules/index.js";
import type { DomainRule } from "../../src/rules/index.js";

function rule(team: string, projectIds: number[], stage: string, color: string): DomainRule {
  const text = `
team: ${team}
project_ids: [${projectIds.join(", ")}]
workflow:
  stages:
    - name: ${stage}
colors:
  global:
    bug: "${color}"
`;
  const parsed = parseRuleFile(`${team}.yaml`, text);
  if (parsed.rule === null) {
    throw new Error(JSON.stringify(parsed.problems));
  }
  return parsed.rule;
}

describe("findDefaultRule and resolvePalettes", () => {
  it("renamed global rule still provides colors and leads stages", () => {
    const other = rule("alpha", [5], "Other", "#111111");
    const global = rule("Platform", [], "First", "#222222");
    const rules = new Map([[5, other], [0, global]]);

    expect(findDefaultRule(rules)).toBe(global);
    expect(resolvePalettes(rules).light["bug"]).toBe("#222222");
    expect(extractStages(rules).map((s) => s.name)).toEqual(["First", "Other"]);
  });

  it("without a global rule prefers team default, then the first rule", () => {
    const named = rule("default", [5], "Named", "#333333");
    const first = rule("alpha", [6], "Alpha", "#444444");

    expect(findDefaultRule(new Map([[6, first], [5, named]]))).toBe(named);
    expect(findDefaultRule(new Map([[6, first]]))).toBe(first);
    expect(findDefaultRule(new Map())).toBeNull();
    expect(resolvePalettes(new Map([[6, first]])).light["bug"]).toBe("#444444");
    expect(extractStages(new Map([[6, first], [5, named]])).map((s) => s.name)).toEqual([
      "Named",
      "Alpha",
    ]);
  });

  it("returns the built-in palettes and no priorities without rules", () => {
    const palettes = resolvePalettes(new Map());
    expect(palettes.light).toEqual(defaultPalettes().light);
    expect(palettes.dark).toEqual(defaultPalettes().dark);
    expect(palettes.priority_order).toEqual([]);
  });

  it("applies global, then light/dark overrides with normalized keys", () => {
    const parsed = parseRuleFile(
      "colors.yaml",
      `
classification:
  priority:
    P1: {labels: [a]}
    P2: {labels: [b]}
colors:
  primary: "#010101"
  ignored: 5
  global:
    Bug: "#020202"
    task: 7
  LIGHT:
    " P1 ": "#030303"
  dark:
    p1: "#040404"
`,
    );
    const palettes = resolvePalettes(new Map([[0, parsed.rule as DomainRule]]));

    expect(palettes.light["primary"]).toBe("#010101");
    expect(palettes.light["bug"]).toBe("#020202");
    expect(palettes.dark["bug"]).toBe("#020202");
    expect(palettes.light["task"]).toBe(defaultPalettes().light["task"]);
    expect(palettes.light["p1"]).toBe("#030303");
    expect(palettes.dark["p1"]).toBe("#040404");
    expect(palettes.light["ignored"]).toBeUndefined();
    expect(palettes.priority_order).toEqual(["P1", "P2"]);
  });

  it("defaultPalettes returns copies", () => {
    const first = defaultPalettes();
    first.light["bug"] = "#000000";
    expect(defaultPalettes().light["bug"]).toBe("#b51c3c");
  });
});
