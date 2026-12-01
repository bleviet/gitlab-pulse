import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useIssueTextHits } from "../useIssueTextHits";

const searchIssueText = vi.fn();

vi.mock("../api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../api")>()),
  searchIssueText: (query: string) => searchIssueText(query),
}));

const flush = () => act(async () => {
  await vi.advanceTimersByTimeAsync(260);
});

describe("useIssueTextHits", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    searchIssueText.mockReset();
  });
  afterEach(() => vi.useRealTimers());

  it("asks once typing pauses and keeps the hit order", async () => {
    searchIssueText.mockResolvedValue({
      hits: [
        { id: 7, snippet: "x" },
        { id: 3, snippet: "y" },
      ],
    });
    const { result, rerender } = renderHook(({ q }) => useIssueTextHits(q), { initialProps: { q: "gat" } });
    rerender({ q: "gate" });
    rerender({ q: "gatew" });
    expect(searchIssueText).not.toHaveBeenCalled();

    await flush();
    expect(searchIssueText).toHaveBeenCalledTimes(1);
    expect(searchIssueText).toHaveBeenCalledWith("gatew");
    expect([...result.current]).toEqual([
      [7, "x"],
      [3, "y"],
    ]);
  });

  it("does not ask for queries without a searchable term", async () => {
    const { result } = renderHook(() => useIssueTextHits("ab ~label"));
    await flush();
    expect(searchIssueText).not.toHaveBeenCalled();
    expect(result.current.size).toBe(0);
  });

  it("drops an answer that arrives after the query changed", async () => {
    let answerFirst: (value: unknown) => void = () => undefined;
    searchIssueText
      .mockImplementationOnce(() => new Promise((resolve) => (answerFirst = resolve)))
      .mockResolvedValueOnce({ hits: [{ id: 2, snippet: "new" }] });
    const { result, rerender } = renderHook(({ q }) => useIssueTextHits(q), { initialProps: { q: "first" } });
    await flush();
    rerender({ q: "second" });
    await flush();
    expect([...result.current.keys()]).toEqual([2]);

    await act(async () => answerFirst({ hits: [{ id: 1, snippet: "old" }] }));
    expect([...result.current.keys()]).toEqual([2]);
  });

  it("keeps the previous hits while a refined query waits for its answer, and ignores failures", async () => {
    searchIssueText.mockResolvedValueOnce({ hits: [{ id: 1, snippet: "a" }] }).mockRejectedValueOnce(new Error("offline"));
    const { result, rerender } = renderHook(({ q }) => useIssueTextHits(q), { initialProps: { q: "first" } });
    await flush();
    expect(result.current.size).toBe(1);

    rerender({ q: "firsts" });
    expect([...result.current.keys()]).toEqual([1]);
    await flush();
    expect([...result.current.keys()]).toEqual([1]);
  });

  it("drops the hits at once when the query has no searchable term", async () => {
    searchIssueText.mockResolvedValue({ hits: [{ id: 1, snippet: "a" }] });
    const { result, rerender } = renderHook(({ q }) => useIssueTextHits(q), { initialProps: { q: "first" } });
    await flush();
    expect(result.current.size).toBe(1);

    rerender({ q: "fi" });
    expect(result.current.size).toBe(0);
    rerender({ q: "first" });
    expect(result.current.size).toBe(0);
  });

  it("asks again when the dashboard data changes", async () => {
    searchIssueText
      .mockResolvedValueOnce({ hits: [{ id: 1, snippet: "old" }] })
      .mockResolvedValueOnce({ hits: [{ id: 1, snippet: "new" }] });
    const { result, rerender } = renderHook(({ v }) => useIssueTextHits("first", v), { initialProps: { v: "t1" } });
    await flush();
    expect(result.current.get(1)).toBe("old");

    rerender({ v: "t1" });
    await flush();
    expect(searchIssueText).toHaveBeenCalledTimes(1);

    rerender({ v: "t2" });
    await flush();
    expect(searchIssueText).toHaveBeenCalledTimes(2);
    expect(result.current.get(1)).toBe("new");
  });
});
