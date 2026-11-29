//! Keeps the WebView on the bundled UI. The window has no browser chrome, so a
//! navigation away from the app (a plain `<a href>`, `location.href = ...`, a
//! redirect) would strand the user on a foreign page with no way back, and a
//! page that is not the UI must never get the app's IPC. Anything that is not the
//! app's own origin is denied; http(s) targets are opened in the system browser
//! instead.

use tauri::Url;

#[derive(Debug, PartialEq, Eq)]
pub(crate) enum Navigation {
    /// The app's own origin: let the WebView load it.
    Allow,
    /// A web page: deny it in the WebView and open it in the system browser.
    OpenExternally,
    /// Anything else (`file:`, `javascript:`, `data:`, ...): deny it.
    Block,
}

/// Scheme, host, and port with the scheme's default filled in.
fn origin(url: &Url) -> (&str, Option<&str>, Option<u16>) {
    (url.scheme(), url.host_str(), url.port_or_known_default())
}

/// Whether `url` is where Tauri serves the bundled UI: `tauri://localhost`
/// (macOS, Linux), `http(s)://tauri.localhost` (Windows), or the dev server.
fn is_app_origin(url: &Url, dev_url: Option<&Url>) -> bool {
    let bundled = match url.scheme() {
        "tauri" => url.host_str() == Some("localhost") && url.port().is_none(),
        "http" | "https" => url.host_str() == Some("tauri.localhost") && url.port().is_none(),
        _ => false,
    };
    bundled || dev_url.is_some_and(|dev| origin(url) == origin(dev))
}

/// What to do with a top-level navigation or a new window to `url`. `dev_url` is
/// the Vite dev server, set only when running `tauri dev`.
pub(crate) fn decide(url: &Url, dev_url: Option<&Url>) -> Navigation {
    if is_app_origin(url, dev_url) {
        Navigation::Allow
    } else if matches!(url.scheme(), "http" | "https") && url.host_str().is_some() {
        Navigation::OpenExternally
    } else {
        Navigation::Block
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn url(text: &str) -> Url {
        Url::parse(text).unwrap()
    }

    fn decide_release(text: &str) -> Navigation {
        decide(&url(text), None)
    }

    #[test]
    fn allows_the_bundled_ui_on_every_platform() {
        for ok in [
            "tauri://localhost",
            "tauri://localhost/",
            "tauri://localhost/index.html?view=issues#top",
            "http://tauri.localhost/",
            "https://tauri.localhost/index.html",
        ] {
            assert_eq!(decide_release(ok), Navigation::Allow, "{ok}");
        }
    }

    #[test]
    fn opens_web_pages_externally() {
        for web in [
            "https://gitlab.example.com/acme/web/-/issues/1",
            "http://gitlab.internal:8080/x",
            "https://localhost/",
            "http://localhost:1420/",
            "http://tauri.localhost:8080/",
            "https://tauri.localhost.evil.example/",
            "http://tauri.localhost@evil.example/",
            "https://evil.example/tauri.localhost",
        ] {
            assert_eq!(decide_release(web), Navigation::OpenExternally, "{web}");
        }
    }

    #[test]
    fn blocks_other_schemes() {
        for other in [
            "file:///etc/passwd",
            "javascript:alert(1)",
            "data:text/html,<b>x</b>",
            "blob:https://example.com/uuid",
            "ftp://example.com/x",
            "mailto:a@example.com",
            "tauri://evil/",
            "tauri://localhost:1234/",
            "about:blank",
        ] {
            assert_eq!(decide_release(other), Navigation::Block, "{other}");
        }
    }

    #[test]
    fn allows_the_dev_server_only_when_there_is_one() {
        let dev = url("http://localhost:1420");
        assert_eq!(decide(&url("http://localhost:1420/index.html"), Some(&dev)), Navigation::Allow);
        assert_eq!(decide(&url("http://localhost:1421/"), Some(&dev)), Navigation::OpenExternally);
        assert_eq!(decide(&url("https://localhost:1420/"), Some(&dev)), Navigation::OpenExternally);
        assert_eq!(decide(&url("http://localhost:1420/"), None), Navigation::OpenExternally);
        assert_eq!(decide(&url("tauri://localhost/"), Some(&dev)), Navigation::Allow);
    }
}
