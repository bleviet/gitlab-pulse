//! SQLite for `TauriSqlDriver`: ONE `rusqlite` connection per open database
//! behind a `Mutex`. A JavaScript transaction is `BEGIN IMMEDIATE` ...
//! `COMMIT` sent through [`Databases::exec`] on the same handle; the JS driver
//! queues every other call behind it, so the connection is never shared
//! mid-transaction. `tauri-plugin-sql` is not used because its pool may serve
//! two calls on different connections.
//!
//! Wire format (JSON): `null`, strings, and numbers as themselves, a BLOB as
//! `{"$blob": "<base64>"}`, an exact integer as `{"$int": "<decimal>"}`. Query
//! results use the same tags for BLOBs and for INTEGERs outside +-(2^53 - 1).

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use base64::engine::general_purpose::STANDARD as BASE64;
use base64::Engine;
use rusqlite::hooks::{AuthAction, AuthContext, Authorization};
use rusqlite::limits::Limit;
use rusqlite::types::{Value as SqlValue, ValueRef};
use rusqlite::{params_from_iter, Connection};
use serde_json::{json, Map, Value};

const BUSY_TIMEOUT: Duration = Duration::from_millis(5_000);
const MAX_SAFE_INTEGER: i64 = (1 << 53) - 1;

fn message(error: rusqlite::Error) -> String {
    error.to_string()
}

struct Open {
    path: PathBuf,
    conn: Arc<Mutex<Connection>>,
}

#[derive(Default)]
pub struct Databases {
    next: AtomicU64,
    open: Mutex<HashMap<u64, Open>>,
}

/// The WebView may only reach the database it opened: no `ATTACH` (which also
/// covers `VACUUM INTO`, an `ATTACH` internally) of another file, which could
/// read or create files outside the profile directory.
fn deny_file_access(context: AuthContext<'_>) -> Authorization {
    match context.action {
        AuthAction::Attach { .. } | AuthAction::Detach { .. } => Authorization::Deny,
        _ => Authorization::Allow,
    }
}

impl Databases {
    /// Opens (creating the file and its directory) a database in WAL mode with a 5 s busy timeout.
    ///
    /// A path that is already open was left behind by a WebView that reloaded
    /// without closing it, possibly in the middle of a transaction. That
    /// connection is rolled back and closed first: the reloaded page cannot
    /// use the old handle, and an open write transaction would lock the
    /// database against the new connection.
    pub fn open(&self, path: &Path) -> Result<u64, String> {
        self.close_path(path)?;
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent)
                .map_err(|e| format!("Cannot create {}: {e}", parent.display()))?;
        }
        let conn = Connection::open(path).map_err(message)?;
        conn.busy_timeout(BUSY_TIMEOUT).map_err(message)?;
        // `journal_mode` answers with a row, so it goes through a query.
        conn.query_row("PRAGMA journal_mode = WAL", [], |_| Ok(()))
            .map_err(message)?;
        conn.set_limit(Limit::SQLITE_LIMIT_ATTACHED, 0).map_err(message)?;
        conn.authorizer(Some(deny_file_access));
        let handle = self.next.fetch_add(1, Ordering::Relaxed) + 1;
        self.open
            .lock()
            .map_err(|_| "The database registry is poisoned".to_string())?
            .insert(
                handle,
                Open {
                    path: path.to_path_buf(),
                    conn: Arc::new(Mutex::new(conn)),
                },
            );
        Ok(handle)
    }

    fn close_path(&self, path: &Path) -> Result<(), String> {
        let stale: Vec<Open> = {
            let mut open = self
                .open
                .lock()
                .map_err(|_| "The database registry is poisoned".to_string())?;
            let handles: Vec<u64> = open
                .iter()
                .filter(|(_, entry)| entry.path == path)
                .map(|(handle, _)| *handle)
                .collect();
            handles.iter().filter_map(|handle| open.remove(handle)).collect()
        };
        for entry in stale {
            if let Ok(conn) = entry.conn.lock() {
                if !conn.is_autocommit() {
                    let _ = conn.execute_batch("ROLLBACK");
                }
            }
        }
        Ok(())
    }

    fn connection(&self, handle: u64) -> Result<Arc<Mutex<Connection>>, String> {
        self.open
            .lock()
            .map_err(|_| "The database registry is poisoned".to_string())?
            .get(&handle)
            .map(|entry| entry.conn.clone())
            .ok_or_else(|| format!("Unknown database handle {handle}"))
    }

    /// Runs `f` on the handle's connection.
    fn with<T>(
        &self,
        handle: u64,
        f: impl FnOnce(&Connection) -> Result<T, String>,
    ) -> Result<T, String> {
        let shared = self.connection(handle)?;
        let conn = shared
            .lock()
            .map_err(|_| "The database connection is poisoned".to_string())?;
        f(&conn)
    }

    /// Executes statements without parameters or results.
    pub fn exec(&self, handle: u64, sql: &str) -> Result<(), String> {
        self.with(handle, |conn| conn.execute_batch(sql).map_err(message))
    }

    /// Executes one statement and returns the number of rows it changed.
    pub fn run(&self, handle: u64, sql: &str, params: &[Value]) -> Result<usize, String> {
        let bound = bind(params)?;
        self.with(handle, |conn| {
            conn.prepare(sql)
                .and_then(|mut stmt| stmt.execute(params_from_iter(bound)))
                .map_err(message)
        })
    }

    /// Executes one statement and returns its rows as objects keyed by column name.
    pub fn query(&self, handle: u64, sql: &str, params: &[Value]) -> Result<Vec<Map<String, Value>>, String> {
        let bound = bind(params)?;
        self.with(handle, |conn| {
            let mut stmt = conn.prepare(sql).map_err(message)?;
            let columns: Vec<String> = stmt.column_names().into_iter().map(String::from).collect();
            let mut rows = stmt.query(params_from_iter(bound)).map_err(message)?;
            let mut out = Vec::new();
            while let Some(row) = rows.next().map_err(message)? {
                let mut object = Map::new();
                for (index, column) in columns.iter().enumerate() {
                    object.insert(column.clone(), to_json(row.get_ref(index).map_err(message)?));
                }
                out.push(object);
            }
            Ok(out)
        })
    }

    /// Closes the database. Closing twice is an error, like using a closed handle.
    pub fn close(&self, handle: u64) -> Result<(), String> {
        self.open
            .lock()
            .map_err(|_| "The database registry is poisoned".to_string())?
            .remove(&handle)
            .map(|_| ())
            .ok_or_else(|| format!("Unknown database handle {handle}"))
    }
}

