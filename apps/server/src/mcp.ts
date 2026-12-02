/**
 * `POST /mcp`: the read-only MCP server over Streamable HTTP, JSON response
 * mode. Same exposure as `/api/dashboard`. Browsers always send `Origin` on
 * cross-origin and DNS-rebinding requests, so a request that carries one is
 * refused unless it is allowlisted; MCP clients are not browsers and send none.
 */

import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";

import { INVALID_REQUEST, createMcpHandler, handleMcpPost, jsonRpcError } from "@insights-for-gitlab/core";
import type { InsightsEngine } from "@insights-for-gitlab/core";

const MAX_BODY_BYTES = 1024 * 1024;

export function createMcpRoutes(engine: InsightsEngine, version: string, allowedOrigins: readonly string[]): Hono {
  const routes = new Hono();
  const handler = createMcpHandler(engine, { version });

  routes.use("/mcp", async (c, next) => {
    const origin = c.req.header("Origin");
    if (origin !== undefined && !allowedOrigins.includes(origin)) {
      return c.json(jsonRpcError(null, INVALID_REQUEST, "Origin not allowed."), 403);
    }
    await next();
  });
  routes.post(
    "/mcp",
    bodyLimit({
      maxSize: MAX_BODY_BYTES,
      onError: (c) => c.json(jsonRpcError(null, INVALID_REQUEST, "The body is too large."), 413),
    }),
    async (c) => {
      const reply = await handleMcpPost(handler, await c.req.text(), c.req.header("MCP-Protocol-Version"));
      return reply.body === null ? c.body(null, 202) : c.json(reply.body, reply.status);
    },
  );
  routes.on(["GET", "DELETE"], "/mcp", (c) => c.body(null, 405, { Allow: "POST" }));
  return routes;
}
