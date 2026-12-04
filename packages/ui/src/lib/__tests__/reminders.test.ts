import { afterEach, describe, expect, it, vi } from "vitest";
import {
  addDays,
  dueReminders,
  formatLongDate,
  formatShortDate,
  hasUnknownVersion,
  isDateKey,
  isDue,
  loadReminders,
  MAX_NOTE_LENGTH,
  parseReminders,
  quickPicks,
  removeReminder,
  REMINDERS_STORAGE_KEY,
  saveReminders,
  serializeReminders,
  setReminder,
  snoozeReminder,
  type Reminder,
} from "../reminders";

const stored = (items: unknown[], v: unknown = 1) => JSON.stringify({ v, items });

describe("parseReminders", () => {
  it("returns an empty list for nothing, bad JSON, another version or the wrong shape", () => {
    expect(parseReminders(null)).toEqual([]);
    expect(parseReminders("{nope")).toEqual([]);
    expect(parseReminders("42")).toEqual([]);
    expect(parseReminders(stored([{ issueId: 1, date: "2026-12-09" }], 2))).toEqual([]);
    expect(parseReminders(JSON.stringify({ v: 1, items: "x" }))).toEqual([]);
  });

  it("drops invalid entries and keeps the valid ones", () => {
    const items = parseReminders(
      stored([
        { issueId: 1, date: "2026-12-09", note: "  call Ada  ", ref: "g/p#1", title: "T" },
        { issueId: "2", date: "2026-12-09" },
        { issueId: 3, date: "2026-02-31" },
        { issueId: 4, date: "9 Dec" },
        { issueId: 1.5, date: "2026-12-09" },
        null,
        "x",
        { issueId: 5, date: "2026-12-10", note: 7, ref: "" },
      ]),
    );
    expect(items).toEqual([
      { issueId: 1, date: "2026-12-09", note: "call Ada", ref: "g/p#1", title: "T" },
      { issueId: 5, date: "2026-12-10" },
    ]);
  });

  it("keeps one reminder per issue and limits the note", () => {
    const items = parseReminders(
      stored([
        { issueId: 1, date: "2026-12-09" },
        { issueId: 1, date: "2026-12-12" },
        { issueId: 2, date: "2026-12-12", note: "x".repeat(300) },
      ]),
    );
    expect(items.map((r) => r.issueId)).toEqual([1, 2]);
    expect(items[0]?.date).toBe("2026-12-09");
    expect(items[1]?.note).toHaveLength(MAX_NOTE_LENGTH);
  });

  it("round-trips through serializeReminders", () => {
    const items: Reminder[] = [{ issueId: 1, date: "2026-12-09", note: "n", ref: "g/p#1", title: "T" }];
    expect(parseReminders(serializeReminders(items))).toEqual(items);
  });
});

describe("storage helpers", () => {
  afterEach(() => {
    localStorage.clear();
    vi.restoreAllMocks();
  });

  it("saves under the key and loads again", () => {
    saveReminders([{ issueId: 1, date: "2026-12-09" }]);
    expect(JSON.parse(localStorage.getItem(REMINDERS_STORAGE_KEY) ?? "")).toEqual({
      v: 1,
      items: [{ issueId: 1, date: "2026-12-09" }],
    });
    expect(loadReminders()).toEqual([{ issueId: 1, date: "2026-12-09" }]);
  });

  it("writes nothing for an empty list when nothing is stored", () => {
    saveReminders([]);
    expect(localStorage.getItem(REMINDERS_STORAGE_KEY)).toBeNull();
  });

  it("never overwrites a value of an unknown version", () => {
    const v2 = JSON.stringify({ v: 2, entries: [] });
    localStorage.setItem(REMINDERS_STORAGE_KEY, v2);
    saveReminders([{ issueId: 1, date: "2026-12-09" }]);
    expect(localStorage.getItem(REMINDERS_STORAGE_KEY)).toBe(v2);
    expect(hasUnknownVersion(v2)).toBe(true);
    expect(hasUnknownVersion("{nope")).toBe(false);
    expect(hasUnknownVersion(stored([]))).toBe(false);
    expect(hasUnknownVersion(null)).toBe(false);
  });

  it("never throws when the storage is not available", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("denied");
    });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("denied");
    });
    expect(loadReminders()).toEqual([]);
    expect(() => saveReminders([{ issueId: 1, date: "2026-12-09" }])).not.toThrow();
  });
});

