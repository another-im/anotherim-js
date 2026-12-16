//! The XDG desktop portal's asking requests on Linux: one request and its answer (`request`), the window that
//! asks named to the portal (`parent`), and the save dialog through
//! org.freedesktop.portal.FileChooser (`save_file`). The plain half is
//! portal_logic.rs (`make test-shell`).
//!
//! Inside the Flatpak the shell's save dialog was GTK's own chooser
//! (tauri-plugin-dialog over rfd's GTK 3 backend, a GtkFileChooserDialog,
//! which never goes through the portal): it shows the sandbox's view, where
//! only Downloads exists or can be written. The FileChooser portal shows the
//! desktop's dialog over the whole home, and what the person picks comes
//! back as a path the sandbox may write (the document portal's). Outside the
//! Flatpak the plugin's dialog stays: there it sees everything already.
//!
//! Over bus.rs's kept session connection: a portal request is the
//! connection's, and ends with it.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

use tauri::WebviewWindow;
use zbus::blocking::Connection;
use zbus::zvariant::{OwnedObjectPath, OwnedValue, Value};

use crate::portal_logic::{self, Answer};

pub const DEST: &str = "org.freedesktop.portal.Desktop";
pub const PATH: &str = "/org/freedesktop/portal/desktop";
const REQUEST: &str = "org.freedesktop.portal.Request";

/// The tests' stand-in for the sandbox (app_tests.rs): the portal's path
/// taken outside a Flatpak.
#[cfg(test)]
pub static FORCE_FLATPAK: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// Whether the app runs inside the Flatpak: flatpak's own file, or its
/// variable.
pub fn in_flatpak() -> bool {
    #[cfg(test)]
    if FORCE_FLATPAK.load(Ordering::SeqCst) {
        return true;
    }
    Path::new("/.flatpak-info").exists() || std::env::var_os("FLATPAK_ID").is_some()
}

fn response_rule(path: &str) -> zbus::Result<zbus::MatchRule<'static>> {
    Ok(zbus::MatchRule::builder()
        .msg_type(zbus::message::Type::Signal)
        .interface(REQUEST)?
        .member("Response")?
        .path(zbus::zvariant::ObjectPath::try_from(path.to_owned())?)?
        .build())
}

/// One request that asks: `call(conn, handle_token)` makes it (the token
/// in its options), and its `Response` is waited for -- listened for on the
/// path it will come on before the call, so it cannot be missed. Blocking,
/// for as long as the person takes: never on the main thread.
pub fn request(what: &str, call: impl FnOnce(&Connection, &str) -> zbus::Result<zbus::Message>) -> Result<(Answer, HashMap<String, OwnedValue>), String> {
    static N: AtomicU64 = AtomicU64::new(0);
    let conn = crate::bus::session()?;
    let unique = conn.unique_name().ok_or("no name on the session bus")?.to_string();
    let token = portal_logic::handle_token(what, N.fetch_add(1, Ordering::SeqCst) + 1);
    let expected = portal_logic::request_path(&unique, &token);
    let mut signals = crate::bus::signals(&conn, response_rule(&expected))?;
    let reply = call(&conn, &token).map_err(|e| e.to_string())?;
    // The portal's unique name: the sender of its reply to our call. Only
    // its Response is believed (N3-4), not one any other peer the bus lets
    // signal us sends to the same, guessable path.
    let owner = reply.header().sender().map(|s| s.to_string()).ok_or("the portal's reply names no sender")?;
    let handle: OwnedObjectPath = reply.body().deserialize().map_err(|e| format!("the portal answered oddly: {e}"))?;
    // A portal older than handle_token (before 0.9) picks its own path.
    if handle.as_str() != expected {
        signals = crate::bus::signals(&conn, response_rule(handle.as_str()))?;
    }
    for msg in signals {
        let Ok(msg) = msg else { continue };
        let header = msg.header();
        let (sender, path) = (header.sender().map(|s| s.to_string()), header.path().map(|p| p.to_string()));
        if !portal_logic::from_portal(sender.as_deref(), path.as_deref(), &owner, handle.as_str()) {
            eprintln!("anotherim: a portal Response not from the portal ignored");
            continue;
        }
        let (code, results): (u32, HashMap<String, OwnedValue>) = msg.body().deserialize().map_err(|e| format!("the portal answered oddly: {e}"))?;
        return Ok((Answer::from_code(code), results));
    }
    Err("the portal went away".to_owned())
}

