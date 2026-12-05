import { useEffect, useState } from "react";

/** The rows per page of the merge request and to-do tables. */
const LIST_PAGE_SIZE = 20;

const UTC_DAY = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });

/** A timestamp as a UTC calendar day, like the date columns of the issue table; the text itself when it is not a date. */
export function dayLabel(iso: string): string {
  const ms = Date.parse(iso);
  return Number.isNaN(ms) ? iso : UTC_DAY.format(ms);
}

/** A timestamp as epoch milliseconds; 0 when it is not a date, so it sorts as the oldest. */
export function timeMs(iso: string): number {
  const ms = Date.parse(iso);
  return Number.isNaN(ms) ? 0 : ms;
}

/** Whether every word of `query` is part of one of the `fields`, ignoring case; an empty query matches. */
export function matchesText(query: string, fields: readonly (string | null)[]): boolean {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return true;
  const text = fields.join("\n").toLowerCase();
  return words.every((word) => text.includes(word));
}

/** The distinct non-empty values, sorted for a select. */
export function sortedUnique(values: Iterable<string | null>): string[] {
  return [...new Set([...values].filter((value): value is string => Boolean(value)))].sort((a, b) =>
    a.localeCompare(b),
  );
}

export interface Paging {
  size: number;
  /** The page shown, 0-based, never past the last one. */
  page: number;
  pages: number;
  /** The first and one past the last row of the page, over all rows. */
  start: number;
  stop: number;
  total: number;
  setPage: (page: number) => void;
}

/**
 * Paging over `total` rows, LIST_PAGE_SIZE per page. The page starts over when `resetKey` changes
 * (a filter or a sort); one past the last page, after rows were removed, shows the last page.
 */
export function usePaging(total: number, resetKey: string): Paging {
  const size = LIST_PAGE_SIZE;
  const [page, setPageState] = useState(0);
  useEffect(() => setPageState(0), [resetKey]);
  const pages = Math.max(1, Math.ceil(total / size));
  const shown = Math.min(page, pages - 1);
  const start = shown * size;
  return { size, page: shown, pages, start, stop: Math.min(start + size, total), total, setPage: setPageState };
}
