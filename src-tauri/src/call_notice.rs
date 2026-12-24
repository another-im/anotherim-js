//! An incoming call's own notice on the Linux desktop: `notify_call` while a call rings at us, `notify_call_withdraw`
//! as it stops ringing (the page's state/call-notices.ts follows its calls
//! and says which), and the notice's Answer, Decline and click carried out
//! here. What the notice asks of the server and what each button does are
//! call_notice_logic.rs's (`make test-shell`).
//!
//! The buttons reach the call the way a call window's own buttons do: the
//! main window is told `call-window://action` `{key, action}` (`accept`,
//! `reject`), which its CallWindows hands to the store's `callAction`. Answer
//! and a click on the notice bring the call's window up -- out of the tile
//! -- with the activation token the server sent for that click
//! (`ActivationToken`, spec 1.2), which is what lets it take the focus on
//! Wayland: a ringing call alone has none to give (activation.rs). Where the
//! call has no window of its own (the page draws it in its sheet), the main
//! window comes up instead and is told `expand`, which opens the sheet.
//!
//! Over bus.rs's kept session connection, as notify.rs's notices are: GNOME
//! drops every notice of a sender whose name goes away. A message notice
//! and a call's are told apart by the server's id, unique to the server, so
//! notify.rs's listener ignores these and this one ignores those.
//!
//! macOS and Windows have their own notices (their wave-2 lanes); there the
//! commands do nothing and answer false, and the call rings in its window
//! as before.

#![cfg_attr(not(all(unix, not(target_os = "macos"), not(target_os = "android"))), allow(dead_code, unused_imports))]

use std::sync::Mutex;

use tauri::{AppHandle, WebviewWindow};

use crate::call_notice_logic::Shown;

/// The window that owns the calls (page_windows.rs MAIN, state/call-window.ts OWNER).
const OWNER: &str = "main";
/// A call window's button, as the main window hears it (state/call-window.ts ACTION).
const ACTION_EVENT: &str = "call-window://action";

#[derive(Default)]
pub struct CallNotices {
    shown: Mutex<Shown>,
    /// The shows out at the server now (notice_ids.rs): `shown` is not held
    /// across a `Notify`, which would stop every withdraw and click of a
    /// call until the server answered (B2-M1).
    flight: crate::notice_ids::InFlight,
    /// One show at a time, so two for one call replace each other.
    gate: Mutex<()>,
}

impl crate::notice_ids::Kept for Shown {
    fn previous(&self, key: &str) -> Option<u32> {
        self.id(key)
    }
    fn keep(&mut self, key: String, id: u32) {
        self.put(&key, id);
    }
}

/// Only the window that owns the calls posts their notices.
fn from_owner(window: &WebviewWindow) -> Result<(), String> {
    if window.label() == OWNER { Ok(()) } else { Err("not from this window".to_owned()) }
}

/// Show (or replace) the notice of call `key` ringing at us: `title` the
/// caller's name, `body` the page's "Incoming call", `answer` and
/// `decline` the buttons' words, `icon` the caller's picture (a `data:`
/// URL, as `notify_show` takes it). True when a notice went up.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn notify_call(
    app: AppHandle,
    window: WebviewWindow,
    key: String,
    title: String,
    body: String,
    answer: String,
    decline: String,
    icon: Option<String>,
) -> Result<bool, String> {
    from_owner(&window)?;
    if key.is_empty() || key.len() > crate::call_windows::MAX_ID {
        return Err("no call".to_owned());
    }
    #[cfg(all(unix, not(target_os = "macos"), not(target_os = "android")))]
    {
        tauri::async_runtime::spawn_blocking(move || {
            use tauri::Manager;
            let image = icon.as_deref().and_then(|url| crate::notify::icon_file(&app, url, ""));
            let notices = app.state::<CallNotices>();
            crate::notice_ids::show_unlocked(
                &notices.shown,
                &notices.flight,
                &notices.gate,
                key,
                |previous| linux::show(previous, &title, &body, &answer, &decline, image.as_deref()).map(Some),
                linux::close,
            )?;
            Ok(true)
        })
        .await
        .map_err(|e| e.to_string())?
    }
    #[cfg(not(all(unix, not(target_os = "macos"), not(target_os = "android"))))]
    {
        let _ = (app, title, body, answer, decline, icon);
        Ok(false)
    }
}

