import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { getLocalDateKey } from "./standup";
import {
  loadReminders,
  removeReminder,
  REMINDERS_STORAGE_KEY,
  saveReminders,
  setReminder,
  snoozeReminder,
  type Reminder,
  type RemindersApi,
} from "./reminders";

/** Added to the wait for midnight, so the timer never fires before the date has changed. */
const MIDNIGHT_MARGIN_MS = 1000;

/**
 * The reminders of this device. Only a change made by the user (set, remove, snooze) is written
 * to the storage; loading, and a change from another tab arriving through the `storage` event,
 * never write, so a value this release cannot read stays as it is. `today` follows the local
 * calendar: it is read again at the next local midnight, and when the page gets focus back or
 * becomes visible (a timer can be late in a sleeping tab).
 */
export function useReminders(): RemindersApi {
  const [items, setItems] = useState<Reminder[]>(loadReminders);
  const itemsRef = useRef(items);
  const [today, setToday] = useState(() => getLocalDateKey());

  useEffect(() => {
    const reload = (event: StorageEvent) => {
      if (event.key !== null && event.key !== REMINDERS_STORAGE_KEY) return;
      itemsRef.current = loadReminders();
      setItems(itemsRef.current);
    };
    const refreshToday = () => setToday(getLocalDateKey());
    let timer: number | undefined;
    const scheduleMidnight = () => {
      const now = new Date();
      const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
      timer = window.setTimeout(() => {
        refreshToday();
        scheduleMidnight();
      }, midnight.getTime() - now.getTime() + MIDNIGHT_MARGIN_MS);
    };
    scheduleMidnight();
    window.addEventListener("storage", reload);
    window.addEventListener("focus", refreshToday);
    document.addEventListener("visibilitychange", refreshToday);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("storage", reload);
      window.removeEventListener("focus", refreshToday);
      document.removeEventListener("visibilitychange", refreshToday);
    };
  }, []);

  const commit = useCallback((update: (prev: Reminder[]) => Reminder[]) => {
    itemsRef.current = update(itemsRef.current);
    setItems(itemsRef.current);
    saveReminders(itemsRef.current);
  }, []);

  const set = useCallback((reminder: Reminder) => commit((prev) => setReminder(prev, reminder)), [commit]);
  const remove = useCallback((issueId: number) => commit((prev) => removeReminder(prev, issueId)), [commit]);
  const snooze = useCallback(
    (issueId: number, days: number) =>
      commit((prev) => snoozeReminder(prev, issueId, days, getLocalDateKey())),
    [commit],
  );
  const byIssue = useMemo(() => new Map(items.map((item) => [item.issueId, item])), [items]);

  return useMemo(
    () => ({ items, byIssue, today, set, remove, snooze }),
    [items, byIssue, today, set, remove, snooze],
  );
}
