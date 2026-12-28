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
//!   every account's presence or disconnects them), Quit. On Windows a
//!   left double-click toggles the window, a single left click does
//!   nothing and the right click opens the menu (`tray_logic::click_toggles`);
//!   on macOS a click opens the menu, as there. On Linux the icon is the
//!   app's own StatusNotifierItem (tray_sni.rs): a left click toggles the
//!   window, the right click opens the menu; tauri's AppIndicator icon,
//!   whose every click opens the menu (libayatana reports none), only when
//!   that item cannot be put on the bus.
//! - "Show icon in the tray" (the page's Preferences, `tray_set`), on by
//!   default, shows or hides the icon at once; the page offers it only
//!   where the system can show one (`supported`). On Linux that takes a
//!   StatusNotifierWatcher on the session bus -- GNOME without the
//!   AppIndicator extension has none -- followed live (`tray://host`).
//! - "Stay connected when closed": closing the main window hides it and the
//!   app runs on, connected, only while the icon is shown; otherwise the
//!   close quits the app (`tray_logic::TrayState::close_action`). A hidden
//!   window comes back whenever nothing else could
//!   bring it back -- the host gone, the icon turned off, a `--background`
//!   start without staying connected (`tray_logic::show_hidden_window`).
//!   It replaces "Close to tray" and "Keep running in the background"
//!   (`background.rs`), either of which carries over. With no tray to show
//!   the icon, the Flatpak asks the desktop's Background portal instead
//!   (background_portal.rs): once allowed, the desktop lists the
//!   app among its background apps, which counts as shown. On Windows and
//!   Linux it is on until the person turns it off, while the icon is shown
//!   (`tray_logic::stay_connected`: the tray keeps the app connected and
//!   announcing, as no push reaches it there).
//! - Quit (the menu, or the page's Ctrl+Q through `app_quit`) closes the XML
//!   console windows and exits; `RunEvent::Exit` stops the backend.
//!
//! The menu's words are the page's (`tray_labels`), so they are in the
//! catalogues; English until the page has said them.

use std::path::PathBuf;
use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, AtomicU8, Ordering};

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

/// `tray.json`: the two settings, and the one they grew out of, read once.
#[derive(Default, Serialize, Deserialize)]
struct Settings {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    show_icon: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    stay_connected: Option<bool>,
    /// The old "Close to tray"; read for the migration only.
    #[serde(default, skip_serializing)]
    close_to_tray: Option<bool>,
}

/// The tray's state, managed by the app.
pub struct Tray {
    path: PathBuf,
    show_icon: AtomicBool,
    /// "Stay connected when closed" as stored: 0 never chosen (the
    /// platform's default, `tray_logic::stay_connected`), 1 off, 2 on.
    stay_connected: AtomicU8,
    /// Something shows tray icons (always true off Linux once built).
    host: AtomicBool,
    /// The host has been asked at least once (Linux asks on a thread).
    #[cfg_attr(mobile, allow(dead_code))]
    host_known: AtomicBool,
    /// The window was hidden by a `--background` start and not yet
    /// checked against the tray's state.
    start_pending: AtomicBool,
    /// The desktop's background apps (`tray_logic::Background` as a number).
    background: AtomicU8,
    /// The Background portal is being asked at start: a hidden start waits
    /// for its answer before it is checked.
    background_pending: AtomicBool,
    #[cfg(desktop)]
    built: Mutex<Option<Built>>,
    /// The page's words for the menu, said before it was made (`setup`).
    #[cfg(desktop)]
    early_labels: Mutex<Option<LabelsIn>>,
}

#[cfg(desktop)]
struct Built {
    ui: Ui,
    labels: Labels,
    /// The icon without a badge, `size` square RGBA.
    base: Vec<u8>,
    /// Its side: `ICON_SIZE`, or on Windows the small-icon metric (`icon_size`).
    size: u32,
    paint: Paint,
    badge: Badge,
    /// The glyph is drawn for a light panel (`light_panel`; Linux follows
    /// the portal's colour scheme, `follow_panel`; macOS colours its
    /// template itself).
    #[cfg_attr(target_os = "macos", allow(dead_code))]
    light: bool,
}

/// The icon on the panel: tauri's (Windows, macOS, and Linux's
/// AppIndicator fallback) or Linux's own StatusNotifierItem (tray_sni.rs).
#[cfg(desktop)]
#[derive(Clone)]
enum Ui {
    Menu(MenuIcon),
    #[cfg(all(unix, not(target_os = "macos")))]
    Sni(ksni::blocking::Handle<crate::tray_sni::Item>),
}

/// tauri's tray icon and its menu's items.
#[cfg(desktop)]
#[derive(Clone)]
struct MenuIcon {
    icon: tauri::tray::TrayIcon,
    toggle: tauri::menu::MenuItem<tauri::Wry>,
    status: tauri::menu::Submenu<tauri::Wry>,
    /// The menu itself, where the Status submenu is put back renamed
    /// (`retitle_status`).
    menu: tauri::menu::Menu<tauri::Wry>,
    statuses: Vec<tauri::menu::MenuItem<tauri::Wry>>,
    quit: tauri::menu::MenuItem<tauri::Wry>,
}

#[cfg(desktop)]
impl Ui {
    /// On the panel, or off it (an SNI item's `Passive`, as libayatana's).
    fn set_visible(&self, on: bool) {
        match self {
            Ui::Menu(m) => {
                let _ = m.icon.set_visible(on);
            }
            #[cfg(all(unix, not(target_os = "macos")))]
            Ui::Sni(h) => {
                h.update(|t| t.shown = on);
            }
        }
    }

