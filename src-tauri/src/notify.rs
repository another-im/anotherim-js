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

use tauri::{AppHandle, Emitter};

/// The event a click arrives on in the webview.
const ACTIVATED_EVENT: &str = "notification://activated";

/// The event a reply typed into a notice arrives on (Windows).
#[cfg(any(target_os = "windows", target_os = "macos"))]
const REPLY_EVENT: &str = "notification://reply";

/// The event a notice's Mark read button arrives on (Windows).
#[cfg(any(target_os = "windows", target_os = "macos"))]
const READ_EVENT: &str = "notification://read";

#[derive(Default)]
pub struct Notices {
    /// UI key (acc\x1fjid) -> the server's notification id.
    ids: Mutex<HashMap<String, u32>>,
    /// UI key -> when a push for that chat last rang (ms), for `push_alerts`.
    /// Read by `push_rings` only, on the Linux connector's pushes.
    #[cfg_attr(not(all(unix, not(target_os = "macos"), not(target_os = "android"))), allow(dead_code))]
    rang: Mutex<HashMap<String, i64>>,
    /// The UI keys whose notice up is a call push's: what a `callend` push
    /// takes down, and not a message's notice that replaced it since.
    #[cfg_attr(not(all(unix, not(target_os = "macos"), not(target_os = "android"))), allow(dead_code))]
    calls: Mutex<crate::push_notice::CallNotices>,
    /// The messages the page told and the chats read (`Live`), for a push
    /// that comes late.
    #[cfg(all(unix, not(target_os = "macos"), not(target_os = "android")))]
    pub live: Mutex<crate::push_notice::Live>,
    /// The shows out at the platform now, and whether a withdraw came for
    /// each meanwhile (notice_ids.rs): `ids` is not held across a show.
    flight: crate::notice_ids::InFlight,
    /// One show at a time, so two for one chat replace each other.
    show_gate: Mutex<()>,
}

impl Notices {
    /// Whether any notice this process put up is still on screen, as far
    /// as it knows: shown and not yet closed or withdrawn. A push start
    /// stays while one is (app.rs `linger`).
    pub fn any_up(&self) -> bool {
        self.ids.lock().map(|m| !m.is_empty()).unwrap_or(false)
    }

    /// Every notice forgotten: the notification daemon that showed them
    /// went away or was replaced (L-4, `listen`), taking them along.
    #[cfg(all(unix, not(target_os = "macos"), not(target_os = "android")))]
    fn forget_all(&self) {
        if let Ok(mut ids) = self.ids.lock() {
            ids.clear();
        }
        if let Ok(mut rang) = self.rang.lock() {
            rang.clear();
        }
    }

    fn key_for(&self, id: u32) -> Option<String> {
        self.ids.lock().ok()?.iter().find(|(_, v)| **v == id).map(|(k, _)| k.clone())
    }

    /// `key`'s notice now up is a call push's (after its `show_for`).
    #[cfg(all(unix, not(target_os = "macos"), not(target_os = "android")))]
    pub fn call_shown(&self, key: &str) {
        if let Ok(mut c) = self.calls.lock() {
            c.shown(&crate::push_notice::norm_key(key), true);
        }
    }

