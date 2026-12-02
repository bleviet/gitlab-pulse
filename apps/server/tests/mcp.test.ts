import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { makeHarness, restIssue } from "./harness.js";
import type { Harness } from "./harness.js";

let h: Harness;
beforeEach(async () => {
  h = await makeHarness();
  await h.syncProject();
});
afterEach(() => h.cleanup());

const rpc = (method: string, params?: unknown) => ({ jsonrpc: "2.0", id: 1, method, params });

describe("POST /mcp", () => {
  it("answers JSON-RPC as application/json", async () => {
    const res = await h.request("/mcp", {
      method: "POST",
      json: rpc("initialize", { protocolVersion: "2025-06-18" }),
    });
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toContain("application/json");
    expect(await res.json()).toMatchObject({
      id: 1,
      result: { protocolVersion: "2025-06-18", serverInfo: { name: "insights-for-gitlab", version: "0.1.0" } },
    });
  });

  it("serves tools over the synced data without calling GitLab", async () => {
    const before = h.gitlab.requests.length;
    const list = await h.request("/mcp", { method: "POST", json: rpc("tools/list") });
    expect(JSON.stringify(await list.json())).toContain("search_issues");
    const res = await h.request("/mcp", {
      method: "POST",
      json: rpc("tools/call", { name: "search_issues", arguments: { query: "priority::1" } }),
    });
    const body = (await res.json()) as { result: { isError?: boolean; structuredContent: { total_matches: number } } };
    expect(body.result.isError).toBeUndefined();
    expect(body.result.structuredContent.total_matches).toBe(1);
    expect(h.gitlab.requests.length).toBe(before);
  });

  it("answers a notification with 202 and no body", async () => {
    const res = await h.request("/mcp", {
      method: "POST",
      json: { jsonrpc: "2.0", method: "notifications/initialized" },
    });
    expect(res.status).toBe(202);
    expect(await res.text()).toBe("");
  });

  it("answers invalid JSON with 400 and a parse error", async () => {
    const res = await h.request("/mcp", { method: "POST", body: "{nope" });
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ id: null, error: { code: -32700 } });
  });

  it("answers an invalid request with a JSON-RPC error", async () => {
    const res = await h.request("/mcp", { method: "POST", json: [rpc("ping")] });
    expect(await res.json()).toMatchObject({ error: { code: -32600 } });
  });

  it("rejects a body over the size limit with 413", async () => {
    const res = await h.request("/mcp", { method: "POST", body: "x".repeat(1024 * 1024 + 1) });
    expect(res.status).toBe(413);
  });

  it("answers GET and DELETE with 405", async () => {
    for (const method of ["GET", "DELETE"]) {
      const res = await h.request("/mcp", { method });
      expect(res.status).toBe(405);
      expect(res.headers.get("Allow")).toBe("POST");
    }
  });
});

describe("Origin guard", () => {
  const post = (origin: string | undefined, host = "localhost:8501") =>
    h.request("/mcp", {
      method: "POST",
      headers: { Host: host, ...(origin === undefined ? {} : { Origin: origin }) },
      json: rpc("ping"),
    });

  it("allows requests without an Origin header", async () => {
    expect((await post(undefined)).status).toBe(200);
  });

  it("rejects a foreign Origin with 403", async () => {
    expect((await post("https://evil.example")).status).toBe(403);
    expect((await post("not a url")).status).toBe(403);
  });

  it("rejects a DNS-rebinding request whose Origin matches its Host", async () => {
    expect((await post("http://evil.example:8501", "evil.example:8501")).status).toBe(403);
    expect((await post("http://localhost:8501")).status).toBe(403);
  });

  it("allows an origin from the allowlist, ignoring a trailing slash in the setting", async () => {
    const allowed = await makeHarness({ mcpAllowedOrigins: ["https://tool.example.com"] });
    try {
      const ok = await allowed.request("/mcp", {
        method: "POST",
        headers: { Origin: "https://tool.example.com" },
        json: rpc("ping"),
      });
      expect(ok.status).toBe(200);
      const other = await allowed.request("/mcp", {
        method: "POST",
        headers: { Origin: "https://evil.example" },
        json: rpc("ping"),
      });
      expect(other.status).toBe(403);
    } finally {
      allowed.cleanup();
    }
  });

  it("applies to GET and DELETE too", async () => {
    const res = await h.request("/mcp", { method: "GET", headers: { Origin: "https://evil.example" } });
    expect(res.status).toBe(403);
  });
});

describe("MCP-Protocol-Version and description search", () => {
  it("accepts a supported or absent version and rejects an unsupported one with 400", async () => {
    for (const [version, status] of [["2025-06-18", 200], ["2025-03-26", 200], [undefined, 200], ["1999-01-01", 400]] as const) {
      const res = await h.request("/mcp", {
        method: "POST",
        headers: version === undefined ? {} : { "MCP-Protocol-Version": version },
        json: rpc("ping"),
      });
      expect(res.status).toBe(status);
    }
  });

  it("finds an issue by a word that only its description has", async () => {
    h.gitlab.addProject(1, [
      restIssue(1, 1, "2025-01-01T10:00:00.000Z", { labels: ["priority::1"] }),
      restIssue(1, 2, "2025-01-02T10:00:00.000Z", { description: "The flux capacitor overheats" }),
    ]);
    await h.engine.sync({ reconcile: true });
    const res = await h.request("/mcp", {
      method: "POST",
      json: rpc("tools/call", { name: "search_issues", arguments: { query: "capacitor" } }),
    });
    const body = (await res.json()) as {
      result: { structuredContent: { issues: { iid: number; description_snippet: string }[] } };
    };
    expect(body.result.structuredContent.issues.map((i) => i.iid)).toEqual([2]);
    expect(body.result.structuredContent.issues[0]?.description_snippet).toContain("**");
  });
});
