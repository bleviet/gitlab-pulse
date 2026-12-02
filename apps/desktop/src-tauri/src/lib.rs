//! Insights for GitLab desktop shell. The engine runs in the WebView; this crate only
//! provides what a WebView cannot: SQLite with real transactions, confined rule
//! files, the OS keychain, the tray, and the plugins (HTTP without CORS, dialog,
//! window state, updater). Every command below is a thin wrapper over a module
//! that has its own unit tests.

mod fsutil;
mod navigation;
mod profiles;
mod rules;
mod secrets;
mod sql;
#[cfg(feature = "tray")]
mod tray;

use std::path::{Path, PathBuf};

use serde::Serialize;
use serde_json::{Map, Value};
use tauri::webview::NewWindowResponse;
use tauri::{AppHandle, Manager, State, Url, WebviewWindowBuilder};
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_opener::OpenerExt;

/// Template rules bundled as a resource (`bundle.resources` in `tauri.conf.json`).
const TEMPLATE_RULES_DIR: &str = "resources/rules";

struct AppState {
    data_dir: PathBuf,
    databases: sql::Databases,
}

#[derive(Serialize)]
struct AppInfo {
    version: String,
    #[serde(rename = "dataDir")]
    data_dir: String,
    updater: bool,
}

#[tauri::command]
fn app_info(app: AppHandle, state: State<'_, AppState>) -> AppInfo {
    AppInfo {
        version: app.package_info().version.to_string(),
        data_dir: state.data_dir.to_string_lossy().into_owned(),
        updater: cfg!(feature = "updater"),
    }
}

// SQLite ------------------------------------------------------------------

#[tauri::command]
async fn sql_open(profile_id: String, state: State<'_, AppState>) -> Result<u64, String> {
    state.databases.open(&profiles::db_path(&state.data_dir, &profile_id)?)
}

#[tauri::command]
async fn sql_exec(handle: u64, sql: String, state: State<'_, AppState>) -> Result<(), String> {
    state.databases.exec(handle, &sql)
}

#[derive(Serialize)]
struct RunResult {
    changes: usize,
}

#[tauri::command]
async fn sql_run(
    handle: u64,
    sql: String,
    params: Vec<Value>,
    state: State<'_, AppState>,
) -> Result<RunResult, String> {
    state
        .databases
        .run(handle, &sql, &params)
        .map(|changes| RunResult { changes })
}

#[tauri::command]
async fn sql_query(
    handle: u64,
    sql: String,
    params: Vec<Value>,
    state: State<'_, AppState>,
) -> Result<Vec<Map<String, Value>>, String> {
    state.databases.query(handle, &sql, &params)
}

#[tauri::command]
async fn sql_close(handle: u64, state: State<'_, AppState>) -> Result<(), String> {
    state.databases.close(handle)
}

// Rule files --------------------------------------------------------------

fn rules_root(state: &AppState, profile_id: &str) -> Result<PathBuf, String> {
    profiles::rules_dir(&state.data_dir, profile_id)
}

#[tauri::command]
async fn rules_read(profile_id: String, name: String, state: State<'_, AppState>) -> Result<Option<String>, String> {
    rules::read(&rules_root(&state, &profile_id)?, &name)
}

#[tauri::command]
async fn rules_write(
    profile_id: String,
    name: String,
    content: String,
    state: State<'_, AppState>,
) -> Result<(), String> {
    rules::write(&rules_root(&state, &profile_id)?, &name, &content)
}

#[tauri::command]
async fn rules_list(profile_id: String, state: State<'_, AppState>) -> Result<Vec<String>, String> {
    rules::list(&rules_root(&state, &profile_id)?)
}

#[tauri::command]
async fn rules_delete(profile_id: String, name: String, state: State<'_, AppState>) -> Result<(), String> {
    rules::delete(&rules_root(&state, &profile_id)?, &name)
}

#[tauri::command]
async fn rules_history(profile_id: String, name: String, state: State<'_, AppState>) -> Result<Vec<String>, String> {
    rules::history(&rules_root(&state, &profile_id)?, &name)
}

fn template_root(app: &AppHandle) -> Result<PathBuf, String> {
    app.path()
        .resource_dir()
        .map(|dir| dir.join(TEMPLATE_RULES_DIR))
        .map_err(|e| format!("Cannot find the bundled template rules: {e}"))
}

#[tauri::command]
async fn template_read(name: String, app: AppHandle) -> Result<Option<String>, String> {
    rules::read(&template_root(&app)?, &name)
}

#[tauri::command]
async fn template_list(app: AppHandle) -> Result<Vec<String>, String> {
    rules::list(&template_root(&app)?)
}

// Profiles and secrets ----------------------------------------------------

#[tauri::command]
async fn profiles_read(state: State<'_, AppState>) -> Result<Option<String>, String> {
    profiles::read_list(&state.data_dir)
}

#[tauri::command]
async fn profiles_write(content: String, state: State<'_, AppState>) -> Result<(), String> {
    profiles::write_list(&state.data_dir, &content)
}

#[tauri::command]
async fn profile_remove_data(profile_id: String, state: State<'_, AppState>) -> Result<(), String> {
    profiles::remove_data(&state.data_dir, &profile_id)
}

#[tauri::command]
async fn secret_get(key: String) -> Result<Option<String>, String> {
    secrets::get(&key)
}

#[tauri::command]
async fn secret_set(key: String, value: String) -> Result<(), String> {
    secrets::set(&key, &value)
}

#[tauri::command]
async fn secret_delete(key: String) -> Result<(), String> {
    secrets::delete(&key)
}

// Files and tray ----------------------------------------------------------

