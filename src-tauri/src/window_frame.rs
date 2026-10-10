//! The main window's title bar: the app's own on Linux (client-side
//! decorations), macOS's overlay title bar on macOS.
//!
//! On Linux the window loses the window manager's frame (`set_decorations
//! (false)` at start, before the event loop shows it) and the page's two
//! header bars become the title bar: their empty space drags the window,
//! a double-click does what the desktop says, and the page draws the window
//! buttons (`ui/src/views/window-controls.ts`).
//!
//! On macOS the main window is built here at start (`prepare` takes it out
//! of the config's start-up windows) with `TitleBarStyle::Overlay`, the
//! title hidden and the traffic lights placed to sit centred in the page's
//! header bars (`unified_title_bar`): the native buttons stay,
//! over the page, which leaves them room and makes its header bars' empty
//! space the title bar as on Linux, the double-click following the user's
//! "double-click a window's title bar to" (`defaults read -g`).
//!
//! Windows keeps its native frame, and so do Linux and macOS with "Use the
//! system title bar" on (Preferences, Appearance): applied live on Linux,
//! from the next start on macOS, where the overlay and the traffic lights'
//! place are given when the window is made and Tauri cannot take the
//! latter back.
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
    /// The window was made with macOS's overlay title bar (fixed at start).
    overlay: bool,
    /// The room the traffic lights take, measured once they were laid out
    /// (`unified_title_bar`); `None` without the overlay or where it could
    /// not be measured, and the page keeps its own.
    traffic_lights: Option<f64>,
}

