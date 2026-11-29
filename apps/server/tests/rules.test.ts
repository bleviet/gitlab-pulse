import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { makeHarness, TEMPLATE_RULE } from "./harness.js";
import type { Harness } from "./harness.js";

interface Item {
  name: string;
  revision: string;
  rule: Record<string, unknown>;
}

let h: Harness;
let cookie: string;
beforeEach(async () => {
  h = await makeHarness();
  cookie = await h.login();
});
afterEach(() => h.cleanup());

const get = async <T>(path: string, auth = false): Promise<{ status: number; body: T }> => {
  const res = await h.request(path, auth ? { cookie } : {});
  return { status: res.status, body: (await res.json()) as T };
};

const send = async <T>(
  method: string,
  path: string,
  json: unknown,
  auth = true,
): Promise<{ status: number; body: T }> => {
  const res = await h.request(path, { method, json, cookie: auth ? cookie : undefined });
  return { status: res.status, body: (await res.json()) as T };
};

const sha256 = (text: string): string => createHash("sha256").update(text, "utf8").digest("hex");

const listRules = async () =>
  (await get<{ rule_sets: Item[] }>("/api/rules")).body.rule_sets;

const ruleYaml = (team: string, projectIds: number[] = []): string =>
  `project_ids: [${projectIds.join(", ")}]\nteam: "${team}"\nclassification:\n  priority:\n    P1:\n      labels: ["p1"]\n`;

describe("GET /api/rules", () => {
  it("lists the template rule set with palette defaults", async () => {
    const { status, body } = await get<{
      rule_sets: Item[];
      load_errors: Record<string, string>;
      source: string;
      default_name: string;
      palette_defaults: { light: object; dark: object };
    }>("/api/rules");
    expect(status).toBe(200);
    expect(body.source).toBe("template");
    expect(body.default_name).toBe("default");
    expect(body.load_errors).toEqual({});
    expect(body.palette_defaults.light).toBeDefined();
    const item = body.rule_sets[0] as Item;
    expect(item.name).toBe("default");
    expect(item.revision).toMatch(/^[0-9a-f]{64}$/);
    expect(item.rule).toMatchObject({
      project_ids: [],
      team: "default",
      classification: [{ name: "priority", values: [{ name: "P1", labels: ["priority::1"], title: [] }, { name: "P2" }] }],
      contexts: { rules: [], require_assignment: false },
      workflow: { stages: [{ name: "Review", type: "waiting", description: "Peer review" }] },
      validation: { stale_threshold_days: 30, max_cycle_time_days: 90 },
    });
  });

  it("reports malformed files in load_errors", async () => {
    mkdirSync(h.rulesDir, { recursive: true });
    writeFileSync(join(h.rulesDir, "default.yaml"), ruleYaml("default"));
    writeFileSync(join(h.rulesDir, "broken.yaml"), "team: [");
    h.engine.invalidate();
    const { body } = await get<{ rule_sets: Item[]; load_errors: Record<string, string>; source: string }>("/api/rules");
    expect(body.source).toBe("user");
    expect(body.rule_sets.map((r) => r.name)).toEqual(["default"]);
    expect(Object.keys(body.load_errors)).toEqual(["broken.yaml"]);
  });
});

describe("rule files that have no effect", () => {
  it("lists a file sharing a project in load_errors and keeps it as a rule set", async () => {
    mkdirSync(h.rulesDir, { recursive: true });
    writeFileSync(join(h.rulesDir, "default.yaml"), ruleYaml("default"));
    writeFileSync(join(h.rulesDir, "p_a.yaml"), ruleYaml("a", [5]));
    writeFileSync(join(h.rulesDir, "p_b.yaml"), ruleYaml("b", [5]));
    writeFileSync(join(h.rulesDir, "zz.yaml"), ruleYaml("zz"));
    h.engine.invalidate();
    const { body } = await get<{ rule_sets: Item[]; load_errors: Record<string, string> }>("/api/rules");
    expect(body.rule_sets.map((r) => r.name)).toEqual(["default", "p_a", "p_b", "zz"]);
    expect(Object.keys(body.load_errors)).toEqual(["p_b.yaml", "zz.yaml"]);
    expect(body.load_errors["p_b.yaml"]).toContain("Project 5 is claimed by both 'p_a.yaml' and 'p_b.yaml'");
  });

  it("serves the text and revision of a file that cannot be loaded, and saves a fix", async () => {
    mkdirSync(h.rulesDir, { recursive: true });
    writeFileSync(join(h.rulesDir, "default.yaml"), ruleYaml("default"));
    writeFileSync(join(h.rulesDir, "broken.yaml"), "team: [");
    h.engine.invalidate();
    const read = await get<{ text: string; revision: string }>("/api/rules/broken/text");
    expect(read.status).toBe(200);
    expect(read.body).toMatchObject({ text: "team: [", revision: sha256("team: [") });
    const fixed = await send("PUT", "/api/admin/rules/broken/text", {
      revision: read.body.revision,
      text: ruleYaml("fixed", [8]),
    });
    expect(fixed.status).toBe(200);
    const { body } = await get<{ load_errors: Record<string, string> }>("/api/rules");
    expect(body.load_errors).toEqual({});
  });
});