    /// The picture: `size` square RGBA (a template on macOS).
    fn set_picture(&self, px: Vec<u8>, size: u32) {
        match self {
            #[cfg(target_os = "macos")]
            Ui::Menu(m) => {
                let _ = m.icon.set_icon_with_as_template(Some(tauri::image::Image::new_owned(px, size, size)), true);
            }
            #[cfg(not(target_os = "macos"))]
            Ui::Menu(m) => {
                let _ = m.icon.set_icon(Some(tauri::image::Image::new_owned(px, size, size)));
            }
            #[cfg(all(unix, not(target_os = "macos")))]
            Ui::Sni(h) => {
                let icon = crate::tray_sni::picture(&px, size);
                h.update(move |t| t.icon = icon);
            }
        }
    }

    /// The Show / Hide item's word.
    fn set_toggle_word(&self, word: &str) {
        match self {
            Ui::Menu(m) => {
                let _ = m.toggle.set_text(tray_logic::menu_text(word));
            }
            #[cfg(all(unix, not(target_os = "macos")))]
            Ui::Sni(h) => {
                // ksni compares the menu and tells the host only of a change.
                let word = word.to_owned();
                h.update(move |t| t.toggle = word);
            }
        }
    }
}

impl Tray {
    fn load(app: &AppHandle) -> Self {
        let path = crate::config_file::path(app, "tray.json");
        let settings: Settings = std::fs::read(&path).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default();
        let hide_on_close = app.try_state::<crate::background::Background>().map(|b| b.legacy_hide_on_close()).unwrap_or(false);
        let stay = tray_logic::migrated_stay_connected(settings.stay_connected, settings.close_to_tray, hide_on_close);
        Self {
            path,
            show_icon: AtomicBool::new(settings.show_icon.unwrap_or(tray_logic::DEFAULT_SHOW_ICON)),
            stay_connected: AtomicU8::new(stored_word(stay)),
            host: AtomicBool::new(false),
            host_known: AtomicBool::new(false),
            start_pending: AtomicBool::new(false),
            background: AtomicU8::new(0),
            background_pending: AtomicBool::new(false),
            #[cfg(desktop)]
            built: Mutex::new(None),
            #[cfg(desktop)]
            early_labels: Mutex::new(None),
        }
    }

    fn save(&self) {
        let s = Settings {
            show_icon: Some(self.show_icon.load(Ordering::SeqCst)),
            // Unset stays unset, so a default changed later still reaches
            // whoever never chose (the icon's switch saves this file too).
            stay_connected: self.stay_stored(),
            close_to_tray: None,
        };
        if let Ok(text) = serde_json::to_vec_pretty(&s) {
            let _ = crate::config_file::save(&self.path, &text, false);
        }
    }

    /// "Stay connected when closed" as stored; None while never chosen.
    fn stay_stored(&self) -> Option<bool> {
        match self.stay_connected.load(Ordering::SeqCst) {
            1 => Some(false),
            2 => Some(true),
            _ => None,
        }
    }

    /// The tray's state: whether the system shows an icon, and the settings.
    pub fn state(&self) -> tray_logic::TrayState {
        #[cfg(desktop)]
        let built = self.built.lock().map(|b| b.is_some()).unwrap_or(false);
        #[cfg(mobile)]
        let built = false;
        let supported = tray_logic::tray_supported(built, self.host.load(Ordering::SeqCst));
        let show_icon = self.show_icon.load(Ordering::SeqCst);
        tray_logic::TrayState {
            supported,
            show_icon,
            stay_connected: tray_logic::stay_connected(self.stay_stored(), tray_logic::stays_by_default(std::env::consts::OS), supported && show_icon),
            background: match self.background.load(Ordering::SeqCst) {
                1 => tray_logic::Background::Possible,
                2 => tray_logic::Background::Granted,
                _ => tray_logic::Background::None,
            },
        }
    }

    /// The desktop's background apps, as the portal answered.
    #[cfg_attr(not(all(unix, not(target_os = "macos"), not(target_os = "android"))), allow(dead_code))]
    pub fn set_background(&self, b: tray_logic::Background) {
        let n = match b {
            tray_logic::Background::None => 0,
            tray_logic::Background::Possible => 1,
            tray_logic::Background::Granted => 2,
        };
        self.background.store(n, Ordering::SeqCst);
    }

    /// The Background portal is (or is no longer) being asked at start.
    #[cfg_attr(not(all(unix, not(target_os = "macos"), not(target_os = "android"))), allow(dead_code))]
    pub fn set_background_pending(&self, on: bool) {
        self.background_pending.store(on, Ordering::SeqCst);
    }

    /// The stored "Stay connected when closed", set from `background.rs`'s
    /// old command as well as the tray's.
    pub fn set_stay_connected(&self, on: bool) {
        self.stay_connected.store(stored_word(Some(on)), Ordering::SeqCst);
        self.save();
    }

    fn status(&self) -> Status {
        let s = self.state();
        Status {
            supported: s.supported,
            available: s.icon_shown(),
            show_icon: s.show_icon,
            stay_connected: s.stay_connected,
            background: s.background.word(),
        }
    }
}

