/**
 * HTTP contract suite, run once per server under test. One group per row of
 * the "HTTP API Inventory" in docs/plan/unified-multi-variant.md. Both servers
 * sync from their own instance of the same mock GitLab, so the expectations
 * below are written once and hold for both.
 *
 * Group order matters: read-only groups run first; groups that write to
 * GitLab (drawer writes) or to the rule files run last, because they change
 * what later groups see.
 */

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { startContext, stopContext } from "../src/context.js";
import type { Ctx } from "../src/context.js";
import { unavailableReason } from "../src/servers.js";
import type { Target } from "../src/servers.js";
import { adminAuth, adminPipeline } from "./groups/admin.js";
import { configuration } from "./groups/config.js";
import { issueEditing } from "./groups/issueEditing.js";
import { gitlabUploads, gitlabUserAndDetail, gitlabWrites } from "./groups/gitlabLive.js";
import { dashboard, healthAndStatus, rulesRead, spaAndFallback } from "./groups/public.js";
import { rulesWrite } from "./groups/rulesWrite.js";

const TARGETS: Target[] = ["python", "ts"];

describe.each(TARGETS)("%s server contract", (target) => {
  const unavailable = unavailableReason(target);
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
    ctx = await startContext(target);
  });
  afterAll(async () => {
    await stopContext(ctx);
  });

  healthAndStatus(get);
  dashboard(get);
  rulesRead(get);
  spaAndFallback(get, target);
  adminAuth(get);
  adminPipeline(get);
  gitlabUserAndDetail(get);
  gitlabUploads(get, target);
  gitlabWrites(get);
  rulesWrite(get);
  issueEditing(get, target);
  configuration(target);

  if (target === "ts") {
    describe("GET /api/sync/events (TypeScript server only)", () => {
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
  }
});
