//! The XML console's windows: the commands and the window events
//! (`console_windows.rs` keeps the plain-std half, which is tested alone).
//!
//! - `xml_console_window` (the main window, from the account menu): the
//!   account's console window, made, or focused when it is open already;
//! - `xml_console_attach` (the console window's page, once it is up): the
//!   channel the account's `account <XmlConsole>` frames go down from now
//!   on, and the console turned on;
//! - `xml_console_detach` (the page going): the console turned off.
//!
//! The window closing turns the console off as well ([`gone`]), and the main
//! window closing -- hidden to the background or quitting -- closes every
//! console window ([`close_all`]).

use tauri::ipc::Channel;
use tauri::{AppHandle, Manager, WebviewWindow};

use crate::console_windows::Consoles;
#[cfg(desktop)]
use crate::console_windows::console_path;

/// The console windows there are, and the channels their pages attached.
pub(crate) static CONSOLES: Consoles<Channel<String>> = Consoles::new();

/// The window's size when the page has none kept, and the bounds of one it
/// has.
#[cfg(desktop)]
const DEFAULT_SIZE: (f64, f64) = (900.0, 640.0);
#[cfg(desktop)]
const MIN_SIZE: (f64, f64) = (420.0, 300.0);
#[cfg(desktop)]
const MAX_SIZE: (f64, f64) = (4000.0, 3000.0);

/// Open the account's console window, or bring up the one that is open.
/// `title` is the page's, in its language; `width` and `height` the size the
/// window had last, which the page keeps.
#[tauri::command]
pub async fn xml_console_window(app: AppHandle, acc: String, title: String, width: Option<f64>, height: Option<f64>) -> Result<(), String> {
    #[cfg(mobile)]
    {
        let _ = (app, acc, title, width, height);
        Err("the XML console is a sheet here".to_owned())
    }
    #[cfg(desktop)]
    {
        let acc = acc.trim();
        if acc.is_empty() {
            return Err("no account".to_owned());
        }
        let (label, new) = CONSOLES.open(acc);
        if !new {
            if let Some(w) = app.get_webview_window(&label) {
                crate::app::bring_up(&w);
                return Ok(());
            }
            // Known but gone (closed as this was asked): made anew.
            CONSOLES.remove(&label);
            CONSOLES.open(acc);
        }
        let title: String = title.trim().chars().take(200).collect();
        let title = if title.is_empty() { format!("XML console — {acc}") } else { title };
        let fit = |v: Option<f64>, d: f64, lo: f64, hi: f64| v.filter(|v| v.is_finite()).map(|v| v.clamp(lo, hi)).unwrap_or(d);
        let w = fit(width, DEFAULT_SIZE.0, MIN_SIZE.0, MAX_SIZE.0);
        let h = fit(height, DEFAULT_SIZE.1, MIN_SIZE.1, MAX_SIZE.1);
        // Framed as the main window is (window_frame.rs): on Linux without
        // the window manager's frame, the page's own bar the title bar, so
        // it follows the app's theme rather than GTK's.
        let builder = tauri::WebviewWindowBuilder::new(&app, &label, tauri::WebviewUrl::App(console_path(acc).into()))
            .title(title)
            .inner_size(w, h)
            .min_inner_size(MIN_SIZE.0, MIN_SIZE.1)
            .resizable(true);
        match crate::window_frame::own_webview_data(crate::window_frame::dress_console(&app, builder)).build() {
            Ok(window) => {
                crate::screen_protect::dress(&window);
                #[cfg(all(unix, not(target_os = "macos"), not(target_os = "android")))]
                crate::app::no_native_menu(&window);
                // A finger on its title bar moves it, on its edges resizes it (Linux; forge #82).
                crate::window_frame::touch_window(&window);
                crate::window_frame::console_made(&window)
            }
            Err(err) => {
                CONSOLES.remove(&label);
                return Err(err.to_string());
            }
        }
        Ok(())
    }
}

/// The console window's page attaching: its account's console turned on,
/// and its events sent down `events` from now on instead of to the main
/// window. Answers `{acc, enabled, backlog}`: `backlog` is the elements the
/// backend kept in memory before the console was turned on (its
/// `xml_console_backlog` ring, oldest first), passed on as it came, `[]`
/// from a backend without one. Refused for any window the shell did not
/// make as a console window.
#[tauri::command]
pub async fn xml_console_attach(window: WebviewWindow, events: Channel<String>) -> Result<serde_json::Value, String> {
    let acc = CONSOLES.attach(window.label(), events).ok_or_else(|| "not an XML console window".to_owned())?;
    let args = serde_json::json!({ "acc": acc, "enabled": 1 }).to_string();
    let answer = tauri::async_runtime::spawn_blocking(move || crate::app::shell_request("account", "xml_console", &args))
        .await
        .map_err(|e| e.to_string())??;
    let enabled = answer.get("enabled").cloned().unwrap_or(serde_json::Value::from(1));
    let backlog = answer.get("backlog").filter(|b| b.is_array()).cloned().unwrap_or_else(|| serde_json::json!([]));
    Ok(serde_json::json!({ "acc": acc, "enabled": enabled, "backlog": backlog }))
}

/// The console window's page letting go (it is unloading): the console
/// turned off.
#[tauri::command]
pub async fn xml_console_detach(window: WebviewWindow) -> Result<(), String> {
    if let Some(acc) = CONSOLES.detach(window.label()) {
        turn_off(acc);
    }
    Ok(())
}

/// `account xml_console -enabled 0`, off the calling thread: nobody waits
/// for the answer. Not while the XML log (xml_log.rs, a build with the
/// `xml-log` feature) writes every console to its file.
fn turn_off(acc: String) {
    #[cfg(feature = "xml-log")]
    if crate::xml_log::active() {
        return;
    }
    std::thread::spawn(move || {
        let args = serde_json::json!({ "acc": acc, "enabled": 0 }).to_string();
        let _ = crate::app::shell_request("account", "xml_console", &args);
    });
}

/// A console window destroyed: forgotten, and its console turned off when
/// its page had turned it on.
pub(crate) fn gone(label: &str) {
    if let Some((acc, attached)) = CONSOLES.remove(label) {
        if attached {
            turn_off(acc);
        }
    }
}

/// Every console window closed as the app locks: a window of its own, the
/// lock screen does not cover it, and it would go on showing the traffic
/// (the 2026-10-13 review).
#[tauri::command]
pub async fn xml_console_close_all(app: AppHandle) {
    close_all(&app);
}

/// Every console window closed (the main window is going).
pub(crate) fn close_all(app: &AppHandle) {
    for label in CONSOLES.labels() {
        match app.get_webview_window(&label) {
            Some(w) => {
                let _ = w.close();
            }
            None => gone(&label),
        }
    }
}
