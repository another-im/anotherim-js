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
//! latter back, and from the next start on Linux too where nothing could
//! draw it now -- GNOME on Wayland, whose compositor draws no title bars,
//! with the window made without GTK's own (`frame_logic::system_frame_live`).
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
//! On Linux the main window is made here too, with an alpha channel
//! (`transparent`) where the page draws its title bar (none under the
//! system's, nor with `ANOTHERIM_OPAQUE=1`; its webview painted opaque
//! whenever no frame is drawn, `linux::shape`), so that while it floats the page can draw it as a
//! libadwaita window: rounded corners, a soft shadow in a margin round it
//! and a hairline edge, all gone while it is maximised, full screen or
//! tiled (`frame_logic::draws_frame`). GDK tells the tiled state, which
//! Tauri does not, so it is watched here and handed to the page
//! (`FRAME_STATE_EVENT`, `Status::tiled`), and while the frame is drawn the
//! window takes the pointer only over itself and its resize edges
//! (`frame_logic::input_rect`), so a click on the rest of the shadow
//! reaches what is behind. The margin is declared to the compositor as the
//! window's frame extents (`gdk_window_set_shadow_width`, as GtkWindow does
//! for its own client-side decorations: `_GTK_FRAME_EXTENTS` on X11,
//! `xdg_surface.set_window_geometry` on Wayland, `frame_logic::
//! frame_extents`), so mutter takes the body inside it for the window --
//! Blur my Shell's blur and tint, snapping, tiling, the window's screenshot
//! and its Alt+Tab preview -- and not the whole transparent surface (else
//! Blur my Shell draws a big frame round the window).
//! They are declared again on every change of the frame, from the window
//! state event, the size allocation, the compositor and the setting, and
//! are none while the window is maximised, full screen or tiled. GDK adds
//! the extents in force to each size the compositor configures, but keeps
//! the window's geometry when they change, so a maximised window that
//! declares none the moment its state says so is the compositor's size
//! again, as GtkWindow's is. On Wayland tao gives every window a header
//! bar of its own as GTK's title bar, which makes GTK draw the frame
//! itself and set the extents too, to none, on every allocation; so the
//! window is made hidden and that header bar taken off before it is shown
//! (`build_main`, `linux::bare`). A window started with the system's title
//! bar keeps tao's (GNOME's Wayland draws no title bars, and GTK's is the
//! one there), and with the setting turned off keeps its margin undeclared
//! until the next start (`frame_logic::declares_extents`); a window made
//! without it gets the system's title bar from the next start there
//! (`frame_logic::system_frame_live`). Where the compositor draws title
//! bars (KDE's Wayland) tao's header bar stays, as before, with the margin
//! undeclared: without it GDK would ask for the compositor's title bar. Without a compositor (X11 alone) the page
//! draws no frame, declares none, and the window is square, as GTK's are
//! there.
//!
//! On Windows the shell paints the native title bar and border in the
//! page's colours (`window_caption`; Windows 11's DWM caption, caption text
//! and border colours, and its dark title bar's buttons), so the system's
//! frame -- light, or the accent colour where "Show accent colour on title
//! bars and window borders" is on -- does not stand round a window drawn
//! in Night, and the webview's background is the page's, so a resize shows
//! no white edge before the page catches up.
//!
//! On Windows the main window is made here as well, hidden, so it can be
//! put back where it was before it is shown (`win_place`, main_place.rs).
//!
//! The setting is kept in `window.json` in the app's config directory.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, Ordering};

use serde::Serialize;
use tauri::{AppHandle, Manager, State};

use crate::frame_logic;

const MAIN_WINDOW: &str = "main";

/// Told to the page when something only the shell sees changes whether it
/// draws the frame (the window tiled or not, the compositor come or gone);
/// it reads `window_frame` again.
#[cfg(all(unix, not(target_os = "macos"), not(target_os = "android")))]
const FRAME_STATE_EVENT: &str = "window-frame-state";

pub struct WindowFrame {
    path: PathBuf,
    system_title_bar: AtomicBool,
    /// The window was made with macOS's overlay title bar (fixed at start).
    overlay: bool,
    /// The room the traffic lights take, measured once they were laid out
    /// (`unified_title_bar`); `None` without the overlay or where it could
    /// not be measured, and the page keeps its own.
    traffic_lights: Option<f64>,
    /// The window was made with an alpha channel (Linux, fixed at start):
    /// only under the page's title bar, and not with `ANOTHERIM_OPAQUE=1`
    /// (`frame_logic::use_transparent`).
    alpha: bool,
    /// Each page window's own state, by label: the main window's and those
    /// beside it (page_window.rs), which are dressed alike (`dress_page`).
    windows: Mutex<HashMap<String, Own>>,
    /// The screen composites, so what the alpha channel leaves out shows
    /// what is behind (always on Wayland; X11 needs a compositing manager).
    composited: AtomicBool,
    /// The margin may be declared as the window's frame extents (Linux):
    /// GTK did not make the window client-decorated itself, as it does for
    /// one with tao's header bar on Wayland -- made with the system's title
    /// bar, or where the compositor draws title bars (`linux::bare`) -- and
    /// whose extents it then sets on every allocation
    /// (`frame_logic::declares_extents`).
    #[cfg_attr(not(all(unix, not(target_os = "macos"), not(target_os = "android"))), allow(dead_code))]
    extents: bool,
    /// "Use the system title bar" can be turned on while the app runs
    /// (`frame_logic::system_frame_live`); otherwise it is kept for the
    /// next start and the page's title bar stays until then (`held`).
    live: bool,
    /// The setting is on but the page keeps drawing the title bar until
    /// the next start (`frame_logic::holds_title_bar`).
    held: AtomicBool,
}

/// A page window's own part of the frame.
#[derive(Default)]
struct Own {
    /// GDK says the window is tiled (GNOME's half tiling and the like).
    tiled: bool,
    /// What the webview's background was last set to on a window with an
    /// alpha channel: 0 as made (transparent), 1 transparent, 2 opaque
    /// (`frame_logic::view_opaque`, `linux::shape`).
    #[cfg_attr(not(all(unix, not(target_os = "macos"), not(target_os = "android"))), allow(dead_code))]
    view: u8,
}

impl WindowFrame {
    fn load(app: &AppHandle) -> Self {
        let path = crate::config_file::path(app, "window.json");
        let on = std::fs::read_to_string(&path).map(|t| frame_logic::parse_settings(&t)).unwrap_or(false);
        Self {
            path,
            system_title_bar: AtomicBool::new(on),
            overlay: frame_logic::use_overlay(MACOS, on),
            traffic_lights: None,
            alpha: false,
            windows: Mutex::new(HashMap::new()),
            composited: AtomicBool::new(false),
            extents: false,
            live: true,
            held: AtomicBool::new(false),
        }
    }

    /// The page draws the title bar now: the setting is off, or it was
    /// turned on where that waits for the next start.
    fn csd(&self) -> bool {
        frame_logic::use_csd(LINUX, self.system_title_bar.load(Ordering::SeqCst)) || self.held.load(Ordering::SeqCst)
    }

    /// The window can show what is behind it where the page leaves it clear.
    fn transparent(&self) -> bool {
        self.alpha && self.composited.load(Ordering::SeqCst)
    }

    /// Whether GDK says page window `label` is tiled.
    fn tiled(&self, label: &str) -> bool {
        self.windows.lock().ok().and_then(|m| m.get(label).map(|o| o.tiled)).unwrap_or(false)
    }

    /// `f` on page window `label`'s own state, made as it is when missing.
    #[cfg_attr(not(all(unix, not(target_os = "macos"), not(target_os = "android"))), allow(dead_code))]
    fn with_own<T>(&self, label: &str, f: impl FnOnce(&mut Own) -> T) -> Option<T> {
        self.windows.lock().ok().map(|mut m| f(m.entry(label.to_owned()).or_default()))
    }