    /// A call's end for `key`: whether its notice up is the call's, to withdraw.
    #[cfg(all(unix, not(target_os = "macos"), not(target_os = "android")))]
    pub fn call_ended(&self, key: &str) -> bool {
        self.calls.lock().map(|mut c| c.ended(&crate::push_notice::norm_key(key))).unwrap_or(false)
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
/// `silent`: a message sent quietly (https://ns.another.im/silent/0), or a notice the
/// page keeps quiet: low urgency and no sound, as a push's (`show_for`).
/// Optional, so a page from before it still shows notices.
/// `reply_label`/`reply_hint`: the words of a Reply box, which Windows'
/// toast carries when the page offers one (a chat's notice, not a sealed
/// one or the summary), and `read_label` those of a Mark read button
/// beside it; ignored elsewhere.
///
/// Answers whether the page plays its notice sound: on Windows not while
/// the user is in a game or a presentation, in Do Not Disturb or Focus assist, or has the app's
/// notifications off (notify_windows.rs `quiet_now`), when the
/// toast goes up without a banner too; on a Mac not when the notice carried
/// its own sound (below); elsewhere always.
///
/// On macOS also: `sound`, the page's notice sound by name when
/// Settings' Sound is on, which the notice itself carries; `row`, the
/// message's id (Message.id), for Mark as read; `actions`, whether the notice offers
/// Reply and Mark as read (a chat's message); `ids`, the message's ids, so a
/// notice the shell already told is only replaced quietly.
/// A notice that carried a sound of its own answers false, so the page
/// plays none (a Mac that fell back to notify-rust answers true).
///
/// Async, and the show on a blocking thread: never on the main thread. On
/// macOS mac-notification-sys, called there, waits for the delivery by
/// spinning the main run loop (up to 2 s), which hands the webview's next
/// IPC message -- after a wake from sleep, the next chat's notice -- to a
/// nested `notify_show`, whose `ids.lock()` then waited forever on the
/// outer one: the app would hang on resume. Off the main thread it waits
/// on a condvar instead.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn notify_show(
    app: AppHandle,
    key: String,
    title: String,
    body: String,
    icon: Option<String>,
    silent: Option<bool>,
    reply_label: Option<String>,
    reply_hint: Option<String>,
    read_label: Option<String>,
    sound: Option<String>,
    row: Option<String>,
    acc: Option<String>,
    jid: Option<String>,
    actions: Option<bool>,
    ids: Option<Vec<String>>,
) -> Result<bool, String> {
    let silent = silent.unwrap_or(false);
    #[cfg(not(target_os = "macos"))]
    let _ = (&sound, &row, &acc, &jid, actions, &ids);
    // Diagnostic for interop#67 / interop#88 bug 2 ($ANOTHERIM_TRACE): the
    // page's ask reached the shell; the chat's key only, never the words.
    let trace = crate::app::tracing().then(|| key.clone());
    if let Some(key) = &trace {
        eprintln!("notify: notify_show for {key:?}");
    }
    let began = std::time::Instant::now();
    let shown = tauri::async_runtime::spawn_blocking(move || {
        use tauri::Manager;
        #[cfg(target_os = "windows")]
        let quiet = crate::notify_windows::quiet_now();
        #[cfg(not(target_os = "windows"))]
        let quiet = crate::toast::Quiet { sound: true, popup: true };
        #[cfg(target_os = "windows")]
        flash_for(&app, silent || !quiet.sound);
        let reply = match (reply_label.as_deref(), reply_hint.as_deref()) {
            (Some(label), Some(hint)) if !label.is_empty() => Some(crate::toast::Reply { label, hint, read: read_label.as_deref() }),
            _ => None,
        };
        // Before it is shown: a push waiting for the same message is late already.
        #[cfg(all(unix, not(target_os = "macos"), not(target_os = "android")))]
        if let (Some(ids), Ok(mut live)) = (&ids, app.state::<Notices>().live.lock()) {
            live.told(&crate::push_notice::norm_key(&key), ids);
        }
        let image = icon.as_deref().and_then(|url| icon_file(&app, url, key.split_once('\u{1f}').map_or("", |(acc, _)| acc)));
        // A Mac notice that carried its own sound: none of the page's.
        #[cfg(target_os = "macos")]
        if crate::notify_mac::active() {
            let _ = &reply;
            let page = mac::PageNotice { sound: sound.as_deref(), row: row.as_deref().unwrap_or(""), acc: acc.as_deref().unwrap_or(""), chat: jid.as_deref().unwrap_or(""), actions: actions.unwrap_or(false), ids: ids.unwrap_or_default() };
            return mac::page_show(&app.state::<Notices>(), &key, &title, &body, silent, image.as_deref(), page).map(|sounded| !sounded);
        }
        show_with(&app.state::<Notices>(), key, &title, &body, silent, image.as_deref(), reply, quiet.popup).map(|()| quiet.sound)
    })
    .await
    .map_err(|e| e.to_string())
    .and_then(|r| r);
    // And what the page is answered, with the time it took.
    if let Some(key) = &trace {
        trace_answer("notify_show", key, began, &shown);
    }
    shown
}

/// `$ANOTHERIM_TRACE`: a notice command's answer to the page (interop#88 bug 2).
fn trace_answer<T: std::fmt::Debug>(cmd: &str, key: &str, began: std::time::Instant, answer: &Result<T, String>) {
    let ms = began.elapsed().as_millis();
    match answer {
        Ok(v) => eprintln!("notify: {cmd} for {key:?} answered {v:?} after {ms} ms"),
        Err(e) => eprintln!("notify: {cmd} for {key:?} failed after {ms} ms: {e}"),
    }
}

/// What the page says of its notices: every chat's name,
/// whether it is a room and how quiet (state/notice-context.ts), whether
/// its throttle runs, the notice sound by name ("" for none) and the
/// actions' words. Kept for the shell's own notices on macOS; nothing
/// elsewhere.
#[tauri::command]
pub fn notify_context(json: String) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    return mac::context(&json);
    #[cfg(not(target_os = "macos"))]
    {
        let _ = json;
        Ok(())
    }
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

/// The folder under notify_icon.rs's DIR that holds the pictures of `acc`'s
/// notices, "" for no account: a name of its own that is a folder's
/// whatever the address, so they go with it (account_files.rs).
pub(crate) fn account_dir(acc: &str) -> String {
    if acc.is_empty() {
        return String::new();
    }
    let digest: [u8; 32] = <sha2::Sha256 as sha2::Digest>::digest(acc.to_lowercase().as_bytes()).into();
    digest[..16].iter().map(|b| format!("{b:02x}")).collect()
}

/// The picture of a `data:` URL as a file in the app's cache, in `acc`'s
/// folder ([`account_dir`]), written once per picture; None when it is not a picture or cannot be written (the
/// notice then goes up without one). Writing a new one prunes the pictures
/// no notice has used for a month (notify_icon.rs).
pub(crate) fn icon_file(app: &AppHandle, url: &str, acc: &str) -> Option<String> {
    use tauri::Manager;
    let (bytes, ext) = crate::notify_icon::decode(url)?;
    let root = app.path().app_cache_dir().ok()?.join(crate::notify_icon::DIR);
    let own = account_dir(acc);
    let dir = if own.is_empty() { root.clone() } else { root.join(own) };
    // Named by the bytes the page sent, so a WebP's PNG is made once (D-6).
    let digest: [u8; 32] = <sha2::Sha256 as sha2::Digest>::digest(&bytes).into();
    let path = dir.join(crate::notify_icon::file_name(&digest, crate::notify_icon::stored_ext(ext)));
    if path.exists() {
        crate::notify_icon::touch(&path);
    } else {
        let bytes = if ext == "webp" { webp_as_png(&bytes)? } else { bytes };
        // The user's alone, as the shell's other copies (private_files.rs, N3-3).
        crate::private_files::dir(&dir).ok()?;
        // The ones in no account's folder too: a call's, an older build's.
        crate::notify_icon::prune(&root, crate::notify_icon::MAX_AGE, std::time::SystemTime::now());
        crate::notify_icon::prune(&dir, crate::notify_icon::MAX_AGE, std::time::SystemTime::now());
        if let Err(e) = crate::private_files::write_new(&path, &bytes) {
            // Another notice wrote the same picture meanwhile: it is there.
            if e.kind() != std::io::ErrorKind::AlreadyExists {
                return None;
            }
        }
    }
    Some(path.to_string_lossy().into_owned())
}

/// A WebP avatar as PNG (D-6), with sticker_webp.rs's decoder and its
/// bounds; None when it does not decode (the notice then goes without a
/// picture rather than with one the system refuses).
fn webp_as_png(bytes: &[u8]) -> Option<Vec<u8>> {
    use image::{ImageFormat, ImageReader, Limits};
    if bytes.len() > crate::sticker_webp::MAX_INPUT {
        return None;
    }
    let mut limits = Limits::default();
    limits.max_image_width = Some(crate::sticker_webp::MAX_SIDE);
    limits.max_image_height = Some(crate::sticker_webp::MAX_SIDE);
    limits.max_alloc = Some(crate::sticker_webp::MAX_ALLOC);
    let mut reader = ImageReader::with_format(std::io::Cursor::new(bytes), ImageFormat::WebP);
    reader.limits(limits);
    let img = reader.decode().ok()?;
    let mut out = Vec::new();
    img.write_to(&mut std::io::Cursor::new(&mut out), ImageFormat::Png).ok()?;
    Some(out)
}

/// The same, for the shell's own callers (a push, `unifiedpush.rs`).
/// `silent`: without sound and at low urgency (a push, not flagged a
/// mention, for a quiet chat, push_mutes.rs; a message sent quietly; a repeat).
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
    // The ids are not held across the platform's show (notice_ids.rs): a
    // `Notify` that hangs would block every withdraw, click and show after
    // it. Shows still go one at a time, so two notices for one chat at once
    // (the page's and a push's) replace one another rather than both going
    // up; a withdraw that comes meanwhile closes what the show put up.
    #[cfg(target_os = "windows")]
    let (show, close) = {
        let k = key.clone();
        let k2 = key.clone();
        (
            move |_previous: Option<u32>| crate::notify_windows::show(&k, title, body, silent, image, reply, popup),
            move |_id: u32| crate::notify_windows::close_key(&k2),
        )
    };
    #[cfg(not(target_os = "windows"))]
    let (show, close) = {
        let _ = (reply, popup);
        (move |previous: Option<u32>| platform::show(previous, title, body, silent, image), platform::close)
    };
    crate::notice_ids::show_unlocked(&notices.ids, &notices.flight, &notices.show_gate, key.clone(), show, close)?;
    // Whatever it is now, it is no call push's (that one says so after).
    if let Ok(mut c) = notices.calls.lock() {
        c.shown(&key, false);
    }
    Ok(())
}

