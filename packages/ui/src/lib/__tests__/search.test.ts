import { describe, expect, it } from "vitest";
import { filterIssuesBySearch, hasDescriptionTerm, normalizeSearchText } from "../search";
import type { IssueItem } from "../types";

function makeIssue(partial: Partial<IssueItem>): IssueItem {
  return {
    id: 1,
    iid: 11,
    project_id: 101,
    title: "Stabilize auth redirect",
    state: "opened",
    created_at: "2026-11-01T00:00:00+00:00",
    updated_at: "2026-11-02T00:00:00+00:00",
    closed_at: null,
    labels: [],
    contexts: ["customer"],
    work_item_type: "ISSUE",
    parent_id: null,
    child_ids: [],
    web_url: null,
    assignee: "alex",
    milestone: "v1.2",
    milestone_id: 1,
    milestone_due_date: null,
    milestone_start_date: null,
    age_days: 5,
    cycle_time: null,
    is_stale: false,
    issue_type: "Bug",
    impact: "High",
    priority: "high",
    priority_rank: 0,
    team: "default",
    stage: "Review",
    stage_type: "waiting",
    stage_order: 2,
    days_in_stage: 4,
    quality_signals: [],
    quality_hints: [],
    ...partial,
  };
}

describe("search", () => {
  it("normalizes label separators and whitespace", () => {
    expect(normalizeSearchText(["priority::1", "workflow::review"])).toBe(
      "priority 1 workflow review",
    );
  });

  it("matches exact multi-token queries across multiple columns", () => {
    const items = [
      makeIssue({ id: 1, assignee: "alex", contexts: ["customer"], milestone: "v1.2", priority: "high" }),
      makeIssue({ id: 2, assignee: "sam", contexts: ["platform"], milestone: "v1.3", priority: "medium" }),
    ];

    const matched = filterIssuesBySearch(items, "alex customer v1.2 high");
    expect(matched.map((i) => i.id)).toEqual([1]);
  });

  it("falls back to fuzzy matching only when exact token match finds nothing", () => {
    const items = [
      makeIssue({ id: 1, priority: "critical", title: "Improve milestone summary" }),
      makeIssue({ id: 2, priority: "low", title: "Routine cleanup" }),
    ];

    expect(filterIssuesBySearch(items, "critcal").map((i) => i.id)).toEqual([1]);
    expect(filterIssuesBySearch(items, "summary").map((i) => i.id)).toEqual([1]);
  });

  describe("label terms", () => {
    const ids = (items: IssueItem[], q: string) => filterIssuesBySearch(items, q).map((i) => i.id);

    it("matches a scoped label as a whole name", () => {
      const items = [
        makeIssue({ id: 1, labels: ["sprint::XYZ"] }),
        makeIssue({ id: 2, labels: ["abc-sprint::XYZ"] }),
        makeIssue({ id: 3, labels: ["sprint::XYZ-2"] }),
      ];
      expect(ids(items, "sprint::XYZ")).toEqual([1]);
    });

    it("is case-insensitive", () => {
      const items = [makeIssue({ id: 1, labels: ["sprint::XYZ"] })];
      expect(ids(items, "SPRINT::xyz")).toEqual([1]);
    });

    it("treats a leading ~ as a label reference", () => {
      const items = [
        makeIssue({ id: 1, labels: ["bug"] }),
        makeIssue({ id: 2, labels: ["bugfix"] }),
      ];
      expect(ids(items, "~bug")).toEqual([1]);
    });

    it("requires the label term and the other terms", () => {
      const items = [
        makeIssue({ id: 1, labels: ["sprint::XYZ"], title: "Stabilize auth redirect" }),
        makeIssue({ id: 2, labels: ["sprint::XYZ"], title: "Routine cleanup" }),
        makeIssue({ id: 3, labels: [], title: "Stabilize auth redirect" }),
      ];
      expect(ids(items, "sprint::XYZ auth")).toEqual([1]);
    });

    it("returns nothing, without fuzzy fallback, when no label matches", () => {
      const items = [makeIssue({ id: 1, labels: ["sprint::XYZ"] })];
      expect(ids(items, "sprint::XY")).toEqual([]);
    });

    it("keeps label terms exact in the fuzzy fallback of the other terms", () => {
      const items = [
        makeIssue({ id: 1, labels: ["sprint::XYZ"], priority: "critical" }),
        makeIssue({ id: 2, labels: ["sprint::ABC"], priority: "critical" }),
      ];
      expect(ids(items, "sprint::XYZ critcal")).toEqual([1]);
    });

    it("matches a context named like a scoped label exactly", () => {
      const items = [
        makeIssue({ id: 1, labels: [], contexts: ["team::core"] }),
        makeIssue({ id: 2, labels: [], contexts: ["xteam::core"] }),
      ];
      expect(ids(items, "team::core")).toEqual([1]);
    });

    it("ignores a lone ~", () => {
      const items = [makeIssue({ id: 1 }), makeIssue({ id: 2 })];
      expect(ids(items, "~")).toEqual([1, 2]);
    });

    describe("label names with spaces", () => {
      const spaced = [
        makeIssue({ id: 1, labels: ["workflow::In Progress"], title: "Stabilize auth redirect" }),
        makeIssue({ id: 2, labels: ["workflow::Done"], title: "Stabilize auth redirect" }),
      ];

      it("matches a scoped label whose name has a space", () => {
        expect(ids(spaced, "workflow::In Progress")).toEqual([1]);
      });

      it("matches with a leading ~ and any case", () => {
        expect(ids(spaced, "~workflow::in progress")).toEqual([1]);
      });

      it("treats following words that are not part of a label as text", () => {
        expect(ids(spaced, "workflow::In Progress auth")).toEqual([1]);
        expect(ids(spaced, "workflow::Done progress")).toEqual([]);
        expect(ids(spaced, "workflow::Done auth")).toEqual([2]);
      });

      it("prefers the longest known label name", () => {
        const items = [
          makeIssue({ id: 1, labels: ["workflow::in"] }),
          makeIssue({ id: 2, labels: ["workflow::in", "workflow::in progress"] }),
          makeIssue({ id: 3, labels: ["workflow::in progress"] }),
        ];
        expect(ids(items, "workflow::in progress")).toEqual([2, 3]);
      });

      it("finds a context with a space", () => {
        const items = [makeIssue({ id: 1, contexts: ["team::core platform"] }), makeIssue({ id: 2 })];
        expect(ids(items, "team::core platform")).toEqual([1]);
      });

      it("keeps the label filter for appended description hits", () => {
        const hits = new Map([
          [2, "a"],
          [1, "b"],
        ]);
        expect(filterIssuesBySearch(spaced, "workflow::In Progress", hits).map((i) => i.id)).toEqual([1]);
      });
    });
  });
});

