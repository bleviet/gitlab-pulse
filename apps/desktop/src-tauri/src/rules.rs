//! The rule file store behind `TauriRuleFileStore`. Every operation works on one
//! root directory (`<app data>/profiles/<id>/rules`, or the bundled template
//! directory) and refuses names that could leave it. Names are what the core
//! `RuleFileStore` uses: `default.yaml` or `.history/default-<stamp>.yaml`.

use std::fs;
use std::path::{Path, PathBuf};

use crate::fsutil::write_atomic;

const HISTORY_DIR: &str = ".history";
const FORBIDDEN: &[char] = &['\\', ':', '*', '?', '"', '<', '>', '|'];

fn valid_segment(segment: &str) -> bool {
    !segment.is_empty()
        && segment != "."
        && segment != ".."
        && !segment.contains(FORBIDDEN)
        && !segment.chars().any(|c| c.is_control())
}

/// Resolves `name` below `root`. Accepts `file.yaml` and `.history/file.yaml`
/// only: no absolute paths, `..`, backslashes, drive or stream separators, or
/// deeper nesting.
pub fn resolve(root: &Path, name: &str) -> Result<PathBuf, String> {
    let segments: Vec<&str> = name.split('/').collect();
    let ok = match segments.as_slice() {
        [file] => valid_segment(file) && *file != HISTORY_DIR,
        [dir, file] => *dir == HISTORY_DIR && valid_segment(file),
        _ => false,
    };
    if !ok {
        return Err(format!("Rule file name escapes the rules directory: {name}"));
    }
    Ok(segments.iter().fold(root.to_path_buf(), |path, s| path.join(s)))
}

pub fn read(root: &Path, name: &str) -> Result<Option<String>, String> {
    let path = resolve(root, name)?;
    match fs::read_to_string(&path) {
        Ok(text) => Ok(Some(text)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound || path.is_dir() => Ok(None),
        Err(e) => Err(format!("Cannot read {}: {e}", path.display())),
    }
}

pub fn write(root: &Path, name: &str, content: &str) -> Result<(), String> {
    write_atomic(&resolve(root, name)?, content.as_bytes())
}

pub fn delete(root: &Path, name: &str) -> Result<(), String> {
    let path = resolve(root, name)?;
    match fs::remove_file(&path) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(format!("Cannot delete {}: {e}", path.display())),
    }
}

/// Names of the regular files, symlinks to regular files included, directly inside `dir`.
fn file_names(dir: &Path) -> Result<Vec<String>, String> {
    let entries = match fs::read_dir(dir) {
        Ok(entries) => entries,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(e) => return Err(format!("Cannot list {}: {e}", dir.display())),
    };
    let mut names = Vec::new();
    for entry in entries {
        let entry = entry.map_err(|e| format!("Cannot list {}: {e}", dir.display()))?;
        // `fs::metadata` follows symlinks; a dangling link is not a file.
        let is_file = fs::metadata(entry.path()).map(|m| m.is_file()).unwrap_or(false);
        if is_file {
            if let Ok(name) = entry.file_name().into_string() {
                names.push(name);
            }
        }
    }
    Ok(names)
}

/// The top-level `*.yaml` files, sorted.
pub fn list(root: &Path) -> Result<Vec<String>, String> {
    let mut names: Vec<String> = file_names(root)?
        .into_iter()
        .filter(|n| n.ends_with(".yaml"))
        .collect();
    names.sort();
    Ok(names)
}

/// `20260101T000000000000Z`: 8 digits, `T`, 12 digits, `Z`.
fn is_stamp(text: &str) -> bool {
    let b = text.as_bytes();
    b.len() == 22
        && b[..8].iter().all(u8::is_ascii_digit)
        && b[8] == b'T'
        && b[9..21].iter().all(u8::is_ascii_digit)
        && b[21] == b'Z'
}

