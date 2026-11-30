/**
 * Normalization for comparing payloads: keys sorted, timestamps as UTC ISO 8601
 * with milliseconds, NaN/undefined as null.
 */

const TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;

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

type Json = Record<string, unknown>;

function withoutKeys(value: Json, keys: readonly string[]): Json {
  return Object.fromEntries(Object.entries(value).filter(([key]) => !keys.includes(key)));
}

/**
 * Dashboard payload for comparison: `generated_at` and `version` dropped,
 * sync timestamps dropped (they record wall-clock time), issues and projects
 * sorted by id so row order does not matter.
 */
export function normalizeDashboard(payload: unknown): unknown {
  const body = payload as Json;
  const sync = body.sync_status as Json;
  const projects = (sync.projects as Json[])
    .map((project) => withoutKeys(project, ["last_sync_at"]))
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
