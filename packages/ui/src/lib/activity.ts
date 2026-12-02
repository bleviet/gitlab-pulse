import type {
  GitLabUser,
  IssueDetail,
  IssueEvent,
  IssueLabel,
  IssueNote,
  IssueNotesPage,
  IssueReaction,
} from "./types";

export type ActivityFilter = "all" | "comments" | "history";
export type ActivityOrder = "oldest" | "newest";

export interface ActivityView {
  filter: ActivityFilter;
  order: ActivityOrder;
}

interface EntryBase {
  key: string;
  created_at: string;
}

/** One line or card of the drawer timeline. */
export type ActivityEntry =
  | (EntryBase & { kind: "comment"; note: IssueNote; replies: IssueNote[] })
  | (EntryBase & { kind: "system"; note: IssueNote })
  | (EntryBase & { kind: "labels"; user: GitLabUser | null; added: IssueLabel[]; removed: IssueLabel[] })
  | (EntryBase & { kind: "milestone"; user: GitLabUser | null; action: "add" | "remove"; title: string | null })
  | (EntryBase & { kind: "state"; user: GitLabUser | null; state: "closed" | "reopened"; source: string | null });

export const DEFAULT_ACTIVITY_VIEW: ActivityView = { filter: "all", order: "oldest" };

const VIEW_KEY = "insights_issue_activity_view";
const FILTERS: readonly ActivityFilter[] = ["all", "comments", "history"];
const ORDERS: readonly ActivityOrder[] = ["oldest", "newest"];

/** The saved filter and order; a missing or unreadable value gives the defaults. */
export function loadActivityView(): ActivityView {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(VIEW_KEY) ?? "null");
    if (typeof value === "object" && value !== null && "filter" in value && "order" in value) {
      const { filter, order } = value;
      return {
        filter: FILTERS.find((f) => f === filter) ?? DEFAULT_ACTIVITY_VIEW.filter,
        order: ORDERS.find((o) => o === order) ?? DEFAULT_ACTIVITY_VIEW.order,
      };
    }
  } catch {
    // unreadable storage or JSON: use the defaults
  }
  return DEFAULT_ACTIVITY_VIEW;
}

export function saveActivityView(view: ActivityView): void {
  try {
    localStorage.setItem(VIEW_KEY, JSON.stringify(view));
  } catch {
    // ignore storage restriction
  }
}

/**
 * What identifies a note across fetches. GitLab changes the gid of a comment that gets a reply
 * (`Note/831` becomes `DiscussionNote/831`) but not its numeric id, so `id` alone would list it twice.
 */
export function noteKey(note: IssueNote): string {
  return note.note_id === null ? note.id : `note:${note.note_id}`;
}

type TimelineItem = { ms: number } & ({ note: IssueNote } | { event: IssueEvent });

const timeOf = (iso: string): number => {
  const ms = Date.parse(iso);
  return Number.isNaN(ms) ? 0 : ms;
};

/**
 * Merges the notes and resource events into one timeline. Label events of the
 * same user within the same second (one edit in GitLab) become one entry.
 * `filter` keeps comments, history (system notes and events) or both. The
 * comments of one discussion form one entry: the first is the thread start,
 * the later ones are its `replies`, oldest first.
 */
