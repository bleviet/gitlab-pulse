import type { SqlDriver } from "../adapters.js";

export const SCHEMA_VERSION = 1;

/**
 * Schema SQL as a string constant so every host (Node, WebView, extension
 * host) can bundle it without reading a file at runtime. All timestamps are
 * UTC ISO 8601 strings. Issue children are derived from `parent_id`.
 */
export const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS schema_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS projects (
  id INTEGER PRIMARY KEY,
  path_with_namespace TEXT NOT NULL DEFAULT '',
  name TEXT NOT NULL DEFAULT '',
  last_issue_updated_at TEXT,
  last_sync_at TEXT,
  last_reconciled_at TEXT,
  labels_etag TEXT,
  milestones_etag TEXT,
  issue_count INTEGER NOT NULL DEFAULT 0,
  last_delta_count INTEGER NOT NULL DEFAULT 0,
  last_error TEXT
);

CREATE TABLE IF NOT EXISTS issues (
  id INTEGER PRIMARY KEY,
  iid INTEGER NOT NULL,
  project_id INTEGER NOT NULL,
  title TEXT NOT NULL,
  description TEXT,
  state TEXT NOT NULL CHECK (state IN ('opened', 'closed')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  closed_at TEXT,
  labels_json TEXT NOT NULL DEFAULT '[]',
  work_item_type TEXT NOT NULL DEFAULT 'ISSUE',
  parent_id INTEGER,
  web_url TEXT,
  assignee TEXT,
  milestone TEXT,
  milestone_id INTEGER,
  milestone_due_date TEXT,
  milestone_start_date TEXT,
  UNIQUE (project_id, iid)
);
CREATE INDEX IF NOT EXISTS idx_issues_project_updated ON issues(project_id, updated_at);
CREATE INDEX IF NOT EXISTS idx_issues_state ON issues(state);
CREATE INDEX IF NOT EXISTS idx_issues_parent ON issues(parent_id);

CREATE TABLE IF NOT EXISTS milestones (
  id INTEGER PRIMARY KEY,
  iid INTEGER NOT NULL,
  project_id INTEGER NOT NULL,
  title TEXT NOT NULL,
  description TEXT,
  state TEXT NOT NULL,
  start_date TEXT,
  due_date TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  web_url TEXT
);

CREATE TABLE IF NOT EXISTS labels (
  project_id INTEGER NOT NULL,
  id INTEGER NOT NULL,
  name TEXT NOT NULL,
  color TEXT NOT NULL,
  text_color TEXT NOT NULL DEFAULT '#FFFFFF',
  description TEXT,
  PRIMARY KEY (project_id, name)
);

CREATE TABLE IF NOT EXISTS issue_details_cache (
  project_id INTEGER NOT NULL,
  iid INTEGER NOT NULL,
  payload_json TEXT NOT NULL,
  fetched_at TEXT NOT NULL,
  PRIMARY KEY (project_id, iid)
);
`;

/**
 * Creates the schema idempotently. WAL is requested where the driver or
 * database supports it (in-memory databases and some hosts do not).
 */
export async function migrate(driver: SqlDriver): Promise<void> {
  try {
    await driver.exec("PRAGMA journal_mode=WAL");
  } catch {
    // WAL is an optimization; hosts that cannot switch journal mode still work.
  }
  await driver.exec("PRAGMA foreign_keys=ON");
  await driver.exec(SCHEMA_SQL);
  await driver.run(
    "INSERT OR IGNORE INTO schema_meta (key, value) VALUES ('schema_version', ?)",
    [String(SCHEMA_VERSION)],
  );
}
