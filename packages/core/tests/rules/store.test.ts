/**
 * Port of `tests/test_rule_store.py` plus parity with the Python store:
 * fixtures from `golden/preview/generate.py` (dump output, validation
 * problems, parse errors, files left by a real Python `RuleStore`) and a live
 * check that Python reads what this store writes.
 */

import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { NodeRuleFileStore } from "../../src/fs/nodeRuleFileStore.js";
import { defaultRule, parseRuleFile } from "../../src/rules/loader.js";
import type { DomainRule } from "../../src/rules/loader.js";
import {
  InvalidRuleSetNameError,
  RevisionConflictError,
  RuleSetExistsError,
  RuleSetNotFoundError,
  RuleStore,
  RuleValidationError,
  RuleVersionNotFoundError,
  RuleYamlParseError,
  computeRevision,
  dumpRule,
  effectiveDefaultName,
  parseRuleYaml,
  uniqueName,
  validateRuleSet,
} from "../../src/rules/store.js";
import type { RuleSetProblem } from "../../src/rules/store.js";

const here = dirname(fileURLToPath(import.meta.url));
const goldenDir = join(here, "../golden/preview");
const repoRoot = resolve(here, "../../../..");
const REPO_RULES = join(repoRoot, "packages/core/templates/rules");

const TEMPLATE_YAML = `project_ids: []
team: "default"
classification:
  priority:
    P2:
      labels: ["priority::2"]
    P1:
      labels: ["priority::1"]
    P3:
      labels: ["priority::3"]
workflow:
  stages:
    - name: "Review"
      labels: ["workflow::review"]
      type: "waiting"`;

function load(text: string): DomainRule {
  const parsed = parseRuleFile("t.yaml", text);
  if (parsed.rule === null) throw new Error(JSON.stringify(parsed.problems));
  return parsed.rule;
}

function rule(overrides: Partial<DomainRule> = {}): DomainRule {
  return { ...defaultRule(), ...overrides };
}

function match(labels: string[] = [], title: string[] = []) {
  return { labels, title };
}

function json<T>(file: string): T {
  return JSON.parse(readFileSync(join(goldenDir, file), "utf8")) as T;
}

let tmp = "";
let template = "";
let user = "";
let clock = 0;

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "rule-store-"));
  template = join(tmp, "template");
  user = join(tmp, "user");
  mkdirSync(template);
  writeFileSync(join(template, "default.yaml"), TEMPLATE_YAML);
  writeFileSync(join(template, "other.yaml"), "project_ids: [5]\nteam: other\n");
  clock = Date.UTC(2026, 0, 2, 3, 4, 5);
});

afterEach(() => {
  rmSync(tmp, { recursive: true, force: true });
});

function makeStore(templateDir: string | undefined = template): RuleStore {
  return new RuleStore(new NodeRuleFileStore(user), {
    template: templateDir === undefined ? undefined : new NodeRuleFileStore(templateDir),
    now: () => new Date((clock += 1)),
  });
}

async function revisionOf(store: RuleStore, name: string): Promise<string> {
  const { ruleSets } = await store.listRuleSets();
  const found = ruleSets.find((s) => s.name === name);
  if (found === undefined) throw new Error(`no rule set ${name}`);
  return found.revision;
}

async function firstRule(store: RuleStore): Promise<DomainRule> {
  const first = (await store.listRuleSets()).ruleSets[0];
  if (first === undefined) throw new Error("no rule sets");
  return first.rule;
}

function paths(problems: RuleSetProblem[]): Set<string> {
  return new Set(problems.map((p) => p.path));
}

function files(dir: string): string[] {
  return existsSync(dir) ? readdirSync(dir).sort() : [];
}

