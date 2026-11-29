import { describe, expect, it } from "vitest";
import { applySuggestions, isBacklogWord, otherUnmappedLabels, suggestRows } from "../ruleSuggestions";
import type { LabelInventoryItem } from "../labelInventory";
import type { RuleSetBody } from "../types";

function inv(...entries: Array<[string, number]>): LabelInventoryItem[] {
  return entries.map(([name, count]) => ({ name, count, color: null, textColor: null }));
}

function rule(overrides: Partial<RuleSetBody> = {}): RuleSetBody {
  return {
    project_ids: [],
    team: "T",
    classification: [],
    contexts: { rules: [], require_assignment: false },
    workflow: { stages: [] },
    validation: {
      required_labels: {},
      required_fields: {},
      stale_threshold_days: 30,
      max_cycle_time_days: 60,
    },
    colors: {},
    ...overrides,
  };
}

describe("suggestRows", () => {
  it("uses the section scopes and names rows from the value", () => {
    const items = inv(["type::bug", 10], ["kind::in-progress_x", 2], ["priority::1", 4], ["other", 9]);
    expect(suggestRows("type", rule(), items).map((s) => s.name)).toEqual(["Bug", "In Progress X"]);
    const pri = suggestRows("priority", rule(), items);
    expect(pri.map((s) => s.name)).toEqual(["P1"]);
    expect(pri[0]).toMatchObject({ label: "priority::1", count: 4, existingRowIndex: null });
  });

  it("skips labels already covered, including contains patterns", () => {
    const r = rule({
      classification: [
        {
          name: "type",
          values: [
            { name: "Bug", labels: ["type::bug"], title: [] },
            { name: "Feat", labels: ["contains:type::fea"], title: [] },
          ],
        },
      ],
    });
    const items = inv(["type::bug", 1], ["type::feature", 1], ["type::task", 1]);
    expect(suggestRows("type", r, items).map((s) => s.label)).toEqual(["type::task"]);
  });

  it("points at an existing row with the same name", () => {
    const r = rule({
      classification: [{ name: "type", values: [{ name: "bug", labels: ["x"], title: [] }] }],
    });
    const [s] = suggestRows("type", r, inv(["type::bug", 1]));
    expect(s.existingRowIndex).toBe(0);
  });

  it("orders impact, priority and stages by rank", () => {
    const imp = suggestRows(
      "impact",
      rule(),
      inv(["impact::low", 1], ["impact::zzz", 1], ["severity::critical", 1], ["sev::major", 1]),
    );
    expect(imp.map((s) => s.name)).toEqual(["Critical", "Major", "Low", "Zzz"]);

    const pri = suggestRows(
      "priority",
      rule(),
      inv(["priority::high", 1], ["priority::2", 1], ["priority::10", 1], ["priority::1", 1]),
    );
    expect(pri.map((s) => s.name)).toEqual(["P1", "P2", "P10", "High"]);

    const stages = suggestRows(
      "stages",
      rule(),
      inv(["workflow::done", 1], ["workflow::review", 1], ["status::in-progress", 1], ["stage::todo", 1]),
    );
    expect(stages.map((s) => s.name)).toEqual(["In Progress", "Review", "Done"]);
  });

  it("proposes stage kinds", () => {
    const stages = suggestRows(
      "stages",
      rule(),
      inv(["workflow::done", 1], ["workflow::qa", 1], ["workflow::coding", 1]),
    );
    const kinds = Object.fromEntries(stages.map((s) => [s.name, s.kind]));
    expect(kinds).toEqual({ Done: "completed", Qa: "waiting", Coding: "active" });
  });

  it("skips unused labels, empty names and Backlog stages", () => {
    expect(suggestRows("type", rule(), inv(["type::ghost", 0], ["type::-_", 3], ["type::ok", 1])).map((s) => s.name)).toEqual(["Ok"]);
    expect(suggestRows("stages", rule(), inv(["workflow::backlog", 5], ["status::Backlog", 2]))).toEqual([]);
  });

  it("returns nothing when no label matches", () => {
    expect(suggestRows("type", rule(), inv(["security", 1], ["priority::1", 1]))).toEqual([]);
  });
});

