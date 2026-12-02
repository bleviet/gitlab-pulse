import { beforeAll, describe, expect, it } from "vitest";

import type { InsightsEngine } from "../../src/engine.js";
import { createMcpHandler } from "../../src/mcp/handler.js";
import { handleMcpPost } from "../../src/mcp/http.js";
import type { JsonRpcResponse } from "../../src/mcp/jsonrpc.js";
import { NOW, makeEngine, makeIssue } from "./fixture.js";

let engine: InsightsEngine;
beforeAll(async () => {
  engine = await makeEngine();
});

function handler() {
  return createMcpHandler(engine, { version: "9.9.9", now: () => NOW });
}

function rpc(method: string, params?: unknown, id: number | string = 1) {
  return { jsonrpc: "2.0", id, method, ...(params === undefined ? {} : { params }) };
}

async function call(method: string, params?: unknown): Promise<JsonRpcResponse> {
  const response = await handler().handle(rpc(method, params));
  if (response === null) throw new Error("expected a response");
  return response;
}

interface ToolReply {
  isError?: boolean;
  content: { type: string; text: string }[];
  structuredContent?: Record<string, unknown>;
}

async function tool(name: string, args?: unknown): Promise<ToolReply> {
  const response = await call("tools/call", { name, arguments: args });
  if (!("result" in response)) throw new Error(`unexpected error ${JSON.stringify(response)}`);
  return response.result as ToolReply;
}

async function data(name: string, args?: unknown): Promise<Record<string, unknown>> {
  const reply = await tool(name, args);
  expect(reply.isError).toBeUndefined();
  const text = reply.content[0]?.text ?? "";
  expect(reply.structuredContent).toEqual(JSON.parse(text));
  return reply.structuredContent ?? {};
}

const titles = (result: Record<string, unknown>): string[] =>
  (result["issues"] as { title: string }[]).map((i) => i.title);

describe("protocol", () => {
  it("echoes a supported protocol version and describes the server", async () => {
    const response = await call("initialize", { protocolVersion: "2025-03-26", capabilities: {} });
    expect(response).toMatchObject({
      jsonrpc: "2.0",
      id: 1,
      result: {
        protocolVersion: "2025-03-26",
        capabilities: { tools: {} },
        serverInfo: { name: "insights-for-gitlab", version: "9.9.9" },
      },
    });
    expect(JSON.stringify(response)).toContain("Read-only");
  });

  it("answers an unsupported protocol version with the newest", async () => {
    const response = await call("initialize", { protocolVersion: "2024-11-05" });
    expect(response).toMatchObject({ result: { protocolVersion: "2025-06-18" } });
  });

  it("rejects initialize without a protocol version", async () => {
    expect(await call("initialize", {})).toMatchObject({ error: { code: -32602 } });
  });

  it("returns nothing for notifications, even unknown ones", async () => {
    const h = handler();
    expect(await h.handle({ jsonrpc: "2.0", method: "notifications/initialized" })).toBeNull();
    expect(await h.handle({ jsonrpc: "2.0", method: "nope" })).toBeNull();
  });

  it("answers ping", async () => {
    expect(await call("ping")).toEqual({ jsonrpc: "2.0", id: 1, result: {} });
  });

  it("reports an unknown method with -32601 and keeps the id", async () => {
    const response = await handler().handle(rpc("resources/list", undefined, "abc"));
    expect(response).toMatchObject({ id: "abc", error: { code: -32601 } });
  });

  it("rejects invalid requests, batches included, with -32600", async () => {
    const h = handler();
    const invalid: unknown[] = [
      [],
      [rpc("ping")],
      "ping",
      null,
      5,
      { jsonrpc: "1.0", id: 1, method: "ping" },
      { jsonrpc: "2.0", id: 1 },
      { jsonrpc: "2.0", id: null, method: "ping" },
      { jsonrpc: "2.0", id: {}, method: "ping" },
    ];
    for (const message of invalid) {
      expect(await h.handle(message)).toMatchObject({ error: { code: -32600 } });
    }
  });

  it("ignores responses sent by the client", async () => {
    expect(await handler().handle({ jsonrpc: "2.0", id: 7, result: {} })).toBeNull();
  });

  it("rejects bad tools/call params with -32602", async () => {
    expect(await call("tools/call", { name: 5 })).toMatchObject({ error: { code: -32602 } });
    expect(await call("tools/call", { name: "drop_tables" })).toMatchObject({ error: { code: -32602 } });
    expect(await call("tools/call", "x")).toMatchObject({ error: { code: -32602 } });
  });

  it("lists exactly the five read-only tools with object schemas", async () => {
    const response = await call("tools/list");
    const tools = (
      response as {
        result: { tools: { name: string; inputSchema: { type: string }; annotations: { readOnlyHint: boolean } }[] };
      }
    ).result.tools;
    expect(tools.map((t) => t.name)).toEqual([
      "search_issues",
      "get_issue",
      "list_attention",
      "summarize",
      "list_values",
    ]);
    for (const t of tools) {
      expect(t.inputSchema.type).toBe("object");
      expect(t.annotations.readOnlyHint).toBe(true);
    }
  });
});

