//! Where profile data lives: `<app data>/profiles.json` (the profile list, no
//! tokens) and `<app data>/profiles/<id>/{insights.db,rules/}` per profile.

use std::fs;
use std::path::{Path, PathBuf};

use crate::fsutil::{is_valid_id, write_atomic};

const MAX_PROFILES_FILE_BYTES: usize = 1 << 20;

pub fn profile_dir(data_dir: &Path, id: &str) -> Result<PathBuf, String> {
    if !is_valid_id(id) {
        return Err(format!("Invalid profile id: {id}"));
    }
    Ok(data_dir.join("profiles").join(id))
}

pub fn db_path(data_dir: &Path, id: &str) -> Result<PathBuf, String> {
    Ok(profile_dir(data_dir, id)?.join("insights.db"))
}

pub fn rules_dir(data_dir: &Path, id: &str) -> Result<PathBuf, String> {
    Ok(profile_dir(data_dir, id)?.join("rules"))
}

pub fn read_list(data_dir: &Path) -> Result<Option<String>, String> {
    let path = data_dir.join("profiles.json");
    match fs::read_to_string(&path) {
        Ok(text) => Ok(Some(text)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(format!("Cannot read {}: {e}", path.display())),
    }
}

/// Writes the profile list atomically; the content must be a JSON document of reasonable size.
pub fn write_list(data_dir: &Path, content: &str) -> Result<(), String> {
    if content.len() > MAX_PROFILES_FILE_BYTES {
        return Err("The profile list is too large".to_string());
    }
    serde_json::from_str::<serde_json::Value>(content)
        .map_err(|e| format!("The profile list is not valid JSON: {e}"))?;
    write_atomic(&data_dir.join("profiles.json"), content.as_bytes())
}

/// Deletes a profile's database and rules. Close its database first: Windows
/// refuses to delete an open file.
pub fn remove_data(data_dir: &Path, id: &str) -> Result<(), String> {
    let dir = profile_dir(data_dir, id)?;
    match fs::remove_dir_all(&dir) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(format!("Cannot delete {}: {e}", dir.display())),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn paths_stay_below_the_profiles_directory() {
        let base = Path::new("/data");
        assert_eq!(db_path(base, "work").unwrap(), Path::new("/data/profiles/work/insights.db"));
        assert_eq!(rules_dir(base, "work").unwrap(), Path::new("/data/profiles/work/rules"));
        for bad in ["", "..", "../x", "a/b", "a\\b", "."] {
            assert!(profile_dir(base, bad).is_err(), "{bad:?}");
        }
    }

    #[test]
    fn the_profile_list_round_trips_and_must_be_json() {
        let dir = tempfile::tempdir().unwrap();
        assert_eq!(read_list(dir.path()).unwrap(), None);
        write_list(dir.path(), "{\"profiles\":[]}").unwrap();
        assert_eq!(read_list(dir.path()).unwrap().as_deref(), Some("{\"profiles\":[]}"));
        assert!(write_list(dir.path(), "{broken").is_err());
        assert!(write_list(dir.path(), &format!("\"{}\"", "x".repeat(MAX_PROFILES_FILE_BYTES))).is_err());
        assert_eq!(read_list(dir.path()).unwrap().as_deref(), Some("{\"profiles\":[]}"));
    }

    #[test]
    fn removing_profile_data_deletes_only_that_profile() {
        let dir = tempfile::tempdir().unwrap();
        for id in ["a", "b"] {
            let rules = rules_dir(dir.path(), id).unwrap();
            fs::create_dir_all(&rules).unwrap();
            fs::write(rules.join("x.yaml"), "").unwrap();
        }
        remove_data(dir.path(), "a").unwrap();
        remove_data(dir.path(), "a").unwrap();
        assert!(!profile_dir(dir.path(), "a").unwrap().exists());
        assert!(profile_dir(dir.path(), "b").unwrap().exists());
        assert!(remove_data(dir.path(), "../b").is_err());
    }
}
