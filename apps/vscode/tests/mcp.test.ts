import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { Emitter } from "../src/emitter";
import { LocalSession } from "../src/localSession";
import { SchedulerLock } from "../src/lock";
import { McpProvider } from "../src/mcp";
import type { ActiveSession } from "../src/mcp";
import { RemoteSession } from "../src/remoteSession";
import type { Session } from "../src/session";
import type { Profile } from "../src/shared";
import { BASE_URL, MockGitLab, restIssue, tempDir } from "./helpers";
import { McpHttpServerDefinition } from "./vscodeMock";

const LOCAL: Profile = { id: "work", name: "Work", kind: "local", gitlabUrl: BASE_URL, projectIds: [1] };
const REMOTE: Profile = { id: "srv", name: "Server", kind: "remote", serverUrl: "https://insights.example.com" };

let dir: ReturnType<typeof tempDir>;
let gitlab: MockGitLab;
const sessions: Session[] = [];
const providers: McpProvider[] = [];

beforeEach(() => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  dir = tempDir("insights-vscode-mcp-");
  gitlab = new MockGitLab();
  gitlab.addProject(1, [1, 2].map((iid) => restIssue(1, iid, `2025-01-01T10:0${iid}:00.000Z`)));
});

afterEach(async () => {
  providers.splice(0).forEach((p) => p.dispose());
  await Promise.all(sessions.splice(0).map((s) => s.dispose()));
  vi.restoreAllMocks();
  dir.remove();
});

class FakeSource implements ActiveSession {
  current: Session | null = null;
  readonly onDidChange = new Emitter<Session | null>();

  set(session: Session | null): void {
    this.current = session;
    this.onDidChange.emit(session);
  }
}

async function localSession(): Promise<LocalSession> {
  const root = join(dir.path, "profiles", LOCAL.id);
  const session = await LocalSession.create({
    profile: LOCAL,
    token: "pat",
    writeToken: null,
    paths: { dir: root, db: join(root, "insights.db"), rules: join(root, "rules"), lock: join(root, "scheduler.lock") },
    templateDir: join(dir.path, "template"),
    version: "1.2.3",
    fetch: gitlab.fetch,
    log: () => {},
    lock: new SchedulerLock(join(root, "scheduler.lock")),
  });
  sessions.push(session);
  await session.sync();
  return session;
}

function remoteSession(): RemoteSession {
  const session = new RemoteSession(REMOTE, null, gitlab.fetch);
  sessions.push(session);
  return session;
}

function makeProvider(source: ActiveSession): McpProvider {
  const provider = new McpProvider(source);
  providers.push(provider);
  return provider;
}

async function definition(provider: McpProvider): Promise<McpHttpServerDefinition> {
  const [first, ...rest] = await provider.provideMcpServerDefinitions();
  expect(rest).toHaveLength(0);
  if (!(first instanceof McpHttpServerDefinition)) throw new Error("expected an HTTP definition");
  return first;
}

const rpc = (method: string, params?: unknown) => ({ jsonrpc: "2.0", id: 1, method, params });

function post(def: McpHttpServerDefinition, body: unknown, headers: Record<string, string> = def.headers) {
  return fetch(def.uri.toString(), {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
}

describe("McpProvider", () => {
  it("offers no server without a profile", async () => {
    const provider = makeProvider(new FakeSource());
    expect(await provider.provideMcpServerDefinitions()).toEqual([]);
  });

  it("points a Remote profile at the server's /mcp without headers", async () => {
    const source = new FakeSource();
    source.current = remoteSession();
    const def = await definition(makeProvider(source));
    expect(def.label).toBe("Insights for GitLab");
    expect(def.uri.toString()).toBe("https://insights.example.com/mcp");
    expect(def.headers).toEqual({});
  });

  it("fires the change event when the active profile changes", async () => {
    const source = new FakeSource();
    const provider = makeProvider(source);
    const listener = vi.fn();
    provider.onDidChangeMcpServerDefinitions(listener);
    source.set(null);
    source.set(remoteSession());
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it("serves a Local profile over loopback with a bearer secret", async () => {
    const source = new FakeSource();
    source.current = await localSession();
    const provider = makeProvider(source);
    const def = await definition(provider);

    const url = new URL(def.uri.toString());
    expect(url.hostname).toBe("127.0.0.1");
    expect(url.pathname).toBe("/mcp");
    expect(def.headers["Authorization"]).toMatch(/^Bearer [0-9a-f]{64}$/);
    expect((await definition(provider)).uri.toString()).toBe(def.uri.toString());

    const search = await post(def, rpc("tools/call", { name: "search_issues", arguments: { limit: 5 } }));
    expect(search.status).toBe(200);
    const body = (await search.json()) as { result: { structuredContent: { total_matches: number } } };
    expect(body.result.structuredContent.total_matches).toBe(2);
  });

  it("is not reachable on other interfaces", async () => {
    const source = new FakeSource();
    source.current = await localSession();
    const def = await definition(makeProvider(source));
    const port = new URL(def.uri.toString()).port;
    await expect(fetch(`http://[::1]:${port}/mcp`, { method: "POST" })).rejects.toThrow();
  });

  it("requires the bearer secret", async () => {
    const source = new FakeSource();
    source.current = await localSession();
    const def = await definition(makeProvider(source));
    expect((await post(def, rpc("ping"), {})).status).toBe(401);
    expect((await post(def, rpc("ping"), { Authorization: "Bearer wrong" })).status).toBe(401);
    expect((await post(def, rpc("ping"))).status).toBe(200);
  });

  it("rejects an unsupported MCP-Protocol-Version with 400", async () => {
    const source = new FakeSource();
    source.current = await localSession();
    const def = await definition(makeProvider(source));
    const res = await post(def, rpc("ping"), { ...def.headers, "MCP-Protocol-Version": "1999-01-01" });
    expect(res.status).toBe(400);
    expect((await post(def, rpc("ping"), { ...def.headers, "MCP-Protocol-Version": "2025-06-18" })).status).toBe(200);
  });

  it("answers notifications with 202, GET with 405, other paths with 404", async () => {
    const source = new FakeSource();
    source.current = await localSession();
    const def = await definition(makeProvider(source));
    const notification = await post(def, { jsonrpc: "2.0", method: "notifications/initialized" });
    expect(notification.status).toBe(202);
    const get = await fetch(def.uri.toString(), { headers: def.headers });
    expect(get.status).toBe(405);
    const other = await fetch(def.uri.toString().replace("/mcp", "/other"), { headers: def.headers });
    expect(other.status).toBe(404);
  });

  it("answers 503 once no Local profile is active", async () => {
    const source = new FakeSource();
    source.current = await localSession();
    const def = await definition(makeProvider(source));
    source.set(remoteSession());
    expect((await post(def, rpc("ping"))).status).toBe(503);
    source.set(null);
    expect((await post(def, rpc("ping"))).status).toBe(503);
  });

  it("closes the server when disposed", async () => {
    const source = new FakeSource();
    source.current = await localSession();
    const provider = makeProvider(source);
    const def = await definition(provider);
    provider.dispose();
    await vi.waitFor(async () => {
      await expect(post(def, rpc("ping"))).rejects.toThrow();
    });
  });
});