    /// Page window `label` is gone.
    pub(crate) fn forget(&self, label: &str) {
        if let Ok(mut m) = self.windows.lock() {
            m.remove(label);
        }
    }

    fn save(&self) {
        let text = frame_logic::settings_text(self.system_title_bar.load(Ordering::SeqCst));
        let _ = crate::config_file::save(&self.path, text.as_bytes(), false);
    }
}

const LINUX: bool = cfg!(all(unix, not(target_os = "macos"), not(target_os = "android")));
const MACOS: bool = cfg!(target_os = "macos");
const WINDOWS: bool = cfg!(target_os = "windows");

/// Before the app is built (`app.rs`'s `run`): on macOS and Linux the main
/// window is not made from the config but by `setup`, which knows the
/// setting (macOS) and gives it its alpha channel (Linux).
pub fn prepare<R: tauri::Runtime>(context: &mut tauri::Context<R>) {
    if !MACOS && !LINUX && !WINDOWS {
        return;
    }
    for w in context.config_mut().app.windows.iter_mut().filter(|w| w.label == MAIN_WINDOW) {
        w.create = false;
    }
}

/// Loads the setting, then makes the main window: with the overlay title
/// bar unless the setting is on (macOS); with an alpha channel, and without
/// the window manager's frame when the app draws its own (Linux). Called
/// from `app.rs`'s setup, before anything else looks for the window, or
/// once a push start is clicked (`rise`), when `chat` names the account and
/// the chat its page opens at start. An error is a window that could not be
/// made.
pub fn setup(app: &AppHandle, chat: Option<(String, String)>) -> Result<(), String> {
    let mut frame = WindowFrame::load(app);
    // `ANOTHERIM_OPAQUE=1` (Linux): the main window without an alpha channel
    // whatever the title bar, so the idle cost of the ARGB surface and the
    // transparent webview can be measured against the same page. The page
    // then draws square edges and no
    // shadow, as without a compositor.
    let opaque = LINUX && frame_logic::opaque_asked(std::env::var(frame_logic::OPAQUE_VAR).ok().as_deref());
    if opaque {
        eprintln!("anotherim: {}=1: the main window is opaque, no rounded corners or shadow", frame_logic::OPAQUE_VAR);
    }
    // Under the system's title bar nothing is drawn transparent: no alpha
    // channel. "Use the system title bar" turned off while the app runs then
    // draws the page's title bar square, without a shadow, until the next start.
    frame.alpha = frame_logic::use_transparent(LINUX, frame.csd(), opaque);
    if MACOS || LINUX || WINDOWS {
        frame.traffic_lights = build_main(app, frame.overlay, frame.alpha, frame.csd(), chat).map_err(|e| e.to_string())?;
    }
    #[cfg(all(unix, not(target_os = "macos"), not(target_os = "android")))]
    if let Some(w) = app.get_webview_window(MAIN_WINDOW) {
        let made = linux::made(&w);
        NATIVE_WAYLAND.store(made.wayland, Ordering::SeqCst);
        frame.extents = frame_logic::declares_extents(made.gtk_csd);
        frame.live = frame_logic::system_frame_live(made.wayland, made.gtk_csd, made.prefers_ssd);
        linux::watch(app, &w, &frame);
        linux::follow(app, &w);
        linux::touch_resize(app, &w);
    }
    app.manage(frame);
    Ok(())
}

/// The main window from its config, with macOS's overlay title bar when
/// asked: transparent and over the page, no title, the traffic lights where
/// they sit centred in the page's header bars. On Linux with an alpha
/// channel (`alpha`), the window and the webview transparent, and with no
/// frame when the app draws its own (`csd`), from the first frame on, and
/// with Tauri's drag-and-drop handler on (`files.rs`, `NATIVE_DROPS`).
/// Otherwise it is the config's window as it stands (Tauri's visible title
/// bar).
fn build_main(app: &AppHandle, overlay: bool, alpha: bool, csd: bool, chat: Option<(String, String)>) -> tauri::Result<Option<f64>> {
    let Some(mut config) = app.config().app.windows.iter().find(|w| w.label == MAIN_WINDOW).cloned() else {
        return Ok(None);
    };
    config.create = true;
    // The chat the page opens once up (ui/src/boot.ts, `chat` and `acc`),
    // and a start without the user's custom CSS (`--no-custom-css` or
    // `ANOTHERIM_NO_CUSTOM_CSS=1`; ui/src/state/custom-css.ts, `nocss`).
    let args: Vec<String> = crate::args::shell_flags();
    let nocss = frame_logic::no_custom_css_asked(&args, std::env::var(frame_logic::NO_CUSTOM_CSS_VAR).ok().as_deref());
    if let (true, tauri::WebviewUrl::App(path)) = (chat.is_some() || nocss, &config.url) {
        let query = tauri::Url::parse("app:/")
            .map(|mut u| {
                if let Some((acc, jid)) = &chat {
                    u.query_pairs_mut().append_pair("acc", acc).append_pair("chat", jid);
                }
                if nocss {
                    u.query_pairs_mut().append_pair("nocss", "1");
                }
                u.query().unwrap_or_default().to_owned()
            })
            .unwrap_or_default();
        let page = if path.as_os_str().is_empty() { "index.html".into() } else { path.to_string_lossy().into_owned() };
        config.url = tauri::WebviewUrl::App(format!("{page}?{query}").into());
    }
    if overlay {
        config.title_bar_style = tauri::TitleBarStyle::Overlay;
        config.hidden_title = true;
    }
    // Never on macOS, where Tauri's `transparent` needs the private-API
    // feature this crate does not enable; `alpha` is Linux's alone.
    if alpha && !MACOS {
        config.transparent = true;
    }
    if csd {
        config.decorations = false;
    }
    // Shown once made, on Linux with the page's title bar: on Wayland tao
    // gives every window a header bar of its own as GTK's title bar, which
    // makes GTK draw the window's frame itself (client-side decorations,
    // for good once the window is realised) and set its frame extents on
    // every allocation -- to none, the window being undecorated -- over
    // the margin declared here (`linux::shape`). Made hidden, the header
    // bar is taken off before GTK realises the window (`linux::bare`).
    let show = LINUX && csd && config.visible;
    if show {
        config.visible = false;
    }
    // Files dropped on the window are the shell's to take on Linux, where
    // WebKitGTK no longer gives the page their contents (files.rs,
    // `NATIVE_DROPS`); the config leaves drops to the page elsewhere.
    if crate::files::NATIVE_DROPS {
        config.drag_drop_enabled = true;
    }
    // Windows: made hidden, put where it was last (main_place.rs), then
    // shown -- unless the start keeps it hidden (autostart, a push), where
    // app.rs's hide would otherwise follow a flash of it.
    let place = WINDOWS && config.visible;
    if place {
        config.visible = false;
    }
    let window = own_webview_data(tauri::WebviewWindowBuilder::from_config(app, &config)?).build()?;
    if show {
        #[cfg(all(unix, not(target_os = "macos"), not(target_os = "android")))]
        linux::bare(&window);
        window.show()?;
    }
    #[cfg(target_os = "windows")]
    if place {
        let size = win_place::restore(app, &window);
        if !crate::background::started_in_background() && !crate::app::started_for_a_push() {
            window.show()?;
            // Should Windows have told of the other screen's scale only now.
            if let Some(size) = size.filter(|s| window.inner_size().is_ok_and(|now| now != *s)) {
                let _ = window.set_size(size);
            }
        }
    }
    #[cfg(target_os = "macos")]
    keep_frame(&window);
    #[cfg(target_os = "macos")]
    if overlay {
        return Ok(unified_title_bar(&window));
    }
    let _ = window;
    Ok(None)
}

