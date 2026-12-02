/** Admin session handling and the `/api/admin` login, status, and pipeline routes. */

import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

import type { Context } from "hono";
import { Hono } from "hono";
import { getCookie } from "hono/cookie";

import type { InsightsEngine } from "@insights-for-gitlab/core";

import { HttpError } from "./errors.js";
import type { PipelineJobs } from "./pipeline.js";
import { field, parseBody, str } from "./validation.js";

export const ADMIN_COOKIE_NAME = "insights_admin_session";

const COOKIE_SET_SUFFIX = "; HttpOnly; Path=/; SameSite=lax";
const COOKIE_DELETE =
  `${ADMIN_COOKIE_NAME}=""; expires=Thu, 01 Jan 1970 00:00:00 GMT; Max-Age=0; Path=/; SameSite=lax`;

/** In-memory store of valid admin session tokens. */
export class AdminSessions {
  private readonly tokens = new Set<string>();

  issue(): string {
    const token = randomBytes(32).toString("base64url");
    this.tokens.add(token);
    return token;
  }

  revoke(token: string): void {
    this.tokens.delete(token);
  }

  isValid(token: string | undefined): boolean {
    return token !== undefined && token !== "" && this.tokens.has(token);
  }

  /** @throws HttpError 401 unless the token belongs to an active session. */
  require(token: string | undefined): void {
    if (!this.isValid(token)) throw new HttpError(401, "Admin authentication required.");
  }
}

/** Constant-time comparison; hashing first makes the lengths equal. */
export function passwordMatches(given: string, expected: string): boolean {
  const digest = (value: string): Buffer => createHash("sha256").update(value, "utf8").digest();
  return timingSafeEqual(digest(given), digest(expected));
}

export function sessionToken(c: Context): string | undefined {
  return getCookie(c, ADMIN_COOKIE_NAME);
}

export function createAdminRoutes(
  engine: InsightsEngine,
  sessions: AdminSessions,
  jobs: PipelineJobs,
  adminPassword: string,
): Hono {
  const routes = new Hono();

  routes.get("/status", (c) => c.json({ authenticated: sessions.isValid(sessionToken(c)) }));

  routes.post("/login", async (c) => {
    const password = await parseBody(c, (o, loc, issues) => field(o, "password", loc, issues, str));
    if (!passwordMatches(password, adminPassword)) {
      throw new HttpError(401, "Invalid admin password.");
    }
    c.header("Set-Cookie", `${ADMIN_COOKIE_NAME}=${sessions.issue()}${COOKIE_SET_SUFFIX}`);
    return c.json({ authenticated: true });
  });

  routes.post("/logout", (c) => {
    const token = sessionToken(c);
    if (token) sessions.revoke(token);
    c.header("Set-Cookie", COOKIE_DELETE);
    return c.json({ authenticated: false });
  });

  routes.post("/run/collector", async (c) => {
    sessions.require(sessionToken(c));
    return c.json(await jobs.runCollector());
  });

  routes.post("/run/processor", async (c) => {
    sessions.require(sessionToken(c));
    return c.json(await jobs.runProcessor());
  });

  routes.post("/clear-cache", (c) => {
    sessions.require(sessionToken(c));
    engine.invalidate();
    return c.json({ ok: true });
  });

  return routes;
}