/// Whether this chat's notice is on screen, as far as this process knows.
#[tauri::command]
pub fn notice_showing(key: String, notices: tauri::State<'_, Notices>) -> bool {
    notices.ids.lock().is_ok_and(|ids| ids.contains_key(&key))
}

/// Withdraw this chat's notice, if one is up.
///
/// Async, the close on a blocking thread (L-3): a command without `async`
/// runs on the main thread, GTK's loop on Linux, and `CloseNotification` to
/// a notification daemon that is restarting waits for its D-Bus activation
/// (up to the bus's 25 s): reading a chat froze every window meanwhile.
#[tauri::command]
pub async fn notify_withdraw(app: AppHandle, key: String) -> Result<(), String> {
    let trace = crate::app::tracing().then(|| key.clone());
    if let Some(key) = &trace {
        eprintln!("notify: notify_withdraw for {key:?}");
    }
    let began = std::time::Instant::now();
    let done = tauri::async_runtime::spawn_blocking(move || {
        use tauri::Manager;
        withdraw_key(&app.state::<Notices>(), &key)
    })
    .await
    .map_err(|e| e.to_string())
    .and_then(|r| r);
    if let Some(key) = &trace {
        trace_answer("notify_withdraw", key, began, &done);
    }
    done
}

fn withdraw_key(notices: &Notices, key: &str) -> Result<(), String> {
    let key = crate::push_notice::norm_key(key);
    // A show out for the chat now keeps nothing (notice_ids.rs).
    notices.flight.withdrawn(&key);
    let id = notices.ids.lock().map_err(|_| "notices lock poisoned")?.remove(&key);
    crate::app::linger_wake();
    // macOS: the chat's notice by its identifier, whoever posted it and in
    // whichever run.
    #[cfg(target_os = "macos")]
    if crate::notify_mac::active() {
        mac::withdraw(&key);
        return Ok(());
    }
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
    let (keys, ids): (Vec<String>, Vec<u32>) = {
        // A show out at the platform now is a notice up too (notice_ids.rs).
        let out = notices.flight.keys();
        let Ok(mut map) = notices.ids.lock() else { return };
        let mut keys: Vec<String> = map.keys().cloned().collect();
        keys.extend(out.into_iter().filter(|k| !map.contains_key(k)));
        let picked = pick(&keys);
        picked.iter().for_each(|k| notices.flight.withdrawn(k));
        picked.into_iter().filter_map(|k| map.remove(&k).map(|id| (k, id))).unzip()
    };
    crate::app::linger_wake();
    #[cfg(target_os = "macos")]
    if crate::notify_mac::active() {
        keys.iter().for_each(|k| mac::withdraw(k));
        return;
    }
    let _ = keys;
    for id in ids {
        platform::close(id);
    }
}

