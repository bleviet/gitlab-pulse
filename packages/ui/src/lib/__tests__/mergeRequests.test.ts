import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { matchesText, sortedUnique } from "../listTable";
import {
  filterMergeRequests,
  isMine,
  mergeRequestProject,
  mergeRequestTitle,
  mergeRequestsByIssue,
  nextSort,
  NO_MERGE_REQUEST_FILTERS,
  sortMergeRequests,
  type MergeRequestFilters,
  type MergeRequestSort,
} from "../mergeRequests";
import type { MergeRequestItem } from "../types";

const mr = (id: number, extra: Partial<MergeRequestItem> = {}): MergeRequestItem => ({
  id,
  iid: id,
  project_id: 1,
  title: `Merge request ${id}`,
  reference: `g/p!${id}`,
  web_url: `https://gitlab.example.com/g/p/-/merge_requests/${id}`,
  draft: false,
  author: "ann",
  assignees: [],
  reviewers: [],
  created_at: "2026-01-01T00:00:00Z",
  updated_at: "2026-01-01T00:00:00Z",
  issue_ids: [],
  ...extra,
});

const filter = (items: MergeRequestItem[], patch: Partial<MergeRequestFilters>, me: string | null = null) =>
  filterMergeRequests(items, { ...NO_MERGE_REQUEST_FILTERS, ...patch }, me).map((item) => item.id);

describe("mergeRequestProject", () => {
  it("is the reference without !iid, and names the id when the reference has no project", () => {
    expect(mergeRequestProject(mr(1, { reference: "group/sub/project!12" }))).toBe("group/sub/project");
    expect(mergeRequestProject(mr(1, { reference: "!12", project_id: 9 }))).toBe("Project 9");
    expect(mergeRequestProject(mr(1, { reference: "", project_id: 9 }))).toBe("Project 9");
  });
});

describe("mergeRequestTitle", () => {
  it("drops a draft prefix of GitLab only from a draft", () => {
    for (const prefix of ["Draft: ", "draft:", "[Draft] ", "[DRAFT]", "(Draft) ", "Draft:  "]) {
      expect(mergeRequestTitle(mr(1, { draft: true, title: `${prefix}Fix login` }))).toBe("Fix login");
    }
    expect(mergeRequestTitle(mr(1, { draft: false, title: "Draft: Fix login" }))).toBe("Draft: Fix login");
    expect(mergeRequestTitle(mr(1, { draft: true, title: "Drafting rules" }))).toBe("Drafting rules");
    expect(mergeRequestTitle(mr(1, { draft: true, title: "Draft: " }))).toBe("Draft: ");
  });
});

describe("filterMergeRequests", () => {
  const items = [
    mr(1, { reviewers: ["bob"], title: "Fix the LOGIN redirect" }),
    mr(2, { reference: "g/q!2", author: "bob", assignees: ["cy"] }),
    mr(3, { author: null, reviewers: ["ann", "cy"] }),
  ];

  it("keeps everything and the order without filters", () => {
    expect(filter(items, {})).toEqual([1, 2, 3]);
  });

  it("narrows by project, author and reviewer", () => {
    expect(filter(items, { project: "g/q" })).toEqual([2]);
    expect(filter(items, { author: "bob" })).toEqual([2]);
    expect(filter(items, { reviewer: "cy" })).toEqual([3]);
    expect(filter(items, { project: "g/p", reviewer: "bob" })).toEqual([1]);
  });

  it("searches title, reference and people; every word must match", () => {
    expect(filter(items, { query: "login" })).toEqual([1]);
    expect(filter(items, { query: "g/q!2" })).toEqual([2]);
    expect(filter(items, { query: "cy" })).toEqual([2, 3]);
    expect(filter(items, { query: "cy ann" })).toEqual([3]);
    expect(filter(items, { query: "   " })).toEqual([1, 2, 3]);
  });

  it("Mine means author, assignee or reviewer, ignoring case, and waits for a known user", () => {
    expect(filter(items, { mine: true }, "CY")).toEqual([2, 3]);
    expect(filter(items, { mine: true }, "bob")).toEqual([1, 2]);
    expect(filter(items, { mine: true }, null)).toEqual([1, 2, 3]);
    expect(isMine(items[2] as MergeRequestItem, "ann")).toBe(true);
    expect(isMine(items[2] as MergeRequestItem, "bob")).toBe(false);
  });
});

