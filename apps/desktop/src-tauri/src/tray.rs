//! System tray: a disabled status line (`Insights · Updated 4m ago`), Show, Sync
//! Now, and Quit. With the tray, closing the window hides it, so the engine in
//! the WebView keeps syncing; Quit exits. The status text comes from the
//! WebView (`tray_set_status`), which owns the sync state.

use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{App, AppHandle, Emitter, Manager, Wry};

pub const TRAY_ID: &str = "main";
/// Emitted to the WebView when "Sync Now" is chosen.
pub const SYNC_NOW_EVENT: &str = "insights://sync-now";

pub struct TrayStatus(MenuItem<Wry>);

pub fn init(app: &App) -> tauri::Result<()> {
    let handle = app.handle();
    let status = MenuItem::with_id(handle, "status", "Insights · Set up", false, None::<&str>)?;
    let show = MenuItem::with_id(handle, "show", "Show Insights for GitLab", true, None::<&str>)?;
    let sync = MenuItem::with_id(handle, "sync", "Sync Now", true, None::<&str>)?;
    let quit = MenuItem::with_id(handle, "quit", "Quit", true, None::<&str>)?;
    let top = PredefinedMenuItem::separator(handle)?;
    let bottom = PredefinedMenuItem::separator(handle)?;
    let menu = Menu::with_items(handle, &[&status, &top, &show, &sync, &bottom, &quit])?;

    let mut builder = TrayIconBuilder::with_id(TRAY_ID)
        .tooltip("Insights for GitLab")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id.as_ref() {
            "show" => crate::show_main_window(app),
            "sync" => {
                let _ = app.emit(SYNC_NOW_EVENT, ());
            }
            "quit" => app.exit(0),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                crate::show_main_window(tray.app_handle());
            }
        });
    if let Some(icon) = app.default_window_icon() {
        builder = builder.icon(icon.clone());
    }
    builder.build(handle)?;
    app.manage(TrayStatus(status));
    Ok(())
}

pub fn set_status(app: &AppHandle, text: &str) -> Result<(), String> {
    if let Some(status) = app.try_state::<TrayStatus>() {
        status.0.set_text(text).map_err(|e| e.to_string())?;
    }
    if let Some(tray) = app.tray_by_id(TRAY_ID) {
        tray.set_tooltip(Some(text)).map_err(|e| e.to_string())?;
    }
    Ok(())
}
