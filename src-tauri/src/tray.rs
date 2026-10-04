//! The system tray (desktop only; `tray_logic.rs` holds the decisions and
//! the icon's pixels, tested alone under `make test-shell`).
//!
//! - The icon is the app's monochrome glyph (`icons/tray-template.png`),
//!   with a small red dot while the page reports anything unread
//!   (`tray_unread`; no digits, the count is the launcher's and the title's):
//!   a template the menu bar draws in its own colour on macOS, white on
//!   Linux, and the taskbar's colour on Windows -- no tile behind it.
//! - The menu: Show / Hide window, a Status submenu (Online, Away, Do not
//!   disturb, Offline -- handed to the page as `tray://status`, which sets
//!   every account's presence or disconnects them), Quit. A left click
//!   toggles the window on Windows; on macOS it opens the menu, as there;
//!   Linux's StatusNotifierItem hosts open the menu on any click.
//! - "Close to tray" (the page's Preferences, `tray_set`): closing the main
//!   window hides it and the app runs on, only while a tray host shows the
//!   icon. On Linux that is a StatusNotifierWatcher on the session bus --
//!   GNOME without the AppIndicator extension has none, and hiding the
//!   window there would strand the app; the page offers the setting only
//!   while one is there (`tray://host`), and the window comes back if the
//!   host goes while it is hidden.
//! - Quit (the menu, or the page's Ctrl+Q through `app_quit`) closes the XML
//!   console windows and exits; `RunEvent::Exit` stops the backend.
//!
//! The menu's words are the page's (`tray_labels`), so they are in the
//! seven catalogues; English until the page has said them.

use std::path::PathBuf;
use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, Ordering};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, State};

#[cfg_attr(mobile, allow(unused_imports))]
use crate::tray_logic::{self, Badge, Labels, MenuAction, Paint, Toggle};

/// The page's window.
const MAIN_WINDOW: &str = "main";

/// A tray host appearing or going: `{available}`, to the main window.
#[cfg(desktop)]
const HOST_EVENT: &str = "tray://host";
/// A status picked in the tray's submenu: `{show}`, to the main window.
#[cfg(desktop)]
const STATUS_EVENT: &str = "tray://status";

#[derive(Default, Serialize, Deserialize)]
struct Settings {
    #[serde(default)]
    close_to_tray: bool,
}

/// The tray's state, managed by the app.
pub struct Tray {
    path: PathBuf,
    close_to_tray: AtomicBool,
    /// Something shows tray icons (always true off Linux once built).
    host: AtomicBool,
    #[cfg(desktop)]
    built: Mutex<Option<Built>>,
}

#[cfg(desktop)]
struct Built {
    icon: tauri::tray::TrayIcon,
    toggle: tauri::menu::MenuItem<tauri::Wry>,
    status: tauri::menu::Submenu<tauri::Wry>,
    statuses: Vec<tauri::menu::MenuItem<tauri::Wry>>,
    quit: tauri::menu::MenuItem<tauri::Wry>,
    labels: Labels,
    /// The icon without a badge, `ICON_SIZE` square RGBA.
    base: Vec<u8>,
    paint: Paint,
    badge: Badge,
}

impl Tray {
    fn load(app: &AppHandle) -> Self {
        let path = app.path().app_config_dir().unwrap_or_else(|_| std::env::temp_dir()).join("tray.json");
        let settings: Settings = std::fs::read(&path).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default();
        Self {
            path,
            close_to_tray: AtomicBool::new(settings.close_to_tray),
            host: AtomicBool::new(false),
            #[cfg(desktop)]
            built: Mutex::new(None),
        }
    }

    fn save(&self) {
        if let Some(dir) = self.path.parent() {
            let _ = std::fs::create_dir_all(dir);
        }
        let s = Settings { close_to_tray: self.close_to_tray.load(Ordering::SeqCst) };
        if let Ok(text) = serde_json::to_vec_pretty(&s) {
            let _ = std::fs::write(&self.path, text);
        }
    }

