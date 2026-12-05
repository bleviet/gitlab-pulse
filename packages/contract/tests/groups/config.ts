import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { startContext, stopContext, asObject, expectDetail, expectReply } from "../../src/context.js";
import type { Ctx } from "../../src/context.js";
import { DEFAULT_USER_TOKEN, USER_TOKEN } from "../../src/dataset.js";
import {
  adminJob,
  dashboardPayload,
  gitlabAccount,
  issueDetail,
  syncSchedulerStatus,
} from "../../src/shapes.js";

const TOKEN = "X-GitLab-Token";

/** Starts one extra server for a group of tests and stops it afterwards. */
function withInstance(options: Parameters<typeof startContext>[0]): () => Ctx {
  let ctx: Ctx | undefined;
  beforeAll(async () => {
    ctx = await startContext(options);
  });
  afterAll(async () => {
    await stopContext(ctx);
  });
  return () => {
    if (!ctx) throw new Error("instance did not start");
    return ctx;
  };
}

async function waitFor<T>(read: () => Promise<T>, done: (value: T) => boolean, timeoutMs = 60_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await read();
    if (done(value) || Date.now() > deadline) return value;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
}

export function configuration(): void {
  describe("GITLAB_DEFAULT_USER_TOKEN", () => {
    const get = withInstance({ sync: false, defaultUserToken: DEFAULT_USER_TOKEN });

    it("stands in for the user's token on reads, so GET /user needs no header", async () => {
      const reply = await get().anon.get("/api/gitlab/user");
      expectReply(reply, 200, gitlabAccount);
      expect(asObject(reply.json).username).toBe("svc-user");
      expect(asObject(reply.json).scopes).toEqual(["api"]);
    });

    it("lets an explicit X-GitLab-Token header win", async () => {
      const reply = await get().anon.get("/api/gitlab/user", { headers: { [TOKEN]: USER_TOKEN } });
      expect(asObject(reply.json).username).toBe("alice");
    });

    it("treats it as a user token for issue details: internal notes, confidential issues, any project", async () => {
      const { anon, mock } = get();
      const since = mock.requests.length;
      const detail = await anon.get("/api/gitlab/projects/99/issues/2");
      expectReply(detail, 200, issueDetail);
      expect(asObject(detail.json).server_write_enabled).toBe(true);
      expect((asObject(detail.json).notes as unknown[]).length).toBe(3);
      expectReply(await anon.get("/api/gitlab/projects/99/issues/9"), 200, issueDetail);
      expectReply(await anon.get("/api/gitlab/projects/103/issues/1"), 200, issueDetail);
      const tokens = new Set(mock.requests.slice(since).filter((r) => r.path === "/api/graphql").map((r) => r.token));
      expect(tokens).toEqual(new Set([DEFAULT_USER_TOKEN]));
    });

    it("is not used for the user and the to-dos: a shared account's to-dos are private, so the header token is required", async () => {
      const { anon, mock } = get();
      const since = mock.requests.length;
      for (const route of ["/api/gitlab/me", "/api/gitlab/todos"]) {
        expectDetail(await anon.get(route), 401, "A personal GitLab access token is required for this action.");
      }
      expectDetail(
        await anon.post("/api/gitlab/todos/701/done"),
        401,
        "A personal GitLab access token is required for this action.",
      );
      expect(mock.requests.length).toBe(since);
      const own = await anon.get("/api/gitlab/me", { headers: { [TOKEN]: USER_TOKEN } });
      expect(asObject(own.json).username).toBe("alice");
    });

    it("enables writes without a header and flags server_write_enabled", async () => {
      const { anon, mock } = get();
      const note = await anon.post("/api/gitlab/projects/99/issues/4/notes", { body: "from the default token" });
      expectReply(note, 200, issueDetail);
      expect(note.json).toMatchObject({ server_write_enabled: true });
      expect(mock.issue(99, 4).notes.at(-1)).toMatchObject({ authorUsername: "svc-user" });
      const labels = await anon.put("/api/gitlab/projects/99/issues/4/labels", { add: ["frontend"] });
      expectReply(labels, 200, issueDetail);
      expect(labels.json).toMatchObject({ server_write_enabled: true });
    });
  });

  describe("without GITLAB_TOKEN", () => {
    const get = withInstance({ sync: false, gitlabToken: "" });

    it("answers 401 'No GitLab token available.' for reads without a user token", async () => {
      const { anon } = get();
      expectDetail(await anon.get("/api/gitlab/projects/99/issues/2"), 401, "No GitLab token available.");
      expectDetail(await anon.get("/api/gitlab/projects/99/labels"), 401, "No GitLab token available.");
    });

    it("still serves reads that bring a user token", async () => {
      const reply = await get().anon.get("/api/gitlab/projects/99/issues/2", { headers: { [TOKEN]: USER_TOKEN } });
      expectReply(reply, 200, issueDetail);
    });
  });

  describe("PROJECT_IDS", () => {
    it("errors from run/collector when it is unset and nothing was synced before", async () => {
      const ctx = await startContext({ sync: false, projectIds: "" });
      try {
        const reply = await ctx.admin.post("/api/admin/run/collector");
        expectReply(reply, 200, adminJob);
        expect(asObject(reply.json).success).toBe(false);
        const dashboard = await ctx.anon.get("/api/dashboard");
        expectReply(dashboard, 200, dashboardPayload);
        expect(asObject(dashboard.json).issues).toEqual([]);
      } finally {
        await stopContext(ctx);
      }
    });

    it("falls back to previously synced projects when it is unset", async () => {
      const ctx = await startContext({ projectIds: "99" });
      let restarted: Awaited<ReturnType<Ctx["server"]["restart"]>> | undefined;
      try {
        const count = async (client: Ctx["anon"]): Promise<number> =>
          (asObject((await client.get("/api/dashboard")).json).issues as unknown[]).length;
        expect(await count(ctx.anon)).toBe(14);
        restarted = await ctx.server.restart({ projectIds: "" });
        await restarted.login();
        ctx.mock.clearRequests();
        const collector = await restarted.client.post("/api/admin/run/collector");
        expectReply(collector, 200, adminJob);
        expect(asObject(collector.json).success).toBe(true);
        const contacted = ctx.mock.requests.some(
          (r) => r.path.startsWith("/api/v4/projects/99") || JSON.stringify(r.body).includes("acme/web"),
        );
        expect(contacted, "the collector asked GitLab about project 99").toBe(true);
        expect(await count(restarted.client)).toBe(14);
      } finally {
        await restarted?.stop();
        await stopContext(ctx);
      }
    });

    it("skips a failing project and records its error without failing the others", async () => {
      const ctx = await startContext({ sync: false, projectIds: "99,104,999,101" });
      try {
        await ctx.server.login();
        const collector = await ctx.server.client.post("/api/admin/run/collector");
        expectReply(collector, 200, adminJob);
        expect(asObject(collector.json).success, "one failing project does not fail the job").toBe(true);
        const body = asObject((await ctx.anon.get("/api/dashboard")).json);
        expect((body.issues as unknown[]).length).toBe(26);
        const projects = new Map(
          (asObject(body.sync_status).projects as { project_id: number; last_error: string | null }[]).map((p) => [
            p.project_id,
            p.last_error,
          ]),
        );
        expect(projects.get(99)).toBeNull();
        expect(projects.get(101)).toBeNull();
        for (const failing of [104, 999]) {
          expect(typeof projects.get(failing), `last_error of project ${failing}`).toBe("string");
          expect(String(projects.get(failing)).length).toBeGreaterThan(0);
        }
      } finally {
        await stopContext(ctx);
      }
    });
  });

  describe("SYNC_INTERVAL_MINUTES and FULL_SYNC_INTERVAL_HOURS", () => {
    it("enables the scheduler, which syncs on its own and reports its state", async () => {
      const ctx = await startContext({ sync: false, syncIntervalMinutes: "600", fullSyncIntervalHours: "12" });
      try {
        const first = await ctx.anon.get("/api/sync/status");
        expectReply(first, 200, syncSchedulerStatus);
        expect(first.json).toMatchObject({ enabled: true, interval_minutes: 600, full_sync_interval_hours: 12 });
        const finished = await waitFor(
          async () => asObject((await ctx.anon.get("/api/sync/status")).json),
          (status) => status.last_success === true,
        );
        expect(finished).toMatchObject({ enabled: true, running: false, last_success: true });
        expect(Number.isNaN(Date.parse(String(finished.last_started_at)))).toBe(false);
        expect(Number.isNaN(Date.parse(String(finished.last_finished_at)))).toBe(false);
        expect(Number.isNaN(Date.parse(String(finished.next_run_at)))).toBe(false);
        const issues = asObject((await ctx.anon.get("/api/dashboard")).json).issues as unknown[];
        expect(issues).toHaveLength(26);
      } finally {
        await stopContext(ctx);
      }
    });

    it("defaults the full sync interval to 24 hours", async () => {
      const ctx = await startContext({ sync: false, syncIntervalMinutes: "30", projectIds: "" });
      try {
        const reply = await ctx.anon.get("/api/sync/status");
        expect(reply.json).toMatchObject({ enabled: true, interval_minutes: 30, full_sync_interval_hours: 24 });
      } finally {
        await stopContext(ctx);
      }
    });

    it.each(["0", "-5"])("disables the scheduler for SYNC_INTERVAL_MINUTES=%s", async (value) => {
      const ctx = await startContext({ sync: false, syncIntervalMinutes: value, projectIds: "" });
      try {
        const reply = await ctx.anon.get("/api/sync/status");
        expect(reply.json).toMatchObject({ enabled: false, interval_minutes: 0 });
      } finally {
        await stopContext(ctx);
      }
    });
  });

  describe("ADMIN_PASSWORD", () => {
    it("accepts only the configured password", async () => {
      const ctx = await startContext({ sync: false, adminPassword: "s3cret-contract", projectIds: "" });
      try {
        expectDetail(await ctx.anon.login("admin"), 401, "Invalid admin password.");
        expectDetail(await ctx.anon.login("contract-admin-pw"), 401, "Invalid admin password.");
        expectReply(await ctx.anon.login("s3cret-contract"), 200);
      } finally {
        await stopContext(ctx);
      }
    });
  });
}
