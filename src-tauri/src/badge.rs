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