describe("GET /api/dashboard processing_errors", () => {
  it("names a project dropped by its rules and is empty otherwise", async () => {
    await h.syncProject();
    expect((await get<{ processing_errors: unknown[] }>("/api/dashboard")).body.processing_errors).toEqual([]);
    mkdirSync(h.rulesDir, { recursive: true });
    writeFileSync(
      join(h.rulesDir, "default.yaml"),
      `${ruleYaml("Platform")}validation:\n  required_labels:\n    Bug: ["contains:x"]\n`,
    );
    h.engine.invalidate();
    const { body } = await get<{ issues: unknown[]; processing_errors: { project_id: number; message: string }[] }>(
      "/api/dashboard",
    );
    expect(body.issues).toEqual([]);
    expect(body.processing_errors).toEqual([
      {
        project_id: 1,
        message:
          "The rules of team 'Platform' could not be applied: required_labels needs a type classification, but the rule set defines none.",
      },
    ]);
  });
});

describe("GET /api/rules/{name}/text", () => {
  it("returns path and raw YAML; 404 and 422 for bad names", async () => {
    const ok = await get<{ path: string; text: string; revision: string }>("/api/rules/default/text");
    expect(ok.status).toBe(200);
    expect(ok.body.revision).toBe(sha256(TEMPLATE_RULE));
    expect(ok.body.text).toBe(TEMPLATE_RULE);
    expect(ok.body.path).toContain("default.yaml");
    expect((await get("/api/rules/nope/text")).status).toBe(404);
    expect((await get("/api/rules/Bad%20Name/text")).status).toBe(422);
  });
});

