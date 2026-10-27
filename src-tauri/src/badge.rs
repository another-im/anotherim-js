//! The unread count on the app's launcher (`unread_badge`, called by the page,
//! ui/src/state/unread.ts): the sum the window's title shows, `(N) another.im`.
//!
//! - **Linux**: the `com.canonical.Unity.LauncherEntry.Update` broadcast,
//!   sent here over zbus for every desktop ID this copy may be known by
//!   (`launcher.rs`). Tauri's own `set_badge_count` speaks the same API, but
//!   through libunity, dlopened, and only while a Unity shell owns
//!   `com.canonical.Unity` -- neither of which a dock or a Flatpak runtime
//!   has -- and for `<productName>.desktop` only. A broadcast signal needs no
//!   `--talk-name` in the Flatpak (the proxy filters the calls an app makes
//!   and the broadcasts it receives, not the ones it sends; Telegram's
//!   Flatpak has none for this either). The count is sent when it changes
//!   and again whenever a dock takes `com.canonical.Unity` on the bus, as
//!   libunity does: Dash to Dock and Ubuntu Dock own that name, keep no
//!   counts across a restart, and GNOME restarts them with every unlock of
//!   the screen (extensions are off on the lock screen).
//! - **macOS**: the Dock's label, through Tauri.
//! - **Windows**: the taskbar button's overlay icon (#52), a red disc with
//!   the count drawn in (`overlay_badge.rs`, "99+" past 99), through
//!   `ITaskbarList3::SetOverlayIcon` on the window that asked, cleared at
//!   0. Tauri's `set_badge_count` does nothing there. The taskbar forgets
//!   an overlay when it makes the button again (the window shown after
//!   hiding to the tray, Explorer restarted), so the window is subclassed
//!   once and its last count put back on `TaskbarButtonCreated`.
//! - **Android**: nothing; the launcher counts the app's notices itself.

#[tauri::command]
pub fn unread_badge(window: tauri::WebviewWindow, count: i64) {
    #[cfg(all(unix, not(target_os = "macos"), not(target_os = "android")))]
    {
        let _ = &window;
        linux::post(count);
    }
    #[cfg(target_os = "macos")]
    {
        let _ = window.set_badge_count((count > 0).then_some(count));
    }
    #[cfg(windows)]
    {
        let target = window.clone();
        let _ = window.run_on_main_thread(move || win::set(&target, count));
    }
    #[cfg(target_os = "android")]
    {
        let _ = (window, count);
    }
}

#[cfg(windows)]
mod win {
    use std::collections::HashMap;
    use std::ffi::c_void;
    use std::sync::{Mutex, OnceLock};

    use windows::Win32::Foundation::{HWND, LPARAM, LRESULT, WPARAM};
    use windows::Win32::System::Com::{CLSCTX_INPROC_SERVER, CoCreateInstance};
    use windows::Win32::UI::Shell::{DefSubclassProc, ITaskbarList3, RemoveWindowSubclass, SetWindowSubclass, TaskbarList};
    use windows::Win32::UI::WindowsAndMessaging::{CreateIcon, DestroyIcon, GetSystemMetrics, HICON, RegisterWindowMessageW, SM_CXSMICON, WM_NCDESTROY};
    use windows::core::{HSTRING, w};

    use crate::overlay_badge;

    /// This module's id among a window's subclasses.
    const SUBCLASS_ID: usize = 0x0BAD_6E52;

    /// The last count per window (its HWND as an integer): what goes back
    /// on when the taskbar makes the window's button again. A window in
    /// here is subclassed.
    fn counts() -> &'static Mutex<HashMap<isize, i64>> {
        static COUNTS: OnceLock<Mutex<HashMap<isize, i64>>> = OnceLock::new();
        COUNTS.get_or_init(|| Mutex::new(HashMap::new()))
    }

    /// The message Explorer sends a window whose taskbar button it made.
    fn button_created() -> u32 {
        static MSG: OnceLock<u32> = OnceLock::new();
        // SAFETY: a constant, NUL-terminated string.
        *MSG.get_or_init(|| unsafe { RegisterWindowMessageW(w!("TaskbarButtonCreated")) })
    }

    /// On the window's own (the main) thread.
    pub fn set(window: &tauri::WebviewWindow, count: i64) {
        let Ok(handle) = window.hwnd() else { return };
        let hwnd = HWND(handle.0 as *mut c_void);
        let key = hwnd.0 as isize;
        let fresh = match counts().lock() {
            Ok(mut map) => map.insert(key, count).is_none(),
            Err(_) => return,
        };
        if fresh {
            let _ = button_created();
            // SAFETY: the window's own handle, on its thread; the procedure
            // is 'static and only reads its arguments.
            if !unsafe { SetWindowSubclass(hwnd, Some(proc_), SUBCLASS_ID, 0) }.as_bool() {
                eprintln!("anotherim: the window could not be subclassed; its taskbar badge may go when the button is made again");
            }
        }
        if let Err(err) = apply(hwnd, count) {
            eprintln!("anotherim: the taskbar badge: {err}");
        }
    }

    /// Put `count` on the window's taskbar button, or clear it at 0.
    fn apply(hwnd: HWND, count: i64) -> windows::core::Result<()> {
        // SAFETY: COM is up on the main thread (the webview's); the list is
        // released when it drops, the icon destroyed once the taskbar has
        // taken its copy, the pixel buffers alive across CreateIcon.
        unsafe {
            let list: ITaskbarList3 = CoCreateInstance(&TaskbarList, None, CLSCTX_INPROC_SERVER)?;
            list.HrInit()?;
            let Some(text) = overlay_badge::label(count) else {
                return list.SetOverlayIcon(hwnd, HICON::default(), w!(""));
            };
            let size = GetSystemMetrics(SM_CXSMICON).clamp(16, 64) as u32;
            let colour = overlay_badge::render(&text, size);
            let mask = overlay_badge::and_mask(size);
            let icon = CreateIcon(None, size as i32, size as i32, 1, 32, mask.as_ptr(), colour.as_ptr())?;
            let done = list.SetOverlayIcon(hwnd, icon, &HSTRING::from(text.as_str()));
            let _ = DestroyIcon(icon);
            done
        }
    }

    unsafe extern "system" fn proc_(hwnd: HWND, msg: u32, wparam: WPARAM, lparam: LPARAM, id: usize, _data: usize) -> LRESULT {
        let key = hwnd.0 as isize;
        if msg == button_created() {
            let count = counts().lock().ok().and_then(|map| map.get(&key).copied());
            if let Some(count) = count.filter(|n| *n > 0) {
                let _ = apply(hwnd, count);
            }
        } else if msg == WM_NCDESTROY {
            if let Ok(mut map) = counts().lock() {
                map.remove(&key);
            }
            // SAFETY: our own subclass of this window, going with it.
            let _ = unsafe { RemoveWindowSubclass(hwnd, Some(proc_), id) };
        }
        // SAFETY: the next procedure in the chain, with what came.
        unsafe { DefSubclassProc(hwnd, msg, wparam, lparam) }
    }
}