    /// Whether a tray shows the icon now.
    fn shown(&self) -> bool {
        #[cfg(desktop)]
        let built = self.built.lock().map(|b| b.is_some()).unwrap_or(false);
        #[cfg(mobile)]
        let built = false;
        tray_logic::tray_shown(built, self.host.load(Ordering::SeqCst))
    }

    fn status(&self) -> Status {
        Status { available: self.shown(), close_to_tray: self.close_to_tray.load(Ordering::SeqCst) }
    }
}

/// What the page reads: whether the tray is there to offer "Close to tray",
/// and the setting.
#[derive(Serialize)]
pub struct Status {
    available: bool,
    close_to_tray: bool,
}

#[tauri::command]
pub fn tray_status(tray: State<'_, Tray>) -> Status {
    tray.status()
}

#[tauri::command]
pub fn tray_set(close_to_tray: bool, tray: State<'_, Tray>) -> Status {
    tray.close_to_tray.store(close_to_tray, Ordering::SeqCst);
    tray.save();
    tray.status()
}

/// The page's unread total: the icon's badge swapped when its variant changes.
#[tauri::command]
pub fn tray_unread(count: u32, tray: State<'_, Tray>) {
    #[cfg(desktop)]
    {
        let size = tray_logic::ICON_SIZE;
        // Drawn under the lock, set after it: the icon's setter runs on the
        // main thread and waits for it.
        let (icon, px) = {
            let Ok(mut built) = tray.built.lock() else { return };
            let Some(b) = built.as_mut() else { return };
            let badge = tray_logic::badge_for(count);
            if badge == b.badge {
                return;
            }
            b.badge = badge;
            (b.icon.clone(), tray_logic::compose(&b.base, size, badge, b.paint))
        };
        #[cfg(target_os = "macos")]
        let _ = icon.set_icon_with_as_template(Some(tauri::image::Image::new_owned(px, size, size)), true);
        #[cfg(not(target_os = "macos"))]
        let _ = icon.set_icon(Some(tauri::image::Image::new_owned(px, size, size)));
    }
    #[cfg(mobile)]
    let _ = (count, tray);
}

/// The menu's words in the page's language.
#[derive(Deserialize, Default)]
pub struct LabelsIn {
    show: Option<String>,
    hide: Option<String>,
    status: Option<String>,
    online: Option<String>,
    away: Option<String>,
    dnd: Option<String>,
    offline: Option<String>,
    quit: Option<String>,
}

#[tauri::command]
pub fn tray_labels(app: AppHandle, labels: LabelsIn, tray: State<'_, Tray>) {
    #[cfg(desktop)]
    {
        let (l, status, statuses, quit) = {
            let Ok(mut built) = tray.built.lock() else { return };
            let Some(b) = built.as_mut() else { return };
            let l = &b.labels;
            let pick = tray_logic::label_or;
            b.labels = Labels {
                show: pick(labels.show.as_deref(), &l.show),
                hide: pick(labels.hide.as_deref(), &l.hide),
                status: pick(labels.status.as_deref(), &l.status),
                online: pick(labels.online.as_deref(), &l.online),
                away: pick(labels.away.as_deref(), &l.away),
                dnd: pick(labels.dnd.as_deref(), &l.dnd),
                offline: pick(labels.offline.as_deref(), &l.offline),
                quit: pick(labels.quit.as_deref(), &l.quit),
            };
            (b.labels.clone(), b.status.clone(), b.statuses.clone(), b.quit.clone())
        };
        let _ = status.set_text(tray_logic::menu_text(&l.status));
        for (item, word) in statuses.iter().zip([&l.online, &l.away, &l.dnd, &l.offline]) {
            let _ = item.set_text(tray_logic::menu_text(word));
        }
        let _ = quit.set_text(tray_logic::menu_text(&l.quit));
        refresh(&app);
    }
    #[cfg(mobile)]
    let _ = (app, labels, tray);
}

/// Quit: the page's Ctrl+Q, the tray's Quit. The console windows close and
/// the app exits; `RunEvent::Exit` stops the backend (`app.rs`).
#[tauri::command]
pub fn app_quit(app: AppHandle) {
    quit(&app);
}

fn quit(app: &AppHandle) {
    #[cfg(desktop)]
    crate::console_window::close_all(app);
    app.exit(0);
}

