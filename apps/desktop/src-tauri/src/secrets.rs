//! GitLab tokens in the OS keychain (Windows Credential Manager, macOS
//! Keychain, Linux Secret Service) through the `keyring` crate. The service name
//! is `insights-for-gitlab` and the only accepted key shapes are `token.<profileId>`
//! (read token) and `writeToken.<profileId>` (write token), so the WebView
//! cannot read other entries.

use crate::fsutil::is_valid_id;

const SERVICE: &str = "insights-for-gitlab";
const KEY_PREFIXES: [&str; 2] = ["token.", "writeToken."];

pub fn validate_key(key: &str) -> Result<(), String> {
    let valid = KEY_PREFIXES
        .iter()
        .any(|prefix| key.strip_prefix(*prefix).is_some_and(is_valid_id));
    if valid {
        Ok(())
    } else {
        Err(format!("Invalid secret key: {key}"))
    }
}

fn entry(key: &str) -> Result<keyring::Entry, String> {
    validate_key(key)?;
    keyring::Entry::new(SERVICE, key).map_err(|e| format!("Keychain unavailable: {e}"))
}

pub fn get(key: &str) -> Result<Option<String>, String> {
    match entry(key)?.get_password() {
        Ok(value) => Ok(Some(value)),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(e) => Err(format!("Cannot read the keychain: {e}")),
    }
}

pub fn set(key: &str, value: &str) -> Result<(), String> {
    entry(key)?
        .set_password(value)
        .map_err(|e| format!("Cannot write the keychain: {e}"))
}

/// Deleting a missing entry is not an error.
pub fn delete(key: &str) -> Result<(), String> {
    match entry(key)?.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(e) => Err(format!("Cannot delete from the keychain: {e}")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_only_token_keys_of_a_profile_id() {
        assert!(validate_key("token.work-1").is_ok());
        assert!(validate_key("writeToken.work-1").is_ok());
        for bad in [
            "", "token.", "token", "token.a/b", "token..x", "other.work", "token.a b", "Token.a",
            "writeToken.", "writeToken.a/b", "writetoken.a",
        ] {
            assert!(validate_key(bad).is_err(), "{bad:?}");
        }
    }
}