describe("rule editing", () => {
  it("requires an admin session", async () => {
    const [item] = await listRules();
    const rule = (item as Item).rule;
    const calls: [string, string, unknown][] = [
      ["PUT", "/api/admin/rules/default", { revision: "x", rule }],
      ["POST", "/api/admin/rules", { rule }],
      ["PUT", "/api/admin/rules/default/text", { revision: "x", text: "" }],
      ["POST", "/api/admin/rules/default/import", { text: "" }],
      ["POST", "/api/admin/rules/default/import/preview", { text: "" }],
      ["POST", "/api/admin/rules/default/preview", { rule }],
    ];
    for (const [method, path, json] of calls) {
      expect((await send(method, path, json, false)).status, `${method} ${path}`).toBe(401);
    }
    expect((await h.request("/api/admin/rules/default?revision=x", { method: "DELETE" })).status).toBe(401);
    expect((await h.request("/api/admin/rules/default/versions")).status).toBe(401);
    expect((await h.request("/api/admin/rules/default/versions/template")).status).toBe(401);
  });

  it("saves a rule set, snapshots the old file, and refreshes the dashboard", async () => {
    await h.syncProject();
    const [item] = await listRules();
    const body = structuredClone((item as Item).rule) as { team: string; classification: { values: { labels: string[] }[] }[] };
    body.classification[0]?.values[0]?.labels.push("urgent");
    const res = await send<{ rule_set: Item; job: { step: string; success: boolean } }>(
      "PUT",
      "/api/admin/rules/default",
      { revision: (item as Item).revision, rule: body },
    );
    expect(res.status).toBe(200);
    expect(res.body.job).toMatchObject({ step: "Processor (L2)", success: true });
    expect(res.body.rule_set.revision).not.toBe((item as Item).revision);
    expect(JSON.stringify(res.body.rule_set.rule)).toContain("urgent");
    expect(readdirSync(join(h.rulesDir, ".history")).length).toBe(1);

    const versions = await get<{ versions: { id: string; kind: string; saved_at: string }[] }>(
      "/api/admin/rules/default/versions",
      true,
    );
    // The snapshot is a copy of the seeded template, which the template entry already lists.
    expect(versions.body.versions.map((v) => v.kind)).toEqual(["template"]);
    const [snapshot] = readdirSync(join(h.rulesDir, ".history"));
    const id = /-(\d{8}T\d{12}Z)\.yaml$/.exec(snapshot ?? "")?.[1];
    const old = await get<{ rule: Record<string, unknown> }>(`/api/admin/rules/default/versions/${id}`, true);
    expect(old.status).toBe(200);
    expect(JSON.stringify(old.body.rule)).not.toContain("urgent");
    const template = await get<{ rule: unknown }>("/api/admin/rules/default/versions/template", true);
    expect(template.status).toBe(200);
  });

  it("returns 409 for a stale revision", async () => {
    const [item] = await listRules();
    const res = await send<{ detail: string }>("PUT", "/api/admin/rules/default", {
      revision: "stale",
      rule: (item as Item).rule,
    });
    expect(res.status).toBe(409);
    expect(res.body.detail).toBe("These rules were changed by someone else. Reload to see the latest version.");
  });

  it("returns 404 and 422 for unknown and invalid names", async () => {
    const [item] = await listRules();
    const payload = { revision: "x", rule: (item as Item).rule };
    expect((await send("PUT", "/api/admin/rules/nope", payload)).status).toBe(404);
    expect((await send("PUT", "/api/admin/rules/..%5Cx", payload)).status).toBe(422);
  });

  it("lists validation problems with the 422 shape", async () => {
    const [item] = await listRules();
    const rule = { ...(item as Item).rule, team: "" };
    const res = await send<{ detail: { message: string; problems: { path: string; message: string }[] } }>(
      "PUT",
      "/api/admin/rules/default",
      { revision: (item as Item).revision, rule },
    );
    expect(res.status).toBe(422);
    expect(res.body.detail.message).toBe("1 problem needs fixing before these rules can be saved.");
    expect(res.body.detail.problems.map((p) => p.path)).toEqual(["team"]);
  });

  it("rejects duplicate classification names before other validation", async () => {
    const [item] = await listRules();
    const rule = structuredClone((item as Item).rule) as { classification: { name: string; values: { name: string; labels: string[]; title: string[] }[] }[] };
    const category = rule.classification[0];
    category?.values.push({ name: "P1", labels: [], title: [] });
    const res = await send<{ detail: { problems: { path: string }[] } }>("PUT", "/api/admin/rules/default", {
      revision: (item as Item).revision,
      rule,
    });
    expect(res.status).toBe(422);
    expect(res.body.detail.problems.map((p) => p.path)).toEqual(["classification.priority.2.name"]);
  });

  it("answers an invalid body with a 422 detail list", async () => {
    const res = await send<{ detail: { type: string; loc: (string | number)[] }[] }>(
      "PUT",
      "/api/admin/rules/default",
      { revision: "x", rule: { contexts: {} } },
    );
    expect(res.status).toBe(422);
    expect(res.body.detail.map((d) => d.loc.join("."))).toEqual([
      "body.rule.workflow",
      "body.rule.validation",
    ]);
  });

  it("creates rule sets under unique names and validates project claims", async () => {
    const [item] = await listRules();
    const base = structuredClone((item as Item).rule) as { team: string; project_ids: number[] };
    const claimed = await send<{ detail: { problems: { path: string }[] } }>("POST", "/api/admin/rules", {
      rule: { ...base, team: "Platform", project_ids: [] },
    });
    expect(claimed.status).toBe(422);
    expect(claimed.body.detail.problems.map((p) => p.path)).toEqual(["project_ids"]);

    const created = await send<{ rule_set: Item }>("POST", "/api/admin/rules", {
      rule: { ...base, team: "Platform", project_ids: [7] },
    });
    expect(created.status).toBe(200);
    expect(created.body.rule_set.name).toBe("platform");
    const second = await send<{ rule_set: Item }>("POST", "/api/admin/rules", {
      rule: { ...base, team: "Platform", project_ids: [8] },
    });
    expect(second.body.rule_set.name).toBe("platform-2");
    expect(readdirSync(h.rulesDir).filter((f) => f.endsWith(".yaml")).sort()).toEqual([
      "default.yaml",
      "platform-2.yaml",
      "platform.yaml",
    ]);
  });

  it("deletes rule sets with revision checks and protects the default", async () => {
    const [item] = await listRules();
    const base = structuredClone((item as Item).rule) as { project_ids: number[] };
    const created = await send<{ rule_set: Item }>("POST", "/api/admin/rules", {
      rule: { ...base, team: "Extra", project_ids: [5] },
    });
    const extra = created.body.rule_set;
    const del = (name: string, revision: string) =>
      h.request(`/api/admin/rules/${name}?revision=${revision}`, { method: "DELETE", cookie });

    const def = await del("default", (item as Item).revision);
    expect(def.status).toBe(422);
    expect(await def.json()).toEqual({
      detail: "The rule set that applies to all other projects cannot be deleted.",
    });
    expect((await del("extra", "stale")).status).toBe(409);
    expect((await del("nope", "x")).status).toBe(404);
    expect((await h.request("/api/admin/rules/extra", { method: "DELETE", cookie })).status).toBe(422);
    const ok = await del("extra", extra.revision);
    expect(ok.status).toBe(200);
    expect(await ok.json()).toMatchObject({ job: { step: "Processor (L2)", success: true } });
    expect((await listRules()).map((r) => r.name)).toEqual(["default"]);
    const last = await del("default", (await listRules())[0]?.revision ?? "");
    expect(last.status).toBe(422);
  });

  it("saves raw YAML text with comments and validates it", async () => {
    const [item] = await listRules();
    const text = `# keep me\n${ruleYaml("default")}`;
    const syntax = await send<{ detail: string }>("PUT", "/api/admin/rules/default/text", {
      revision: (item as Item).revision,
      text: "team: [",
    });
    expect(syntax.status).toBe(422);
    expect(syntax.body.detail).toContain("YAML syntax error");
    const invalid = await send<{ detail: { problems: { path: string }[] } }>("PUT", "/api/admin/rules/default/text", {
      revision: (item as Item).revision,
      text: ruleYaml(""),
    });
    expect(invalid.status).toBe(422);
    expect(invalid.body.detail.problems[0]?.path).toBe("team");
    const stale = await send("PUT", "/api/admin/rules/default/text", { revision: "stale", text });
    expect(stale.status).toBe(409);
    const saved = await send<{ rule_set: Item; job: { success: boolean } }>("PUT", "/api/admin/rules/default/text", {
      revision: (item as Item).revision,
      text,
    });
    expect(saved.status).toBe(200);
    expect(saved.body.job.success).toBe(true);
    expect(readFileSync(join(h.rulesDir, "default.yaml"), "utf8")).toBe(text);
    expect((await send("PUT", "/api/admin/rules/nope/text", { revision: "x", text })).status).toBe(404);
  });
});