/// Make the tray, and on Linux start watching for a tray host. Called from
/// the app's setup, on the main thread.
pub fn setup(app: &AppHandle) {
    app.manage(Tray::load(app));
    #[cfg(desktop)]
    {
        let built = build(app);
        let ok = built.is_some();
        if let Ok(mut slot) = app.state::<Tray>().built.lock() {
            *slot = built;
        }
        if ok {
            watch_host(app.clone());
        }
    }
}

/// The main window's close: hidden to the tray when the setting is on and a
/// tray shows the icon. Returns whether the close was taken over.
pub fn on_close_requested(app: &AppHandle, window: &tauri::WebviewWindow) -> bool {
    #[cfg(desktop)]
    {
        let tray = app.state::<Tray>();
        if tray_logic::close_action(tray.close_to_tray.load(Ordering::SeqCst), tray.shown()) != tray_logic::CloseAction::HideToTray {
            return false;
        }
        let _ = window.hide();
        refresh(app);
        true
    }
    #[cfg(mobile)]
    {
        let _ = (app, window);
        false
    }
}

/// The Show / Hide item's word, read off the main window. Called after the
/// shell shows or hides it and on the window's focus changing, which a
/// notice's click, a second launch and a minimise all bring.
pub fn refresh(app: &AppHandle) {
    #[cfg(desktop)]
    {
        let Some(w) = app.get_webview_window(MAIN_WINDOW) else { return };
        let visible = w.is_visible().unwrap_or(false);
        let minimized = w.is_minimized().unwrap_or(false);
        let Some(tray) = app.try_state::<Tray>() else { return };
        let (item, word) = {
            let Ok(built) = tray.built.lock() else { return };
            let Some(b) = built.as_ref() else { return };
            (b.toggle.clone(), tray_logic::menu_text(tray_logic::toggle_label(&b.labels, visible, minimized)))
        };
        let _ = item.set_text(word);
    }
    #[cfg(mobile)]
    let _ = app;
}

#[cfg(desktop)]
fn show_main(app: &AppHandle) {
    if let Some(w) = app.get_webview_window(MAIN_WINDOW) {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
    }
    refresh(app);
}

#[cfg(desktop)]
fn toggle(app: &AppHandle) {
    let Some(w) = app.get_webview_window(MAIN_WINDOW) else { return };
    let visible = w.is_visible().unwrap_or(false);
    let minimized = w.is_minimized().unwrap_or(false);
    match tray_logic::toggle_action(visible, minimized) {
        Toggle::Show => show_main(app),
        Toggle::Hide => {
            // As the main window's close does: its console windows go with it.
            crate::console_window::close_all(app);
            let _ = w.hide();
            refresh(app);
        }
    }
}

/// The base picture and how its badge is painted: the monochrome glyph
/// (`icons/tray-template.png`) on every platform, as the panels' own icons
/// are -- macOS's menu bar colours the template itself, elsewhere it is
/// tinted for the panel (`tray_logic::glyph_colour`). The app's colour icon
/// on its blue tile looked pasted onto GNOME's top bar.
#[cfg(desktop)]
fn base_icon(app: &AppHandle) -> Option<(Vec<u8>, Paint)> {
    let _ = app;
    let size = tray_logic::ICON_SIZE;
    let img = tauri::image::Image::from_bytes(include_bytes!("../icons/tray-template.png")).ok()?;
    #[cfg_attr(target_os = "macos", allow(unused_mut))]
    let mut px = tray_logic::downscale(img.rgba(), img.width(), img.height(), size);
    #[cfg(target_os = "macos")]
    return Some((px, Paint::Template));
    #[cfg(not(target_os = "macos"))]
    {
        tray_logic::tint(&mut px, tray_logic::glyph_colour(light_panel()));
        Some((px, Paint::Colour))
    }
}

