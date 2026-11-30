import { describe, expect, it } from "vitest";
import {
  buildMilestoneTimelineData,
  buildMonthTicks,
  buildUnscheduledMilestonesData,
  selectVisibleUnscheduledRows,
  naturalCompare,
} from "../timeline";
import type { IssueItem } from "../types";

function makeMsIssue(partial: Partial<IssueItem>): IssueItem {
  return {
    id: 1,
    iid: 1,
    project_id: 101,
    title: "Issue",
    state: "opened",
    created_at: "2026-10-01T00:00:00+00:00",
    updated_at: "2026-10-02T00:00:00+00:00",
    closed_at: null,
    labels: [],
    contexts: [],
    work_item_type: "ISSUE",
    parent_id: null,
    child_ids: [],
    web_url: null,
    assignee: "alex",
    milestone: "v1.0",
    milestone_id: 10,
    milestone_due_date: "2026-11-30T00:00:00+00:00",
    milestone_start_date: null,
    age_days: 5,
    cycle_time: null,
    is_stale: false,
    issue_type: "Task",
    impact: null,
    priority: "P2",
    priority_rank: 1,
    team: "default",
    stage: "Implementation",
    stage_type: "active",
    stage_order: 1,
    days_in_stage: 2,
    quality_signals: [],
    quality_hints: [],
    ...partial,
  };
}

