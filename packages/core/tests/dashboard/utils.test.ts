import { describe, expect, it } from "vitest";

import {
  SIGNAL_MISSING_MILESTONE,
  SIGNAL_MIXED_CLASSIFICATION,
  SIGNAL_UNASSIGNED_OWNER,
  compareCodePoints,
  computeIssueSignalsAndHints,
  isoUtc,
  mixedClassificationHints,
  normalizeAssigneeLabels,
  normalizeIssueLabels,
  toIntList,
  toIsoUtc,
  toOptInt,
  toOptStr,
} from "../../src/dashboard/utils.js";

describe("normalizeAssigneeLabels", () => {
  it("maps missing values to Unassigned", () => {
    expect(
      normalizeAssigneeLabels([null, undefined, "", "  ", "nan", "<NA>", "None", Number.NaN, "alice", " bob "]),
    ).toEqual([
      "Unassigned",
      "Unassigned",
      "Unassigned",
      "Unassigned",
      "Unassigned",
      "Unassigned",
      "Unassigned",
      "Unassigned",
      "alice",
      "bob",
    ]);
  });
});

describe("normalizeIssueLabels", () => {
  it("splits numpy-style label strings", () => {
    const raw =
      "['type::bug' 'severity::critical' 'priority::1' 'cve' 'project::B' 'workflow::architecture']";
    expect(normalizeIssueLabels(raw)).toEqual([
      "type::bug",
      "severity::critical",
      "priority::1",
      "cve",
      "project::B",
      "workflow::architecture",
    ]);
  });

  it("preserves real label lists and drops blanks", () => {
    expect(normalizeIssueLabels(["type::bug", "severity::critical", ""])).toEqual([
      "type::bug",
      "severity::critical",
    ]);
    expect(normalizeIssueLabels([" a ", "NaN", "None", "<NA>"])).toEqual(["a"]);
    expect(normalizeIssueLabels(["type::bug"])).toEqual(["type::bug"]);
    expect(normalizeIssueLabels([])).toEqual([]);
  });

  it("handles empty and scalar forms", () => {
    expect(normalizeIssueLabels(null)).toEqual([]);
    expect(normalizeIssueLabels(undefined)).toEqual([]);
    expect(normalizeIssueLabels("[]")).toEqual([]);
    expect(normalizeIssueLabels(" none ")).toEqual([]);
    expect(normalizeIssueLabels("bug")).toEqual(["bug"]);
    expect(normalizeIssueLabels("['only']")).toEqual(["only"]);
  });
});