describe("sortMergeRequests", () => {
  const items = [
    mr(1, { title: "b", author: "zed", reviewers: [], updated_at: "2026-03-01T00:00:00Z" }),
    mr(2, { title: "A", author: null, reviewers: ["x"], updated_at: "2026-01-01T00:00:00Z" }),
    mr(3, { title: "c", author: "abe", reviewers: ["a", "b"], updated_at: "2026-02-01T00:00:00Z" }),
  ];
  const counts: Record<number, number> = { 1: 2, 2: 0, 3: 2 };
  const ids = (sort: MergeRequestSort | null) => sortMergeRequests(items, sort, (item) => counts[item.id] ?? 0).map((i) => i.id);

  it("keeps the payload order without a sort and does not change the input", () => {
    expect(ids(null)).toEqual([1, 2, 3]);
    expect(items.map((i) => i.id)).toEqual([1, 2, 3]);
  });

  it("sorts text without regard to case, and dates and counts by value", () => {
    expect(ids({ key: "title", dir: "asc" })).toEqual([2, 1, 3]);
    expect(ids({ key: "title", dir: "desc" })).toEqual([3, 1, 2]);
    expect(ids({ key: "updated", dir: "desc" })).toEqual([1, 3, 2]);
    expect(ids({ key: "issues", dir: "asc" })).toEqual([2, 1, 3]);
  });

  it("keeps the payload order between equal values", () => {
    expect(ids({ key: "issues", dir: "desc" })).toEqual([1, 3, 2]);
  });

  it("puts a missing author or reviewer list last in both directions", () => {
    expect(ids({ key: "author", dir: "asc" })).toEqual([3, 1, 2]);
    expect(ids({ key: "author", dir: "desc" })).toEqual([1, 3, 2]);
    expect(ids({ key: "reviewers", dir: "asc" })).toEqual([3, 2, 1]);
    expect(ids({ key: "reviewers", dir: "desc" })).toEqual([2, 3, 1]);
  });

  it("cycles a header through its first direction, the other one and no sort", () => {
    const first = nextSort(null, "title");
    expect(first).toEqual({ key: "title", dir: "asc" });
    const second = nextSort(first, "title");
    expect(second).toEqual({ key: "title", dir: "desc" });
    expect(nextSort(second, "title")).toBeNull();
    expect(nextSort(null, "updated")).toEqual({ key: "updated", dir: "desc" });
    expect(nextSort({ key: "updated", dir: "desc" }, "title")).toEqual({ key: "title", dir: "asc" });
  });
});

describe("mergeRequestsByIssue", () => {
  it("lists the merge requests of each issue once, in the payload's order", () => {
    const byIssue = mergeRequestsByIssue([mr(1, { issue_ids: [10, 11] }), mr(2, { issue_ids: [10] }), mr(3)]);
    expect(byIssue.get(10)?.map((m) => m.id)).toEqual([1, 2]);
    expect(byIssue.get(11)?.map((m) => m.id)).toEqual([1]);
    expect(byIssue.has(12)).toBe(false);
  });

  it("handles a thousand merge requests of a thousand issues", () => {
    const many = Array.from({ length: 1000 }, (_, i) => mr(i + 1, { issue_ids: [i + 1, ((i + 1) % 1000) + 1] }));
    const byIssue = mergeRequestsByIssue(many);
    expect(byIssue.size).toBe(1000);
    expect(byIssue.get(1)?.length).toBe(2);
  });
});

describe("list helpers", () => {
  it("matches words in any field, ignoring case", () => {
    expect(matchesText("Foo bar", ["a foo", null, "BAR"])).toBe(true);
    expect(matchesText("foo baz", ["a foo", "bar"])).toBe(false);
    expect(matchesText("", [])).toBe(true);
  });

  it("lists the distinct values for a select, sorted, without empty ones", () => {
    expect(sortedUnique(["b", null, "a", "b", ""])).toEqual(["a", "b"]);
  });
});

describe("styles of the lists", () => {
  it("use the theme tokens only, so the light and the dark theme both apply", () => {
    const css = readFileSync(join(__dirname, "../../styles/global.css"), "utf8");
    const own = css.slice(css.indexOf("/* Merge request and to-do lists of the main area"));
    expect(own.length).toBeGreaterThan(500);
    expect(own).not.toMatch(/#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/);
  });
});
