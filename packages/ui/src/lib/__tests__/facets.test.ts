import { describe, expect, it } from "vitest";
import {
  applyFacets,
  applyGlobalFilters,
  buildFacetChips,
  buildUrlSearch,
  deriveScopedFilterOptions,
  parseGlobalFiltersUrl,
  parseUrlState,
  resolvePresetDates,
  withoutFacet,
} from "../facets";
import type { GlobalFilters, IssueItem } from "../types";

function makeIssue(overrides: Partial<IssueItem> = {}): IssueItem {
  return {
    id: 1,
    iid: 1,
    project_id: 101,
    title: "Sample issue",
    state: "opened",
    created_at: "2026-11-10T10:00:00+00:00",
    updated_at: "2026-11-11T10:00:00+00:00",
    closed_at: null,
    labels: ["type::bug"],
    contexts: [],
    work_item_type: "ISSUE",
    parent_id: null,
    child_ids: [],
    web_url: "https://gitlab.example/issues/1",
    assignee: "ann",
    milestone: "v1",
    milestone_id: 1,
    milestone_due_date: null,
    milestone_start_date: null,
    age_days: 5,
    cycle_time: null,
    is_stale: false,
    issue_type: "Bug",
    impact: "High",
    priority: "P1",
    priority_rank: 0,
    team: "default",
    stage: "Review",
    stage_type: "waiting",
    stage_order: 2,
    days_in_stage: 3,
    quality_signals: [],
    quality_hints: [],
    ...overrides,
  };
}

