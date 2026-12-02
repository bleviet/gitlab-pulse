import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useIssueTextHits } from "../useIssueTextHits";

const searchIssueTextIds = vi.fn();

vi.mock("../api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../api")>()),
  searchIssueTextIds: (query: string) => searchIssueTextIds(query),
}));

const flush = () => act(async () => {
  await vi.advanceTimersByTimeAsync(260);
});

const answer = (...ids: number[]) => ({ hits: ids.map((id) => ({ id })) });

describe("useIssueTextHits", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    searchIssueTextIds.mockReset();
  });
  afterEach(() => vi.useRealTimers());

  it("asks once typing pauses and keeps the hit order", async () => {
    searchIssueTextIds.mockResolvedValue(answer(7, 3));
    const { result, rerender } = renderHook(({ q }) => useIssueTextHits(q), { initialProps: { q: "gat" } });
    rerender({ q: "gate" });
    rerender({ q: "gatew" });
    expect(searchIssueTextIds).not.toHaveBeenCalled();

    await flush();
    expect(searchIssueTextIds).toHaveBeenCalledTimes(1);
    expect(searchIssueTextIds).toHaveBeenCalledWith("gatew");
    expect(result.current.ids).toEqual([7, 3]);
    expect(result.current.query).toBe("gatew");
  });

  it("does not ask for queries without a searchable term", async () => {
    const { result } = renderHook(() => useIssueTextHits("ab ~label"));
    await flush();
    expect(searchIssueTextIds).not.toHaveBeenCalled();
    expect(result.current.ids).toHaveLength(0);
  });

  it("drops an answer that arrives after the query changed", async () => {
    let answerFirst: (value: unknown) => void = () => undefined;
    searchIssueTextIds
      .mockImplementationOnce(() => new Promise((resolve) => (answerFirst = resolve)))
      .mockResolvedValueOnce(answer(2));
    const { result, rerender } = renderHook(({ q }) => useIssueTextHits(q), { initialProps: { q: "first" } });
    await flush();
    rerender({ q: "second" });
    await flush();
    expect(result.current.ids).toEqual([]);

    await act(async () => answerFirst(answer(1)));
    expect(searchIssueTextIds).toHaveBeenCalledTimes(2);
    expect(searchIssueTextIds).toHaveBeenLastCalledWith("second");
    expect(result.current.ids).toEqual([2]);
  });

  it("sends a query typed while a request is pending only after it settles, skipping intermediate ones", async () => {
    let answerFirst: (value: unknown) => void = () => undefined;
    searchIssueTextIds
      .mockImplementationOnce(() => new Promise((resolve) => (answerFirst = resolve)))
      .mockResolvedValueOnce(answer(3));
    const { result, rerender } = renderHook(({ q }) => useIssueTextHits(q), { initialProps: { q: "first" } });
    await flush();
    expect(searchIssueTextIds).toHaveBeenCalledTimes(1);

    rerender({ q: "second" });
    await flush();
    rerender({ q: "third" });
    await flush();
    expect(searchIssueTextIds).toHaveBeenCalledTimes(1);

    await act(async () => answerFirst(answer(1)));
    expect(searchIssueTextIds).toHaveBeenCalledTimes(2);
    expect(searchIssueTextIds).toHaveBeenLastCalledWith("third");
    expect(result.current.ids).toEqual([3]);
  });

  it("does not send a waiting query that stopped being searchable", async () => {
    let answerFirst: (value: unknown) => void = () => undefined;
    searchIssueTextIds.mockImplementationOnce(() => new Promise((resolve) => (answerFirst = resolve)));
    const { result, rerender } = renderHook(({ q }) => useIssueTextHits(q), { initialProps: { q: "first" } });
    await flush();
    rerender({ q: "second" });
    await flush();
    rerender({ q: "ab" });
    await act(async () => answerFirst(answer(1)));
    expect(searchIssueTextIds).toHaveBeenCalledTimes(1);
    expect(result.current.ids).toEqual([]);
  });

  it("keeps the query of the hits on screen until the new answer arrives", async () => {
    let answerSecond: (value: unknown) => void = () => undefined;
    searchIssueTextIds
      .mockResolvedValueOnce(answer(1))
      .mockImplementationOnce(() => new Promise((resolve) => (answerSecond = resolve)));
    const { result, rerender } = renderHook(({ q }) => useIssueTextHits(q), { initialProps: { q: "first" } });
    await flush();
    const shown = result.current;
    expect(shown.query).toBe("first");

    rerender({ q: "firsts" });
    await flush();
    expect(result.current).toBe(shown);

    await act(async () => answerSecond(answer(1, 2)));
    expect(result.current).toEqual({ ids: [1, 2], query: "firsts" });
  });

  it("returns the same empty hits object every time", async () => {
    const { result, rerender } = renderHook(({ q }) => useIssueTextHits(q), { initialProps: { q: "ab" } });
    const empty = result.current;
    rerender({ q: "cd" });
    expect(result.current).toBe(empty);
    expect(empty).toEqual({ ids: [], query: "" });
  });

  it("is not stuck when the search throws synchronously", async () => {
    searchIssueTextIds
      .mockImplementationOnce(() => {
        throw new URIError("URI malformed");
      })
      .mockResolvedValueOnce(answer(5));
    const { result, rerender } = renderHook(({ q }) => useIssueTextHits(q), { initialProps: { q: "first" } });
    await flush();
    expect(result.current.ids).toEqual([]);

    rerender({ q: "second" });
    await flush();
    expect(searchIssueTextIds).toHaveBeenLastCalledWith("second");
    expect(result.current.ids).toEqual([5]);
  });

  it("sends the same query again after a pending request when the dashboard data changes meanwhile", async () => {
    let answerFirst: (value: unknown) => void = () => undefined;
    searchIssueTextIds
      .mockImplementationOnce(() => new Promise((resolve) => (answerFirst = resolve)))
      .mockResolvedValueOnce(answer(1, 2));
    const { result, rerender } = renderHook(({ v }) => useIssueTextHits("first", v), { initialProps: { v: "t1" } });
    await flush();
    rerender({ v: "t2" });
    await flush();
    expect(searchIssueTextIds).toHaveBeenCalledTimes(1);

    await act(async () => answerFirst(answer(1)));
    expect(searchIssueTextIds).toHaveBeenCalledTimes(2);
    expect(searchIssueTextIds).toHaveBeenLastCalledWith("first");
    expect(result.current.ids).toEqual([1, 2]);
  });

  it("keeps the previous hits while a refined query waits for its answer, and ignores failures", async () => {
    searchIssueTextIds.mockResolvedValueOnce(answer(1)).mockRejectedValueOnce(new Error("offline"));
    const { result, rerender } = renderHook(({ q }) => useIssueTextHits(q), { initialProps: { q: "first" } });
    await flush();
    expect(result.current.ids).toHaveLength(1);

    rerender({ q: "firsts" });
    expect(result.current.ids).toEqual([1]);
    await flush();
    expect(result.current.ids).toEqual([1]);
  });

  it("drops the hits at once when the query has no searchable term", async () => {
    searchIssueTextIds.mockResolvedValue(answer(1));
    const { result, rerender } = renderHook(({ q }) => useIssueTextHits(q), { initialProps: { q: "first" } });
    await flush();
    expect(result.current.ids).toHaveLength(1);

    rerender({ q: "fi" });
    expect(result.current.ids).toHaveLength(0);
    rerender({ q: "first" });
    expect(result.current.ids).toHaveLength(0);
  });

  it("asks again when the dashboard data changes", async () => {
    searchIssueTextIds.mockResolvedValueOnce(answer(1)).mockResolvedValueOnce(answer(1, 2));
    const { result, rerender } = renderHook(({ v }) => useIssueTextHits("first", v), { initialProps: { v: "t1" } });
    await flush();
    expect(result.current.ids).toEqual([1]);

    rerender({ v: "t1" });
    await flush();
    expect(searchIssueTextIds).toHaveBeenCalledTimes(1);

    rerender({ v: "t2" });
    await flush();
    expect(searchIssueTextIds).toHaveBeenCalledTimes(2);
    expect(result.current.ids).toEqual([1, 2]);
  });
});