export function buildActivity(
  notes: readonly IssueNote[],
  events: readonly IssueEvent[] | null,
  { filter, order }: ActivityView,
): ActivityEntry[] {
  const items: TimelineItem[] = [
    ...notes
      .filter((note) => (filter === "all" ? true : filter === "comments" ? !note.system : note.system))
      .map((note) => ({ ms: timeOf(note.created_at), note })),
    ...(filter === "comments" ? [] : (events ?? []).map((event) => ({ ms: timeOf(event.created_at), event }))),
  ].sort((a, b) => a.ms - b.ms);

  const entries: ActivityEntry[] = [];
  const threads = new Map<string, Extract<ActivityEntry, { kind: "comment" }>>();
  let group: { entry: Extract<ActivityEntry, { kind: "labels" }>; username: string | null; second: number } | null = null;
  for (const item of items) {
    if ("note" in item) {
      const { note } = item;
      group = null;
      const base = { key: `note-${note.id}`, created_at: note.created_at, note };
      if (note.system) {
        entries.push({ kind: "system", ...base });
        continue;
      }
      const thread = note.discussion_id === null ? undefined : threads.get(note.discussion_id);
      if (thread) {
        const key = noteKey(note);
        if (![thread.note, ...thread.replies].some((seen) => noteKey(seen) === key)) thread.replies.push(note);
        continue;
      }
      const entry: Extract<ActivityEntry, { kind: "comment" }> = { kind: "comment", ...base, replies: [] };
      if (note.discussion_id !== null) threads.set(note.discussion_id, entry);
      entries.push(entry);
      continue;
    }
    const { event } = item;
    if (event.kind === "label") {
      const label = event.label ?? { name: "deleted label", color: "", text_color: "" };
      const username = event.user?.username ?? null;
      const second = Math.floor(item.ms / 1000);
      if (group && group.username === username && group.second === second) {
        (event.action === "add" ? group.entry.added : group.entry.removed).push(label);
      } else {
        const entry: Extract<ActivityEntry, { kind: "labels" }> = {
          kind: "labels",
          key: `label-${event.id}`,
          created_at: event.created_at,
          user: event.user,
          added: event.action === "add" ? [label] : [],
          removed: event.action === "remove" ? [label] : [],
        };
        entries.push(entry);
        group = { entry, username, second };
      }
      continue;
    }
    group = null;
    entries.push(
      event.kind === "milestone"
        ? {
            kind: "milestone",
            key: `milestone-${event.id}`,
            created_at: event.created_at,
            user: event.user,
            action: event.action,
            title: event.milestone?.title ?? null,
          }
        : {
            kind: "state",
            key: `state-${event.id}`,
            created_at: event.created_at,
            user: event.user,
            state: event.state,
            source: event.source,
          },
    );
  }
  return order === "newest" ? entries.reverse() : entries;
}

/**
 * `fresh`, a detail GitLab just returned (its newest notes only), with the older
 * notes `prior` had loaded kept in front of it and the paging fields of `prior`.
 * The note with the `noteKey` `omit` is dropped (deleted in GitLab). The kept note with the `noteKey`
 * `edited.id` takes the new `edited.body`; its `body_html` stays, because only a note on the fresh page comes back rendered.
 * The kept note with the `noteKey` `reacted.id` takes `reacted.reactions`, for the same reason.
 */
export function keepOlderNotes(
  prior: IssueDetail | null,
  fresh: IssueDetail,
  {
    omit = null,
    edited = null,
    reacted = null,
  }: {
    omit?: string | null;
    edited?: { id: string; body: string } | null;
    reacted?: { id: string; reactions: IssueReaction[] } | null;
  } = {},
): IssueDetail {
  const first = fresh.notes[0];
  if (!prior || !first) return fresh;
  const known = new Set(fresh.notes.map(noteKey));
  const kept = prior.notes
    .filter((note) => noteKey(note) !== omit && !known.has(noteKey(note)) && note.created_at <= first.created_at)
    .map((note) => (noteKey(note) === edited?.id ? { ...note, body: edited.body } : note))
    .map((note) => (noteKey(note) === reacted?.id ? { ...note, reactions: reacted.reactions } : note));
  if (kept.length === 0) return fresh;
  return {
    ...fresh,
    notes: [...kept, ...fresh.notes],
    notes_truncated: prior.notes_truncated,
    notes_cursor: prior.notes_cursor,
  };
}

/** `detail` with the older notes of `page` in front, without the ones it has, and the paging fields of `page`. */
export function prependNotes(detail: IssueDetail, page: IssueNotesPage): IssueDetail {
  const known = new Set(detail.notes.map(noteKey));
  return {
    ...detail,
    notes: [...page.notes.filter((note) => !known.has(noteKey(note))), ...detail.notes],
    notes_truncated: page.notes_truncated,
    notes_cursor: page.notes_cursor,
  };
}

/** "label" or "labels" for the count in "added ~a ~b labels". */
export function labelNoun(count: number): string {
  return count === 1 ? "label" : "labels";
}

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;
const UNITS: readonly [Intl.RelativeTimeFormatUnit, number][] = [
  ["year", 365 * DAY_MS],
  ["month", 30 * DAY_MS],
  ["day", DAY_MS],
  ["hour", HOUR_MS],
  ["minute", MINUTE_MS],
];
const relative = new Intl.RelativeTimeFormat("en", { numeric: "always" });

/** "2 months ago" style age of `iso` at `nowMs`; the input itself when it is not a date. */
export function formatRelative(iso: string, nowMs: number): string {
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return iso;
  const age = nowMs - ms;
  for (const [unit, size] of UNITS) {
    if (age >= size) return relative.format(-Math.floor(age / size), unit);
  }
  return "just now";
}

/** Up to two capital letters from the first and last word of a name, for the local avatar. */
export function initials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  const first = words[0];
  const last = words.length > 1 ? words[words.length - 1] : undefined;
  return [first, last].map((word) => (word ? Array.from(word)[0] : "")).join("").toUpperCase() || "?";
}