describe("facets", () => {
  const sample: IssueItem[] = [
    makeIssue({ id: 1, stage: "Review", state: "opened", priority: "P1", contexts: ["project::A", "project::B"] }),
    makeIssue({ id: 2, stage: "Review", state: "opened", priority: "P2", milestone: null, quality_signals: ["MISSING_MILESTONE"] }),
    makeIssue({ id: 3, stage: "Backlog", state: "opened", priority: "Unset", assignee: "Unassigned" }),
    makeIssue({ id: 4, stage: "Done", state: "closed", priority: "P1", closed_at: "2026-11-15T12:00:00+00:00" }),
  ];

  it("defaults to opened issues when state facet is omitted", () => {
    const res = applyFacets(sample, {});
    expect(res.map((i) => i.id)).toEqual([1, 2, 3]);
  });

  it("adds the description hits to the query result in hit order", () => {
    const items = [
      makeIssue({ id: 1, title: "Gateway notes" }),
      makeIssue({ id: 2, title: "Other" }),
      makeIssue({ id: 3, title: "Third" }),
    ];
    expect(applyFacets(items, { query: "gateway" }).map((i) => i.id)).toEqual([1]);
    expect(applyFacets(items, { query: "gateway" }, undefined, [3, 1, 2]).map((i) => i.id)).toEqual([1, 3, 2]);
  });

  it("filters by stage, priority, issue_type, state, signal, and recent", () => {
    const now = new Date("2026-11-18T12:00:00Z");
    expect(applyFacets(sample, { stage: "Review", priority: "P1" }, now).map((i) => i.id)).toEqual([1]);
    expect(applyFacets(sample, { state: "closed", priority: "P1" }, now).map((i) => i.id)).toEqual([4]);
    expect(applyFacets(sample, { signal: "MISSING_MILESTONE" }, now).map((i) => i.id)).toEqual([2]);
    expect(applyFacets(sample, { state: "closed", recent: "closed" }, now).map((i) => i.id)).toEqual([4]);
    expect(applyFacets(sample, { priority: "Unset" }, now).map((i) => i.id)).toEqual([3]);

    const typedSample = [
      ...sample,
      makeIssue({ id: 5, stage: "Review", state: "opened", issue_type: null }),
      makeIssue({ id: 6, stage: "Review", state: "opened", issue_type: "Feature" }),
    ];
    expect(applyFacets(typedSample, { issue_type: "Feature" }, now).map((i) => i.id)).toEqual([6]);
    expect(applyFacets(typedSample, { issue_type: "Unset" }, now).map((i) => i.id)).toEqual([5]);
  });

  it("round-trips valid URL parameters and drops malformed ones", () => {
    const compactSearch = buildUrlSearch(false, "open", {
      stage: "Review",
      state: "closed",
      issue_type: "Bug",
      recent: "closed",
      query: "login",
    });
    expect(compactSearch).toContain("view=compact");
    expect(compactSearch).toContain("f_issue_type=Bug");
    expect(parseUrlState(compactSearch)).toEqual({
      chartsVisible: false,
      summaryId: "open",
      facets: {
        stage: "Review",
        state: "closed",
        issue_type: "Bug",
        recent: "closed",
        query: "login",
      },
      issueId: null,
    });

    const defaultSearch = buildUrlSearch(true, null, { stage: "Review" });
    expect(defaultSearch).not.toContain("view=");
    expect(parseUrlState(defaultSearch)).toEqual({
      chartsVisible: true,
      summaryId: null,
      facets: { stage: "Review" },
      issueId: null,
    });

    expect(parseUrlState("?view=analytics&f_stage=Review")).toEqual({
      chartsVisible: true,
      summaryId: null,
      facets: { stage: "Review" },
      issueId: null,
    });

    const dirty = parseUrlState("?view=other&f_state=deleted&f_day=bad&f_day_kind=created");
    expect(dirty).toEqual({
      chartsVisible: true,
      summaryId: null,
      facets: {},
      issueId: null,
    });
  });

  it("round-trips the open issue id and ignores invalid values", () => {
    const search = buildUrlSearch(true, null, { stage: "Review" }, undefined, 42);
    expect(search).toContain("issue=42");
    expect(parseUrlState(search).issueId).toBe(42);
    expect(parseUrlState(search).facets).toEqual({ stage: "Review" });

    expect(buildUrlSearch(true, null, {}, undefined, null)).toBe("");
    expect(buildUrlSearch(true, null, {})).toBe("");

    for (const bad of ["abc", "0", "-3", "1.5", "", "12abc"]) {
      expect(parseUrlState(`?issue=${bad}`).issueId).toBeNull();
    }
  });

  it("removes day_kind when removing day facet and emits sidebar chips", () => {
    expect(withoutFacet({ day: "2026-11-15", day_kind: "closed", state: "closed" }, "day")).toEqual({
      state: "closed",
    });

    const gf: GlobalFilters = {
      team: "default",
      context: "project::A",
      milestone: "v1",
      startDate: "2026-11-01",
      endDate: "2026-11-18",
      preset: "30d",
    };
    const chips = buildFacetChips({ stage: "Review", issue_type: "Bug" }, gf, "2026-01-01", "2026-11-18");
    expect(chips.map((c) => c.label)).toEqual([
      "Stage: Review",
      "Type: Bug",
      "Domain / Team: default",
      "Context: project::A",
      "Milestone: v1",
      "Time: 30 Days",
    ]);

    expect(applyGlobalFilters(sample, gf).map((i) => i.id)).toEqual([1]);
  });

  it("emits no state chip, since the issue state switch shows it", () => {
    const gf: GlobalFilters = {
      team: "All",
      context: "All",
      milestone: "All",
      startDate: "2026-01-01",
      endDate: "2026-11-18",
      preset: "all",
    };
    for (const state of ["closed", "all"] as const) {
      expect(buildFacetChips({ state }, gf, "2026-01-01", "2026-11-18")).toEqual([]);
    }
  });

  it("cascades context and milestone options and resolves preset dates", () => {
    const multiTeam = [
      makeIssue({ id: 1, team: "alpha", contexts: ["proj::A"], milestone: "v1.0" }),
      makeIssue({ id: 2, team: "alpha", contexts: ["proj::B"], milestone: "v1.1" }),
      makeIssue({ id: 3, team: "beta", contexts: ["proj::C"], milestone: "v2.0" }),
    ];
    const baseOptions = {
      teams: ["alpha", "beta"],
      contexts: ["proj::A", "proj::B", "proj::C"],
      milestones: ["v1.0", "v1.1", "v2.0"],
      min_date: "2026-01-01",
      max_date: "2026-11-18",
    };

    expect(
      deriveScopedFilterOptions(multiTeam, { team: "alpha", context: "All" }, baseOptions),
    ).toEqual({
      teams: ["alpha", "beta"],
      contexts: ["proj::A", "proj::B"],
      milestones: ["v1.0", "v1.1"],
    });

    expect(
      deriveScopedFilterOptions(multiTeam, { team: "alpha", context: "proj::B" }, baseOptions),
    ).toEqual({
      teams: ["alpha", "beta"],
      contexts: ["proj::A", "proj::B"],
      milestones: ["v1.1"],
    });

    expect(resolvePresetDates("30d", "2026-01-01", "2026-11-18")).toEqual({
      startDate: "2026-10-19",
      endDate: "2026-11-18",
    });
    expect(resolvePresetDates("90d", "2026-01-01", "2026-11-18")).toEqual({
      startDate: "2026-08-20",
      endDate: "2026-11-18",
    });
    expect(resolvePresetDates("1y", "2026-06-01", "2026-11-18")).toEqual({
      startDate: "2026-06-01",
      endDate: "2026-11-18",
    });
    expect(resolvePresetDates("all", "2026-01-01", "2026-11-18")).toEqual({
      startDate: "2026-01-01",
      endDate: "2026-11-18",
    });
    expect(resolvePresetDates("custom", "2026-01-01", "2026-11-18", "2026-03-01", "2026-04-01")).toEqual({
      startDate: "2026-03-01",
      endDate: "2026-04-01",
    });
  });

  it("round-trips global scope filters in URL search and ignores defaults or malformed dates", () => {
    const defaultSearch = buildUrlSearch(true, null, {}, {
      team: "All",
      context: "All",
      milestone: "All",
      preset: "all",
      startDate: "2026-01-01",
      endDate: "2026-11-18",
    });
    expect(defaultSearch).toBe("");

    const scopedSearch = buildUrlSearch(true, null, { stage: "Review" }, {
      team: "alpha",
      context: "proj::A",
      milestone: "v1.0",
      preset: "90d",
    });
    expect(scopedSearch).toContain("g_team=alpha");
    expect(scopedSearch).toContain("g_context=proj%3A%3AA");
    expect(scopedSearch).toContain("g_milestone=v1.0");
    expect(scopedSearch).toContain("g_preset=90d");
    expect(parseGlobalFiltersUrl(scopedSearch)).toEqual({
      team: "alpha",
      context: "proj::A",
      milestone: "v1.0",
      preset: "90d",
    });

    const customSearch = buildUrlSearch(false, null, {}, {
      preset: "custom",
      startDate: "2026-05-01",
      endDate: "2026-06-15",
    });
    expect(parseGlobalFiltersUrl(customSearch)).toEqual({
      preset: "custom",
      startDate: "2026-05-01",
      endDate: "2026-06-15",
    });

    expect(parseGlobalFiltersUrl("?g_preset=custom&g_start=not-a-date&g_end=2026-99-99")).toEqual({
      preset: "custom",
    });
  });
});
