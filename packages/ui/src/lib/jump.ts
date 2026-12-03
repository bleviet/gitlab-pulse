/**
 * Jump to an issue by typing text, modelled on flash.nvim and EasyMotion: the typed text finds the
 * issues, and a single-letter label on each issue that is on screen picks one. Pure: no DOM.
 */

import type { IssueItem } from "./types";

/** The characters a label can be, in the order they are handed out (home row first). */
export const JUMP_ALPHABET = "asdfghjklqwertyuiopzxcvbnm";

/** The marks the table and the board draw while the jump prompt is open. */
export interface JumpMarks {
  query: string;
  /** Issue id to the label shown on its row or card. */
  labels: ReadonlyMap<number, string>;
}

/** The texts a query is matched against: the title, the reference and the assignee. */
function fields(issue: IssueItem): string[] {
  const found = [issue.title, `#${issue.iid}`];
  if (issue.assignee) found.push(issue.assignee);
  return found.map((field) => field.toLowerCase());
}

/** True when the query is a case-insensitive substring of the title, the reference or the assignee. An empty query matches nothing. */
export function matchesQuery(issue: IssueItem, query: string): boolean {
  if (query === "") return false;
  const needle = query.toLowerCase();
  return fields(issue).some((field) => field.includes(needle));
}

/** The ids of the issues that match, in the order given. */
export function findMatches(issues: readonly IssueItem[], query: string): number[] {
  return issues.filter((issue) => matchesQuery(issue, query)).map((issue) => issue.id);
}

/** The characters that would extend the query into a longer match of some issue. */
export function continuingChars(issues: readonly IssueItem[], query: string): Set<string> {
  const next = new Set<string>();
  if (query === "") return next;
  const needle = query.toLowerCase();
  for (const issue of issues) {
    for (const field of fields(issue)) {
      let at = field.indexOf(needle);
      while (at >= 0) {
        const char = field[at + needle.length];
        if (char !== undefined) next.add(char);
        at = field.indexOf(needle, at + 1);
      }
    }
  }
  return next;
}

/**
 * One label per match, in the order given, from the alphabet without the characters that continue
 * the query: typing such a character must keep extending the query. Matches beyond the alphabet get none.
 */
export function assignLabels(
  matchIds: readonly number[],
  continuing: ReadonlySet<string>,
): Map<number, string> {
  const free = [...JUMP_ALPHABET].filter((char) => !continuing.has(char));
  const labels = new Map<number, string>();
  matchIds.forEach((id, index) => {
    const label = free[index];
    if (label !== undefined) labels.set(id, label);
  });
  return labels;
}

/**
 * The match to go to from `from` in `order` (the issue ids as displayed), wrapping around. With
 * `inclusive` the issue `from` itself counts. Without a position it starts at the first (or, going
 * back, the last) issue. Null when nothing matches.
 */
export function pickMatch(
  order: readonly number[],
  matches: ReadonlySet<number>,
  from: number | null,
  direction: 1 | -1,
  inclusive: boolean,
): number | null {
  const count = order.length;
  const at = from === null ? -1 : order.indexOf(from);
  const start = at < 0 ? (direction === 1 ? 0 : count - 1) : at + (inclusive ? 0 : direction);
  for (let step = 0; step < count; step++) {
    const id = order[(((start + step * direction) % count) + count) % count];
    if (id !== undefined && matches.has(id)) return id;
  }
  return null;
}

/** The text cut into parts, the ones that match the query marked as hits. */
export function splitHits(text: string, query: string): { text: string; hit: boolean }[] {
  const needle = query.toLowerCase();
  const lower = text.toLowerCase();
  if (needle === "" || lower.length !== text.length || !lower.includes(needle)) return [{ text, hit: false }];
  const parts: { text: string; hit: boolean }[] = [];
  let from = 0;
  for (let at = lower.indexOf(needle); at >= 0; at = lower.indexOf(needle, from)) {
    if (at > from) parts.push({ text: text.slice(from, at), hit: false });
    parts.push({ text: text.slice(at, at + needle.length), hit: true });
    from = at + needle.length;
  }
  if (from < text.length) parts.push({ text: text.slice(from), hit: false });
  return parts;
}

/** "3 matches", "1 match" or "No match". */
export function matchCountLabel(count: number): string {
  return count === 0 ? "No match" : `${count} ${count === 1 ? "match" : "matches"}`;
}

/** The edges of a box on screen, as `getBoundingClientRect` reports them. */
export interface ViewRect {
  top: number;
  bottom: number;
  left: number;
  right: number;
}

/** The area all the boxes share. It is empty (top above bottom is not guaranteed) when they do not overlap; `idsInView` then finds nothing. */
export function intersectRects(rects: readonly ViewRect[]): ViewRect {
  return rects.reduce((a, b) => ({
    top: Math.max(a.top, b.top),
    bottom: Math.min(a.bottom, b.bottom),
    left: Math.max(a.left, b.left),
    right: Math.min(a.right, b.right),
  }));
}

/** The ids whose box touches the viewport, in the order given: the issues a label can be seen on. */
export function idsInView(items: readonly { id: number; rect: ViewRect }[], viewport: ViewRect): number[] {
  return items
    .filter(
      ({ rect }) =>
        rect.bottom >= viewport.top &&
        rect.top <= viewport.bottom &&
        rect.right >= viewport.left &&
        rect.left <= viewport.right,
    )
    .map((item) => item.id);
}