/// The main window back where it was at the last quit, and kept there from
/// now on by AppKit itself (in the app's defaults, across displays), under
/// `frame_logic::main_frame_name`. The first start, with nothing
/// kept, keeps the config's size and place.
#[cfg(target_os = "macos")]
fn keep_frame(window: &tauri::WebviewWindow) {
    use objc2_app_kit::NSWindow;
    use objc2_foundation::NSString;

    let Ok(ptr) = window.ns_window() else { return };
    // SAFETY: Tauri's NSWindow for this window, alive while `window` is;
    // `setup` runs on the main thread, as AppKit wants.
    let ns: &NSWindow = unsafe { &*(ptr as *const NSWindow) };
    let name = NSString::from_str(&frame_logic::main_frame_name(crate::profile::current().as_deref()));
    ns.setFrameUsingName(&name);
    ns.setFrameAutosaveName(&name);
}

/// Every webview window of an instance with a store of its own keeps its
/// WebView2 data beside that store (profile.rs `webview_dir`): Windows
/// only, where every window of one process must name the same folder.
/// Linux's WebKit data, macOS's and Android's stay as they are. Not
/// desktop-only: the main window is made through it on Android too.
pub(crate) fn own_webview_data<'a, R: tauri::Runtime, M: Manager<R>>(builder: tauri::WebviewWindowBuilder<'a, R, M>) -> tauri::WebviewWindowBuilder<'a, R, M> {
    #[cfg(target_os = "windows")]
    if let Some(dir) = crate::profile::webview_dir() {
        return builder.data_directory(dir);
    }
    builder
}

/// The main window's place on Windows, kept between starts (main_place.rs).
#[cfg(target_os = "windows")]
pub(crate) mod win_place {
    use std::path::PathBuf;
    use std::sync::Mutex;

    use tauri::{AppHandle, PhysicalPosition, PhysicalSize};

    use crate::main_place::{self, Area, Place};

    /// The place as last noted, and whether it changed since it was written.
    static NOTED: Mutex<(Option<Place>, bool)> = Mutex::new((None, false));

    fn path(app: &AppHandle) -> PathBuf {
        crate::config_file::path(app, &main_place::file_name(crate::profile::current().as_deref()))
    }

    /// Before the first show: the kept place and size, maximised if it was.
    /// The place first: on a screen of another scale the window is resized
    /// as it moves there, which after the size changed it at every start.
    /// The size given, for a window not maximised.
    pub(crate) fn restore(app: &AppHandle, window: &tauri::WebviewWindow) -> Option<PhysicalSize<u32>> {
        let kept = std::fs::read_to_string(path(app)).ok().and_then(|t| main_place::from_json(&t));
        let areas: Vec<Area> = app
            .available_monitors()
            .unwrap_or_default()
            .iter()
            .map(|m| {
                let a = m.work_area();
                Area { x: a.position.x, y: a.position.y, w: a.size.width, h: a.size.height }
            })
            .collect();
        if let Ok(mut n) = NOTED.lock() {
            *n = (kept, false);
        }
        let r = main_place::restore(kept, &areas)?;
        let size = PhysicalSize::new(r.size.0, r.size.1);
        if let Some((x, y)) = r.position {
            let _ = window.set_position(PhysicalPosition::new(x, y));
        }
        let _ = window.set_size(size);
        if r.maximized {
            let _ = window.maximize();
        }
        (!r.maximized).then_some(size)
    }

    /// The main window moved or was resized: its place noted.
    pub(crate) fn moved(window: &tauri::Window) {
        let (Ok(pos), Ok(size)) = (window.outer_position(), window.inner_size()) else { return };
        let minimized = window.is_minimized().unwrap_or(false);
        let maximized = window.is_maximized().unwrap_or(false);
        let fullscreen = window.is_fullscreen().unwrap_or(false);
        let Ok(mut n) = NOTED.lock() else { return };
        let now = main_place::noted(n.0, pos.x, pos.y, size.width, size.height, minimized, maximized, fullscreen);
        if now != n.0 {
            *n = (now, true);
        }
    }

    /// Write the place down if it changed: as the app quits, and as the
    /// main window loses the focus or is closed, so a shutdown that never
    /// lets the app quit keeps it too.
    pub(crate) fn save(app: &AppHandle) {
        let Ok(mut n) = NOTED.lock() else { return };
        let (Some(place), true) = *n else { return };
        if crate::config_file::save(&path(app), main_place::to_json(&place).as_bytes(), false).is_ok() {
            n.1 = false;
        }
    }
}

/// An XML console window (console_window.rs) dressed as the main window is:
/// without the window manager's frame where the page draws the title bar
/// (Linux), so the console's own bar, in the app's theme, is its title bar
/// rather than GTK's in the system's; under macOS's overlay title bar where
/// the main window has it. Windows keeps its native frame, as the main
/// window does, and so does every platform with "Use the system title bar"
/// on. No alpha channel: the console draws no libadwaita frame round it.
#[cfg(desktop)]
pub(crate) fn dress_console<'a, R: tauri::Runtime, M: Manager<R>>(
    app: &AppHandle<R>,
    builder: tauri::WebviewWindowBuilder<'a, R, M>,
) -> tauri::WebviewWindowBuilder<'a, R, M> {
    let Some(frame) = app.try_state::<WindowFrame>() else {
        return builder;
    };
    #[cfg(target_os = "macos")]
    let builder = if frame.overlay {
        builder.title_bar_style(tauri::TitleBarStyle::Overlay).hidden_title(true)
    } else {
        builder
    };
    builder.decorations(!frame.csd())
}

/// A call's window (call_window.rs) dressed as the XML console's is on
/// Linux: without the window manager's frame where the page draws the
/// title bar, so the call page's own bar, in the app's theme, is its title
/// bar rather than GTK's header bar in the system's theme. macOS and Windows
/// keep the system's title bar over it, and so does Linux with "Use the
/// system title bar" on. Answers the builder and whether it was made bare
/// (`call_windows::Entry::bare`).
#[cfg(desktop)]
pub(crate) fn dress_call<'a, R: tauri::Runtime, M: Manager<R>>(
    app: &AppHandle<R>,
    builder: tauri::WebviewWindowBuilder<'a, R, M>,
) -> (tauri::WebviewWindowBuilder<'a, R, M>, bool) {
    let bare = LINUX && app.try_state::<WindowFrame>().is_some_and(|f| f.csd());
    if bare { (builder.decorations(false), true) } else { (builder, false) }
}

/// A page window beside the main one (page_window.rs, `window_open`)
/// dressed as the main window is (`build_main`), so it looks and behaves
/// the same: on Linux, where the page draws
/// the title bar, without the window manager's frame and made hidden, so
/// tao's header bar comes off before it is shown (`page_made`), and with
/// the main window's alpha channel, for the same rounded corners and
/// shadow; under macOS's overlay title bar where the main window has it.
/// Windows keeps its native frame, as the main window does. Answers the
/// builder and whether the window is to be shown once made (`page_made`).
#[cfg(desktop)]
pub(crate) fn dress_page<'a, R: tauri::Runtime, M: Manager<R>>(
    app: &AppHandle<R>,
    builder: tauri::WebviewWindowBuilder<'a, R, M>,
) -> (tauri::WebviewWindowBuilder<'a, R, M>, bool) {
    let Some(frame) = app.try_state::<WindowFrame>() else {
        return (builder, false);
    };
    #[cfg(target_os = "macos")]
    let builder = if frame.overlay {
        builder.title_bar_style(tauri::TitleBarStyle::Overlay).hidden_title(true)
    } else {
        builder
    };
    #[cfg(all(unix, not(target_os = "macos"), not(target_os = "android")))]
    let builder = if frame.alpha { builder.transparent(true) } else { builder };
    let csd = LINUX && frame.csd();
    if csd { (builder.decorations(false).visible(false), true) } else { (builder, false) }
}

/// An app window (apphost.rs) dressed as the main window is, so the app's
/// header is its one title bar: on Linux without the window manager's frame
/// and made hidden, tao's header bar coming off before it is first shown
/// (`app_show`); under macOS's overlay title bar where the main window has
/// it. No alpha channel: no rounded corners, no shadow.
#[cfg(desktop)]
pub(crate) fn dress_app<'a, R: tauri::Runtime, M: Manager<R>>(
    app: &AppHandle<R>,
    builder: tauri::WebviewWindowBuilder<'a, R, M>,
) -> tauri::WebviewWindowBuilder<'a, R, M> {
    let builder = dress_console(app, builder);
    if LINUX { builder.visible(false) } else { builder }
}

