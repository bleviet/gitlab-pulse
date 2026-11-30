/**
 * How the shipped rules template (`templates/rules/default.yaml`) classifies
 * issue types by title and label.
 */

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import type { RawIssue } from "../../src/types.js";
import { parseRuleFile } from "../../src/rules/loader.js";
import { processIssues } from "../../src/rules/process.js";

const here = dirname(fileURLToPath(import.meta.url));
const NOW = new Date("2025-03-01T12:00:00Z");

const parsed = parseRuleFile(
  "default.yaml",
  readFileSync(join(here, "../../templates/rules/default.yaml"), "utf8"),
);
if (parsed.rule === null) throw new Error(JSON.stringify(parsed.problems));
const TEMPLATE = parsed.rule;

function issueType(title: string, labels: string[] = []): string | null {
  const issue: RawIssue = {
    id: 1,
    iid: 1,
    project_id: 1,
    title,
    state: "opened",
    created_at: "2025-01-01T00:00:00Z",
    updated_at: "2025-02-20T00:00:00Z",
    closed_at: null,
    labels,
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
  };
  const row = processIssues([issue], TEMPLATE, NOW).valid[0];
  const value = row?.issue_type;
  return typeof value === "string" ? value : null;
}

describe("default rules template", () => {
  it.each([
    ["fix login", "Bug"],
    ["Fixes the login", "Bug"],
    ["FIXED crash on save", "Bug"],
    ["Crashes on start", "Bug"],
    ["Bug in export", "Bug"],
    ["Error when saving", "Bug"],
    ["New feature: export", "Feature"],
    ["Enhancement for search", "Feature"],
    ["Refactoring the cache", "Task"],
    ["Task: rotate keys", "Task"],
  ])("classifies the whole title word in %j as %s, ignoring case", (title, expected) => {
    expect(issueType(title)).toBe(expected);
  });

  it.each([
    "Padding in prefix",
    "Adjust padding in the suffix and fixture",
    "Debugging output",
    "Terror of the deep",
    "Featured items",
    "Multitasking support",
    "Add dark mode",
    "Update docs",
    "Clean up",
  ])("does not match title words inside other words: %j", (title) => {
    expect(issueType(title)).toBeNull();
  });

  it("keeps the label type of a label-only issue", () => {
    expect(issueType("Padding in prefix", ["type::feature"])).toBe("Feature");
  });

  it("lets a title word of an earlier row win over a later row label", () => {
    expect(issueType("Fix login", ["type::feature"])).toBe("Bug");
  });
});