function names(section: Parameters<typeof suggestRows>[0], ...labels: string[]): Array<[string, string | undefined]> {
  return suggestRows(section, rule(), inv(...labels.map((l): [string, number] => [l, 1]))).map(
    (s) => [s.label, s.name],
  );
}

describe("suggestRows vocabulary for unscoped labels", () => {
  it("maps issue type words", () => {
    expect(
      names("type", "bug", "Defect", "fault", "feature", "enhancement", "story", "user story",
        "task", "chore", "maintenance", "epic", "incident", "user-story", "Bug"),
    ).toEqual(
      expect.arrayContaining([
        ["bug", "Bug"], ["Defect", "Bug"], ["fault", "Bug"], ["Bug", "Bug"],
        ["feature", "Feature"], ["enhancement", "Feature"], ["story", "Feature"],
        ["user story", "Feature"], ["user-story", "Feature"],
        ["task", "Task"], ["chore", "Task"], ["maintenance", "Task"],
        ["epic", "Epic"], ["incident", "Incident"],
      ]),
    );
    expect(names("type", "bug", "defect")).toHaveLength(2);
  });

  it("maps priority forms to P-rows", () => {
    expect(
      names("priority", "P1", "p2", "P3", "p4", "prio-1", "priority 2", "Priority_3", "urgent",
        "critical", "high priority", "medium priority", "low priority"),
    ).toEqual(
      expect.arrayContaining([
        ["P1", "P1"], ["p2", "P2"], ["P3", "P3"], ["p4", "P4"], ["prio-1", "P1"],
        ["priority 2", "P2"], ["Priority_3", "P3"], ["urgent", "P1"], ["critical", "P1"],
        ["high priority", "P2"], ["medium priority", "P3"], ["low priority", "P4"],
      ]),
    );
  });

  it("maps impact only for severity-like labels", () => {
    expect(
      names("impact", "severity: high", "severity-critical", "sev2", "sev1", "blocker", "major",
        "minor", "trivial", "impact medium", "severity low"),
    ).toEqual(
      expect.arrayContaining([
        ["severity: high", "High"], ["severity-critical", "Critical"], ["sev2", "High"],
        ["sev1", "Critical"], ["blocker", "Critical"], ["major", "High"], ["minor", "Low"],
        ["trivial", "Low"], ["impact medium", "Medium"], ["severity low", "Low"],
      ]),
    );
    expect(names("impact", "high", "low", "medium", "critical")).toEqual([]);
  });

  it("maps stage words with their kind and skips backlog words", () => {
    const stages = suggestRows(
      "stages",
      rule(),
      inv(
        ...["doing", "In Progress", "wip", "implementation", "development", "review", "Code Review",
          "in review", "qa", "testing", "test", "verification", "blocked", "on hold", "waiting",
          "done", "closed", "released", "resolved", "to do", "todo", "backlog", "open"].map(
          (l): [string, number] => [l, 1],
        ),
      ),
    );
    const byLabel = Object.fromEntries(stages.map((s) => [s.label, [s.name, s.kind]]));
    expect(byLabel).toEqual({
      doing: ["In Progress", "active"],
      "In Progress": ["In Progress", "active"],
      wip: ["In Progress", "active"],
      implementation: ["Implementation", "active"],
      development: ["Implementation", "active"],
      review: ["Review", "waiting"],
      "Code Review": ["Review", "waiting"],
      "in review": ["Review", "waiting"],
      qa: ["Testing", "waiting"],
      testing: ["Testing", "waiting"],
      test: ["Testing", "waiting"],
      verification: ["Testing", "waiting"],
      blocked: ["Blocked", "waiting"],
      "on hold": ["On Hold", "waiting"],
      waiting: ["Waiting", "waiting"],
      done: ["Done", "completed"],
      closed: ["Done", "completed"],
      released: ["Released", "completed"],
      resolved: ["Done", "completed"],
    });
  });

  it("does not guess beyond the lists", () => {
    const labels = ["security", "cve", "project::C", "p1-urgent", "critical-incident", "In Progress soon",
      "bugfix", "p5", "Sprint 12", "high", "workflow::unknown-thing-x"];
    for (const section of ["type", "impact", "priority"] as const) {
      expect(names(section, ...labels.slice(0, 10))).toEqual([]);
    }
    expect(names("stages", ...labels.slice(0, 10))).toEqual([]);
  });

  it("skips covered labels and applies an unscoped label as an exact pattern", () => {
    const r = rule({
      classification: [{ name: "type", values: [{ name: "Bug", labels: ["bug"], title: [] }] }],
    });
    expect(suggestRows("type", r, inv(["bug", 2], ["Defect", 1])).map((s) => s.label)).toEqual(["Defect"]);
    const next = applySuggestions("type", r, suggestRows("type", r, inv(["Defect", 1])));
    expect(next.classification[0].values[0]).toMatchObject({ name: "Bug", labels: ["bug", "Defect"] });
  });
});

