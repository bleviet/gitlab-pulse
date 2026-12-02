import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { Hono } from "hono";

import { InsightsEngine } from "@insights-for-gitlab/core";
import { NodeSqliteDriver } from "@insights-for-gitlab/core/drivers/node-sqlite";
import { NodeRuleFileStore } from "@insights-for-gitlab/core/fs/node";

import { createApp } from "../src/app.js";
import type { AppConfig } from "../src/app.js";
import { BASE_URL, MockGitLab, restIssue } from "./mockGitLab.js";
import type { LoggedRequest } from "./mockGitLab.js";

export { BASE_URL, MockGitLab, restIssue };

export const ADMIN_PASSWORD = "s3cret";

export const TEMPLATE_RULE = `
project_ids: []
team: "default"
classification:
  priority:
    P1:
      labels: ["priority::1"]
    P2:
      labels: ["priority::2"]
workflow:
  stages:
    - name: "Review"
      labels: ["workflow::review"]
      type: "waiting"
      description: "Peer review"
`;

export const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
export const SECRET = "0123456789abcdef0123456789abcdef";

export interface HarnessOptions {
  projectIds?: number[];
  token?: string | null;
  defaultUserToken?: string | null;
  withUi?: boolean;
  sseHeartbeatMs?: number;
  mcpAllowedOrigins?: string[];
  shutdownSignal?: AbortSignal;
}

export interface Harness {
  app: Hono;
  engine: InsightsEngine;
  gitlab: MockGitLab;
  dir: string;
  rulesDir: string;
  uiDist: string;
  /** Requests answered by the live-issue stand-in, newest last. */
  live: LoggedRequest[];
  /** Statuses and bodies for the stand-in; set before a request. */
  liveFail: { status: number } | null;
  upload: { body: Uint8Array; contentType: string } | null;
  request(path: string, init?: RequestInit & { cookie?: string; json?: unknown }): Promise<Response>;
  login(): Promise<string>;
  syncProject(id?: number): Promise<void>;
  cleanup(): void;
}

function detailPayload(notes: Record<string, unknown>[], confidential = false) {
  return {
    data: {
      projects: {
        nodes: [
          {
            issue: {
              iid: "1",
              title: "T",
              state: "opened",
              webUrl: "https://x/1",
              confidential,
              descriptionHtml: "<p>hi</p>",
              createdAt: "2025-01-01T00:00:00Z",
              updatedAt: "2025-01-02T00:00:00Z",
              closedAt: null,
              author: null,
              assignees: { nodes: [] },
              labels: { nodes: [{ title: "bug", color: "#f00", textColor: "#fff" }] },
              milestone: null,
              notes: { pageInfo: { hasPreviousPage: false, startCursor: "cursor-1" }, nodes: notes },
            },
          },
        ],
      },
    },
  };
}

export const DISCUSSION = "a".repeat(40);

const gqlNote = (n: number, bodyHtml: string, internal: boolean, createdAt: string) => ({
  id: `gid://gitlab/Note/${n}`,
  body: bodyHtml.replace(/<[^>]+>/g, ""),
  bodyHtml,
  system: false,
  internal,
  createdAt,
  discussion: { id: `gid://gitlab/Discussion/${DISCUSSION}` },
  userPermissions: { adminNote: true },
  author: null,
});

export const NOTES = [
  gqlNote(1, "<p>public</p>", false, "2025-01-03T00:00:00Z"),
  gqlNote(2, "<p>secret</p>", true, "2025-01-04T00:00:00Z"),
];