impl WindowFrame {
    fn load(app: &AppHandle) -> Self {
        let path = app.path().app_config_dir().unwrap_or_else(|_| std::env::temp_dir()).join("window.json");
        let on = std::fs::read_to_string(&path).map(|t| frame_logic::parse_settings(&t)).unwrap_or(false);
        Self { path, system_title_bar: AtomicBool::new(on), overlay: frame_logic::use_overlay(MACOS, on), traffic_lights: None }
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
const MACOS: bool = cfg!(target_os = "macos");

/// Before the app is built (`app.rs`'s `run`): on macOS the main window is
/// not made from the config but by `setup`, which knows the setting.
pub fn prepare<R: tauri::Runtime>(context: &mut tauri::Context<R>) {
    if !MACOS {
        return;
    }
    for w in context.config_mut().app.windows.iter_mut().filter(|w| w.label == MAIN_WINDOW) {
        w.create = false;
    }
}

/// Loads the setting, then takes the frame off the main window when the app
/// draws its own (Linux), or makes the main window, with the overlay title
/// bar unless the setting is on (macOS). Called from `app.rs`'s setup,
/// before the window is shown and before anything else looks for it.
pub fn setup(app: &AppHandle) {
    let mut frame = WindowFrame::load(app);
    if MACOS {
        match build_main(app, frame.overlay) {
            Ok(inset) => frame.traffic_lights = inset,
            Err(e) => eprintln!("anotherim: the main window could not be made: {e}"),
        }
    }
    // Tauri has no window decorations on Android, where csd() is false.
    #[cfg(desktop)]
    if frame.csd() {
        if let Some(w) = app.get_webview_window(MAIN_WINDOW) {
            let _ = w.set_decorations(false);
        }
    }
    app.manage(frame);
}

/// The main window from its config, with macOS's overlay title bar when
/// asked: transparent and over the page, no title, the traffic lights where
/// they sit centred in the page's header bars. Without the overlay it is the
/// config's window as it stands (Tauri's visible title bar).
fn build_main(app: &AppHandle, overlay: bool) -> tauri::Result<Option<f64>> {
    let Some(mut config) = app.config().app.windows.iter().find(|w| w.label == MAIN_WINDOW).cloned() else {
        return Ok(None);
    };
    config.create = true;
    if overlay {
        config.title_bar_style = tauri::TitleBarStyle::Overlay;
        config.hidden_title = true;
    }
    let window = tauri::WebviewWindowBuilder::from_config(app, &config)?.build()?;
    #[cfg(target_os = "macos")]
    if overlay {
        return Ok(unified_title_bar(&window));
    }
    let _ = window;
    Ok(None)
}

/// The overlay's traffic lights, as macOS lays them out in a window with a
/// unified toolbar: an empty `NSToolbar` (no items, no separator, the title
/// hidden) makes the title bar the page's 52px header bars' height, and
/// macOS itself puts the buttons in its middle and 20-odd px in, on every
/// layout, so nothing moves while the window is resized or dragged. (Tauri's
/// `trafficLightPosition` is applied by tao and wry from a view's
/// `drawRect:`, which macOS 27 no longer calls for them, and moving the
/// buttons after macOS has laid them out made them jump; the user,
/// 2026-10-10: "while resizing/moving it goes up and down right and left".)
///
/// Answers the room the page's leftmost header bar leaves them: up to the
/// zoom button's right edge, measured, and some air
/// (`frame_logic::traffic_lights_inset`), since the buttons' size and
/// spacing are the system's and differ between macOS versions.
#[cfg(target_os = "macos")]
fn unified_title_bar(window: &tauri::WebviewWindow) -> Option<f64> {
    use objc2::MainThreadMarker;
    use objc2_app_kit::{NSTitlebarSeparatorStyle, NSToolbar, NSView, NSWindow, NSWindowButton, NSWindowToolbarStyle};
    use objc2_foundation::NSString;

    // `setup` runs on the main thread, before the event loop shows the window.
    let mtm = MainThreadMarker::new()?;
    let ptr = window.ns_window().ok()?;
    // SAFETY: Tauri's NSWindow for this window, alive while `window` is.
    let ns: &NSWindow = unsafe { &*(ptr as *const NSWindow) };
    let toolbar = NSToolbar::initWithIdentifier(mtm.alloc(), &NSString::from_str("anotherim.main"));
    ns.setToolbar(Some(&toolbar));
    ns.setToolbarStyle(NSWindowToolbarStyle::Unified);
    ns.setTitlebarSeparatorStyle(NSTitlebarSeparatorStyle::None);
    let zoom = ns.standardWindowButton(NSWindowButton::ZoomButton)?;
    // SAFETY: view hierarchy reads and a layout pass, on the main thread.
    unsafe {
        if let Some(frame) = ns.contentView().and_then(|v| v.superview()) {
            frame.layoutSubtreeIfNeeded();
        }
    }
    let r = zoom.convertRect_toView(NSView::bounds(&zoom), None);
    Some(frame_logic::traffic_lights_inset(r.origin.x + r.size.width))
}

/// What the page reads: whether it draws the title bar or lies under the
/// overlay, and whether the setting exists here at all.
#[derive(Serialize)]
pub struct Status {
    /// The setting can be offered (Linux, macOS).
    available: bool,
    /// `linux`, `macos`, or empty elsewhere: the setting's wording.
    platform: &'static str,
    /// The page draws the title bar now (Linux).
    csd: bool,
    /// The window has macOS's overlay title bar (from the start on).
    overlay: bool,
    /// The room the overlay's traffic lights take at the window's left, in
    /// CSS px; absent when not known.
    #[serde(skip_serializing_if = "Option::is_none")]
    traffic_lights_inset: Option<f64>,
    /// The setting as kept (on macOS it is the next start's).
    system_title_bar: bool,
}

fn status(frame: &WindowFrame) -> Status {
    Status {
        available: LINUX || MACOS,
        platform: if LINUX {
            "linux"
        } else if MACOS {
            "macos"
        } else {
            ""
        },
        csd: frame.csd(),
        overlay: frame.overlay,
        traffic_lights_inset: frame.traffic_lights,
        system_title_bar: frame.system_title_bar.load(Ordering::SeqCst),
    }
}

#[tauri::command]
pub fn window_frame(frame: State<'_, WindowFrame>) -> Status {
    status(&frame)
}

/// "Use the system title bar": kept, and the frame put on or taken off now
/// (Linux), or from the next start (macOS).
#[tauri::command]
pub fn window_frame_set(app: AppHandle, system_title_bar: bool, frame: State<'_, WindowFrame>) -> Result<Status, String> {
    if !LINUX && !MACOS {
        return Err("the title bar is the system's on this platform".into());
    }
    frame.system_title_bar.store(system_title_bar, Ordering::SeqCst);
    frame.save();
    if MACOS {
        return Ok(status(&frame));
    }
    #[cfg(mobile)]
    let _ = app;
    #[cfg(desktop)]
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
    /// GNOME's `action-double-click-titlebar`, e.g. `toggle-maximize`; on
    /// macOS the same words for "double-click a window's title bar to".
    double_click: String,
}

/// Off the main thread (`async`): the portal may have to be started first,
/// and on macOS `defaults` is a process.
#[tauri::command(async)]
pub fn window_frame_desktop() -> Desktop {
    if MACOS {
        return Desktop {
            button_layout: frame_logic::DEFAULT_BUTTON_LAYOUT.to_owned(),
            double_click: frame_logic::mac_double_click(
                global_default("AppleActionOnDoubleClick").as_deref(),
                global_default("AppleMiniaturizeOnDoubleClick").as_deref(),
            ),
        };
    }
    Desktop {
        button_layout: frame_logic::button_layout(portal::read("button-layout").as_deref()),
        double_click: frame_logic::double_click(portal::read("action-double-click-titlebar").as_deref()),
    }
}

/// One key of macOS's global defaults (`defaults read -g <key>`), as printed;
/// none when it is not set (`defaults` then fails) or not on macOS.
fn global_default(key: &str) -> Option<String> {
    if !MACOS {
        return None;
    }
    let out = std::process::Command::new("/usr/bin/defaults").args(["read", "-g", key]).output().ok()?;
    out.status.success().then(|| String::from_utf8_lossy(&out.stdout).into_owned())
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