describe("backlog words", () => {
  it("proposes no stage for them", () => {
    const labels = ["To Do", "todo", "backlog", "open", "status::todo", "workflow::backlog", "stage::to-do"];
    expect(suggestRows("stages", rule(), inv(...labels.map((l): [string, number] => [l, 2])))).toEqual([]);
  });

  it("are left out of the other labels", () => {
    const items = inv(["To Do", 4], ["todo", 3], ["backlog", 2], ["open", 2], ["status::todo", 1], ["security", 1]);
    expect(otherUnmappedLabels(rule(), items, []).map((i) => i.name)).toEqual(["security"]);
  });

  it("only count under a stage scope", () => {
    expect(isBacklogWord("type::open")).toBe(false);
    expect(isBacklogWord("Open")).toBe(true);
    expect(isBacklogWord("to_do")).toBe(true);
    expect(isBacklogWord("ready")).toBe(false);
  });
});

describe("otherUnmappedLabels", () => {
  it("lists used labels no pattern matches, minus the given ones, by count", () => {
    const r = rule({
      contexts: { rules: [{ name: "Sprint", labels: ["regex:^sprint-\\d+$", "contains:project::"], title: [] }], require_assignment: false },
      classification: [{ name: "type", values: [{ name: "Bug", labels: ["bug"], title: [] }] }],
    });
    const items = inv(["bug", 9], ["sprint-3", 4], ["project::A", 3], ["security", 2], ["cve", 5], ["zero", 0], ["taken", 7]);
    expect(otherUnmappedLabels(r, items, ["taken"]).map((i) => i.name)).toEqual(["cve", "security"]);
  });
});

describe("applySuggestions", () => {
  it("appends labels to existing rows and new rows at the end", () => {
    const r = rule({
      classification: [{ name: "type", values: [{ name: "Bug", labels: ["a"], title: [] }] }],
    });
    const chosen = suggestRows("type", r, inv(["type::bug", 1], ["type::task", 2], ["kind::task", 1]));
    const next = applySuggestions("type", r, chosen);
    const values = next.classification[0].values;
    expect(values.map((v) => [v.name, v.labels])).toEqual([
      ["Bug", ["a", "type::bug"]],
      ["Task", ["type::task", "kind::task"]],
    ]);
  });

  it("creates stages with the proposed kind", () => {
    const chosen = suggestRows("stages", rule(), inv(["workflow::done", 1]));
    const next = applySuggestions("stages", rule(), chosen);
    expect(next.workflow.stages).toEqual([
      { name: "Done", labels: ["workflow::done"], type: "completed", description: "" },
    ]);
  });
});
