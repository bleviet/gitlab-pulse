/**
 * Golden parity: `processIssues` against the output of the retired Python
 * processor.
 *
 * The fixtures in `fixtures/*.json` were generated once from the Python
 * implementation (its `RuleLoader` and `process_issues` on small synthetic
 * datasets with a frozen clock) before it was removed. They are frozen
 * expectations: the generator no longer exists and the files are not
 * regenerated. Change a fixture only when the intended behavior changes. Rows are compared after normalization: rows sorted by a
 * stable key, object keys sorted, timestamps as UTC ISO 8601 with
 * milliseconds, NaN/None/NaT as null, floats within 1e-9 relative tolerance,
 * pandas categoricals and numpy arrays as plain strings and lists. Column
 * presence is compared strictly, so a column Python does not create must not
 * appear in the TypeScript rows either.
 *
 * Intentional differences from Python (only difference 8 changes a fixture row):
 * 1. `rule_required_without_type`: Python raises `KeyError('issue_type')`;
 *    TypeScript throws an `Error`. The test asserts that both fail.
 * 2. Rule files claiming the same project id: Python aborts the whole load
 *    with `ConfigurationConflictError`; TypeScript skips the later file and
 *    reports a `conflict` problem (see `loader.test.ts`, no golden fixture).
 * 3. Timestamps are millisecond precision (JavaScript `Date`); fixtures use
 *    whole or millisecond-precision seconds, except `metrics_math` issue 8
 *    which carries microseconds and only affects the truncated fraction.
 * 4. `regex:` patterns with no safe JavaScript translation never match and
 *    are reported as loader problems; Python would evaluate them. No fixture
 *    relies on such a pattern (see `regex.test.ts`).
 * 5. Patterns Python rejects (`re.error`, so they never match) that the
 *    translation accepts because JavaScript is more permissive: a quantified
 *    `\b` (`\b*`), variable-width lookbehind, a backreference to a group
 *    that is still open, and forward references. TypeScript evaluates them.
 *    `\s` also differs slightly: Python matches `\x1c`-`\x1f` and `\x85`,
 *    JavaScript matches U+FEFF instead.
 * 6. Pydantic lax coercions are only partly mirrored. Supported: numeric
 *    strings and integral floats for ints, YAML 1.1 and string booleans.
 *    Not mirrored: `bool` as `int`, tuples/sets as lists, and other lax
 *    conversions. The loader reports such values as schema problems where
 *    Python might accept them (YAML never produces most of these inputs).
 * 7. Clock: TypeScript takes `now` as the true UTC instant. Python's
 *    `datetime.now()` is the naive local time, which `pd.Timestamp(...,
 *    tz="UTC")` then labels as UTC, so Python is off by the host's UTC
 *    offset. The generator freezes Python's naive value to the same wall
 *    clock as the UTC instant, so the fixtures cannot show this difference.
 * 8. `days_in_stage` of a closed issue counts from `closed_at` (from
 *    `updated_at` when that is null), where Python used `updated_at`, so a
 *    comment after closing no longer restarts it. Open issues without a
 *    stored history still use `updated_at`. The only fixture row that
 *    changed is a closed issue of the dashboard fixture `only_global_rule`.
 */

import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import type { RawIssue } from "../../src/types.js";
import { loadRules, processIssues } from "../../src/rules/index.js";
import type { RuleFile } from "../../src/rules/index.js";

interface Fixture {
  name: string;
  now: string;
  project_id: number;
  rules: RuleFile[];
  load_errors: string[];
  issues: RawIssue[];
  expected_error: string | null;
  expected_valid: Record<string, unknown>[];
  expected_quality: Record<string, unknown>[];
}

const fixturesDir = join(dirname(fileURLToPath(import.meta.url)), "fixtures");
const fixtures: Fixture[] = readdirSync(fixturesDir)
  .filter((name) => name.endsWith(".json"))
  .sort()
  .map((name) => JSON.parse(readFileSync(join(fixturesDir, name), "utf8")) as Fixture);

const TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;
const REL_TOLERANCE = 1e-9;

function normalize(value: unknown): unknown {
  if (typeof value === "number") {
    return Number.isNaN(value) ? null : value;
  }
  if (typeof value === "string" && TIMESTAMP.test(value)) {
    return new Date(value).toISOString();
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

function rowKey(row: Record<string, unknown>): string {
  return JSON.stringify([
    row.id,
    row.context ?? "",
    row.context_group ?? "",
    row.error_code ?? "",
    row.error_message ?? "",
  ]);
}

function normalizedRows(rows: readonly object[]): unknown[] {
  return rows
    .map((row) => normalize(row) as Record<string, unknown>)
    .sort((a, b) => (rowKey(a) < rowKey(b) ? -1 : rowKey(a) > rowKey(b) ? 1 : 0));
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
      if (!(key in a)) return `${path}.${key}: missing in TypeScript row`;
      if (!(key in e)) return `${path}.${key}: not a Python column`;
      const diff = firstDifference(a[key], e[key], `${path}.${key}`);
      if (diff !== null) return diff;
    }
    return null;
  }
  return Object.is(actual, expected) ? null : `${path}: ${JSON.stringify(actual)} != ${JSON.stringify(expected)}`;
}

function run(fixture: Fixture): ReturnType<typeof processIssues> {
  const rules = loadRules(fixture.rules);
  const rule = rules.getRule(fixture.project_id) ?? rules.getDefaultRule();
  return processIssues(fixture.issues, rule, new Date(fixture.now));
}

describe("golden parity with the Python processor", () => {
  it("has fixtures", () => {
    expect(fixtures.length).toBeGreaterThanOrEqual(20);
  });

  for (const fixture of fixtures) {
    describe(fixture.name, () => {
      it("skips the same rule files as RuleLoader", () => {
        const problems = loadRules(fixture.rules).problems;
        const skipped = [
          ...new Set(
            problems
              .filter((p) => p.kind === "yaml" || p.kind === "schema")
              .map((p) => p.file),
          ),
        ].sort();
        expect(skipped).toEqual(fixture.load_errors);
      });

      if (fixture.expected_error !== null) {
        it(`fails like Python (${fixture.expected_error})`, () => {
          expect(() => run(fixture)).toThrow();
        });
        return;
      }

      it("produces the same valid rows", () => {
        const { valid } = run(fixture);
        const diff = firstDifference(
          normalizedRows(valid),
          normalizedRows(fixture.expected_valid),
          "valid",
        );
        expect(diff).toBeNull();
      });

      it("produces the same quality rows", () => {
        const { quality } = run(fixture);
        const diff = firstDifference(
          normalizedRows(quality),
          normalizedRows(fixture.expected_quality),
          "quality",
        );
        expect(diff).toBeNull();
      });

      it("keeps Python's row order", () => {
        const { valid, quality } = run(fixture);
        const order = (rows: readonly object[]): unknown[] =>
          rows.map((row) => rowKey(normalize(row) as Record<string, unknown>));
        expect(order(valid)).toEqual(order(fixture.expected_valid));
        expect(order(quality)).toEqual(order(fixture.expected_quality));
      });
    });
  }
});
