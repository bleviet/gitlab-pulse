import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { makeHarness, restIssue } from "./harness.js";
import type { Harness } from "./harness.js";

let h: Harness;
beforeEach(async () => {
  h = await makeHarness();
});
afterEach(() => h.cleanup());

describe("health, sync status, dashboard", () => {
  it("GET /api/health keeps status and adds version fields", async () => {
    const res = await h.request("/api/health");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: "ok", version: "0.1.0", api_version: "1" });
  });

  it("GET /api/sync/status reports a disabled scheduler", async () => {
    const res = await h.request("/api/sync/status");
    expect(await res.json()).toEqual({
      enabled: false,
      interval_minutes: 0,
      full_sync_interval_hours: null,
      running: false,
      last_started_at: null,
      last_finished_at: null,
      last_success: null,
      last_full_sync_at: null,
      next_run_at: null,
    });
  });

  it("GET /api/sync/status reports an enabled scheduler", async () => {
    h.gitlab.addProject(1, []);
    h.engine.startScheduler({ intervalMs: 3_600_000, reconcileIntervalMs: 24 * 3_600_000 });
    const body = (await (await h.request("/api/sync/status")).json()) as Record<string, unknown>;
    expect(body).toMatchObject({ enabled: true, interval_minutes: 60, full_sync_interval_hours: 24 });
  });

  it("GET /api/dashboard returns an empty payload, then the synced issues", async () => {
    const empty = (await (await h.request("/api/dashboard")).json()) as {
      issues: unknown[];
      sync_status: { status: string };
      palettes: unknown;
    };
    expect(empty.issues).toEqual([]);
    expect(empty.sync_status.status).toBe("No sync data");
    expect(empty.palettes).toBeDefined();

    await h.syncProject();
    const payload = (await (await h.request("/api/dashboard")).json()) as {
      issues: { priority: string }[];
      version: string;
    };
    expect(payload.issues).toHaveLength(1);
    expect(payload.issues[0]?.priority).toBe("P1");
    expect(payload.version).toBe("0.1.0");
  });

  it("GET /api/dashboard/search finds issues by description from the local database", async () => {
    h.gitlab.addProject(1, [
      restIssue(1, 1, "2025-01-01T10:00:00.000Z", { description: "The Gateway times out" }),
      restIssue(1, 2, "2025-01-01T10:01:00.000Z", { description: "nothing here" }),
    ]);
    await h.engine.sync();

    const found = await h.request("/api/dashboard/search?q=gate%20zzz");
    expect(await found.json()).toEqual({ hits: [] });
    const res = await h.request("/api/dashboard/search?q=gateway");
    expect(res.status).toBe(200);
    const { hits } = (await res.json()) as { hits: { id: number; snippet: string }[] };
    expect(hits.map((hit) => hit.id)).toEqual([1001]);
    expect(hits[0]?.snippet).toContain("\u0002Gateway\u0003");
    expect(await (await h.request("/api/dashboard/search?q=ab")).json()).toEqual({ hits: [] });
  });

  it("GET /api/dashboard/search answers 422 for a missing, blank or oversized q", async () => {
    for (const path of ["/api/dashboard/search", "/api/dashboard/search?q=%20", `/api/dashboard/search?q=${"x".repeat(501)}`]) {
      expect((await h.request(path)).status).toBe(422);
    }
  });
});

describe("admin session", () => {
  it("is unauthenticated by default and protects admin routes", async () => {
    expect(await (await h.request("/api/admin/status")).json()).toEqual({ authenticated: false });
    for (const path of ["/api/admin/clear-cache", "/api/admin/run/collector", "/api/admin/run/processor"]) {
      const res = await h.request(path, { method: "POST" });
      expect(res.status).toBe(401);
      expect(await res.json()).toEqual({ detail: "Admin authentication required." });
    }
  });

  it("rejects a wrong password", async () => {
    const res = await h.request("/api/admin/login", { method: "POST", json: { password: "wrong" } });
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ detail: "Invalid admin password." });
    expect(res.headers.get("Set-Cookie")).toBeNull();
  });

  it("login sets the session cookie; logout revokes it", async () => {
    const login = await h.request("/api/admin/login", { method: "POST", json: { password: "s3cret" } });
    expect(login.status).toBe(200);
    expect(await login.json()).toEqual({ authenticated: true });
    const setCookie = login.headers.get("Set-Cookie") ?? "";
    expect(setCookie).toMatch(/^pulse_admin_session=[\w-]{43}; HttpOnly; Path=\/; SameSite=lax$/);
    const cookie = setCookie.split(";", 1)[0] ?? "";

    expect(await (await h.request("/api/admin/status", { cookie })).json()).toEqual({ authenticated: true });
    const cache = await h.request("/api/admin/clear-cache", { method: "POST", cookie });
    expect(await cache.json()).toEqual({ ok: true });

    const logout = await h.request("/api/admin/logout", { method: "POST", cookie });
    expect(await logout.json()).toEqual({ authenticated: false });
    expect(logout.headers.get("Set-Cookie")).toContain("Max-Age=0");
    expect(await (await h.request("/api/admin/status", { cookie })).json()).toEqual({ authenticated: false });
    expect((await h.request("/api/admin/clear-cache", { method: "POST", cookie })).status).toBe(401);
  });

  it("answers malformed login bodies with a 422 validation envelope", async () => {
    const missing = await h.request("/api/admin/login", { method: "POST", json: {} });
    expect(missing.status).toBe(422);
    expect(await missing.json()).toEqual({
      detail: [{ type: "missing", loc: ["body", "password"], msg: "Field required", input: {} }],
    });
    const invalid = await h.request("/api/admin/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{nope",
    });
    expect(invalid.status).toBe(422);
    expect(((await invalid.json()) as { detail: { type: string }[] }).detail[0]?.type).toBe("json_invalid");
  });
});