/// An app window, made (`dress_app`): its touches and presses at the edges
/// taken as a console's are, once.
#[cfg(desktop)]
pub(crate) fn app_made(window: &tauri::WebviewWindow) {
    touch_window(window);
    console_made(window);
}

/// An app window shown: as it is opened, and as its app leaves the page it
/// was laid over; `front` false: without asking for the keyboard, the
/// person being busy in the page.
#[cfg(desktop)]
pub(crate) fn app_show(window: &tauri::WebviewWindow, front: bool) {
    let w = window.clone();
    let _ = window.run_on_main_thread(move || {
        #[cfg(all(unix, not(target_os = "macos"), not(target_os = "android")))]
        if !w.is_decorated().unwrap_or(true) {
            linux::bare(&w);
        }
        #[cfg(all(unix, not(target_os = "macos"), not(target_os = "android")))]
        if let Ok(gtk_window) = w.gtk_window() {
            gtk::prelude::GtkWindowExt::set_focus_on_map(&gtk_window, front);
        }
        #[cfg(not(all(unix, not(target_os = "macos"), not(target_os = "android"))))]
        let _ = front;
        let _ = w.show();
    });
}

/// A page window beside the main one, made (`dress_page`): on Linux its
/// header bar taken off and the window shown when it was made hidden
/// (`show`), its state, size and touches followed as the main window's
/// are (`linux::follow`, `linux::touch_resize`); under the overlay, the
/// traffic lights laid out as the main window's are (`unified_title_bar`).
/// On the main thread.
#[cfg(desktop)]
pub(crate) fn page_made(window: &tauri::WebviewWindow, show: bool) {
    let w = window.clone();
    let _ = window.run_on_main_thread(move || {
        let _ = show;
        #[cfg(all(unix, not(target_os = "macos"), not(target_os = "android")))]
        {
            let app = w.app_handle().clone();
            if show {
                linux::bare(&w);
                let _ = w.show();
            }
            linux::follow(&app, &w);
            linux::touch_resize(&app, &w);
        }
        #[cfg(target_os = "macos")]
        if w.app_handle().try_state::<WindowFrame>().is_some_and(|f| f.overlay) {
            let _ = unified_title_bar(&w);
        }
        #[cfg(not(any(target_os = "macos", all(unix, not(target_os = "android")))))]
        let _ = w;
    });
}

/// An XML console window, made (`dress_console`): under the overlay, the
/// traffic lights laid out as the main window's are (`unified_title_bar`,
/// on the main thread), centred in the console's bar of the header bars'
/// height.
#[cfg(desktop)]
pub(crate) fn console_made(window: &tauri::WebviewWindow) {
    #[cfg(target_os = "macos")]
    if window.app_handle().try_state::<WindowFrame>().is_some_and(|f| f.overlay) {
        let w = window.clone();
        let _ = window.run_on_main_thread(move || {
            let _ = unified_title_bar(&w);
        });
    }
    #[cfg(not(target_os = "macos"))]
    let _ = window;
}

/// The overlay's traffic lights, as macOS lays them out in a window with a
/// unified toolbar: an empty `NSToolbar` (no items, no separator, the title
/// hidden) makes the title bar the page's 52px header bars' height, and
/// macOS itself puts the buttons in its middle and 20-odd px in, on every
/// layout, so nothing moves while the window is resized or dragged. (Tauri's
/// `trafficLightPosition` is applied by tao and wry from a view's
/// `drawRect:`, which macOS 27 no longer calls for them, and moving the
/// buttons after macOS has laid them out makes them jump while the window
/// is resized or moved.)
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

/// GDK's Wayland backend draws the windows (Linux, read at `setup`), where
/// xdg-shell lets no client place a window, read where it is, or keep it
/// above the others: the call window's tile cannot go to a
/// corner, snap or be pinned, and its place is not worth keeping.
static NATIVE_WAYLAND: AtomicBool = AtomicBool::new(false);

/// Whether the windows are on native Wayland (`NATIVE_WAYLAND`).
pub fn native_wayland() -> bool {
    NATIVE_WAYLAND.load(Ordering::SeqCst)
}

/// What the display lets the app do with its windows, for the page.
#[derive(Serialize)]
pub struct DisplayCaps {
    /// The app can place a window, read its place and keep it above the
    /// others: the call tile's corner, its snap and the pin. False on
    /// native Wayland.
    can_place: bool,
    /// Native Wayland (Linux).
    wayland: bool,
}

/// What the display lets the app do with its windows (`DisplayCaps`); the
/// call window's page hides the pin and does not snap the tile without
/// `can_place`.
#[tauri::command]
pub fn display_caps() -> DisplayCaps {
    let wayland = native_wayland();
    DisplayCaps { can_place: !wayland, wayland }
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
    /// The window can show what is behind it: the page may draw rounded
    /// corners and a shadow round it (Linux, with a compositor).
    transparent: bool,
    /// GDK says the window is tiled: square, no shadow, as when maximised.
    tiled: bool,
    /// Turning the system's title bar on takes effect from the next start
    /// (Linux, where the compositor draws none and GTK's own cannot be put
    /// on a window made without it: GNOME on Wayland).
    next_start: bool,
    /// The shell paints the system's title bar and border in the page's
    /// colours when told them (`window_caption`; Windows, and macOS's
    /// appearance and background).
    caption: bool,
}

fn status(frame: &WindowFrame, label: &str) -> Status {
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
        transparent: frame.transparent(),
        tiled: frame.tiled(label),
        next_start: LINUX && !frame.live,
        caption: frame_logic::paints_caption(WINDOWS, MACOS),
    }
}

/// The asking window's: a page window's, the main one's and those beside
/// it (page_window.rs, `dress_page`), as it is, tiled or not on its own;
/// for an XML console window (`dress_console`) the title bar as it was
/// made -- the page's own while the window has no frame (Linux), the
/// overlay's (macOS) -- with no alpha channel and never tiled. A call's
/// window has the system's title bar, no overlay and no alpha channel,
/// except that on Linux it may have been made without the system's frame
/// (`dress_call`): then the page draws its title bar, but not on the tile
/// (`call_windows::Entry::draws_title_bar`). Its caption is the system's
/// own (Windows), as before.
#[tauri::command]
pub fn window_frame(window: tauri::WebviewWindow, frame: State<'_, WindowFrame>) -> Status {
    status_of(&window, &frame)
}

/// The same for any window of the app's; an app window (apphost.rs) asks
/// through its own command (`apphost_window`) and is as a console is.
pub(crate) fn status_of(window: &tauri::WebviewWindow, frame: &WindowFrame) -> Status {
    let mut s = status(frame, window.label());
    if crate::console_windows::is_console_label(window.label()) || crate::apphost_logic::is_app_label(window.label()) {
        #[cfg(desktop)]
        {
            s.csd = LINUX && !window.is_decorated().unwrap_or(true);
        }
        s.transparent = false;
        s.tiled = false;
    } else if crate::call_windows::is_call_label(window.label()) {
        s.csd = crate::call_window::CALLS.get(window.label()).is_some_and(|e| e.draws_title_bar());
        s.overlay = false;
        s.traffic_lights_inset = None;
        s.transparent = false;
        s.tiled = false;
        s.caption = false;
    } else if !crate::page_windows::is_page(window.label()) {
        s.csd = false;
        s.overlay = false;
        s.traffic_lights_inset = None;
        s.transparent = false;
        s.tiled = false;
    }
    s
}

