import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { DashboardPayload, IssueItem } from "@insights-for-gitlab/core";

import { DEFAULT_DEMO_OUTPUT, exportDemoPayload } from "../src/tools/exportDemo.js";

const NOW = new Date("2026-06-01T12:00:00Z");

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "insights-export-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

type Kind = "string" | "number" | "boolean" | "string|null" | "number|null" | "string[]" | "number[]";

/** Every `IssueItem` field; the compiler rejects a missing or extra key. */
const ISSUE_KINDS: Record<keyof IssueItem, Kind> = {
  id: "number",
  iid: "number",
  project_id: "number",
  title: "string",
  state: "string",
  created_at: "string",
  updated_at: "string",
  closed_at: "string|null",
  labels: "string[]",
  contexts: "string[]",
  work_item_type: "string",
  parent_id: "number|null",
  child_ids: "number[]",
  web_url: "string|null",
  assignee: "string",
  milestone: "string|null",
  milestone_id: "number|null",
  milestone_due_date: "string|null",
  milestone_start_date: "string|null",
  age_days: "number",
  cycle_time: "number|null",
  is_stale: "boolean",
  issue_type: "string|null",
  impact: "string|null",
  priority: "string",
  priority_rank: "number|null",
  team: "string|null",
  stage: "string",
  stage_type: "string|null",
  stage_order: "number",
  days_in_stage: "number",
  quality_signals: "string[]",
  quality_hints: "string[]",
};

function matches(value: unknown, kind: Kind): boolean {
  if (kind.endsWith("[]")) {
    const item = kind.slice(0, -2);
    return Array.isArray(value) && value.every((v) => typeof v === item);
  }
  return kind.split("|").some((k) => (k === "null" ? value === null : typeof value === k));
}

const PAYLOAD_KEYS: (keyof DashboardPayload)[] = [
  "issues",
  "filter_options",
  "label_styles",
  "stages",
  "palettes",
  "sync_status",
  "version",
  "generated_at",
  "processing_errors",
  "merge_requests",
];

describe("exportDemoPayload", () => {
  it("writes a DashboardPayload JSON file atomically", async () => {
    const output = join(dir, "out", "demo-data", "dashboard.json");
    const returned = await exportDemoPayload({ output, count: 300, now: NOW });

    const payload = JSON.parse(readFileSync(output, "utf8")) as DashboardPayload;
    expect(payload).toEqual(JSON.parse(JSON.stringify(returned)));
    expect(Object.keys(payload).sort()).toEqual([...PAYLOAD_KEYS].sort());
    expect(payload.issues).toHaveLength(300);
    expect(payload.merge_requests).toEqual([]);
    expect(readdirSync(join(dir, "out", "demo-data"))).toEqual(["dashboard.json"]);

    const expectedKeys = Object.keys(ISSUE_KINDS).sort();
    for (const issue of payload.issues) {
      expect(Object.keys(issue).sort()).toEqual(expectedKeys);
      for (const [key, kind] of Object.entries(ISSUE_KINDS)) {
        expect(matches((issue as unknown as Record<string, unknown>)[key], kind), `${key}: ${JSON.stringify((issue as unknown as Record<string, unknown>)[key])}`).toBe(true);
      }
    }
    expect(payload.sync_status.projects.map((p) => p.project_id)).toEqual([101, 102, 103]);
    expect(payload.sync_status.last_sync_at).not.toBeNull();
    expect(payload.stages.length).toBeGreaterThan(0);
    expect(payload.issues.some((i) => i.quality_hints.length > 0)).toBe(true);
    expect(payload.issues.every((i) => i.web_url?.startsWith("https://bleviet.github.io/insights-for-gitlab/demo/?issue_source=local"))).toBe(true);
  });

  it("is deterministic for the same seed and time", async () => {
    const a = join(dir, "a.json");
    const b = join(dir, "b.json");
    await exportDemoPayload({ output: a, count: 120, now: NOW });
    await exportDemoPayload({ output: b, count: 120, now: NOW });
    expect(readFileSync(a, "utf8")).toBe(readFileSync(b, "utf8"));
  });

  it("defaults to the file the frontend demo build serves", () => {
    expect(DEFAULT_DEMO_OUTPUT()).toMatch(/packages[\\/]ui[\\/]dist-demo[\\/]demo-data[\\/]dashboard\.json$/);
  });
});