/// The window named to the portal as the dialog's parent, for as long as
/// this is kept: on Wayland an xdg-foreign handle, exported for the dialog
/// and taken back when this goes.
pub struct Parent {
    pub id: String,
    window: Option<WebviewWindow>,
}

impl Drop for Parent {
    fn drop(&mut self) {
        if let Some(w) = self.window.take() {
            let gw = w.clone();
            let _ = w.run_on_main_thread(move || linux::unexport(&gw));
        }
    }
}

/// `window` as the portal names a parent ("" when it cannot be: the
/// dialog then comes up on its own).
pub async fn parent(window: &WebviewWindow) -> Parent {
    let (tx, rx) = std::sync::mpsc::channel::<String>();
    let w = window.clone();
    if window.run_on_main_thread(move || linux::name(&w, tx)).is_err() {
        return Parent { id: String::new(), window: None };
    }
    // The Wayland handle comes from the compositor, a round trip later.
    let id = tauri::async_runtime::spawn_blocking(move || rx.recv_timeout(std::time::Duration::from_secs(2)).unwrap_or_default()).await.unwrap_or_default();
    let exported = id.starts_with("wayland:");
    Parent { id, window: exported.then(|| window.clone()) }
}

/// The desktop's save dialog through the FileChooser portal, over `window`,
/// in `dir` with `name` suggested: the path picked (one the sandbox may
/// write), or None when the person cancelled.
pub async fn save_file(window: &WebviewWindow, title: &str, dir: &Path, name: &str) -> Result<Option<PathBuf>, String> {
    let parent = parent(window).await;
    let (id, title, folder, name) = (parent.id.clone(), title.to_owned(), portal_logic::nul_path(dir), name.to_owned());
    let answer = tauri::async_runtime::spawn_blocking(move || {
        request("save", |conn, token| {
            let mut options: HashMap<&str, Value<'_>> = HashMap::new();
            options.insert("handle_token", Value::from(token));
            options.insert("modal", Value::Bool(true));
            options.insert("current_name", Value::from(name.as_str()));
            options.insert("current_folder", Value::from(folder.clone()));
            conn.call_method(Some(DEST), PATH, Some("org.freedesktop.portal.FileChooser"), "SaveFile", &(id.as_str(), title.as_str(), options))
        })
    })
    .await
    .map_err(|e| e.to_string())?;
    drop(parent);
    let (answer, results) = answer?;
    match answer {
        Answer::Granted => {
            let uris: Vec<String> = results.get("uris").and_then(|v| v.try_clone().ok()).and_then(|v| Vec::<String>::try_from(v).ok()).unwrap_or_default();
            portal_logic::saved_path(&uris).map(Some).ok_or_else(|| "the save dialog gave no file".to_owned())
        }
        Answer::Cancelled => Ok(None),
        Answer::Failed => Err("the save dialog failed".to_owned()),
    }
}

/// The desktop's folder chooser through the FileChooser portal (OpenFile
/// with `directory`), over `window`, in `dir`: the folder picked (one the
/// sandbox may write), or None when the person cancelled.
pub async fn pick_folder(window: &WebviewWindow, title: &str, dir: &Path) -> Result<Option<PathBuf>, String> {
    let parent = parent(window).await;
    let (id, title, folder) = (parent.id.clone(), title.to_owned(), portal_logic::nul_path(dir));
    let answer = tauri::async_runtime::spawn_blocking(move || {
        request("folder", |conn, token| {
            let mut options: HashMap<&str, Value<'_>> = HashMap::new();
            options.insert("handle_token", Value::from(token));
            options.insert("modal", Value::Bool(true));
            options.insert("directory", Value::Bool(true));
            options.insert("current_folder", Value::from(folder.clone()));
            conn.call_method(Some(DEST), PATH, Some("org.freedesktop.portal.FileChooser"), "OpenFile", &(id.as_str(), title.as_str(), options))
        })
    })
    .await
    .map_err(|e| e.to_string())?;
    drop(parent);
    let (answer, results) = answer?;
    match answer {
        Answer::Granted => {
            let uris: Vec<String> = results.get("uris").and_then(|v| v.try_clone().ok()).and_then(|v| Vec::<String>::try_from(v).ok()).unwrap_or_default();
            portal_logic::saved_path(&uris).map(Some).ok_or_else(|| "the folder dialog gave no folder".to_owned())
        }
        Answer::Cancelled => Ok(None),
        Answer::Failed => Err("the folder dialog failed".to_owned()),
    }
}