/// `Tray::stay_connected`'s number for a stored choice.
fn stored_word(stored: Option<bool>) -> u8 {
    match stored {
        None => 0,
        Some(false) => 1,
        Some(true) => 2,
    }
}

/// What the page reads: whether the system can show an icon at all
/// (`supported`, to offer "Show icon in the tray"), whether it is shown
/// (`available`, to offer "Stay connected when closed"), and the two
/// settings as stored.
#[derive(Serialize)]
pub struct Status {
    supported: bool,
    available: bool,
    show_icon: bool,
    stay_connected: bool,
    /// The desktop's background apps, where there is no icon: "",
    /// "possible" (not asked yet) or "granted".
    background: &'static str,
}

#[tauri::command]
pub fn tray_status(tray: State<'_, Tray>) -> Status {
    tray.status()
}

/// Set either setting; `null` leaves one as it is. The icon is shown or
/// hidden at once. "Stay connected" turned on with no icon shown, where the
/// desktop may list background apps, asks the Background portal first and
/// answers once the person has (background_portal.rs).
#[tauri::command]
pub async fn tray_set(app: AppHandle, show_icon: Option<bool>, stay_connected: Option<bool>) -> Result<Status, String> {
    {
        let tray = app.state::<Tray>();
        if let Some(on) = show_icon {
            tray.show_icon.store(on, Ordering::SeqCst);
        }
        if let Some(on) = stay_connected {
            tray.stay_connected.store(stored_word(Some(on)), Ordering::SeqCst);
        }
        tray.save();
    }
    if show_icon.is_some() {
        apply_visibility(&app);
    }
    #[cfg(all(desktop, unix, not(target_os = "macos")))]
    if stay_connected == Some(true) {
        crate::background_portal::ask_if_wanted(&app).await;
    }
    Ok(app.state::<Tray>().status())
}

/// The icon put on the panel or taken off it, as "Show icon in the tray"
/// says, and a hidden window shown if that left nothing to bring it back.
fn apply_visibility(app: &AppHandle) {
    #[cfg(desktop)]
    {
        let tray = app.state::<Tray>();
        let ui = tray.built.lock().ok().and_then(|b| b.as_ref().map(|b| b.ui.clone()));
        if let Some(ui) = ui {
            ui.set_visible(tray.show_icon.load(Ordering::SeqCst));
        }
        settle(app);
    }
    #[cfg(mobile)]
    let _ = app;
}

/// Show the hidden main window when nothing else could bring it back
/// (`tray_logic::show_hidden_window`). Runs on the main thread.
#[cfg(desktop)]
pub(crate) fn settle(app: &AppHandle) {
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        let tray = handle.state::<Tray>();
        // On Linux the host is asked on a thread: until it has answered, a
        // hidden start waits rather than flashing the window.
        let built = tray.built.lock().map(|b| b.is_some()).unwrap_or(false);
        if built && !tray.host_known.load(Ordering::SeqCst) {
            return;
        }
        // Nor while the Background portal is being asked at start.
        if tray.background_pending.load(Ordering::SeqCst) {
            return;
        }
        let pending = tray.start_pending.swap(false, Ordering::SeqCst);
        let visible = handle.get_webview_window(MAIN_WINDOW).and_then(|w| w.is_visible().ok()).unwrap_or(true);
        if tray_logic::show_hidden_window(visible, tray.state(), pending, crate::app::started_for_a_push()) {
            show_main(&handle);
        }
    });
}

