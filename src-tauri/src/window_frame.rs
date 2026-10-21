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
//! On Linux the main window is made here too, with an alpha channel
//! (`transparent`), so that while it floats the page can draw it as a
//! libadwaita window: rounded corners, a soft shadow in a margin round it
//! and a hairline edge, all gone while it is maximised, full screen or
//! tiled (`frame_logic::draws_frame`). GDK tells the tiled state, which
//! Tauri does not, so it is watched here and handed to the page
//! (`FRAME_STATE_EVENT`, `Status::tiled`), and while the frame is drawn the
//! window takes the pointer only over itself and its resize edges
//! (`frame_logic::input_rect`), so a click on the rest of the shadow
//! reaches what is behind. No window geometry is declared to the
//! compositor (`gdk_window_set_shadow_width`): GDK adds it to every size
//! the compositor asks for, which a maximised or tiled window, drawn
//! without the margin, must not get. Without a compositor (X11 alone) the
//! page draws no frame and the window is square, as GTK's are there.
//!
//! The setting is kept in `window.json` in the app's config directory.

use std::path::PathBuf;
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
    /// The window was made with an alpha channel (Linux, fixed at start).
    alpha: bool,
    /// The screen composites, so what the alpha channel leaves out shows
    /// what is behind (always on Wayland; X11 needs a compositing manager).
    composited: AtomicBool,
    /// GDK says the window is tiled (GNOME's half tiling and the like).
    tiled: AtomicBool,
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
            composited: AtomicBool::new(false),
            tiled: AtomicBool::new(false),
        }
    }

    fn csd(&self) -> bool {
        frame_logic::use_csd(LINUX, self.system_title_bar.load(Ordering::SeqCst))
    }

    /// The window can show what is behind it where the page leaves it clear.
    fn transparent(&self) -> bool {
        self.alpha && self.composited.load(Ordering::SeqCst)
    }

    fn save(&self) {
        let text = frame_logic::settings_text(self.system_title_bar.load(Ordering::SeqCst));
        let _ = crate::config_file::save(&self.path, text.as_bytes(), false);
    }
}

const LINUX: bool = cfg!(all(unix, not(target_os = "macos"), not(target_os = "android")));
const MACOS: bool = cfg!(target_os = "macos");

/// Before the app is built (`app.rs`'s `run`): on macOS and Linux the main
/// window is not made from the config but by `setup`, which knows the
/// setting (macOS) and gives it its alpha channel (Linux).
pub fn prepare<R: tauri::Runtime>(context: &mut tauri::Context<R>) {
    if !MACOS && !LINUX {
        return;
    }
    for w in context.config_mut().app.windows.iter_mut().filter(|w| w.label == MAIN_WINDOW) {
        w.create = false;
    }
}

/// Loads the setting, then makes the main window: with the overlay title
/// bar unless the setting is on (macOS); with an alpha channel, and without
/// the window manager's frame when the app draws its own (Linux). Called
/// from `app.rs`'s setup, before anything else looks for the window.
pub fn setup(app: &AppHandle) {
    let mut frame = WindowFrame::load(app);
    frame.alpha = frame_logic::use_transparent(LINUX);
    if MACOS || LINUX {
        match build_main(app, frame.overlay, frame.alpha, frame.csd()) {
            Ok(inset) => frame.traffic_lights = inset,
            Err(e) => {
                eprintln!("anotherim: the main window could not be made: {e}");
                frame.alpha = false;
            }
        }
    }
    #[cfg(all(unix, not(target_os = "macos"), not(target_os = "android")))]
    if let Some(w) = app.get_webview_window(MAIN_WINDOW) {
        linux::watch(app, &w, &frame);
        linux::touch_resize(app, &w);
    }
    app.manage(frame);
}

/// The main window from its config, with macOS's overlay title bar when
/// asked: transparent and over the page, no title, the traffic lights where
/// they sit centred in the page's header bars. On Linux with an alpha
/// channel (`alpha`), the window and the webview transparent, and with no
/// frame when the app draws its own (`csd`), from the first frame on, and
/// with Tauri's drag-and-drop handler on (`files.rs`, `NATIVE_DROPS`).
/// Otherwise it is the config's window as it stands (Tauri's visible title
/// bar).
fn build_main(app: &AppHandle, overlay: bool, alpha: bool, csd: bool) -> tauri::Result<Option<f64>> {
    let Some(mut config) = app.config().app.windows.iter().find(|w| w.label == MAIN_WINDOW).cloned() else {
        return Ok(None);
    };
    config.create = true;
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
    // Files dropped on the window are the shell's to take on Linux, where
    // WebKitGTK no longer gives the page their contents (files.rs,
    // `NATIVE_DROPS`); the config leaves drops to the page elsewhere.
    if crate::files::NATIVE_DROPS {
        config.drag_drop_enabled = true;
    }
    let window = tauri::WebviewWindowBuilder::from_config(app, &config)?.build()?;
    #[cfg(target_os = "macos")]
    if overlay {
        return Ok(unified_title_bar(&window));
    }
    let _ = window;
    Ok(None)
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
    /// The window can show what is behind it: the page may draw rounded
    /// corners and a shadow round it (Linux, with a compositor).
    transparent: bool,
    /// GDK says the window is tiled: square, no shadow, as when maximised.
    tiled: bool,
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
        transparent: frame.transparent(),
        tiled: frame.tiled.load(Ordering::SeqCst),
    }
}

