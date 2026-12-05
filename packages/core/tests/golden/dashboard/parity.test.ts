/**
 * Golden parity: `buildDashboardPayload` against the output of the retired
 * Python `Processor` + `DashboardService`.
 *
 * The fixtures in `fixtures/*.json` were generated once from the Python
 * implementation (synthetic multi-project issues and labels written as the
 * collector's Parquet files, then the real processor and dashboard service
 * with a frozen clock and a fixed version) and record the
 * `DashboardPayload`. They are frozen expectations: the generator no longer
 * exists and the files are not regenerated. Payloads are
 * compared after normalization: object keys sorted, NaN/None as null, floats
 * within 1e-9 relative tolerance, and issues sorted by id (see difference 1).
 * Timestamp strings are compared exactly, so the spelling the frontend parses
 * (`+00:00` in issue fields, `Z` in sync state) cannot regress unnoticed.
 *
 * Intentional differences from Python:
 * 1. Python processes `issues_*.parquet` in filesystem glob order, so the
 *    issue order across projects is arbitrary. TypeScript processes projects
 *    in ascending project id order. The test compares issues sorted by id and
 *    asserts that the order within each project matches Python.
 * 2. Timestamps are millisecond precision (JavaScript `Date`); fixtures use
 *    whole seconds. TypeScript prints UTC values exactly like Python:
 *    `isoformat()` (`+00:00`) for issue fields and Pydantic (`Z`) for sync
 *    state.
 * 3. The sync status is computed by `buildSyncStatus` from the parsed state
 *    JSON. A state file Python cannot parse ("Unknown" status) is not modeled;
 *    the SQLite store has no such file. `buildSyncStatus` picks the latest
 *    sync by instant (Python: lexical max of the raw strings) and converts
 *    aware non-UTC offsets to `Z`; both are identical for the UTC values the
 *    store writes.
 * 4. A project whose processing throws is skipped in both implementations
 *    and reported with the same message in `processing_errors` (Python
 *    records it in `processing_errors.json`). TypeScript also returns it in
 *    `failures` (compared against the project ids Python logged).
 * 5. `regex:` patterns with no safe JavaScript translation never match (see
 *    `rules/regex.test.ts`); no fixture relies on one.
 * 6. The payload also carries `merge_requests`, which the Python implementation never had: the frozen
 *    fixtures lack the key, so the comparison adds `merge_requests: []` (no merge request is stored).
 */

import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { buildDashboardPayload, buildSyncStatus, processAllProjects } from "../../../src/dashboard/payload.js";
import type { ProjectSyncInput } from "../../../src/dashboard/payload.js";
import type { DashboardPayload, IssueItem } from "../../../src/dashboard/types.js";
import { loadRules } from "../../../src/rules/index.js";
import type { RuleFile } from "../../../src/rules/index.js";
import type { RawIssue, RawLabel } from "../../../src/types.js";

interface SyncStateJson {
  projects: Record<string, Partial<ProjectSyncInput> & { project_id: number }>;
  last_full_sync_at?: string | null;
}

interface Fixture {
  name: string;
  now: string;
  version: string;
  rules: RuleFile[];
  issues: RawIssue[];
  labels: RawLabel[];
  sync_state: SyncStateJson | null;
  expected_failed_projects: number[];
  expected_payload: DashboardPayload;
}

const fixturesDir = join(dirname(fileURLToPath(import.meta.url)), "fixtures");
const fixtures: Fixture[] = readdirSync(fixturesDir)
  .filter((name) => name.endsWith(".json"))
  .sort()
  .map((name) => JSON.parse(readFileSync(join(fixturesDir, name), "utf8")) as Fixture);

const REL_TOLERANCE = 1e-9;

function normalize(value: unknown): unknown {
  if (typeof value === "number") {
    return Number.isNaN(value) ? null : value;
  }
  if (Array.isArray(value)) {
    return value.map(normalize);
  }
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([k, v]) => [k, normalize(v)]),
    );
  }
  return value ?? null;
}