describe("rule import", () => {
  it("creates a new rule set, then replaces it with a history snapshot", async () => {
    const created = await send<{ rule_set: Item; job: { success: boolean } }>("POST", "/api/admin/rules/platform/import", {
      text: `# imported\n${ruleYaml("Platform", [7])}`,
    });
    expect(created.status).toBe(200);
    expect(created.body.rule_set.name).toBe("platform");
    expect(created.body.job.success).toBe(true);
    expect(readFileSync(join(h.rulesDir, "platform.yaml"), "utf8")).toContain("# imported");

    const replaced = await send<{ rule_set: Item }>("POST", "/api/admin/rules/platform/import", {
      text: ruleYaml("Platform", [7]).replace("p1", "p9"),
    });
    expect(replaced.status).toBe(200);
    expect(readdirSync(join(h.rulesDir, ".history")).some((f) => f.startsWith("platform-"))).toBe(true);
  });

  it("rejects bad input with 422", async () => {
    const syntax = await send<{ detail: string }>("POST", "/api/admin/rules/platform/import", { text: "team: [" });
    expect(syntax.status).toBe(422);
    expect(syntax.body.detail).toContain("YAML syntax error");
    const invalid = await send<{ detail: { message: string; problems: { path: string }[] } }>(
      "POST",
      "/api/admin/rules/platform/import",
      { text: ruleYaml("", [7]) },
    );
    expect(invalid.status).toBe(422);
    expect(invalid.body.detail.problems[0]?.path).toBe("team");
    expect(invalid.body.detail.message).toMatch(/fixing before these rules can be saved\.$/);
    const badName = await send("POST", "/api/admin/rules/Bad%20Name/import", { text: ruleYaml("X", [7]) });
    expect(badName.status).toBe(422);
    expect((await send("POST", "/api/admin/rules/platform/import", {})).status).toBe(422);
  });
});

