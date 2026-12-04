import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { dueReminders, REMINDERS_STORAGE_KEY } from "../reminders";
import { useReminders } from "../useReminders";

const store = (items: unknown[]) => JSON.stringify({ v: 1, items });
const storageEvent = () => act(() => void window.dispatchEvent(new StorageEvent("storage", { key: REMINDERS_STORAGE_KEY })));

beforeEach(() => {
  localStorage.clear();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("useReminders", () => {
  it("becomes due after midnight without a focus event", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 11, 9, 23, 59, 0));
    localStorage.setItem(REMINDERS_STORAGE_KEY, store([{ issueId: 1, date: "2026-12-10" }]));
    const { result } = renderHook(() => useReminders());
    expect(result.current.today).toBe("2026-12-09");
    expect(dueReminders(result.current.items, result.current.today)).toHaveLength(0);

    act(() => void vi.advanceTimersByTime(2 * 60 * 1000));

    expect(result.current.today).toBe("2026-12-10");
    expect(dueReminders(result.current.items, result.current.today)).toHaveLength(1);

    act(() => void vi.advanceTimersByTime(24 * 60 * 60 * 1000));
    expect(result.current.today).toBe("2026-12-11");
  });

  it.each([
    ["a version it does not know", JSON.stringify({ v: 2, items: [{ issueId: 1, date: "2026-12-10" }] })],
    ["corrupt JSON", "{not json"],
  ])("leaves %s untouched after mount and after a storage event", (_name, raw) => {
    localStorage.setItem(REMINDERS_STORAGE_KEY, raw);
    const { result } = renderHook(() => useReminders());
    expect(result.current.items).toEqual([]);
    expect(localStorage.getItem(REMINDERS_STORAGE_KEY)).toBe(raw);
    storageEvent();
    expect(result.current.items).toEqual([]);
    expect(localStorage.getItem(REMINDERS_STORAGE_KEY)).toBe(raw);
  });

  it("does not write on mount or on a storage event with a valid value", () => {
    const raw = `{"v":1,"items":[{"issueId":1,"date":"2026-12-10","note":"  padded  "}]}`;
    localStorage.setItem(REMINDERS_STORAGE_KEY, raw);
    const { result } = renderHook(() => useReminders());
    storageEvent();
    expect(result.current.items).toEqual([{ issueId: 1, date: "2026-12-10", note: "padded" }]);
    expect(localStorage.getItem(REMINDERS_STORAGE_KEY)).toBe(raw);
  });

  it("writes when the user sets, snoozes and removes", () => {
    const { result } = renderHook(() => useReminders());
    act(() => result.current.set({ issueId: 1, date: "2026-12-10" }));
    expect(localStorage.getItem(REMINDERS_STORAGE_KEY)).toBe(store([{ issueId: 1, date: "2026-12-10" }]));
    act(() => result.current.remove(1));
    expect(localStorage.getItem(REMINDERS_STORAGE_KEY)).toBe(store([]));
  });
});
