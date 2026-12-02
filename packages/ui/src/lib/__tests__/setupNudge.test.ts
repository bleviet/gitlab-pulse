import { beforeEach, describe, expect, it } from "vitest";
import {
  computeSetupNudge,
  dismissSetup,
  issuesGovernedBy,
  isSetupDismissed,
  setupDismissKey,
  unmappedLabels,
} from "../setupNudge";
import type { IssueItem, RuleSetBody, RuleSetItem } from "../types";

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

function ruleSet(name: string, body: RuleSetBody, revision = "r1"): RuleSetItem {
  return { name, revision, rule: body };
}

function issue(labels: string[], extra: Partial<IssueItem> = {}): IssueItem {
  return {
    id: Math.floor(Math.random() * 1e9),
    project_id: 1,
    state: "opened",
    labels,
    issue_type: null,
    priority: "Unset",
    stage: "Backlog",
    ...extra,
  } as IssueItem;
}

function classified(labels: string[], extra: Partial<IssueItem> = {}): IssueItem {
  return issue(labels, { issue_type: "Bug", priority: "P1", stage: "Review", ...extra });
}

const shipped = rule({
  classification: [
    { name: "type", values: [{ name: "Bug", labels: ["type::bug"], title: [] }] },
    { name: "priority", values: [{ name: "P1", labels: ["priority::1"], title: [] }] },
  ],
  contexts: {
    rules: [{ name: "ProjectA", labels: ["contains:project::A"], title: [] }],
    require_assignment: false,
  },
  workflow: {
    stages: [
      { name: "Review", labels: ["workflow::review"], type: "waiting", description: "" },
    ],
  },
});

describe("unmappedLabels", () => {
  it("lists labels no classification, stage or context pattern matches, by count", () => {
    const issues = [
      issue(["type::bug", "bug", "In Progress"]),
      issue(["bug", "project::A", "workflow::review"]),
    ];
    expect(unmappedLabels(issues, shipped)).toEqual([
      { name: "bug", count: 2 },
      { name: "In Progress", count: 1 },
    ]);
  });

  it("honours contains: and regex: patterns like the rule editor", () => {
    const r = rule({
      contexts: {
        rules: [
          { name: "Sprint", labels: ["regex:^sprint-\\d+$"], title: [] },
          { name: "Proj", labels: ["contains:project::"], title: [] },
        ],
        require_assignment: false,
      },
    });
    const names = unmappedLabels(
      [issue(["sprint-12", "sprint-x", "project::Z", "other"])],
      r,
    ).map((l) => l.name);
    expect(names).toEqual(["other", "sprint-x"]);
  });

  it("supports the inline (?i) flag of Python patterns", () => {
    const r = rule({
      contexts: {
        rules: [{ name: "Urgent", labels: ["regex:(?i)^urgent$"], title: [] }],
        require_assignment: false,
      },
    });
    expect(unmappedLabels([issue(["URGENT", "later"])], r)).toEqual([{ name: "later", count: 1 }]);
  });

  it("does not match exact: patterns by substring", () => {
    const r = rule({
      contexts: {
        rules: [{ name: "A", labels: ["exact:p1"], title: [] }],
        require_assignment: false,
      },
    });
    expect(unmappedLabels([issue(["p1", "p10"])], r)).toEqual([{ name: "p10", count: 1 }]);
  });
});

describe("unmappedLabels backlog words", () => {
  it("does not count the words Backlog already covers", () => {
    const issues = [
      issue(["To Do", "todo", "to-do", "Backlog", "open", "status::todo", "workflow::backlog", "type::open"]),
    ];
    expect(unmappedLabels(issues, shipped)).toEqual([{ name: "type::open", count: 1 }]);
  });
});

describe("issuesGovernedBy", () => {
  const team = ruleSet("team", rule({ project_ids: [2, 3] }));
  const sets = [ruleSet("default", shipped), team, ruleSet("solo", rule({ project_ids: [4] }))];
  const issues = [1, 2, 3, 4, 5].map((id) => issue([`p${id}`], { project_id: id }));
  const ids = (list: IssueItem[]) => list.map((i) => i.project_id);

  it("returns the issues of the projects a rule set claims", () => {
    expect(ids(issuesGovernedBy(issues, sets, "default", "team", [2, 3]))).toEqual([2, 3]);
    expect(ids(issuesGovernedBy(issues, sets, "default", "solo", [4]))).toEqual([4]);
  });

  it("gives the default rule set the projects no other set claims", () => {
    expect(ids(issuesGovernedBy(issues, sets, "default", "default", []))).toEqual([1, 5]);
  });

  it("follows the project ids being edited instead of the saved ones", () => {
    expect(ids(issuesGovernedBy(issues, sets, "default", "team", [2]))).toEqual([2]);
    expect(ids(issuesGovernedBy(issues, sets, "default", "default", []))).toEqual([1, 5]);
    expect(ids(issuesGovernedBy(issues, sets, "default", "default", [3]))).toEqual([1, 3, 5]);
  });

  it("is empty for a rule set that does not exist", () => {
    expect(issuesGovernedBy(issues, sets, "default", "missing", [1])).toEqual([]);
  });
});

