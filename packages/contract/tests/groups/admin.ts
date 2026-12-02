import { describe, expect, it } from "vitest";

import { ApiClient } from "../../src/http.js";
import { asObject, expectDetail, expectJson, expectReply } from "../../src/context.js";
import type { Ctx } from "../../src/context.js";
import { ADMIN_PASSWORD } from "../../src/servers.js";
import { adminJob, adminStatus, validationError } from "../../src/shapes.js";

const ADMIN_REQUIRED = "Admin authentication required.";

export function adminAuth(ctx: () => Ctx): void {
  const fresh = (): ApiClient => new ApiClient(ctx().server.baseUrl);

  describe("GET /api/admin/status, POST /api/admin/login, POST /api/admin/logout", () => {
    it("reports unauthenticated without a session", async () => {
      const reply = await fresh().get("/api/admin/status");
      expectReply(reply, 200, adminStatus);
      expect(reply.json).toEqual({ authenticated: false });
    });

    it("rejects a wrong password with 401 and sets no cookie", async () => {
      for (const password of ["wrong", "admin", ""]) {
        const client = fresh();
        const reply = await client.login(password);
        expectDetail(reply, 401, "Invalid admin password.");
        expect(reply.headers.get("set-cookie"), password).toBeNull();
        expect(client.cookieNames).toEqual([]);
      }
    });

    it("rejects a malformed login body with a 422 validation error", async () => {
      const missing = await fresh().post("/api/admin/login", {});
      expectReply(missing, 422, validationError);
      expect(JSON.stringify(asObject(missing.json).detail)).toContain("password");
      const notJson = await fresh().request("POST", "/api/admin/login", {
        body: "not json",
        headers: { "Content-Type": "application/json" },
      });
      expect(notJson.status).toBe(422);
    });

    it("logs in with the configured password and sets an http-only session cookie", async () => {
      const client = fresh();
      const reply = await client.login(ADMIN_PASSWORD);
      expectReply(reply, 200, adminStatus);
      expect(reply.json).toEqual({ authenticated: true });
      const cookie = reply.headers.getSetCookie().find((line) => line.startsWith("insights_admin_session="));
      expect(cookie, "Set-Cookie: insights_admin_session").toBeDefined();
      expect(cookie).toMatch(/;\s*HttpOnly/i);
      expect(cookie).toMatch(/;\s*Path=\//i);
      expect(cookie).toMatch(/;\s*SameSite=lax/i);
      expect(cookie?.split(";")[0]?.split("=")[1]?.length ?? 0).toBeGreaterThanOrEqual(16);
      const status = await client.get("/api/admin/status");
      expect(status.json).toEqual({ authenticated: true });
    });

    it("issues independent sessions", async () => {
      const first = fresh();
      const second = fresh();
      await first.login(ADMIN_PASSWORD);
      await second.login(ADMIN_PASSWORD);
      expect(first.cookieHeader).not.toBe(second.cookieHeader);
      expectReply(await first.post("/api/admin/logout"), 200, adminStatus);
      expect((await first.get("/api/admin/status")).json).toEqual({ authenticated: false });
      expect((await second.get("/api/admin/status")).json).toEqual({ authenticated: true });
    });

    it("ignores a forged session cookie", async () => {
      const client = fresh();
      const headers = { Cookie: "insights_admin_session=forged-session-token" };
      expect((await client.get("/api/admin/status", { headers })).json).toEqual({ authenticated: false });
      expectDetail(await client.post("/api/admin/clear-cache", undefined, { headers }), 401, ADMIN_REQUIRED);
    });

    it("logout clears the cookie and revokes the token server-side", async () => {
      const client = fresh();
      await client.login(ADMIN_PASSWORD);
      const stolen = client.cookieHeader;
      const reply = await client.post("/api/admin/logout");
      expectReply(reply, 200, adminStatus);
      expect(reply.json).toEqual({ authenticated: false });
      const cleared = reply.headers.getSetCookie().find((line) => line.startsWith("insights_admin_session="));
      expect(cleared, "logout sets an expiring cookie").toBeDefined();
      expect(cleared).toMatch(/Max-Age=0|expires=/i);
      expect(client.cookieNames).toEqual([]);
      const replay = await fresh().post("/api/admin/clear-cache", undefined, { headers: { Cookie: stolen } });
      expectDetail(replay, 401, ADMIN_REQUIRED);
    });

    it("logout without a session still succeeds", async () => {
      const reply = await fresh().post("/api/admin/logout");
      expectReply(reply, 200, adminStatus);
      expect(reply.json).toEqual({ authenticated: false });
    });
  });

  describe("admin-only endpoints reject requests without a session", () => {
    const rule = {
      project_ids: [],
      team: "t",
      classification: [],
      contexts: { rules: [], require_assignment: false },
      workflow: { stages: [] },
      validation: { required_labels: {}, required_fields: {}, stale_threshold_days: 30, max_cycle_time_days: 90 },
      colors: {},
    };
    const cases: [string, string, unknown][] = [
      ["POST", "/api/admin/run/collector", undefined],
      ["POST", "/api/admin/run/processor", undefined],
      ["POST", "/api/admin/clear-cache", undefined],
      ["POST", "/api/admin/rules", { rule }],
      ["PUT", "/api/admin/rules/default", { revision: "x", rule }],
      ["PUT", "/api/admin/rules/default/text", { revision: "x", text: "team: x\n" }],
      ["POST", "/api/admin/rules/default/import", { text: "team: x\n" }],
      ["POST", "/api/admin/rules/default/preview", { rule }],
      ["DELETE", "/api/admin/rules/default?revision=x", undefined],
      ["GET", "/api/admin/rules/default/versions", undefined],
      ["GET", "/api/admin/rules/default/versions/template", undefined],
    ];
    it.each(cases)("%s %s", async (method, path, body) => {
      const reply = await fresh().request(method, path, body === undefined ? {} : { json: body });
      expectDetail(reply, 401, ADMIN_REQUIRED);
    });
  });
}

export function adminPipeline(ctx: () => Ctx): void {
  describe("POST /api/admin/run/collector and run/processor", () => {
    it("run/collector returns an AdminJobResponse and succeeds", async () => {
      const reply = await ctx().admin.post("/api/admin/run/collector");
      expectReply(reply, 200, adminJob);
      expectJson(reply);
      expect(reply.json).toMatchObject({ returncode: 0, success: true });
      expect(String(asObject(reply.json).step).length).toBeGreaterThan(0);
    });

    it("run/processor returns an AdminJobResponse without contacting GitLab", async () => {
      const { admin, mock } = ctx();
      const before = mock.requests.length;
      const reply = await admin.post("/api/admin/run/processor");
      expectReply(reply, 200, adminJob);
      expect(reply.json).toMatchObject({ returncode: 0, success: true });
      expect(mock.requests.length - before, "requests to GitLab during run/processor").toBe(0);
    });

    it("keeps the dashboard unchanged when nothing changed in GitLab", async () => {
      const { admin, anon } = ctx();
      const issuesOf = async (): Promise<unknown> => asObject((await anon.get("/api/dashboard")).json).issues;
      const before = await issuesOf();
      expectReply(await admin.post("/api/admin/run/collector"), 200, adminJob);
      expect(await issuesOf()).toEqual(before);
    });

    it("clear-cache returns {ok: true}", async () => {
      const reply = await ctx().admin.post("/api/admin/clear-cache");
      expectReply(reply, 200);
      expect(reply.json).toEqual({ ok: true });
    });
  });
}