describe("set, replace, remove", () => {
  it("replaces the reminder of an issue", () => {
    const first = setReminder([], { issueId: 1, date: "2026-12-09", note: "a" });
    const second = setReminder(first, { issueId: 2, date: "2026-12-10" });
    const third = setReminder(second, { issueId: 1, date: "2026-12-20" });
    expect(third).toEqual([
      { issueId: 2, date: "2026-12-10" },
      { issueId: 1, date: "2026-12-20" },
    ]);
    expect(first).toHaveLength(1);
  });

  it("trims the note, limits it to 140 characters and drops an empty one", () => {
    expect(setReminder([], { issueId: 1, date: "2026-12-09", note: "  hi  " })[0]?.note).toBe("hi");
    expect(setReminder([], { issueId: 1, date: "2026-12-09", note: "y".repeat(200) })[0]?.note).toHaveLength(140);
    expect(setReminder([], { issueId: 1, date: "2026-12-09", note: "   " })[0]).toEqual({
      issueId: 1,
      date: "2026-12-09",
    });
  });

  it("ignores a reminder with an invalid date", () => {
    expect(setReminder([], { issueId: 1, date: "tomorrow" })).toEqual([]);
  });

  it("removes by issue id", () => {
    const items = [
      { issueId: 1, date: "2026-12-09" },
      { issueId: 2, date: "2026-12-10" },
    ];
    expect(removeReminder(items, 1)).toEqual([{ issueId: 2, date: "2026-12-10" }]);
    expect(removeReminder(items, 9)).toEqual(items);
  });
});

describe("isDue and dueReminders", () => {
  it("is due on the day and after it", () => {
    expect(isDue({ date: "2026-12-09" }, "2026-12-08")).toBe(false);
    expect(isDue({ date: "2026-12-09" }, "2026-12-09")).toBe(true);
    expect(isDue({ date: "2026-12-09" }, "2026-12-10")).toBe(true);
  });

  it("lists the due ones by date", () => {
    const items = [
      { issueId: 3, date: "2026-12-09" },
      { issueId: 1, date: "2026-12-07" },
      { issueId: 2, date: "2026-12-20" },
      { issueId: 4, date: "2026-12-07" },
    ];
    expect(dueReminders(items, "2026-12-09").map((r) => r.issueId)).toEqual([1, 4, 3]);
  });
});

describe("snoozeReminder", () => {
  it("moves a due reminder to days after today", () => {
    const items = [{ issueId: 1, date: "2026-12-01", note: "n" }];
    expect(snoozeReminder(items, 1, 1, "2026-12-09")).toEqual([{ issueId: 1, date: "2026-12-10", note: "n" }]);
    expect(snoozeReminder(items, 1, 7, "2026-12-30")[0]?.date).toBe("2027-01-06");
  });

  it("counts from its own date when that is still ahead, and leaves other issues alone", () => {
    const items = [
      { issueId: 1, date: "2026-12-12" },
      { issueId: 2, date: "2026-12-01" },
    ];
    const next = snoozeReminder(items, 1, 1, "2026-12-09");
    expect(next[0]?.date).toBe("2026-12-13");
    expect(next[1]).toEqual(items[1]);
  });
});

describe("quickPicks", () => {
  it("gives tomorrow, next Monday and a week from a Wednesday", () => {
    expect(quickPicks("2026-12-09")).toEqual({
      tomorrow: "2026-12-10",
      nextMonday: "2026-12-14",
      inAWeek: "2026-12-16",
    });
  });

  it("makes next Monday tomorrow on a Sunday", () => {
    expect(quickPicks("2026-12-13")).toMatchObject({ tomorrow: "2026-12-14", nextMonday: "2026-12-14" });
  });

  it("makes next Monday seven days away on a Monday", () => {
    expect(quickPicks("2026-12-14")).toMatchObject({ tomorrow: "2026-12-15", nextMonday: "2026-12-21" });
  });

  it("crosses month and year ends and Saturday", () => {
    expect(quickPicks("2026-12-31")).toMatchObject({ tomorrow: "2027-01-01", nextMonday: "2027-01-04" });
    expect(quickPicks("2026-12-12")).toMatchObject({ nextMonday: "2026-12-14" });
  });
});

describe("date helpers", () => {
  it("validates calendar days", () => {
    expect(isDateKey("2026-12-09")).toBe(true);
    expect(isDateKey("2026-13-01")).toBe(false);
    expect(isDateKey("2026-2-1")).toBe(false);
    expect(isDateKey(20261209)).toBe(false);
    expect(addDays("2028-02-28", 1)).toBe("2028-02-29");
  });

  it("formats a local day without a time zone shift", () => {
    expect(formatShortDate("2026-12-09")).toBe("Dec 9");
    expect(formatLongDate("2026-12-09")).toBe("December 9");
  });
});
