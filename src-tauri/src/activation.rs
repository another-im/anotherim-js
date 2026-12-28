//! A window raised with the desktop's startup token, and a token asked of
//! GTK for a program the app starts; the
//! plain-`std` half is `activation_logic.rs`.
//!
//! On Wayland a window takes the focus only with an xdg-activation token.
//! tao's `set_focus` presents the window with none (GTK then asks for one
//! on the last input's serial, which a notice's click or a second launch
//! from the dock is not), and only when the window is already visible as
//! the request is made, which a window just told to show is not yet. So on
//! Linux the shell presents the window itself, on the main thread: shown,
//! the token given to GDK (`gdk_wayland_display_set_startup_notification_id`,
//! which the next `present` hands to xdg_activation_v1; on X11
//! `gtk_window_set_startup_id` and the token's time), then `present`.
//! Elsewhere `set_focus` as before.
//!
//! A ringing call that raises its window has no token to give: nothing the
//! user did asked for it, and GNOME says "another.im is ready" instead. The
//! incoming-call notice with Answer and Decline is the way there.

use tauri::WebviewWindow;

/// The app's identifier (tauri.conf.json), for the single-instance bus.
#[cfg(all(unix, not(target_os = "macos"), not(target_os = "android")))]
const IDENTIFIER: &str = "im.another.messenger";

/// The single-instance plug-in's `dbus_id` for this process: the app's own,
/// or its store's for a profile or directories given by hand.
#[cfg(all(unix, not(target_os = "macos"), not(target_os = "android")))]
pub fn instance_bus() -> String {
    match crate::app::own_instance() {
        Some(name) => format!("{IDENTIFIER}.{name}"),
        None => IDENTIFIER.to_owned(),
    }
}

/// Bring `window` to the front with `token` where the platform takes one
/// (Linux); otherwise as `set_focus` does. The caller has shown it.
pub fn present(window: &WebviewWindow, token: Option<String>) {
    #[cfg(all(unix, not(target_os = "macos"), not(target_os = "android")))]
    {
        let w = window.clone();
        if window.run_on_main_thread(move || linux::present(&w, token.as_deref())).is_err() {
            let _ = window.set_focus();
        }
    }
    #[cfg(not(all(unix, not(target_os = "macos"), not(target_os = "android"))))]
    {
        let _ = token;
        let _ = window.set_focus();
    }
}

/// Bring `window` to the front with GDK's `time` of what the user did to
/// ask for it (a drop's: files.rs's `window_drop_raise`), on Linux;
/// elsewhere as `set_focus` does. The caller has shown it.
pub fn present_at(window: &WebviewWindow, time: u32) {
    #[cfg(all(unix, not(target_os = "macos"), not(target_os = "android")))]
    {
        let w = window.clone();
        if window.run_on_main_thread(move || linux::present_with(&w, None, time)).is_err() {
            let _ = window.set_focus();
        }
    }
    #[cfg(not(all(unix, not(target_os = "macos"), not(target_os = "android"))))]
    {
        let _ = time;
        let _ = window.set_focus();
    }
}

/// An xdg-activation token for a program the app is about to start (a
/// browser, a viewer: opener.rs), so the desktop raises it; on the main
/// thread, on Wayland, and none elsewhere.
pub fn launch_token() -> Option<String> {
    #[cfg(all(unix, not(target_os = "macos"), not(target_os = "android")))]
    return linux::launch_token();
    #[cfg(not(all(unix, not(target_os = "macos"), not(target_os = "android"))))]
    None
}

/// A second launch with a startup token, when an instance is already up:
/// the token and the arguments handed to it over the single-instance
/// plug-in's own method, and this process gone. The plug-in's own hand-over
/// carries no token (it sends `std::env::args` alone), so the window would
/// not come up on Wayland. Without a token, or without an instance, nothing
/// happens here and the plug-in does as it always did. Called first thing,
/// for the default store only (a profile's instance registers no plug-in).
pub fn forward_second_launch() {
    #[cfg(all(unix, not(target_os = "macos"), not(target_os = "android")))]
    linux::forward_second_launch();
}

/// The session bus may end while the app runs (restarted by an update, or
/// by hand). GLib ends a program with SIGTERM when it does, unless told not
/// to: the app stays, as its display does, and what it had on the bus comes
/// back with it (bus.rs). The plug-in's name does not: its connection is
/// opened once, so on each later connection the name is taken here, unless
/// someone has it, and answers the same method. From setup, on the main
/// thread.
#[cfg(target_os = "linux")]
pub fn outlive_the_bus(app: &tauri::AppHandle) {
    use gtk::gio::prelude::*;
    // The connection GTK's application opened, which GLib shares with all
    // that asks it for the session bus.
    if let Some(conn) = gtk::gio::Application::default().and_then(|a| a.dbus_connection()) {
        conn.set_exit_on_close(false);
    }
    if !crate::app::one_instance() {
        return;
    }
    let app = app.clone();
    crate::bus::each_session("single-instance", move |conn, _| {
        use zbus::fdo::RequestNameFlags;
        let (name, path) = crate::activation_logic::single_instance_bus(&instance_bus());
        let taken = conn
            .object_server()
            .at(path, Instance { app: app.clone() })
            .and_then(|_| conn.request_name_with_flags(name, RequestNameFlags::DoNotQueue.into()));
        match taken {
            // The plug-in's own, where only the other connection ended.
            Ok(_) | Err(zbus::Error::NameTaken) => {}
            Err(e) => eprintln!("anotherim: a second launch will not find this instance: {e}"),
        }
    });
}

