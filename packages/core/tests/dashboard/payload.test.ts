import { describe, expect, it } from "vitest";

import { buildDashboardPayload, buildSyncStatus } from "../../src/dashboard/payload.js";
import type { DashboardPayloadInput } from "../../src/dashboard/payload.js";
import { loadRules } from "../../src/rules/index.js";
import type { RawIssue, RawLabel, RawMergeRequest } from "../../src/types.js";

const NOW = new Date("2026-11-10T12:00:00Z");

const RULE = `
project_ids: []
team: "default"
classification:
  priority:
    P1:
      labels: ["priority::1"]
    P2:
      labels: ["priority::2"]
contexts:
  rules:
    - name: A
      labels: ["exact:project::A"]
    - name: B
      labels: ["exact:project::B"]
workflow:
  stages:
    - name: "Review"
      labels: ["workflow::review"]
      type: "waiting"
      description: "Peer review"
colors:
  dark:
    p1: "#ff0055"
  light:
    p1: "#cc0044"
`;

function issue(id: number, overrides: Partial<RawIssue> = {}): RawIssue {
  return {
    id,
    iid: id,
    project_id: 101,
    title: `Issue ${id}`,
    state: "opened",
    created_at: "2026-11-01T10:00:00Z",
    updated_at: "2026-11-02T10:00:00Z",
    closed_at: null,
    labels: [],
    description: null,
    work_item_type: "ISSUE",
    parent_id: null,
    child_ids: [],
    web_url: null,
    assignee: null,
    milestone: null,
    milestone_id: null,
    milestone_due_date: null,
    milestone_start_date: null,
    ...overrides,
  };
}

const LABELS: RawLabel[] = [
  { id: 1, name: "project::A", color: "#4facfe", description: null, project_id: 101, text_color: "#050811" },
];

function build(
  issues: RawIssue[],
  overrides: Partial<DashboardPayloadInput> = {},
): ReturnType<typeof buildDashboardPayload> {
  return buildDashboardPayload({
    issues,
    labels: LABELS,
    ruleSet: loadRules([{ name: "default.yaml", text: RULE }]),
    now: NOW,
    syncStatus: buildSyncStatus(null, null),
    version: "1.2.3",
    ...overrides,
  });
}

