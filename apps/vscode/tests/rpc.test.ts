import { HostError } from "@insights-for-gitlab/core";
import { describe, expect, it } from "vitest";

import { bridgeHandlers, parseRpcRequest, toApiError, withApiErrors } from "../src/rpc";
import { handleRpcRequest } from "../src/shared";
import { failingHandlers } from "../src/session";

describe("RPC envelope", () => {
  it("accepts a well-formed request", () => {
    expect(parseRpcRequest({ kind: "insights-rpc", id: 3, method: "fetchRules", params: [1] })).toEqual({
      ok: true,
      request: { kind: "insights-rpc", id: 3, method: "fetchRules", params: [1] },
    });
  });

  it("ignores messages that are not RPC requests", () => {
    for (const message of [null, undefined, 5, "x", [], { kind: "other" }, { id: 1 }]) {
      expect(parseRpcRequest(message), String(message)).toBeNull();
    }
  });

  it("rejects a malformed envelope, keeping the id when it can answer", () => {
    const base = { kind: "insights-rpc", id: 4, method: "m", params: [] };
    expect(parseRpcRequest({ ...base, id: "4" })).toMatchObject({ ok: false, id: null });
    expect(parseRpcRequest({ ...base, id: 1.5 })).toMatchObject({ ok: false, id: null });
    expect(parseRpcRequest({ ...base, id: 2 ** 60 })).toMatchObject({ ok: false, id: null });
    expect(parseRpcRequest({ ...base, method: 7 })).toMatchObject({ ok: false, id: 4 });
    expect(parseRpcRequest({ ...base, method: "" })).toMatchObject({ ok: false, id: 4 });
    expect(parseRpcRequest({ ...base, params: "x" })).toMatchObject({ ok: false, id: 4 });
    expect(parseRpcRequest({ ...base, params: { length: 0 } })).toMatchObject({ ok: false, id: 4 });
  });
});

describe("error conversion", () => {
  it("turns a HostError into an ApiError with status and problems", () => {
    const error = toApiError(new HostError(422, "bad", [{ path: "team", message: "no" }]));
    expect(error).toMatchObject({ name: "ApiError", status: 422, message: "bad", problems: [{ path: "team", message: "no" }] });
    const plain = new Error("x");
    expect(toApiError(plain)).toBe(plain);
  });

  it("carries the conflict of a refused issue write to the webview", async () => {
    const conflict = { field: "title", current: "Theirs" } as const;
    const handlers = withApiErrors({
      fail: async () => Promise.reject(new HostError(409, "changed", undefined, conflict)),
    });
    const response = await handleRpcRequest(handlers, { kind: "insights-rpc", id: 1, method: "fail", params: [] });
    expect(response).toMatchObject({ ok: false, error: { status: 409, message: "changed", conflict } });
    expect(toApiError(new HostError(409, "changed", undefined, conflict))).toMatchObject({ conflict });
  });

  it("reaches the webview with the status over the RPC dispatcher", async () => {
    const handlers = withApiErrors({ fail: async () => Promise.reject(new HostError(409, "conflict")) });
    const response = await handleRpcRequest(handlers, { kind: "insights-rpc", id: 1, method: "fail", params: [] });
    expect(response).toMatchObject({ ok: false, error: { status: 409, message: "conflict" } });
  });

  it("does not expose inherited properties as methods", async () => {
    const handlers = bridgeHandlers(failingHandlers("no profile", 409));
    const response = await handleRpcRequest(handlers, {
      kind: "insights-rpc",
      id: 2,
      method: "constructor",
      params: [],
    });
    expect(response).toMatchObject({ ok: false, error: { status: 404 } });
    const known = await handleRpcRequest(handlers, { kind: "insights-rpc", id: 3, method: "fetchDashboard", params: [] });
    expect(known).toMatchObject({ ok: false, error: { status: 409, message: "no profile" } });
  });
});
