import { existsSync, readdirSync } from "node:fs";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { asObject, expectDetail, expectReply } from "../../src/context.js";
import type { Ctx } from "../../src/context.js";
import {
  adminJob,
  arr,
  obj,
  problemsError,
  ruleSaveResponse,
  rulePreviewResponse,
  ruleVersion,
  validationError,
} from "../../src/shapes.js";

type Json = Record<string, unknown>;
interface StoredSet {
  name: string;
  revision: string;
  rule: Json;
}

const CONFLICT = "These rules were changed by someone else. Reload to see the latest version.";
const BAD_NAME = "Rule set names may only use lowercase letters, digits, '-' and '_'.";
const OPS = "ops-team";

async function listRules(ctx: Ctx): Promise<{ sets: StoredSet[]; body: Json }> {
  const body = asObject((await ctx.anon.get("/api/rules")).json);
  return { sets: body.rule_sets as StoredSet[], body };
}

async function stored(ctx: Ctx, name: string): Promise<StoredSet> {
  const found = (await listRules(ctx)).sets.find((set) => set.name === name);
  if (!found) throw new Error(`rule set ${name} not found`);
  return found;
}

function historyFiles(ctx: Ctx, name: string): string[] {
  const dir = join(ctx.server.dataDir, "rules", ".history");
  return existsSync(dir) ? readdirSync(dir).filter((file) => new RegExp(`^${name}-\\d{8}T`).test(file)).sort() : [];
}

async function dashboardTeams(ctx: Ctx): Promise<Map<number, Set<unknown>>> {
  const issues = asObject((await ctx.anon.get("/api/dashboard")).json).issues as Json[];
  const teams = new Map<number, Set<unknown>>();
  for (const issue of issues) {
    const projectId = Number(issue.project_id);
    teams.set(projectId, (teams.get(projectId) ?? new Set()).add(issue.team));
  }
  return teams;
}