describe("dump_rule", () => {
  it("round-trips and preserves classification order", () => {
    const original = rule({
      team: "alpha",
      classification: new Map([
        [
          "priority",
          new Map([
            ["P2", match(["priority::2"])],
            ["P1", match(["priority::1"])],
            ["P3", match(["priority::3"])],
          ]),
        ],
      ]),
    });
    const loaded = load(dumpRule(original));
    expect([...(loaded.classification.get("priority")?.keys() ?? [])]).toEqual([
      "P2",
      "P1",
      "P3",
    ]);
    expect(loaded.team).toBe("alpha");
  });

  it("drops deprecated keys and migrates legacy mappings", () => {
    const legacy = load(`
label_mappings:
  type:
    "type::bug": Bug
title_patterns:
  type:
    Bug: [fix]
contexts:
  method: prefix
  patterns:
    - prefix: "rnd::"
      alias: "R&D"
`);
    const text = dumpRule(legacy);
    expect(text.startsWith("# Managed by the GitLab Pulse settings UI.")).toBe(true);
    for (const key of ["label_mappings", "title_patterns", "method:", "patterns:"]) {
      expect(text).not.toContain(key);
    }
    const reloaded = load(text);
    expect(reloaded.classification.get("type")?.get("Bug")).toEqual({
      labels: ["type::bug"],
      title: ["contains:fix"],
    });
    expect(reloaded.contexts.rules.map((c) => c.name)).toEqual(["R&D"]);
  });

  const cases = json<{ name: string; text: string; dumped: string }[]>("dump_cases.json");

  it("has cases", () => {
    expect(cases.length).toBeGreaterThan(60);
  });

  for (const { name, text, dumped } of cases) {
    it(`is byte-identical to PyYAML: ${name}`, () => {
      const parsed = parseRuleYaml(text);
      expect(dumpRule(parsed)).toBe(dumped);
    });
  }
});