describe("search_issues", () => {
  it("lists open issues, newest update first, with web_url and synced_at", async () => {
    const result = await data("search_issues");
    expect(titles(result)).toEqual(["Gateway upload fails", "Other project thing", "Add dark mode"]);
    expect(result["total_matches"]).toBe(3);
    expect(result["synced_at"]).toEqual(expect.any(String));
    expect((result["issues"] as { web_url: string }[])[0]?.web_url).toContain("/issues/1");
  });

  it("filters by state", async () => {
    expect(titles(await data("search_issues", { state: "closed" }))).toEqual(["Fix login"]);
    expect(await data("search_issues", { state: "all" })).toMatchObject({ total_matches: 4 });
  });

  it("matches words over cells, case-insensitively", async () => {
    expect(titles(await data("search_issues", { query: "DARK" }))).toEqual(["Add dark mode"]);
    expect(titles(await data("search_issues", { query: "alice review" }))).toEqual(["Gateway upload fails"]);
    expect(titles(await data("search_issues", { query: "P1" }))).toEqual(["Gateway upload fails"]);
    expect(titles(await data("search_issues", { query: "project a upload" }))).toEqual(["Gateway upload fails"]);
    expect(titles(await data("search_issues", { query: "m2" }))).toEqual(["Other project thing"]);
  });

  it("treats ~name and scope::name terms as exact label names", async () => {
    expect(titles(await data("search_issues", { query: "~feature" }))).toEqual([
      "Other project thing",
      "Add dark mode",
    ]);
    expect(titles(await data("search_issues", { query: "priority::2" }))).toEqual(["Add dark mode"]);
    expect(titles(await data("search_issues", { query: "~feat" }))).toEqual([]);
    expect(titles(await data("search_issues", { query: "~feature mode" }))).toEqual(["Add dark mode"]);
  });

  it("appends description hits after cell matches, with a snippet", async () => {
    const result = await data("search_issues", { query: "timeout", state: "all" });
    expect(titles(result).sort()).toEqual(["Gateway upload fails", "Other project thing"]);
    const snippet = (result["issues"] as { description_snippet: string }[])[0]?.description_snippet;
    expect(snippet).toMatch(/\*\*\w+\*\*/);
    expect(snippet).not.toContain("\u0002");
  });

  it("applies filters before matching", async () => {
    expect(titles(await data("search_issues", { query: "timeout", project_id: 2 }))).toEqual([
      "Other project thing",
    ]);
    expect(titles(await data("search_issues", { label: "BUG", state: "all" }))).toEqual([
      "Gateway upload fails",
      "Fix login",
    ]);
    expect(titles(await data("search_issues", { milestone: "m2" }))).toEqual(["Other project thing"]);
    expect(titles(await data("search_issues", { stage: "review" }))).toEqual(["Gateway upload fails"]);
    expect(titles(await data("search_issues", { assignee: "ALICE" }))).toEqual([
      "Gateway upload fails",
      "Other project thing",
    ]);
  });

  it("honors limit but reports the total", async () => {
    const result = await data("search_issues", { limit: 1 });
    expect(titles(result)).toHaveLength(1);
    expect(result["total_matches"]).toBe(3);
  });

  it.each([
    [{ state: "open" }, "state"],
    [{ limit: 0 }, "limit"],
    [{ limit: 101 }, "limit"],
    [{ limit: "5" }, "limit"],
    [{ query: 5 }, "query"],
    [{ project_id: 1.5 }, "project_id"],
    [{ bogus: 1 }, "bogus"],
    ["text", "object"],
  ])("rejects bad arguments %j with isError", async (args, mention) => {
    const reply = await tool("search_issues", args);
    expect(reply.isError).toBe(true);
    expect(reply.content[0]?.text).toContain(mention);
  });
});

