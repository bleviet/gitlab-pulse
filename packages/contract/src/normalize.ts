/**
 * Normalization shared by the cross-target comparisons: keys sorted, timestamps
 * as UTC ISO 8601 with milliseconds, NaN/undefined as null, numbers within a
 * relative tolerance. The same rules as the golden parity suite in
 * `packages/core/tests/golden`.
 */

const TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;
const REL_TOLERANCE = 1e-9;

export function normalize(value: unknown): unknown {
  if (typeof value === "number") return Number.isNaN(value) ? null : value;
  if (typeof value === "string" && TIMESTAMP.test(value)) return new Date(value).toISOString();
  if (Array.isArray(value)) return value.map(normalize);
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([key, item]) => [key, normalize(item)]),
    );
  }
  return value ?? null;
}

/** First difference between two normalized values, or null when equal. */
export function firstDifference(actual: unknown, expected: unknown, path = "$"): string | null {
  if (typeof actual === "number" && typeof expected === "number") {
    const scale = Math.max(Math.abs(actual), Math.abs(expected));
    return Math.abs(actual - expected) <= REL_TOLERANCE * scale ? null : `${path}: ${actual} != ${expected}`;
  }
  if (Array.isArray(actual) && Array.isArray(expected)) {
    if (actual.length !== expected.length) return `${path}: length ${actual.length} != ${expected.length}`;
    for (let i = 0; i < actual.length; i++) {
      const diff = firstDifference(actual[i], expected[i], `${path}[${i}]`);
      if (diff) return diff;
    }
    return null;
  }
  if (
    actual !== null &&
    expected !== null &&
    typeof actual === "object" &&
    typeof expected === "object" &&
    !Array.isArray(actual) &&
    !Array.isArray(expected)
  ) {
    const left = actual as Record<string, unknown>;
    const right = expected as Record<string, unknown>;
    for (const key of new Set([...Object.keys(left), ...Object.keys(right)])) {
      if (!(key in left)) return `${path}.${key}: missing in first`;
      if (!(key in right)) return `${path}.${key}: missing in second`;
      const diff = firstDifference(left[key], right[key], `${path}.${key}`);
      if (diff) return diff;
    }
    return null;
  }
  return Object.is(actual, expected) ? null : `${path}: ${JSON.stringify(actual)} != ${JSON.stringify(expected)}`;
}

type Json = Record<string, unknown>;

function withoutKeys(value: Json, keys: readonly string[]): Json {
  return Object.fromEntries(Object.entries(value).filter(([key]) => !keys.includes(key)));
}

/**
 * Dashboard payload for comparison: `generated_at` and `version` dropped,
 * sync timestamps dropped (they record wall-clock time), issues and projects
 * sorted by id so row order does not matter. `ignoreIssueCount` drops
 * `projects[].issue_count`, the one field that differs after a delta sync
 * (see KNOWN DIFFERENCE in crossParity.test.ts).
 */
export function normalizeDashboard(payload: unknown, options: { ignoreIssueCount?: boolean } = {}): unknown {
  const body = payload as Json;
  const sync = body.sync_status as Json;
  const projects = (sync.projects as Json[])
    .map((project) => withoutKeys(project, options.ignoreIssueCount ? ["last_sync_at", "issue_count"] : ["last_sync_at"]))
    .sort((a, b) => Number(a.project_id) - Number(b.project_id));
  const issues = [...(body.issues as Json[])].sort((a, b) => Number(a.id) - Number(b.id));
  return normalize({
    ...withoutKeys(body, ["generated_at", "version"]),
    issues,
    sync_status: {
      ...withoutKeys(sync, ["last_sync", "last_sync_at", "last_full_sync_at"]),
      projects,
    },
  });
}
