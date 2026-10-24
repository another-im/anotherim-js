//! Screenshot protection on the desktop (`screen_protect`, called by the
//! page, ui/src/state/screen-protect.ts): the windows' content protection,
//! which on macOS is `NSWindow.sharingType = .none` -- screenshots, screen
//! recordings and screen sharing show the windows empty. The Android app's
//! is FLAG_SECURE, through its shell (MainActivity.kt `setSecure`).
//!
//! Every window of the app follows it: the main window, the page windows
//! and the XML consoles, those made later too (`dress`).

use std::sync::atomic::{AtomicBool, Ordering};

use tauri::Manager;

static ON: AtomicBool = AtomicBool::new(false);

#[tauri::command]
pub fn screen_protect(app: tauri::AppHandle, on: bool) {
    ON.store(on, Ordering::Relaxed);
    for window in app.webview_windows().values() {
        let _ = window.set_content_protected(on);
    }
}

/// A window made after the switch: protected as the others are.
pub fn dress(window: &tauri::WebviewWindow) {
    if ON.load(Ordering::Relaxed) {
        let _ = window.set_content_protected(true);
    }
}
