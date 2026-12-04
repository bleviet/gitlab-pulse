import { getLocalDateKey } from "./standup";

/**
 * A personal reminder on an issue. It is stored on this device only (see `REMINDERS_STORAGE_KEY`).
 *
 * `date` is a day in the user's own calendar (YYYY-MM-DD, local time), not a timestamp: "remind me
 * on 9 December" means the 9th wherever the user is, so it is compared and stored as a local date
 * key like the standup marks. AGENTS rule 7 (UTC) is about timestamps stored from GitLab.
 */
export interface Reminder {
  issueId: number;
  date: string;
  /** Trimmed, at most `MAX_NOTE_LENGTH` characters. */
  note?: string;
  /** A snapshot for display when the issue is no longer in the dashboard data, e.g. `group/project#12`. */
  ref?: string;
  title?: string;
}

export const REMINDERS_STORAGE_KEY = "insights_reminders";
export const MAX_NOTE_LENGTH = 140;

const STORAGE_VERSION = 1;
const DATE_KEY = /^(\d{4})-(\d{2})-(\d{2})$/;

/** Whether `value` is a real calendar day written as YYYY-MM-DD. */
export function isDateKey(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const match = DATE_KEY.exec(value);
  if (!match) return false;
  const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  return getLocalDateKey(date) === value;
}

/** The local date key `days` after `key`; the calendar day is moved, so a DST change does not matter. */
export function addDays(key: string, days: number): string {
  const match = DATE_KEY.exec(key);
  if (!match) return key;
  return getLocalDateKey(new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]) + days));
}

export interface QuickPicks {
  tomorrow: string;
  /** The Monday after `today`: tomorrow on a Sunday, in seven days on a Monday. */
  nextMonday: string;
  inAWeek: string;
}

export function quickPicks(today: string = getLocalDateKey()): QuickPicks {
  const match = DATE_KEY.exec(today);
  const weekday = match ? new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3])).getDay() : 0;
  const untilMonday = ((8 - weekday) % 7) || 7;
  return {
    tomorrow: addDays(today, 1),
    nextMonday: addDays(today, untilMonday),
    inAWeek: addDays(today, 7),
  };
}

export function isDue(reminder: Pick<Reminder, "date">, today: string = getLocalDateKey()): boolean {
  return reminder.date <= today;
}

/** The due reminders, earliest date first. */
export function dueReminders(items: readonly Reminder[], today: string = getLocalDateKey()): Reminder[] {
  return items
    .filter((reminder) => isDue(reminder, today))
    .sort((a, b) => a.date.localeCompare(b.date) || a.issueId - b.issueId);
}

function cleanText(value: unknown, max: number): string | undefined {
  if (typeof value !== "string") return undefined;
  const text = value.trim().slice(0, max).trim();
  return text === "" ? undefined : text;
}

function normalize(candidate: unknown): Reminder | null {
  if (typeof candidate !== "object" || candidate === null) return null;
  const { issueId, date, note, ref, title } = candidate as Record<string, unknown>;
  if (typeof issueId !== "number" || !Number.isInteger(issueId) || !isDateKey(date)) return null;
  const reminder: Reminder = { issueId, date };
  const cleanNote = cleanText(note, MAX_NOTE_LENGTH);
  const cleanRef = cleanText(ref, 200);
  const cleanTitle = cleanText(title, 300);
  if (cleanNote !== undefined) reminder.note = cleanNote;
  if (cleanRef !== undefined) reminder.ref = cleanRef;
  if (cleanTitle !== undefined) reminder.title = cleanTitle;
  return reminder;
}

/** Reads the stored text; bad JSON, another version and invalid entries give an empty list or are dropped. */
export function parseReminders(raw: string | null): Reminder[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null) return [];
    const { v, items } = parsed as { v?: unknown; items?: unknown };
    if (v !== STORAGE_VERSION || !Array.isArray(items)) return [];
    const seen = new Set<number>();
    const result: Reminder[] = [];
    for (const candidate of items) {
      const reminder = normalize(candidate);
      if (reminder && !seen.has(reminder.issueId)) {
        seen.add(reminder.issueId);
        result.push(reminder);
      }
    }
    return result;
  } catch {
    return [];
  }
}

export function serializeReminders(items: readonly Reminder[]): string {
  return JSON.stringify({ v: STORAGE_VERSION, items });
}

export function loadReminders(): Reminder[] {
  try {
    return parseReminders(localStorage.getItem(REMINDERS_STORAGE_KEY));
  } catch {
    return [];
  }
}

/** A stored value that is JSON with a version this code does not know (written by a newer release). */
export function hasUnknownVersion(raw: string | null): boolean {
  if (!raw) return false;
  try {
    const parsed: unknown = JSON.parse(raw);
    return typeof parsed === "object" && parsed !== null && "v" in parsed && parsed.v !== STORAGE_VERSION;
  } catch {
    return false;
  }
}

/** Writes the list. A value of an unknown version is never overwritten: it stays for the release that wrote it. */
export function saveReminders(items: readonly Reminder[]): void {
  try {
    const stored = localStorage.getItem(REMINDERS_STORAGE_KEY);
    if (hasUnknownVersion(stored)) return;
    if (stored === null && items.length === 0) return;
    const text = serializeReminders(items);
    if (stored !== text) localStorage.setItem(REMINDERS_STORAGE_KEY, text);
  } catch {
    // ignore storage restriction
  }
}

/** Sets the reminder of an issue; an existing one is replaced. An invalid reminder changes nothing. */
export function setReminder(items: readonly Reminder[], reminder: Reminder): Reminder[] {
  const next = normalize(reminder);
  if (!next) return [...items];
  return [...items.filter((item) => item.issueId !== next.issueId), next];
}

export function removeReminder(items: readonly Reminder[], issueId: number): Reminder[] {
  return items.filter((item) => item.issueId !== issueId);
}

/** Moves the reminder to `days` after today (after its own date when that is still ahead). */
export function snoozeReminder(
  items: readonly Reminder[],
  issueId: number,
  days: number,
  today: string = getLocalDateKey(),
): Reminder[] {
  return items.map((item) =>
    item.issueId === issueId ? { ...item, date: addDays(item.date > today ? item.date : today, days) } : item,
  );
}

function localDate(key: string): Date {
  const match = DATE_KEY.exec(key);
  return match ? new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3])) : new Date(NaN);
}

/** "Dec 9", for chips and buttons. */
export function formatShortDate(key: string): string {
  return localDate(key).toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

/** "December 9", for labels read by screen readers and tooltips. */
export function formatLongDate(key: string): string {
  return localDate(key).toLocaleDateString("en-US", { month: "long", day: "numeric" });
}

/** Everything the UI needs to read and change the reminders. */
export interface RemindersApi {
  items: readonly Reminder[];
  byIssue: ReadonlyMap<number, Reminder>;
  today: string;
  set: (reminder: Reminder) => void;
  remove: (issueId: number) => void;
  snooze: (issueId: number, days: number) => void;
}

export const NO_REMINDERS: RemindersApi = {
  items: [],
  byIssue: new Map(),
  today: "",
  set: () => undefined,
  remove: () => undefined,
  snooze: () => undefined,
};
