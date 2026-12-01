import { beforeEach, describe, expect, it } from "vitest";
import {
  buildActivity,
  DEFAULT_ACTIVITY_VIEW,
  formatRelative,
  initials,
  labelNoun,
  loadActivityView,
  saveActivityView,
} from "../activity";
import type { GitLabUser, IssueEvent, IssueNote } from "../types";

const ada: GitLabUser = { name: "Ada Lovelace", username: "ada", avatar_url: null, web_url: null };
const bob: GitLabUser = { name: "Bob", username: "bob", avatar_url: null, web_url: null };
const bug = { name: "bug", color: "#d9534f", text_color: "#fff" };
const ui = { name: "ui", color: "#0000ff", text_color: "#fff" };

const note = (id: string, created_at: string, system = false): IssueNote => ({
  id,
  author: ada,
  body_html: `<p>${id}</p>`,
  system,
  created_at,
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
    localStorage.setItem("pulse_issue_activity_view", "{not json");
    expect(loadActivityView()).toEqual(DEFAULT_ACTIVITY_VIEW);
    localStorage.setItem("pulse_issue_activity_view", JSON.stringify({ filter: "x", order: "newest" }));
    expect(loadActivityView()).toEqual({ filter: "all", order: "newest" });
  });
});
