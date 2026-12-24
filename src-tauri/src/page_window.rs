//! The page windows beside the main one: `window_open` and their window
//! events (`page_windows.rs` keeps the plain-std half, which is tested
//! alone).
//!
//! - `window_open` (a window record undocked, state/undocked.ts; New
//!   window): another page window, `main-N`, on the account named, showing
//!   the window record named (`view`). Its page is the app's own, told by its address that it is
//!   window N and which account to put in front (`ui/src/state/windows.ts`);
//!   the backend it talks to is the one already running, unlocked, so it
//!   boots straight to the chats. It is dressed as the main window is
//!   (window_frame.rs `dress_page`): the page's own title bar on Linux,
//!   the overlay on macOS, the native frame on Windows.
//! - the close of a page window ([`on_close_requested`]): the others stay;
//!   the main window, with another shown, is hidden rather than closed (its
//!   page keeps the notices, the tray and the push); the last one shown
//!   follows the tray's rule (`tray.rs`) -- once no call has a window of
//!   its own any more: under a call window the main window hides, a window
//!   beside it closes, and the rule runs as the last call window goes
//!   ([`call_window_gone`]).
//!   Before all that, with Settings, a sheet, a dialog or a menu open over
//!   the page, the system's close puts away the top one, as Esc does
//!   ([`put_away_first`]); the next close is for the next.
//! - the focus ([`on_focus`]): kept for a second launch, which brings up the
//!   window used last, and told to the main window's page, whose notices
//!   stay down while any of the app's windows is in front.
//!
//! The desktop's alone: Android runs one activity, and a browser opens a tab.

use std::sync::atomic::{AtomicBool, Ordering};

use tauri::{AppHandle, Emitter, Manager};

use crate::call_windows;
use crate::page_windows::{self, CloseStep, Recent};

/// A close of the last page window took `AfterCall`: the tray's rule waits
/// for the last call window to go.
static AFTER_CALL: AtomicBool = AtomicBool::new(false);

/// The page windows by when they last had the focus.
pub(crate) static RECENT: Recent = Recent::new();

/// Told to the main window's page when another page window gains or loses
/// the focus: `{label, focused}`.
const FOCUS_EVENT: &str = "page-window://focus";

/// Told to the main window's page when another page window is gone:
/// `{label}` (an undocked window closed goes back to the dock, state/undocked.ts).
const GONE_EVENT: &str = "page-window://gone";

/// What is open over each page (page_windows.rs `Layers`).
static LAYERS: page_windows::Layers = page_windows::Layers::new();

/// Asks a page window's page to put away what is open on top of it:
/// `{label}`, whose page alone does (every page hears it).
const PUT_AWAY_EVENT: &str = "page-window://put-away";

/// How long the page has to answer before the window closes after all.
const ANSWER_WITHIN: std::time::Duration = std::time::Duration::from_secs(1);

/// What a page window's page says of its close (ui/src/state/window-close.ts).
#[derive(serde::Deserialize, Clone, Copy, Debug)]
#[serde(rename_all = "kebab-case")]
pub enum CloseWord {
    /// Something is open over the page now.
    Open,
    /// Nothing is.
    Clear,
    /// Asked: the top one is put away.
    PutAway,
    /// Asked: there was nothing to put away.
    Nothing,
    /// The window's own close button in the frame the page draws, or Ctrl+Q
    /// in a window beside the main one: the window, whatever is open.
    Window,
}

#[tauri::command]
pub fn window_close(window: tauri::WebviewWindow, word: CloseWord) -> Result<(), String> {
    let label = window.label();
    if !page_windows::is_page(label) {
        return Err("not a page window".into());
    }
    match word {
        CloseWord::Open | CloseWord::Clear => LAYERS.open(label, matches!(word, CloseWord::Open)),
        CloseWord::PutAway | CloseWord::Nothing => {
            if LAYERS.answered(label, matches!(word, CloseWord::PutAway)) {
                return window.close().map_err(|e| e.to_string());
            }
        }
        CloseWord::Window => {
            LAYERS.window(label);
            return window.close().map_err(|e| e.to_string());
        }
    }
    Ok(())
}

