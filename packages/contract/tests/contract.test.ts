/**
 * HTTP contract suite for `apps/server`. One group per row of the "HTTP API
 * Inventory" in docs/plan/unified-multi-variant.md. The server syncs from its
 * own instance of the mock GitLab.
 *
 * Group order matters: read-only groups run first; groups that write to
 * GitLab (drawer writes) or to the rule files run last, because they change
 * what later groups see.
 */

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { startContext, stopContext } from "../src/context.js";
import type { Ctx } from "../src/context.js";
import { unavailableReason } from "../src/servers.js";
import { adminAuth, adminPipeline } from "./groups/admin.js";
import { configuration } from "./groups/config.js";
import { issueEditing } from "./groups/issueEditing.js";
import { reactionsAndSuggestions } from "./groups/reactions.js";
import { gitlabMeAndTodos, gitlabUploads, gitlabUserAndDetail, gitlabWrites } from "./groups/gitlabLive.js";
import { dashboard, dashboardSearch, dashboardSearchSnippets, healthAndStatus, rulesRead, spaAndFallback } from "./groups/public.js";
import { rulesWrite } from "./groups/rulesWrite.js";

describe("server contract", () => {
  const unavailable = unavailableReason();
  if (unavailable !== null) {
    it.skip(`SKIPPED: ${unavailable}`, () => undefined);
    return;
  }

  let ctx: Ctx | undefined;
  const get = (): Ctx => {
    if (!ctx) throw new Error("server did not start");
    return ctx;
  };

  beforeAll(async () => {
    ctx = await startContext();
  });
  afterAll(async () => {
    await stopContext(ctx);
  });

  healthAndStatus(get);
  dashboard(get);
  dashboardSearch(get);
  dashboardSearchSnippets(get);
  rulesRead(get);
  spaAndFallback(get);
  adminAuth(get);
  adminPipeline(get);
  gitlabUserAndDetail(get);
  gitlabUploads(get);
  gitlabWrites(get);
  gitlabMeAndTodos(get);
  rulesWrite(get);
  issueEditing(get);
  reactionsAndSuggestions(get);
  configuration();

  describe("GET /api/sync/events", () => {
    it("streams server-sent events", async () => {
      const controller = new AbortController();
      const response = await fetch(`${get().server.baseUrl}/api/sync/events`, { signal: controller.signal });
      try {
        expect(response.status).toBe(200);
        expect(response.headers.get("content-type")).toMatch(/^text\/event-stream/);
      } finally {
        controller.abort();
      }
    });
  });
});