export async function makeHarness(options: HarnessOptions = {}): Promise<Harness> {
  const dir = mkdtempSync(join(tmpdir(), "insights-server-"));
  const templateDir = join(dir, "template");
  const rulesDir = join(dir, "rules");
  const uiDist = join(dir, "dist");
  mkdirSync(templateDir, { recursive: true });
  writeFileSync(join(templateDir, "default.yaml"), TEMPLATE_RULE);
  if (options.withUi) {
    mkdirSync(join(uiDist, "assets"), { recursive: true });
    mkdirSync(join(uiDist, "static"), { recursive: true });
    writeFileSync(join(uiDist, "index.html"), "<!doctype html><div id='root'></div>");
    writeFileSync(join(uiDist, "assets", "app.js"), "console.log('app');");
    writeFileSync(join(uiDist, "static", "font.txt"), "font");
    writeFileSync(join(uiDist, "favicon.ico"), "ico");
  }

  const gitlab = new MockGitLab();
  const token = options.token === undefined ? "server-token" : options.token;
  const defaultUserToken = options.defaultUserToken ?? null;
  const live: LoggedRequest[] = [];
  const harness = { liveFail: null, upload: null } as Pick<Harness, "liveFail" | "upload">;

  gitlab.override = (request) => {
    const isLive =
      request.path === "/api/v4/user" ||
      /\/uploads\//.test(request.path) ||
      (/\/issues\/\d+(\/notes(\/\d+)?|\/discussions\/[0-9a-f]{40}\/notes)?$/.test(request.path) && request.method !== "GET") ||
      /\/issues\/\d+\/links$/.test(request.path) ||
      (request.path === "/api/graphql" && request.body?.query?.includes("projects(ids"));
    if (!isLive) return undefined;
    live.push(request);
    if (harness.liveFail !== null) {
      return Response.json({ message: "nope" }, { status: harness.liveFail.status });
    }
    if (request.path === "/api/v4/user") {
      return Response.json({ name: "Root", username: "root", avatar_url: null, web_url: null });
    }
    if (/\/uploads\//.test(request.path)) {
      const upload = harness.upload ?? { body: PNG, contentType: "application/octet-stream" };
      return new Response(upload.body, { headers: { "Content-Type": upload.contentType } });
    }
    if (request.path === "/api/graphql") return Response.json(detailPayload(NOTES));
    if (request.path.endsWith("/links")) return Response.json([]);
    return Response.json({ id: 9 }, { status: request.method === "POST" ? 201 : 200 });
  };

  const engine = new InsightsEngine({
    driver: new NodeSqliteDriver(":memory:"),
    ruleFiles: new NodeRuleFileStore(rulesDir),
    templateRules: new NodeRuleFileStore(templateDir),
    fetch: gitlab.fetch,
    gitlab: { baseUrl: BASE_URL, token },
    projectIds: options.projectIds ?? [1],
    version: "0.1.0",
    reconcileIntervalMs: null,
  });
  await engine.init();

  const config: AppConfig = {
    gitlabToken: token,
    defaultUserToken,
    adminPassword: ADMIN_PASSWORD,
    uiDist,
    version: "0.1.0",
    sseHeartbeatMs: options.sseHeartbeatMs,
    shutdownSignal: options.shutdownSignal,
    mcpAllowedOrigins: options.mcpAllowedOrigins,
  };
  const app = createApp(engine, config);

  const request: Harness["request"] = (path, init = {}) => {
    const { cookie, json, ...rest } = init;
    const headers = new Headers(rest.headers);
    if (cookie !== undefined) headers.set("Cookie", cookie);
    let body = rest.body;
    if (json !== undefined) {
      headers.set("Content-Type", "application/json");
      body = JSON.stringify(json);
    }
    return Promise.resolve(app.request(path, { ...rest, headers, body }));
  };

  return {
    app,
    engine,
    gitlab,
    dir,
    rulesDir,
    uiDist,
    live,
    get liveFail() {
      return harness.liveFail;
    },
    set liveFail(value) {
      harness.liveFail = value;
    },
    get upload() {
      return harness.upload;
    },
    set upload(value) {
      harness.upload = value;
    },
    request,
    async login() {
      const res = await request("/api/admin/login", { method: "POST", json: { password: ADMIN_PASSWORD } });
      const cookie = res.headers.get("Set-Cookie")?.split(";", 1)[0];
      if (res.status !== 200 || cookie === undefined) throw new Error("login failed");
      return cookie;
    },
    async syncProject(id = 1) {
      gitlab.addProject(
        id,
        [restIssue(id, 1, "2025-01-01T10:00:00.000Z", { labels: ["priority::1"] })],
        { labels: [{ id: 1, name: "bug", color: "#f00", text_color: "#fff", description: null }] },
      );
      await engine.sync();
    },
    cleanup() {
      engine.stopScheduler();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}
