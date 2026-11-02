//! Desktop notifications for the webview's `TauriNotifier` (ui/src/state/
//! notifications.ts): `notify_show` and `notify_withdraw`, and a
//! `notification://activated` event when one is clicked.
//!
//! The webview cannot show them itself -- WebKitGTK's Notification API asks a
//! permission Tauri never grants -- and what the UI needs is exactly what
//! `FdoNotifier.cpp` does for the Qt client: one notice per chat, replaced in
//! place as messages arrive, withdrawn when the chat is read anywhere, and a
//! click that opens the chat.
//!
//! On Linux that is `org.freedesktop.Notifications` spoken directly: `Notify`
//! with the previous id as `replaces_id`, `CloseNotification` to withdraw,
//! and one thread listening for `ActionInvoked` on every notice at once.
//! On Windows the toasts are notify_windows.rs's: one per chat by tag and
//! group, replaced, withdrawn, clicked and replied to the same way, as the
//! app's AppUserModelID (aumid.rs). On macOS notify-rust shows a notice and
//! nothing more.

// Android has no D-Bus connector and shows no notices itself, so the code
// behind them is unused there and says so once rather than per item.
#![cfg_attr(target_os = "android", allow(dead_code))]

use std::collections::HashMap;
use std::sync::Mutex;

use tauri::{AppHandle, Emitter, State};

/// The event a click arrives on in the webview.
const ACTIVATED_EVENT: &str = "notification://activated";

/// The event a reply typed into a notice arrives on (Windows).
#[cfg(target_os = "windows")]
const REPLY_EVENT: &str = "notification://reply";

#[derive(Default)]
pub struct Notices {
    /// UI key (acc\x1fjid) -> the server's notification id.
    ids: Mutex<HashMap<String, u32>>,
    /// UI key -> when a push for that chat last rang (ms), for `push_alerts`.
    /// Read by `push_rings` only, on the Linux connector's pushes.
    #[cfg_attr(not(all(unix, not(target_os = "macos"), not(target_os = "android"))), allow(dead_code))]
    rang: Mutex<HashMap<String, i64>>,
}

impl Notices {
    fn key_for(&self, id: u32) -> Option<String> {
        self.ids.lock().ok()?.iter().find(|(_, v)| **v == id).map(|(k, _)| k.clone())
    }

    /// Whether a push for `key` arriving at `now` rings (and, when it does,
    /// that it rang now), rather than only replacing the notice silently.
    #[cfg(all(unix, not(target_os = "macos"), not(target_os = "android")))]
    pub fn push_rings(&self, key: &str, now: i64) -> bool {
        let showing = self.ids.lock().map(|m| m.contains_key(key)).unwrap_or(false);
        let Ok(mut rang) = self.rang.lock() else { return true };
        let rings = crate::push_notice::rings_again(rang.get(key).copied(), showing, now);
        if rings {
            rang.insert(key.to_owned(), now);
        }
        rings
    }
}