describe("rule preview", () => {
  it("returns problems without an impact for an invalid draft", async () => {
    const [item] = await listRules();
    const res = await send<{ problems: { path: string }[]; impact: unknown }>("POST", "/api/admin/rules/default/preview", {
      rule: { ...(item as Item).rule, team: "" },
    });
    expect(res.status).toBe(200);
    expect(res.body.impact).toBeNull();
    expect(res.body.problems.map((p) => p.path)).toEqual(["team"]);
  });

  it("returns the impact of a valid draft and writes nothing", async () => {
    await h.syncProject();
    const [item] = await listRules();
    const rule = structuredClone((item as Item).rule) as { classification: { values: { name: string; labels: string[] }[] }[] };
    rule.classification[0]?.values[1]?.labels.push("priority::1");
    const res = await send<{ problems: unknown[]; impact: { total_issues: number; priorities: unknown[] } }>(
      "POST",
      "/api/admin/rules/default/preview",
      { rule },
    );
    expect(res.status).toBe(200);
    expect(res.body.problems).toEqual([]);
    expect(res.body.impact.total_issues).toBe(1);
    expect(existsSync(h.rulesDir)).toBe(false);
  });

  it("404 and 422 for unknown and invalid names", async () => {
    const [item] = await listRules();
    const payload = { rule: (item as Item).rule };
    expect((await send("POST", "/api/admin/rules/nope/preview", payload)).status).toBe(404);
    expect((await send("POST", "/api/admin/rules/..%5Cx/preview", payload)).status).toBe(422);
  });

  it("returns 409 when two rule files claim the same project", async () => {
    mkdirSync(h.rulesDir, { recursive: true });
    writeFileSync(join(h.rulesDir, "default.yaml"), ruleYaml("default"));
    writeFileSync(join(h.rulesDir, "p_a.yaml"), "project_ids: [5]\n");
    writeFileSync(join(h.rulesDir, "p_b.yaml"), "project_ids: [5]\n");
    await h.syncProject();
    h.engine.invalidate();
    const rule = (await listRules()).find((s) => s.name === "default") as Item;
    const res = await send<{ detail: string }>("POST", "/api/admin/rules/default/preview", { rule: rule.rule });
    expect(res.status).toBe(409);
    expect(res.body.detail).toContain("Two rule files claim the same project");
  });

  it("previews an import of an existing rule set", async () => {
    await h.syncProject();
    const res = await send<{ problems: unknown[]; impact: { total_issues: number } }>(
      "POST",
      "/api/admin/rules/default/import/preview",
      { text: ruleYaml("default") },
    );
    expect(res.status).toBe(200);
    expect(res.body.impact.total_issues).toBe(1);
  });

  it("validates an import preview like a text save", async () => {
    const syntax = await send<{ detail: string }>("POST", "/api/admin/rules/default/import/preview", { text: "team: [" });
    expect(syntax.status).toBe(422);
    expect(syntax.body.detail).toContain("YAML syntax error");
    const invalid = await send<{ detail: { problems: { path: string }[] } }>(
      "POST",
      "/api/admin/rules/default/import/preview",
      { text: ruleYaml("") },
    );
    expect(invalid.status).toBe(422);
    expect(invalid.body.detail.problems[0]?.path).toBe("team");
    const badName = await send("POST", "/api/admin/rules/Bad%20Name/import/preview", { text: ruleYaml("X") });
    expect(badName.status).toBe(422);
  });

  it("previews an import under a new name without writing it", async () => {
    await h.syncProject();
    const res = await send<{ problems: unknown[]; impact: { total_issues: number } }>(
      "POST",
      "/api/admin/rules/platform/import/preview",
      { text: ruleYaml("Platform", [1]) },
    );
    expect(res.status).toBe(200);
    expect(res.body.problems).toEqual([]);
    expect(res.body.impact.total_issues).toBe(1);
    expect(existsSync(h.rulesDir)).toBe(false);
  });
});