/// The page's unread total: the icon's badge swapped when its variant changes.
#[tauri::command]
pub fn tray_unread(count: u32, tray: State<'_, Tray>) {
    #[cfg(desktop)]
    {
        // Drawn under the lock, set after it: the icon's setter runs on the
        // main thread and waits for it.
        let (ui, px, size) = {
            let Ok(mut built) = tray.built.lock() else { return };
            let Some(b) = built.as_mut() else { return };
            let badge = tray_logic::badge_for(count);
            if badge == b.badge {
                return;
            }
            b.badge = badge;
            (b.ui.clone(), tray_logic::compose(&b.base, b.size, badge, b.paint), b.size)
        };
        ui.set_picture(px, size);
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
    /// macOS's menu bar and Dock menu (app_menu.rs), by
    /// `tray_logic::MENU_WORDS`' keys.
    #[serde(default)]
    menu: std::collections::BTreeMap<String, String>,
}

#[tauri::command]
pub fn tray_labels(app: AppHandle, labels: LabelsIn, tray: State<'_, Tray>) {
    // The menu bar's words, whether or not there is a tray icon.
    crate::app_menu::relabel(&app, &labels.menu);
    #[cfg(desktop)]
    {
        let (l, ui) = {
            let Ok(mut built) = tray.built.lock() else { return };
            let Some(b) = built.as_mut() else {
                if let Ok(mut early) = tray.early_labels.lock() {
                    *early = Some(labels);
                }
                return;
            };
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
            (b.labels.clone(), b.ui.clone())
        };
        match ui {
            Ui::Menu(m) => {
                if let Some(renamed) = retitle_status(&app, &m.menu, &m.status, &m.statuses, &l.status) {
                    if let Ok(mut built) = tray.built.lock() {
                        if let Some(Built { ui: Ui::Menu(m), .. }) = built.as_mut() {
                            m.status = renamed;
                        }
                    }
                }
                for (item, word) in m.statuses.iter().zip([&l.online, &l.away, &l.dnd, &l.offline]) {
                    let _ = item.set_text(tray_logic::menu_text(word));
                }
                let _ = m.quit.set_text(tray_logic::menu_text(&l.quit));
            }
            #[cfg(all(unix, not(target_os = "macos")))]
            Ui::Sni(h) => {
                h.update(move |t| t.labels = l);
            }
        }
        refresh(&app);
    }
    #[cfg(mobile)]
    let _ = (app, labels, tray);
}

/// The Status submenu under `word`. On Linux muda's GTK submenu item keeps
/// its label in a box beside the icon, which `gtk_menu_item_set_label`
/// (`Submenu::set_text`) does not reach, so the tray kept "Status" in
/// English whatever the page's language: there the submenu is made anew
/// under the word, its items in it, and put back in its place (the new
/// one, for `Built`). Elsewhere its text is set.
#[cfg(all(desktop, unix, not(target_os = "macos")))]
fn retitle_status(
    app: &AppHandle,
    menu: &tauri::menu::Menu<tauri::Wry>,
    status: &tauri::menu::Submenu<tauri::Wry>,
    statuses: &[tauri::menu::MenuItem<tauri::Wry>],
    word: &str,
) -> Option<tauri::menu::Submenu<tauri::Wry>> {
    let text = tray_logic::menu_text(word);
    if status.text().is_ok_and(|t| t == text) {
        return None;
    }
    let refs: Vec<&dyn tauri::menu::IsMenuItem<tauri::Wry>> = statuses.iter().map(|i| i as &dyn tauri::menu::IsMenuItem<tauri::Wry>).collect();
    let renamed = tauri::menu::Submenu::with_id_and_items(app, "tray-status", text, true, &refs).ok()?;
    let at = menu.items().ok()?.iter().position(|i| i.id() == status.id())?;
    menu.remove(status).ok()?;
    menu.insert(&renamed, at).ok()?;
    Some(renamed)
}

#[cfg(all(desktop, not(all(unix, not(target_os = "macos")))))]
fn retitle_status(
    _app: &AppHandle,
    _menu: &tauri::menu::Menu<tauri::Wry>,
    status: &tauri::menu::Submenu<tauri::Wry>,
    _statuses: &[tauri::menu::MenuItem<tauri::Wry>],
    word: &str,
) -> Option<tauri::menu::Submenu<tauri::Wry>> {
    let _ = status.set_text(tray_logic::menu_text(word));
    None
}

/// Told to every page window as the app quits: it writes the words being
/// typed down as drafts (ui/src/state/draft-sync.ts).
const QUIT_EVENT: &str = "app://quit";

/// How long the pages have for that before the backend stops: a few frames
/// to it, no answer waited for.
const PAGES_WRITE: std::time::Duration = std::time::Duration::from_millis(150);

/// The pages told the app quits, and given `PAGES_WRITE`. Not on the main
/// thread, which their frames pass.
pub(crate) fn let_pages_write(app: &AppHandle) {
    use tauri::Emitter;
    let _ = app.emit(QUIT_EVENT, ());
    std::thread::sleep(PAGES_WRITE);
}

/// Quit: the page's Ctrl+Q, the tray's Quit. The console windows close, the
/// pages write their drafts and the app exits; `RunEvent::Exit` stops the
/// backend (`app.rs`).
#[tauri::command]
pub fn app_quit(app: AppHandle) {
    quit(&app);
}

pub(crate) fn quit(app: &AppHandle) {
    #[cfg(desktop)]
    crate::console_window::close_all(app);
    #[cfg(desktop)]
    crate::apphost::close_all(app);
    let handle = app.clone();
    let spawned = std::thread::Builder::new().name("quit".into()).spawn(move || {
        let_pages_write(&handle);
        handle.exit(0);
    });
    if spawned.is_err() {
        app.exit(0);
    }
}

/// The tray's state, before the window whose page asks for it (issue #344)
/// and after `background.rs` is managed (its old setting carries over). The
/// icon comes with `setup`.
pub fn prepare(app: &AppHandle) {
    if app.try_state::<Tray>().is_none() {
        app.manage(Tray::load(app));
    }
}

/// Make the tray, and on Linux start watching for a tray host. Called from
/// the app's setup, on the main thread, after `prepare` and after a hidden
/// start has hidden the window (`hidden_start`), which is then checked
/// against the tray's state.
pub fn setup(app: &AppHandle, hidden_start: bool) {
    prepare(app);
    let tray = app.state::<Tray>();
    tray.start_pending.store(hidden_start, Ordering::SeqCst);
    // The Flatpak asks the desktop's Background portal before a hidden
    // start is checked (background_portal.rs).
    #[cfg(all(desktop, unix, not(target_os = "macos")))]
    tray.background_pending.store(crate::portal::in_flatpak(), Ordering::SeqCst);
    #[cfg(all(desktop, unix, not(target_os = "macos")))]
    crate::background_portal::start(app);
    #[cfg(desktop)]
    {
        let built = build(app);
        let ok = built.is_some();
        if let Some(b) = built.as_ref() {
            if !app.state::<Tray>().show_icon.load(Ordering::SeqCst) {
                b.ui.set_visible(false);
            }
        }
        if let Ok(mut slot) = app.state::<Tray>().built.lock() {
            *slot = built;
        }
        // Words the page said before there was a menu to put them in.
        let early = app.state::<Tray>().early_labels.lock().ok().and_then(|mut l| l.take());
        if let Some(labels) = early {
            tray_labels(app.clone(), labels, app.state());
        }
        if ok {
            watch_host(app.clone());
            #[cfg(all(unix, not(target_os = "macos")))]
            follow_panel(app.clone());
            // Windows: the glyph follows the taskbar's light or dark theme
            // as it changes (by hand, or Auto Dark Mode's schedule).
            #[cfg(windows)]
            win::watch_theme(app);
        } else {
            // No icon at all: a hidden start is shown at once.
            settle(app);
        }
    }
}

/// The main window's close: hidden to the tray with the icon shown and
/// "Stay connected when closed" on, else the app quits -- the console
/// windows, the backend and the process, rather than the window alone, so
/// nothing is left running unseen. Returns whether the close was taken over
/// (the caller then prevents the window's own close).
pub fn on_close_requested(app: &AppHandle, window: &tauri::WebviewWindow) -> bool {
    #[cfg(desktop)]
    {
        let tray = app.state::<Tray>();
        match tray.state().close_action() {
            tray_logic::CloseAction::HideToTray => {
                let _ = window.hide();
                refresh_as(app, false);
            }
            tray_logic::CloseAction::Quit => quit(app),
        }
        true
    }
    #[cfg(mobile)]
    {
        let _ = (app, window);
        false
    }
}

/// The last page window up beside a hidden main one closing (`page_window.rs`):
/// the same rule as the main window's close. The app quits unless the tray
/// keeps it (true: it is quitting); else the window closes and the main one
/// stays hidden in the tray.
pub fn last_window_closed(app: &AppHandle) -> bool {
    #[cfg(desktop)]
    {
        let quits = matches!(app.state::<Tray>().state().close_action(), tray_logic::CloseAction::Quit);
        if quits {
            quit(app);
        } else {
            refresh(app);
        }
        quits
    }
    #[cfg(mobile)]
    {
        let _ = app;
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
        let Some(tray) = app.try_state::<Tray>() else { return };
        let (ui, word) = {
            let Ok(built) = tray.built.lock() else { return };
            let Some(b) = built.as_ref() else { return };
            (b.ui.clone(), toggle_word(&b.labels, &w))
        };
        ui.set_toggle_word(&word);
    }
    #[cfg(mobile)]
    let _ = app;
}

/// The Show / Hide item's word for the main window as the shell has just
/// made it, shown or hidden. Not read off the window: tao carries out a
/// show or a hide on a later turn of GTK's main loop, so the window read
/// right after still says the state before, and the item kept the wrong
/// word whenever no focus change came to read it again (a window hidden
/// from the tray's menu, which had the focus, says nothing).
pub fn refresh_as(app: &AppHandle, visible: bool) {
    #[cfg(desktop)]
    {
        let Some(tray) = app.try_state::<Tray>() else { return };
        let (ui, word) = {
            let Ok(built) = tray.built.lock() else { return };
            let Some(b) = built.as_ref() else { return };
            (b.ui.clone(), tray_logic::toggle_label(&b.labels, visible, false).to_owned())
        };
        ui.set_toggle_word(&word);
    }
    #[cfg(mobile)]
    let _ = (app, visible);
}

#[cfg(desktop)]
fn show_main(app: &AppHandle) {
    show_main_with(app, None);
}

/// `show_main` with the desktop's activation token for it, when the click
/// that asked brought one (an SNI host's, tray_sni.rs).
#[cfg(desktop)]
fn show_main_with(app: &AppHandle, token: Option<String>) {
    if let Some(w) = app.get_webview_window(MAIN_WINDOW) {
        crate::app::bring_up_with(&w, token);
        refresh_as(app, true);
    }
}

#[cfg(desktop)]
fn toggle(app: &AppHandle) {
    toggle_with(app, None);
}

#[cfg(desktop)]
fn toggle_with(app: &AppHandle, token: Option<String>) {
    let Some(w) = app.get_webview_window(MAIN_WINDOW) else { return };
    let visible = w.is_visible().unwrap_or(false);
    let minimized = w.is_minimized().unwrap_or(false);
    match tray_logic::toggle_action(visible, minimized) {
        Toggle::Show => show_main_with(app, token),
        Toggle::Hide => {
            // As the main window's close does: its console windows go with it.
            crate::console_window::close_all(app);
            crate::apphost::close_all(app);
            let _ = w.hide();
            refresh_as(app, false);
        }
    }
}

/// The base picture and how its badge is painted: the monochrome glyph
/// (`icons/tray-template.png`) on every platform, as the panels' own icons
/// are -- macOS's menu bar colours the template itself, elsewhere it is
/// tinted for the panel (`tray_logic::glyph_colour`). The app's colour icon
/// on its blue tile looked pasted onto GNOME's top bar.
#[cfg(desktop)]
fn base_icon(size: u32, light: bool) -> Option<(Vec<u8>, Paint)> {
    #[cfg(target_os = "macos")]
    let _ = light;
    let img = tauri::image::Image::from_bytes(include_bytes!("../icons/tray-template.png")).ok()?;
    #[cfg_attr(target_os = "macos", allow(unused_mut))]
    let mut px = tray_logic::downscale(img.rgba(), img.width(), img.height(), size);
    #[cfg(target_os = "macos")]
    return Some((px, Paint::Template));
    #[cfg(not(target_os = "macos"))]
    {
        tray_logic::tint(&mut px, tray_logic::glyph_colour(light));
        Some((px, Paint::Colour))
    }
}

/// Whether the panel the icon sits on is light, as known at start. Windows
/// says so for its taskbar (`SystemUsesLightTheme`, apart from the apps'
/// own setting), read again each time the theme changes
/// (`win::watch_theme`); a Linux panel is taken as dark until the portal
/// has been asked off the main thread (`follow_panel`).
#[cfg(desktop)]
fn light_panel() -> bool {
    #[cfg(windows)]
    {
        tray_logic::light_taskbar(crate::win_registry::read_dword(r"Software\Microsoft\Windows\CurrentVersion\Themes\Personalize", "SystemUsesLightTheme"))
    }
    #[cfg(not(windows))]
    false
}

/// The side the tray's picture is drawn at: on Windows the small-icon size
/// at the screen's scale, so the shell shows it unscaled; elsewhere
/// `ICON_SIZE`, which the panels scale themselves.
#[cfg(desktop)]
fn icon_size() -> u32 {
    #[cfg(windows)]
    {
        use windows::Win32::UI::WindowsAndMessaging::{GetSystemMetrics, SM_CXSMICON};
        // SAFETY: a plain query; for this per-monitor aware process it is
        // the metric at the system's scale.
        tray_logic::windows_icon_size(unsafe { GetSystemMetrics(SM_CXSMICON) })
    }
    #[cfg(not(windows))]
    tray_logic::ICON_SIZE
}

/// The icon drawn again for the taskbar's theme as it is now: the glyph
/// tinted afresh at the current size, the badge kept. Off the main thread
/// (the icon's setter waits on it).
#[cfg(all(desktop, windows))]
fn retint(app: &AppHandle) {
    let size = icon_size();
    let light = light_panel();
    let Some((base, _)) = base_icon(size, light) else { return };
    let (ui, px) = {
        let tray = app.state::<Tray>();
        let Ok(mut built) = tray.built.lock() else { return };
        let Some(b) = built.as_mut() else { return };
        b.base = base;
        b.size = size;
        b.light = light;
        (b.ui.clone(), tray_logic::compose(&b.base, size, b.badge, b.paint))
    };
    ui.set_picture(px, size);
}

/// Windows: the main window's procedure hears `WM_SETTINGCHANGE`
/// "ImmersiveColorSet", which Windows sends every top-level window as it
/// switches between light and dark, and has the icon tinted again.
#[cfg(all(desktop, windows))]
mod win {
    use std::ffi::c_void;
    use std::sync::OnceLock;

    use tauri::{AppHandle, Manager};
    use windows::Win32::Foundation::{HWND, LPARAM, LRESULT, WPARAM};
    use windows::Win32::UI::Shell::{DefSubclassProc, SetWindowSubclass};
    use windows::Win32::UI::WindowsAndMessaging::WM_SETTINGCHANGE;
    use windows::core::PCWSTR;

    use crate::tray_logic;

    /// This module's id among the main window's subclasses.
    const SUBCLASS_ID: usize = 0x07A1_7E3E;

    static APP: OnceLock<AppHandle> = OnceLock::new();

    pub fn watch_theme(app: &AppHandle) {
        let Some(window) = app.get_webview_window(crate::page_windows::MAIN) else { return };
        let Ok(handle) = window.hwnd() else { return };
        let _ = APP.set(app.clone());
        // SAFETY: the main window, on its own thread (setup runs on the
        // main thread); the procedure is 'static and reads its arguments.
        if !unsafe { SetWindowSubclass(HWND(handle.0 as *mut c_void), Some(proc_), SUBCLASS_ID, 0) }.as_bool() {
            eprintln!("anotherim: the main window could not be subclassed; the tray icon keeps its colour until the next start");
        }
    }

    unsafe extern "system" fn proc_(hwnd: HWND, msg: u32, wparam: WPARAM, lparam: LPARAM, _id: usize, _data: usize) -> LRESULT {
        if msg == WM_SETTINGCHANGE && lparam.0 != 0 {
            // SAFETY: WM_SETTINGCHANGE's lParam, when not zero, is a
            // NUL-terminated string naming the area that changed.
            let area = unsafe { PCWSTR(lparam.0 as *const u16).to_string() }.unwrap_or_default();
            if area == tray_logic::THEME_CHANGED {
                if let Some(app) = APP.get() {
                    let app = app.clone();
                    std::thread::spawn(move || super::retint(&app));
                }
            }
        }
        // SAFETY: the next procedure in the chain, with what came.
        unsafe { DefSubclassProc(hwnd, msg, wparam, lparam) }
    }
}

/// A picked menu item carried out, on the main thread (an SNI item's
/// menu calls from ksni's thread).
#[cfg(desktop)]
pub(crate) fn menu_picked(app: &AppHandle, action: MenuAction) {
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || match action {
        MenuAction::Toggle => toggle(&handle),
        MenuAction::Status(show) => {
            use tauri::Emitter;
            let _ = handle.emit_to(MAIN_WINDOW, STATUS_EVENT, serde_json::json!({ "show": show }));
        }
        MenuAction::Quit => quit(&handle),
    });
}