/// Show or replace this chat's notice, with the chat's picture beside it
/// when the page has one (`icon`, a `data:` URL; notify_icon.rs).
/// `silent`: a message sent quietly (urn:tacky:silent:0), or a notice the
/// page keeps quiet: low urgency and no sound, as a push's (`show_for`).
/// Optional, so a page from before it still shows notices.
/// `reply_label`/`reply_hint`: the words of a Reply box, which Windows'
/// toast carries when the page offers one (a chat's notice, not a sealed
/// one or the summary); ignored elsewhere.
///
/// Answers whether the page plays its notice sound: on Windows not while
/// the user is busy, in Do Not Disturb or Focus assist, or has the app's
/// notifications off (notify_windows.rs `quiet_now`, windows-5), when the
/// toast goes up without a banner too; elsewhere always.
///
/// Async, and the show on a blocking thread: never on the main thread. On
/// macOS mac-notification-sys, called there, waits for the delivery by
/// spinning the main run loop (up to 2 s), which hands the webview's next
/// IPC message -- after a wake from sleep, the next chat's notice -- to a
/// nested `notify_show`, whose `ids.lock()` then waited forever on the
/// outer one: the app hung on resume (0.5.7, 0.6.0 hang reports, the user,
/// 2026-10-18). Off the main thread it waits on a condvar instead.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn notify_show(app: AppHandle, key: String, title: String, body: String, icon: Option<String>, silent: Option<bool>, reply_label: Option<String>, reply_hint: Option<String>) -> Result<bool, String> {
    let silent = silent.unwrap_or(false);
    tauri::async_runtime::spawn_blocking(move || {
        use tauri::Manager;
        #[cfg(target_os = "windows")]
        let quiet = crate::notify_windows::quiet_now();
        #[cfg(not(target_os = "windows"))]
        let quiet = crate::toast::Quiet { sound: true, popup: true };
        #[cfg(target_os = "windows")]
        flash_for(&app, silent || !quiet.sound);
        let reply = match (reply_label.as_deref(), reply_hint.as_deref()) {
            (Some(label), Some(hint)) if !label.is_empty() => Some(crate::toast::Reply { label, hint }),
            _ => None,
        };
        let image = icon.as_deref().and_then(|url| icon_file(&app, url));
        show_with(&app.state::<Notices>(), key, &title, &body, silent, image.as_deref(), reply, quiet.popup).map(|()| quiet.sound)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Windows: the taskbar button of the window used last flashes for a
/// notice while the app is shown but not in front (attention.rs).
#[cfg(target_os = "windows")]
fn flash_for(app: &AppHandle, silent: bool) {
    use tauri::Manager;
    let windows: Vec<crate::attention::Shown> = app
        .webview_windows()
        .into_iter()
        .filter(|(label, _)| crate::page_windows::is_page(label))
        .map(|(_, w)| crate::attention::Shown { visible: w.is_visible().unwrap_or(false), focused: w.is_focused().unwrap_or(false) })
        .collect();
    if crate::attention::flash_for_notice(&windows, silent) {
        if let Some(window) = crate::page_window::latest(app) {
            let _ = window.request_user_attention(Some(tauri::UserAttentionType::Informational));
        }
    }
}

/// The picture of a `data:` URL as a file in the app's cache, written once
/// per picture; None when it is not a picture or cannot be written (the
/// notice then goes up without one). Writing a new one prunes the pictures
/// no notice has used for a month (notify_icon.rs).
pub(crate) fn icon_file(app: &AppHandle, url: &str) -> Option<String> {
    use tauri::Manager;
    let (bytes, ext) = crate::notify_icon::decode(url)?;
    let dir = app.path().app_cache_dir().ok()?.join("notify-icons");
    let path = dir.join(crate::notify_icon::file_name(&bytes, ext));
    if path.exists() {
        crate::notify_icon::touch(&path);
    } else {
        std::fs::create_dir_all(&dir).ok()?;
        crate::notify_icon::prune(&dir, crate::notify_icon::MAX_AGE, std::time::SystemTime::now());
        std::fs::write(&path, &bytes).ok()?;
    }
    Some(path.to_string_lossy().into_owned())
}

/// The same, for the shell's own callers (a push, `unifiedpush.rs`).
/// `silent`: without sound and at low urgency (a push, not flagged a
/// mention, for a chat muted with mentions getting through, push_mutes.rs).
#[cfg(all(unix, not(target_os = "macos"), not(target_os = "android")))]
pub fn show_for(notices: &Notices, key: String, title: &str, body: &str, silent: bool) -> Result<(), String> {
    show_with(notices, key, title, body, silent, None, None, true)
}

/// `show_for` with a picture: the path of an image file, or None; a Reply
/// box and the banner held back (`popup` false) on Windows only.
#[allow(clippy::too_many_arguments)]
fn show_with(notices: &Notices, key: String, title: &str, body: &str, silent: bool, image: Option<&str>, reply: Option<crate::toast::Reply<'_>>, popup: bool) -> Result<(), String> {
    // One spelling for the page's keys and a push's (push_notice.rs notice_key).
    let key = crate::push_notice::norm_key(&key);
    // Held across the show, so two notices for one chat at once (the page's
    // and a push's) replace one another rather than both going up.
    let mut ids = notices.ids.lock().map_err(|_| "notices lock poisoned")?;
    #[cfg(target_os = "windows")]
    let shown = crate::notify_windows::show(&key, title, body, silent, image, reply, popup)?;
    #[cfg(not(target_os = "windows"))]
    let shown = {
        let _ = (reply, popup);
        platform::show(ids.get(&key).copied(), title, body, silent, image)?
    };
    if let Some(id) = shown {
        ids.insert(key, id);
    }
    Ok(())
}

/// Withdraw this chat's notice, if one is up.
#[tauri::command]
pub fn notify_withdraw(key: String, notices: State<'_, Notices>) -> Result<(), String> {
    let key = crate::push_notice::norm_key(&key);
    let id = notices.ids.lock().map_err(|_| "notices lock poisoned")?.remove(&key);
    // Windows: by the chat's tag and group, so a toast an earlier run left
    // in the Action Center goes as well.
    #[cfg(target_os = "windows")]
    {
        let _ = id;
        crate::notify_windows::close_key(&key);
    }
    #[cfg(not(target_os = "windows"))]
    if let Some(id) = id {
        platform::close(id);
    }
    Ok(())
}

/// Every notice of the app withdrawn, at its exit: on Windows, where a
/// toast clicked after the exit could not open its chat (notify_windows.rs).
pub fn clear_all() {
    #[cfg(target_os = "windows")]
    crate::notify_windows::clear();
}

/// Withdraw every notice whose key (`acc\x1fjid`) `pick` picks -- the chats
/// the page has just said are muted outright (push_mutes.rs). Only the
/// notices this process put up: their ids die with it.
pub fn withdraw_where(notices: &Notices, pick: impl FnOnce(&[String]) -> Vec<String>) {
    let ids: Vec<u32> = {
        let Ok(mut map) = notices.ids.lock() else { return };
        let keys: Vec<String> = map.keys().cloned().collect();
        pick(&keys).iter().filter_map(|k| map.remove(k)).collect()
    };
    for id in ids {
        platform::close(id);
    }
}

/// Start listening for clicks; called once from setup.
pub fn listen(app: AppHandle) {
    // macOS: notify-rust sends as whichever app it is told to, and when told
    // none it asks AppleScript for `get id of application "use_default"`,
    // which no app is, so macOS put up its "Where is use_default?" chooser
    // of every app on the disk the first time a message came in (the user,
    // 2026-10-10: "it was strange window ... with system apps"), and the
    // notices went out as Finder's. Ours is the bundle's identifier. Set
    // once, before any notice; when the app runs unbundled (no app has
    // that identifier) it fails, is not retried, and the notices go out
    // as Finder's without a dialog.
    #[cfg(target_os = "macos")]
    {
        if let Err(e) = notify_rust::set_application(&app.config().identifier) {
            eprintln!("anotherim: notices will not carry the app's name: {e}");
        }
    }
    // Windows: a reply typed into a toast, sent by the page to the chat.
    #[cfg(target_os = "windows")]
    {
        let app = app.clone();
        crate::notify_windows::listen_reply(move |id, text| {
            use tauri::Manager;
            let Some(key) = app.state::<Notices>().key_for(id) else { return };
            let _ = app.emit(REPLY_EVENT, serde_json::json!({ "key": key, "text": text }));
        });
    }
    platform::listen(move |id, closed, token| {
        use tauri::Manager;
        let notices = app.state::<Notices>();
        let Some(key) = notices.key_for(id) else { return };
        if closed {
            if let Ok(mut ids) = notices.ids.lock() {
                ids.remove(&key);
            }
            return;
        }
        if let Some(window) = app.get_webview_window("main") {
            crate::app::bring_up_with(&window, token);
        }
        let _ = app.emit(ACTIVATED_EVENT, serde_json::json!({ "key": key }));
    });
}

/// Freedesktop body text is markup on most servers.
#[cfg(any(all(unix, not(target_os = "macos"), not(target_os = "android")), test))]
pub(crate) fn escape(s: &str) -> String {
    s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;")
}

#[cfg(all(unix, not(target_os = "macos"), not(target_os = "android")))]
mod platform {
    use std::collections::HashMap;

    use zbus::blocking::Connection;
    use zbus::zvariant::Value;

    const DEST: &str = "org.freedesktop.Notifications";
    const PATH: &str = "/org/freedesktop/Notifications";

    /// The process's one session connection (bus.rs), shared by every
    /// notice and the click listener. GNOME Shell destroys a notice's
    /// source -- the notice with it -- the moment the bus name that sent it
    /// goes away, whenever it can tie the sender to an app, which it does
    /// for us by our window's pid (notificationDaemon.js, `_onNameVanished`):
    /// a connection opened per notice and dropped after the call took every
    /// notice down as soon as it was shown, so none was ever seen.
    fn session() -> Result<Connection, String> {
        crate::bus::session()
    }

    pub fn show(previous: Option<u32>, title: &str, body: &str, silent: bool, image: Option<&str>) -> Result<Option<u32>, String> {
        let conn = session()?;
        let mut hints: HashMap<&str, Value<'_>> = HashMap::new();
        hints.insert("desktop-entry", Value::from("im.another.messenger"));
        hints.insert("category", Value::from("im.received"));
        // The chat's picture, where Gajim and Dino put the avatar: the
        // spec's image-path, a file the server reads.
        if let Some(path) = image {
            hints.insert("image-path", Value::from(path));
        }
        // Normal, mention or not: critical keeps a notice on screen until it
        // is dismissed, which is more than any message deserves. A silent
        // one (a push for a chat muted but for mentions, not flagged a
        // mention) is low, which most servers keep in the list without a
        // banner, and plays no sound.
        hints.insert("urgency", Value::U8(if silent { 0 } else { 1 }));
        if silent {
            hints.insert("suppress-sound", Value::Bool(true));
        }
        let actions = ["default", "Open"];
        let reply = conn
            .call_method(
                Some(DEST),
                PATH,
                Some(DEST),
                "Notify",
                &(
                    "another.im",
                    previous.unwrap_or(0),
                    "im.another.messenger",
                    title,
                    super::escape(body),
                    &actions[..],
                    hints,
                    -1i32,
                ),
            )
            .map_err(|e| format!("Notify failed: {e}"))?;
        let id: u32 = reply.body().deserialize().map_err(|e| format!("Notify answered oddly: {e}"))?;
        Ok(Some(id))
    }

    pub fn close(id: u32) {
        if let Ok(conn) = session() {
            let _ = conn.call_method(Some(DEST), PATH, Some(DEST), "CloseNotification", &(id,));
        }
    }

    /// `on(id, closed, token)` for every click (`ActionInvoked`) and
    /// dismissal (`NotificationClosed`), on a thread of its own for the
    /// app's life. `token`: the xdg-activation token the server sent for
    /// that click (`ActivationToken`, notification spec 1.2, just before
    /// `ActionInvoked`), without which Wayland does not raise the window.
    pub fn listen(on: impl Fn(u32, bool, Option<String>) + Send + 'static) {
        std::thread::Builder::new()
            .name("notices".into())
            .spawn(move || {
                let Ok(conn) = session() else { return };
                let rule = zbus::MatchRule::builder().msg_type(zbus::message::Type::Signal).interface(DEST).map(|b| b.build());
                let Ok(signals) = crate::bus::signals(&conn, rule) else { return };
                // Tokens by notice, from the signal before the click.
                let mut tokens: HashMap<u32, String> = HashMap::new();
                for msg in signals {
                    let Ok(msg) = msg else { continue };
                    let header = msg.header();
                    if header.interface().map(|i| i.as_str()) != Some(DEST) {
                        continue;
                    }
                    match header.member().map(|m| m.as_str()) {
                        Some("ActivationToken") => {
                            if let Ok((id, token)) = msg.body().deserialize::<(u32, String)>() {
                                tokens.insert(id, token);
                            }
                        }
                        Some("ActionInvoked") => {
                            if let Ok((id, _action)) = msg.body().deserialize::<(u32, String)>() {
                                on(id, false, tokens.remove(&id));
                            }
                        }
                        Some("NotificationClosed") => {
                            if let Ok((id, _reason)) = msg.body().deserialize::<(u32, u32)>() {
                                tokens.remove(&id);
                                on(id, true, None);
                            }
                        }
                        _ => {}
                    }
                }
            })
            .ok();
    }
}

// Android: the system WebView cannot show a notification and neither can
// this process without a Java side; nothing is shown, and nothing fails.
#[cfg(target_os = "android")]
mod platform {
    pub fn show(_previous: Option<u32>, _title: &str, _body: &str, _silent: bool, _image: Option<&str>) -> Result<Option<u32>, String> {
        Ok(None)
    }

    pub fn close(_id: u32) {}

    pub fn listen(_on: impl Fn(u32, bool, Option<String>) + Send + 'static) {}
}

// Windows: notify_windows.rs, which `show_with` and `notify_withdraw` call
// by the chat's key; the ids notify.rs keeps close the same toasts.
#[cfg(target_os = "windows")]
mod platform {
    pub fn close(id: u32) {
        crate::notify_windows::close(id);
    }

    pub fn listen(on: impl Fn(u32, bool, Option<String>) + Send + Sync + 'static) {
        crate::notify_windows::listen(on);
    }
}

#[cfg(target_os = "macos")]
mod platform {
    // notify-rust plays no sound of its own here (no sound_name: macOS's
    // none); the page's own sound is what a notice plays, and it plays none
    // for a quiet one.
    pub fn show(_previous: Option<u32>, title: &str, body: &str, _silent: bool, image: Option<&str>) -> Result<Option<u32>, String> {
        let mut n = notify_rust::Notification::new();
        n.appname("another.im").summary(title).body(body);
        // The chat's picture: the notice's content image.
        if let Some(path) = image {
            n.image_path(path);
        }
        n.show()
            .map(|_| None)
            .map_err(|e| e.to_string())
    }

    pub fn close(_id: u32) {}

    pub fn listen(_on: impl Fn(u32, bool, Option<String>) + Send + 'static) {}
}

#[cfg(test)]
mod tests {
    #[test]
    fn body_markup_is_escaped() {
        assert_eq!(super::escape("<b>tea & cake</b>"), "&lt;b&gt;tea &amp; cake&lt;/b&gt;");
    }
}