/// The asking window's: the main window's as it is; for an XML console
/// window (`dress_console`) the title bar as it was made -- the page's own
/// while the window has no frame (Linux), the overlay's (macOS) -- with no
/// alpha channel and never tiled; and for a page window beside the main one
/// (page_window.rs), made with the system's title bar, no frame of the
/// page's, no overlay and no alpha channel.
#[tauri::command]
pub fn window_frame(window: tauri::WebviewWindow, frame: State<'_, WindowFrame>) -> Status {
    let mut s = status(&frame);
    if crate::console_windows::is_console_label(window.label()) {
        #[cfg(desktop)]
        {
            s.csd = LINUX && !window.is_decorated().unwrap_or(true);
        }
        s.transparent = false;
        s.tiled = false;
    } else if window.label() != MAIN_WINDOW {
        s.csd = false;
        s.overlay = false;
        s.traffic_lights_inset = None;
        s.transparent = false;
        s.tiled = false;
    }
    s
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
        // The pointer region follows: all of the window under the system's frame.
        #[cfg(all(unix, not(target_os = "macos"), not(target_os = "android")))]
        {
            let app = app.clone();
            let _ = w.run_on_main_thread(move || {
                if let (Some(w), Some(frame)) = (app.get_webview_window(MAIN_WINDOW), app.try_state::<WindowFrame>()) {
                    linux::shape(&w, &frame, None);
                }
            });
        }
    }
    Ok(status(&frame))
}