/// A click on the icon: the window shown or hidden when it is one that
/// does (`tray_logic::click_toggles`), on the main thread, with the
/// host's activation token when it gave one.
#[cfg(desktop)]
pub(crate) fn icon_clicked(app: &AppHandle, click: tray_logic::IconClick, token: Option<String>) {
    if !tray_logic::click_toggles(click) {
        return;
    }
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || toggle_with(&handle, token));
}

#[cfg(desktop)]
fn build(app: &AppHandle) -> Option<Built> {
    let light = light_panel();
    let size = icon_size();
    let (base, paint) = base_icon(size, light)?;
    let labels = Labels::default();
    // Linux: the app's own StatusNotifierItem, whose left click is the
    // app's (tray_sni.rs); tauri's AppIndicator icon only when that cannot
    // be put on the bus.
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        let shown = app.state::<Tray>().show_icon.load(Ordering::SeqCst);
        if let Some(h) = crate::tray_sni::spawn(app, &labels, &labels.hide, &base, size, shown) {
            let built = Some(Built { ui: Ui::Sni(h), labels, base, size, paint, badge: Badge::None, light });
            refresh_with(app, built.as_ref());
            return built;
        }
    }
    let ui = menu_icon(app, &labels, &base, size)?;
    let built = Some(Built { ui: Ui::Menu(ui), labels, base, size, paint, badge: Badge::None, light });
    refresh_with(app, built.as_ref());
    built
}