/// Start listening for clicks; called once from setup.
pub fn listen(app: AppHandle) {
    // macOS: notify-rust sends as whichever app it is told to, and when told
    // none it asks AppleScript for `get id of application "use_default"`,
    // which no app is, so macOS would put up its "Where is use_default?"
    // chooser of every app on the disk the first time a message came in,
    // and the notices would go out as Finder's. Ours is the bundle's identifier. Set
    // once, before any notice; when the app runs unbundled (no app has
    // that identifier) it fails, is not retried, and the notices go out
    // as Finder's without a dialog.
    #[cfg(target_os = "macos")]
    {
        if let Err(e) = notify_rust::set_application(&app.config().identifier) {
            eprintln!("anotherim: notices will not carry the app's name: {e}");
        }
        // UNUserNotificationCenter where the bundle has it; the
        // notify-rust path above stays the fallback.
        mac::setup(app.clone());
    }
    // Windows: a reply typed into a toast, sent by the page to the chat,
    // and a click on one, both by the chat's key the toast itself carries
    // and with the chat named: the page that posted the notice may have
    // reloaded since (each lock of the messages), and the id kept here is
    // forgotten once the banner is closed, while the toast is still in the
    // Action Center.
    #[cfg(target_os = "windows")]
    {
        let replied = app.clone();
        crate::notify_windows::listen_reply(move |key, text| {
            let (acc, jid) = crate::toast::chat_named(key);
            let _ = replied.emit(REPLY_EVENT, serde_json::json!({ "key": key, "text": text, "acc": acc, "jid": jid }));
        });
        let read = app.clone();
        crate::notify_windows::listen_read(move |key| {
            let (acc, jid) = crate::toast::chat_named(key);
            let _ = read.emit(READ_EVENT, serde_json::json!({ "key": key, "acc": acc, "jid": jid }));
        });
        let opened = app.clone();
        crate::notify_windows::listen_open(move |key| clicked(&opened, key, None));
    }
    // Linux: the notification daemon restarted or replaced (plasmashell,
    // GNOME Shell on X11, mako or dunst killed) took our notices along
    // without a NotificationClosed, and the next one numbers from 1 again:
    // the ids kept here and call_notice.rs's are forgotten, so another app's
    // notice that drew one of them is never taken for ours (L-4), and a push
    // start does not linger for a notice that is gone (app.rs `linger`).
    #[cfg(all(unix, not(target_os = "macos"), not(target_os = "android")))]
    {
        let app = app.clone();
        platform::watch_daemon(move || {
            use tauri::Manager;
            app.state::<Notices>().forget_all();
            crate::app::linger_wake();
            crate::call_notice::forget_all(&app);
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
            crate::app::linger_wake();
            return;
        }
        clicked(&app, &key, token);
    });
}