/// Whether the panel the icon sits on is light. Windows says so for its
/// taskbar (`SystemUsesLightTheme`, apart from the apps' own setting); a
/// Linux panel is taken as dark, as GNOME's always is.
#[cfg(all(desktop, not(target_os = "macos")))]
fn light_panel() -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        let out = std::process::Command::new("reg")
            .args(["query", r"HKCU\Software\Microsoft\Windows\CurrentVersion\Themes\Personalize", "/v", "SystemUsesLightTheme"])
            .creation_flags(CREATE_NO_WINDOW)
            .output();
        // "    SystemUsesLightTheme    REG_DWORD    0x1"
        out.ok()
            .and_then(|o| String::from_utf8(o.stdout).ok())
            .and_then(|t| t.split_whitespace().last().map(|v| v == "0x1"))
            .unwrap_or(false)
    }
    #[cfg(not(windows))]
    false
}

#[cfg(desktop)]
fn build(app: &AppHandle) -> Option<Built> {
    use tauri::menu::{Menu, MenuItem, PredefinedMenuItem, Submenu};
    use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};

    let (base, paint) = base_icon(app)?;
    let labels = Labels::default();
    let made = || -> tauri::Result<Built> {
        let toggle_item = MenuItem::with_id(app, tray_logic::ID_TOGGLE, tray_logic::menu_text(&labels.hide), true, None::<&str>)?;
        let words = [&labels.online, &labels.away, &labels.dnd, &labels.offline];
        let statuses = tray_logic::STATUSES
            .iter()
            .zip(words)
            .map(|(s, word)| MenuItem::with_id(app, tray_logic::status_id(s), tray_logic::menu_text(word), true, None::<&str>))
            .collect::<tauri::Result<Vec<_>>>()?;
        let refs: Vec<&dyn tauri::menu::IsMenuItem<tauri::Wry>> = statuses.iter().map(|i| i as &dyn tauri::menu::IsMenuItem<tauri::Wry>).collect();
        let status = Submenu::with_id_and_items(app, "tray-status", tray_logic::menu_text(&labels.status), true, &refs)?;
        let quit_item = MenuItem::with_id(app, tray_logic::ID_QUIT, tray_logic::menu_text(&labels.quit), true, None::<&str>)?;
        let menu = Menu::with_items(app, &[&toggle_item, &status, &PredefinedMenuItem::separator(app)?, &quit_item])?;
        let size = tray_logic::ICON_SIZE;
        let builder = TrayIconBuilder::with_id("main")
            .icon(tauri::image::Image::new_owned(base.clone(), size, size))
            .tooltip("another.im")
            .menu(&menu)
            // macOS opens the menu on a click, as its menu bar does; a left
            // click toggles the window elsewhere (Windows; Linux hosts send
            // no clicks and open the menu).
            .show_menu_on_left_click(cfg!(target_os = "macos"))
            .on_menu_event(|app, event| match tray_logic::menu_action(event.id().as_ref()) {
                Some(MenuAction::Toggle) => toggle(app),
                Some(MenuAction::Status(show)) => {
                    use tauri::Emitter;
                    let _ = app.emit_to(MAIN_WINDOW, STATUS_EVENT, serde_json::json!({ "show": show }));
                }
                Some(MenuAction::Quit) => quit(app),
                None => {}
            })
            .on_tray_icon_event(|icon, event| {
                if cfg!(target_os = "macos") {
                    return;
                }
                if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = event {
                    toggle(icon.app_handle());
                }
            });
        #[cfg(target_os = "macos")]
        let builder = builder.icon_as_template(true);
        let builder = match flatpak_icon_dir() {
            Some(dir) => builder.temp_dir_path(dir),
            None => builder,
        };
        let icon = builder.build(app)?;
        Ok(Built { icon, toggle: toggle_item, status, statuses, quit: quit_item, labels: labels.clone(), base: base.clone(), paint, badge: Badge::None })
    };
    // libappindicator-sys panics when neither libayatana-appindicator3 nor
    // libappindicator3 can be loaded: a build without the library (a
    // distribution package missing the dependency) runs on without a tray
    // rather than not at all.
    match std::panic::catch_unwind(std::panic::AssertUnwindSafe(made)) {
        Ok(Ok(built)) => {
            let built = Some(built);
            refresh_with(app, built.as_ref());
            built
        }
        Ok(Err(err)) => {
            eprintln!("anotherim: no tray icon: {err}");
            None
        }
        Err(_) => {
            eprintln!("anotherim: no tray icon: the AppIndicator library could not be loaded");
            None
        }
    }
}