#[cfg(all(unix, not(target_os = "macos"), not(target_os = "android")))]
mod linux {
    use std::collections::HashMap;
    use std::path::PathBuf;
    use std::sync::mpsc::{self, Sender};
    use std::sync::{Mutex, OnceLock};

    use zbus::blocking::Connection;
    use zbus::zvariant::Value;

    use crate::launcher;

    /// The bus and the IDs, found once; `None` when there is no session bus.
    fn target() -> &'static Option<(Connection, Vec<String>)> {
        static TARGET: OnceLock<Option<(Connection, Vec<String>)>> = OnceLock::new();
        TARGET.get_or_init(|| {
            let conn = Connection::session().ok()?;
            let var = |k: &str| std::env::var(k).ok();
            let dirs = launcher::data_dirs(var("XDG_DATA_HOME").as_deref(), var("HOME").as_deref(), var("XDG_DATA_DIRS").as_deref());
            let appimage = var("APPIMAGE").map(PathBuf::from);
            let ids = launcher::desktop_ids(var("FLATPAK_ID").as_deref(), appimage.as_deref(), &dirs);
            Some((conn, ids))
        })
    }

    /// What the sending thread is told: a new count, or that a dock came
    /// and the last one is to be sent again.
    enum Post {
        Count(i64),
        Again,
    }

    fn worker() -> &'static Mutex<Sender<Post>> {
        static WORKER: OnceLock<Mutex<Sender<Post>>> = OnceLock::new();
        WORKER.get_or_init(|| {
            let (tx, rx) = mpsc::channel::<Post>();
            std::thread::spawn(move || {
                let mut last: Option<i64> = None;
                // A burst is one send, of its newest count; `Again` alone
                // sends the last one once more.
                while let Ok(first) = rx.recv() {
                    for post in std::iter::once(first).chain(rx.try_iter()) {
                        if let Post::Count(n) = post {
                            last = Some(n);
                        }
                    }
                    if let Some(count) = last {
                        update(count);
                    }
                }
            });
            watch_docks();
            Mutex::new(tx)
        })
    }

    fn send(post: Post) {
        if let Ok(tx) = worker().lock() {
            let _ = tx.send(post);
        }
    }

    /// Hand the count to the one thread that sends them: off the main
    /// thread, where a sync command runs and the first send connects to the
    /// session bus, and in order, the newest of a burst only.
    pub fn post(count: i64) {
        send(Post::Count(count));
    }

    /// Follow `com.canonical.Unity`'s owner on a connection of its own, and
    /// have the count sent again each time a dock takes it.
    fn watch_docks() {
        use zbus::blocking::MessageIterator;
        const UNITY: &str = "com.canonical.Unity";
        const DBUS: &str = "org.freedesktop.DBus";
        let spawned = std::thread::Builder::new().name("launcher-docks".into()).spawn(|| {
            let Ok(conn) = Connection::session() else { return };
            let rule = format!("type='signal',sender='{DBUS}',interface='{DBUS}',member='NameOwnerChanged',arg0='{UNITY}'");
            if conn.call_method(Some(DBUS), "/org/freedesktop/DBus", Some(DBUS), "AddMatch", &(rule.as_str(),)).is_err() {
                return;
            }
            for msg in MessageIterator::from(&conn) {
                let Ok(msg) = msg else { continue };
                let header = msg.header();
                if header.interface().map(|i| i.as_str()) != Some(DBUS) || header.member().map(|m| m.as_str()) != Some("NameOwnerChanged") {
                    continue;
                }
                if let Ok((name, _old, new)) = msg.body().deserialize::<(String, String, String)>() {
                    if name == UNITY && !new.is_empty() {
                        send(Post::Again);
                    }
                }
            }
        });
        if let Err(err) = spawned {
            eprintln!("anotherim: docks are not followed for the launcher badge: {err}");
        }
    }

    fn update(count: i64) {
        let Some((conn, ids)) = target() else { return };
        let (count, visible) = launcher::count_props(count);
        for id in ids {
            let mut props: HashMap<&str, Value<'_>> = HashMap::new();
            props.insert("count", Value::I64(count));
            props.insert("count-visible", Value::Bool(visible));
            let _ = conn.emit_signal(
                None::<&str>,
                launcher::OBJECT_PATH,
                launcher::INTERFACE,
                launcher::SIGNAL,
                &(launcher::app_uri(id), props),
            );
        }
    }
}