/// tauri's tray icon and menu: Windows', macOS', and Linux's AppIndicator
/// fallback.
#[cfg(desktop)]
fn menu_icon(app: &AppHandle, labels: &Labels, base: &[u8], size: u32) -> Option<MenuIcon> {
    use tauri::menu::{Menu, MenuItem, PredefinedMenuItem, Submenu};
    use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};

    let made = || -> tauri::Result<MenuIcon> {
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
        let builder = TrayIconBuilder::with_id("main")
            .icon(tauri::image::Image::new_owned(base.to_vec(), size, size))
            .tooltip("another.im")
            .menu(&menu)
            // macOS opens the menu on a click, as its menu bar does. Windows
            // opens it on the right click only, and a left double-click
            // toggles the window (`tray_logic::click_toggles`). Linux's
            // AppIndicator fallback: libayatana-appindicator answers the
            // host's Activate with nothing and reports no clicks, so KDE and
            // the GNOME extension open the menu on a left click, its first
            // item Show or Hide (the app's own item, tray_sni.rs, is spared
            // this).
            .show_menu_on_left_click(cfg!(target_os = "macos"))
            .on_menu_event(|app, event| {
                if let Some(action) = tray_logic::menu_action(event.id().as_ref()) {
                    menu_picked(app, action);
                }
            })
            .on_tray_icon_event(|icon, event| {
                if cfg!(target_os = "macos") {
                    return;
                }
                let click = match event {
                    TrayIconEvent::DoubleClick { button: MouseButton::Left, .. } => tray_logic::IconClick::LeftDouble,
                    TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } => tray_logic::IconClick::Left,
                    TrayIconEvent::Click { .. } | TrayIconEvent::DoubleClick { .. } => tray_logic::IconClick::Other,
                    _ => return,
                };
                icon_clicked(icon.app_handle(), click, None);
            });
        #[cfg(target_os = "macos")]
        let builder = builder.icon_as_template(true);
        let builder = match flatpak_icon_dir() {
            Some(dir) => builder.temp_dir_path(dir),
            None => builder,
        };
        let icon = builder.build(app)?;
        Ok(MenuIcon { icon, toggle: toggle_item, status, menu, statuses, quit: quit_item })
    };
    // libappindicator-sys panics when neither libayatana-appindicator3 nor
    // libappindicator3 can be loaded: a build without the library (a
    // distribution package missing the dependency) runs on without a tray
    // rather than not at all.
    match std::panic::catch_unwind(std::panic::AssertUnwindSafe(made)) {
        Ok(Ok(ui)) => Some(ui),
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
    b.ui.set_toggle_word(&toggle_word(&b.labels, &w));
}

