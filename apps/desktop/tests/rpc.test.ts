import { HostError } from "@insights-for-gitlab/core";
import { describe, expect, it } from "vitest";

import { toApiError, withApiErrors } from "../src/rpc";
import { handleRpcRequest } from "../src/shared";

describe("error conversion", () => {
  it("carries the status, problems and conflict of a HostError to the webview", async () => {
    const conflict = { field: "weight", current: 5 } as const;
    expect(toApiError(new HostError(409, "changed", undefined, conflict))).toMatchObject({
      name: "ApiError",
      status: 409,
      conflict,
    });
    const handlers = withApiErrors({
      fail: async () => Promise.reject(new HostError(409, "changed", undefined, conflict)),
    });
    const response = await handleRpcRequest(handlers, { kind: "insights-rpc", id: 1, method: "fail", params: [] });
    expect(response).toMatchObject({ ok: false, error: { status: 409, message: "changed", conflict } });
  });

  it("passes other errors through", () => {
    const plain = new Error("x");
    expect(toApiError(plain)).toBe(plain);
  });
});
