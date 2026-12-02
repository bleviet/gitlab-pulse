import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useIssueTextHits } from "../useIssueTextHits";
import { useIssueTextSnippets } from "../useIssueTextSnippets";

const fetchIssueTextSnippets = vi.fn();
const searchIssueTextIds = vi.fn();

vi.mock("../api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../api")>()),
  fetchIssueTextSnippets: (query: string, ids: number[]) => fetchIssueTextSnippets(query, ids),
  searchIssueTextIds: (query: string) => searchIssueTextIds(query),
}));

const answer = (...items: [number, string][]) => ({ snippets: items.map(([id, snippet]) => ({ id, snippet })) });
const settle = () => act(async () => undefined);

describe("useIssueTextSnippets", () => {
  beforeEach(() => fetchIssueTextSnippets.mockReset());

  it("asks at once for the ids and returns the snippets by id", async () => {
    fetchIssueTextSnippets.mockResolvedValue(answer([3, "a"], [1, "b"]));
    const { result } = renderHook(() => useIssueTextSnippets("gateway", [3, 1]));
    expect(fetchIssueTextSnippets).toHaveBeenCalledWith("gateway", [3, 1]);
    await settle();
    expect([...result.current]).toEqual([
      [3, "a"],
      [1, "b"],
    ]);
  });

  it("does not ask without ids or without a searchable term", async () => {
    const { result, rerender } = renderHook(({ q, ids }) => useIssueTextSnippets(q, ids), {
      initialProps: { q: "gateway", ids: [] as number[] },
    });
    rerender({ q: "ab ~label", ids: [1] });
    await settle();
    expect(fetchIssueTextSnippets).not.toHaveBeenCalled();
    expect(result.current.size).toBe(0);
  });

  it("does not ask again for the same ids in a new array", async () => {
    fetchIssueTextSnippets.mockResolvedValue(answer([1, "a"]));
    const { rerender } = renderHook(({ ids }) => useIssueTextSnippets("gateway", ids), { initialProps: { ids: [1, 2] } });
    await settle();
    rerender({ ids: [1, 2] });
    await settle();
    expect(fetchIssueTextSnippets).toHaveBeenCalledTimes(1);
  });

  it("keeps the previous snippets while only the ids change, and clears them for a new query", async () => {
    let answerSecond: (value: unknown) => void = () => undefined;
    fetchIssueTextSnippets
      .mockResolvedValueOnce(answer([1, "a"]))
      .mockImplementationOnce(() => new Promise((resolve) => (answerSecond = resolve)))
      .mockResolvedValueOnce(answer([2, "c"]));
    const { result, rerender } = renderHook(({ q, ids }) => useIssueTextSnippets(q, ids), {
      initialProps: { q: "gateway", ids: [1] },
    });
    await settle();
    expect([...result.current.keys()]).toEqual([1]);

    rerender({ q: "gateway", ids: [1, 2] });
    expect([...result.current.keys()]).toEqual([1]);
    await act(async () => answerSecond(answer([1, "a"], [2, "b"])));
    expect([...result.current.keys()]).toEqual([1, 2]);

    rerender({ q: "gatewa", ids: [1, 2] });
    expect(result.current.size).toBe(0);
    await settle();
    expect([...result.current.keys()]).toEqual([2]);
  });

  it("drops an answer for an older request", async () => {
    let answerFirst: (value: unknown) => void = () => undefined;
    fetchIssueTextSnippets
      .mockImplementationOnce(() => new Promise((resolve) => (answerFirst = resolve)))
      .mockResolvedValueOnce(answer([2, "new"]));
    const { result, rerender } = renderHook(({ ids }) => useIssueTextSnippets("gateway", ids), {
      initialProps: { ids: [1] },
    });
    rerender({ ids: [2] });
    await settle();
    expect([...result.current.keys()]).toEqual([2]);

    await act(async () => answerFirst(answer([1, "old"])));
    expect([...result.current.keys()]).toEqual([2]);
  });

  it("keeps the current snippets when a request fails", async () => {
    fetchIssueTextSnippets.mockResolvedValueOnce(answer([1, "a"])).mockRejectedValueOnce(new Error("offline"));
    const { result, rerender } = renderHook(({ ids }) => useIssueTextSnippets("gateway", ids), {
      initialProps: { ids: [1] },
    });
    await settle();
    rerender({ ids: [1, 2] });
    await settle();
    expect([...result.current.keys()]).toEqual([1]);
  });

  it("asks again when the dashboard data changes", async () => {
    fetchIssueTextSnippets.mockResolvedValueOnce(answer([1, "old"])).mockResolvedValueOnce(answer([1, "new"]));
    const { result, rerender } = renderHook(({ v }) => useIssueTextSnippets("gateway", [1], v), {
      initialProps: { v: "t1" },
    });
    await settle();
    rerender({ v: "t2" });
    await settle();
    expect(fetchIssueTextSnippets).toHaveBeenCalledTimes(2);
    expect(result.current.get(1)).toBe("new");
  });
});

describe("snippets driven by the hit answers", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    fetchIssueTextSnippets.mockReset();
    searchIssueTextIds.mockReset();
  });
  afterEach(() => vi.useRealTimers());

  it("sends no snippet request for a typed query until its hits arrive", async () => {
    let answerSecond: (value: unknown) => void = () => undefined;
    searchIssueTextIds
      .mockResolvedValueOnce({ hits: [{ id: 1 }] })
      .mockImplementationOnce(() => new Promise((resolve) => (answerSecond = resolve)));
    fetchIssueTextSnippets.mockResolvedValue(answer([1, "a"]));
    const { result, rerender } = renderHook(
      ({ q }) => {
        const hits = useIssueTextHits(q);
        return useIssueTextSnippets(hits.query, hits.ids);
      },
      { initialProps: { q: "gateway" } },
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(260);
    });
    expect(fetchIssueTextSnippets).toHaveBeenCalledTimes(1);
    expect(fetchIssueTextSnippets).toHaveBeenLastCalledWith("gateway", [1]);

    rerender({ q: "gatewa" });
    rerender({ q: "gatewas" });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(260);
    });
    expect(fetchIssueTextSnippets).toHaveBeenCalledTimes(1);
    expect([...result.current.keys()]).toEqual([1]);

    await act(async () => answerSecond({ hits: [{ id: 1 }, { id: 2 }] }));
    expect(fetchIssueTextSnippets).toHaveBeenCalledTimes(2);
    expect(fetchIssueTextSnippets).toHaveBeenLastCalledWith("gatewas", [1, 2]);
  });
});