describe("get_issue", () => {
  it("returns the stored fields with description, hierarchy, and hints", async () => {
    const issue = await data("get_issue", { project_id: 1, iid: 1 });
    expect(issue).toMatchObject({
      title: "Gateway upload fails",
      description: "The gateway returns a timeout when uploads exceed 10 MB.",
      stage: "Review",
      priority: "P1",
      contexts: ["project::A"],
      milestone: "M1",
      assignee: "alice",
      child_iids: [3],
      parent_iid: null,
    });
    expect(issue["web_url"]).toContain("/issues/1");
  });

  it("shows quality signals and hints", async () => {
    const issue = await data("get_issue", { project_id: 1, iid: 2 });
    expect(issue["quality_signals"]).toEqual(expect.arrayContaining(["UNASSIGNED_OWNER", "MISSING_MILESTONE"]));
    expect((issue["quality_hints"] as string[]).length).toBeGreaterThan(0);
    expect(issue["is_stale"]).toBe(true);
  });

  it("scopes the iid to the project", async () => {
    expect(await data("get_issue", { project_id: 2, iid: 1 })).toMatchObject({ title: "Other project thing" });
  });

  it("reports an unknown issue and missing arguments as isError", async () => {
    expect((await tool("get_issue", { project_id: 1, iid: 99 })).isError).toBe(true);
    expect((await tool("get_issue", { project_id: 1 })).content[0]?.text).toContain("iid");
    expect((await tool("get_issue")).isError).toBe(true);
  });

  it("says in its description that comments are not synced", async () => {
    expect(JSON.stringify(await call("tools/list"))).toContain("Comments are not synced");
  });
});

describe("list_attention", () => {
  it("lists stale and quality-flagged issues with hints", async () => {
    const all = await data("list_attention");
    expect(titles(all)).toEqual(["Add dark mode"]);
    expect((all["issues"] as { quality_hints: string[] }[])[0]?.quality_hints.length).toBeGreaterThan(0);
  });

  it("filters by kind", async () => {
    expect(titles(await data("list_attention", { kind: "stale" }))).toEqual(["Add dark mode"]);
    expect(titles(await data("list_attention", { kind: "quality" }))).toEqual(["Add dark mode"]);
  });

  it("rejects an unknown kind", async () => {
    expect((await tool("list_attention", { kind: "urgent" })).isError).toBe(true);
  });
});

describe("summarize", () => {
  it("counts the whole data set", async () => {
    expect(await data("summarize")).toMatchObject({
      total_issues: 4,
      by_state: { opened: 3, closed: 1 },
      open: {
        by_stage: { Review: 1 },
        by_priority: { P1: 1, P2: 1 },
        top_assignees: [
          { assignee: "alice", open_issues: 2 },
          { assignee: "Unassigned", open_issues: 1 },
        ],
        stale: 1,
        with_quality_signals: 1,
        overdue: 1,
      },
    });
  });

  it("scopes by milestone, team, and context", async () => {
    expect(await data("summarize", { milestone: "m2" })).toMatchObject({ total_issues: 1, open: { overdue: 0 } });
    expect(await data("summarize", { context: "PROJECT::a" })).toMatchObject({ total_issues: 1 });
    expect(await data("summarize", { team: "core" })).toMatchObject({ total_issues: 4 });
    expect(await data("summarize", { team: "nobody" })).toMatchObject({ total_issues: 0 });
  });

  it("rejects a non-string filter", async () => {
    expect((await tool("summarize", { milestone: 3 })).isError).toBe(true);
  });
});