describe("quality hints", () => {
  it("detects conflicting classification labels", () => {
    const labels = normalizeIssueLabels(["type::bug", "type::feature", "severity::high"]);
    expect(mixedClassificationHints(labels)).toEqual(["Mixed type labels: type::bug + type::feature"]);
    expect(mixedClassificationHints(["type::bug", "severity::high"])).toEqual([]);
    expect(mixedClassificationHints(["impact::a", "impact::b"])).toEqual([
      "Mixed impact labels: impact::a + impact::b",
    ]);
    // Each prefix is checked on its own, so impact:: plus severity:: is not flagged.
    expect(mixedClassificationHints(["impact::a", "severity::b"])).toEqual([]);
  });

  it("flags opened issues only", () => {
    const opened = computeIssueSignalsAndHints(
      "opened",
      ["type::bug", "type::feature"],
      "Unassigned",
      null,
    );
    expect(opened.signals).toEqual([
      SIGNAL_MIXED_CLASSIFICATION,
      SIGNAL_UNASSIGNED_OWNER,
      SIGNAL_MISSING_MILESTONE,
    ]);
    expect(opened.hints).toEqual([
      "Mixed type labels: type::bug + type::feature",
      "Unassigned owner",
      "Missing milestone",
    ]);

    const closed = computeIssueSignalsAndHints("closed", ["type::bug", "type::feature"], "Unassigned", null);
    expect(closed).toEqual({ signals: [], hints: [] });
  });

  it("adds rule findings as signals and hints, whatever the state", () => {
    const findings = [
      { code: "MISSING_FIELD", message: "Missing a (required for Bug)" },
      { code: "MISSING_FIELD", message: "Missing b (required for Bug)" },
      { code: "EXCEEDS_CYCLE_TIME", message: "Cycle time 140 d exceeds 90 d" },
    ];
    expect(computeIssueSignalsAndHints("opened", [], "ann", "M1", findings)).toEqual({
      signals: ["MISSING_FIELD", "EXCEEDS_CYCLE_TIME"],
      hints: ["Missing a (required for Bug)", "Missing b (required for Bug)", "Cycle time 140 d exceeds 90 d"],
    });
    expect(computeIssueSignalsAndHints("closed", [], "Unassigned", null, findings.slice(2))).toEqual({
      signals: ["EXCEEDS_CYCLE_TIME"],
      hints: ["Cycle time 140 d exceeds 90 d"],
    });
  });

  it("replaces the built-in hint when a rule finding covers the same field", () => {
    const findings = [
      { code: "MISSING_FIELD", message: "Missing milestone (required for Bug)" },
      { code: "MISSING_FIELD", message: "Missing assignee (required for Bug)" },
    ];
    expect(
      computeIssueSignalsAndHints("opened", ["type::bug", "type::feature"], "Unassigned", null, findings),
    ).toEqual({
      signals: [SIGNAL_MIXED_CLASSIFICATION, "MISSING_FIELD"],
      hints: [
        "Mixed type labels: type::bug + type::feature",
        "Missing milestone (required for Bug)",
        "Missing assignee (required for Bug)",
      ],
    });
  });

  it("keeps the built-in hint for fields without a rule finding", () => {
    expect(
      computeIssueSignalsAndHints("opened", [], "Unassigned", null, [
        { code: "MISSING_FIELD", message: "Missing impact (required for Bug)" },
      ]),
    ).toEqual({
      signals: [SIGNAL_UNASSIGNED_OWNER, SIGNAL_MISSING_MILESTONE, "MISSING_FIELD"],
      hints: ["Unassigned owner", "Missing milestone", "Missing impact (required for Bug)"],
    });
    expect(
      computeIssueSignalsAndHints("opened", [], "Unassigned", null, [
        { code: "MISSING_FIELD", message: "Missing milestone (required for Bug)" },
      ]),
    ).toEqual({
      signals: [SIGNAL_UNASSIGNED_OWNER, "MISSING_FIELD"],
      hints: ["Unassigned owner", "Missing milestone (required for Bug)"],
    });
  });

  it("treats none-like milestones as missing", () => {
    expect(computeIssueSignalsAndHints("opened", [], "a", "None").signals).toEqual([
      SIGNAL_MISSING_MILESTONE,
    ]);
    expect(computeIssueSignalsAndHints("opened", [], "a", "v1").signals).toEqual([]);
  });
});

describe("coercion helpers", () => {
  it("toOptInt", () => {
    expect(toOptInt(5.9)).toBe(5);
    expect(toOptInt(-5.9)).toBe(-5);
    expect(toOptInt(" 7 ")).toBe(7);
    expect(toOptInt("7.0")).toBeNull();
    expect(toOptInt(true)).toBe(1);
    expect(toOptInt(Number.NaN)).toBeNull();
    expect(toOptInt(null)).toBeNull();
    expect(toOptInt("x")).toBeNull();
  });

  it("toOptStr", () => {
    expect(toOptStr("  hi ")).toBe("hi");
    expect(toOptStr("None")).toBeNull();
    expect(toOptStr("NaT")).toBeNull();
    expect(toOptStr("<NA>")).toBeNull();
    expect(toOptStr("")).toBeNull();
    expect(toOptStr(undefined)).toBeNull();
  });

  it("toIntList drops unparsable entries", () => {
    expect(toIntList([1, "2", null, "x", 3.0])).toEqual([1, 2, 3]);
    expect(toIntList(null)).toEqual([]);
    expect(toIntList("1")).toEqual([]);
  });

  it("formats UTC timestamps like isoformat (`+00:00`)", () => {
    expect(isoUtc(Date.UTC(2026, 10, 15))).toBe("2026-11-15T00:00:00+00:00");
    expect(isoUtc(Date.UTC(2026, 10, 15, 1, 2, 3, 450))).toBe("2026-11-15T01:02:03.450000+00:00");
    expect(toIsoUtc("2026-11-15")).toBe("2026-11-15T00:00:00+00:00");
    expect(toIsoUtc("2026-11-15T10:00:00+02:00")).toBe("2026-11-15T08:00:00+00:00");
    expect(toIsoUtc("not a date")).toBeNull();
    expect(toIsoUtc(null)).toBeNull();
    expect(toIsoUtc(5)).toBeNull();
  });

  it("compareCodePoints orders astral characters after the BMP", () => {
    expect(["\u{1F600}", "～", "a"].sort(compareCodePoints)).toEqual(["a", "～", "\u{1F600}"]);
  });
});