fn bind(params: &[Value]) -> Result<Vec<SqlValue>, String> {
    params.iter().map(to_sql).collect()
}

fn to_sql(value: &Value) -> Result<SqlValue, String> {
    match value {
        Value::Null => Ok(SqlValue::Null),
        Value::Bool(b) => Ok(SqlValue::Integer(i64::from(*b))),
        Value::Number(n) => {
            if let Some(i) = n.as_i64() {
                Ok(SqlValue::Integer(i))
            } else if n.is_u64() {
                Err(format!("The integer {n} is out of range; send it as {{\"$int\": \"{n}\"}}"))
            } else {
                n.as_f64()
                    .map(SqlValue::Real)
                    .ok_or_else(|| format!("Cannot bind the number {n}"))
            }
        }
        Value::String(s) => Ok(SqlValue::Text(s.clone())),
        Value::Object(map) => {
            if let Some(Value::String(encoded)) = map.get("$blob") {
                BASE64
                    .decode(encoded)
                    .map(SqlValue::Blob)
                    .map_err(|e| format!("Invalid base64 blob: {e}"))
            } else if let Some(Value::String(text)) = map.get("$int") {
                text.parse::<i64>()
                    .map(SqlValue::Integer)
                    .map_err(|e| format!("Invalid integer {text:?}: {e}"))
            } else {
                Err("A parameter object must be {\"$blob\": ...} or {\"$int\": ...}".to_string())
            }
        }
        Value::Array(_) => Err("An array cannot be bound as a parameter".to_string()),
    }
}

