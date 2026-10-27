//! The page windows beside the main one: `window_open` and their window
//! events (`page_windows.rs` keeps the plain-std half, which is tested
//! alone).
//!
//! - `window_open` (the account menu's More › New window, an account's
//!   "Open in new window"): another page window, `main-N`, on the account
//!   named. Its page is the app's own, told by its address that it is
//!   window N and which account to put in front (`ui/src/state/windows.ts`);
//!   the backend it talks to is the one already running, unlocked, so it
//!   boots straight to the chats.
//! - the close of a page window ([`on_close_requested`]): the others stay;
//!   the main window, with another shown, is hidden rather than closed (its
//!   page keeps the notices, the tray and the push); the last one shown
//!   follows the tray's rule (`tray.rs`).
//! - the focus ([`on_focus`]): kept for a second launch, which brings up the
//!   window used last, and told to the main window's page, whose notices
//!   stay down while any of the app's windows is in front.
//!
//! The desktop's alone: Android runs one activity, and a browser opens a tab.

use tauri::{AppHandle, Emitter, Manager};

use crate::page_windows::{self, CloseStep, Recent};

/// The page windows by when they last had the focus.
pub(crate) static RECENT: Recent = Recent::new();

/// Told to the main window's page when another page window gains or loses
/// the focus: `{label, focused}`.
const FOCUS_EVENT: &str = "page-window://focus";

/// Shared with the call windows (call_window.rs), whose pages take a
/// block of request tokens from the same numbers.
#[cfg(desktop)]
pub(crate) static NUMBERS: page_windows::Numbers = page_windows::Numbers::new();

/// Open another page window on `acc` (the account in front when empty).
/// Answers the new window's label.
#[tauri::command]
pub async fn window_open(app: AppHandle, acc: String) -> Result<String, String> {
    #[cfg(mobile)]
    {
        let _ = (app, acc);
        Err("one window here".to_owned())
    }
    #[cfg(desktop)]
    {
        let n = NUMBERS.next();
        let label = page_windows::label_for(n);
        let main = app.config().app.windows.iter().find(|w| w.label == page_windows::MAIN).cloned();
        let (title, w, h) = main.as_ref().map_or(("another.im".to_owned(), 1100.0, 720.0), |c| (c.title.clone(), c.width, c.height));
        let (min_w, min_h) = main.as_ref().map_or((360.0, 480.0), |c| (c.min_width.unwrap_or(360.0), c.min_height.unwrap_or(480.0)));
        // The system's title bar, whatever the main window draws: the frame
        // the page draws on Linux and the overlay on macOS are the main
        // window's (window_frame.rs), and `window_frame` says so to this one.
        let builder = tauri::WebviewWindowBuilder::new(&app, &label, tauri::WebviewUrl::App(page_windows::page_path(n, acc.trim()).into()))
            .title(crate::profile::title(&title))
            .inner_size(w, h)
            .min_inner_size(min_w, min_h)
            .resizable(true);
        // Dropped files as the main window takes them: the shell's on Linux,
        // the page's elsewhere (files.rs, `NATIVE_DROPS`).
        let builder = if crate::files::NATIVE_DROPS { builder } else { builder.disable_drag_drop_handler() };
        let window = builder.build().map_err(|e| e.to_string())?;
        crate::screen_protect::dress(&window);
        crate::app::page_window_made(&window);
        RECENT.touch(&label);
        Ok(label)
    }
}

/// Whether another page window than `label` is shown.
fn others_shown(app: &AppHandle, label: &str) -> usize {
    app.webview_windows()
        .iter()
        .filter(|(l, w)| l.as_str() != label && page_windows::is_page(l) && w.is_visible().unwrap_or(false))
        .count()
}

/// A page window's close asked for. Returns whether the window's own close
/// is to be prevented.
pub(crate) fn on_close_requested(window: &tauri::Window) -> bool {
    let app = window.app_handle();
    let label = window.label();
    match page_windows::on_close(label, others_shown(app, label)) {
        CloseStep::Close => false,
        CloseStep::HideMain => {
            let _ = window.hide();
            crate::tray::refresh_as(app, false);
            true
        }
        CloseStep::TrayRule { close_it: false } => {
            // The main window, last shown: as it always closed (the tray's
            // close says the Show / Hide item's word itself).
            crate::console_window::close_all(app);
            app.get_webview_window(label).is_some_and(|w| crate::tray::on_close_requested(app, &w))
        }
        CloseStep::TrayRule { close_it: true } => {
            // A window beside a hidden main one, last shown: it closes, and
            // the app quits or stays in the tray as the main window would.
            if !crate::tray::last_window_closed(app) {
                crate::console_window::close_all(app);
            }
            false
        }
    }
}

/// A page window gained or lost the focus.
pub(crate) fn on_focus(window: &tauri::Window, focused: bool) {
    let label = window.label();
    if focused {
        RECENT.touch(label);
    }
    if label != page_windows::MAIN {
        let _ = window.app_handle().emit_to(page_windows::MAIN, FOCUS_EVENT, serde_json::json!({ "label": label, "focused": focused }));
    }
}

/// A page window is gone.
pub(crate) fn gone(label: &str) {
    RECENT.forget(label);
}

/// The page window a second launch brings up: the one used last that is
/// still shown, else the main window.
pub(crate) fn latest(app: &AppHandle) -> Option<tauri::WebviewWindow> {
    let label = RECENT.latest(|l| app.get_webview_window(l).is_some_and(|w| w.is_visible().unwrap_or(false)));
    app.get_webview_window(&label).or_else(|| app.get_webview_window(page_windows::MAIN))
}