describe("computeSetupNudge", () => {
  const sets = [ruleSet("default", shipped)];

  it("ignores To Do and Backlog labels even when most issues are unclassified", () => {
    const issues = [issue(["To Do"]), issue(["todo"]), issue(["open", "Backlog"])];
    expect(computeSetupNudge(issues, sets, "default")).toBeNull();
  });

  it("is null without issues", () => {
    expect(computeSetupNudge([], sets, "default")).toBeNull();
  });

  it("is null when every label is used by a rule", () => {
    const issues = [classified(["type::bug", "priority::1", "workflow::review", "project::A"])];
    expect(computeSetupNudge(issues, sets, "default")).toBeNull();
  });

  it("is null for demo-like data whose extra labels sit on classified issues", () => {
    const issues = [
      classified(["type::bug", "project::C", "p1-urgent", "security", "cve"]),
      classified(["type::bug", "critical-incident"]),
      issue(["priority::1"], { issue_type: "Bug", stage: "Review" }),
    ];
    expect(computeSetupNudge(issues, sets, "default")).toBeNull();
  });

  it("shows for foreign labels when most open issues have no type, priority or stage", () => {
    const issues = [
      issue(["bug", "In Progress"]),
      issue(["bug", "P1"]),
      issue(["P1"]),
      classified(["type::bug"], { state: "closed" }),
    ];
    expect(computeSetupNudge(issues, sets, "default")).toEqual({ count: 3, section: "type" });
  });

  it("does not count closed issues towards the unclassified majority", () => {
    const issues = [
      classified(["type::bug"]),
      issue(["customer-x"], { state: "closed" }),
      issue(["customer-x"], { state: "closed" }),
    ];
    expect(computeSetupNudge(issues, sets, "default")).toBeNull();
  });

  it("counts unscoped vocabulary labels as suggestions and picks the section with the most", () => {
    const issues = [
      classified(["In Progress", "wip", "doing", "bug", "security"]),
    ];
    expect(computeSetupNudge(issues, sets, "default")).toEqual({ count: 5, section: "stages" });
  });

  it("shows when a scoped label a suggestion would propose is unused, and names that section", () => {
    const issues = [
      classified(["type::bug", "workflow::review"]),
      classified(["status::testing", "status::testing"]),
      classified(["status::design"]),
    ];
    expect(computeSetupNudge(issues, sets, "default")).toEqual({ count: 2, section: "stages" });
  });

  it("picks the section with the most suggestions", () => {
    const issues = [
      classified(["type::epic", "priority::2", "priority::3"]),
      classified(["priority::2"]),
    ];
    expect(computeSetupNudge(issues, sets, "default")).toEqual({ count: 3, section: "priority" });
  });

  it("judges each issue against the rule set of its project", () => {
    const team = ruleSet(
      "team",
      rule({
        project_ids: [2],
        classification: [
          { name: "type", values: [{ name: "Bug", labels: ["bug"], title: [] }] },
        ],
      }),
    );
    const issues = [
      issue(["bug"], { project_id: 2 }),
      issue(["bug"], { project_id: 1 }),
    ];
    expect(computeSetupNudge(issues, [ruleSet("default", shipped), team], "default")).toEqual({
      count: 1,
      section: "type",
    });
    expect(
      computeSetupNudge([issue(["bug"], { project_id: 2 })], [ruleSet("default", shipped), team], "default"),
    ).toBeNull();
  });

  it("is null when no rule set governs the issues", () => {
    expect(computeSetupNudge([issue(["bug"])], [], null)).toBeNull();
  });
});

describe("setup banner dismissal", () => {
  beforeEach(() => localStorage.clear());

  it("keys on the revisions of all rule sets", () => {
    const a = setupDismissKey([ruleSet("default", shipped, "r1"), ruleSet("team", shipped, "t1")]);
    const b = setupDismissKey([ruleSet("default", shipped, "r2"), ruleSet("team", shipped, "t1")]);
    expect(a).not.toBe(b);
    expect(a).toBe(setupDismissKey([ruleSet("default", shipped, "r1"), ruleSet("team", shipped, "t1")]));
  });

  it("remembers a dismissal under insights_setup_banner_dismissed:<key> until the rules change", () => {
    const key = setupDismissKey([ruleSet("default", shipped, "r1")]);
    expect(isSetupDismissed(key)).toBe(false);
    dismissSetup(key);
    expect(localStorage.getItem(`insights_setup_banner_dismissed:${key}`)).toBe("1");
    expect(isSetupDismissed(key)).toBe(true);
    expect(isSetupDismissed(setupDismissKey([ruleSet("default", shipped, "r2")]))).toBe(false);
  });
});