/// A page window's close asked for by the system: whether it goes to what is
/// open over the page, the window then staying. The app's own quits never
/// come here, and a session that is ending closes the window at once.
pub(crate) fn put_away_first(window: &tauri::Window) -> bool {
    let page_windows::CloseTo::Page(n) = LAYERS.close(window.label()) else { return false };
    let (app, label) = (window.app_handle().clone(), window.label().to_owned());
    let asked = std::thread::Builder::new().name("window-close".into()).spawn(move || {
        if !session_ending() {
            let _ = app.emit_to(tauri::EventTarget::webview_window(&label), PUT_AWAY_EVENT, serde_json::json!({ "label": label }));
            std::thread::sleep(ANSWER_WITHIN);
        }
        if LAYERS.overdue(&label, n) {
            if let Some(w) = app.get_webview_window(&label) {
                let _ = w.close();
            }
        }
    });
    asked.is_ok()
}

/// Whether KDE is logging out: KWin then asks every window to close and holds
/// the logout for one that stays. The other desktops end the app with a
/// signal (quit_signal.rs), Windows and macOS with messages of their own.
#[cfg(all(unix, not(target_os = "macos"), not(target_os = "android")))]
fn session_ending() -> bool {
    const KSMSERVER: &str = "org.kde.ksmserver";
    const BUS: &str = "org.freedesktop.DBus";
    let within = std::time::Duration::from_millis(300);
    let Ok(conn) = crate::bus::session() else { return false };
    let yes = |m: Result<zbus::Message, String>| m.ok().and_then(|m| m.body().deserialize::<bool>().ok()).unwrap_or(false);
    // Never started by the question.
    yes(crate::bus::call_within(&conn, BUS, "/org/freedesktop/DBus", BUS, "NameHasOwner", &(KSMSERVER,), within))
        && yes(crate::bus::call_within(&conn, KSMSERVER, "/KSMServer", "org.kde.KSMServerInterface", "isShuttingDown", &(), within))
}

#[cfg(not(all(unix, not(target_os = "macos"), not(target_os = "android"))))]
fn session_ending() -> bool {
    false
}

/// Shared with the call windows (call_window.rs), whose pages take a
/// block of request tokens from the same numbers.
#[cfg(desktop)]
pub(crate) static NUMBERS: page_windows::Numbers = page_windows::Numbers::new();

/// Open another page window on `acc` (the account in front when empty).
/// Answers the new window's label.
#[tauri::command]
pub async fn window_open(app: AppHandle, acc: String, view: Option<String>) -> Result<String, String> {
    #[cfg(mobile)]
    {
        let _ = (app, acc, view);
        Err("one window here".to_owned())
    }
    #[cfg(desktop)]
    {
        let n = NUMBERS.next();
        let label = page_windows::label_for(n);
        let main = app.config().app.windows.iter().find(|w| w.label == page_windows::MAIN).cloned();
        let (title, w, h) = main.as_ref().map_or(("another.im".to_owned(), 1100.0, 720.0), |c| (c.title.clone(), c.width, c.height));
        let (min_w, min_h) = main.as_ref().map_or((360.0, 480.0), |c| (c.min_width.unwrap_or(360.0), c.min_height.unwrap_or(480.0)));
        // Dressed as the main window is (window_frame.rs `dress_page`): the
        // page's own title bar and frame on Linux, the overlay on macOS,
        // and `window_frame` says so to this one as to the main window.
        let builder = tauri::WebviewWindowBuilder::new(&app, &label, tauri::WebviewUrl::App(page_windows::page_path(n, acc.trim(), view.as_deref().unwrap_or("").trim()).into()))
            .title(crate::profile::title(&title))
            .inner_size(w, h)
            .min_inner_size(min_w, min_h)
            .resizable(true);
        // Dropped files as the main window takes them: the shell's on Linux,
        // the page's elsewhere (files.rs, `NATIVE_DROPS`).
        let builder = if crate::files::NATIVE_DROPS { builder } else { builder.disable_drag_drop_handler() };
        let (builder, show) = crate::window_frame::dress_page(&app, builder);
        let window = crate::window_frame::own_webview_data(builder).build().map_err(|e| e.to_string())?;
        crate::window_frame::page_made(&window, show);
        crate::screen_protect::dress(&window);
        crate::app::page_window_made(&window);
        RECENT.touch(&label);
        Ok(label)
    }
}

