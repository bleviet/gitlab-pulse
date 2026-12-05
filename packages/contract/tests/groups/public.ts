import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { asObject, expectDetail, expectJson, expectReply } from "../../src/context.js";
import type { Ctx } from "../../src/context.js";
import { REPO_ROOT } from "../../src/servers.js";
import { rawRequest } from "../../src/http.js";
import {
  dashboardPayload,
  healthShape,
  ruleSetsResponse,
  syncSchedulerStatus,
} from "../../src/shapes.js";

type Issue = Record<string, unknown>;

function dashboardIssues(body: unknown): Issue[] {
  return asObject(body).issues as Issue[];
}

function findIssue(issues: Issue[], projectId: number, iid: number): Issue {
  const found = issues.find((issue) => issue.project_id === projectId && issue.iid === iid);
  if (!found) throw new Error(`issue ${projectId}#${iid} not in dashboard payload`);
  return found;
}

export function healthAndStatus(ctx: () => Ctx): void {
  describe("GET /api/health", () => {
    it("returns status ok; extra fields are additive only", async () => {
      const reply = await ctx().anon.get("/api/health");
      expectReply(reply, 200, healthShape);
      expectJson(reply);
      const body = asObject(reply.json);
      for (const key of ["version", "api_version"]) {
        if (key in body) expect(typeof body[key], key).toBe("string");
      }
    });
  });

  describe("GET /api/sync/status", () => {
    it("reports the scheduler as disabled when SYNC_INTERVAL_MINUTES is unset", async () => {
      const reply = await ctx().anon.get("/api/sync/status");
      expectReply(reply, 200, syncSchedulerStatus);
      expect(reply.json).toMatchObject({
        enabled: false,
        interval_minutes: 0,
        full_sync_interval_hours: null,
        running: false,
        last_started_at: null,
        last_finished_at: null,
        last_success: null,
        next_run_at: null,
      });
    });
  });
}