describe("buildDashboardPayload", () => {
  const issues = [
    issue(1, {
      iid: 10,
      labels: ["type::bug", "type::feature", "project::A", "project::B", "priority::1", "workflow::review"],
      child_ids: [11],
    }),
    issue(2, {
      iid: 11,
      state: "closed",
      closed_at: "2026-10-20T09:00:00Z",
      created_at: "2026-10-15T08:00:00Z",
      updated_at: "2026-10-20T09:00:00Z",
      labels: ["priority::2", "project::A"],
      parent_id: 10,
      assignee: "alice",
      milestone: "v1.0",
      milestone_id: 500,
      milestone_due_date: "2026-11-15",
      milestone_start_date: "2026-10-01",
    }),
  ];

  it("surfaces rule findings as hints, once per issue, without the conflicting-labels duplicate", () => {
    const rule = `
project_ids: []
team: "default"
classification:
  type:
    Bug:
      labels: ["type::bug"]
contexts:
  rules:
    - name: A
      labels: ["exact:project::A"]
    - name: B
      labels: ["exact:project::B"]
validation:
  max_cycle_time_days: 3
  required_labels:
    Bug: ["contains:impact::"]
  required_fields:
    Bug: [milestone]
`;
    const payload = build(
      [
        issue(1, { labels: ["type::bug", "type::feature", "project::A", "project::B"] }),
        issue(2, {
          state: "closed",
          closed_at: "2026-10-20T09:00:00Z",
          created_at: "2026-10-15T08:00:00Z",
          labels: ["project::A"],
          assignee: "alice",
        }),
      ],
      { ruleSet: loadRules([{ name: "default.yaml", text: rule }]) },
    );
    const [first, second] = payload.issues;
    expect(first?.quality_signals).toEqual([
      "MIXED_CLASSIFICATION",
      "UNASSIGNED_OWNER",
      "MISSING_LABEL",
      "MISSING_FIELD",
    ]);
    expect(first?.quality_hints.slice(2)).toEqual([
      "Missing required label: contains:impact::",
      "Missing milestone (required for Bug)",
    ]);
    expect(second?.quality_signals).toEqual(["EXCEEDS_CYCLE_TIME"]);
    expect(second?.quality_hints).toEqual(["Cycle time 5 d exceeds 3 d"]);
  });

  it("collapses contexts and enriches the payload", () => {
    const payload = build(issues);

    expect(payload.issues).toHaveLength(2);
    const [first, second] = payload.issues;
    expect(first?.id).toBe(1);
    expect(first?.contexts).toEqual(["project::A", "project::B"]);
    expect(first?.assignee).toBe("Unassigned");
    expect(first?.priority).toBe("P1");
    expect(first?.parent_id).toBeNull();
    expect(first?.child_ids).toEqual([11]);
    expect(first?.quality_signals).toEqual([
      "MIXED_CLASSIFICATION",
      "UNASSIGNED_OWNER",
      "MISSING_MILESTONE",
    ]);
    expect(first?.stage).toBe("Review");
    expect(second?.id).toBe(2);
    expect(second?.parent_id).toBe(10);
    expect(second?.cycle_time).toBe(5);
    expect(second?.milestone_due_date).toBe("2026-11-15T00:00:00+00:00");
    expect(second?.quality_signals).toEqual([]);
    expect(second?.stage).toBe("Done");

    expect(payload.filter_options).toEqual({
      teams: ["default"],
      contexts: ["project::A", "project::B"],
      milestones: ["v1.0"],
      min_date: "2026-10-15",
      max_date: "2026-11-01",
    });
    expect(payload.palettes.dark["p1"]).toBe("#ff0055");
    expect(payload.palettes.light["p1"]).toBe("#cc0044");
    expect(payload.palettes.priority_order).toEqual(["P1", "P2"]);
    expect(payload.stages.map((s) => s.name)).toEqual(["Review"]);
    expect(payload.label_styles["project::A"]).toEqual({ color: "#4facfe", text_color: "#050811" });
    expect(payload.version).toBe("1.2.3");
    expect(payload.generated_at).toBe("2026-11-10T12:00:00+00:00");
  });

  it("returns the empty-dataset payload without issues", () => {
    const payload = build([]);

    expect(payload.issues).toEqual([]);
    expect(payload.filter_options).toEqual({
      teams: [],
      contexts: [],
      milestones: [],
      min_date: null,
      max_date: null,
    });
    expect(payload.stages.map((s) => s.name)).toEqual(["Review"]);
    expect(payload.palettes.priority_order).toEqual(["P1", "P2"]);
    expect(Object.keys(payload.label_styles)).toEqual(["project::A"]);
  });

  it("lists the merge requests newest update first, also without issues, and none by default", () => {
    const mr = (id: number, updated_at: string, overrides: Partial<RawMergeRequest> = {}): RawMergeRequest => ({
      id,
      iid: id,
      project_id: 101,
      title: `MR ${id}`,
      draft: false,
      author: "ann",
      assignees: [],
      reviewers: ["bob"],
      reference: `g/p!${id}`,
      web_url: null,
      created_at: "2026-11-01T00:00:00.000Z",
      updated_at,
      issue_ids: [7],
      issues_updated_at: updated_at,
      ...overrides,
    });
    const mergeRequests = [
      mr(1, "2026-11-02T00:00:00.000Z"),
      mr(2, "2026-11-04T00:00:00.000Z", { draft: true, author: null }),
      mr(3, "2026-11-03T00:00:00.000Z"),
    ];

    for (const issues of [[], [issue(1)]]) {
      const { merge_requests } = build(issues, { mergeRequests });
      expect(merge_requests.map((m) => m.id)).toEqual([2, 3, 1]);
      expect(merge_requests[0]).toEqual({
        id: 2,
        iid: 2,
        project_id: 101,
        title: "MR 2",
        reference: "g/p!2",
        web_url: null,
        draft: true,
        author: null,
        assignees: [],
        reviewers: ["bob"],
        created_at: "2026-11-01T00:00:00.000Z",
        updated_at: "2026-11-04T00:00:00.000Z",
        issue_ids: [7],
      });
    }
    expect(build([issue(1)]).merge_requests).toEqual([]);
    expect(build([]).merge_requests).toEqual([]);
  });

  it("defaults label colors and lets later project files win", () => {
    const payload = build([], {
      labels: [
        { id: 1, name: "x", color: "#111111", description: null, project_id: 5, text_color: null },
        { id: 2, name: "x", color: "#222222", description: null, project_id: 1000, text_color: "#fff" },
        { id: 3, name: "x", color: "#333333", description: null, project_id: 101, text_color: "#eee" },
      ],
    });
    // labels_1000.parquet sorts before labels_101.parquet and labels_5.parquet sorts last.
    expect(payload.label_styles["x"]).toEqual({ color: "#111111", text_color: "#000000" });
  });

  it("skips a failing project and keeps the others", () => {
    const failing = `
project_ids: [404]
classification:
  priority:
    P1:
      labels: ["p1"]
validation:
  required_labels:
    Bug: ["contains:x"]
`;
    const payload = build([issue(1), issue(2, { project_id: 404 })], {
      ruleSet: loadRules([
        { name: "a.yaml", text: RULE },
        { name: "b.yaml", text: failing },
      ]),
    });
    expect(payload.issues.map((i) => i.id)).toEqual([1]);
  });

  it("reports a project dropped by processing, naming the team and the cause", () => {
    const failing = `
project_ids: [404]
team: "Platform"
classification:
  priority:
    P1:
      labels: ["p1"]
validation:
  required_labels:
    Bug: ["contains:x"]
`;
    const ruleSet = loadRules([
      { name: "a.yaml", text: RULE },
      { name: "b.yaml", text: failing },
    ]);
    const payload = build([issue(1), issue(2, { project_id: 404 })], { ruleSet });
    expect(payload.processing_errors).toEqual([
      {
        project_id: 404,
        message:
          "The rules of team 'Platform' could not be applied: required_labels needs a type classification, but the rule set defines none.",
      },
    ]);
    expect(build([issue(1)]).processing_errors).toEqual([]);
    expect(build([], { ruleSet }).processing_errors).toEqual([]);
  });

  it("uses the built-in rule when no rule file applies", () => {
    const payload = build([issue(1, { labels: ["x"] })], { ruleSet: loadRules([]) });
    expect(payload.issues).toHaveLength(1);
    expect(payload.issues[0]?.team).toBeNull();
    expect(payload.issues[0]?.stage).toBe("Backlog");
    expect(payload.filter_options.teams).toEqual([]);
    expect(payload.palettes.priority_order).toEqual([]);
  });

  it("falls back to the issue's own values for blank fields", () => {
    const payload = build([issue(1, { title: "  None ", web_url: "None", work_item_type: "" })]);
    const item = payload.issues[0];
    expect(item?.title).toBe("");
    expect(item?.web_url).toBeNull();
    expect(item?.work_item_type).toBe("ISSUE");
  });
});

