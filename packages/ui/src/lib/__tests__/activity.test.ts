import { beforeEach, describe, expect, it } from "vitest";
import {
  buildActivity,
  DEFAULT_ACTIVITY_VIEW,
  formatRelative,
  initials,
  keepOlderNotes,
  labelNoun,
  loadActivityView,
  noteKey,
  prependNotes,
  saveActivityView,
} from "../activity";
import type { GitLabUser, IssueDetail, IssueEvent, IssueNote } from "../types";

const ada: GitLabUser = { name: "Ada Lovelace", username: "ada", avatar_url: null, web_url: null };
const bob: GitLabUser = { name: "Bob", username: "bob", avatar_url: null, web_url: null };
const bug = { name: "bug", color: "#d9534f", text_color: "#fff" };
const ui = { name: "ui", color: "#0000ff", text_color: "#fff" };

const note = (id: string, created_at: string, system = false, discussion_id: string | null = `d${id}`): IssueNote => ({
  id,
  note_id: Number(id.replace(/\D/g, "")) || 1,
  discussion_id,
  author: ada,
  body: id,
  body_html: `<p>${id}</p>`,
  system,
  created_at,
  can_edit: false,
});

const label = (
  id: number,
  created_at: string,
  action: "add" | "remove",
  l: typeof bug | null,
  user: GitLabUser | null = ada,
): IssueEvent => ({ kind: "label", id, created_at, user, action, label: l });

const ALL = DEFAULT_ACTIVITY_VIEW;

describe("buildActivity", () => {
  it("merges notes and events oldest first, notes before events at the same time", () => {
    const entries = buildActivity(
      [note("2", "2026-01-03T00:00:00Z"), note("1", "2026-01-01T00:00:00Z", true)],
      [
        { kind: "state", id: 5, created_at: "2026-01-03T00:00:00Z", user: bob, state: "closed", source: "!12" },
        { kind: "milestone", id: 6, created_at: "2026-01-02T00:00:00Z", user: bob, action: "add", milestone: { title: "v1.2" } },
      ],
      ALL,
    );
    expect(entries.map((e) => [e.kind, e.key])).toEqual([
      ["system", "note-1"],
      ["milestone", "milestone-6"],
      ["comment", "note-2"],
      ["state", "state-5"],
    ]);
  });

  it("collapses label events of one user within one second and keeps order, newest first reverses", () => {
    const events = [
      label(1, "2026-01-01T10:00:00.100Z", "add", bug),
      label(2, "2026-01-01T10:00:00.900Z", "add", ui),
      label(3, "2026-01-01T10:00:00.950Z", "remove", { name: "old", color: "#000", text_color: "#fff" }),
    ];
    const [entry, ...rest] = buildActivity([], events, ALL);
    expect(rest).toEqual([]);
    expect(entry).toMatchObject({ kind: "labels", key: "label-1", added: [bug, ui], removed: [{ name: "old" }] });
    expect(buildActivity([], events, { filter: "all", order: "newest" })).toHaveLength(1);
  });

  it("does not collapse label events of other users, other seconds, or across a comment", () => {
    const entries = buildActivity(
      [note("c", "2026-01-01T10:00:00.500Z")],
      [
        label(1, "2026-01-01T10:00:00.100Z", "add", bug),
        label(2, "2026-01-01T10:00:00.200Z", "add", ui, bob),
        label(3, "2026-01-01T10:00:00.700Z", "add", ui),
        label(4, "2026-01-01T10:00:01.100Z", "add", bug),
      ],
      ALL,
    );
    expect(entries.map((e) => e.kind)).toEqual(["labels", "labels", "comment", "labels", "labels"]);
  });

  it("names a deleted label and keeps a null user", () => {
    const [entry] = buildActivity([], [label(1, "2026-01-01T00:00:00Z", "add", null, null)], ALL);
    expect(entry).toMatchObject({ kind: "labels", user: null, added: [{ name: "deleted label", color: "" }] });
  });

  it("filters comments and history", () => {
    const notes = [note("c", "2026-01-01T00:00:00Z"), note("s", "2026-01-02T00:00:00Z", true)];
    const events = [label(1, "2026-01-03T00:00:00Z", "add", bug)];
    expect(buildActivity(notes, events, { filter: "comments", order: "oldest" }).map((e) => e.kind)).toEqual(["comment"]);
    expect(buildActivity(notes, events, { filter: "history", order: "oldest" }).map((e) => e.kind)).toEqual([
      "system",
      "labels",
    ]);
  });

  it("builds the timeline from notes alone when the events are null", () => {
    expect(buildActivity([note("c", "2026-01-01T00:00:00Z")], null, ALL).map((e) => e.kind)).toEqual(["comment"]);
  });
});