describe("parse_rule_yaml", () => {
  const cases = json<{ text: string; error: string | null; team: string | null }[]>(
    "parse_cases.json",
  );

  for (const c of cases) {
    it(`matches Python for ${JSON.stringify(c.text.slice(0, 40))}`, () => {
      if (c.error === null) {
        expect(parseRuleYaml(c.text).team).toBe(c.team);
        return;
      }
      let message = "";
      try {
        parseRuleYaml(c.text);
      } catch (error) {
        expect(error).toBeInstanceOf(RuleYamlParseError);
        message = (error as Error).message;
      }
      expect(message).not.toBe("");
      if (c.error.startsWith("YAML syntax error")) {
        expect(message.startsWith("YAML syntax error")).toBe(true);
      } else {
        // The loader words some Pydantic details differently ("valid integer"
        // vs "valid integer, unable to parse string as an integer"); the
        // location, which the editor uses, must match.
        const location = /^Invalid rule structure \(([^:]*):/.exec(c.error)?.[1];
        if (location === undefined) {
          expect(message).toBe(c.error);
        } else {
          expect(message.startsWith(`Invalid rule structure (${location}:`)).toBe(true);
        }
      }
    });
  }
});

describe("validate_rule_set", () => {
  const cases = json<
    {
      name: string;
      text: string;
      others: Record<string, string>;
      problems: RuleSetProblem[];
    }[]
  >("validate_cases.json");

  for (const c of cases) {
    it(`matches Python: ${c.name}`, () => {
      const others = new Map(
        Object.entries(c.others).map(([name, text]) => [name, parseRuleYaml(text)]),
      );
      const actual = validateRuleSet(parseRuleYaml(c.text), others);
      const invalidPattern = "This advanced pattern is not valid:";
      expect(actual.map((p) => p.path)).toEqual(c.problems.map((p) => p.path));
      actual.forEach((problem, index) => {
        const expected = c.problems[index]?.message ?? "";
        if (expected.startsWith(invalidPattern)) {
          // Python's re.error wording (with "at position N") is not reproduced.
          expect(problem.message.startsWith(invalidPattern)).toBe(true);
        } else {
          expect(problem.message).toBe(expected);
        }
      });
    });
  }

  it("reports each check", () => {
    const r = rule({
      project_ids: [7],
      classification: new Map([["type", new Map([[" ", match(["regex:("])]])]]),
    });
    r.workflow.stages.push(
      { name: "", labels: ["contains:"], type: "waiting", description: "" },
      { name: "A", labels: [], type: "bogus", description: "" },
      { name: "A", labels: [], type: "waiting", description: "" },
    );
    r.validation.stale_threshold_days = 0;
    r.validation.max_cycle_time_days = 0;
    r.validation.required_labels.set("Bug", ["exact:"]);
    const problems = validateRuleSet(r, new Map([["b", rule({ project_ids: [7, 8] })]]));
    const found = paths(problems);
    for (const path of [
      "classification.type.0.name",
      "classification.type.0.labels.0",
      "workflow.stages.0.name",
      "workflow.stages.0.labels.0",
      "workflow.stages.1.type",
      "workflow.stages.2.name",
      "validation.required_labels.Bug.0",
      "validation.stale_threshold_days",
      "validation.max_cycle_time_days",
      "project_ids",
    ]) {
      expect(found.has(path)).toBe(true);
    }
    expect(problems.find((p) => p.path === "project_ids")?.message).toContain("'b'");
    for (const problem of problems) {
      expect(problem.message.toLowerCase()).not.toMatch(/yaml|pydantic/);
    }
  });

  it("reports a regex Python accepts but the translator cannot express", () => {
    const r = rule({
      classification: new Map([["type", new Map([["A", match(["regex:(?>a)"])]])]]),
    });
    const problems = validateRuleSet(r, new Map());
    expect(problems.map((p) => p.path)).toEqual(["classification.type.0.labels.0"]);
    expect(problems[0]?.message).toContain("atomic groups");
  });

  it("requires a team name", () => {
    expect(validateRuleSet(rule({ team: "  ", project_ids: [1] }), new Map())).toEqual([
      { path: "team", message: "Give this rule set a team name." },
    ]);
  });

  it("flags two default sets", () => {
    const problems = validateRuleSet(rule(), new Map([["other", rule()]]));
    expect(problems.map((p) => p.path)).toEqual(["project_ids"]);
    expect(problems[0]?.message).toContain("other");
  });

  it("accepts every shipped rule file", () => {
    for (const file of readdirSync(REPO_RULES).filter((f) => f.endsWith(".yaml"))) {
      const text = readFileSync(join(REPO_RULES, file), "utf8");
      expect(validateRuleSet(load(text), new Map())).toEqual([]);
    }
  });
});

describe("uniqueName and effectiveDefaultName", () => {
  const cases: [string, string[], string][] = [
    ["Backend Team", [], "backend-team"],
    ["  R&D / Ops!! ", [], "r-d-ops"],
    ["Zürich", [], "z-rich"],
    ["", [], "rule-set"],
    ["***", [], "rule-set"],
    ["Backend", ["backend"], "backend-2"],
    ["Backend", ["backend", "backend-2"], "backend-3"],
    ["x".repeat(100), [], "x".repeat(60)],
    [`${"x".repeat(59)} tail`, [], "x".repeat(59)],
    ["x".repeat(100), ["x".repeat(60)], `${"x".repeat(60)}-2`],
  ];
  for (const [team, existing, expected] of cases) {
    it(`slugs ${JSON.stringify(team.slice(0, 20))}`, () => {
      const name = uniqueName(team, existing);
      expect(name).toBe(expected);
      expect(name).toMatch(/^[a-z0-9][a-z0-9_-]*$/);
    });
  }

  it("uses file name order for the effective default", () => {
    const sets = new Map<string, DomainRule>([
      ["a", rule({ project_ids: [1] })],
      ["b", rule()],
      ["a-b", rule()],
      ["a1", rule()],
    ]);
    expect(effectiveDefaultName(sets)).toBe("a-b");
    expect(effectiveDefaultName(new Map([["x", rule({ project_ids: [1] })]]))).toBeNull();
    expect(effectiveDefaultName(new Map())).toBeNull();
  });
});

describe("RuleStore", () => {
  it("seeds the user dir on the first write and keeps the template", async () => {
    const store = makeStore();
    const templateBytes = readFileSync(join(template, "default.yaml"), "utf8");
    expect(await store.source()).toBe("template");
    const current = await firstRule(store);
    const revision = await revisionOf(store, "default");

    const stored = await store.write("default", { ...current, team: "edited" }, revision);

    expect(await store.source()).toBe("user");
    expect(readFileSync(join(template, "default.yaml"), "utf8")).toBe(templateBytes);
    expect(readFileSync(join(user, "other.yaml"), "utf8")).toBe(
      readFileSync(join(template, "other.yaml"), "utf8"),
    );
    expect(load(readFileSync(join(user, "default.yaml"), "utf8")).team).toBe("edited");
    expect(stored.revision).toBe(await revisionOf(store, "default"));
    expect(files(user).filter((f) => f.endsWith(".tmp"))).toEqual([]);
    expect(files(join(user, ".history")).filter((f) => f.startsWith("default-"))).toHaveLength(1);
  });

  it("prunes history to twenty snapshots named like Python", async () => {
    const store = makeStore();
    const current = await firstRule(store);
    let revision = await revisionOf(store, "default");
    for (let index = 0; index < 23; index += 1) {
      revision = (await store.write("default", { ...current, team: `t${index}` }, revision)).revision;
    }
    const history = files(join(user, ".history"));
    expect(history).toHaveLength(20);
    for (const file of history) expect(file).toMatch(/^default-\d{8}T\d{12}Z\.yaml$/);
    expect(history.some((f) => f.startsWith("other-"))).toBe(false);
  });

  it("does not collide when two snapshots are taken in the same millisecond", async () => {
    const store = new RuleStore(new NodeRuleFileStore(user), {
      template: new NodeRuleFileStore(template),
      now: () => new Date(clock),
    });
    const current = await firstRule(store);
    let revision = await revisionOf(store, "default");
    for (let index = 0; index < 3; index += 1) {
      revision = (await store.write("default", { ...current, team: `t${index}` }, revision)).revision;
    }
    expect(files(join(user, ".history"))).toHaveLength(3);
  });

  it("raises a conflict for a stale revision", async () => {
    const store = makeStore();
    await expect(store.write("default", await firstRule(store), "stale")).rejects.toBeInstanceOf(
      RevisionConflictError,
    );
    await expect(
      store.writeText("default", "team: x\n", "stale"),
    ).rejects.toBeInstanceOf(RevisionConflictError);
  });

  it("raises not found for an unknown name", async () => {
    const store = makeStore();
    await expect(store.write("missing", rule(), "x")).rejects.toBeInstanceOf(RuleSetNotFoundError);
    await expect(store.readText("missing")).rejects.toBeInstanceOf(RuleSetNotFoundError);
    await expect(store.delete("missing", "x")).rejects.toBeInstanceOf(RuleSetNotFoundError);
  });

  for (const name of ["../x", "A", "", "-a", "a.b", "a\n"]) {
    it(`rejects the name ${JSON.stringify(name)}`, async () => {
      const store = makeStore();
      await expect(store.write(name, rule(), "x")).rejects.toBeInstanceOf(InvalidRuleSetNameError);
      await expect(store.create(name, rule())).rejects.toBeInstanceOf(InvalidRuleSetNameError);
    });
  }

  it("reports a malformed file without failing the others", async () => {
    writeFileSync(join(template, "broken.yaml"), "project_ids: [unclosed\n");
    const { ruleSets, errors } = await makeStore().listRuleSets();
    expect(ruleSets.map((s) => s.name)).toEqual(["default", "other"]);
    expect(Object.keys(errors)).toEqual(["broken.yaml"]);
  });

  it("flags valid files that have no effect and keeps them listed", async () => {
    writeFileSync(join(template, "a-team.yaml"), "project_ids: [5, 6]\nteam: a\n");
    writeFileSync(join(template, "zz-default.yaml"), "team: zz\n");
    const { ruleSets, errors } = await makeStore().listRuleSets();
    expect(ruleSets.map((s) => s.name)).toEqual(["a-team", "default", "other", "zz-default"]);
    expect(errors).toEqual({
      "other.yaml":
        "Project 5 is claimed by both 'a-team.yaml' and 'other.yaml'. " +
        "'other.yaml' has no effect until the conflict is resolved.",
      "zz-default.yaml":
        "'zz-default.yaml' applies to all other projects, like 'default.yaml', " +
        "which comes first. 'zz-default.yaml' has no effect until it lists " +
        "project ids or 'default.yaml' does.",
    });
  });

  it("reads the text and revision of a file that cannot be loaded", async () => {
    writeFileSync(join(template, "broken.yaml"), "project_ids: [unclosed\n");
    const store = makeStore();
    const read = await store.readText("broken");
    expect(read.text).toBe("project_ids: [unclosed\n");
    expect(read.revision).toBe(await computeRevision("project_ids: [unclosed\n"));
    const saved = await store.writeText("broken", "project_ids: [8]\nteam: fixed\n", read.revision);
    expect(saved.rule.team).toBe("fixed");
    expect((await store.listRuleSets()).errors).toEqual({});
  });

  it("creates a rule set, seeding the template", async () => {
    const store = makeStore();
    const stored = await store.create("new-team", rule({ team: "New", project_ids: [9] }));
    expect(await store.source()).toBe("user");
    expect(load(readFileSync(join(user, "new-team.yaml"), "utf8")).team).toBe("New");
    expect(readFileSync(join(user, "default.yaml"), "utf8")).toBe(
      readFileSync(join(template, "default.yaml"), "utf8"),
    );
    expect(stored.revision).toBe(await revisionOf(store, "new-team"));
    expect(files(user).filter((f) => f.endsWith(".tmp"))).toEqual([]);
    expect(existsSync(join(template, "new-team.yaml"))).toBe(false);
  });

  it("refuses to create an existing rule set", async () => {
    await expect(makeStore().create("default", rule())).rejects.toBeInstanceOf(RuleSetExistsError);
  });

  it("deletes with a snapshot and keeps the template", async () => {
    const store = makeStore();
    await store.delete("other", await revisionOf(store, "other"));
    expect(existsSync(join(user, "other.yaml"))).toBe(false);
    expect(existsSync(join(user, "default.yaml"))).toBe(true);
    expect(files(join(user, ".history")).filter((f) => f.startsWith("other-"))).toHaveLength(1);
    expect(existsSync(join(template, "other.yaml"))).toBe(true);
  });

  it("does not touch the disk when a delete has a stale revision", async () => {
    const store = makeStore();
    await expect(store.delete("other", "stale")).rejects.toBeInstanceOf(RevisionConflictError);
    expect(existsSync(user)).toBe(false);
  });

  async function twoSaves(store: RuleStore): Promise<void> {
    const current = await firstRule(store);
    const first = await store.write("default", { ...current, team: "v1" }, await revisionOf(store, "default"));
    await store.write("default", { ...current, team: "v2" }, first.revision);
  }

  it("lists versions newest first, then the template", async () => {
    const store = makeStore();
    await twoSaves(store);
    const versions = await store.listVersions("default");
    expect(versions.map((v) => v.kind)).toEqual(["history", "template"]);
    expect(versions[0]?.savedAt).toMatch(/^2026-01-02T03:04:\d{2}\.\d{6}\+00:00$/);
    expect(versions[1]).toEqual({ id: "template", kind: "template", savedAt: null });
    expect((await store.listVersions("other")).map((v) => v.kind)).toEqual(["template"]);
  });

  it("lists a later save once, newest first, and hides copies equal to the template", async () => {
    const store = makeStore();
    await twoSaves(store);
    expect(files(join(user, ".history")).filter((f) => f.startsWith("default-"))).toHaveLength(2);
    const versions = await store.listVersions("default");
    expect(versions.filter((v) => v.kind === "template")).toHaveLength(1);
    expect((await store.readVersion("default", versions[0]?.id ?? "")).team).toBe("v1");
    expect(versions).toHaveLength(2);
  });

  it("does not mix up versions of rule sets with a common name prefix", async () => {
    writeFileSync(join(template, "a.yaml"), "team: a\n");
    writeFileSync(join(template, "a-b.yaml"), "team: ab\n");
    const store = makeStore();
    const first = await store.write("a-b", rule({ team: "ab2" }), await revisionOf(store, "a-b"));
    await store.write("a-b", rule({ team: "ab3" }), first.revision);
    rmSync(join(template, "a.yaml"));
    expect(await store.listVersions("a")).toEqual([]);
    expect((await store.listVersions("a-b")).map((v) => v.kind)).toEqual(["history", "template"]);
  });

  it("reads versions", async () => {
    const store = makeStore();
    await twoSaves(store);
    const versions = await store.listVersions("default");
    expect((await store.readVersion("default", versions[0]?.id ?? "")).team).toBe("v1");
    expect((await store.readVersion("default", versions[1]?.id ?? "")).team).toBe("default");
    expect((await store.readVersion("default", "template")).team).toBe("default");
  });

  for (const id of ["../x", "template/../x", "2026", "20261121T093015Z", "20200101T000000000000Z"]) {
    it(`rejects the version id ${JSON.stringify(id)}`, async () => {
      await expect(makeStore().readVersion("default", id)).rejects.toBeInstanceOf(
        RuleVersionNotFoundError,
      );
    });
  }

  it("serializes concurrent saves: one wins, one conflicts, one snapshot", async () => {
    const store = makeStore();
    const revision = await revisionOf(store, "default");
    const results = await Promise.allSettled([
      store.writeText("default", "team: first\n", revision),
      store.writeText("default", "team: second\n", revision),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const rejected = results.filter((r) => r.status === "rejected");
    expect(rejected).toHaveLength(1);
    expect((rejected[0] as PromiseRejectedResult).reason).toBeInstanceOf(RevisionConflictError);
    expect(files(join(user, ".history")).filter((f) => f.startsWith("default-"))).toHaveLength(1);
    expect(files(user).filter((f) => f.endsWith(".tmp"))).toEqual([]);
  });

  it("keeps the queue running after a failed operation", async () => {
    const store = makeStore();
    const failing = store.delete("default", "stale");
    const next = store.create("fresh", rule({ team: "Fresh", project_ids: [3] }));
    await expect(failing).rejects.toBeInstanceOf(RevisionConflictError);
    expect((await next).name).toBe("fresh");
  });

  it("treats a symlinked rule file as a rule file", async () => {
    mkdirSync(user);
    const target = join(tmp, "elsewhere.yaml");
    writeFileSync(target, "team: linked\n");
    symlinkSync(target, join(user, "default.yaml"));
    const store = makeStore();
    expect(await store.source()).toBe("user");
    const { ruleSets } = await store.listRuleSets();
    expect(ruleSets.map((s) => [s.name, s.rule.team])).toEqual([["default", "linked"]]);
    await store.write("default", rule({ team: "saved" }), await revisionOf(store, "default"));
    expect(files(user).filter((f) => f.endsWith(".yaml"))).toEqual(["default.yaml"]);
  });

  it("ignores broken symlinks and directories named like rule files", async () => {
    mkdirSync(user);
    symlinkSync(join(tmp, "missing.yaml"), join(user, "gone.yaml"));
    mkdirSync(join(user, "dir.yaml"));
    const store = makeStore();
    expect(await store.source()).toBe("template");
  });

  it("writes raw text with a trailing newline and keeps comments", async () => {
    const store = makeStore();
    const stored = await store.writeText("default", "# mine\nteam: texty", await revisionOf(store, "default"));
    expect(readFileSync(join(user, "default.yaml"), "utf8")).toBe("# mine\nteam: texty\n");
    expect(stored.rule.team).toBe("texty");
    expect(stored.revision).toBe(await revisionOf(store, "default"));
    await expect(
      store.writeText("default", "- a\n", stored.revision),
    ).rejects.toBeInstanceOf(RuleYamlParseError);
    expect(readFileSync(join(user, "default.yaml"), "utf8")).toBe("# mine\nteam: texty\n");
  });

  it("returns text and a display path for both sources", async () => {
    const store = makeStore();
    writeFileSync(join(template, "default.yaml"), "team: über\n");
    const first = await store.readText("default");
    expect(first.text).toBe("team: über\n");
    expect(first.path.endsWith("template/default.yaml")).toBe(true);
    await store.write("default", rule({ team: "saved" }), await revisionOf(store, "default"));
    const second = await store.readText("default");
    expect(second.text).toBe(readFileSync(join(user, "default.yaml"), "utf8"));
    expect(second.path.endsWith("user/default.yaml")).toBe(true);
  });

  it("computes the SHA-256 of the UTF-8 content as revision", async () => {
    expect(await computeRevision("abc")).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
    expect(await computeRevision("\u00e9")).toBe(
      "4a99557e4033c3539de2eb65472017cad5f9557f7a0625a09f1c3f6e2ba69c4c",
    );
  });
});

describe("export and import", () => {
  const imported = `# shared with the team
project_ids: [42]
team: Imported
classification:
  type:
    Bug:
      labels: ["type::bug"]
`;

  it("exports the stored text", async () => {
    const store = makeStore();
    expect(await store.exportRuleSet("default")).toBe(TEMPLATE_YAML);
    await expect(store.exportRuleSet("nope")).rejects.toBeInstanceOf(RuleSetNotFoundError);
  });

  it("imports a new rule set verbatim", async () => {
    const store = makeStore();
    const result = await store.importRuleSet("imported", imported);
    expect(result.replaced).toBe(false);
    expect(readFileSync(join(user, "imported.yaml"), "utf8")).toBe(imported);
    expect(result.stored.revision).toBe(await revisionOf(store, "imported"));
    expect(existsSync(join(user, ".history"))).toBe(false);
  });

  it("replaces an existing rule set and snapshots it", async () => {
    const store = makeStore();
    const before = await store.exportRuleSet("other");
    const result = await store.importRuleSet("other", "project_ids: [5]\nteam: replaced");
    expect(result.replaced).toBe(true);
    expect(readFileSync(join(user, "other.yaml"), "utf8")).toBe("project_ids: [5]\nteam: replaced\n");
    const versions = await store.listVersions("other");
    expect(versions.map((v) => v.kind)).toEqual(["template"]);
    const snapshot = files(join(user, ".history")).find((f) => f.startsWith("other-")) ?? "";
    expect(readFileSync(join(user, ".history", snapshot), "utf8")).toBe(before);
  });

  it("round-trips an export through another store", async () => {
    const source = makeStore();
    const text = await source.exportRuleSet("other");
    const otherTmp = mkdtempSync(join(tmpdir(), "rule-store-b-"));
    try {
      const target = new RuleStore(new NodeRuleFileStore(join(otherTmp, "rules")));
      const result = await target.importRuleSet("other", text);
      expect(await target.exportRuleSet("other")).toBe(text);
      expect(result.stored.revision).toBe(await revisionOf(source, "other"));
    } finally {
      rmSync(otherTmp, { recursive: true, force: true });
    }
  });

  it("validates like a save", async () => {
    const store = makeStore();
    await expect(store.importRuleSet("Bad Name", imported)).rejects.toBeInstanceOf(
      InvalidRuleSetNameError,
    );
    await expect(store.importRuleSet("x", "- list")).rejects.toBeInstanceOf(RuleYamlParseError);
    const conflicting = store.importRuleSet("x", "project_ids: [5]\n");
    await expect(conflicting).rejects.toBeInstanceOf(RuleValidationError);
    await conflicting.catch((error: RuleValidationError) => {
      expect(error.problems.map((p) => p.path)).toEqual(["project_ids"]);
      expect(error.message).toBe("1 problem needs fixing before these rules can be saved.");
    });
    const blank = makeStore().importRuleSet("y", 'team: " "\nproject_ids: [77]\n');
    await expect(blank).rejects.toBeInstanceOf(RuleValidationError);
    expect(existsSync(user)).toBe(false);
  });

  it("replaces an existing file that fails to load, with a snapshot", async () => {
    const broken = "project_ids: [unclosed\n";
    mkdirSync(user);
    writeFileSync(join(user, "broken.yaml"), broken);
    writeFileSync(join(user, "default.yaml"), "team: d\n");
    const store = makeStore();
    expect(Object.keys((await store.listRuleSets()).errors)).toEqual(["broken.yaml"]);
    const result = await store.importRuleSet("broken", "project_ids: [8]\nteam: fixed\n");
    expect(result.replaced).toBe(true);
    expect(readFileSync(join(user, "broken.yaml"), "utf8")).toBe("project_ids: [8]\nteam: fixed\n");
    const snapshot = files(join(user, ".history")).find((f) => f.startsWith("broken-")) ?? "";
    expect(readFileSync(join(user, ".history", snapshot), "utf8")).toBe(broken);
  });

  it("does not exempt colour problems for a new name, even when another set has the same colours", async () => {
    const colours = 'colors:\n  light:\n    bug: red\n';
    writeFileSync(join(template, "other.yaml"), `project_ids: [5]\nteam: other\n${colours}`);
    const store = makeStore();
    const attempt = store.importRuleSet("copy", `project_ids: [6]\nteam: copy\n${colours}`);
    await expect(attempt).rejects.toBeInstanceOf(RuleValidationError);
    await attempt.catch((error: RuleValidationError) => {
      expect(error.problems.map((p) => p.path)).toEqual(["colors.light.bug"]);
    });
    expect(existsSync(join(user, "copy.yaml"))).toBe(false);
    // The dashboard's create path keeps Python's wider exemption; it is opt-out.
    const draft = load(`project_ids: [6]\nteam: copy\n${colours}`);
    expect(await store.validateDraft("copy", draft)).toEqual([]);
    expect(await store.validateDraft("copy", draft, { exemptColorsOfAnySet: true })).toEqual([]);
    const strict = await store.validateDraft("copy", draft, { exemptColorsOfAnySet: false });
    expect(strict.map((p) => p.path)).toEqual(["colors.light.bug"]);
  });

  it("keeps problems of unchanged colours and project ids out of the way", async () => {
    writeFileSync(join(template, "other.yaml"), 'project_ids: [5]\nteam: other\ncolors:\n  light:\n    bug: red\n');
    const store = makeStore();
    const result = await store.importRuleSet(
      "other",
      'project_ids: [5]\nteam: renamed\ncolors:\n  light:\n    bug: red\n',
    );
    expect(result.replaced).toBe(true);
    await expect(
      store.importRuleSet("other", 'project_ids: [5]\ncolors:\n  light:\n    bug: blue\n'),
    ).rejects.toBeInstanceOf(RuleValidationError);
  });
});

describe("compatibility with the Python store", () => {
  interface PythonState {
    revisions: Record<string, string>;
    teams: Record<string, string>;
    errors: string[];
    source: string;
    versions: Record<
      string,
      { id: string; kind: string; saved_at: string | null; team: string }[]
    >;
  }
  const compat = json<{
    template_files: Record<string, string>;
    user_files: Record<string, string>;
    final: PythonState;
  }>("store_compat.json");

  function place(root: string, tree: Record<string, string>): void {
    for (const [path, text] of Object.entries(tree)) {
      const target = join(root, path);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, text);
    }
  }

  it("reports the revisions, versions, and teams Python computed", async () => {
    place(template, compat.template_files);
    place(user, compat.user_files);
    const store = makeStore();
    const { ruleSets, errors } = await store.listRuleSets();
    expect(Object.fromEntries(ruleSets.map((s) => [s.name, s.revision]))).toEqual(
      compat.final.revisions,
    );
    expect(Object.fromEntries(ruleSets.map((s) => [s.name, s.rule.team]))).toEqual(
      compat.final.teams,
    );
    expect(Object.keys(errors)).toEqual(compat.final.errors);
    expect(await store.source()).toBe(compat.final.source);
    for (const [name, expected] of Object.entries(compat.final.versions)) {
      const versions = await store.listVersions(name);
      expect(versions.map((v) => ({ id: v.id, kind: v.kind, saved_at: v.savedAt }))).toEqual(
        expected.map(({ id, kind, saved_at }) => ({ id, kind, saved_at })),
      );
      for (const version of expected) {
        expect((await store.readVersion(name, version.id)).team).toBe(version.team);
      }
    }
  });

  const uv = spawnSync("uv", ["--version"], { encoding: "utf8" });
  const hasUv = uv.status === 0;

  it.skipIf(!hasUv)("lists and reads what this store wrote, in Python", async () => {
    const store = makeStore();
    const current = await firstRule(store);
    let revision = await revisionOf(store, "default");
    revision = (await store.write("default", { ...current, team: "ts-1 é" }, revision)).revision;
    revision = (
      await store.writeText("default", "# ts comment\nteam: ts-2\nproject_ids: []\n", revision)
    ).revision;
    await store.create("fresh", rule({ team: "Fresh: team", project_ids: [11], colors: { light: { bug: "#abc" } } }));
    await store.importRuleSet("imported", "# imp\nproject_ids: [12]\nteam: Imp\n");

    const script = relative(repoRoot, join(goldenDir, "check_store.py"));
    const run = spawnSync(
      "uv",
      ["run", "python", script, user, template],
      { cwd: repoRoot, encoding: "utf8" },
    );
    expect(run.status, run.stderr).toBe(0);
    const python = JSON.parse(run.stdout) as PythonState;

    const { ruleSets } = await store.listRuleSets();
    expect(python.revisions).toEqual(Object.fromEntries(ruleSets.map((s) => [s.name, s.revision])));
    expect(python.errors).toEqual([]);
    expect(python.source).toBe("user");
    const versions = await store.listVersions("default");
    expect(python.versions.default?.map((v) => v.id)).toEqual(versions.map((v) => v.id));
    expect(python.versions.default?.map((v) => v.saved_at)).toEqual(versions.map((v) => v.savedAt));
    expect(python.versions.default?.map((v) => v.team)).toEqual(["ts-1 é", "default"]);
    expect(python.teams.fresh).toBe("Fresh: team");
  });
});
