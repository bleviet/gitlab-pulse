/** Helpers for a graceful shutdown: wait for requests and for sync runs before the database closes. */

import type { InsightsEngine } from "@insights-for-gitlab/core";

/** The parts of `http.Server` used here; `Http2Server` has no connection helpers. */
export interface Closable {
  close(callback: (error?: Error) => void): unknown;
  closeIdleConnections?(): void;
  closeAllConnections?(): void;
}

/**
 * Stops accepting connections and resolves when every request has finished.
 * Keep-alive connections without a request are closed as they go idle; when
 * `timeoutMs` passes, the remaining connections are cut.
 *
 * @returns true when all requests finished in time
 */
export function closeServer(server: Closable, timeoutMs: number): Promise<boolean> {
  return new Promise((resolve) => {
    let forced = false;
    const timer = setTimeout(() => {
      forced = true;
      server.closeAllConnections?.();
    }, timeoutMs);
    const poll = setInterval(() => server.closeIdleConnections?.(), 50);
    server.close(() => {
      clearTimeout(timer);
      clearInterval(poll);
      resolve(!forced);
    });
    server.closeIdleConnections?.();
  });
}

export interface SyncTracker {
  /** Resolves true when no sync run is active, false when `timeoutMs` passes first. */
  idle(timeoutMs: number): Promise<boolean>;
}

/** Follows the engine's `started` and `finished` events, which cover scheduler runs too. */
export function trackSyncRuns(engine: InsightsEngine): SyncTracker {
  let active = 0;
  let waiting: (() => void)[] = [];
  engine.subscribe((event) => {
    if (event.type === "started") {
      active += 1;
    } else if (event.type === "finished") {
      active = Math.max(0, active - 1);
      if (active === 0) {
        const done = waiting;
        waiting = [];
        for (const resolve of done) resolve();
      }
    }
  });
  return {
    idle(timeoutMs) {
      if (active === 0) return Promise.resolve(true);
      return new Promise((resolve) => {
        const timer = setTimeout(() => {
          waiting = waiting.filter((fn) => fn !== done);
          resolve(false);
        }, timeoutMs);
        const done = (): void => {
          clearTimeout(timer);
          resolve(true);
        };
        waiting.push(done);
      });
    },
  };
}