/// "Use the system title bar": kept, and the frame put on or taken off now
/// (Linux), or from the next start (macOS, and Linux where the system's
/// title bar cannot come on a window made without it: `held`).
#[tauri::command]
pub fn window_frame_set(app: AppHandle, window: tauri::WebviewWindow, system_title_bar: bool, frame: State<'_, WindowFrame>) -> Result<Status, String> {
    if !LINUX && !MACOS {
        return Err("the title bar is the system's on this platform".into());
    }
    let held = frame_logic::holds_title_bar(system_title_bar, frame.live, frame.csd());
    frame.held.store(held, Ordering::SeqCst);
    frame.system_title_bar.store(system_title_bar, Ordering::SeqCst);
    frame.save();
    if MACOS || held {
        return Ok(status(&frame, window.label()));
    }
    #[cfg(mobile)]
    let _ = app;
    // Every page window's frame, the main one's and those beside it, which
    // are dressed as it is (`dress_page`).
    #[cfg(desktop)]
    for (label, w) in app.webview_windows().into_iter().filter(|(l, _)| crate::page_windows::is_page(l)) {
        w.set_decorations(!frame.csd()).map_err(|e| e.to_string())?;
        // The pointer region follows: all of the window under the system's frame.
        #[cfg(all(unix, not(target_os = "macos"), not(target_os = "android")))]
        {
            let app = app.clone();
            let _ = w.run_on_main_thread(move || {
                if let (Some(w), Some(frame)) = (app.get_webview_window(&label), app.try_state::<WindowFrame>()) {
                    linux::shape(&w, &frame, None);
                }
            });
        }
        #[cfg(not(all(unix, not(target_os = "macos"), not(target_os = "android"))))]
        let _ = label;
    }
    Ok(status(&frame, window.label()))
}

/// The page's colours for the system's title bar round the asking window
/// (`Status::caption`, Windows): the caption's background and its words,
/// the border, each `#rrggbb`, and whether the page is dark (the caption
/// buttons' glyphs, which follow Windows' dark title bar rather than the
/// text colour); and the page's background, which the window and the
/// webview show where the page has not painted yet. Windows 10 takes only
/// the dark title bar, and ignores the colours. On macOS the app's
/// appearance follows `dark` unless the page follows the system (`system`),
/// and the window's background is the page's. Elsewhere nothing.
#[tauri::command]
pub fn window_caption(window: tauri::WebviewWindow, caption: String, text: String, border: String, background: String, dark: bool, system: Option<bool>) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        let _ = system;
        win::paint(&window, &caption, &text, &border, &background, dark)
    }
    #[cfg(target_os = "macos")]
    {
        let _ = (caption, text, border);
        mac::paint(&window, &background, dark, system.unwrap_or(false))
    }
    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    {
        let _ = (window, caption, text, border, background, dark, system);
        Ok(())
    }
}

/// macOS's chrome in the page's theme (`window_caption`): the
/// app's appearance -- app-wide, as tao sets NSApp's -- light or dark as
/// the page is, or the system's again while the page follows it
/// (`frame_logic::mac_appearance`), and the window's and the webview's
/// background the page's, so a resize or a slow first paint shows the
/// theme's colour rather than white.
#[cfg(target_os = "macos")]
mod mac {
    use crate::frame_logic;

    pub fn paint(window: &tauri::WebviewWindow, background: &str, dark: bool, system: bool) -> Result<(), String> {
        let theme = frame_logic::mac_appearance(dark, system).map(|dark| if dark { tauri::Theme::Dark } else { tauri::Theme::Light });
        window.set_theme(theme).map_err(|e| e.to_string())?;
        if let Some(c) = frame_logic::colorref(background) {
            let (r, g, b) = frame_logic::rgb_of(c);
            window.set_background_color(Some(tauri::window::Color(r, g, b, 255))).map_err(|e| e.to_string())?;
        }
        Ok(())
    }
}

/// Windows' native frame in the page's colours (`window_caption`).
#[cfg(target_os = "windows")]
mod win {
    use std::ffi::c_void;

    use windows::Win32::Foundation::{COLORREF, HWND};
    use windows::Win32::Graphics::Dwm::{DWMWA_BORDER_COLOR, DWMWA_CAPTION_COLOR, DWMWA_TEXT_COLOR, DWMWA_USE_IMMERSIVE_DARK_MODE, DwmSetWindowAttribute};

    use crate::frame_logic;

    pub fn paint(window: &tauri::WebviewWindow, caption: &str, text: &str, border: &str, background: &str, dark: bool) -> Result<(), String> {
        let hwnd = window.hwnd().map_err(|e| e.to_string())?;
        let hwnd = HWND(hwnd.0);
        let dark: i32 = dark.into();
        // SAFETY: the window's own HWND, alive while `window` is; each value
        // is the size DWM reads for its attribute (a BOOL, a COLORREF). A
        // failure (an attribute older Windows does not know) leaves that
        // part of the frame as it was.
        unsafe {
            let _ = DwmSetWindowAttribute(hwnd, DWMWA_USE_IMMERSIVE_DARK_MODE, (&dark as *const i32).cast::<c_void>(), std::mem::size_of::<i32>() as u32);
            for (attribute, colour) in [(DWMWA_CAPTION_COLOR, caption), (DWMWA_TEXT_COLOR, text), (DWMWA_BORDER_COLOR, border)] {
                if let Some(c) = frame_logic::colorref(colour) {
                    let c = COLORREF(c);
                    let _ = DwmSetWindowAttribute(hwnd, attribute, (&c as *const COLORREF).cast::<c_void>(), std::mem::size_of::<COLORREF>() as u32);
                }
            }
        }
        if let Some(c) = frame_logic::colorref(background) {
            let (r, g, b) = frame_logic::rgb_of(c);
            window.set_background_color(Some(tauri::window::Color(r, g, b, 255))).map_err(|e| e.to_string())?;
        }
        Ok(())
    }
}

/// Move the calling window by the finger dragging the page's title bar,
/// or a call's tile (Linux; elsewhere nothing): `linux::touch_move`, on the
/// main thread, where GTK keeps the touch. The window the page is in, not
/// the main one: a call window and an XML console window take their own
/// touches too (`touch_window`).
#[tauri::command]
pub fn window_touch_move(window: tauri::WebviewWindow) {
    #[cfg(all(unix, not(target_os = "macos"), not(target_os = "android")))]
    {
        let app = window.app_handle().clone();
        let label = window.label().to_owned();
        let _ = window.run_on_main_thread(move || linux::touch_move(&app, &label));
    }
    #[cfg(not(all(unix, not(target_os = "macos"), not(target_os = "android"))))]
    let _ = window;
}