/// The Show / Hide item's word for the window as it is now.
#[cfg(desktop)]
fn toggle_word(labels: &Labels, w: &tauri::WebviewWindow) -> String {
    tray_logic::toggle_label(labels, w.is_visible().unwrap_or(false), w.is_minimized().unwrap_or(false)).to_owned()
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

/// The desktop's background apps answered (background_portal.rs): the page
/// told, as for a host, and a hidden window checked again.
#[cfg(desktop)]
#[cfg_attr(not(all(unix, not(target_os = "macos"), not(target_os = "android"))), allow(dead_code))]
pub(crate) fn background_changed(app: &AppHandle) {
    use tauri::Emitter;
    let supported = app.state::<Tray>().state().supported;
    let _ = app.emit_to(MAIN_WINDOW, HOST_EVENT, serde_json::json!({ "supported": supported }));
    settle(app);
}

/// The host came or went: the page told, and a hidden window shown again
/// when nothing is left to bring it back.
#[cfg(desktop)]
fn host_changed(app: &AppHandle, now: bool) {
    use tauri::Emitter;
    let tray = app.state::<Tray>();
    let was = tray.state().supported;
    tray.host.store(now, Ordering::SeqCst);
    tray.host_known.store(true, Ordering::SeqCst);
    let supported = tray.state().supported;
    if was != supported {
        let _ = app.emit_to(MAIN_WINDOW, HOST_EVENT, serde_json::json!({ "supported": supported }));
    }
    settle(app);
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
    let app_on_error = app.clone();
    const WATCHER: &str = "org.kde.StatusNotifierWatcher";
    let spawned = std::thread::Builder::new().name("tray-host".into()).spawn(move || {
        use crate::bus::{Event, Place, SESSION, follow, owner, owner_changes};
        let mut heard = false;
        let err = follow(&SESSION, None, || owner_changes(WATCHER), |event| match event {
            Event::Up(conn, place) => {
                heard = true;
                if place != Place::First {
                    renew_item(&app);
                }
                host_changed(&app, owner(conn, WATCHER).is_some());
            }
            Event::Signal(msg) => {
                if let Ok((name, _old, new)) = msg.body().deserialize::<(String, String, String)>() {
                    if name == WATCHER {
                        host_changed(&app, !new.is_empty());
                    }
                }
            }
            // Nothing brings a hidden window back now.
            Event::Gone => host_changed(&app, false),
        });
        if !heard {
            eprintln!("anotherim: {err}, so no tray host");
            // Known to be none: a hidden start is shown, not left unseen.
            host_changed(&app, false);
        }
    });
    if let Err(err) = spawned {
        eprintln!("anotherim: the tray host is not watched: {err}");
        host_changed(&app_on_error, false);
    }
}

/// The app's own item put on the bus again: the session connection was
/// opened anew, and the item's, which is ksni's own, ended with the bus and
/// is not opened again by it. The old one is shut down, so where the bus
/// had dropped only the other connection the panel keeps one icon.
#[cfg(all(desktop, unix, not(target_os = "macos")))]
fn renew_item(app: &AppHandle) {
    let tray = app.state::<Tray>();
    // What the item shows, off `Built`; no lock held while D-Bus is spoken.
    let shown = |b: &Built| (b.labels.clone(), tray_logic::compose(&b.base, b.size, b.badge, b.paint), b.size);
    let (old, (labels, px, size)) = {
        let Ok(built) = tray.built.lock() else { return };
        let Some(b) = built.as_ref() else { return };
        let Ui::Sni(h) = &b.ui else { return };
        (h.clone(), shown(b))
    };
    old.shutdown().wait();
    let Some(new) = crate::tray_sni::spawn(app, &labels, &labels.hide, &px, size, tray.show_icon.load(Ordering::SeqCst)) else { return };
    // Whatever changed meanwhile went to the old item: told again.
    let (labels, px, size) = {
        let Ok(mut built) = tray.built.lock() else { return };
        let Some(b) = built.as_mut() else { return };
        b.ui = Ui::Sni(new.clone());
        shown(b)
    };
    let on = tray.show_icon.load(Ordering::SeqCst);
    new.update(move |t| {
        t.labels = labels;
        t.icon = crate::tray_sni::picture(&px, size);
        t.shown = on;
    });
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || refresh(&handle));
}

