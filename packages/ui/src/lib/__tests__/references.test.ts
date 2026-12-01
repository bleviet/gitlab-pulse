import { describe, expect, it } from "vitest";
import {
  applyReference,
  filterQuickActions,
  findReferenceTrigger,
  formatReference,
  QUICK_ACTIONS,
} from "../references";

describe("findReferenceTrigger", () => {
  it("finds a trigger at the start of the text", () => {
    expect(findReferenceTrigger("@ma", 3)).toEqual({ char: "@", start: 0, query: "ma" });
  });

  it("finds a trigger after whitespace, a newline or an opening parenthesis", () => {
    expect(findReferenceTrigger("see #12", 7)).toEqual({ char: "#", start: 4, query: "12" });
    expect(findReferenceTrigger("a\n~bug", 6)).toEqual({ char: "~", start: 2, query: "bug" });
    expect(findReferenceTrigger("(%v1", 4)).toEqual({ char: "%", start: 1, query: "v1" });
  });

  it("uses the text up to the caret only", () => {
    expect(findReferenceTrigger("@mark and", 3)).toEqual({ char: "@", start: 0, query: "ma" });
  });

  it("returns an empty query right after the trigger", () => {
    expect(findReferenceTrigger("hi ~", 4)).toEqual({ char: "~", start: 3, query: "" });
  });

  it("finds the merge request and epic triggers", () => {
    expect(findReferenceTrigger("see !12", 7)).toEqual({ char: "!", start: 4, query: "12" });
    expect(findReferenceTrigger("(&pl", 4)).toEqual({ char: "&", start: 1, query: "pl" });
    expect(findReferenceTrigger("a&b", 3)).toBeNull();
    expect(findReferenceTrigger("wow!", 4)).toBeNull();
  });

  it("ignores a trigger inside a word", () => {
    expect(findReferenceTrigger("user@host", 9)).toBeNull();
    expect(findReferenceTrigger("a#1", 3)).toBeNull();
  });

  it("returns null once whitespace separates the caret from the trigger", () => {
    expect(findReferenceTrigger("@mark ", 6)).toBeNull();
    expect(findReferenceTrigger("@mark x", 7)).toBeNull();
  });

  it("finds a quick action only at the start of a line", () => {
    expect(findReferenceTrigger("/cl", 3)).toEqual({ char: "/", start: 0, query: "cl" });
    expect(findReferenceTrigger("text\n/ass", 9)).toEqual({ char: "/", start: 5, query: "ass" });
    expect(findReferenceTrigger("see /cl", 7)).toBeNull();
    expect(findReferenceTrigger("path/to", 7)).toBeNull();
  });

  it("keeps a slash inside a label query part of that query", () => {
    expect(findReferenceTrigger("~area/ui", 8)).toEqual({ char: "~", start: 0, query: "area/ui" });
    expect(findReferenceTrigger("/label ~area/u", 14)).toEqual({ char: "~", start: 7, query: "area/u" });
  });

  it("returns null without a trigger", () => {
    expect(findReferenceTrigger("plain text", 10)).toBeNull();
    expect(findReferenceTrigger("", 0)).toBeNull();
  });
});

describe("quick actions", () => {
  it("lists GitLab's issue quick actions, each with a description", () => {
    const names = QUICK_ACTIONS.map((a) => a.name);
    expect(names).toEqual(
      expect.arrayContaining([
        "assign", "unassign", "label", "unlabel", "relabel", "milestone", "remove_milestone", "due",
        "remove_due_date", "weight", "clear_weight", "estimate", "spend", "close", "reopen", "title",
        "confidential", "lock", "unlock", "relate", "unrelate", "blocks", "blocked_by", "copy_metadata",
        "duplicate", "move", "todo", "done", "subscribe", "unsubscribe", "award", "shrug", "tableflip", "cc",
      ]),
    );
    expect(new Set(names).size).toBe(names.length);
    expect(QUICK_ACTIONS.every((a) => a.description !== "")).toBe(true);
  });

  it("filters by name prefix, ignoring case", () => {
    expect(filterQuickActions("un").map((a) => a.name)).toEqual([
      "unassign", "unlabel", "unlock", "unrelate", "unsubscribe",
    ]);
    expect(filterQuickActions("CLO").map((a) => a.name)).toEqual(["close"]);
    expect(filterQuickActions("zzz")).toEqual([]);
    expect(filterQuickActions("")).toHaveLength(QUICK_ACTIONS.length);
  });

  it("is inserted as /name followed by a space", () => {
    const trigger = findReferenceTrigger("/cl", 3);
    if (!trigger) throw new Error("no trigger");
    expect(applyReference("/cl", trigger, formatReference("/", "close"))).toEqual({ text: "/close ", caret: 7 });
  });
});

describe("formatReference", () => {
  it("writes users and issues as is", () => {
    expect(formatReference("@", "mark")).toBe("@mark");
    expect(formatReference("#", "42")).toBe("#42");
    expect(formatReference("!", "15")).toBe("!15");
    expect(formatReference("&", "2")).toBe("&2");
  });

  it("keeps word-only labels bare and quotes the rest, as GitLab does", () => {
    expect(formatReference("~", "bug")).toBe("~bug");
    expect(formatReference("~", "high_prio")).toBe("~high_prio");
    expect(formatReference("~", "type::bug")).toBe('~"type::bug"');
    expect(formatReference("~", "needs review")).toBe('~"needs review"');
    expect(formatReference("~", "a&b")).toBe('~"a&b"');
  });

  it("quotes a label that is only digits", () => {
    expect(formatReference("~", "12")).toBe('~"12"');
    expect(formatReference("~", "v12")).toBe("~v12");
  });

  it("keeps word-only milestones bare and quotes the rest", () => {
    expect(formatReference("%", "beta")).toBe("%beta");
    expect(formatReference("%", "12")).toBe("%12");
    expect(formatReference("%", "v1.0")).toBe('%"v1.0"');
    expect(formatReference("%", "Release 1.0")).toBe('%"Release 1.0"');
  });
});

describe("applyReference", () => {
  it("replaces the typed reference with the replacement and a space", () => {
    const text = "hi @ma there";
    const trigger = findReferenceTrigger(text, 6);
    if (!trigger) throw new Error("no trigger");
    expect(applyReference(text, trigger, "@mark")).toEqual({ text: "hi @mark  there", caret: 9 });
  });

  it("appends the space at the end of the text", () => {
    const trigger = findReferenceTrigger("@ma", 3);
    if (!trigger) throw new Error("no trigger");
    expect(applyReference("@ma", trigger, "@mark")).toEqual({ text: "@mark ", caret: 6 });
  });
});
