/** The Hono application: every route of the HTTP API on top of `InsightsEngine`. */

import { Hono } from "hono";
import { cors } from "hono/cors";

import { ISSUE_TEXT_HIT_LIMIT, checks } from "@insights-for-gitlab/core";
import type { InsightsEngine } from "@insights-for-gitlab/core";

import { AdminSessions, createAdminRoutes } from "./admin.js";
import { compress } from "./compress.js";
import { HttpError } from "./errors.js";
import { createIssuesRoutes } from "./issues.js";
import { createMcpRoutes } from "./mcp.js";
import { allowedMethods } from "./methods.js";
import { PipelineJobs } from "./pipeline.js";
import { createRulesRoutes } from "./rules.js";
import { mountStatic } from "./static.js";
import { fail } from "./validation.js";

/** Reported by `GET /api/health`; bump when a breaking API change ships. */
export const API_VERSION = "1";

const CORS_ORIGINS = ["http://localhost:5173", "http://127.0.0.1:5173"];
const DEFAULT_HEARTBEAT_MS = 15_000;

export interface AppConfig {
  /** `GITLAB_TOKEN`, or null when unset or empty. */
  gitlabToken: string | null;
  /** `GITLAB_DEFAULT_USER_TOKEN`, trimmed, or null when unset or blank. */
  defaultUserToken: string | null;
  adminPassword: string;
  /** Directory of the built SPA. */
  uiDist: string;
  /** `INSIGHTS_MCP_ALLOWED_ORIGINS`: browser origins allowed to call `/mcp`; requests without `Origin` always pass. */
  mcpAllowedOrigins?: string[];
  /** Server version for `GET /api/health`. */
  version: string;
  /** Interval of the SSE heartbeat comment; defaults to 15 s. */
  sseHeartbeatMs?: number;
  /** Aborted at shutdown to end the event streams, which never finish on their own. */
  shutdownSignal?: AbortSignal;
}

function syncEvents(engine: InsightsEngine, heartbeatMs: number, signals: AbortSignal[]): Response {
  const encoder = new TextEncoder();
  let cleanup = (): void => undefined;
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const send = (text: string): void => {
        try {
          controller.enqueue(encoder.encode(text));
        } catch {
          cleanup();
        }
      };
      const unsubscribe = engine.subscribe((event) => {
        send(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
      });
      const timer = setInterval(() => send(": heartbeat\n\n"), heartbeatMs);
      timer.unref();
      let closed = false;
      cleanup = (): void => {
        if (closed) return;
        closed = true;
        clearInterval(timer);
        unsubscribe();
        try {
          controller.close();
        } catch {
          // already closed or cancelled
        }
      };
      for (const signal of signals) {
        if (signal.aborted) cleanup();
        else signal.addEventListener("abort", cleanup, { once: true });
      }
      send(": connected\n\n");
    },
    cancel() {
      cleanup();
    },
  });
  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}

export function createApp(engine: InsightsEngine, config: AppConfig): Hono {
  const app = new Hono();
  const sessions = new AdminSessions();
  const jobs = new PipelineJobs(engine);

  app.use(compress);
  app.use(
    cors({
      origin: CORS_ORIGINS,
      credentials: true,
      allowMethods: ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    }),
  );

  app.onError((error, c) => {
    if (error instanceof HttpError) return c.json({ detail: error.detail }, error.status);
    console.error(error);
    return c.text("Internal Server Error", 500);
  });
  app.notFound((c) => {
    const allowed = allowedMethods(app, c.req.path);
    if (allowed !== null) {
      return c.json({ detail: "Method Not Allowed" }, 405, { Allow: allowed.join(", ") });
    }
    return c.json({ detail: "Not Found" }, 404);
  });

  app.get("/api/health", (c) =>
    c.json({ status: "ok", version: config.version, api_version: API_VERSION }),
  );
  app.get("/api/sync/status", async (c) => c.json(await engine.schedulerStatus()));
  app.get("/api/sync/events", (c) =>
    syncEvents(
      engine,
      config.sseHeartbeatMs ?? DEFAULT_HEARTBEAT_MS,
      config.shutdownSignal === undefined ? [c.req.raw.signal] : [c.req.raw.signal, config.shutdownSignal],
    ),
  );
  app.get("/api/dashboard", async (c) => c.json(await engine.getDashboard()));
  const searchQuery = (raw: string | undefined): string => {
    if (raw === undefined) {
      return fail([{ type: "missing", loc: ["query", "q"], msg: "Field required", input: null }]);
    }
    try {
      return checks.issueSearchText(raw, "The search text");
    } catch (error) {
      const msg = error instanceof Error ? error.message : "Invalid value";
      return fail([{ type: "value_error", loc: ["query", "q"], msg: `Value error, ${msg}`, input: raw, ctx: { error: {} } }]);
    }
  };
  app.get("/api/dashboard/search", async (c) => {
    const query = searchQuery(c.req.query("q"));
    if (c.req.query("snippets") === "false") {
      const ids = await engine.searchIssueTextIds(query, ISSUE_TEXT_HIT_LIMIT);
      return c.json({ hits: ids.map((id) => ({ id })) });
    }
    return c.json({ hits: await engine.searchIssueText(query) });
  });
  app.get("/api/dashboard/search/snippets", async (c) => {
    const query = searchQuery(c.req.query("q"));
    const raw = c.req.query("ids");
    if (raw === undefined) {
      return fail([{ type: "missing", loc: ["query", "ids"], msg: "Field required", input: null }]);
    }
    let ids: number[];
    try {
      ids = checks.snippetIds(raw.split(",").map(Number), "The issue ids");
    } catch (error) {
      const msg = error instanceof Error ? error.message : "Invalid value";
      return fail([{ type: "value_error", loc: ["query", "ids"], msg: `Value error, ${msg}`, input: raw, ctx: { error: {} } }]);
    }
    const found = await engine.issueTextSnippets(query, ids);
    const snippets: { id: number; snippet: string }[] = [];
    for (const id of new Set(ids)) {
      const snippet = found.get(id);
      if (snippet !== undefined) snippets.push({ id, snippet });
    }
    return c.json({ snippets });
  });

  app.route("/api/admin", createAdminRoutes(engine, sessions, jobs, config.adminPassword));
  app.route("/", createRulesRoutes(engine, sessions, jobs));
  app.route("/api/gitlab", createIssuesRoutes(engine, jobs, config));
  app.route("/", createMcpRoutes(engine, config.version, config.mcpAllowedOrigins ?? []));

  mountStatic(app, config.uiDist);
  return app;
}
