import { afterEach, describe, expect, it, vi } from "vitest";

describe("description search in the static demo", () => {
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
      expect(await api.searchIssueTextIds("gateway")).toEqual({ hits: [] });
      expect(await api.fetchIssueTextSnippets("gateway", [1, 2])).toEqual({ snippets: [] });
      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
