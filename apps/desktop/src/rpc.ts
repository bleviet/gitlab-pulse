/**
 * Adapts the core handlers to the UI's bridge contract: a core `HostError`
 * becomes the UI's `ApiError`, so its status and problems reach the UI.
 */

import { HostError } from "@insights-for-gitlab/core";
import type { TransportHandlers } from "@insights-for-gitlab/core";

import { ApiError } from "./shared";
import type { InsightsTransportHandlers } from "./shared";

export type HandlerMap = Record<string, (...params: never[]) => Promise<unknown>>;

/** Converts a core `HostError` into an `ApiError`; other errors pass through. */
export function toApiError(error: unknown): unknown {
  if (!(error instanceof HostError)) return error;
  return new ApiError(
    error.message,
    error.status,
    (error.problems ?? []).map((p) => ({ path: p.path, message: p.message })),
    error.conflict,
  );
}

/**
 * The bridge handlers for `handlers`. The first assignment is the compile-time
 * check that core's structural handler type matches the UI's bridge
 * contract (`InsightsTransportHandlers`).
 */
export function bridgeHandlers(handlers: TransportHandlers): HandlerMap {
  const contract: InsightsTransportHandlers = handlers;
  return withApiErrors(contract);
}

/** Wraps every function of `handlers` so its errors go through `toApiError`. */
export function withApiErrors(handlers: object): HandlerMap {
  const wrapped: HandlerMap = {};
  for (const [name, handler] of Object.entries(handlers)) {
    if (typeof handler !== "function") continue;
    const call = handler as (...params: unknown[]) => Promise<unknown>;
    wrapped[name] = async (...params: unknown[]) => {
      try {
        return await call(...params);
      } catch (error) {
        throw toApiError(error);
      }
    };
  }
  return wrapped;
}