/// The call `key` no longer rings here: its notice goes, if one is up.
/// Async, the close on a blocking thread, as notify.rs's `notify_withdraw`:
/// never a D-Bus round trip on GTK's main thread (L-3).
#[tauri::command]
pub async fn notify_call_withdraw(app: AppHandle, window: WebviewWindow, key: String) -> Result<(), String> {
    from_owner(&window)?;
    tauri::async_runtime::spawn_blocking(move || {
        use tauri::Manager;
        let notices = app.state::<CallNotices>();
        // A show out for the call now keeps nothing (notice_ids.rs).
        notices.flight.withdrawn(&key);
        let id = notices.shown.lock().map_err(|_| "call notices lock poisoned")?.take(&key);
        #[cfg(all(unix, not(target_os = "macos"), not(target_os = "android")))]
        if let Some(id) = id {
            linux::close(id);
        }
        #[cfg(not(all(unix, not(target_os = "macos"), not(target_os = "android"))))]
        let _ = id;
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// The notification daemon went away or was replaced (L-4): every call
/// notice went with it, and the next daemon numbers its notices from 1
/// again, so an id kept here would be another app's.
pub fn forget_all(app: &AppHandle) {
    use tauri::Manager;
    if let Some(notices) = app.try_state::<CallNotices>() {
        if let Ok(mut shown) = notices.shown.lock() {
            *shown = Shown::default();
        }
    }
}

/// At the app's exit: a ringing call's notice, which never expires, goes
/// with it. Some servers (KDE's) keep the notices of a program that is gone.
pub fn clear_all(app: &AppHandle) {
    #[cfg(all(unix, not(target_os = "macos"), not(target_os = "android")))]
    {
        use tauri::Manager;
        let ids = app.try_state::<CallNotices>().and_then(|n| n.shown.lock().ok().map(|mut s| s.take_all()));
        ids.into_iter().flatten().for_each(linux::close);
    }
    #[cfg(not(all(unix, not(target_os = "macos"), not(target_os = "android"))))]
    let _ = app;
}

/// Start listening for the notices' buttons; called once from setup.
pub fn listen(app: AppHandle) {
    #[cfg(all(unix, not(target_os = "macos"), not(target_os = "android")))]
    linux::listen(move |id, event| {
        use tauri::{Emitter, Manager};
        let notices = app.state::<CallNotices>();
        let key = match &event {
            linux::Event::Closed => {
                let _ = notices.shown.lock().map(|mut s| s.closed(id));
                return;
            }
            linux::Event::Action(..) => match notices.shown.lock().ok().and_then(|s| s.key(id).map(str::to_owned)) {
                Some(k) => k,
                None => return,
            },
        };
        let linux::Event::Action(act, token) = event else { return };
        if let Some(action) = act.page_action() {
            let _ = app.emit_to(OWNER, ACTION_EVENT, serde_json::json!({ "key": key, "action": action }));
        }
        if act.raises() && !crate::call_window::bring_up_call(&app, &key, token.clone()) {
            // No window of its own: the call is the main window's sheet.
            if let Some(main) = app.get_webview_window(OWNER) {
                crate::app::bring_up_with(&main, token);
            }
            let _ = app.emit_to(OWNER, ACTION_EVENT, serde_json::json!({ "key": key, "action": "expand" }));
        }
    });
    #[cfg(not(all(unix, not(target_os = "macos"), not(target_os = "android"))))]
    let _ = app;
}

#[cfg(all(unix, not(target_os = "macos"), not(target_os = "android")))]
mod linux {
    use std::collections::HashMap;

    use zbus::zvariant::Value;

    use crate::call_notice_logic::{self as logic, Act};

    const DEST: &str = "org.freedesktop.Notifications";
    const PATH: &str = "/org/freedesktop/Notifications";

    /// How long `Notify` and `CloseNotification` may take, as notify.rs's.
    const WITHIN: std::time::Duration = std::time::Duration::from_secs(5);

    pub fn show(previous: Option<u32>, title: &str, body: &str, answer: &str, decline: &str, image: Option<&str>) -> Result<u32, String> {
        let conn = crate::bus::session()?;
        let mut hints: HashMap<&str, Value<'_>> = HashMap::new();
        hints.insert("desktop-entry", Value::from("im.another.messenger"));
        hints.insert("category", Value::from(logic::CATEGORY));
        hints.insert("urgency", Value::U8(logic::URGENCY));
        hints.insert("resident", Value::Bool(true));
        // The ringtone is the page's, looping while the call rings
        // (state/call-sounds.ts); the server's one-off sound would only
        // sound over it.
        hints.insert("suppress-sound", Value::Bool(true));
        if let Some(path) = image {
            hints.insert("image-path", Value::from(path));
        }
        let actions = logic::actions(answer, decline);
        let actions: Vec<&str> = actions.iter().map(String::as_str).collect();
        // Given up after WITHIN: a server that never answers loses this
        // notice, not the call's withdraw and every notice after it.
        let reply = crate::bus::call_within(
            &conn,
            DEST,
            PATH,
            DEST,
            "Notify",
            &(
                "another.im",
                previous.unwrap_or(0),
                "im.another.messenger",
                logic::text(title, "another.im"),
                crate::notify::escape(&logic::text(body, "")),
                &actions[..],
                hints,
                logic::TIMEOUT,
            ),
            WITHIN,
        )
        .map_err(|e| format!("Notify failed: {e}"))?;
        let id = reply.body().deserialize::<u32>().map_err(|e| format!("Notify answered oddly: {e}"))?;
        crate::notice_bus::answered(&reply);
        Ok(id)
    }

    pub fn close(id: u32) {
        if let Ok(conn) = crate::bus::session() {
            let _ = crate::bus::call_within(&conn, DEST, PATH, DEST, "CloseNotification", &(id,), WITHIN);
        }
    }

    pub enum Event {
        /// A button or the notice itself, with the click's activation token.
        Action(Act, Option<String>),
        /// The notice went (dismissed, expired, closed).
        Closed,
    }

    /// `on(id, event)` for every action and dismissal of the server's
    /// (notice_bus.rs), on a thread of its own for the app's life, where `on`
    /// may take the calls' lock; `on` picks out the calls'.
    pub fn listen(on: impl Fn(u32, Event) + Send + 'static) {
        use crate::notice_signals::Signal;
        let signals = crate::notice_bus::subscribe();
        std::thread::Builder::new()
            .name("call-notices".into())
            .spawn(move || {
                for signal in signals {
                    match signal {
                        Signal::Action { id, action, token } => {
                            if let Some(act) = Act::from_key(&action) {
                                on(id, Event::Action(act, token));
                            }
                        }
                        Signal::Closed { id } => on(id, Event::Closed),
                    }
                }
            })
            .ok();
    }
}
