//! The main window's own title bar (client-side decorations), Linux only.
//!
//! On Linux the window loses the window manager's frame (`set_decorations
//! (false)` at start, before the event loop shows it) and the page's two
//! header bars become the title bar: their empty space drags the window,
//! a double-click does what the desktop says, and the page draws the window
//! buttons (`ui/src/views/window-controls.ts`). Windows and macOS keep their
//! native frames, and so does Linux with "Use the system title bar" on
//! (Preferences, Appearance), which is applied live.
//!
//! The page's close button is the window's `close()`, which comes back here
//! as the same `CloseRequested` the window manager's close sends, so close
//! to tray and keep running in the background (`tray.rs`, `background.rs`,
//! `app.rs`'s window event) decide it exactly as they do for that one.
//!
//! The desktop's button layout and double-click action are read from the
//! XDG Settings portal (`org.freedesktop.portal.Settings`, namespace
//! `org.gnome.desktop.wm.preferences`), which answers inside the Flatpak as
//! outside it; with no portal, or no such key (most desktops but GNOME's),
//! the defaults in `frame_logic.rs` apply.
//!
//! The setting is kept in `window.json` in the app's config directory.

use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};

use serde::Serialize;
use tauri::{AppHandle, Manager, State};

use crate::frame_logic;

const MAIN_WINDOW: &str = "main";

pub struct WindowFrame {
    path: PathBuf,
    system_title_bar: AtomicBool,
}

impl WindowFrame {
    fn load(app: &AppHandle) -> Self {
        let path = app.path().app_config_dir().unwrap_or_else(|_| std::env::temp_dir()).join("window.json");
        let on = std::fs::read_to_string(&path).map(|t| frame_logic::parse_settings(&t)).unwrap_or(false);
        Self { path, system_title_bar: AtomicBool::new(on) }
    }

    fn csd(&self) -> bool {
        frame_logic::use_csd(LINUX, self.system_title_bar.load(Ordering::SeqCst))
    }

    fn save(&self) {
        if let Some(dir) = self.path.parent() {
            let _ = std::fs::create_dir_all(dir);
        }
        let _ = std::fs::write(&self.path, frame_logic::settings_text(self.system_title_bar.load(Ordering::SeqCst)));
    }
}

const LINUX: bool = cfg!(all(unix, not(target_os = "macos"), not(target_os = "android")));

/// Loads the setting and takes the frame off the main window when the app
/// draws its own. Called from `app.rs`'s setup, before the window is shown.
pub fn setup(app: &AppHandle) {
    let frame = WindowFrame::load(app);
    if frame.csd() {
        if let Some(w) = app.get_webview_window(MAIN_WINDOW) {
            let _ = w.set_decorations(false);
        }
    }
    app.manage(frame);
}

/// What the page reads: whether it draws the title bar, and whether the
/// setting exists here at all.
#[derive(Serialize)]
pub struct Status {
    /// The setting can be offered (Linux).
    available: bool,
    /// The page draws the title bar now.
    csd: bool,
    system_title_bar: bool,
}

fn status(frame: &WindowFrame) -> Status {
    Status { available: LINUX, csd: frame.csd(), system_title_bar: frame.system_title_bar.load(Ordering::SeqCst) }
}

#[tauri::command]
pub fn window_frame(frame: State<'_, WindowFrame>) -> Status {
    status(&frame)
}

/// "Use the system title bar": kept, and the frame put on or taken off now.
#[tauri::command]
pub fn window_frame_set(app: AppHandle, system_title_bar: bool, frame: State<'_, WindowFrame>) -> Result<Status, String> {
    if !LINUX {
        return Err("the title bar is the system's on this platform".into());
    }
    frame.system_title_bar.store(system_title_bar, Ordering::SeqCst);
    frame.save();
    if let Some(w) = app.get_webview_window(MAIN_WINDOW) {
        w.set_decorations(!frame.csd()).map_err(|e| e.to_string())?;
    }
    Ok(status(&frame))
}

/// The desktop's title-bar settings, for the buttons the page draws.
#[derive(Serialize)]
pub struct Desktop {
    /// GNOME's `button-layout`, e.g. `appmenu:close` (left of the colon
    /// at the left, right of it at the right).
    button_layout: String,
    /// GNOME's `action-double-click-titlebar`, e.g. `toggle-maximize`.
    double_click: String,
}

/// Off the main thread (`async`): the portal may have to be started first.
#[tauri::command(async)]
pub fn window_frame_desktop() -> Desktop {
    Desktop {
        button_layout: frame_logic::button_layout(portal::read("button-layout").as_deref()),
        double_click: frame_logic::double_click(portal::read("action-double-click-titlebar").as_deref()),
    }
}

#[cfg(all(unix, not(target_os = "macos"), not(target_os = "android")))]
mod portal {
    use zbus::blocking::Connection;
    use zbus::zvariant::{OwnedValue, Value};

    const DEST: &str = "org.freedesktop.portal.Desktop";
    const PATH: &str = "/org/freedesktop/portal/desktop";
    const IFACE: &str = "org.freedesktop.portal.Settings";
    const NAMESPACE: &str = "org.gnome.desktop.wm.preferences";

    /// One string key of the namespace: `ReadOne` (version 2 of the
    /// interface), else the older `Read`, whose answer is a variant in a
    /// variant.
    pub fn read(key: &str) -> Option<String> {
        let conn = Connection::session().ok()?;
        let ask = |method: &str| {
            conn.call_method(Some(DEST), PATH, Some(IFACE), method, &(NAMESPACE, key))
                .ok()
                .and_then(|m| m.body().deserialize::<OwnedValue>().ok())
        };
        let value = ask("ReadOne").or_else(|| ask("Read"))?;
        string_of(&value)
    }

    fn string_of(v: &Value<'_>) -> Option<String> {
        match v {
            Value::Str(s) => Some(s.as_str().to_owned()),
            Value::Value(inner) => string_of(inner),
            _ => None,
        }
    }
}

#[cfg(not(all(unix, not(target_os = "macos"), not(target_os = "android"))))]
mod portal {
    pub fn read(_key: &str) -> Option<String> {
        None
    }
}