describe("buildSyncStatus", () => {
  it("includes structured fields sorted by project", () => {
    const sync = buildSyncStatus(
      [
        {
          project_id: 202,
          last_updated_at: "2026-11-01T09:00:00Z",
          last_sync_at: "2026-11-01T12:00:00Z",
          issue_count: 4,
          last_error: "403 Forbidden",
        },
        {
          project_id: 101,
          last_updated_at: "2026-11-02T09:00:00",
          last_sync_at: "2026-11-02T12:30:00",
          issue_count: 7,
          last_error: null,
        },
      ],
      "2026-11-01T06:00:00Z",
    );

    expect(sync.status).toBe("2 projects");
    expect(sync.last_sync).toBe("2026-11-02 12:30");
    expect(sync.last_sync_at).toBe("2026-11-02T12:30:00Z");
    expect(sync.last_full_sync_at).toBe("2026-11-01T06:00:00Z");
    expect(sync.projects.map((p) => p.project_id)).toEqual([101, 202]);
    expect(sync.projects[0]?.issue_count).toBe(7);
    expect(sync.projects[1]?.last_error).toBe("403 Forbidden");
  });

  it("is empty without a state", () => {
    const sync = buildSyncStatus(null, null);
    expect(sync.status).toBe("No sync data");
    expect(sync.last_sync).toBe("Never");
    expect(sync.last_sync_at).toBeNull();
    expect(sync.last_full_sync_at).toBeNull();
    expect(sync.projects).toEqual([]);
  });

  it("distinguishes no projects from projects never synced", () => {
    expect(buildSyncStatus([], null).status).toBe("No projects synced");
    const never = buildSyncStatus(
      [{ project_id: 1, last_updated_at: null, last_sync_at: null, issue_count: 0, last_error: null }],
      null,
    );
    expect(never.status).toBe("1 projects");
    expect(never.last_sync).toBe("Never");
    expect(never.last_sync_at).toBeNull();
  });
});
