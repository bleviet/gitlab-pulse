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

-- Stage history of an open issue; usable only while issue_updated_at equals issues.updated_at.
-- events_json is NULL when GitLab has none to give for that version of the issue.
CREATE TABLE IF NOT EXISTS issue_history (
  issue_id INTEGER PRIMARY KEY REFERENCES issues(id) ON DELETE CASCADE,
  issue_updated_at TEXT NOT NULL,
  events_json TEXT
);

-- Open merge requests only. issues_updated_at is the updated_at the links in issue_ids_json were read
-- for; NULL until they were read, so a changed merge request is told by issues_updated_at <> updated_at.
CREATE TABLE IF NOT EXISTS merge_requests (
  id INTEGER PRIMARY KEY,
  iid INTEGER NOT NULL,
  project_id INTEGER NOT NULL,
  title TEXT NOT NULL,
  draft INTEGER NOT NULL DEFAULT 0,
  author TEXT,
  assignees_json TEXT NOT NULL DEFAULT '[]',
  reviewers_json TEXT NOT NULL DEFAULT '[]',
  reference TEXT NOT NULL,
  web_url TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  issue_ids_json TEXT NOT NULL DEFAULT '[]',
  issues_updated_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_merge_requests_project ON merge_requests(project_id);

CREATE TABLE IF NOT EXISTS issue_details_cache (
  project_id INTEGER NOT NULL,
  iid INTEGER NOT NULL,
  payload_json TEXT NOT NULL,
  fetched_at TEXT NOT NULL,
  PRIMARY KEY (project_id, iid)
);
`;

/**
 * Full-text index over `issues.description`. The trigram tokenizer gives
 * case-insensitive substring matching, and the external-content table stores
 * no second copy of the text. It is created apart from `SCHEMA_SQL` because
 * a SQLite build without FTS5 must still open the database.
 */
const FTS_TABLE_SQL = `
CREATE VIRTUAL TABLE issues_fts USING fts5(
  description, content='issues', content_rowid='id', tokenize='trigram'
)`;

const FTS_TRIGGERS_SQL = `
CREATE TRIGGER IF NOT EXISTS issues_fts_insert AFTER INSERT ON issues BEGIN
  INSERT INTO issues_fts(rowid, description) VALUES (new.id, new.description);
END;
CREATE TRIGGER IF NOT EXISTS issues_fts_delete AFTER DELETE ON issues BEGIN
  INSERT INTO issues_fts(issues_fts, rowid, description) VALUES ('delete', old.id, old.description);
END;
CREATE TRIGGER IF NOT EXISTS issues_fts_update AFTER UPDATE OF description ON issues
WHEN old.description IS NOT new.description BEGIN
  INSERT INTO issues_fts(issues_fts, rowid, description) VALUES ('delete', old.id, old.description);
  INSERT INTO issues_fts(rowid, description) VALUES (new.id, new.description);
END;`;

/**
 * Creates the description index and its triggers when missing. A table created
 * on an existing database is filled from the stored issues. Without FTS5 the
 * index is skipped and text search finds nothing.
 */
async function ensureIssueTextIndex(driver: SqlDriver): Promise<void> {
  // One transaction: a stop between the CREATE and the rebuild must not leave an empty index
  // that later triggers would 'delete' from, which corrupts it.
  await driver.transaction(async (tx) => {
    const existing = await tx.query<{ name: string }>(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'issues_fts'",
    );
    const created = existing.length === 0;
    if (created) {
      try {
        await tx.exec(FTS_TABLE_SQL);
      } catch (error) {
        if (error instanceof Error && /no such module/i.test(error.message)) return;
        throw error;
      }
    }
    await tx.exec(FTS_TRIGGERS_SQL);
    if (created) await tx.exec("INSERT INTO issues_fts(issues_fts) VALUES ('rebuild')");
  });
}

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
  await ensureIssueTextIndex(driver);
  await driver.run(
    "INSERT OR IGNORE INTO schema_meta (key, value) VALUES ('schema_version', ?)",
    [String(SCHEMA_VERSION)],
  );
}
