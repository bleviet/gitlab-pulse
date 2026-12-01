import { afterEach, describe, expect, it, vi } from "vitest";

describe("searchIssueText in the static demo", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it("finds nothing and sends no request", async () => {
    vi.stubEnv("MODE", "demo");
    vi.resetModules();
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    try {
      const api = await import("../api");
      expect(api.IS_DEMO).toBe(true);
      expect(await api.searchIssueText("gateway")).toEqual({ hits: [] });
      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