/// The `.history/<stem>-<stamp>.yaml` snapshots of the rule file `name`, newest first.
pub fn history(root: &Path, name: &str) -> Result<Vec<String>, String> {
    // Checks that `name` is one plain file name.
    resolve(root, name)?;
    if name.contains('/') {
        return Err(format!("Not a rule file name: {name}"));
    }
    let stem = name.strip_suffix(".yaml").unwrap_or(name);
    let prefix = format!("{stem}-");
    let mut found: Vec<String> = file_names(&root.join(HISTORY_DIR))?
        .into_iter()
        .filter(|file| {
            file.strip_prefix(&prefix)
                .and_then(|rest| rest.strip_suffix(".yaml"))
                .is_some_and(is_stamp)
        })
        .collect();
    found.sort();
    found.reverse();
    Ok(found.into_iter().map(|f| format!("{HISTORY_DIR}/{f}")).collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn root() -> (tempfile::TempDir, PathBuf) {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("rules");
        (dir, root)
    }

    #[test]
    fn accepts_rule_files_and_history_files_only() {
        let root = Path::new("/r");
        assert_eq!(resolve(root, "a.yaml").unwrap(), Path::new("/r/a.yaml"));
        assert_eq!(
            resolve(root, ".history/a-1.yaml").unwrap(),
            Path::new("/r/.history/a-1.yaml")
        );
    }

    #[test]
    fn rejects_names_that_escape_the_rules_directory() {
        let root = Path::new("/r");
        for bad in [
            "",
            ".",
            "..",
            "../a.yaml",
            "a/../b.yaml",
            "/etc/passwd",
            "//etc/passwd",
            "a/b/c.yaml",
            "sub/a.yaml",
            ".history",
            ".history/",
            ".history/..",
            ".history/../a.yaml",
            "..\\a.yaml",
            "a\\b.yaml",
            "C:\\x.yaml",
            "c:x.yaml",
            "a.yaml:stream",
            "a\0.yaml",
            "a\n.yaml",
        ] {
            assert!(resolve(root, bad).is_err(), "{bad:?} must be rejected");
        }
    }

    #[test]
    fn write_creates_the_directory_and_reads_back() {
        let (_guard, root) = root();
        assert_eq!(read(&root, "a.yaml").unwrap(), None);
        write(&root, "a.yaml", "team: a\n").unwrap();
        write(&root, ".history/a-20260101T000000000000Z.yaml", "old\n").unwrap();
        assert_eq!(read(&root, "a.yaml").unwrap().as_deref(), Some("team: a\n"));
        assert_eq!(
            read(&root, ".history/a-20260101T000000000000Z.yaml")
                .unwrap()
                .as_deref(),
            Some("old\n")
        );
    }

    #[test]
    fn a_write_never_leaves_a_temp_file_next_to_the_rules() {
        let (_guard, root) = root();
        write(&root, "a.yaml", "1").unwrap();
        write(&root, "a.yaml", "2").unwrap();
        assert_eq!(list(&root).unwrap(), vec!["a.yaml"]);
        assert_eq!(fs::read_dir(&root).unwrap().count(), 1);
    }

    #[test]
    fn reading_a_directory_or_a_path_below_a_file_is_a_missing_file() {
        let (_guard, root) = root();
        write(&root, "a.yaml", "x").unwrap();
        fs::create_dir_all(root.join(".history")).unwrap();
        assert_eq!(read(&root, "b.yaml").unwrap(), None);
        // `.history` itself is not a valid name, but a directory named like a rule file reads as missing.
        fs::create_dir(root.join("dir.yaml")).unwrap();
        assert_eq!(read(&root, "dir.yaml").unwrap(), None);
    }

    #[test]
    fn lists_sorted_yaml_files_only() {
        let (_guard, root) = root();
        assert_eq!(list(&root).unwrap(), Vec::<String>::new());
        write(&root, "b.yaml", "").unwrap();
        write(&root, "a.yaml", "").unwrap();
        write(&root, "notes.txt", "").unwrap();
        fs::create_dir(root.join("c.yaml")).unwrap();
        assert_eq!(list(&root).unwrap(), vec!["a.yaml", "b.yaml"]);
    }

    #[cfg(unix)]
    #[test]
    fn lists_symlinks_to_files_but_not_dangling_links() {
        let (guard, root) = root();
        write(&root, "real.yaml", "x").unwrap();
        let outside = guard.path().join("shared.yaml");
        fs::write(&outside, "y").unwrap();
        std::os::unix::fs::symlink(&outside, root.join("linked.yaml")).unwrap();
        std::os::unix::fs::symlink(guard.path().join("gone.yaml"), root.join("dangling.yaml")).unwrap();
        assert_eq!(list(&root).unwrap(), vec!["linked.yaml", "real.yaml"]);
        assert_eq!(read(&root, "linked.yaml").unwrap().as_deref(), Some("y"));
    }

    #[test]
    fn delete_ignores_a_missing_file() {
        let (_guard, root) = root();
        write(&root, "a.yaml", "").unwrap();
        delete(&root, "a.yaml").unwrap();
        delete(&root, "a.yaml").unwrap();
        assert_eq!(list(&root).unwrap(), Vec::<String>::new());
    }

    #[test]
    fn history_lists_matching_snapshots_newest_first() {
        let (_guard, root) = root();
        for file in [
            "a-20260101T000000000000Z.yaml",
            "a-20260301T000000000000Z.yaml",
            "a-20260201T000000000000Z.yaml",
            "ab-20260401T000000000000Z.yaml",
            "a-notastamp.yaml",
            "a-20260101T000000000000Z.txt",
        ] {
            write(&root, &format!(".history/{file}"), "").unwrap();
        }
        assert_eq!(
            history(&root, "a.yaml").unwrap(),
            vec![
                ".history/a-20260301T000000000000Z.yaml",
                ".history/a-20260201T000000000000Z.yaml",
                ".history/a-20260101T000000000000Z.yaml",
            ]
        );
        assert!(history(&root, "none.yaml").unwrap().is_empty());
        assert!(history(&root, "../a.yaml").is_err());
        assert!(history(&root, ".history/a.yaml").is_err());
    }
}