export function dashboard(ctx: () => Ctx): void {
  describe("GET /api/dashboard", () => {
    it("returns the DashboardPayload schema", async () => {
      const reply = await ctx().anon.get("/api/dashboard");
      expectReply(reply, 200, dashboardPayload);
      expectJson(reply);
    });

    it("serves only tracked projects, 26 issues from projects 99 and 101", async () => {
      const issues = dashboardIssues((await ctx().anon.get("/api/dashboard")).json);
      expect(issues).toHaveLength(26);
      expect(new Set(issues.map((issue) => issue.project_id))).toEqual(new Set([99, 101]));
      expect(new Set(issues.map((issue) => issue.id)).size).toBe(26);
    });

    it("lists the open merge requests of the tracked projects, newest update first, with the issues they relate to", async () => {
      const { merge_requests } = (await ctx().anon.get("/api/dashboard")).json as {
        merge_requests: { id: number; iid: number; project_id: number; reference: string; draft: boolean; author: string | null; assignees: string[]; reviewers: string[]; issue_ids: number[] }[];
      };
      expect(merge_requests.map((m) => [m.id, m.iid, m.project_id, m.reference, m.draft])).toEqual([
        [9917, 17, 99, "acme/web!17", false],
        [9916, 16, 99, "acme/web!16", false],
        [9915, 15, 99, "acme/web!15", true],
      ]);
      expect(merge_requests.map((m) => [m.author, m.assignees, m.reviewers])).toEqual([
        ["carol", [], ["alice", "bob"]],
        ["carol", ["alice"], []],
        ["bob", ["alice"], []],
      ]);
      expect(merge_requests.map((m) => m.issue_ids)).toEqual([[], [99002], [99002, 99004]]);
    });

    it("includes confidential issues collected with the server token (cutover checklist)", async () => {
      const issues = dashboardIssues((await ctx().anon.get("/api/dashboard")).json);
      expect(findIssue(issues, 99, 9).title).toBe("Confidential: security audit");
    });

    it("keeps hierarchy from the GraphQL work item query", async () => {
      const issues = dashboardIssues((await ctx().anon.get("/api/dashboard")).json);
      expect(findIssue(issues, 99, 1)).toMatchObject({ work_item_type: "Issue", parent_id: null, child_ids: [2, 3, 4] });
      expect(findIssue(issues, 99, 2)).toMatchObject({ work_item_type: "Task", parent_id: 1, child_ids: [] });
      expect(findIssue(issues, 101, 3)).toMatchObject({ work_item_type: "Task", parent_id: 1 });
    });

    it("enriches and classifies with the default rule set", async () => {
      const issues = dashboardIssues((await ctx().anon.get("/api/dashboard")).json);
      expect(findIssue(issues, 99, 2)).toMatchObject({
        state: "opened",
        assignee: "bob",
        issue_type: "Bug",
        impact: "High",
        priority: "P1",
        stage: "Implementation",
        stage_type: "active",
        team: "default",
        milestone: "v1.0",
        milestone_id: 5001,
        contexts: ["project::A"],
        age_days: 40,
        days_in_stage: 24,
        is_stale: false,
      });
      expect(findIssue(issues, 99, 5)).toMatchObject({
        state: "closed",
        stage: "Done",
        cycle_time: 42,
        issue_type: "Bug",
        impact: "Critical",
      });
      expect(findIssue(issues, 99, 7)).toMatchObject({ age_days: 120, is_stale: true, assignee: "Unassigned" });
      expect(findIssue(issues, 99, 8)).toMatchObject({ issue_type: null, priority: "Unset", contexts: [] });
    });

    it("reports label colours and stage metadata", async () => {
      const body = asObject((await ctx().anon.get("/api/dashboard")).json);
      expect(asObject(body.label_styles).frontend).toEqual({ color: "#ecf0f1", text_color: "#333333" });
      expect(asObject(body.label_styles).backend).toEqual({ color: "#444444", text_color: "#FFFFFF" });
      const stages = body.stages as { name: string; type: string }[];
      expect(stages.map((stage) => stage.name)).toEqual([
        "Architecture",
        "Implementation",
        "Review",
        "Testing",
        "Done",
      ]);
      expect(asObject(body.filter_options)).toMatchObject({
        teams: ["default"],
        contexts: ["project::A", "project::B"],
        milestones: ["Sprint 12", "v0.9", "v1.0"],
      });
    });

    it("reports per-project sync state", async () => {
      const { mock, anon } = ctx();
      const body = asObject((await anon.get("/api/dashboard")).json);
      const sync = asObject(body.sync_status);
      expect(sync.status).toBe("2 projects");
      const projects = (sync.projects as Issue[]).sort((a, b) => Number(a.project_id) - Number(b.project_id));
      expect(projects.map((p) => [p.project_id, p.issue_count, p.last_error])).toEqual([
        [99, 14, null],
        [101, 12, null],
      ]);
      for (const project of projects) {
        const newest = Math.max(
          ...mock.project(Number(project.project_id)).issues.map((issue) => Date.parse(issue.updatedAt)),
        );
        expect(Date.parse(String(project.last_updated_at)), `cursor of ${String(project.project_id)}`).toBe(newest);
        expect(Number.isNaN(Date.parse(String(project.last_sync_at)))).toBe(false);
      }
    });

    it("caches the payload until the cache is cleared", async () => {
      const { anon, admin } = ctx();
      const first = asObject((await anon.get("/api/dashboard")).json).generated_at;
      const second = asObject((await anon.get("/api/dashboard")).json).generated_at;
      expect(second).toBe(first);
      expectReply(await admin.post("/api/admin/clear-cache"), 200);
      await new Promise((resolve) => setTimeout(resolve, 20));
      const third = asObject((await anon.get("/api/dashboard")).json).generated_at;
      expect(third).not.toBe(first);
    });
  });
}

export function dashboardSearch(ctx: () => Ctx): void {
  describe("GET /api/dashboard/search", () => {
    it("finds issues by description text with a marked snippet, without a token", async () => {
      const reply = await ctx().anon.get("/api/dashboard/search?q=CHECKOUT");
      expectReply(reply, 200);
      expectJson(reply);
      const hits = asObject(reply.json).hits as { id: number; snippet: string }[];
      const epic = findIssue(dashboardIssues((await ctx().anon.get("/api/dashboard")).json), 99, 1);
      expect(hits.map((hit) => hit.id)).toContain(epic.id);
      expect(hits.find((hit) => hit.id === epic.id)?.snippet).toContain("\u0002checkout\u0003");
    });

    it("answers the ranked ids without snippets for snippets=false", async () => {
      const { anon } = ctx();
      const epic = findIssue(dashboardIssues((await anon.get("/api/dashboard")).json), 99, 1);
      const reply = await anon.get("/api/dashboard/search?q=CHECKOUT&snippets=false");
      expectReply(reply, 200);
      expectJson(reply);
      const hits = asObject(reply.json).hits as { id: number }[];
      expect(hits.map((hit) => hit.id)).toContain(epic.id);
      expect(hits.every((hit) => Object.keys(hit).join() === "id")).toBe(true);
      expect(asObject((await anon.get("/api/dashboard/search?q=ab&snippets=false")).json)).toEqual({ hits: [] });
    });

    it("answers an empty list for terms the index cannot match", async () => {
      for (const q of ["ab", "~checkout", "zzzznotthere"]) {
        const reply = await ctx().anon.get(`/api/dashboard/search?q=${encodeURIComponent(q)}`);
        expectReply(reply, 200);
        expect(asObject(reply.json)).toEqual({ hits: [] });
      }
    });

    it("rejects a missing, blank or oversized q with 422", async () => {
      const { anon } = ctx();
      for (const path of ["/api/dashboard/search", "/api/dashboard/search?q=", `/api/dashboard/search?q=${"x".repeat(501)}`]) {
        expectReply(await anon.get(path), 422);
      }
    });
  });
}

