import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { RuleStore } from "@insights-for-gitlab/core";

import { TauriRuleFileStore, TauriTemplateRuleFileStore } from "../src/tauriRuleFileStore";
import { FakeRust, TEMPLATE_RULE, tempDir } from "./helpers";

let dir: ReturnType<typeof tempDir>;
let rust: FakeRust;
let store: TauriRuleFileStore;

beforeEach(() => {
  dir = tempDir("insights-desktop-rules-");
  rust = new FakeRust(dir.path);
  store = new TauriRuleFileStore(rust.invoke, "work", rust.dataDir);
});

afterEach(() => dir.remove());

describe("TauriRuleFileStore", () => {
  it("reads, writes, lists, and deletes through the profile's rules directory", async () => {
    expect(await store.read("a.yaml")).toBeNull();
    await store.write("b.yaml", "team: b\n");
    await store.write("a.yaml", "team: a\n");
    await store.write(".history/a-20260101T000000000000Z.yaml", "old\n");

    expect(await store.read("a.yaml")).toBe("team: a\n");
    expect(await store.list()).toEqual(["a.yaml", "b.yaml"]);
    expect(await store.history("a.yaml")).toEqual([".history/a-20260101T000000000000Z.yaml"]);
    expect(await rust.rules("work").read("b.yaml")).toBe("team: b\n");

    await store.delete("b.yaml");
    await store.delete("b.yaml");
    expect(await store.list()).toEqual(["a.yaml"]);
  });

  it("names the profile in every command, and nothing else selects a directory", async () => {
    await store.write("a.yaml", "x");
    await store.read("a.yaml");
    await store.list();
    await store.history("a.yaml");
    await store.delete("a.yaml");
    expect(rust.calls.every((c) => c.args.profileId === "work")).toBe(true);
    expect(rust.calls.every((c) => !("path" in c.args))).toBe(true);
  });

  it("shows the profile's rules path to the user", () => {
    expect(store.displayPath("a.yaml")).toBe(`${rust.dataDir}/profiles/work/rules/a.yaml`);
  });

  it("backs a RuleStore that copies the template on the first save and snapshots on later saves", async () => {
    const rules = new RuleStore(store, { template: new TauriTemplateRuleFileStore(rust.invoke) });
    expect(await rules.source()).toBe("template");
    const first = (await rules.listRuleSets()).ruleSets[0];
    expect(first?.name).toBe("default");
    if (first === undefined) throw new Error("no rule set");

    await rules.write("default", { ...first.rule, team: "renamed" }, first.revision);
    expect(await rules.source()).toBe("user");
    expect(await store.list()).toEqual(["default.yaml"]);
    expect(await store.history("default.yaml")).toHaveLength(1);

    const second = (await rules.listRuleSets()).ruleSets[0];
    if (second === undefined) throw new Error("no rule set");
    expect(second.rule.team).toBe("renamed");
    await rules.write("default", { ...second.rule, team: "again" }, second.revision);
    expect(await store.history("default.yaml")).toHaveLength(2);
  });
});

describe("TauriTemplateRuleFileStore", () => {
  it("reads the bundled template and refuses writes", async () => {
    const template = new TauriTemplateRuleFileStore(rust.invoke);
    expect(await template.list()).toEqual(["default.yaml"]);
    expect(await template.read("default.yaml")).toBe(TEMPLATE_RULE);
    expect(await template.read("missing.yaml")).toBeNull();
    expect(await template.history()).toEqual([]);
    await expect(template.write()).rejects.toThrow(/read-only/);
    await expect(template.delete()).rejects.toThrow(/read-only/);
  });
});