/// A window of the app's besides the main one, made (a call's, an XML
/// console's): its touches taken as the main window's are (`setup`,
/// `linux::touch_resize`), so a finger on its edges starts one resize, only
/// where it has no system frame and can be resized, and a finger anywhere
/// else goes to the page, kept for the move the page may ask for
/// (`window_touch_move`). Without it tao's and tauri-runtime-wry's own
/// handlers resized an undecorated window whenever a dragging finger came
/// within 5px of its border, and nothing moved it. Linux; elsewhere nothing.
#[cfg(desktop)]
pub(crate) fn touch_window(window: &tauri::WebviewWindow) {
    #[cfg(all(unix, not(target_os = "macos"), not(target_os = "android")))]
    {
        let app = window.app_handle().clone();
        let w = window.clone();
        let _ = window.run_on_main_thread(move || linux::touch_resize(&app, &w));
    }
    #[cfg(not(all(unix, not(target_os = "macos"), not(target_os = "android"))))]
    let _ = window;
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

/// The desktop portal's colour scheme (`org.freedesktop.appearance`
/// `color-scheme`: 0 no preference, 1 dark, 2 light), for the tray's glyph
/// (tray.rs); none off Linux or without a portal. Off the main thread: the
/// portal may have to be started first.
#[cfg(all(unix, not(target_os = "macos"), not(target_os = "android")))]
pub(crate) fn color_scheme() -> Option<u32> {
    portal::read_u32(APPEARANCE, COLOR_SCHEME)
}

/// The namespace and key of the portal's colour scheme.
#[cfg(all(unix, not(target_os = "macos"), not(target_os = "android")))]
pub(crate) const APPEARANCE: &str = "org.freedesktop.appearance";
#[cfg(all(unix, not(target_os = "macos"), not(target_os = "android")))]
pub(crate) const COLOR_SCHEME: &str = "color-scheme";

/// A u32 in a portal's value (a `SettingChanged`'s), through variants.
#[cfg(all(unix, not(target_os = "macos"), not(target_os = "android")))]
pub(crate) fn portal_u32(v: &zbus::zvariant::Value<'_>) -> Option<u32> {
    portal::u32_of(v)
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
    use zbus::zvariant::{OwnedValue, Value};

    const DEST: &str = "org.freedesktop.portal.Desktop";
    const PATH: &str = "/org/freedesktop/portal/desktop";
    const IFACE: &str = "org.freedesktop.portal.Settings";
    const NAMESPACE: &str = "org.gnome.desktop.wm.preferences";

    /// One string key of the namespace: `ReadOne` (version 2 of the
    /// interface), else the older `Read`, whose answer is a variant in a
    /// variant.
    pub fn read(key: &str) -> Option<String> {
        let conn = crate::bus::session().ok()?;
        let ask = |method: &str| {
            conn.call_method(Some(DEST), PATH, Some(IFACE), method, &(NAMESPACE, key))
                .ok()
                .and_then(|m| m.body().deserialize::<OwnedValue>().ok())
        };
        let value = ask("ReadOne").or_else(|| ask("Read"))?;
        string_of(&value)
    }

    /// One unsigned key of another namespace (`org.freedesktop.appearance`
    /// `color-scheme`), as `read` asks it.
    pub fn read_u32(namespace: &str, key: &str) -> Option<u32> {
        let conn = crate::bus::session().ok()?;
        let ask = |method: &str| {
            conn.call_method(Some(DEST), PATH, Some(IFACE), method, &(namespace, key))
                .ok()
                .and_then(|m| m.body().deserialize::<OwnedValue>().ok())
        };
        let value = ask("ReadOne").or_else(|| ask("Read"))?;
        u32_of(&value)
    }

    /// A u32 in a value, through variants.
    pub fn u32_of(v: &Value<'_>) -> Option<u32> {
        match v {
            Value::U32(n) => Some(*n),
            Value::Value(inner) => u32_of(inner),
            _ => None,
        }
    }

    fn string_of(v: &Value<'_>) -> Option<String> {
        match v {
            Value::Str(s) => Some(s.as_str().to_owned()),
            Value::Value(inner) => string_of(inner),
            _ => None,
        }
    }
}

/// GTK's side of the frame on Linux: the tiled state and the compositor,
/// which Tauri does not tell, and the window's pointer region.
#[cfg(all(unix, not(target_os = "macos"), not(target_os = "android")))]
mod linux {
    use std::sync::atomic::Ordering;

    use gtk::prelude::*;
    use tauri::{AppHandle, Emitter, Manager};

    use super::{FRAME_STATE_EVENT, WindowFrame};
    use crate::frame_logic;

    /// Takes tao's header bar (Wayland's) off a window GTK has not realised
    /// yet, which then is not client-decorated: no frame of GTK's, and
    /// the frame extents are the shell's to declare. Where the compositor
    /// draws title bars (KDE's), the header bar stays: a window without
    /// GTK's frame would get the compositor's over the page's (GDK
    /// announces server-side decorations for it). A window already
    /// realised is left as it is (unrealising it would take the webview's
    /// surface with it), and `made` says so.
    pub fn bare(window: &tauri::WebviewWindow) {
        let Ok(gtk_window) = window.gtk_window() else {
            return;
        };
        let display = gtk::prelude::WidgetExt::display(&gtk_window);
        if !is_wayland(&display) || prefers_ssd(&display) {
            return;
        }
        if !gtk_window.is_realized() && gtk_window.titlebar().is_some() {
            gtk_window.set_titlebar(None::<&gtk::Widget>);
        }
    }

    fn is_wayland(display: &gtk::gdk::Display) -> bool {
        display.type_().name() == "GdkWaylandDisplay"
    }

    /// How GTK made the main window (`setup`, once it is shown).
    pub struct Made {
        /// GTK draws the window's frame itself (its `csd` or `solid-csd`
        /// style class): it kept tao's header bar (`bare`).
        pub gtk_csd: bool,
        pub wayland: bool,
        /// The Wayland compositor draws title bars (KDE's server
        /// decoration protocol), as GDK reads it.
        pub prefers_ssd: bool,
    }

    pub fn made(window: &tauri::WebviewWindow) -> Made {
        let Ok(gtk_window) = window.gtk_window() else {
            return Made { gtk_csd: false, wayland: false, prefers_ssd: false };
        };
        let style = gtk_window.style_context();
        let gtk_csd = style.has_class("csd") || style.has_class("solid-csd");
        let display = gtk::prelude::WidgetExt::display(&gtk_window);
        let wayland = is_wayland(&display);
        let prefers_ssd = prefers_ssd(&display);
        Made { gtk_csd, wayland, prefers_ssd }
    }

    /// `gdk_wayland_display_prefers_ssd` (GTK 3.22), looked up rather than
    /// linked, for a GDK built without its Wayland backend; false off
    /// Wayland.
    fn prefers_ssd(display: &gtk::gdk::Display) -> bool {
        if !is_wayland(display) {
            return false;
        }
        use std::ffi::{c_char, c_int, c_void};
        use gtk::glib::translate::ToGlibPtr;
        unsafe extern "C" {
            fn dlsym(handle: *mut c_void, symbol: *const c_char) -> *mut c_void;
        }
        // SAFETY: RTLD_DEFAULT (a null handle on glibc and musl) searches
        // the libraries already loaded; the symbol, when there, has this
        // signature, and `display` is a GdkWaylandDisplay (checked above).
        unsafe {
            let f = dlsym(std::ptr::null_mut(), c"gdk_wayland_display_prefers_ssd".as_ptr());
            if f.is_null() {
                return false;
            }
            let f: unsafe extern "C" fn(*mut gtk::gdk::ffi::GdkDisplay) -> c_int = std::mem::transmute(f);
            f(display.to_glib_none().0) != 0
        }
    }

    /// On the main thread, at start (`setup`): reads whether the screen
    /// composites, and follows the compositor from then on.
    pub fn watch(app: &AppHandle, window: &tauri::WebviewWindow, frame: &WindowFrame) {
        let Ok(gtk_window) = window.gtk_window() else {
            return;
        };
        let screen = gtk::prelude::GtkWindowExt::screen(&gtk_window);
        frame.composited.store(screen.as_ref().is_some_and(|s| s.is_composited()), Ordering::SeqCst);
        if let Some(screen) = screen {
            let app = app.clone();
            screen.connect_composited_changed(move |screen| {
                if let Some(frame) = app.try_state::<WindowFrame>() {
                    frame.composited.store(screen.is_composited(), Ordering::SeqCst);
                    reshape(&app, &frame);
                    let _ = app.emit(FRAME_STATE_EVENT, ());
                }
            });
        }
    }

    /// On the main thread, as a page window is made (the main one at
    /// `setup`, one beside it from `super::page_made`): follows its state
    /// and its size from then on.
    pub fn follow(app: &AppHandle, window: &tauri::WebviewWindow) {
        let Ok(gtk_window) = window.gtk_window() else {
            return;
        };
        let label = window.label().to_owned();
        let app_state = app.clone();
        let state_label = label.clone();
        gtk_window.connect_window_state_event(move |_, event| {
            let state = event.new_window_state();
            if let Some(frame) = app_state.try_state::<WindowFrame>() {
                let tiled = frame_logic::tiled(state.bits());
                let was = frame.with_own(&state_label, |o| std::mem::replace(&mut o.tiled, tiled)).unwrap_or(tiled);
                if let Some(w) = app_state.get_webview_window(&state_label) {
                    shape(&w, &frame, Some(state));
                }
                if was != tiled {
                    let _ = app_state.emit(FRAME_STATE_EVENT, ());
                }
            }
            gtk::glib::Propagation::Proceed
        });
        let app_size = app.clone();
        gtk_window.connect_size_allocate(move |_, _| {
            if let (Some(frame), Some(w)) = (app_size.try_state::<WindowFrame>(), app_size.get_webview_window(&label)) {
                shape(&w, &frame, None);
            }
        });
    }

    /// Resizing by touch, one resize per touch. For a window without
    /// the system's frame both tao (on the GtkWindow) and tauri-runtime-wry
    /// (on the webview) start a resize on every touch event within 5px of
    /// the border -- the press, each move and the release, all with the
    /// touch's serial. The first resize makes mutter cancel the touch; the
    /// next one dereferences the cancelled touch's NULL focus and takes
    /// GNOME Shell down (mutter 50, touch_can_grab_surface). One handler of
    /// ours goes on each, and every other `touch-event` handler there is
    /// blocked: once the main loop is idle after setup (tao connects its
    /// own from its event loop, after the window is made), and again at
    /// every touch that begins, so one connected later is caught before it
    /// sees a move. A touch that begins on the page's resize edges
    /// (`frame_logic::resize_edge`) starts one resize and the rest of that
    /// touch is held back, so the request goes out once, with the serial of
    /// a touch mutter has not cancelled. WebKit's own touch handling is the
    /// view's class handler, which no block reaches; every other touch
    /// still goes to the page.
    ///
    /// Per window (`label`): the main window's at start, and each call or
    /// XML console window's as it is made (`super::touch_window`); the
    /// mouse's presses on the edges with them (`take_press`).
    pub fn touch_resize(app: &AppHandle, window: &tauri::WebviewWindow) {
        let label = window.label().to_owned();
        if let Ok(gtk_window) = window.gtk_window() {
            take_touch(app, &label, gtk_window.upcast_ref(), "window");
        }
        let app = app.clone();
        let done = window.with_webview(move |wv| {
            let inner = wv.inner();
            let view: &gtk::Widget = inner.upcast_ref();
            take_touch(&app, &label, view, "webview");
            take_press(&app, &label, view);
        });
        if let Err(err) = done {
            eprintln!("anotherim: a touch at the window's border may resize it more than once, the webview was not reached: {err}");
        }
    }

    /// Resizing by mouse: a press of the first button on the page's resize
    /// edges (`frame_logic::resize_edge`, where `aim-window-frame` draws
    /// them and shows the resize cursor) starts the resize here, from the
    /// press itself, and the page never sees it. Through the page the press
    /// waited for the page's main thread and then for the IPC, and tao's
    /// resize went out with the pointer's position and the current time
    /// once it got there: a press made while the page was busy (the
    /// catch-up and the first paint of the list after a start) was over by
    /// then, and the compositor started nothing. GDK's resize from the
    /// press's own button, time and device does not wait on the page. A
    /// double press is left alone: the first one started the resize.
    fn take_press(app: &AppHandle, label: &str, widget: &gtk::Widget) {
        let app = app.clone();
        let label = label.to_owned();
        widget.connect_button_press_event(move |_, event| {
            let single = event.event_type() == gtk::gdk::EventType::ButtonPress;
            if frame_logic::press_resizes(single, Some(event.button())) && begin_resize(&app, &label, event) {
                gtk::glib::Propagation::Stop
            } else {
                gtk::glib::Propagation::Proceed
            }
        });
    }

    /// Our touch handler on `widget`, the others there blocked from the
    /// next idle on and at every touch that begins.
    fn take_touch(app: &AppHandle, label: &str, widget: &gtk::Widget, name: &'static str) {
        use std::cell::Cell;
        use std::rc::Rc;
        let ours: Rc<Cell<u64>> = Rc::new(Cell::new(0));
        let app = app.clone();
        let label = label.to_owned();
        let mine = ours.clone();
        let id = widget.connect_touch_event(move |w, event| {
            if event.event_type() == gtk::gdk::EventType::TouchBegin {
                block_others(w, mine.get());
            }
            on_touch(&app, &label, event)
        });
        // SAFETY: only read back as the id it is.
        ours.set(unsafe { id.as_raw() } as u64);
        let widget = widget.clone();
        gtk::glib::idle_add_local_once(move || {
            let blocked = block_others(&widget, ours.get());
            if blocked == 0 {
                eprintln!("anotherim: no touch handler of Tauri's found on the {name}");
            }
        });
    }

    /// Blocks every unblocked `touch-event` handler on `widget` but ours;
    /// how many.
    fn block_others(widget: &gtk::Widget, ours: u64) -> u32 {
        use gtk::glib::gobject_ffi;
        use gtk::glib::translate::IntoGlib;
        // SAFETY: a live widget, on the main thread; matching by signal id
        // and unblocked state blocks each other handler once, and ours is
        // let go again straight after.
        unsafe {
            let object: *mut gobject_ffi::GObject = widget.as_ptr().cast();
            let signal = gobject_ffi::g_signal_lookup(c"touch-event".as_ptr(), gtk::Widget::static_type().into_glib());
            let n = gobject_ffi::g_signal_handlers_block_matched(
                object.cast(),
                gobject_ffi::G_SIGNAL_MATCH_ID | gobject_ffi::G_SIGNAL_MATCH_UNBLOCKED,
                signal,
                0,
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                std::ptr::null_mut(),
            );
            if ours != 0 {
                gobject_ffi::g_signal_handler_unblock(object, ours as _);
            }
            n.saturating_sub(u32::from(ours != 0))
        }
    }

    /// The first finger down on a window, for a move its page asks for
    /// (`touch_move`).
    struct Touch {
        /// The window it is down on.
        label: String,
        sequence: usize,
        device: gtk::gdk::Device,
        root: (f64, f64),
        time: u32,
        moved: bool,
    }

    thread_local! {
        /// The touch a resize was started for (its GDK sequence), whose
        /// moves and release are kept from the page and from the window.
        static RESIZING: std::cell::Cell<usize> = const { std::cell::Cell::new(0) };
        /// The first finger down on each window that has one down.
        static TOUCH: std::cell::RefCell<Vec<Touch>> = const { std::cell::RefCell::new(Vec::new()) };
    }

    fn on_touch(app: &AppHandle, label: &str, event: &gtk::gdk::Event) -> gtk::glib::Propagation {
        use gtk::gdk::EventType;
        use gtk::glib::Propagation;
        use gtk::glib::translate::ToGlibPtr;
        // Our handler is the page's only one for a touch (`block_others`).
        if event.event_type() == EventType::TouchBegin && crate::page_windows::is_page(label) {
            crate::apphost::overlay::page_used();
        }
        let sequence = event.event_sequence().map_or(0, |s| {
            let ptr: *const gtk::gdk::ffi::GdkEventSequence = s.to_glib_none().0;
            ptr as usize
        });
        let held = sequence != 0 && RESIZING.get() == sequence;
        match event.event_type() {
            EventType::TouchBegin if begin_resize(app, label, event) => {
                RESIZING.set(sequence);
                return Propagation::Stop;
            }
            EventType::TouchUpdate if held => return Propagation::Stop,
            EventType::TouchEnd | EventType::TouchCancel if held => {
                RESIZING.set(0);
                return Propagation::Stop;
            }
            _ => {}
        }
        // Every other touch goes on to the page; the window's first finger
        // is kept while it is down, for a move the page may ask for.
        TOUCH.with_borrow_mut(|touches| match event.event_type() {
            EventType::TouchBegin if sequence != 0 && !touches.iter().any(|t| t.label == label) => {
                if let (Some(device), Some(root)) = (event.device(), event.root_coords()) {
                    touches.push(Touch { label: label.to_owned(), sequence, device, root, time: event.time(), moved: false });
                }
            }
            EventType::TouchUpdate => {
                if let (Some(t), Some(root)) = (touches.iter_mut().find(|t| t.label == label && t.sequence == sequence), event.root_coords()) {
                    t.root = root;
                    t.time = event.time();
                }
            }
            EventType::TouchEnd | EventType::TouchCancel => {
                touches.retain(|t| !(t.label == label && t.sequence == sequence));
            }
            _ => {}
        });
        Propagation::Proceed
    }

    /// Moves the window `label` by the touch that is down on it, once per
    /// touch: the page's drag regions ask for it when a finger drags one
    /// (`ui/src/views/window-drag.ts`), and a call's tile when one drags it
    /// (`CallWindowPage.drag`). tao's move takes the pointer, which
    /// is not what a finger drags, so the move is started for the touch's
    /// own device and carries the serial of a touch mutter has not
    /// cancelled; a second ask for the same touch, which would carry it
    /// once the move has, is dropped.
    pub fn touch_move(app: &AppHandle, label: &str) {
        let Some(gdk_window) = app.get_webview_window(label).and_then(|w| w.gtk_window().ok()).and_then(|w| w.window()) else {
            return;
        };
        let start = TOUCH.with_borrow_mut(|touches| {
            touches.iter_mut().find(|t| t.label == label && !t.moved).map(|t| {
                t.moved = true;
                (t.device.clone(), t.root, t.time)
            })
        });
        // Out of the borrow: GTK may hand the touch's cancel straight back.
        if let Some((device, (x, y), time)) = start {
            gdk_window.begin_move_drag_for_device(&device, 0, x as i32, y as i32, time);
        }
    }

    /// Starts a resize of the window `label` for a touch that begins on its
    /// edge, or a mouse press there (`take_press`); whether it did. Only a
    /// window without the system's frame that can be resized: not a call's
    /// tile, which a finger only moves.
    fn begin_resize(app: &AppHandle, label: &str, event: &gtk::gdk::Event) -> bool {
        use gtk::gdk::WindowState;
        let (Some(frame), Some(w)) = (app.try_state::<WindowFrame>(), app.get_webview_window(label)) else {
            return false;
        };
        let Ok(gtk_window) = w.gtk_window() else {
            return false;
        };
        // Not shown: an app window whose app lies over a page (apphost.rs).
        if gtk_window.is_decorated() || !gtk_window.is_resizable() || !gtk_window.is_visible() {
            return false;
        }
        let (Some(gdk_window), Some((root_x, root_y)), Some(device)) = (gtk_window.window(), event.root_coords(), event.device()) else {
            return false;
        };
        let state = gdk_window.state();
        if state.intersects(WindowState::MAXIMIZED | WindowState::FULLSCREEN) {
            return false;
        }
        let framed = frame_logic::touch_frame(crate::page_windows::is_page(label), frame.csd(), frame.transparent(), frame_logic::tiled(state.bits()));
        let (left, top) = gdk_window.position();
        let x = root_x - left as f64;
        let y = root_y - top as f64;
        let Some(edge) = frame_logic::resize_edge(gdk_window.width(), gdk_window.height(), x, y, framed) else {
            return false;
        };
        // A touch has no button (0); a press its own.
        let button = event.button().unwrap_or(0) as i32;
        gdk_window.begin_resize_drag_for_device(window_edge(edge), &device, button, root_x as i32, root_y as i32, event.time());
        true
    }

    /// GDK's name for a resize edge.
    pub(super) fn window_edge(edge: frame_logic::Edge) -> gtk::gdk::WindowEdge {
        use frame_logic::Edge;
        use gtk::gdk::WindowEdge;
        match edge {
            Edge::North => WindowEdge::North,
            Edge::South => WindowEdge::South,
            Edge::East => WindowEdge::East,
            Edge::West => WindowEdge::West,
            Edge::NorthEast => WindowEdge::NorthEast,
            Edge::NorthWest => WindowEdge::NorthWest,
            Edge::SouthEast => WindowEdge::SouthEast,
            Edge::SouthWest => WindowEdge::SouthWest,
        }
    }

    /// Every page window's frame again (the compositor came or went).
    fn reshape(app: &AppHandle, frame: &WindowFrame) {
        for (_, w) in app.webview_windows().into_iter().filter(|(l, _)| crate::page_windows::is_page(l)) {
            shape(&w, frame, None);
        }
    }

    /// The window's frame extents (`frame_logic::frame_extents`) and its
    /// pointer region (`frame_logic::input_rect`), for its state as GDK
    /// has it or as a window-state event just said. On the main thread.
    pub fn shape(window: &tauri::WebviewWindow, frame: &WindowFrame, state: Option<gtk::gdk::WindowState>) {
        let Some(gdk_window) = window.gtk_window().ok().and_then(|w| w.window()) else {
            return;
        };
        use gtk::gdk::WindowState;
        let state = state.unwrap_or_else(|| gdk_window.state());
        let framed = frame_logic::draws_frame(
            frame.csd(),
            frame.transparent(),
            state.contains(WindowState::MAXIMIZED),
            state.contains(WindowState::FULLSCREEN),
            frame_logic::tiled(state.bits()),
        );
        // The margin declared as the window's frame extents first: on
        // Wayland GDK resizes the window to keep its geometry, and the
        // pointer region is for the size it then has. Not where GTK sets
        // them itself (`WindowFrame::extents`).
        if frame.extents {
            let (left, right, top, bottom) = frame_logic::frame_extents(framed);
            gdk_window.set_shadow_width(left, right, top, bottom);
        }
        let (x, y, width, height) = frame_logic::input_rect(gdk_window.width(), gdk_window.height(), framed);
        let region = gtk::cairo::Region::create_rectangle(&gtk::cairo::RectangleInt::new(x, y, width, height));
        gdk_window.input_shape_combine_region(&region, 0, 0);
        if frame.alpha {
            let opaque = frame_logic::view_opaque(frame.alpha, framed);
            let want = if opaque { 2 } else { 1 };
            if frame.with_own(window.label(), |o| std::mem::replace(&mut o.view, want)) != Some(want) {
                paint_view(window, opaque);
            }
        }
    }

    /// The webview's background on a window with an alpha channel: opaque
    /// where no frame is drawn, so WebKit composites an opaque page (L-5),
    /// in the GTK theme's background colour, which shows only where the page
    /// has not painted yet; transparent again while the window floats with
    /// the frame. On the main thread.
    fn paint_view(window: &tauri::WebviewWindow, opaque: bool) {
        let (r, g, b, a) = if opaque {
            let bg = window.gtk_window().ok().and_then(|w| w.style_context().lookup_color("theme_bg_color"));
            bg.map(|c| (c.red(), c.green(), c.blue(), 1.0)).unwrap_or((1.0, 1.0, 1.0, 1.0))
        } else {
            (0.0, 0.0, 0.0, 0.0)
        };
        let _ = window.with_webview(move |wv| {
            use webkit2gtk::WebViewExt;
            wv.inner().set_background_color(&gtk::gdk::RGBA::new(r, g, b, a));
        });
    }
}

#[cfg(not(all(unix, not(target_os = "macos"), not(target_os = "android"))))]
mod portal {
    pub fn read(_key: &str) -> Option<String> {
        None
    }
}

#[cfg(all(test, unix, not(target_os = "macos"), not(target_os = "android")))]
mod tests {
    use super::frame_logic::Edge;
    use gtk::gdk::WindowEdge;

    #[test]
    fn each_resize_edge_is_gdks_of_the_same_name() {
        let pairs = [
            (Edge::North, WindowEdge::North),
            (Edge::South, WindowEdge::South),
            (Edge::East, WindowEdge::East),
            (Edge::West, WindowEdge::West),
            (Edge::NorthEast, WindowEdge::NorthEast),
            (Edge::NorthWest, WindowEdge::NorthWest),
            (Edge::SouthEast, WindowEdge::SouthEast),
            (Edge::SouthWest, WindowEdge::SouthWest),
        ];
        for (edge, gdk) in pairs {
            assert_eq!(super::linux::window_edge(edge), gdk);
        }
    }
}