export function dashboardSearchSnippets(ctx: () => Ctx): void {
  describe("GET /api/dashboard/search/snippets", () => {
    it("answers the marked snippets of the requested ids that match, in request order", async () => {
      const { anon } = ctx();
      const epic = findIssue(dashboardIssues((await anon.get("/api/dashboard")).json), 99, 1);
      const reply = await anon.get(`/api/dashboard/search/snippets?q=CHECKOUT&ids=987654321,${epic.id},${epic.id}`);
      expectReply(reply, 200);
      expectJson(reply);
      const snippets = asObject(reply.json).snippets as { id: number; snippet: string }[];
      expect(snippets.map((item) => item.id)).toEqual([epic.id]);
      expect(snippets[0]?.snippet).toContain("\u0002checkout\u0003");
    });

    it("rejects a missing or blank q and a missing, empty, non-id or oversized ids with 422", async () => {
      const { anon } = ctx();
      const tooMany = Array.from({ length: 201 }, (_, i) => i + 1).join(",");
      for (const path of [
        "/api/dashboard/search/snippets?ids=1",
        "/api/dashboard/search/snippets?q=%20&ids=1",
        "/api/dashboard/search/snippets?q=checkout",
        "/api/dashboard/search/snippets?q=checkout&ids=",
        "/api/dashboard/search/snippets?q=checkout&ids=0",
        "/api/dashboard/search/snippets?q=checkout&ids=1,a",
        `/api/dashboard/search/snippets?q=checkout&ids=${tooMany}`,
      ]) {
        expectReply(await anon.get(path), 422);
      }
    });
  });
}

export function rulesRead(ctx: () => Ctx): void {
  const templatePath = join(REPO_ROOT, "packages", "core", "templates", "rules", "default.yaml");

  describe("GET /api/rules and /api/rules/{name}/text", () => {
    it("lists the shipped template as the only rule set before any save", async () => {
      const reply = await ctx().anon.get("/api/rules");
      expectReply(reply, 200, ruleSetsResponse);
      const body = asObject(reply.json);
      expect(body.source).toBe("template");
      expect(body.default_name).toBe("default");
      expect(body.load_errors).toEqual({});
      const sets = body.rule_sets as { name: string; revision: string; rule: Issue }[];
      expect(sets.map((set) => set.name)).toEqual(["default"]);
      expect(sets[0]?.rule).toMatchObject({ project_ids: [], team: "default" });
      expect(sets[0]?.revision).toBeTruthy();
    });

    it("keeps classification order and resolves palette defaults", async () => {
      const body = asObject((await ctx().anon.get("/api/rules")).json);
      const rule = (body.rule_sets as { rule: { classification: { name: string; values: { name: string }[] }[] } }[])[0]
        ?.rule;
      expect(rule?.classification.map((category) => category.name)).toEqual(["type", "impact", "priority"]);
      expect(rule?.classification[0]?.values.map((value) => value.name)).toEqual(["Bug", "Feature", "Task", "Epic"]);
      const defaults = asObject(body.palette_defaults);
      for (const mode of ["light", "dark"]) {
        expect(Object.keys(asObject(defaults[mode]))).toEqual(expect.arrayContaining(["bug", "critical", "p1"]));
      }
    });

    it("returns the rule file text as stored", async () => {
      const reply = await ctx().anon.get("/api/rules/default/text");
      expectReply(reply, 200);
      const body = asObject(reply.json);
      expect(typeof body.path).toBe("string");
      expect(String(body.path)).toMatch(/default\.yaml$/);
      expect(body.text).toBe(readFileSync(templatePath, "utf8"));
      expect(Object.keys(body).sort()).toEqual(["path", "revision", "text"]);
      const listed = asObject((await ctx().anon.get("/api/rules")).json).rule_sets as { revision: string }[];
      expect(body.revision).toBe(listed[0]?.revision);
    });

    it("uses a content hash as revision", async () => {
      const first = asObject((await ctx().anon.get("/api/rules")).json);
      const second = asObject((await ctx().anon.get("/api/rules")).json);
      const rev = (body: Record<string, unknown>): unknown => (body.rule_sets as { revision: unknown }[])[0]?.revision;
      expect(rev(first)).toBe(rev(second));
      expect(String(rev(first))).toMatch(/^[0-9a-f]{16,}$/);
      const bytes = readFileSync(templatePath);
      expect(rev(first), "sha256 of the file bytes (revisions are portable between servers)").toBe(
        createHash("sha256").update(bytes).digest("hex"),
      );
    });

    it("rejects unsafe names with 422 and unknown names with 404", async () => {
      const { anon } = ctx();
      expectDetail(
        await anon.get("/api/rules/Bad.Name/text"),
        422,
        "Rule set names may only use lowercase letters, digits, '-' and '_'.",
      );
      expectDetail(await anon.get("/api/rules/nope/text"), 404, "Rule set 'nope' does not exist.");
    });
  });
}