describe("labelNoun", () => {
  it("is singular only for one", () => {
    expect([labelNoun(1), labelNoun(2), labelNoun(0)]).toEqual(["label", "labels", "labels"]);
  });
});

describe("formatRelative", () => {
  const now = Date.parse("2026-06-01T00:00:00Z");
  it.each([
    ["2026-05-31T23:59:30Z", "just now"],
    ["2026-05-31T23:55:00Z", "5 minutes ago"],
    ["2026-05-31T22:00:00Z", "2 hours ago"],
    ["2026-05-31T00:00:00Z", "1 day ago"],
    ["2026-04-02T00:00:00Z", "2 months ago"],
    ["2024-05-01T00:00:00Z", "2 years ago"],
    ["not a date", "not a date"],
  ])("%s -> %s", (iso, expected) => {
    expect(formatRelative(iso, now)).toBe(expected);
  });
});

describe("initials", () => {
  it("uses the first and last word", () => {
    expect([initials("Ada Lovelace"), initials("bob"), initials("  mary  jane  watson "), initials("")]).toEqual([
      "AL",
      "B",
      "MW",
      "?",
    ]);
  });
});

describe("activity view storage", () => {
  beforeEach(() => localStorage.clear());

  it("round-trips and falls back to the defaults on bad data", () => {
    expect(loadActivityView()).toEqual(DEFAULT_ACTIVITY_VIEW);
    saveActivityView({ filter: "history", order: "newest" });
    expect(loadActivityView()).toEqual({ filter: "history", order: "newest" });
    localStorage.setItem("insights_issue_activity_view", "{not json");
    expect(loadActivityView()).toEqual(DEFAULT_ACTIVITY_VIEW);
    localStorage.setItem("insights_issue_activity_view", JSON.stringify({ filter: "x", order: "newest" }));
    expect(loadActivityView()).toEqual({ filter: "all", order: "newest" });
  });
});

describe("threads", () => {
  it("groups comments of one discussion into the first one and its replies, oldest first", () => {
    const entries = buildActivity(
      [
        note("3", "2026-01-03T00:00:00Z", false, "d1"),
        note("1", "2026-01-01T00:00:00Z", false, "d1"),
        note("2", "2026-01-02T00:00:00Z", false, "d2"),
        note("4", "2026-01-04T00:00:00Z", false, "d1"),
      ],
      null,
      ALL,
    );
    expect(entries.map((e) => [e.key, e.kind === "comment" ? e.replies.map((r) => r.id) : null])).toEqual([
      ["note-1", ["3", "4"]],
      ["note-2", []],
    ]);
  });

  it("treats a note without a discussion as its own thread", () => {
    const entries = buildActivity(
      [note("1", "2026-01-01T00:00:00Z", false, null), note("2", "2026-01-02T00:00:00Z", false, null)],
      null,
      ALL,
    );
    expect(entries.map((e) => [e.key, e.kind === "comment" ? e.replies.length : null])).toEqual([
      ["note-1", 0],
      ["note-2", 0],
    ]);
  });

  it("never groups system notes, and a filter applies before grouping", () => {
    const system = [note("1", "2026-01-01T00:00:00Z", true, "d1"), note("2", "2026-01-02T00:00:00Z", true, "d1")];
    expect(buildActivity(system, null, ALL).map((e) => e.kind)).toEqual(["system", "system"]);

    const entries = buildActivity(
      [note("1", "2026-01-01T00:00:00Z", false, "d1"), note("2", "2026-01-02T00:00:00Z", false, "d1")],
      null,
      { filter: "history", order: "newest" },
    );
    expect(entries).toEqual([]);
  });

  it("keeps the replies oldest first when the timeline is newest first", () => {
    const [entry] = buildActivity(
      [note("1", "2026-01-01T00:00:00Z", false, "d1"), note("2", "2026-01-02T00:00:00Z", false, "d1"), note("3", "2026-01-03T00:00:00Z", false, "d1")],
      null,
      { filter: "all", order: "newest" },
    );
    expect(entry?.kind === "comment" && entry.replies.map((r) => r.id)).toEqual(["2", "3"]);
  });
});