/// A click on `key`'s notice: the window brought up and the page told.
fn clicked(app: &AppHandle, key: &str, token: Option<String>) {
    use tauri::Manager;
    if let Some(window) = app.get_webview_window("main") {
        crate::app::bring_up_with(&window, token);
    } else {
        // A push start's notice: the whole app made, its
        // page opening the notice's chat (`key`: acc\x1fjid).
        crate::app::rise(app, token, crate::push_notice::chat_of(key));
    }
    // The chat named too: a push's notice the page did not post, nor one
    // from before it reloaded.
    let (acc, jid) = crate::toast::chat_named(key);
    let _ = app.emit(ACTIVATED_EVENT, serde_json::json!({ "key": key, "acc": acc, "jid": jid }));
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
    /// How long `Notify` and `CloseNotification` may take: a daemon that is
    /// up answers at once, and one that never does loses a notice, not all.
    const NOTIFY_WITHIN: std::time::Duration = std::time::Duration::from_secs(5);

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
        // Given up after NOTIFY_WITHIN: a daemon that never answers loses
        // this notice, not every one after it (push review D1).
        // Diagnostic for interop#67 / interop#88 bug 2 ($ANOTHERIM_TRACE):
        // the D-Bus call begun, and its reply or failure with the time.
        let trace = crate::app::tracing();
        let began = std::time::Instant::now();
        if trace {
            eprintln!("notify: D-Bus Notify start (replaces {})", previous.unwrap_or(0));
        }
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
                title,
                super::escape(body),
                &actions[..],
                hints,
                -1i32,
            ),
            NOTIFY_WITHIN,
        );
        if trace {
            let ms = began.elapsed().as_millis();
            match &reply {
                Ok(_) => eprintln!("notify: D-Bus Notify reply after {ms} ms"),
                Err(e) => eprintln!("notify: D-Bus Notify failed after {ms} ms: {e}"),
            }
        }
        let reply = reply.map_err(|e| format!("Notify failed: {e}"))?;
        let id: u32 = reply.body().deserialize().map_err(|e| format!("Notify answered oddly: {e}"))?;
        // Who answered is the server whose clicks count (notice_bus.rs).
        crate::notice_bus::answered(&reply);
        Ok(Some(id))
    }

    pub fn close(id: u32) {
        if let Ok(conn) = session() {
            let _ = crate::bus::call_within(&conn, DEST, PATH, DEST, "CloseNotification", &(id,), NOTIFY_WITHIN);
        }
    }

    /// `on()` each time org.freedesktop.Notifications loses the owner that
    /// showed our notices (call_notice_logic.rs `daemon_gone`), on a thread
    /// of its own for the app's life.
    pub fn watch_daemon(on: impl Fn() + Send + 'static) {
        std::thread::Builder::new()
            .name("notice-daemon".into())
            .spawn(move || {
                use crate::bus::{Event, SESSION, follow, owner_changes};
                follow(&SESSION, None, || owner_changes(DEST), |event| match event {
                    // Our connection opened again: the server and its
                    // notices are still there, or both are gone.
                    Event::Up(conn, place) => {
                        if !crate::notice_bus::notices_kept(conn, place) {
                            on();
                        }
                    }
                    Event::Signal(msg) => {
                        if let Ok((_name, old, _new)) = msg.body().deserialize::<(String, String, String)>() {
                            crate::notice_bus::owner_gone(&old);
                            if crate::call_notice_logic::daemon_gone(&old) {
                                on();
                            }
                        }
                    }
                    Event::Gone => {}
                });
            })
            .ok();
    }

    /// `on(id, closed, token)` for every click (`ActionInvoked`) and
    /// dismissal (`NotificationClosed`) of the server's (notice_bus.rs), on
    /// a thread of its own for the app's life, where `on` may take the
    /// notices' locks. `token`: the xdg-activation token the server sent for
    /// that click (`ActivationToken`, notification spec 1.2, just before
    /// `ActionInvoked`), without which Wayland does not raise the window.
    pub fn listen(on: impl Fn(u32, bool, Option<String>) + Send + 'static) {
        use crate::notice_signals::Signal;
        let signals = crate::notice_bus::subscribe();
        std::thread::Builder::new()
            .name("notices".into())
            .spawn(move || {
                for signal in signals {
                    match signal {
                        Signal::Action { id, token, .. } => on(id, false, token),
                        Signal::Closed { id } => on(id, true, None),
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

/// The macOS half over notify_mac.rs and notice_mac.rs.
#[cfg(target_os = "macos")]
mod mac {
    use std::collections::HashMap;
    use std::sync::Mutex;

    use tauri::{AppHandle, Emitter, Manager};

    use super::{ACTIVATED_EVENT, Notices};

    /// A reply sent from a notice that the backend refused, to the page.
    const UNSENT_EVENT: &str = "notification://unsent";
    use crate::notice_mac::{self, Arrival, Chat, Pick, Told, Words};
    use crate::notify_mac::{self, Notice};

    /// What the page last said (`notify_context`).
    #[derive(Default)]
    struct Context {
        said: bool,
        chats: HashMap<String, Chat>,
        throttled: bool,
        sound: Option<String>,
        words: Words,
        /// What a message this device cannot read is told as.
        unreadable: Option<String>,
        /// The words for a file sent with no caption, by `notify <Notify>`'s `file_kind`.
        files: HashMap<String, String>,
    }

    /// The page's words for a file with no caption, "" where it gave none.
    fn file_words(kind: &str, ms: i64) -> String {
        let Ok(guard) = CONTEXT.lock() else { return String::new() };
        guard.as_ref().map(|c| notice_mac::file_words(&c.files, kind, ms)).unwrap_or_default()
    }

    fn unreadable_words() -> String {
        let said = CONTEXT.lock().ok().and_then(|c| c.as_ref().and_then(|c| c.unreadable.clone()));
        said.unwrap_or_else(|| "Encrypted message you can't read on this device".to_owned())
    }

    static CONTEXT: Mutex<Option<Context>> = Mutex::new(None);
    /// Per chat key, the message whose notice the shell and the
    /// page last told.
    static SHELL_TOLD: Mutex<Option<HashMap<String, Told>>> = Mutex::new(None);
    static PAGE_TOLD: Mutex<Option<HashMap<String, Told>>> = Mutex::new(None);
    /// Per chat key, the newest message stamp (ms) a `notify <Notify>` or
    /// `<Sealed>` told of: what a read elsewhere must reach to withdraw
    /// the chat's notice (notice_mac::read_withdraws).
    static NEWEST: Mutex<Option<HashMap<String, i64>>> = Mutex::new(None);

    fn newest(key: &str) -> Option<i64> {
        NEWEST.lock().ok()?.as_ref()?.get(key).copied()
    }

    fn note_newest(key: &str, ms: i64) {
        if let Ok(mut m) = NEWEST.lock() {
            let e = m.get_or_insert_with(HashMap::new).entry(key.to_owned()).or_insert(0);
            *e = (*e).max(ms);
        }
    }

    fn told(map: &Mutex<Option<HashMap<String, Told>>>, key: &str) -> Option<Told> {
        map.lock().ok()?.as_ref()?.get(key).cloned()
    }

    fn tell(map: &Mutex<Option<HashMap<String, Told>>>, key: &str, t: Told) {
        if let Ok(mut m) = map.lock() {
            m.get_or_insert_with(HashMap::new).insert(key.to_owned(), t);
        }
    }

    fn forget(key: &str) {
        for map in [&SHELL_TOLD, &PAGE_TOLD] {
            if let Ok(mut m) = map.lock() {
                if let Some(m) = m.as_mut() {
                    m.remove(key);
                }
            }
        }
        if let Ok(mut m) = NEWEST.lock() {
            if let Some(m) = m.as_mut() {
                m.remove(key);
            }
        }
    }

    pub struct PageNotice<'a> {
        pub sound: Option<&'a str>,
        pub row: &'a str,
        pub acc: &'a str,
        pub chat: &'a str,
        pub actions: bool,
        pub ids: Vec<String>,
    }

    /// The page's notice: posted, or for a message the shell told already
    /// only replaced quietly (its picture added). Whether the page is to
    /// play no sound of its own.
    pub fn page_show(notices: &Notices, key: &str, title: &str, body: &str, silent: bool, image: Option<&str>, p: PageNotice) -> Result<bool, String> {
        let key = crate::push_notice::norm_key(key);
        let mut ids = notices.ids.lock().map_err(|_| "notices lock poisoned")?;
        let now = crate::push_mutes::now_ms();
        let shell_told = notice_mac::same_message(told(&SHELL_TOLD, &key).as_ref(), &p.ids, now);
        let quiet = silent || shell_told;
        let sounded = notify_mac::show(&Notice { key: &key, title, body, quiet, image, sound: p.sound, row: p.row, acc: p.acc, chat: p.chat, actions: p.actions })?;
        tell(&PAGE_TOLD, &key, Told { ids: p.ids, at: now });
        ids.insert(key, 0);
        Ok(sounded || shell_told)
    }

    pub fn withdraw(key: &str) {
        forget(key);
        notify_mac::close(key);
    }

    pub fn context(json: &str) -> Result<(), String> {
        let v: serde_json::Value = serde_json::from_str(json).map_err(|e| format!("the notice context does not read: {e}"))?;
        let mut chats = HashMap::new();
        if let Some(map) = v.get("chats").and_then(|c| c.as_object()) {
            for (key, c) in map {
                chats.insert(
                    crate::push_notice::norm_key(key),
                    Chat {
                        name: c.get("name").and_then(|n| n.as_str()).unwrap_or("").to_owned(),
                        room: c.get("room").and_then(|r| r.as_bool()).unwrap_or(false),
                        quiet: c.get("quiet").and_then(|q| q.as_u64()).unwrap_or(0).min(2) as u8,
                        page: c.get("page").and_then(|p| p.as_bool()).unwrap_or(false),
                    },
                );
            }
        }
        let w = v.get("words");
        let word = |name: &str| w.and_then(|w| w.get(name)).and_then(|s| s.as_str());
        let mut guard = CONTEXT.lock().map_err(|_| "notice context lock poisoned")?;
        let old = guard.take().unwrap_or_default();
        let words = old.words.merged(word("reply"), word("read"), word("send"), word("placeholder"));
        let relabel = words != old.words;
        *guard = Some(Context {
            said: true,
            chats,
            throttled: v.get("throttle").and_then(|t| t.as_bool()).unwrap_or(false),
            sound: v.get("sound").and_then(|s| s.as_str()).filter(|s| !s.is_empty()).map(str::to_owned),
            words: words.clone(),
            unreadable: word("unreadable").filter(|w| !w.is_empty()).map(str::to_owned),
            files: w
                .and_then(|w| w.get("files"))
                .and_then(|f| f.as_object())
                .map(|f| f.iter().filter_map(|(k, v)| Some((k.clone(), v.as_str()?.to_owned()))).collect())
                .unwrap_or_default(),
        });
        drop(guard);
        if relabel {
            notify_mac::relabel(&words);
        }
        Ok(())
    }

    pub fn setup(app: AppHandle) {
        let words = CONTEXT.lock().ok().and_then(|c| c.as_ref().map(|c| c.words.clone())).unwrap_or_default();
        notify_mac::setup(&words, move |p| {
            let app = app.clone();
            // Off the center's queue: a reply waits for the backend.
            std::thread::spawn(move || picked(&app, p));
        });
    }

    /// A click opens the chat; Reply sends to it and reads it; Mark as read reads it.
    fn picked(app: &AppHandle, p: notify_mac::Picked) {
        let notify_mac::Picked { key, row, acc, chat, pick } = p;
        let target = || {
            let room = CONTEXT.lock().ok().and_then(|c| c.as_ref().and_then(|c| c.chats.get(&key).map(|c| c.room)));
            notice_mac::target(&key, &acc, &chat, room)
        };
        match pick {
            Pick::Open => open(app, &key),
            Pick::Reply(text) => {
                let Some((acc, jid)) = target() else {
                    // An earlier version's notice, not known here to be a
                    // person's or a room's: the page finds its chat and sends.
                    let (acc, jid) = notice_mac::parts(&key).unwrap_or(("", ""));
                    let _ = app.emit(super::REPLY_EVENT, serde_json::json!({ "key": key, "text": text, "acc": acc, "jid": jid }));
                    return;
                };
                let args = serde_json::json!({ "acc": acc, "chat": jid, "body": text }).to_string();
                if let Err(e) = crate::app::shell_request("message", "send", &args) {
                    // Not only to the log (D-4): the person believes it went,
                    // and the banner it was typed into is gone. The page puts
                    // the words back into the chat's composer, posts the
                    // chat's notice again saying it was not sent, and says so
                    // (state/notifications.ts `unsent`).
                    eprintln!("anotherim: the notice's reply was not sent: {e}");
                    let _ = app.emit(UNSENT_EVENT, serde_json::json!({ "acc": acc, "jid": jid, "text": text, "why": e }));
                    return;
                }
                read(&key, &acc, &jid, &row);
            }
            Pick::Read => match target() {
                Some((acc, jid)) => read(&key, &acc, &jid, &row),
                None => {
                    let (acc, jid) = notice_mac::parts(&key).unwrap_or(("", ""));
                    let _ = app.emit(super::READ_EVENT, serde_json::json!({ "key": key, "acc": acc, "jid": jid }));
                }
            },
            Pick::Nothing => {}
        }
    }

    /// The chat named too, for a notice the page did not post (the shell's,
    /// or one an earlier run left in Notification Center).
    fn open(app: &AppHandle, key: &str) {
        if let Some(window) = app.get_webview_window("main") {
            crate::app::bring_up(&window);
        }
        let (acc, jid) = notice_mac::parts(key).filter(|(a, j)| !a.is_empty() && !j.is_empty() && *a != "another.im").unwrap_or(("", ""));
        let _ = app.emit(ACTIVATED_EVENT, serde_json::json!({ "key": key, "acc": acc, "jid": jid }));
    }

    /// Our read point moved to the notice's message, on every device of ours
    /// (`message <OwnRead>` then withdraws the notice everywhere).
    /// The message is named by its id: libtacky takes no -timestamp.
    fn read(key: &str, acc: &str, jid: &str, row: &str) {
        if !row.is_empty() {
            let args = serde_json::json!({ "acc": acc, "chat": jid, "id": row }).to_string();
            for method in ["mark_own_read", "mark_displayed"] {
                if let Err(e) = crate::app::shell_request("message", method, &args) {
                    eprintln!("anotherim: the notice's Mark as read: {method}: {e}");
                }
            }
        }
        withdraw(key);
    }

    /// A backend frame, on the backend's thread: only a glance here, the
    /// work on a thread of its own, one for all, so a message's read is
    /// never heard before the message.
    pub fn on_frame(frame: &str) {
        let notify = frame.starts_with(r#"["event","notify",""#);
        let message = frame.starts_with(r#"["event","message",""#) && frame.contains("OwnRead");
        if !(notify || message) || !notify_mac::active() {
            return;
        }
        static FRAMES: std::sync::LazyLock<Mutex<std::sync::mpsc::Sender<String>>> = std::sync::LazyLock::new(|| {
            let (tx, rx) = std::sync::mpsc::channel::<String>();
            let _ = std::thread::Builder::new().name("notice-frames".into()).spawn(move || rx.iter().for_each(|f| heard(&f)));
            Mutex::new(tx)
        });
        if let Ok(tx) = FRAMES.lock() {
            let _ = tx.send(frame.to_owned());
        }
    }

    fn heard(frame: &str) {
        let Ok(v) = serde_json::from_str::<serde_json::Value>(frame) else { return };
        let module = v.get(1).and_then(|m| m.as_str()).unwrap_or("");
        let name = v.get(2).and_then(|n| n.as_str()).unwrap_or("").trim_matches(|c| c == '<' || c == '>');
        let Some(args) = v.get(3) else { return };
        let s = |k: &str| args.get(k).and_then(|x| x.as_str()).unwrap_or("").to_owned();
        match (module, name) {
            // Read here or elsewhere while the page sleeps: withdrawn now,
            // not when it wakes -- when the read is at or past the newest
            // message told of (H4 of the push review of 2026-12-22).
            ("message", "OwnRead") | ("notify", "SealedRead") => {
                let jid = if name == "SealedRead" { args.get("chat").or(args.get("jid")) } else { args.get("jid") };
                let jid = jid.and_then(|j| j.as_str()).unwrap_or("");
                if !jid.is_empty() {
                    let key = crate::push_notice::notice_key(&s("acc"), jid);
                    let read_ms = args.get("timestamp").and_then(|t| t.as_i64()).unwrap_or(0) / 1000;
                    if notice_mac::read_withdraws(newest(&key), read_ms) {
                        withdraw(&key);
                    }
                }
            }
            ("notify", "Sealed") => {
                let chat = args.get("chat").or(args.get("jid")).and_then(|j| j.as_str()).unwrap_or("");
                if !chat.is_empty() {
                    let ms = args.get("timestamp").and_then(|t| t.as_i64()).unwrap_or(0) / 1000;
                    note_newest(&crate::push_notice::notice_key(&s("acc"), chat), if ms > 0 { ms } else { crate::push_mutes::now_ms() });
                }
            }
            ("notify", "Notify") => {
                // An app's words (`app_id`) are no message a read could reach: any read of the chat withdraws them.
                let app = !s("app_id").is_empty();
                let ms = args.get("timestamp").and_then(|t| t.as_i64()).unwrap_or(0) / 1000;
                if !app {
                    note_newest(&crate::push_notice::notice_key(&s("acc"), &s("jid")), if ms > 0 { ms } else { crate::push_mutes::now_ms() });
                }
                let ids: Vec<String> = [s("id"), s("server_id")].into_iter().filter(|x| !x.is_empty()).collect();
                let flag = |k: &str| args.get(k).is_some_and(|x| x.as_bool().unwrap_or(false) || x.as_i64().is_some_and(|n| n != 0) || x.as_str() == Some("1"));
                // One this device cannot read: the page's words, not libtacky's "[OMEMO] ..." placeholder.
                let ms = args.get("file_duration").and_then(|d| d.as_i64()).unwrap_or(0);
                let body = if !s("unreadable").is_empty() {
                    unreadable_words()
                } else if app {
                    // Led by the page's word for an app; without it the notice is the page's to post.
                    match file_words("app", 0) {
                        w if w.is_empty() => w,
                        w => format!("{w}: {}", s("body")),
                    }
                } else if s("body").trim().is_empty() {
                    file_words(&s("file_kind"), ms)
                } else {
                    s("body")
                };
                let arrival = Arrival { acc: s("acc"), jid: s("jid"), body, nick: s("nick"), mention: flag("mention"), silent: flag("silent") || flag("quiet"), edited: flag("edited"), ids };
                shell_notice(arrival, s("message_id"));
            }
            _ => {}
        }
    }

    /// The main window is hidden or minimised: the page may be throttled.
    fn page_hidden(app: &AppHandle) -> bool {
        match app.get_webview_window("main") {
            Some(w) => !w.is_visible().unwrap_or(true) || w.is_minimized().unwrap_or(false),
            None => true,
        }
    }

    fn shell_notice(a: Arrival, row: String) {
        let Some(app) = crate::app::app_handle() else { return };
        let key = crate::push_notice::notice_key(&a.acc, &a.jid);
        let now = crate::push_mutes::now_ms();
        let (said, throttled, chat, sound) = {
            let Ok(guard) = CONTEXT.lock() else { return };
            match guard.as_ref() {
                Some(c) => (c.said, c.throttled, c.chats.get(&key).cloned(), c.sound.clone()),
                None => (false, false, None, None),
            }
        };
        let muted = app
            .try_state::<crate::push_mutes::PushMutes>()
            .is_some_and(|m| m.decide(&a.acc, a.jid.strip_suffix("?join").unwrap_or(&a.jid), false, a.mention, now) != crate::push_mutes::Decision::Show);
        // Asked before the notices' lock: reading a window waits on the main
        // thread, where notify_withdraw and push_mutes take that lock.
        let hidden = page_hidden(&app);
        let notices = app.state::<Notices>();
        // Under the notices' lock, so the page's notice for the same message
        // and this one decide one after the other.
        let Ok(mut ids) = notices.ids.lock() else { return };
        let page_told = notice_mac::same_message(told(&PAGE_TOLD, &key).as_ref(), &a.ids, now);
        if !notice_mac::shell_posts(hidden, said, throttled, chat.as_ref(), muted, &a, page_told) {
            return;
        }
        let (title, body) = notice_mac::words_for(chat.as_ref(), &a);
        let n = Notice { key: &key, title: &title, body: &body, quiet: a.silent, image: None, sound: sound.as_deref(), row: &row, acc: &a.acc, chat: &a.jid, actions: true };
        match notify_mac::show(&n) {
            Ok(_) => {
                tell(&SHELL_TOLD, &key, Told { ids: a.ids, at: now });
                ids.insert(key, 0);
            }
            Err(e) => eprintln!("anotherim: the shell's notice was not posted: {e}"),
        }
    }
}

/// A backend frame the shell glances at on its way to the page (app.rs
/// `shell_takes`): on macOS a message's notice posted while the page may be
/// throttled, and a chat's notice withdrawn when it is read.
pub(crate) fn on_frame(frame: &str) {
    #[cfg(target_os = "macos")]
    mac::on_frame(frame);
    #[cfg(not(target_os = "macos"))]
    let _ = frame;
}

#[cfg(test)]
mod tests {
    #[test]
    fn body_markup_is_escaped() {
        assert_eq!(super::escape("<b>tea & cake</b>"), "&lt;b&gt;tea &amp; cake&lt;/b&gt;");
    }
}