/// The single-instance plug-in's object, for a bus it is not on.
#[cfg(target_os = "linux")]
struct Instance {
    app: tauri::AppHandle,
}

#[cfg(target_os = "linux")]
#[zbus::interface(name = "org.SingleInstance.DBus")]
impl Instance {
    fn execute_callback(&self, argv: Vec<String>, _cwd: String) {
        crate::app::launched_again(&self.app, argv);
    }
}

#[cfg(all(unix, not(target_os = "macos"), not(target_os = "android")))]
mod linux {
    use gtk::gio::prelude::*;
    use gtk::prelude::*;
    use tauri::WebviewWindow;

    use crate::activation_logic;

    fn is_wayland(display: &gtk::gdk::Display) -> bool {
        display.type_().name() == "GdkWaylandDisplay"
    }

    /// `gdk_wayland_display_set_startup_notification_id`, looked up rather
    /// than linked (a GDK built without Wayland has none, as in
    /// window_frame.rs); false when it is not there.
    fn set_wayland_startup_id(display: &gtk::gdk::Display, token: &str) -> bool {
        use std::ffi::{CString, c_char, c_void};
        use gtk::glib::translate::ToGlibPtr;
        unsafe extern "C" {
            fn dlsym(handle: *mut c_void, symbol: *const c_char) -> *mut c_void;
        }
        let Ok(token) = CString::new(token) else { return false };
        // SAFETY: RTLD_DEFAULT (a null handle) searches the libraries
        // loaded; the symbol has this signature (gdkwayland.h, GTK 3.22),
        // `display` is a GdkWaylandDisplay (the caller checked), and GDK
        // copies the string.
        unsafe {
            let f = dlsym(std::ptr::null_mut(), c"gdk_wayland_display_set_startup_notification_id".as_ptr());
            if f.is_null() {
                return false;
            }
            let f: unsafe extern "C" fn(*mut gtk::gdk::ffi::GdkDisplay, *const c_char) = std::mem::transmute(f);
            f(display.to_glib_none().0, token.as_ptr());
        }
        true
    }

    /// On the main thread: shown, the token given, presented.
    pub fn present(window: &WebviewWindow, token: Option<&str>) {
        present_with(window, token, 0);
    }

    /// `present`, with `time` (GDK's, 0 for none) when no token gives one.
    pub fn present_with(window: &WebviewWindow, token: Option<&str>, time: u32) {
        let Ok(gw) = window.gtk_window() else {
            let _ = window.set_focus();
            return;
        };
        gw.deiconify();
        if !gw.is_visible() {
            // As tao shows a window (`set_visible`).
            gw.show_all();
        }
        let display = WidgetExt::display(&gw);
        let mut time = time;
        if let Some(t) = token {
            if is_wayland(&display) {
                set_wayland_startup_id(&display, t);
            } else {
                gw.set_startup_id(t);
                time = activation_logic::x11_time(t).unwrap_or(0);
            }
        }
        gw.present_with_time(time);
    }

    pub fn launch_token() -> Option<String> {
        if !gtk::is_initialized_main_thread() {
            return None;
        }
        let display = gtk::gdk::Display::default()?;
        // X11's startup notification would want its "remove" message from
        // the program started, which a browser handed a URL by xdg-open
        // may never send: the busy cursor for half a minute. Wayland's
        // token needs nothing back.
        if !is_wayland(&display) {
            return None;
        }
        let context = display.app_launch_context()?;
        // GDK's Wayland context does not look at which application; GLib
        // wants one all the same.
        let info = gtk::gio::AppInfo::default_for_uri_scheme("https").or_else(|| gtk::gio::AppInfo::default_for_type("text/plain", false))?;
        context.startup_notify_id(&info, &[]).map(|s| s.to_string()).filter(|s| !s.is_empty())
    }

    pub fn forward_second_launch() {
        let xdg = std::env::var("XDG_ACTIVATION_TOKEN").ok();
        let x11 = std::env::var("DESKTOP_STARTUP_ID").ok();
        let Some(token) = activation_logic::startup_token(xdg.as_deref(), x11.as_deref()) else { return };
        let (name, path) = activation_logic::single_instance_bus(&super::instance_bus());
        let Ok(conn) = zbus::blocking::Connection::session() else { return };
        let owned = conn
            .call_method(Some("org.freedesktop.DBus"), "/org/freedesktop/DBus", Some("org.freedesktop.DBus"), "NameHasOwner", &(name.as_str(),))
            .ok()
            .and_then(|m| m.body().deserialize::<bool>().ok())
            .unwrap_or(false);
        if !owned {
            return;
        }
        let mut argv: Vec<String> = std::env::args_os().map(|a| a.to_string_lossy().into_owned()).collect();
        argv.push(format!("{}{token}", activation_logic::TOKEN_ARG));
        let cwd = std::env::current_dir().unwrap_or_default().to_string_lossy().into_owned();
        if conn
            .call_method(Some(name.as_str()), path.as_str(), Some("org.SingleInstance.DBus"), "ExecuteCallback", &(argv, cwd))
            .is_ok()
        {
            std::process::exit(0);
        }
    }
}