/** First difference between two normalized values, or null when equal. */
function firstDifference(actual: unknown, expected: unknown, path: string): string | null {
  if (typeof actual === "number" && typeof expected === "number") {
    const scale = Math.max(Math.abs(actual), Math.abs(expected));
    return Math.abs(actual - expected) <= REL_TOLERANCE * scale
      ? null
      : `${path}: ${actual} != ${expected}`;
  }
  if (Array.isArray(actual) && Array.isArray(expected)) {
    if (actual.length !== expected.length) {
      return `${path}: length ${actual.length} != ${expected.length}`;
    }
    for (let i = 0; i < actual.length; i += 1) {
      const diff = firstDifference(actual[i], expected[i], `${path}[${i}]`);
      if (diff !== null) return diff;
    }
    return null;
  }
  if (
    actual !== null && expected !== null &&
    typeof actual === "object" && typeof expected === "object" &&
    !Array.isArray(actual) && !Array.isArray(expected)
  ) {
    const a = actual as Record<string, unknown>;
    const e = expected as Record<string, unknown>;
    const keys = [...new Set([...Object.keys(a), ...Object.keys(e)])].sort();
    for (const key of keys) {
      if (!(key in a)) return `${path}.${key}: missing in TypeScript payload`;
      if (!(key in e)) return `${path}.${key}: not in the Python payload`;
      const diff = firstDifference(a[key], e[key], `${path}.${key}`);
      if (diff !== null) return diff;
    }
    return null;
  }
  return Object.is(actual, expected) ? null : `${path}: ${JSON.stringify(actual)} != ${JSON.stringify(expected)}`;
}

function byId(payload: DashboardPayload): DashboardPayload {
  return { ...payload, issues: [...payload.issues].sort((a, b) => a.id - b.id) };
}

function expectedOf(fixture: Fixture): DashboardPayload {
  return { ...fixture.expected_payload, merge_requests: [] };
}

function syncStatusOf(state: SyncStateJson | null): ReturnType<typeof buildSyncStatus> {
  if (state === null) {
    return buildSyncStatus(null, null);
  }
  const projects = Object.values(state.projects).map((p) => ({
    project_id: p.project_id,
    last_updated_at: p.last_updated_at ?? null,
    last_sync_at: p.last_sync_at ?? null,
    issue_count: p.issue_count ?? 0,
    last_error: p.last_error ?? null,
  }));
  return buildSyncStatus(projects, state.last_full_sync_at ?? null);
}

function build(fixture: Fixture): DashboardPayload {
  return buildDashboardPayload({
    issues: fixture.issues,
    labels: fixture.labels,
    ruleSet: loadRules(fixture.rules),
    now: new Date(fixture.now),
    syncStatus: syncStatusOf(fixture.sync_state),
    version: fixture.version,
  });
}

function idsByProject(issues: readonly IssueItem[]): Map<number, number[]> {
  const result = new Map<number, number[]>();
  for (const item of issues) {
    result.set(item.project_id, [...(result.get(item.project_id) ?? []), item.id]);
  }
  return result;
}

describe("golden parity with the Python dashboard payload", () => {
  it("has fixtures", () => {
    expect(fixtures.length).toBeGreaterThanOrEqual(8);
  });

  for (const fixture of fixtures) {
    describe(fixture.name, () => {
      it("produces the same payload", () => {
        const diff = firstDifference(
          normalize(byId(build(fixture))),
          normalize(byId(expectedOf(fixture))),
          "payload",
        );
        expect(diff).toBeNull();
      });

      it("keeps Python's issue order within each project", () => {
        const actual = idsByProject(build(fixture).issues);
        const expected = idsByProject(fixture.expected_payload.issues);
        expect(Object.fromEntries(actual)).toEqual(Object.fromEntries(expected));
      });

      it("skips the same failing projects", () => {
        const { failures } = processAllProjects(
          fixture.issues,
          loadRules(fixture.rules),
          new Date(fixture.now),
        );
        expect(failures.map((f) => f.project_id).sort((a, b) => a - b)).toEqual(
          fixture.expected_failed_projects,
        );
      });
    });
  }
});