/// The glyph drawn for the panel it sits on: white
/// on a dark panel, black on a light one, as the desktop portal's colour
/// scheme says (`tray_logic::linux_light_panel`), asked once and then
/// followed through the portal's `SettingChanged`, on a thread of its own.
/// The glyph had been white everywhere, invisible on KDE Plasma's default
/// light panel and on light XFCE, Cinnamon and MATE themes.
#[cfg(all(desktop, unix, not(target_os = "macos")))]
fn follow_panel(app: AppHandle) {
    use zbus::zvariant::OwnedValue;

    use crate::window_frame::{APPEARANCE, COLOR_SCHEME};

    const SETTINGS: &str = "org.freedesktop.portal.Settings";
    let spawned = std::thread::Builder::new().name("tray-panel".into()).spawn(move || {
        let desktop = std::env::var("XDG_CURRENT_DESKTOP").unwrap_or_default();
        let paint = |scheme: Option<u32>| set_light(&app, tray_logic::linux_light_panel(scheme, &desktop));
        // The kept session connection (bus.rs), with zbus's own match (L-8):
        // no connection and executor thread of this watcher's own.
        use crate::bus::{Event, SESSION, follow};
        let rule = || Ok(zbus::MatchRule::builder().msg_type(zbus::message::Type::Signal).interface(SETTINGS)?.member("SettingChanged")?.arg(0, APPEARANCE)?.build());
        let mut heard = false;
        follow(&SESSION, None, rule, |event| match event {
            Event::Up(..) => {
                heard = true;
                paint(crate::window_frame::color_scheme());
            }
            Event::Signal(msg) => {
                if let Ok((namespace, key, value)) = msg.body().deserialize::<(String, String, OwnedValue)>() {
                    if namespace == APPEARANCE && key == COLOR_SCHEME {
                        paint(crate::window_frame::portal_u32(&value));
                    }
                }
            }
            Event::Gone => {}
        });
        if !heard {
            paint(None);
        }
    });
    if let Err(err) = spawned {
        eprintln!("anotherim: the panel's colours are not followed: {err}");
    }
}

/// The glyph redrawn for a light panel or a dark one, its badge kept;
/// nothing when it already is.
#[cfg(all(desktop, unix, not(target_os = "macos")))]
fn set_light(app: &AppHandle, light: bool) {
    // Drawn under the lock, set after it, as `tray_unread` does.
    let (ui, px, size) = {
        let tray = app.state::<Tray>();
        let Ok(mut built) = tray.built.lock() else { return };
        let Some(b) = built.as_mut() else { return };
        if b.light == light {
            return;
        }
        let Some((base, _)) = base_icon(b.size, light) else { return };
        b.light = light;
        b.base = base;
        (b.ui.clone(), tray_logic::compose(&b.base, b.size, b.badge, b.paint), b.size)
    };
    ui.set_picture(px, size);
}