/// `refresh` before the tray is in the managed state.
#[cfg(desktop)]
fn refresh_with(app: &AppHandle, built: Option<&Built>) {
    let (Some(b), Some(w)) = (built, app.get_webview_window(MAIN_WINDOW)) else { return };
    let visible = w.is_visible().unwrap_or(false);
    let minimized = w.is_minimized().unwrap_or(false);
    let _ = b.toggle.set_text(tray_logic::menu_text(tray_logic::toggle_label(&b.labels, visible, minimized)));
}

/// In a Flatpak the indicator hands the host the icon's file path, so the
/// file must be where the host sees it at the same path: the app's own
/// directory under `$XDG_RUNTIME_DIR/app`, which Flatpak shares.
#[cfg(desktop)]
fn flatpak_icon_dir() -> Option<PathBuf> {
    let id = std::env::var_os("FLATPAK_ID")?;
    let run = std::env::var_os("XDG_RUNTIME_DIR")?;
    Some(PathBuf::from(run).join("app").join(id).join("tray-icon"))
}

/// The host came or went: the page told, and the window shown again when
/// it went with the window hidden.
#[cfg(desktop)]
fn host_changed(app: &AppHandle, now: bool) {
    use tauri::Emitter;
    let tray = app.state::<Tray>();
    let was = tray.shown();
    tray.host.store(now, Ordering::SeqCst);
    let shown = tray.shown();
    if was != shown {
        let _ = app.emit_to(MAIN_WINDOW, HOST_EVENT, serde_json::json!({ "available": shown }));
    }
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        let visible = handle.get_webview_window(MAIN_WINDOW).and_then(|w| w.is_visible().ok()).unwrap_or(true);
        if tray_logic::show_on_host_change(was, shown, visible) {
            show_main(&handle);
        }
    });
}

/// Off Linux the system always has a tray (the Windows notification area,
/// the macOS menu bar).
#[cfg(all(desktop, not(all(unix, not(target_os = "macos")))))]
fn watch_host(app: AppHandle) {
    host_changed(&app, true);
}

/// On Linux the icon is a StatusNotifierItem, shown only while a
/// StatusNotifierWatcher owns its name on the session bus: asked once, then
/// followed through `NameOwnerChanged`.
#[cfg(all(desktop, unix, not(target_os = "macos")))]
fn watch_host(app: AppHandle) {
    use zbus::blocking::{Connection, MessageIterator};

    const WATCHER: &str = "org.kde.StatusNotifierWatcher";
    const DBUS: &str = "org.freedesktop.DBus";
    let spawned = std::thread::Builder::new().name("tray-host".into()).spawn(move || {
        let Ok(conn) = Connection::session() else {
            eprintln!("anotherim: no session bus, so no tray host");
            return;
        };
        let rule = format!("type='signal',sender='{DBUS}',interface='{DBUS}',member='NameOwnerChanged',arg0='{WATCHER}'");
        let matched = conn.call_method(Some(DBUS), "/org/freedesktop/DBus", Some(DBUS), "AddMatch", &(rule.as_str(),)).is_ok();
        let has = conn
            .call_method(Some(DBUS), "/org/freedesktop/DBus", Some(DBUS), "NameHasOwner", &(WATCHER,))
            .ok()
            .and_then(|m| m.body().deserialize::<bool>().ok())
            .unwrap_or(false);
        host_changed(&app, has);
        if !matched {
            return;
        }
        for msg in MessageIterator::from(&conn) {
            let Ok(msg) = msg else { continue };
            let header = msg.header();
            if header.interface().map(|i| i.as_str()) != Some(DBUS) || header.member().map(|m| m.as_str()) != Some("NameOwnerChanged") {
                continue;
            }
            if let Ok((name, _old, new)) = msg.body().deserialize::<(String, String, String)>() {
                if name == WATCHER {
                    host_changed(&app, !new.is_empty());
                }
            }
        }
    });
    if let Err(err) = spawned {
        eprintln!("anotherim: the tray host is not watched: {err}");
    }
}