fn to_json(value: ValueRef<'_>) -> Value {
    match value {
        ValueRef::Null => Value::Null,
        ValueRef::Integer(i) if i.abs() <= MAX_SAFE_INTEGER => json!(i),
        ValueRef::Integer(i) => json!({ "$int": i.to_string() }),
        ValueRef::Real(f) => serde_json::Number::from_f64(f).map_or(Value::Null, Value::Number),
        ValueRef::Text(bytes) => Value::String(String::from_utf8_lossy(bytes).into_owned()),
        ValueRef::Blob(bytes) => json!({ "$blob": BASE64.encode(bytes) }),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn open() -> (tempfile::TempDir, Databases, u64) {
        let dir = tempfile::tempdir().unwrap();
        let dbs = Databases::default();
        let handle = dbs.open(&dir.path().join("p/insights.db")).unwrap();
        dbs.exec(handle, "CREATE TABLE kv (k TEXT PRIMARY KEY, v BLOB, n INTEGER, r REAL)")
            .unwrap();
        (dir, dbs, handle)
    }

    fn count(dbs: &Databases, handle: u64) -> i64 {
        dbs.query(handle, "SELECT COUNT(*) AS c FROM kv", &[]).unwrap()[0]["c"]
            .as_i64()
            .unwrap()
    }

    #[test]
    fn opens_in_wal_mode_with_a_busy_timeout_and_creates_the_directory() {
        let (_dir, dbs, handle) = open();
        let mode = dbs.query(handle, "PRAGMA journal_mode", &[]).unwrap();
        assert_eq!(mode[0]["journal_mode"], json!("wal"));
        let timeout = dbs.query(handle, "PRAGMA busy_timeout", &[]).unwrap();
        assert_eq!(timeout[0]["timeout"], json!(5000));
    }

    #[test]
    fn a_transaction_spans_calls_on_the_same_connection() {
        let (_dir, dbs, handle) = open();
        dbs.exec(handle, "BEGIN IMMEDIATE").unwrap();
        dbs.run(handle, "INSERT INTO kv (k) VALUES (?)", &[json!("a")]).unwrap();
        assert_eq!(count(&dbs, handle), 1, "sees its own write");
        dbs.exec(handle, "ROLLBACK").unwrap();
        assert_eq!(count(&dbs, handle), 0);

        dbs.exec(handle, "BEGIN IMMEDIATE").unwrap();
        dbs.run(handle, "INSERT INTO kv (k) VALUES (?)", &[json!("a")]).unwrap();
        dbs.exec(handle, "COMMIT").unwrap();
        assert_eq!(count(&dbs, handle), 1);
    }

    #[test]
    fn another_connection_does_not_see_uncommitted_rows() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("insights.db");
        let dbs = Databases::default();
        let a = dbs.open(&path).unwrap();
        dbs.exec(a, "CREATE TABLE kv (k TEXT)").unwrap();
        dbs.exec(a, "BEGIN IMMEDIATE").unwrap();
        dbs.run(a, "INSERT INTO kv (k) VALUES ('x')", &[]).unwrap();
        // A second process (another app instance, the sqlite3 shell) is a plain connection.
        let other = Connection::open(&path).unwrap();
        let seen: i64 = other.query_row("SELECT COUNT(*) FROM kv", [], |r| r.get(0)).unwrap();
        assert_eq!(seen, 0);
        dbs.exec(a, "COMMIT").unwrap();
        let seen: i64 = other.query_row("SELECT COUNT(*) FROM kv", [], |r| r.get(0)).unwrap();
        assert_eq!(seen, 1);
    }

    #[test]
    fn opening_an_open_path_rolls_back_its_transaction_and_replaces_the_handle() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("insights.db");
        let dbs = Databases::default();
        let old = dbs.open(&path).unwrap();
        dbs.exec(old, "CREATE TABLE kv (k TEXT)").unwrap();
        dbs.exec(old, "BEGIN IMMEDIATE").unwrap();
        dbs.run(old, "INSERT INTO kv (k) VALUES ('lost')", &[]).unwrap();

        // The WebView reloaded: it opens the same profile again, mid-transaction of the old page.
        let new = dbs.open(&path).unwrap();
        assert_ne!(old, new);
        assert!(dbs.exec(old, "SELECT 1").is_err(), "the stale handle is gone");
        dbs.run(new, "INSERT INTO kv (k) VALUES ('kept')", &[]).unwrap();
        let rows = dbs.query(new, "SELECT k FROM kv", &[]).unwrap();
        assert_eq!(rows, vec![json!({"k": "kept"}).as_object().unwrap().clone()]);
    }

    #[test]
    fn refuses_attach_and_vacuum_into() {
        let (dir, dbs, handle) = open();
        let other = dir.path().join("other.db");
        let attach = format!("ATTACH DATABASE '{}' AS other", other.display());
        assert!(dbs.exec(handle, &attach).is_err());
        let vacuum = format!("VACUUM INTO '{}'", dir.path().join("copy.db").display());
        assert!(dbs.exec(handle, &vacuum).is_err());
        assert!(dbs.exec(handle, "DETACH DATABASE main").is_err());
        assert!(!other.exists());
        assert!(!dir.path().join("copy.db").exists());
        // Everything else keeps working.
        dbs.run(handle, "INSERT INTO kv (k) VALUES ('a')", &[]).unwrap();
        assert_eq!(count(&dbs, handle), 1);
    }

    #[test]
    fn run_reports_changes() {
        let (_dir, dbs, handle) = open();
        assert_eq!(dbs.run(handle, "INSERT INTO kv (k, v) VALUES (?, ?)", &[json!("a"), json!("1")]).unwrap(), 1);
        dbs.run(handle, "INSERT INTO kv (k, v) VALUES (?, ?)", &[json!("b"), json!("1")]).unwrap();
        assert_eq!(dbs.run(handle, "UPDATE kv SET v = ? WHERE v = ?", &[json!("2"), json!("1")]).unwrap(), 2);
        assert_eq!(dbs.run(handle, "DELETE FROM kv WHERE k = ?", &[json!("none")]).unwrap(), 0);
    }

    #[test]
    fn upserts() {
        let (_dir, dbs, handle) = open();
        let sql = "INSERT INTO kv (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v";
        dbs.run(handle, sql, &[json!("a"), json!("1")]).unwrap();
        dbs.run(handle, sql, &[json!("a"), json!("2")]).unwrap();
        let rows = dbs.query(handle, "SELECT k, v FROM kv", &[]).unwrap();
        assert_eq!(rows, vec![json!({"k": "a", "v": "2"}).as_object().unwrap().clone()]);
    }

    #[test]
    fn binds_and_returns_every_value_type() {
        let (_dir, dbs, handle) = open();
        dbs.run(
            handle,
            "INSERT INTO kv (k, v, n, r) VALUES (?, ?, ?, ?)",
            &[json!("a"), json!({"$blob": "AAH+/w=="}), json!(42), json!(1.5)],
        )
        .unwrap();
        dbs.run(handle, "INSERT INTO kv (k, v, n) VALUES (?, ?, ?)", &[json!("b"), Value::Null, json!({"$int": "9007199254740993"})])
            .unwrap();
        let rows = dbs.query(handle, "SELECT k, v, n, r FROM kv ORDER BY k", &[]).unwrap();
        assert_eq!(rows[0]["v"], json!({"$blob": "AAH+/w=="}));
        assert_eq!(rows[0]["n"], json!(42));
        assert_eq!(rows[0]["r"], json!(1.5));
        assert_eq!(rows[1]["v"], Value::Null);
        assert_eq!(rows[1]["n"], json!({"$int": "9007199254740993"}));
        assert_eq!(rows[1]["r"], Value::Null);
    }

    #[test]
    fn rejects_parameters_it_cannot_bind() {
        let (_dir, dbs, handle) = open();
        let sql = "INSERT INTO kv (k) VALUES (?)";
        for bad in [json!([1]), json!({"x": 1}), json!({"$blob": "!!"}), json!({"$int": "1.5"}), json!(u64::MAX)] {
            assert!(dbs.run(handle, sql, std::slice::from_ref(&bad)).is_err(), "{bad}");
        }
        assert_eq!(count(&dbs, handle), 0);
    }

    #[test]
    fn reports_sql_errors_and_unknown_handles() {
        let (_dir, dbs, handle) = open();
        assert!(dbs.run(handle, "INSERT INTO missing VALUES (1)", &[]).unwrap_err().contains("no such table"));
        assert!(dbs.exec(handle, "NOT SQL").is_err());
        dbs.run(handle, "INSERT INTO kv (k) VALUES ('a')", &[]).unwrap();
        assert!(dbs.run(handle, "INSERT INTO kv (k) VALUES ('a')", &[]).is_err(), "primary key");
        assert!(dbs.exec(999, "SELECT 1").unwrap_err().contains("Unknown database handle"));
    }

    #[test]
    fn close_frees_the_handle() {
        let (_dir, dbs, handle) = open();
        dbs.close(handle).unwrap();
        assert!(dbs.exec(handle, "SELECT 1").is_err());
        assert!(dbs.close(handle).is_err());
    }

    #[test]
    fn handles_are_independent_databases() {
        let dir = tempfile::tempdir().unwrap();
        let dbs = Databases::default();
        let a = dbs.open(&dir.path().join("a.db")).unwrap();
        let b = dbs.open(&dir.path().join("b.db")).unwrap();
        assert_ne!(a, b);
        dbs.exec(a, "CREATE TABLE only_a (x)").unwrap();
        assert!(dbs.query(b, "SELECT * FROM only_a", &[]).is_err());
    }
}