describe("pipeline jobs", () => {
  it("run/collector syncs and returns an AdminJobResponse", async () => {
    h.gitlab.addProject(1, [restIssue(1, 1, "2025-01-01T10:00:00.000Z")]);
    const cookie = await h.login();
    const res = await h.request("/api/admin/run/collector", { method: "POST", cookie });
    expect(res.status).toBe(200);
    const job = (await res.json()) as Record<string, unknown>;
    expect(Object.keys(job)).toEqual(["step", "returncode", "stdout", "stderr", "success"]);
    expect(job).toMatchObject({ step: "Collector (L1)", returncode: 0, stderr: "", success: true });
    expect(job.stdout).toContain("Project 1: synced");
    const dashboard = (await (await h.request("/api/dashboard")).json()) as { issues: unknown[] };
    expect(dashboard.issues).toHaveLength(1);
  });

  it("run/collector reports a thrown error as a failed job", async () => {
    const bare = await makeHarness({ token: null });
    try {
      const cookie = await bare.login();
      const res = await bare.request("/api/admin/run/collector", { method: "POST", cookie });
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({
        step: "Collector (L1)",
        returncode: 1,
        success: false,
        stderr: "No GitLab token is configured.",
      });
    } finally {
      bare.cleanup();
    }
  });

  it("run/processor re-derives data without contacting GitLab", async () => {
    const cookie = await h.login();
    const res = await h.request("/api/admin/run/processor", { method: "POST", cookie });
    expect(await res.json()).toMatchObject({ step: "Processor (L2)", returncode: 0, success: true });
    expect(h.gitlab.requests).toHaveLength(0);
  });

  it("serializes pipeline jobs", async () => {
    h.gitlab.addProject(1, []);
    const cookie = await h.login();
    const order: string[] = [];
    const inner = h.engine.sync.bind(h.engine);
    h.engine.sync = async (options) => {
      order.push("sync-start");
      const result = await inner(options);
      order.push("sync-end");
      return result;
    };
    const [a, b] = await Promise.all([
      h.request("/api/admin/run/collector", { method: "POST", cookie }),
      h.request("/api/admin/run/collector", { method: "POST", cookie }),
    ]);
    expect(a.status).toBe(200);
    expect(b.status).toBe(200);
    expect(order).toEqual(["sync-start", "sync-end", "sync-start", "sync-end"]);
  });
});

describe("GET /api/sync/events", () => {
  it("streams engine events as SSE and heartbeats", async () => {
    const sse = await makeHarness({ sseHeartbeatMs: 20 });
    try {
      sse.gitlab.addProject(1, [restIssue(1, 1, "2025-01-01T10:00:00.000Z")]);
      const cookie = await sse.login();
      const res = await sse.request("/api/sync/events");
      expect(res.status).toBe(200);
      expect(res.headers.get("Content-Type")).toBe("text/event-stream");
      const reader = (res.body as ReadableStream<Uint8Array>).getReader();
      const decoder = new TextDecoder();
      let text = "";
      const run = sse.request("/api/admin/run/collector", { method: "POST", cookie });
      while (!text.includes("event: finished") || !text.includes(": heartbeat")) {
        const { value, done } = await reader.read();
        if (done) break;
        text += decoder.decode(value);
      }
      await run;
      expect(text).toContain("event: started\ndata: {\"type\":\"started\"}\n\n");
      expect(text).toMatch(/event: progress\ndata: \{"type":"progress","done_projects":1,"total_projects":1,"updated_issues":1/);
      expect(text).toMatch(/event: finished\ndata: \{"type":"finished","success":true/);
      expect(text).toContain(": heartbeat\n\n");
      await reader.cancel();
    } finally {
      sse.cleanup();
    }
  });

  it("stops listening when the client disconnects", async () => {
    const controller = new AbortController();
    const res = await h.app.request("/api/sync/events", { signal: controller.signal });
    const reader = (res.body as ReadableStream<Uint8Array>).getReader();
    await reader.read();
    controller.abort();
    await expect(reader.read()).resolves.toMatchObject({ done: true });
  });
});

describe("CORS", () => {
  it("allows the Vite dev origins with credentials", async () => {
    const res = await h.request("/api/health", {
      method: "OPTIONS",
      headers: {
        Origin: "http://localhost:5173",
        "Access-Control-Request-Method": "POST",
        "Access-Control-Request-Headers": "content-type,x-gitlab-token",
      },
    });
    expect(res.headers.get("Access-Control-Allow-Origin")).toBe("http://localhost:5173");
    expect(res.headers.get("Access-Control-Allow-Credentials")).toBe("true");
    expect(res.headers.get("Access-Control-Allow-Headers")).toContain("x-gitlab-token");
  });

  it("does not allow other origins", async () => {
    const res = await h.request("/api/health", { headers: { Origin: "https://evil.example" } });
    expect(res.headers.get("Access-Control-Allow-Origin")).toBeNull();
  });
});