/// Move the window by the finger dragging the page's title bar (Linux;
/// elsewhere nothing): `linux::touch_move`, on the main thread, where GTK
/// keeps the touch.
#[tauri::command]
pub fn window_touch_move(app: AppHandle) {
    #[cfg(all(unix, not(target_os = "macos"), not(target_os = "android")))]
    {
        let main = app.clone();
        let _ = app.run_on_main_thread(move || linux::touch_move(&main));
    }
    #[cfg(not(all(unix, not(target_os = "macos"), not(target_os = "android"))))]
    let _ = app;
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

/// GTK's side of the frame on Linux: the tiled state and the compositor,
/// which Tauri does not tell, and the window's pointer region.
#[cfg(all(unix, not(target_os = "macos"), not(target_os = "android")))]
mod linux {
    use std::sync::atomic::Ordering;

    use gtk::prelude::*;
    use tauri::{AppHandle, Emitter, Manager};

    use super::{FRAME_STATE_EVENT, MAIN_WINDOW, WindowFrame};
    use crate::frame_logic;

    /// On the main thread, at start (`setup`): reads whether the screen
    /// composites, and follows the window's state, its size and the
    /// compositor from then on.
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
        let app_state = app.clone();
        gtk_window.connect_window_state_event(move |_, event| {
            let state = event.new_window_state();
            if let Some(frame) = app_state.try_state::<WindowFrame>() {
                let tiled = frame_logic::tiled(state.bits());
                let was = frame.tiled.swap(tiled, Ordering::SeqCst);
                if let Some(w) = app_state.get_webview_window(MAIN_WINDOW) {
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
            if let Some(frame) = app_size.try_state::<WindowFrame>() {
                reshape(&app_size, &frame);
            }
        });
    }

    /// Resizing by touch, one resize per touch (#7). For a window without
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
    pub fn touch_resize(app: &AppHandle, window: &tauri::WebviewWindow) {
        if let Ok(gtk_window) = window.gtk_window() {
            take_touch(app, gtk_window.upcast_ref(), "window");
        }
        let app = app.clone();
        let done = window.with_webview(move |wv| take_touch(&app, wv.inner().upcast_ref(), "webview"));
        if let Err(err) = done {
            eprintln!("anotherim: a touch at the window's border may resize it more than once, the webview was not reached: {err}");
        }
    }

    /// Our touch handler on `widget`, the others there blocked from the
    /// next idle on and at every touch that begins.
    fn take_touch(app: &AppHandle, widget: &gtk::Widget, name: &'static str) {
        use std::cell::Cell;
        use std::rc::Rc;
        let ours: Rc<Cell<u64>> = Rc::new(Cell::new(0));
        let app = app.clone();
        let mine = ours.clone();
        let id = widget.connect_touch_event(move |w, event| {
            if event.event_type() == gtk::gdk::EventType::TouchBegin {
                block_others(w, mine.get());
            }
            on_touch(&app, event)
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

    /// The first finger down, for a move the page asks for (`touch_move`).
    struct Touch {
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
        static TOUCH: std::cell::RefCell<Option<Touch>> = const { std::cell::RefCell::new(None) };
    }

    fn on_touch(app: &AppHandle, event: &gtk::gdk::Event) -> gtk::glib::Propagation {
        use gtk::gdk::EventType;
        use gtk::glib::Propagation;
        use gtk::glib::translate::ToGlibPtr;
        let sequence = event.event_sequence().map_or(0, |s| {
            let ptr: *const gtk::gdk::ffi::GdkEventSequence = s.to_glib_none().0;
            ptr as usize
        });
        let held = sequence != 0 && RESIZING.get() == sequence;
        match event.event_type() {
            EventType::TouchBegin if begin_resize(app, event) => {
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
        // Every other touch goes on to the page; the first finger is kept
        // while it is down, for a move the page may ask for.
        TOUCH.with_borrow_mut(|touch| match event.event_type() {
            EventType::TouchBegin if touch.is_none() && sequence != 0 => {
                if let (Some(device), Some(root)) = (event.device(), event.root_coords()) {
                    *touch = Some(Touch { sequence, device, root, time: event.time(), moved: false });
                }
            }
            EventType::TouchUpdate => {
                if let (Some(t), Some(root)) = (touch.as_mut().filter(|t| t.sequence == sequence), event.root_coords()) {
                    t.root = root;
                    t.time = event.time();
                }
            }
            EventType::TouchEnd | EventType::TouchCancel if touch.as_ref().is_some_and(|t| t.sequence == sequence) => {
                *touch = None;
            }
            _ => {}
        });
        Propagation::Proceed
    }

    /// Moves the window by the touch that is down, once per touch: the
    /// page's drag regions ask for it when a finger drags one
    /// (`ui/src/views/window-drag.ts`). tao's move takes the pointer, which
    /// is not what a finger drags, so the move is started for the touch's
    /// own device and carries the serial of a touch mutter has not
    /// cancelled; a second ask for the same touch, which would carry it
    /// once the move has, is dropped (#7, #9).
    pub fn touch_move(app: &AppHandle) {
        let Some(gdk_window) = app.get_webview_window(MAIN_WINDOW).and_then(|w| w.gtk_window().ok()).and_then(|w| w.window()) else {
            return;
        };
        let start = TOUCH.with_borrow_mut(|touch| {
            touch.as_mut().filter(|t| !t.moved).map(|t| {
                t.moved = true;
                (t.device.clone(), t.root, t.time)
            })
        });
        // Out of the borrow: GTK may hand the touch's cancel straight back.
        if let Some((device, (x, y), time)) = start {
            gdk_window.begin_move_drag_for_device(&device, 0, x as i32, y as i32, time);
        }
    }

    /// Starts a resize for a touch that begins on an edge; whether it did.
    fn begin_resize(app: &AppHandle, event: &gtk::gdk::Event) -> bool {
        use gtk::gdk::{WindowEdge, WindowState};
        use frame_logic::Edge;
        let (Some(frame), Some(w)) = (app.try_state::<WindowFrame>(), app.get_webview_window(MAIN_WINDOW)) else {
            return false;
        };
        let Ok(gtk_window) = w.gtk_window() else {
            return false;
        };
        if gtk_window.is_decorated() || !gtk_window.is_resizable() {
            return false;
        }
        let (Some(gdk_window), Some((root_x, root_y)), Some(device)) = (gtk_window.window(), event.root_coords(), event.device()) else {
            return false;
        };
        let state = gdk_window.state();
        if state.intersects(WindowState::MAXIMIZED | WindowState::FULLSCREEN) {
            return false;
        }
        let framed = frame_logic::draws_frame(frame.csd(), frame.transparent(), false, false, frame_logic::tiled(state.bits()));
        let (left, top) = gdk_window.position();
        let x = root_x - left as f64;
        let y = root_y - top as f64;
        let Some(edge) = frame_logic::resize_edge(gdk_window.width(), gdk_window.height(), x, y, framed) else {
            return false;
        };
        let edge = match edge {
            Edge::North => WindowEdge::North,
            Edge::South => WindowEdge::South,
            Edge::East => WindowEdge::East,
            Edge::West => WindowEdge::West,
            Edge::NorthEast => WindowEdge::NorthEast,
            Edge::NorthWest => WindowEdge::NorthWest,
            Edge::SouthEast => WindowEdge::SouthEast,
            Edge::SouthWest => WindowEdge::SouthWest,
        };
        gdk_window.begin_resize_drag_for_device(edge, &device, 0, root_x as i32, root_y as i32, event.time());
        true
    }

    fn reshape(app: &AppHandle, frame: &WindowFrame) {
        if let Some(w) = app.get_webview_window(MAIN_WINDOW) {
            shape(&w, frame, None);
        }
    }

    /// The window's pointer region (`frame_logic::input_rect`), for its
    /// state as GDK has it or as a window-state event just said. On the
    /// main thread.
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
        let (x, y, width, height) = frame_logic::input_rect(gdk_window.width(), gdk_window.height(), framed);
        let region = gtk::cairo::Region::create_rectangle(&gtk::cairo::RectangleInt::new(x, y, width, height));
        gdk_window.input_shape_combine_region(&region, 0, 0);
    }
}

#[cfg(not(all(unix, not(target_os = "macos"), not(target_os = "android"))))]
mod portal {
    pub fn read(_key: &str) -> Option<String> {
        None
    }
}