mod linux {
    use std::ffi::{CStr, c_char, c_void};
    use std::sync::mpsc::Sender;

    use gtk::glib::translate::ToGlibPtr;
    use gtk::prelude::*;
    use tauri::WebviewWindow;

    use crate::portal_logic;

    unsafe extern "C" {
        fn dlsym(handle: *mut c_void, symbol: *const c_char) -> *mut c_void;
    }

    /// A GDK function looked up rather than linked (a GDK built without
    /// that backend has none, as in activation.rs); null when absent.
    fn lookup(name: &CStr) -> *mut c_void {
        // SAFETY: RTLD_DEFAULT (a null handle) searches the libraries loaded.
        unsafe { dlsym(std::ptr::null_mut(), name.as_ptr()) }
    }

    fn gdk_window(window: &WebviewWindow) -> Option<gtk::gdk::Window> {
        window.gtk_window().ok().and_then(|gw| gw.window())
    }

    type Exported = unsafe extern "C" fn(*mut gtk::gdk::ffi::GdkWindow, *const c_char, *mut c_void);

    unsafe extern "C" fn exported(_window: *mut gtk::gdk::ffi::GdkWindow, handle: *const c_char, data: *mut c_void) {
        // SAFETY: `data` is the Box<Sender> `name` handed over, alive until
        // `forget` runs; `handle` a NUL-terminated string GDK owns.
        unsafe {
            let tx = &*(data as *const Sender<String>);
            let handle = if handle.is_null() { String::new() } else { CStr::from_ptr(handle).to_string_lossy().into_owned() };
            let _ = tx.send(portal_logic::parent_wayland(&handle));
        }
    }

    unsafe extern "C" fn forget(data: *mut c_void) {
        // SAFETY: the Box `name` made, freed once, by GDK's destroy notify.
        unsafe { drop(Box::from_raw(data as *mut Sender<String>)) };
    }

    /// On the main thread: `window`'s name for the portal, sent on `tx`
    /// (now on X11, once the compositor answers on Wayland, "" otherwise).
    pub fn name(window: &WebviewWindow, tx: Sender<String>) {
        let Some(gdkw) = gdk_window(window) else {
            let _ = tx.send(String::new());
            return;
        };
        let kind = gdkw.display().type_().name();
        if kind == "GdkWaylandDisplay" {
            let f = lookup(c"gdk_wayland_window_export_handle");
            if !f.is_null() {
                // SAFETY: the signature of gdkwayland.h (GTK 3.22):
                // (GdkWindow*, callback, user_data, GDestroyNotify) -> gboolean;
                // the window is a GdkWaylandWindow on that display.
                let f: unsafe extern "C" fn(*mut gtk::gdk::ffi::GdkWindow, Exported, *mut c_void, unsafe extern "C" fn(*mut c_void)) -> i32 =
                    unsafe { std::mem::transmute(f) };
                let data = Box::into_raw(Box::new(tx.clone())) as *mut c_void;
                // SAFETY: as above; on success GDK owns `data` until `forget`.
                if unsafe { f(gdkw.to_glib_none().0, exported, data, forget) } != 0 {
                    return;
                }
                // SAFETY: refused, so GDK kept nothing; ours to free.
                unsafe { forget(data) };
            }
        } else if kind == "GdkX11Display" {
            let f = lookup(c"gdk_x11_window_get_xid");
            if !f.is_null() {
                // SAFETY: gdkx11window.h: (GdkWindow*) -> XID (unsigned long).
                let f: unsafe extern "C" fn(*mut gtk::gdk::ffi::GdkWindow) -> std::ffi::c_ulong = unsafe { std::mem::transmute(f) };
                let xid = unsafe { f(gdkw.to_glib_none().0) };
                let _ = tx.send(portal_logic::parent_x11(u64::from(xid)));
                return;
            }
        }
        let _ = tx.send(String::new());
    }

    /// On the main thread: the Wayland handle `name` exported, taken back.
    pub fn unexport(window: &WebviewWindow) {
        let Some(gdkw) = gdk_window(window) else { return };
        let f = lookup(c"gdk_wayland_window_unexport_handle");
        if !f.is_null() {
            // SAFETY: gdkwayland.h: (GdkWindow*) -> void, on a Wayland window
            // (only an exported one comes here).
            let f: unsafe extern "C" fn(*mut gtk::gdk::ffi::GdkWindow) = unsafe { std::mem::transmute(f) };
            unsafe { f(gdkw.to_glib_none().0) };
        }
    }
}
