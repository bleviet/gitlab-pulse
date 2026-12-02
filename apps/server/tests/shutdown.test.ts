import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

import type { InsightsEngine, InsightsEvent, InsightsListener } from "@insights-for-gitlab/core";
import { describe, expect, it } from "vitest";

import { closeServer, trackSyncRuns } from "../src/shutdown.js";
import { makeHarness, restIssue } from "./harness.js";

const delay = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

describe("closeServer", () => {
  it("waits for an in-flight request and closes idle keep-alive connections", async () => {
    const server = createServer((_, res) => {
      setTimeout(() => res.end("done"), 150);
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;
    const request = fetch(`http://127.0.0.1:${port}/`).then((r) => r.text());
    await delay(30);
    const closed = closeServer(server, 5000);
    expect(await request).toBe("done");
    expect(await closed).toBe(true);
    await expect(fetch(`http://127.0.0.1:${port}/`)).rejects.toThrow();
  });

  it("cuts requests that outlast the timeout", async () => {
    const server = createServer(() => undefined);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;
    const request = fetch(`http://127.0.0.1:${port}/`).catch(() => "cut");
    await delay(30);
    expect(await closeServer(server, 100)).toBe(false);
    expect(await request).toBe("cut");
  });
});

describe("trackSyncRuns", () => {
  function fakeEngine(): { engine: InsightsEngine; emit: (event: InsightsEvent) => void } {
    const listeners = new Set<InsightsListener>();
    const engine = { subscribe: (l: InsightsListener) => (listeners.add(l), () => listeners.delete(l)) } as unknown as InsightsEngine;
    return { engine, emit: (event) => listeners.forEach((l) => l(event)) };
  }
  const summary = { synced_projects: [], skipped_projects: [], failed_projects: [], reconciled_projects: [], updated_issues: 0, deleted_issues: 0 };

  it("is idle until a run starts and resolves when it finishes", async () => {
    const { engine, emit } = fakeEngine();
    const tracker = trackSyncRuns(engine);
    expect(await tracker.idle(10)).toBe(true);
    emit({ type: "started" });
    const waiting = tracker.idle(1000);
    emit({ type: "finished", success: true, summary });
    expect(await waiting).toBe(true);
  });

  it("gives up after the timeout", async () => {
    const { engine, emit } = fakeEngine();
    const tracker = trackSyncRuns(engine);
    emit({ type: "started" });
    expect(await tracker.idle(20)).toBe(false);
  });

  it("tracks a real sync", async () => {
    const h = await makeHarness();
    try {
      h.gitlab.addProject(1, [restIssue(1, 1, "2025-01-01T10:00:00.000Z")]);
      const tracker = trackSyncRuns(h.engine);
      const sync = h.engine.sync();
      expect(await tracker.idle(5000)).toBe(true);
      await sync;
      expect((await h.engine.getDashboard()).issues).toHaveLength(1);
    } finally {
      h.cleanup();
    }
  });
});

describe("shutdown signal", () => {
  it("ends event streams", async () => {
    const controller = new AbortController();
    const s = await makeHarness({ shutdownSignal: controller.signal });
    try {
      const res = await s.request("/api/sync/events");
      const reader = (res.body as ReadableStream<Uint8Array>).getReader();
      await reader.read();
      controller.abort();
      await expect(reader.read()).resolves.toMatchObject({ done: true });
    } finally {
      s.cleanup();
    }
  });
});
