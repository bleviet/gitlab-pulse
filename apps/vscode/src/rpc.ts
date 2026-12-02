/**
 * The bridge between the webview's RPC envelope and the core handlers: the
 * envelope is checked before any handler runs, and a core `HostError` becomes
 * the UI's `ApiError` so its status and problems reach the webview.
 */

import { HostError } from "@insights-for-gitlab/core";
import type { TransportHandlers } from "@insights-for-gitlab/core";

import { ApiError } from "./shared";
import type { InsightsRpcRequest, InsightsTransportHandlers } from "./shared";

export type HandlerMap = Record<string, (...params: never[]) => Promise<unknown>>;

export type ParsedRequest =
  | { ok: true; request: InsightsRpcRequest }
  /** `id` is set when the message carried a usable id, so the webview can be answered. */
  | { ok: false; id: number | null; message: string };

/** Accepts only `{kind: "insights-rpc", id: safe integer, method: string, params: array}`. */
export function parseRpcRequest(message: unknown): ParsedRequest | null {
  if (typeof message !== "object" || message === null) return null;
  const { kind, id, method, params } = message as Record<string, unknown>;
  if (kind !== "insights-rpc") return null;
  const usableId = typeof id === "number" && Number.isSafeInteger(id) ? id : null;
  if (usableId === null) return { ok: false, id: null, message: "The request id must be an integer." };
  if (typeof method !== "string" || method === "") {
    return { ok: false, id: usableId, message: "The request method must be a string." };
  }
  if (!Array.isArray(params)) {
    return { ok: false, id: usableId, message: "The request params must be an array." };
  }
  return { ok: true, request: { kind: "insights-rpc", id: usableId, method, params } };
}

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