/// The last path segment of `file_name`, so the WebView only suggests a name.
fn suggested_name(file_name: &str) -> String {
    let name = file_name.rsplit(['/', '\\']).next().unwrap_or("").trim();
    if name.is_empty() || name == "." || name == ".." {
        "export.txt".to_string()
    } else {
        name.to_string()
    }
}

/// Asks the user where to save `text` and writes it there; false when the user cancels.
/// The WebView never chooses the path, so a script in it cannot write arbitrary files.
#[tauri::command]
async fn save_text_file(file_name: String, text: String, app: AppHandle) -> Result<bool, String> {
    let name = suggested_name(&file_name);
    let mut dialog = app.dialog().file().set_file_name(&name);
    if let Some(extension) = Path::new(&name).extension().and_then(|e| e.to_str()) {
        dialog = dialog.add_filter(extension.to_uppercase(), &[extension]);
    }
    let Some(chosen) = dialog.blocking_save_file() else {
        return Ok(false);
    };
    let path = chosen.into_path().map_err(|e| e.to_string())?;
    std::fs::write(&path, text).map_err(|e| format!("Cannot write {}: {e}", path.display()))?;
    Ok(true)
}

#[tauri::command]
fn tray_set_status(text: String, app: AppHandle) -> Result<(), String> {
    #[cfg(feature = "tray")]
    return tray::set_status(&app, &text);
    #[cfg(not(feature = "tray"))]
    {
        let _ = (text, app);
        Ok(())
    }
}

/// Shows, restores, and focuses the main window (it may be hidden to the tray).
pub(crate) fn show_main_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}

/// Opens `url` in the system browser; a failure is logged, not shown (the WebView has nowhere to).
fn open_in_browser(app: &AppHandle, url: &Url) {
    if let Err(e) = app.opener().open_url(url.as_str(), None::<&str>) {
        eprintln!("[insights-for-gitlab] cannot open {url}: {e}");
    }
}

/// Whether the WebView may load `url`; web pages go to the system browser instead.
fn allow_navigation(app: &AppHandle, url: &Url) -> bool {
    let dev_url = if tauri::is_dev() { app.config().build.dev_url.as_ref() } else { None };
    match navigation::decide(url, dev_url) {
        navigation::Navigation::Allow => true,
        navigation::Navigation::OpenExternally => {
            open_in_browser(app, url);
            false
        }
        navigation::Navigation::Block => false,
    }
}

/// Creates the main window from `tauri.conf.json` (`create: false` there) so that it can
/// carry the navigation guards, which have no configuration-file form.
fn create_main_window(app: &tauri::App) -> tauri::Result<()> {
    let config = app
        .config()
        .app
        .windows
        .iter()
        .find(|w| w.label == "main")
        .expect("tauri.conf.json defines the main window");
    let on_navigate = app.handle().clone();
    let on_new_window = app.handle().clone();
    WebviewWindowBuilder::from_config(app, config)?
        .on_navigation(move |url| allow_navigation(&on_navigate, url))
        .on_new_window(move |url, _features| {
            allow_navigation(&on_new_window, &url);
            NewWindowResponse::Deny
        })
        .build()?;
    Ok(())
}

pub fn run() {
    let mut builder = tauri::Builder::default();

    // Two processes would share one database per profile; a second launch focuses the first.
    builder = builder.plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
        show_main_window(app);
    }));

    #[cfg(feature = "updater")]
    {
        builder = builder.plugin(tauri_plugin_updater::Builder::new().build());
    }
    // The capability file grants `updater:*` permissions, which exist only while the plugin is
    // a dependency, so it is linked in every build and registered only with the `updater` feature.
    #[cfg(not(feature = "updater"))]
    use tauri_plugin_updater as _;

    builder
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_http::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_window_state::Builder::default().build())
        .setup(|app| {
            let data_dir = app.path().app_data_dir()?;
            std::fs::create_dir_all(&data_dir)?;
            app.manage(AppState {
                data_dir,
                databases: sql::Databases::default(),
            });
            create_main_window(app)?;
            #[cfg(feature = "tray")]
            tray::init(app)?;
            Ok(())
        })
        .on_window_event(|window, event| {
            // With a tray, closing the window hides it so background sync keeps running.
            #[cfg(feature = "tray")]
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                let _ = window.hide();
            }
            #[cfg(not(feature = "tray"))]
            let _ = (window, event);
        })
        .invoke_handler(tauri::generate_handler![
            app_info,
            sql_open,
            sql_exec,
            sql_run,
            sql_query,
            sql_close,
            rules_read,
            rules_write,
            rules_list,
            rules_delete,
            rules_history,
            template_read,
            template_list,
            profiles_read,
            profiles_write,
            profile_remove_data,
            secret_get,
            secret_set,
            secret_delete,
            save_text_file,
            tray_set_status,
        ])
        .build(tauri::generate_context!())
        .expect("error while building Insights for GitLab")
        .run(|app, event| {
            // Clicking the Dock icon of a hidden (tray-only) window brings it back.
            #[cfg(target_os = "macos")]
            if let tauri::RunEvent::Reopen { .. } = event {
                show_main_window(app);
            }
            #[cfg(not(target_os = "macos"))]
            let _ = (app, event);
        });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn suggests_only_the_last_path_segment() {
        assert_eq!(suggested_name("default.yaml"), "default.yaml");
        assert_eq!(suggested_name("../../etc/passwd"), "passwd");
        assert_eq!(suggested_name("C:\\Users\\me\\rules.yaml"), "rules.yaml");
        for empty in ["", "..", ".", "dir/", "  "] {
            assert_eq!(suggested_name(empty), "export.txt", "{empty:?}");
        }
    }
}