describe("older notes", () => {
  const detail = (notes: IssueNote[], notes_truncated: boolean, notes_cursor: string | null): IssueDetail =>
    ({ notes, notes_truncated, notes_cursor }) as IssueDetail;
  const ids = (d: IssueDetail) => d.notes.map((n) => n.id);

  it("prependNotes puts a page in front, skips known ids and takes over the paging fields", () => {
    const merged = prependNotes(detail([note("3", "2026-01-03T00:00:00Z")], true, "c3"), {
      notes: [note("2", "2026-01-02T00:00:00Z"), note("3", "2026-01-03T00:00:00Z")],
      notes_truncated: false,
      notes_cursor: "c2",
    });
    expect(ids(merged)).toEqual(["2", "3"]);
    expect([merged.notes_truncated, merged.notes_cursor]).toEqual([false, "c2"]);
  });

  it("keepOlderNotes keeps the older notes the fresh detail lacks and the prior paging fields", () => {
    const prior = detail(
      [note("1", "2026-01-01T00:00:00Z"), note("2", "2026-01-02T00:00:00Z"), note("3", "2026-01-03T00:00:00Z")],
      true,
      "c1",
    );
    const fresh = detail([note("3", "2026-01-03T00:00:00Z"), note("4", "2026-01-04T00:00:00Z")], true, "c3");
    const merged = keepOlderNotes(prior, fresh);
    expect(ids(merged)).toEqual(["1", "2", "3", "4"]);
    expect([merged.notes_truncated, merged.notes_cursor]).toEqual([true, "c1"]);
  });

  it("keepOlderNotes updates the body of an edited older note and keeps its rendered text", () => {
    const prior = detail([note("1", "2026-01-01T00:00:00Z"), note("3", "2026-01-03T00:00:00Z")], true, "c1");
    const fresh = detail([note("3", "2026-01-03T00:00:00Z")], true, "c3");
    const merged = keepOlderNotes(prior, fresh, { edited: { id: noteKey(note("1", "2026-01-01T00:00:00Z")), body: "new" } });
    expect(merged.notes.map((n) => [n.id, n.body, n.body_html])).toEqual([
      ["1", "new", "<p>1</p>"],
      ["3", "3", "<p>3</p>"],
    ]);
  });

  it("keepOlderNotes gives an older note the reactions it was left with", () => {
    const prior = detail([note("1", "2026-01-01T00:00:00Z"), note("3", "2026-01-03T00:00:00Z")], true, "c1");
    const fresh = detail([note("3", "2026-01-03T00:00:00Z")], true, "c3");
    const reactions = [{ name: "tada", emoji: "T", count: 1, users: ["ada"], mine: true }];
    const merged = keepOlderNotes(prior, fresh, { reacted: { id: noteKey(note("1", "2026-01-01T00:00:00Z")), reactions } });
    expect(merged.notes.map((n) => [n.id, n.reactions])).toEqual([
      ["1", reactions],
      ["3", undefined],
    ]);
  });

  it("keepOlderNotes and buildActivity treat a comment whose gid changed after a reply as the same note", () => {
    const DISCUSSION = "a".repeat(40);
    const at = "2026-01-02T00:00:00Z";
    const standalone: IssueNote = { ...note("gid://gitlab/Note/831", at, false, DISCUSSION), note_id: 831 };
    const asThread: IssueNote = { ...standalone, id: "gid://gitlab/DiscussionNote/831" };
    const reply: IssueNote = {
      ...note("gid://gitlab/DiscussionNote/3355", "2026-01-03T00:00:00Z", false, DISCUSSION),
      note_id: 3355,
    };
    const merged = keepOlderNotes(detail([standalone], false, null), detail([asThread, reply], false, null));
    expect(merged.notes.map((n) => n.id)).toEqual(["gid://gitlab/DiscussionNote/831", "gid://gitlab/DiscussionNote/3355"]);

    const [entry, ...rest] = buildActivity([standalone, asThread, reply, reply], null, ALL);
    expect(rest).toEqual([]);
    expect(entry?.kind === "comment" && entry.replies.map((r) => r.note_id)).toEqual([3355]);
    expect(ids(prependNotes(detail([asThread], false, null), { notes: [standalone], notes_truncated: false, notes_cursor: null }))).toEqual([
      "gid://gitlab/DiscussionNote/831",
    ]);
  });

  it("keepOlderNotes drops an omitted note and returns the fresh detail when nothing older is kept", () => {
    const prior = detail([note("1", "2026-01-01T00:00:00Z"), note("3", "2026-01-03T00:00:00Z")], false, null);
    const fresh = detail([note("3", "2026-01-03T00:00:00Z")], true, "c3");
    expect(keepOlderNotes(prior, fresh, { omit: noteKey(note("1", "2026-01-01T00:00:00Z")) })).toBe(fresh);
    expect(keepOlderNotes(null, fresh)).toBe(fresh);
    expect(keepOlderNotes(prior, detail([], false, null))).toEqual(detail([], false, null));
  });
});
