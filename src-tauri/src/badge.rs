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
//!   Flatpak has none for this either).
//! - **macOS**: the Dock's label, through Tauri.
//! - **Windows, Android**: nothing. Windows has an overlay icon and no count;
//!   the Android launcher counts the app's notices itself.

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
    #[cfg(any(windows, target_os = "android"))]
    {
        let _ = (window, count);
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

    /// Hand the count to the one thread that sends them: off the main
    /// thread, where a sync command runs and the first send connects to the
    /// session bus, and in order, the newest of a burst only.
    pub fn post(count: i64) {
        static WORKER: OnceLock<Mutex<Sender<i64>>> = OnceLock::new();
        let tx = WORKER.get_or_init(|| {
            let (tx, rx) = mpsc::channel::<i64>();
            std::thread::spawn(move || {
                while let Ok(mut count) = rx.recv() {
                    while let Ok(newer) = rx.try_recv() {
                        count = newer;
                    }
                    update(count);
                }
            });
            Mutex::new(tx)
        });
        if let Ok(tx) = tx.lock() {
            let _ = tx.send(count);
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