describe("timeline", () => {
  it("orders versions naturally", () => {
    const sorted = ["v2.4.10", "v2.4.2", "v2.4.9"].sort(naturalCompare);
    expect(sorted).toEqual(["v2.4.2", "v2.4.9", "v2.4.10"]);
  });

  it("classifies dated milestone statuses, skips undated ones, and alternates laneY", () => {
    const now = new Date("2026-11-18T00:00:00Z");
    const issues: IssueItem[] = [
      makeMsIssue({ id: 1, milestone: "v1.1", state: "opened", milestone_due_date: "2026-10-10T00:00:00Z" }),
      makeMsIssue({ id: 2, milestone: "v1.2", state: "closed", milestone_due_date: "2026-10-20T00:00:00Z" }),
      makeMsIssue({ id: 3, milestone: "v1.3", state: "opened", milestone_due_date: "2026-12-10T00:00:00Z" }),
      makeMsIssue({ id: 4, milestone: "v2.4.10", state: "opened", milestone_due_date: null }),
      makeMsIssue({ id: 5, milestone: "v2.4.9", state: "opened", milestone_due_date: null }),
      makeMsIssue({ id: 6, milestone: "old-undated", state: "closed", milestone_due_date: null }),
    ];

    const model = buildMilestoneTimelineData(issues, {}, "v1.3", now);
    expect(model).not.toBeNull();
    expect(model!.points.map((p) => p.title)).toEqual(["v1.1", "v1.2", "v1.3"]);
    expect(model!.points.map((p) => p.status)).toEqual(["Overdue", "Complete", "On Track"]);
    expect(model!.points.map((p) => p.laneY)).toEqual([1, -1, 1]);
    expect(model!.points[2].isHighlighted).toBe(true);
    expect(model!.points[0].isDimmed).toBe(true);
    expect(model!.points[0].dueDateLabel).toBe("2026-10-10");
    expect("separatorTimeMs" in model!).toBe(false);
  });

  it("returns null when no milestone has a due date", () => {
    const issues = [makeMsIssue({ milestone: "v3", milestone_due_date: null })];
    expect(buildMilestoneTimelineData(issues, {}, null)).toBeNull();
  });

  describe("one-year window", () => {
    const DAY = 86_400_000;
    const now = new Date("2026-11-18T00:00:00Z");
    const nowMs = now.getTime();
    const issues: IssueItem[] = [
      makeMsIssue({ id: 1, milestone: "v0.1", state: "closed", milestone_due_date: "2024-03-01T00:00:00Z" }),
      makeMsIssue({ id: 2, milestone: "v0.5", state: "closed", milestone_due_date: "2025-02-01T00:00:00Z" }),
      makeMsIssue({ id: 3, milestone: "v1.0", state: "closed", milestone_due_date: "2026-08-01T00:00:00Z" }),
      makeMsIssue({ id: 4, milestone: "v1.1", milestone_due_date: "2026-12-15T00:00:00Z" }),
      makeMsIssue({ id: 5, milestone: "v2.0", milestone_due_date: "2027-04-01T00:00:00Z" }),
      makeMsIssue({ id: 6, milestone: "backlog", milestone_due_date: "2100-01-01T00:00:00Z" }),
    ];

    it("spans today - 182 days to today + 183 days and lists only in-window releases", () => {
      const model = buildMilestoneTimelineData(issues, {}, null, now)!;
      expect(model.minTimeMs).toBe(nowMs - 182 * DAY);
      expect(model.maxTimeMs).toBe(nowMs + 183 * DAY);
      expect(model.points.map((p) => p.title)).toEqual(["v1.0", "v1.1", "v2.0"]);
      expect(model.points.map((p) => p.laneY)).toEqual([1, -1, 1]);
    });

    it("counts hidden releases on each end, including a far-future placeholder", () => {
      const model = buildMilestoneTimelineData(issues, {}, null, now)!;
      expect(model.hiddenEarlierCount).toBe(2);
      expect(model.hiddenLaterCount).toBe(1);
      expect(model.outOfWindowCount).toBe(3);
    });

    it("fits every dated release in show-all mode", () => {
      const model = buildMilestoneTimelineData(issues, {}, null, now, true)!;
      expect(model.points).toHaveLength(6);
      expect(model.hiddenEarlierCount).toBe(0);
      expect(model.hiddenLaterCount).toBe(0);
      expect(model.outOfWindowCount).toBe(3);
      expect(model.minTimeMs).toBe(Date.parse("2024-03-01T00:00:00Z") - 14 * DAY);
      expect(model.maxTimeMs).toBe(Date.parse("2100-01-01T00:00:00Z"));
    });

    it("keeps a selected out-of-window milestone and widens the scale to it", () => {
      const model = buildMilestoneTimelineData(issues, {}, "v0.5", now)!;
      expect(model.points.map((p) => p.title)).toEqual(["v0.5", "v1.0", "v1.1", "v2.0"]);
      expect(model.points[0].isHighlighted).toBe(true);
      expect(model.minTimeMs).toBe(Date.parse("2025-02-01T00:00:00Z"));
      expect(model.maxTimeMs).toBe(nowMs + 183 * DAY);
      expect(model.hiddenEarlierCount).toBe(1);
      expect(model.hiddenLaterCount).toBe(1);
      expect(model.outOfWindowCount).toBe(3);
    });

    it("shifts the window by the offset and counts hidden releases against it", () => {
      const model = buildMilestoneTimelineData(issues, {}, null, now, false, -500 * DAY)!;
      expect(model.minTimeMs).toBe(nowMs - 682 * DAY);
      expect(model.maxTimeMs).toBe(nowMs - 317 * DAY);
      expect(model.points.map((p) => p.title)).toEqual(["v0.5"]);
      expect(model.hiddenEarlierCount).toBe(1);
      expect(model.hiddenLaterCount).toBe(4);
      expect(model.outOfWindowCount).toBe(5);

      const future = buildMilestoneTimelineData(issues, {}, null, now, false, 150 * DAY)!;
      expect(future.points.map((p) => p.title)).toEqual(["v1.1", "v2.0"]);
      expect(future.hiddenEarlierCount).toBe(3);
      expect(future.hiddenLaterCount).toBe(1);
    });

    it("does not pin the selected milestone while the window is shifted", () => {
      const model = buildMilestoneTimelineData(issues, {}, "v0.1", now, false, -500 * DAY)!;
      expect(model.points.map((p) => p.title)).toEqual(["v0.5"]);
      expect(model.points[0].isDimmed).toBe(true);
      expect(model.hiddenEarlierCount).toBe(1);
      expect(model.minTimeMs).toBe(nowMs - 682 * DAY);
    });

    it("ignores the offset in show-all mode", () => {
      const plain = buildMilestoneTimelineData(issues, {}, null, now, true)!;
      const shifted = buildMilestoneTimelineData(issues, {}, null, now, true, -500 * DAY)!;
      expect(shifted).toEqual(plain);
    });

    it("bounds the offset to keep the window within 30 days of the dated releases", () => {
      const model = buildMilestoneTimelineData(issues, {}, null, now)!;
      const earliest = Date.parse("2024-03-01T00:00:00Z");
      const latest = Date.parse("2100-01-01T00:00:00Z");
      expect(model.minOffsetMs).toBe(earliest - 30 * DAY - (nowMs + 183 * DAY));
      expect(model.maxOffsetMs).toBe(latest + 30 * DAY - (nowMs - 182 * DAY));

      const minModel = buildMilestoneTimelineData(issues, {}, null, now, false, model.minOffsetMs)!;
      expect(minModel.maxTimeMs).toBe(earliest - 30 * DAY);
      const maxModel = buildMilestoneTimelineData(issues, {}, null, now, false, model.maxOffsetMs)!;
      expect(maxModel.minTimeMs).toBe(latest + 30 * DAY);
    });

    it("clamps an offset beyond the bounds", () => {
      const bounds = buildMilestoneTimelineData(issues, {}, null, now)!;
      const atMax = buildMilestoneTimelineData(issues, {}, null, now, false, bounds.maxOffsetMs)!;
      const beyond = buildMilestoneTimelineData(issues, {}, null, now, false, bounds.maxOffsetMs + 100 * DAY)!;
      expect(beyond).toEqual(atMax);
      const beyondMin = buildMilestoneTimelineData(issues, {}, null, now, false, bounds.minOffsetMs - 100 * DAY)!;
      expect(beyondMin.minTimeMs).toBe(nowMs - 182 * DAY + bounds.minOffsetMs);
    });

    it("always includes offset 0 in the bounds", () => {
      const future = [
        makeMsIssue({ id: 1, milestone: "a", milestone_due_date: "2028-01-01T00:00:00Z" }),
        makeMsIssue({ id: 2, milestone: "b", milestone_due_date: "2028-06-01T00:00:00Z" }),
      ];
      const model = buildMilestoneTimelineData(future, {}, null, now)!;
      expect(model.minOffsetMs).toBe(0);
      expect(model.maxOffsetMs).toBeGreaterThan(0);

      const past = [makeMsIssue({ id: 3, milestone: "c", milestone_due_date: "2020-01-01T00:00:00Z" })];
      const pastModel = buildMilestoneTimelineData(past, {}, null, now)!;
      expect(pastModel.maxOffsetMs).toBe(0);
      expect(pastModel.minOffsetMs).toBeLessThan(0);
    });

    it("returns an empty rail with counts when every release is outside the window", () => {
      const model = buildMilestoneTimelineData([issues[0], issues[5]], {}, null, now)!;
      expect(model.points).toEqual([]);
      expect(model.hiddenEarlierCount).toBe(1);
      expect(model.hiddenLaterCount).toBe(1);
    });
  });

  it("builds month ticks on UTC month starts within range and under maxCount", () => {
    const minMs = Date.UTC(2026, 0, 15);
    const maxMs = Date.UTC(2026, 11, 20);
    const ticks = buildMonthTicks(minMs, maxMs, 4);
    expect(ticks.length).toBeGreaterThan(0);
    expect(ticks.length).toBeLessThanOrEqual(4);
    for (const tick of ticks) {
      const dt = new Date(tick.ms);
      expect(dt.getUTCDate()).toBe(1);
      expect(dt.getUTCHours()).toBe(0);
      expect(tick.ms).toBeGreaterThanOrEqual(minMs);
      expect(tick.ms).toBeLessThanOrEqual(maxMs);
    }
    expect(ticks[0].label).toBe("Feb 26");
    expect(buildMonthTicks(minMs, maxMs, 12)).toHaveLength(11);
  });

  it("summarizes unscheduled milestones from open issues", () => {
    const issues: IssueItem[] = [
      makeMsIssue({ id: 1, milestone: "v2.10", milestone_due_date: null, priority: "P1", priority_rank: 0, issue_type: "Bug", age_days: 10 }),
      makeMsIssue({ id: 2, milestone: "v2.10", milestone_due_date: null, priority: "P2", priority_rank: 1, issue_type: "Bug", age_days: 40 }),
      makeMsIssue({ id: 3, milestone: "v2.10", milestone_due_date: null, priority: "", priority_rank: null, issue_type: "", age_days: 3 }),
      makeMsIssue({ id: 4, milestone: "v2.10", milestone_due_date: null, state: "closed", age_days: 900 }),
      makeMsIssue({ id: 5, milestone: "v2.9", milestone_due_date: null, priority: "P2", priority_rank: 1, issue_type: "Task", age_days: 7 }),
      makeMsIssue({ id: 6, milestone: "Backlog", milestone_due_date: null, priority: "P2", priority_rank: 1, issue_type: "Task", age_days: 1 }),
      makeMsIssue({ id: 7, milestone: "Backlog", milestone_due_date: "2026-12-01T00:00:00Z" }),
      makeMsIssue({ id: 8, milestone: "Spike", milestone_due_date: null, state: "closed" }),
      makeMsIssue({ id: 9, milestone: "Spike2", milestone_due_date: null, state: "closed" }),
      makeMsIssue({ id: 10, milestone: null, milestone_due_date: null }),
    ];

    const model = buildUnscheduledMilestonesData(issues, {}, ["P1", "P2"], "dark");
    expect(model.rows.map((r) => r.title)).toEqual(["v2.10", "v2.9"]);
    expect(model.hiddenClosedCount).toBe(2);
    expect(model.openIssueCount).toBe(4);

    const top = model.rows[0];
    expect(top.openCount).toBe(3);
    expect(top.totalCount).toBe(4);
    expect(top.oldestOpenDays).toBe(40);
    expect(top.byPriority.map((s) => [s.label, s.count])).toEqual([
      ["P1", 1],
      ["P2", 1],
      ["Unset", 1],
    ]);
    expect(top.byType.map((s) => [s.label, s.count])).toEqual(
      expect.arrayContaining([
        ["Bug", 2],
        ["Unset", 1],
      ]),
    );
    expect(top.byType[top.byType.length - 1].label).toBe("Unset");
    expect(model.priorityLegend.map((s) => [s.label, s.count])).toEqual([
      ["P1", 1],
      ["P2", 2],
      ["Unset", 1],
    ]);
    expect(model.typeLegend.reduce((sum, s) => sum + s.count, 0)).toBe(4);
  });

  it("sorts unscheduled rows by open count, then natural title", () => {
    const issues: IssueItem[] = [
      makeMsIssue({ id: 1, milestone: "v2.10", milestone_due_date: null }),
      makeMsIssue({ id: 2, milestone: "v2.9", milestone_due_date: null }),
      makeMsIssue({ id: 3, milestone: "big", milestone_due_date: null }),
      makeMsIssue({ id: 4, milestone: "big", milestone_due_date: null }),
    ];
    const model = buildUnscheduledMilestonesData(issues, {}, [], "light");
    expect(model.rows.map((r) => r.title)).toEqual(["big", "v2.9", "v2.10"]);
  });

  it("pins the selected unscheduled row into the visible rows", () => {
    const issues: IssueItem[] = ["a", "b", "c", "d"].map((title, idx) =>
      makeMsIssue({ id: idx + 1, milestone: title, milestone_due_date: null }),
    );
    const { rows } = buildUnscheduledMilestonesData(issues, {}, [], "dark");
    const titles = (active: string | null) =>
      selectVisibleUnscheduledRows(rows, active, 2).map((r) => r.title);
    expect(titles(null)).toEqual(["a", "b"]);
    expect(titles("a")).toEqual(["a", "b"]);
    expect(titles("d")).toEqual(["a", "d"]);
    expect(titles("missing")).toEqual(["a", "b"]);
  });
});