describe("colour exemptions", () => {
  const COLOURS = "colors:\n  light:\n    bug: red\n";
  const withColours = (team: string, ids: number[]): string => `${ruleYaml(team, ids)}${COLOURS}`;

  /** A user directory with `default` and `other`; `other` carries the invalid legacy colour. */
  function seed(): void {
    mkdirSync(h.rulesDir, { recursive: true });
    writeFileSync(join(h.rulesDir, "default.yaml"), ruleYaml("default"));
    writeFileSync(join(h.rulesDir, "other.yaml"), withColours("other", [5]));
    h.engine.invalidate();
  }

  const paths = (body: { detail: { problems: { path: string }[] } }): string[] =>
    body.detail.problems.map((p) => p.path);

  it("exempts colours equal to any stored set only when creating from the editor", async () => {
    seed();
    const other = (await listRules()).find((r) => r.name === "other") as Item;
    const created = await send<{ rule_set: Item }>("POST", "/api/admin/rules", {
      rule: { ...other.rule, team: "Copy", project_ids: [6] },
    });
    expect(created.status).toBe(200);
    expect(created.body.rule_set.name).toBe("copy");
  });

  it("does not exempt them for import, and import/preview agrees", async () => {
    seed();
    const text = withColours("copy", [6]);
    const imported = await send<{ detail: { problems: { path: string }[] } }>("POST", "/api/admin/rules/copy/import", { text });
    const preview = await send<{ detail: { problems: { path: string }[] } }>(
      "POST",
      "/api/admin/rules/copy/import/preview",
      { text },
    );
    expect(imported.status).toBe(422);
    expect(paths(imported.body)).toEqual(["colors.light.bug"]);
    expect(preview.status).toBe(422);
    expect(preview.body).toEqual(imported.body);
    expect(existsSync(join(h.rulesDir, "copy.yaml"))).toBe(false);
  });

  it("exempts only the saved set's own unchanged colours on structured saves and previews", async () => {
    seed();
    const sets = await listRules();
    const other = sets.find((r) => r.name === "other") as Item;
    const def = sets.find((r) => r.name === "default") as Item;

    const own = await send("POST", "/api/admin/rules/other/preview", { rule: other.rule });
    expect(own.status).toBe(200);
    const saved = await send("PUT", "/api/admin/rules/other", { revision: other.revision, rule: other.rule });
    expect(saved.status).toBe(200);

    const borrowed = { ...def.rule, colors: other.rule.colors };
    const put = await send<{ detail: { problems: { path: string }[] } }>("PUT", "/api/admin/rules/default", {
      revision: def.revision,
      rule: borrowed,
    });
    expect(put.status).toBe(422);
    expect(paths(put.body)).toEqual(["colors.light.bug"]);
    const preview = await send<{ problems: { path: string }[]; impact: unknown }>(
      "POST",
      "/api/admin/rules/default/preview",
      { rule: borrowed },
    );
    expect(preview.body.problems.map((p) => p.path)).toEqual(["colors.light.bug"]);
    expect(preview.body.impact).toBeNull();
  });

  it("exempts nothing in a text save of a file that exists but cannot be loaded", async () => {
    seed();
    const broken = "project_ids: [unclosed\n";
    writeFileSync(join(h.rulesDir, "broken.yaml"), broken);
    h.engine.invalidate();
    const attempt = await send<{ detail: { problems: { path: string }[] } }>("PUT", "/api/admin/rules/broken/text", {
      revision: sha256(broken),
      text: withColours("broken", [7]),
    });
    expect(attempt.status).toBe(422);
    expect(paths(attempt.body)).toEqual(["colors.light.bug"]);
    const text = await send<{ detail: { problems: { path: string }[] } }>("PUT", "/api/admin/rules/other/text", {
      revision: (await listRules()).find((r) => r.name === "other")?.revision,
      text: withColours("other", [5]),
    });
    expect(text.status).toBe(200);
  });
});

describe("prototype keys", () => {
  it("keeps __proto__ as an ordinary entry in parsed bodies", async () => {
    const [item] = await listRules();
    const raw = JSON.stringify((item as Item).rule).replace(
      '"required_labels":{}',
      '"required_labels":{"__proto__":["a"]}',
    );
    expect(raw).toContain("__proto__");
    const res = await h.request("/api/admin/rules/default/preview", {
      method: "POST",
      cookie,
      headers: { "Content-Type": "application/json" },
      body: `{"rule":${raw}}`,
    });
    expect(res.status).toBe(200);
    expect(({} as Record<string, unknown>).a).toBeUndefined();
    expect(Object.getPrototypeOf({})).toBe(Object.prototype);
  });
});