/// How many other windows than `label` that `kind` takes are shown.
fn shown_besides(app: &AppHandle, label: &str, kind: fn(&str) -> bool) -> usize {
    app.webview_windows()
        .iter()
        .filter(|(l, w)| l.as_str() != label && kind(l) && w.is_visible().unwrap_or(false))
        .count()
}

/// A page window's close asked for. Returns whether the window's own close
/// is to be prevented.
pub(crate) fn on_close_requested(window: &tauri::Window) -> bool {
    let app = window.app_handle();
    let label = window.label();
    let pages = shown_besides(app, label, page_windows::is_page);
    let calls = shown_besides(app, label, call_windows::is_call_label);
    match page_windows::on_close(label, pages, calls) {
        CloseStep::Close => false,
        CloseStep::HideMain => {
            let _ = window.hide();
            crate::tray::refresh_as(app, false);
            true
        }
        CloseStep::AfterCall { close_it } => {
            // A call has its own window: the chats go out of sight, the
            // call goes on, and the tray's rule waits for its window.
            AFTER_CALL.store(true, Ordering::SeqCst);
            if close_it {
                return false;
            }
            let _ = window.hide();
            crate::tray::refresh_as(app, false);
            true
        }
        CloseStep::TrayRule { close_it: false } => {
            // The main window, last shown: as it always closed (the tray's
            // close says the Show / Hide item's word itself).
            crate::console_window::close_all(app);
            crate::apphost::close_all(app);
            app.get_webview_window(label).is_some_and(|w| crate::tray::on_close_requested(app, &w))
        }
        CloseStep::TrayRule { close_it: true } => {
            // A window beside a hidden main one, last shown: it closes, and
            // the app quits or stays in the tray as the main window would.
            let quits = crate::tray::last_window_closed(app);
            if !quits {
                crate::console_window::close_all(app);
                crate::apphost::close_all(app);
            }
            // Quitting: left up, so its page can still write its drafts.
            quits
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
pub(crate) fn gone(app: &AppHandle, label: &str) {
    RECENT.forget(label);
    LAYERS.forget(label);
    if label != page_windows::MAIN && page_windows::is_page(label) {
        let _ = app.emit_to(page_windows::MAIN, GONE_EVENT, serde_json::json!({ "label": label }));
    }
    if let Some(frame) = app.try_state::<crate::window_frame::WindowFrame>() {
        frame.forget(label);
    }
}

/// A call window (`label`) is gone: the tray's rule a close of the last
/// page window left waiting runs now, unless a page window is shown again
/// or another call still has its window.
pub(crate) fn call_window_gone(app: &AppHandle, label: &str) {
    if !AFTER_CALL.load(Ordering::SeqCst) {
        return;
    }
    let pages = shown_besides(app, label, page_windows::is_page);
    let calls = shown_besides(app, label, call_windows::is_call_label);
    if pages > 0 {
        // Brought back meanwhile (the tray, a notice): nothing waits any more.
        AFTER_CALL.store(false, Ordering::SeqCst);
        return;
    }
    if !page_windows::after_call_window(true, pages, calls) {
        return;
    }
    AFTER_CALL.store(false, Ordering::SeqCst);
    if !crate::tray::last_window_closed(app) {
        crate::console_window::close_all(app);
        crate::apphost::close_all(app);
    }
}

/// The page window a second launch brings up: the one used last that is
/// still shown, else the main window.
pub(crate) fn latest(app: &AppHandle) -> Option<tauri::WebviewWindow> {
    let label = RECENT.latest(|l| app.get_webview_window(l).is_some_and(|w| w.is_visible().unwrap_or(false)));
    app.get_webview_window(&label).or_else(|| app.get_webview_window(page_windows::MAIN))
}
