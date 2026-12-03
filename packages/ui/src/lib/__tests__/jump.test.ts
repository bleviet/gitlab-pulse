import { describe, expect, it } from "vitest";
import {
  assignLabels,
  continuingChars,
  findMatches,
  idsInView,
  intersectRects,
  JUMP_ALPHABET,
  matchCountLabel,
  matchesQuery,
  pickMatch,
  splitHits,
} from "../jump";
import type { IssueItem } from "../types";

const issue = (id: number, title: string, assignee = "", iid = id): IssueItem =>
  ({ id, iid, title, assignee }) as IssueItem;

const issues = [
  issue(1, "Fix login crash", "Ada Lovelace", 7),
  issue(2, "Login page layout", "", 12),
  issue(3, "Update docs", "Grace Hopper", 130),
];

describe("matching", () => {
  it("matches the title, the reference and the assignee, ignoring case", () => {
    expect(findMatches(issues, "LOGIN")).toEqual([1, 2]);
    expect(findMatches(issues, "#13")).toEqual([3]);
    expect(findMatches(issues, "#7")).toEqual([1]);
    expect(findMatches(issues, "hopper")).toEqual([3]);
    expect(findMatches(issues, "lovelace")).toEqual([1]);
  });

  it("matches nothing for an empty query and does not search across fields", () => {
    expect(findMatches(issues, "")).toEqual([]);
    expect(matchesQuery(issues[0] as IssueItem, "crash#7")).toBe(false);
    expect(matchesQuery(issues[1] as IssueItem, "unassigned")).toBe(false);
  });

  it("keeps the order of the issues it is given", () => {
    expect(findMatches([...issues].reverse(), "login")).toEqual([2, 1]);
  });
});

describe("labels", () => {
  it("excludes the characters that continue the query, over every issue", () => {
    const next = continuingChars(issues, "log");
    expect([...next]).toEqual(["i"]);
    expect(continuingChars(issues, "login ")).toEqual(new Set(["c", "p"]));
    expect(continuingChars(issues, "")).toEqual(new Set());
  });

  it("finds every occurrence, also inside the same text", () => {
    const next = continuingChars([issue(1, "aXb aXc")], "ax");
    expect(next).toEqual(new Set(["b", "c"]));
  });

  it("hands the alphabet out in order and skips the continuing characters", () => {
    const labels = assignLabels([10, 20, 30, 40], new Set(["s", "f"]));
    expect([...labels]).toEqual([
      [10, "a"],
      [20, "d"],
      [30, "g"],
      [40, "h"],
    ]);
  });

  it("labels no more matches than there are letters, and never gives a label that continues the query", () => {
    const ids = Array.from({ length: 40 }, (_, i) => i);
    const continuing = new Set(["a", "e", "z"]);
    const labels = assignLabels(ids, continuing);
    expect(labels.size).toBe(JUMP_ALPHABET.length - 3);
    for (const label of labels.values()) expect(continuing.has(label)).toBe(false);
    expect(new Set(labels.values()).size).toBe(labels.size);
  });
});

describe("pickMatch", () => {
  const order = [1, 2, 3, 4, 5];
  const matches = new Set([2, 4]);

  it("starts at the cursor when inclusive, after it otherwise", () => {
    expect(pickMatch(order, matches, 2, 1, true)).toBe(2);
    expect(pickMatch(order, matches, 2, 1, false)).toBe(4);
    expect(pickMatch(order, matches, 3, 1, true)).toBe(4);
  });

  it("wraps around in both directions", () => {
    expect(pickMatch(order, matches, 5, 1, true)).toBe(2);
    expect(pickMatch(order, matches, 4, 1, false)).toBe(2);
    expect(pickMatch(order, matches, 2, -1, false)).toBe(4);
    expect(pickMatch(order, matches, 3, -1, false)).toBe(2);
  });

  it("starts at the first (last) issue without a cursor and returns null without a match", () => {
    expect(pickMatch(order, matches, null, 1, true)).toBe(2);
    expect(pickMatch(order, matches, null, -1, false)).toBe(4);
    expect(pickMatch(order, matches, 99, 1, true)).toBe(2);
    expect(pickMatch(order, new Set(), 1, 1, true)).toBeNull();
    expect(pickMatch([], matches, null, 1, true)).toBeNull();
  });
});

describe("splitHits and matchCountLabel", () => {
  it("cuts the text at every hit", () => {
    expect(splitHits("Login and LOGIN", "login")).toEqual([
      { text: "Login", hit: true },
      { text: " and ", hit: false },
      { text: "LOGIN", hit: true },
    ]);
    expect(splitHits("nothing", "zz")).toEqual([{ text: "nothing", hit: false }]);
    expect(splitHits("text", "")).toEqual([{ text: "text", hit: false }]);
  });

  it("words the count", () => {
    expect(matchCountLabel(0)).toBe("No match");
    expect(matchCountLabel(1)).toBe("1 match");
    expect(matchCountLabel(3)).toBe("3 matches");
  });
});

describe("viewport", () => {
  const box = (top: number, bottom: number) => ({ top, bottom, left: 0, right: 100 });

  it("keeps the ids whose box touches the viewport, in order", () => {
    const items = [
      { id: 1, rect: box(-50, -10) },
      { id: 2, rect: box(-10, 10) },
      { id: 3, rect: box(40, 60) },
      { id: 4, rect: box(90, 110) },
      { id: 5, rect: box(120, 140) },
    ];
    expect(idsInView(items, box(0, 100))).toEqual([2, 3, 4]);
    expect(idsInView(items, box(0, 30))).toEqual([2]);
  });

  it("finds the area the boxes share", () => {
    expect(intersectRects([box(0, 100), box(20, 300), { top: 10, bottom: 50, left: 30, right: 200 }])).toEqual({
      top: 20,
      bottom: 50,
      left: 30,
      right: 100,
    });
  });
});