/** Rule edits run in order: each test builds on the state the previous one left. */
export function rulesWrite(ctx: () => Ctx): void {
  let template: Json;
  const draft = (overrides: Json = {}): Json => ({ ...structuredClone(template), team: "Ops Team", project_ids: [101], ...overrides });

  describe("rule create, update, text, import, preview, versions, delete", () => {
    it("starts from the template rule set", async () => {
      template = (await stored(ctx(), "default")).rule;
      expect(template.project_ids).toEqual([]);
    });

    it("creates a rule set named after the team and re-runs the pipeline", async () => {
      const reply = await ctx().admin.post("/api/admin/rules", { rule: draft() });
      expectReply(reply, 200, ruleSaveResponse);
      const body = asObject(reply.json);
      expect(asObject(body.rule_set)).toMatchObject({ name: OPS });
      expect(asObject(asObject(body.rule_set).rule)).toMatchObject({ team: "Ops Team", project_ids: [101] });
      expect(body.job).toMatchObject({ returncode: 0, success: true });

      const { sets, body: listing } = await listRules(ctx());
      expect(listing.source, "first save switches from the template to user rules").toBe("user");
      expect(sets.map((set) => set.name)).toEqual(["default", OPS]);
      expect(listing.default_name).toBe("default");
      expect(sets[1]?.revision).toBe(asObject(body.rule_set).revision);
    });

    it("applies the new rule set to the dashboard", async () => {
      const teams = await dashboardTeams(ctx());
      expect([...(teams.get(101) ?? [])]).toEqual(["Ops Team"]);
      expect([...(teams.get(99) ?? [])]).toEqual(["default"]);
    });

    it("derives a unique name when the team name is taken", async () => {
      const reply = await ctx().admin.post("/api/admin/rules", { rule: draft({ project_ids: [555] }) });
      expectReply(reply, 200, ruleSaveResponse);
      expect(asObject(asObject(reply.json).rule_set).name).toBe("ops-team-2");
      const second = await stored(ctx(), "ops-team-2");
      expectReply(
        await ctx().admin.delete(`/api/admin/rules/ops-team-2?revision=${second.revision}`),
        200,
        obj({ job: adminJob }),
      );
    });

    it("rejects invalid drafts with 422 and a list of problems", async () => {
      const { admin } = ctx();
      const duplicateProject = await admin.post("/api/admin/rules", { rule: draft({ project_ids: [101] }) });
      expectReply(duplicateProject, 422, problemsError);
      expect(asObject(duplicateProject.json).detail).toEqual({
        message: "1 problem needs fixing before these rules can be saved.",
        problems: [{ path: "project_ids", message: "Project 101 is already used by the rule set 'ops-team'." }],
      });

      const badRegex = await admin.post("/api/admin/rules", {
        rule: draft({
          team: "Regex",
          project_ids: [556],
          contexts: { rules: [{ name: "X", labels: ["regex:("], title: [] }], require_assignment: false },
        }),
      });
      expectReply(badRegex, 422, problemsError);
      const problems = (asObject(asObject(badRegex.json).detail).problems as { path: string; message: string }[]);
      expect(problems).toHaveLength(1);
      expect(problems[0]?.path).toBe("contexts.rules.0.labels.0");
      expect(problems[0]?.message).toMatch(/^This advanced pattern is not valid/);

      const duplicateCategory = await admin.post("/api/admin/rules", {
        rule: draft({
          team: "Dup",
          project_ids: [557],
          classification: [
            { name: "type", values: [] },
            { name: "type", values: [] },
          ],
        }),
      });
      expectReply(duplicateCategory, 422, problemsError);
      expect(asObject(asObject(duplicateCategory.json).detail).problems).toEqual([
        { path: "classification.type.name", message: "There is more than one category named 'type'." },
      ]);

      expect((await listRules(ctx())).sets.map((set) => set.name)).toEqual(["default", OPS]);
    });

    it("rejects an update based on a stale revision with 409 and leaves the file alone", async () => {
      const before = await stored(ctx(), OPS);
      const reply = await ctx().admin.put(`/api/admin/rules/${OPS}`, { revision: "stale-revision", rule: draft() });
      expectDetail(reply, 409, CONFLICT);
      expect((await stored(ctx(), OPS)).revision).toBe(before.revision);
      expect(historyFiles(ctx(), OPS)).toEqual([]);
    });

    it("updates with the current revision, snapshots the old file and re-runs the pipeline", async () => {
      const before = await stored(ctx(), OPS);
      const rule = draft({ validation: { ...(template.validation as Json), stale_threshold_days: 7 } });
      const reply = await ctx().admin.put(`/api/admin/rules/${OPS}`, { revision: before.revision, rule });
      expectReply(reply, 200, ruleSaveResponse);
      const saved = asObject(asObject(reply.json).rule_set);
      expect(saved.revision).not.toBe(before.revision);
      expect(asObject(asObject(saved.rule).validation).stale_threshold_days).toBe(7);
      expect(asObject(reply.json).job).toMatchObject({ success: true });
      expect((await stored(ctx(), OPS)).revision).toBe(saved.revision);
      expect(historyFiles(ctx(), OPS), ".history snapshot of the replaced file").toHaveLength(1);
    });

    it("lists versions newest first and restores a version's content", async () => {
      const { admin } = ctx();
      const versions = await admin.get(`/api/admin/rules/${OPS}/versions`);
      expectReply(versions, 200, obj({ versions: arr(ruleVersion) }));
      const list = asObject(versions.json).versions as { id: string; kind: string; saved_at: string | null }[];
      expect(list).toHaveLength(1);
      expect(list[0]?.kind).toBe("history");
      expect(list[0]?.id).toMatch(/^\d{8}T\d{6,12}Z$/);
      expect(Number.isNaN(Date.parse(String(list[0]?.saved_at)))).toBe(false);

      const version = await admin.get(`/api/admin/rules/${OPS}/versions/${list[0]?.id}`);
      expectReply(version, 200);
      expect(Object.keys(asObject(version.json))).toEqual(["rule"]);
      expect(asObject(asObject(asObject(version.json).rule).validation).stale_threshold_days).toBe(30);
    });

    it("offers the shipped template as a version of the rule set of the same name", async () => {
      const { admin } = ctx();
      const versions = (asObject((await admin.get("/api/admin/rules/default/versions")).json).versions as { id: string }[]);
      expect(versions.at(-1)).toEqual({ id: "template", kind: "template", saved_at: null });
      const restored = await admin.get("/api/admin/rules/default/versions/template");
      expectReply(restored, 200);
      expect(asObject(restored.json).rule).toEqual(template);
    });

    it("reports unknown or malformed versions and rule names", async () => {
      const { admin } = ctx();
      expectDetail(await admin.get(`/api/admin/rules/${OPS}/versions/garbage`), 404, "This version does not exist.");
      expectDetail(
        await admin.get(`/api/admin/rules/${OPS}/versions/20250101T000000000000Z`),
        404,
        "This version does not exist.",
      );
      expectDetail(await admin.get("/api/admin/rules/nope/versions"), 404, "Rule set 'nope' does not exist.");
      expectDetail(await admin.get("/api/admin/rules/Bad.Name/versions"), 422, BAD_NAME);
    });

    it("validates updates: unknown name 404, bad name 422, missing revision 422, conflicts 422", async () => {
      const { admin } = ctx();
      expectDetail(await admin.put("/api/admin/rules/nope", { revision: "x", rule: draft() }), 404, "Rule set 'nope' does not exist.");
      expectDetail(await admin.put("/api/admin/rules/Bad", { revision: "x", rule: draft() }), 422, BAD_NAME);
      expectReply(await admin.put(`/api/admin/rules/${OPS}`, { rule: draft() }), 422, validationError);
      const defaultSet = await stored(ctx(), "default");
      const conflict = await admin.put("/api/admin/rules/default", {
        revision: defaultSet.revision,
        rule: { ...defaultSet.rule, project_ids: [101] },
      });
      expectReply(conflict, 422, problemsError);
      expect(asObject(asObject(conflict.json).detail).problems).toEqual([
        { path: "project_ids", message: "Project 101 is already used by the rule set 'ops-team'." },
      ]);
      expect(await stored(ctx(), "default")).toEqual(defaultSet);
    });

    it("serves the stored file text and saves edited text", async () => {
      const { admin, anon } = ctx();
      const current = await stored(ctx(), OPS);
      const text = "# edited by hand\nteam: Ops Team\nproject_ids: [101]\nworkflow:\n  stages: []\n";
      const reply = await admin.put(`/api/admin/rules/${OPS}/text`, { revision: current.revision, text });
      expectReply(reply, 200, ruleSaveResponse);
      expect(asObject(asObject(reply.json).rule_set).revision).not.toBe(current.revision);
      const read = await anon.get(`/api/rules/${OPS}/text`);
      expectReply(read, 200);
      expect(asObject(read.json).text, "comments survive a text save").toBe(text);
      expect(String(asObject(read.json).path)).toMatch(/ops-team\.yaml$/);
      expect((await stored(ctx(), OPS)).revision).toBe(asObject(asObject(reply.json).rule_set).revision);
      expect(historyFiles(ctx(), OPS)).toHaveLength(2);
    });

    it("rejects invalid text: syntax errors, non-mappings, stale revisions", async () => {
      const { admin } = ctx();
      const current = await stored(ctx(), OPS);
      const syntax = await admin.put(`/api/admin/rules/${OPS}/text`, { revision: current.revision, text: "a: [1\n" });
      expect(syntax.status).toBe(422);
      expect(String(asObject(syntax.json).detail)).toMatch(/^YAML syntax error/);
      expectDetail(
        await admin.put(`/api/admin/rules/${OPS}/text`, { revision: current.revision, text: "- a\n" }),
        422,
        "YAML root must be a mapping (key: value pairs), not a list or scalar.",
      );
      expectDetail(
        await admin.put(`/api/admin/rules/${OPS}/text`, { revision: "stale", text: "team: Ops Team\nproject_ids: [101]\n" }),
        409,
        CONFLICT,
      );
      expectDetail(await admin.put("/api/admin/rules/nope/text", { revision: "x", text: "team: x\n" }), 404, "Rule set 'nope' does not exist.");
      expect((await stored(ctx(), OPS)).revision).toBe(current.revision);
    });

    it("imports YAML text as a new rule set and snapshots it when replacing", async () => {
      const { admin } = ctx();
      const created = await admin.post("/api/admin/rules/imported/import", { text: "team: Imported\nproject_ids: [99]\n" });
      expectReply(created, 200, ruleSaveResponse);
      expect(asObject(asObject(created.json).rule_set)).toMatchObject({ name: "imported" });
      expect(historyFiles(ctx(), "imported")).toEqual([]);
      const replaced = await admin.post("/api/admin/rules/imported/import", { text: "team: Imported v2\nproject_ids: [99]\n" });
      expectReply(replaced, 200, ruleSaveResponse);
      expect(asObject(asObject(asObject(replaced.json).rule_set).rule).team).toBe("Imported v2");
      expect(historyFiles(ctx(), "imported")).toHaveLength(1);
      expect((await stored(ctx(), "imported")).rule.team).toBe("Imported v2");
    });

    it("rejects bad imports: name, YAML, conflicting project ids", async () => {
      const { admin } = ctx();
      expectDetail(await admin.post("/api/admin/rules/Imp%20x/import", { text: "team: x\n" }), 422, BAD_NAME);
      const syntax = await admin.post("/api/admin/rules/other/import", { text: "a: [1\n" });
      expect(syntax.status).toBe(422);
      expect(String(asObject(syntax.json).detail)).toMatch(/^YAML syntax error/);
      const conflict = await admin.post("/api/admin/rules/other/import", { text: "team: Other\nproject_ids: [99]\n" });
      expectReply(conflict, 422, problemsError);
      expect(asObject(asObject(conflict.json).detail).problems).toEqual([
        { path: "project_ids", message: "Project 99 is already used by the rule set 'imported'." },
      ]);
      expect((await listRules(ctx())).sets.map((set) => set.name)).toEqual(["default", "imported", OPS]);
    });

    it("previews the impact of an unsaved draft without writing anything", async () => {
      const { admin } = ctx();
      const before = await listRules(ctx());
      const filesBefore = historyFiles(ctx(), OPS);
      const reply = await admin.post(`/api/admin/rules/${OPS}/preview`, { rule: draft() });
      expectReply(reply, 200, rulePreviewResponse);
      const body = asObject(reply.json);
      expect(body.problems).toEqual([]);
      expect(asObject(body.impact)).toMatchObject({ total_issues: 12, project_ids: [101] });
      expect((await listRules(ctx())).sets).toEqual(before.sets);
      expect(historyFiles(ctx(), OPS)).toEqual(filesBefore);
    });

    it("previews problems instead of an impact for an invalid draft", async () => {
      const reply = await ctx().admin.post(`/api/admin/rules/${OPS}/preview`, {
        rule: draft({ contexts: { rules: [{ name: "X", labels: ["regex:("], title: [] }], require_assignment: false } }),
      });
      expectReply(reply, 200, rulePreviewResponse);
      const body = asObject(reply.json);
      expect(body.impact).toBeNull();
      expect((body.problems as { path: string }[]).map((p) => p.path)).toEqual(["contexts.rules.0.labels.0"]);
    });

    it("validates preview requests", async () => {
      const { admin } = ctx();
      expectDetail(await admin.post("/api/admin/rules/nope/preview", { rule: draft() }), 404, "Rule set 'nope' does not exist.");
      expectDetail(await admin.post("/api/admin/rules/Bad/preview", { rule: draft() }), 422, BAD_NAME);
      expectReply(await admin.post(`/api/admin/rules/${OPS}/preview`, {}), 422, validationError);
    });

    it("deletes with the current revision and keeps a history copy", async () => {
      const { admin } = ctx();
      const imported = await stored(ctx(), "imported");
      expectDetail(await admin.delete("/api/admin/rules/imported?revision=stale"), 409, CONFLICT);
      const filesBefore = historyFiles(ctx(), "imported").length;
      const reply = await admin.delete(`/api/admin/rules/imported?revision=${imported.revision}`);
      expectReply(reply, 200, obj({ job: adminJob }));
      expect(asObject(reply.json).job).toMatchObject({ success: true });
      expect((await listRules(ctx())).sets.map((set) => set.name)).toEqual(["default", OPS]);
      expect(historyFiles(ctx(), "imported")).toHaveLength(filesBefore + 1);
    });

    it("validates deletes: missing revision 422, unknown 404, the default rule set 422", async () => {
      const { admin } = ctx();
      expectReply(await admin.delete(`/api/admin/rules/${OPS}`), 422, validationError);
      expectDetail(await admin.delete("/api/admin/rules/nope?revision=x"), 404, "Rule set 'nope' does not exist.");
      const defaultSet = await stored(ctx(), "default");
      expectDetail(
        await admin.delete(`/api/admin/rules/default?revision=${defaultSet.revision}`),
        422,
        "The rule set that applies to all other projects cannot be deleted.",
      );
      expect((await listRules(ctx())).sets.map((set) => set.name)).toEqual(["default", OPS]);
    });

    it("reports a malformed rule file in load_errors and skips only that rule set", async () => {
      const { anon, admin, server } = ctx();
      const dir = join(server.dataDir, "rules");
      await mkdir(dir, { recursive: true });
      const broken = join(dir, "broken.yaml");
      await writeFile(broken, "team: [unterminated\n");
      try {
        const listing = asObject((await anon.get("/api/rules")).json);
        expect(Object.keys(asObject(listing.load_errors))).toEqual(["broken.yaml"]);
        expect(typeof asObject(listing.load_errors)["broken.yaml"]).toBe("string");
        expect((listing.rule_sets as StoredSet[]).map((set) => set.name)).toEqual(["default", OPS]);
        expectReply(await admin.post("/api/admin/run/processor"), 200, adminJob);
        expect((await dashboardTeams(ctx())).get(99)).toEqual(new Set(["default"]));
      } finally {
        await rm(broken, { force: true });
      }
      expect(asObject((await anon.get("/api/rules")).json).load_errors).toEqual({});
    });

    it("serves the text and revision of a malformed file, and a text save fixes it", async () => {
      const { anon, admin, server } = ctx();
      const dir = join(server.dataDir, "rules");
      const broken = join(dir, "broken.yaml");
      await writeFile(broken, "team: [unterminated\n");
      try {
        const read = asObject((await anon.get("/api/rules/broken/text")).json);
        expect(read.text).toBe("team: [unterminated\n");
        expect(read.revision).toMatch(/^[0-9a-f]{64}$/);
        const fixed = await admin.put("/api/admin/rules/broken/text", {
          revision: read.revision,
          text: "project_ids: [777]\nteam: Fixed\n",
        });
        expectReply(fixed, 200, ruleSaveResponse);
        const { sets, body } = await listRules(ctx());
        expect(sets.map((set) => set.name)).toEqual(["broken", "default", OPS]);
        expect(body.load_errors).toEqual({});
      } finally {
        await rm(broken, { force: true });
      }
    });

    it("flags a file that shares a project or a second default as having no effect", async () => {
      const { anon, server } = ctx();
      const dir = join(server.dataDir, "rules");
      const clash = join(dir, "zz-clash.yaml");
      const second = join(dir, "zz-second.yaml");
      await writeFile(clash, "project_ids: [101]\nteam: Clash\n");
      await writeFile(second, "team: Second\n");
      try {
        const { sets, body } = await listRules(ctx());
        expect(sets.map((set) => set.name)).toEqual(["default", OPS, "zz-clash", "zz-second"]);
        const errors = asObject(body.load_errors);
        expect(Object.keys(errors)).toEqual(["zz-clash.yaml", "zz-second.yaml"]);
        expect(errors["zz-clash.yaml"]).toBe(
          "Project 101 is claimed by both 'ops-team.yaml' and 'zz-clash.yaml'. " +
            "'zz-clash.yaml' has no effect until the conflict is resolved.",
        );
        expect(errors["zz-second.yaml"]).toBe(
          "'zz-second.yaml' applies to all other projects, like 'default.yaml', which comes first. " +
            "'zz-second.yaml' has no effect until it lists project ids or 'default.yaml' does.",
        );
      } finally {
        await rm(clash, { force: true });
        await rm(second, { force: true });
      }
      expect(asObject((await anon.get("/api/rules")).json).load_errors).toEqual({});
    });

    it("reports a project dropped by its rules in processing_errors", async () => {
      const { anon, admin, server } = ctx();
      const failing = join(server.dataDir, "rules", "failing.yaml");
      expect(asObject((await anon.get("/api/dashboard")).json).processing_errors).toEqual([]);
      await writeFile(
        failing,
        "project_ids: [99]\nteam: Platform\nclassification:\n  priority:\n    P1:\n      labels: [priority::1]\n" +
          "validation:\n  required_labels:\n    Bug: [contains:x]\n",
      );
      try {
        expectReply(await admin.post("/api/admin/run/processor"), 200, adminJob);
        const payload = asObject((await anon.get("/api/dashboard")).json);
        expect(payload.processing_errors).toEqual([
          {
            project_id: 99,
            message:
              "The rules of team 'Platform' could not be applied: " +
              "required_labels needs a type classification, but the rule set defines none.",
          },
        ]);
        expect((await dashboardTeams(ctx())).has(99)).toBe(false);
      } finally {
        await rm(failing, { force: true });
      }
      expectReply(await admin.post("/api/admin/run/processor"), 200, adminJob);
      expect(asObject((await anon.get("/api/dashboard")).json).processing_errors).toEqual([]);
    });
  });
}