describe("search with description hits", () => {
  const items = [
    makeIssue({ id: 1, title: "Login crash", labels: ["type::bug"] }),
    makeIssue({ id: 2, title: "Unrelated", labels: ["type::bug"] }),
    makeIssue({ id: 3, title: "Other", labels: ["type::feature"] }),
    makeIssue({ id: 4, title: "Gateway notes", labels: [] }),
  ];
  const ids = (q: string, hits?: ReadonlyMap<number, string>) =>
    filterIssuesBySearch(items, q, hits).map((i) => i.id);

  it("is unchanged without hits", () => {
    expect(ids("gateway")).toEqual([4]);
    expect(ids("gateway", new Map())).toEqual([4]);
  });

  it("puts field matches first and appends the other hits in hit order", () => {
    const hits = new Map([
      [3, "a"],
      [4, "b"],
      [1, "c"],
    ]);
    expect(ids("gateway", hits)).toEqual([4, 3, 1]);
  });

  it("keeps label terms for appended hits", () => {
    const hits = new Map([
      [3, "a"],
      [2, "b"],
    ]);
    expect(ids("gateway type::bug", hits)).toEqual([2]);
    expect(ids("gateway ~type::feature", hits)).toEqual([3]);
  });

  it("ignores hits for issues that are not in the list", () => {
    expect(ids("gateway", new Map([[99, "x"]]))).toEqual([4]);
  });

  it("tells whether a query has a term the description search can use", () => {
    expect(hasDescriptionTerm("ab")).toBe(false);
    expect(hasDescriptionTerm("ab ~bug type::bug")).toBe(false);
    expect(hasDescriptionTerm("ab abc")).toBe(true);
    expect(hasDescriptionTerm("")).toBe(false);
  });
});
