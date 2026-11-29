import { describe, expect, it } from "vitest";

import type { RawIssue } from "../../src/types.js";
import { defaultRule, parseRuleFile } from "../../src/rules/loader.js";
import type { DomainRule } from "../../src/rules/loader.js";
import { processIssues } from "../../src/rules/process.js";

const NOW = new Date("2025-03-01T12:00:00Z");

function issue(id: number, overrides: Partial<RawIssue> = {}): RawIssue {
  return {
    id,
    iid: id,
    project_id: 1,
    title: `Issue ${id}`,
    state: "opened",
    created_at: "2025-01-01T00:00:00Z",
    updated_at: "2025-02-20T00:00:00Z",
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

function rule(text: string): DomainRule {
  const parsed = parseRuleFile("t.yaml", text);
  if (parsed.rule === null) throw new Error(JSON.stringify(parsed.problems));
  return parsed.rule;
}

describe("processIssues", () => {
  it("returns nothing for no issues", () => {
    expect(processIssues([], defaultRule(), NOW)).toEqual({ valid: [], quality: [] });
  });

  it("uses the supplied clock for age, staleness, and days in stage", () => {
    const r = rule("validation: {stale_threshold_days: 10}\nworkflow: {stages: [{name: Doing, labels: [doing]}]}\n");
    const issues = [issue(1)];
    const early = processIssues(issues, r, new Date("2025-03-01T12:00:00Z")).valid[0];
    const late = processIssues(issues, r, new Date("2025-03-11T12:00:00Z")).valid[0];
    expect([early?.age_days, early?.is_stale, early?.days_in_stage]).toEqual([59, false, 9]);
    expect([late?.age_days, late?.is_stale, late?.days_in_stage]).toEqual([69, true, 19]);
  });

  it("normalizes offsets and zone-less timestamps to UTC ISO", () => {
    const row = processIssues(
      [issue(1, { created_at: "2025-01-01T03:00:00+02:00", updated_at: "2025-02-01T00:00:00" })],
      defaultRule(),
      NOW,
    ).valid[0];
    expect(row?.created_at).toBe("2025-01-01T01:00:00.000Z");
    expect(row?.updated_at).toBe("2025-02-01T00:00:00.000Z");
  });

  it("classifies by first matching value, labels or title", () => {
    const r = rule(`
classification:
  type:
    Bug: {labels: ["type::bug"], title: ["contains:crash"]}
    Feature: {labels: ["type::feature"]}
  priority:
    High: {labels: ["p1"]}
    Low: {labels: ["p2"]}
`);
    const [a, b, c] = processIssues(
      [
        issue(1, { labels: ["type::feature"], title: "crash" }),
        issue(2, { labels: ["type::feature", "p2"] }),
        issue(3),
      ],
      r,
      NOW,
    ).valid;
    expect([a?.issue_type, a?.priority, a?.priority_rank]).toEqual(["Bug", null, null]);
    expect([b?.issue_type, b?.priority, b?.priority_rank]).toEqual(["Feature", "Low", 1]);
    expect([c?.issue_type, c?.team]).toEqual([null, "default"]);
  });

  it("omits classification columns the rule does not define", () => {
    const row = processIssues([issue(1)], rule("team: t\n"), NOW).valid[0];
    expect(row).toBeDefined();
    expect(Object.keys(row ?? {})).not.toContain("issue_type");
    expect(Object.keys(row ?? {})).not.toContain("team");
    expect(row?.priority_rank).toBeNull();
  });

  it("explodes by context and keeps unmatched issues without context", () => {
    const r = rule(`
contexts:
  rules:
    - {name: A, labels: ["contains:a-"]}
    - {name: B, labels: ["exact:b"], title: ["contains:bee"]}
`);
    const { valid } = processIssues(
      [
        issue(1, { labels: ["a-1", "a-2", "b"] }),
        issue(2, { title: "a bee" }),
        issue(3),
      ],
      r,
      NOW,
    );
    expect(valid.map((row) => [row.id, row.context, row.context_group])).toEqual([
      [1, "a-1", "A"],
      [1, "a-2", "A"],
      [1, "b", "B"],
      [2, "B", "B"],
      [3, null, null],
    ]);
  });

  it("flags orphans with MISSING_CONTEXT and does not validate them", () => {
    const r = rule(`
classification:
  type: {Bug: {labels: [bug]}}
contexts:
  require_assignment: true
  rules: [{name: A, labels: ["exact:a"]}]
validation:
  required_labels: {Bug: ["exact:impact"]}
`);
    const { valid, quality } = processIssues(
      [issue(1, { labels: ["a", "bug"] }), issue(2, { labels: ["bug"] })],
      r,
      NOW,
    );
    expect(valid.map((row) => [row.id, row.context])).toEqual([[1, "a"], [2, null]]);
    expect(quality.map((row) => [row.id, row.error_code])).toEqual([
      [1, "MISSING_LABEL"],
      [2, "MISSING_CONTEXT"],
    ]);
  });

  it("returns every issue twice when all issues are orphans (Python behavior)", () => {
    const r = rule(`
contexts:
  require_assignment: true
  rules: [{name: A, labels: ["exact:a"]}]
`);
    const { valid, quality } = processIssues([issue(1), issue(2)], r, NOW);
    expect(valid.map((row) => row.id)).toEqual([1, 2, 1, 2]);
    expect(quality.map((row) => row.error_code)).toEqual(["MISSING_CONTEXT", "MISSING_CONTEXT"]);
  });

  it("assigns stages by rule order and sends closed issues to Done", () => {
    const r = rule(`
workflow:
  stages:
    - {name: Build, labels: [build], type: active}
    - {name: Review, labels: [review]}
`);
    const { valid } = processIssues(
      [
        issue(1, { labels: ["review", "build"] }),
        issue(2),
        issue(3, { state: "closed", closed_at: "2025-02-01T00:00:00Z", labels: ["build"] }),
      ],
      r,
      NOW,
    );
    expect(valid.map((row) => [row.id, row.stage, row.stage_type, row.stage_order])).toEqual([
      [1, "Build", "active", 1],
      [2, "Backlog", "waiting", 0],
      [3, "Done", "completed", 2],
    ]);
  });

  it("leaves closed issues in Backlog when the rule has no stages", () => {
    const { valid } = processIssues(
      [issue(1, { state: "closed", closed_at: "2025-02-01T00:00:00Z" })],
      defaultRule(),
      NOW,
    );
    expect(valid[0]?.stage).toBe("Backlog");
  });

  it("validates open issues only and lists open rows before closed rows", () => {
    const r = rule(`
classification:
  type: {Bug: {labels: ["type::bug"]}}
validation:
  required_labels: {Bug: ["contains:impact::"]}
`);
    const { valid, quality } = processIssues(
      [
        issue(1, { state: "closed", closed_at: "2025-02-01T00:00:00Z", labels: ["type::bug"] }),
        issue(2, { labels: ["type::bug"] }),
      ],
      r,
      NOW,
    );
    expect(valid.map((row) => row.id)).toEqual([2, 1]);
    expect(quality.map((row) => [row.id, row.error_code, row.error_message])).toEqual([
      [2, "MISSING_LABEL", "Missing required label: contains:impact::"],
    ]);
  });

  it("reports conflicting type labels, orphan tasks, and long cycle times", () => {
    const r = rule("validation: {max_cycle_time_days: 10}\n");
    const { quality } = processIssues(
      [
        issue(1, { labels: ["type::bug", "type::task"] }),
        issue(2, { work_item_type: "TASK", parent_id: 404 }),
        issue(3, {
          state: "closed",
          created_at: "2025-01-01T00:00:00Z",
          closed_at: "2025-02-01T00:00:00Z",
        }),
        issue(4, { created_at: "2025-01-01T00:00:00Z" }),
      ],
      r,
      NOW,
    );
    expect(quality.map((row) => [row.id, row.error_code, row.error_message])).toEqual([
      [1, "CONFLICTING_LABELS", "Issue has conflicting type labels"],
      [2, "ORPHAN_TASK", "Task references non-existent parent: 404"],
      [3, "EXCEEDS_CYCLE_TIME", "Cycle time 31 d exceeds 10 d"],
    ]);
  });

  it("flags a closed issue over the cycle time limit, also when no issue is open", () => {
    const r = rule("validation: {max_cycle_time_days: 10}\n");
    const { quality } = processIssues(
      [
        issue(1, { state: "closed", created_at: "2025-01-01T00:00:00Z", closed_at: "2025-01-12T00:00:00Z" }),
        issue(2, { state: "closed", created_at: "2025-01-01T00:00:00Z", closed_at: "2025-01-11T00:00:00Z" }),
      ],
      r,
      NOW,
    );
    expect(quality.map((row) => [row.id, row.error_code, row.error_message])).toEqual([
      [1, "EXCEEDS_CYCLE_TIME", "Cycle time 11 d exceeds 10 d"],
    ]);
  });

  it("names the field and type of a missing required field", () => {
    const r = rule(`
classification:
  type: {Bug: {labels: ["type::bug"]}}
validation:
  required_fields: {Bug: [milestone]}
`);
    const { quality } = processIssues([issue(1, { labels: ["type::bug"] })], r, NOW);
    expect(quality.map((row) => [row.id, row.error_code, row.error_message])).toEqual([
      [1, "MISSING_FIELD", "Missing milestone (required for Bug)"],
    ]);
  });

  it("throws when required_labels is set without a type classification (Python KeyError)", () => {
    const r = rule(`
classification:
  priority: {P1: {labels: [p1]}}
validation:
  required_labels: {Bug: ["contains:x"]}
`);
    expect(() => processIssues([issue(1)], r, NOW)).toThrow(/required_labels needs a type classification/);
  });

  it("does not mutate its inputs", () => {
    const issues = [issue(1, { labels: ["a"] })];
    const snapshot = JSON.stringify(issues);
    const r = rule("classification:\n  type: {A: {labels: [a]}}\n");
    const before = JSON.stringify([...r.classification]);
    processIssues(issues, r, NOW);
    expect(JSON.stringify(issues)).toBe(snapshot);
    expect(JSON.stringify([...r.classification])).toBe(before);
  });
});