describe("list_values", () => {
  it("lists the values filters accept", async () => {
    const result = await data("list_values");
    expect(result["projects"]).toEqual([
      { id: 1, path: "g/p" },
      { id: 2, path: "g/q" },
    ]);
    expect(result["milestones"]).toEqual(expect.arrayContaining(["M1", "M2"]));
    expect(result["stages"]).toContain("Review");
    expect(result["teams"]).toContain("core");
    expect(result["contexts"]).toContain("project::A");
    expect(result["labels"]).toEqual(expect.arrayContaining(["bug", "feature", "priority::1"]));
  });

  it("takes no arguments", async () => {
    expect((await tool("list_values", { x: 1 })).isError).toBe(true);
  });
});

describe("search limits and description hits", () => {
  it("rejects a query over 500 characters with isError", async () => {
    const reply = await tool("search_issues", { query: "a".repeat(501) });
    expect(reply.isError).toBe(true);
    expect(reply.content[0]?.text).toContain("500");
    expect((await tool("search_issues", { query: "a".repeat(500) })).isError).toBeUndefined();
  });

  it("counts and filters over all description hits, not the first 200", async () => {
    const closed = Array.from({ length: 250 }, (_, i) =>
      makeIssue(1000 + i, { project_id: 3, iid: i + 1, state: "closed", description: `needle closed ${i}` }),
    );
    const open = Array.from({ length: 30 }, (_, i) =>
      makeIssue(2000 + i, { project_id: 3, iid: 1000 + i, description: `needle open ${i}` }),
    );
    const big = await makeEngine([...closed, ...open]);
    const h = createMcpHandler(big, { version: "t", now: () => NOW });
    const run = async (args: unknown) => {
      const response = await h.handle(rpc("tools/call", { name: "search_issues", arguments: args }));
      return (response as { result: { structuredContent: { total_matches: number; issues: { iid: number; description_snippet: string }[] } } }).result.structuredContent;
    };
    const opened = await run({ query: "needle", limit: 100 });
    expect(opened.total_matches).toBe(30);
    expect(opened.issues).toHaveLength(30);
    expect(opened.issues.every((i) => i.description_snippet.includes("**"))).toBe(true);
    const all = await run({ query: "needle", state: "all", limit: 100 });
    expect(all.total_matches).toBe(280);
    expect(all.issues).toHaveLength(100);
  });
});

describe("get_issue parent and protocol header", () => {
  it("reports a parent only when it is an issue of the same project", async () => {
    const withEpic = createMcpHandler(await makeEngine([makeIssue(50, { iid: 50, parent_id: 777 })]), { version: "t", now: () => NOW });
    const response = await withEpic.handle(rpc("tools/call", { name: "get_issue", arguments: { project_id: 1, iid: 50 } }));
    expect((response as { result: { structuredContent: unknown } }).result.structuredContent).toMatchObject({ parent_iid: null });
    expect(await data("get_issue", { project_id: 1, iid: 3 })).toMatchObject({ parent_iid: 1 });
  });

  it("matches days in stage like the dashboard search", async () => {
    const dashboard = await engine.getDashboard();
    const issue = dashboard.issues.find((i) => i.iid === 2 && i.project_id === 1);
    const days = String(issue?.days_in_stage);
    const result = await data("search_issues", { query: `dark ${days}` });
    expect(titles(result)).toContain("Add dark mode");
  });

  it("handleMcpPost accepts a supported or absent MCP-Protocol-Version and rejects another with 400", async () => {
    const body = JSON.stringify(rpc("ping"));
    expect((await handleMcpPost(handler(), body)).status).toBe(200);
    expect((await handleMcpPost(handler(), body, "2025-06-18")).status).toBe(200);
    expect(await handleMcpPost(handler(), body, "1999-01-01")).toMatchObject({
      status: 400,
      body: { error: { code: -32600 } },
    });
  });
});