export function spaAndFallback(ctx: () => Ctx): void {
  describe("GET / and GET /{path}", () => {
    it("serves index.html at / with no-cache", async () => {
      const reply = await ctx().anon.get("/");
      expect(reply.status).toBe(200);
      expect(reply.headers.get("content-type")).toMatch(/^text\/html/);
      expect(reply.headers.get("cache-control")).toBe("no-cache");
      expect(reply.text).toContain("Insights for GitLab contract UI");
    });

    it("falls back to index.html for client-side routes", async () => {
      const reply = await ctx().anon.get("/some/deep/route?view=issues&f_team=a");
      expect(reply.status).toBe(200);
      expect(reply.headers.get("content-type")).toMatch(/^text\/html/);
      expect(reply.text).toContain("Insights for GitLab contract UI");
    });

    it("serves static assets with their content types", async () => {
      const { anon } = ctx();
      const js = await anon.get("/assets/app.js");
      expect(js.status).toBe(200);
      expect(js.headers.get("content-type")).toMatch(/javascript/);
      expect(js.text).toContain("contract ui bundle");
      const css = await anon.get("/assets/app.css");
      expect(css.status).toBe(200);
      expect(css.headers.get("content-type")).toMatch(/^text\/css/);
      const font = await anon.get("/static/font.woff2");
      expect(font.status).toBe(200);
      expect([...font.bytes.subarray(0, 4)]).toEqual([0x77, 0x4f, 0x46, 0x32]);
    });

    it("serves favicon.ico as image/x-icon", async () => {
      const reply = await ctx().anon.get("/favicon.ico");
      expect(reply.status).toBe(200);
      expect(reply.headers.get("content-type")).toBe("image/x-icon");
    });

    it("compresses large static responses when the client accepts gzip", async () => {
      const reply = await rawRequest(ctx().server.baseUrl, "GET", "/assets/app.js", { "Accept-Encoding": "gzip" });
      expect(reply.status).toBe(200);
      expect(reply.headers.get("content-encoding")).toBe("gzip");
    });

    const MISSING_FILES = ["/assets/missing.js", "/static/missing.woff2", "/logo.png", "/missing.css"];

    it("returns 404, not the SPA, for missing assets and file-like paths", async () => {
      for (const path of MISSING_FILES) {
        const reply = await ctx().anon.get(path);
        expect(reply.status, path).toBe(404);
        expect(reply.headers.get("content-type") ?? "", path).not.toMatch(/^text\/html/);
      }
    });

    it("answers missing assets with a JSON {detail} body", async () => {
      for (const path of MISSING_FILES) {
        const reply = await ctx().anon.get(path);
        expectJson(reply);
        expect(typeof asObject(reply.json).detail, path).toBe("string");
      }
    });

    it("returns 404 JSON for unknown /api paths", async () => {
      const { anon } = ctx();
      for (const path of ["/api/nothing", "/api/gitlab/nothing", "/api/admin/nothing", "/api/dashboard/extra"]) {
        expectDetail(await anon.get(path), 404, "API endpoint not found");
      }
      expectDetail(await anon.get("/api"), 404, "API endpoint not found");
    });

    const TRAVERSAL = ["/..%2f..%2fpackage.json", "/%2e%2e/%2e%2e/etc/passwd", "/..%2f..%2f..%2f..%2fetc%2fpasswd"];

    it.each(TRAVERSAL)("never serves files outside the UI directory: %s", async (path) => {
      const reply = await rawRequest(ctx().server.baseUrl, "GET", path);
      expect(reply.text).not.toContain("root:");
      expect(reply.text).not.toContain("insights-for-gitlab-workspace");
    });

    // URL normalization turns `/%2e%2e/%2e%2e/etc/passwd` into an SPA route (index.html, 200); the
    // other encoded traversal paths are unknown files and answer 404.
    it.each([
      ["/%2e%2e/%2e%2e/etc/passwd", 200],
      ["/..%2f..%2fpackage.json", 404],
      ["/..%2f..%2f..%2f..%2fetc%2fpasswd", 404],
    ])("answers the traversal path %s with %i", async (path, status) => {
      const reply = await rawRequest(ctx().server.baseUrl, "GET", path);
      expect(reply.status).toBe(status);
      if (status === 200) expect(reply.headers.get("content-type")).toMatch(/^text\/html/);
    });
  });
}
