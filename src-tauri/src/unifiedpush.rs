//! Pushes for the desktop app while it is closed: a UnifiedPush connector
//! (D-Bus spec DBUS_0.3.0, `org.unifiedpush.Connector2`).
//!
//! A UnifiedPush distributor (KUnifiedPush, ntfy's, …) hands out an RFC 8030
//! endpoint and delivers what is POSTed to it as RFC 8291-encrypted bytes --
//! exactly what apushd's Web Push module sends a browser. So the desktop
//! registers the way a browser does (ui/src/state/push.ts): the page learns
//! the service and its VAPID key over XMPP, this module registers with the
//! distributor and reports the endpoint and the keys, and the page declares
//! the target through tacky's `push set_target`.
//!
//! When a push arrives this module does what the service worker does in a
//! browser (ui/src/push/sw.ts): takes the RFC 8291 layer off with the
//! subscription's P-256 key, opens mod_apush's sealed summary with the X25519
//! key, and shows the notice through `notify.rs` -- unless the chat is muted
//! (`push_mutes.rs`: nothing for one muted outright; for one muted but for
//! mentions, nothing unless the summary flags the push a mention, which
//! rings; for a quiet one, a silent notice but for a mention), by the list the page keeps the shell told of
//! (`push_mutes`, ui/src/state/shell-mutes.ts). The distributor starts the
//! app for it when it is not running (the D-Bus service file, `dbus/`), which
//! is `--unifiedpush`: no window and no backend, only this connector and
//! the notices, the process staying while one of them is up and leaving
//! once they are gone, unless one is clicked, which makes the whole app
//! (linux-3: app.rs `linger` and `rise`, push_linger.rs).
//!
//! Keys live in `unifiedpush.json` in the app's config directory, 0600: the
//! P-256 secret and auth for RFC 8291, the X25519 secret for the envelope,
//! the distributor's token and endpoint, and which tag is which account.
//! Made when there is no such file, and never over one that is there and
//! does not read (`load_keys`): new keys would silently end every push
//! registered with the old ones, so pushes stay off and the file is left
//! for the person to look at or move away.
//!
//! Under `--profile NAME` (profile.rs) the keys and the mute lists are the
//! profile's own, in `profiles/NAME` beside the default's. The connector's
//! bus name is the app's and is held by the instance that took it first
//! (the default one, as a rule): a distributor delivers a profile's pushes
//! there, where its token is not known and they are dropped.

// Android has no D-Bus connector and shows no notices itself, so the code
// behind them is unused there and says so once rather than per item.
#![cfg_attr(target_os = "android", allow(dead_code))]

use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager};

use crate::push_crypto::{Keys, Public};
#[cfg(all(unix, not(target_os = "macos"), not(target_os = "android")))]
use crate::push_crypto::{decrypt_push, notice, open_envelope, summary_of};
use crate::push_mutes::{PushMutes, Rule, now_ms};
#[cfg(all(unix, not(target_os = "macos"), not(target_os = "android")))]
use crate::push_mutes::Decision;

/// The event the page hears an endpoint on (a distributor answers
/// `Register` at once and sends the endpoint later, by `NewEndpoint`).
const ENDPOINT_EVENT: &str = "unifiedpush://endpoint";

/// The event the page hears that a push was shown on (state/push-told.ts).
#[cfg(all(unix, not(target_os = "macos"), not(target_os = "android")))]
const TOLD_EVENT: &str = "pushes://told";

pub struct UnifiedPush {
    path: PathBuf,
    keys: Mutex<Keys>,
    /// Why the key file could not be used: then nothing is saved over it and
    /// no push is registered or opened.
    broken: Option<String>,
}

impl UnifiedPush {
    pub fn load(app: &AppHandle) -> Self {
        // A profile's own under `--profile NAME`, a store's own when
        // directories are given by hand (profile.rs, `subdir`): its own token
        // and keys, never the default store's.
        // No config directory (no home): no push keys at all, rather than a
        // file in the shared temporary directory another account could
        // have left there (AUD-N3 N3-5).
        let Ok(config) = app.path().app_config_dir() else {
            let path = crate::config_file::session_dir().join("unifiedpush.json");
            return Self { path, keys: Mutex::new(Keys::default()), broken: Some("no config directory".to_owned()) };
        };
        let path = crate::profile::subdir(&config).join("unifiedpush.json");
        let (keys, broken, new) = match load_keys(&path, |k| !k.p256_secret.is_empty()) {
            Ok(Some(keys)) => (keys, None, false),
            Ok(None) => (Keys::fresh(), None, true),
            Err(err) => {
                eprintln!("anotherim: unifiedpush: {err}");
                (Keys::default(), Some(err), false)
            }
        };
        let up = Self { path, keys: Mutex::new(keys), broken };
        if new {
            up.save();
        }
        up
    }

    fn save(&self) {
        if self.broken.is_some() {
            return;
        }
        let Ok(keys) = self.keys.lock() else { return };
        if let Ok(text) = serde_json::to_vec_pretty(&*keys) {
            if let Err(e) = crate::config_file::save(&self.path, &text, true) {
                eprintln!("anotherim: unifiedpush: {}: {e}", self.path.display());
            }
        }
    }

    fn usable(&self) -> Result<(), String> {
        self.broken.clone().map_or(Ok(()), Err)
    }

    fn with<R>(&self, f: impl FnOnce(&mut Keys) -> R) -> R {
        let r = f(&mut self.keys.lock().expect("unifiedpush keys"));
        self.save();
        r
    }
}

/// The keys in `path`: `None` when there is no file, an error when there is
/// one that does not read or that `valid` refuses -- which the caller must
/// not answer with new keys (the module's comment says why). Shared with
/// push_android.rs, whose file has the same shape.
pub(crate) fn load_keys(path: &Path, valid: impl Fn(&Keys) -> bool) -> Result<Option<Keys>, String> {
    let unusable = |why: String| format!("{} {why}; it is left as it is and pushes stay off until it is moved away", path.display());
    let bytes = match std::fs::read(path) {
        Ok(bytes) => bytes,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(unusable(format!("cannot be read ({e})"))),
    };
    let keys = serde_json::from_slice::<Keys>(&bytes).map_err(|e| unusable(format!("does not read as push keys ({e})")))?;
    if !valid(&keys) {
        return Err(unusable("has no secret key".into()));
    }
    Ok(Some(keys))
}


// -- the page's side -----------------------------------------------------------

#[derive(Serialize)]
pub struct Status {
    /// Whether a distributor is on the session bus at all.
    available: bool,
    /// The one pushes go through, '' while none is settled on.
    distributor: String,
    /// Every `org.unifiedpush.Distributor.*` on the session bus, by name.
    distributors: Vec<String>,
    /// Several and none picked: the reader is to pick (`unifiedpush_choose`).
    choose: bool,
    /// When a push last came to this process, unix ms, 0 never (H9:
    /// Settings' "Last push", state/push.ts `lastPush`).
    last_push: u64,
    #[serde(flatten)]
    public: Option<Public>,
}

/// When a push last came (a distributor's `Message` with our token), unix ms.
static LAST_PUSH: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

/// The distributors on the bus and the one to use.
#[derive(Debug, Default, PartialEq)]
pub(crate) struct Pick {
    pub list: Vec<String>,
    pub chosen: Option<String>,
}

/// The distributor to use among `names` (every name on the bus): the one
/// `$UNIFIEDPUSH_DISTRIBUTOR` names, else the one the reader picked before
/// (`remembered`), else the only one; never the first of several by name
/// (B2-L1: any peer of the bus can own `org.unifiedpush.Distributor.aaa`
/// and be handed the registration). With several and none of those running
/// the reader picks.
pub(crate) fn pick(names: Vec<String>, remembered: &str, wanted: Option<&str>) -> Pick {
    const PREFIX: &str = "org.unifiedpush.Distributor.";
    let mut list: Vec<String> = names.into_iter().filter(|n| n.starts_with(PREFIX) && n.len() > PREFIX.len()).collect();
    list.sort();
    list.dedup();
    let wanted = wanted.filter(|w| !w.is_empty()).map(|w| if w.starts_with(PREFIX) { w.to_owned() } else { format!("{PREFIX}{w}") });
    let running = |n: &str| list.iter().any(|l| l == n);
    let chosen = match wanted {
        Some(w) if running(&w) => Some(w),
        _ if !remembered.is_empty() && running(remembered) => Some(remembered.to_owned()),
        _ if list.len() == 1 => list.first().cloned(),
        _ => None,
    };
    Pick { list, chosen }
}

impl Pick {
    fn status(self, public: Option<Public>) -> Status {
        Status {
            available: !self.list.is_empty(),
            choose: self.list.len() > 1 && self.chosen.is_none(),
            distributor: self.chosen.unwrap_or_default(),
            distributors: self.list,
            last_push: LAST_PUSH.load(std::sync::atomic::Ordering::Relaxed),
            public,
        }
    }
}

/// The distributors now, with the remembered one of `up`.
fn pick_now(up: &UnifiedPush) -> Result<Pick, String> {
    let remembered = up.keys.lock().map_err(|_| "lock")?.distributor.clone();
    Ok(pick(platform::bus_names()?, &remembered, std::env::var("UNIFIEDPUSH_DISTRIBUTOR").ok().as_deref()))
}

/// `f` on a blocking thread, never on the main thread (L-3): a command
/// without `async` runs there, GTK's loop on Linux, and each of these waits
/// on the bus -- `ListNames`, the distributor's `Register` (ntfy's answers
/// after its own network registration), `Unregister`, a `CloseNotification`
/// per muted chat to a notification daemon that may be restarting (D-Bus
/// activation, up to 25 s) -- which froze every window meanwhile.
async fn off_main<R: Send + 'static>(app: AppHandle, f: impl FnOnce(&AppHandle) -> Result<R, String> + Send + 'static) -> Result<R, String> {
    tauri::async_runtime::spawn_blocking(move || f(&app)).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn unifiedpush_status(app: AppHandle) -> Result<Status, String> {
    off_main(app, |app| {
        let up = app.try_state::<UnifiedPush>().ok_or("pushes are not set up yet")?;
        up.usable()?;
        let pick = pick_now(&up)?;
        let public = up.keys.lock().map_err(|_| "lock")?.public().ok();
        Ok(pick.status(public))
    })
    .await
}

/// The reader picked distributor `id` (one of `unifiedpush_status`'s): kept,
/// and the registration with the one before withdrawn; the page registers
/// again through the new one. Answers the status as `unifiedpush_status`.
#[tauri::command]
pub async fn unifiedpush_choose(app: AppHandle, id: String) -> Result<Status, String> {
    off_main(app, move |app| {
        let up = app.try_state::<UnifiedPush>().ok_or("pushes are not set up yet")?;
        up.usable()?;
        if !pick_now(&up)?.list.contains(&id) {
            return Err("no such UnifiedPush distributor is running".into());
        }
        let (before, token) = up.with(|k| {
            let before = std::mem::replace(&mut k.distributor, id.clone());
            if before != id {
                k.endpoint.clear();
            }
            (before, k.token.clone())
        });
        if !before.is_empty() && before != id {
            platform::unregister(&before, &token);
        }
        let pick = pick_now(&up)?;
        let public = up.keys.lock().map_err(|_| "lock")?.public().ok();
        Ok(pick.status(public))
    })
    .await
}

/// Register with the distributor for this VAPID key; the endpoint comes as an
/// `unifiedpush://endpoint` event (and at once when one is already known).
#[tauri::command]
pub async fn unifiedpush_register(app: AppHandle, vapid: String) -> Result<(), String> {
    off_main(app, move |app| {
        let up = app.try_state::<UnifiedPush>().ok_or("pushes are not set up yet")?;
        up.usable()?;
        let pick = pick_now(&up)?;
        let distributor = match pick.chosen {
            Some(d) => d,
            None if pick.list.is_empty() => return Err("no UnifiedPush distributor is running".into()),
            // The page's word for it (push-errors.ts `choose`).
            None => return Err("choose a UnifiedPush distributor".into()),
        };
        let token = up.with(|k| {
            k.distributor = distributor.clone();
            k.token.clone()
        });
        let service = app.config().identifier.clone();
        platform::register(&distributor, &service, &token, &vapid)?;
        let public = up.keys.lock().map_err(|_| "lock")?.public()?;
        if !public.endpoint.is_empty() {
            let _ = app.emit(ENDPOINT_EVENT, &public);
        }
        Ok(())
    })
    .await
}

/// Which account a tag is, so a push can be announced for it; an empty
/// `acc` forgets the tag, for an account that was removed. With the last one
/// the distributor lets go of the registration too: no server is left that
/// should push here, told so or not.
#[tauri::command]
pub async fn unifiedpush_map(app: AppHandle, tag: String, acc: String) -> Result<(), String> {
    off_main(app, move |app| {
        let up = app.try_state::<UnifiedPush>().ok_or("pushes are not set up yet")?;
        let last = up.with(|k| {
            if acc.is_empty() {
                return k.tags.remove(&tag).is_some() && k.tags.is_empty();
            }
            k.tags.insert(tag, acc);
            false
        });
        if last {
            let_go(&up);
        }
        Ok(())
    })
    .await
}

/// `acc` was removed here, "" for every one (Start over): what the connector
/// kept of it goes -- its tags, muted chats and told messages -- and its
/// notices, so that nothing its server still sends shows anything. Every
/// one's takes the keys as well.
#[tauri::command]
pub async fn push_forget(app: AppHandle, acc: String) -> Result<(), String> {
    off_main(app, move |app| {
        if let Some(told) = app.try_state::<crate::push_told::PushTold>() {
            told.forget(&acc);
        }
        if let Some(mutes) = app.try_state::<PushMutes>() {
            if acc.is_empty() { mutes.clear() } else { mutes.set(&acc, Vec::new()) }?;
        }
        let of = format!("{}\u{1f}", crate::push_notice::notice_jid(&acc));
        crate::notify::withdraw_where(&app.state::<crate::notify::Notices>(), |keys| keys.iter().filter(|k| acc.is_empty() || k.starts_with(&of)).cloned().collect());
        let up = app.try_state::<UnifiedPush>().ok_or("pushes are not set up yet")?;
        if up.usable().is_err() {
            return Ok(());
        }
        if acc.is_empty() {
            // The old token first: with the new keys it is nobody's.
            let_go(&up);
            up.with(|k| *k = Keys { distributor: std::mem::take(&mut k.distributor), ..Keys::fresh() });
        } else if up.with(|k| k.forget(&acc) && k.tags.is_empty()) {
            let_go(&up);
        }
        Ok(())
    })
    .await
}

/// The registration withdrawn from the distributor that holds it, and the endpoint forgotten.
fn let_go(up: &UnifiedPush) {
    let (distributor, token) = up.with(|k| {
        k.endpoint.clear();
        (k.distributor.clone(), k.token.clone())
    });
    if !distributor.is_empty() {
        platform::unregister(&distributor, &token);
    }
}

/// One row of the page's mute list (`muteRows`, ui/src/state/shell-mutes.ts).
#[derive(Deserialize)]
struct MuteRow {
    jid: String,
    #[serde(default)]
    until: String,
    #[serde(default)]
    mentions: bool,
    /// A quiet chat (every message, no sound): a mention rings, any other push is silent.
    #[serde(default)]
    quiet: bool,
}

/// The muted chats the page keeps for pushes (the Android shell's
/// `pushMutes` bridge method, here a command): `acc`'s list as
/// `[{jid, until, mentions, quiet}]` JSON, replacing the one before and kept in
/// `push-mutes.tsv` in the app's data directory. A chat now muted outright
/// loses the notice it has. A list that does not read is refused and the
/// one before kept.
#[tauri::command]
pub async fn push_mutes(app: AppHandle, acc: String, json: String) -> Result<(), String> {
    let rows: Vec<MuteRow> = serde_json::from_str(&json).map_err(|e| format!("the mute list does not read: {e}"))?;
    off_main(app, move |app| {
        let mutes = app.try_state::<PushMutes>().ok_or("pushes are not set up yet")?;
        mutes.set(&acc, rows.into_iter().map(|r| (r.jid, Rule { until: r.until, mentions: r.mentions, quiet: r.quiet })))?;
        let now = now_ms();
        crate::notify::withdraw_where(&app.state::<crate::notify::Notices>(), |keys| mutes.silenced_keys(&acc, keys, now));
        Ok(())
    })
    .await
}

/// The shell's mute lists, from where the page last left them.
pub fn load_mutes(app: &AppHandle) -> PushMutes {
    let dir = crate::profile::subdir(&app.path().app_data_dir().unwrap_or_else(|_| std::env::temp_dir()));
    PushMutes::load(dir.join("push-mutes.tsv"))
}

/// What this connector's notices told of, from where it was left (push_told.rs).
pub fn load_told(app: &AppHandle) -> crate::push_told::PushTold {
    let dir = crate::profile::subdir(&app.path().app_data_dir().unwrap_or_else(|_| crate::config_file::session_dir()));
    crate::push_told::PushTold::load(dir.join("push-told.tsv"), |path, bytes| crate::config_file::save(path, bytes, true))
}

/// The messages the pushes told of, for the page to tell libtacky (ui/src/state/push-told.ts).
#[tauri::command]
pub fn pushes_told(app: AppHandle) -> Vec<serde_json::Value> {
    let rows = app.try_state::<crate::push_told::PushTold>().map(|t| t.rows()).unwrap_or_default();
    rows.iter()
        .map(|r| serde_json::json!({ "key": r.key(), "acc": r.acc, "chat": r.chat, "id": r.id, "t": r.t, "count": r.count, "at": r.at }))
        .collect()
}

/// Those (`key`) libtacky knows of now.
#[tauri::command]
pub fn pushes_told_drop(app: AppHandle, keys: Vec<String>) {
    if let Some(t) = app.try_state::<crate::push_told::PushTold>() {
        t.done(&keys);
    }
}

#[tauri::command]
pub async fn unifiedpush_unregister(app: AppHandle) -> Result<(), String> {
    off_main(app, |app| {
        let_go(&*app.try_state::<UnifiedPush>().ok_or("pushes are not set up yet")?);
        Ok(())
    })
    .await
}

// -- the connector ---------------------------------------------------------------

/// Serve `org.unifiedpush.Connector2` for the rest of the process.
pub fn serve(app: AppHandle) {
    platform::serve(app);
}

/// A distributor's `Message`: announce it, unless the window is in front and
/// the live session is doing that already.
#[cfg(all(unix, not(target_os = "macos"), not(target_os = "android")))]
fn on_message(app: &AppHandle, token: &str, bytes: &[u8]) {
    let up = app.state::<UnifiedPush>();
    if up.broken.is_some() {
        return;
    }
    let keys = match up.keys.lock() {
        Ok(k) => k.clone(),
        Err(_) => return,
    };
    if !crate::apphost_logic::same_secret(&keys.token, token) {
        return;
    }
    // A push start waits on (app.rs `linger`).
    crate::app::push_heard();
    LAST_PUSH.store(now_ms().max(0) as u64, std::sync::atomic::Ordering::Relaxed);
    // Any of the app's page windows in front (page_window.rs): the live
    // session's notice is the page's. The server pushes for a session it
    // holds or thinks gone, so that session looks at its stream (M11).
    if app.webview_windows().iter().any(|(l, w)| crate::page_windows::is_page(l) && w.is_visible().unwrap_or(false) && w.is_focused().unwrap_or(false)) {
        nudge();
        return;
    }
    let body = match decrypt_push(bytes, &keys) {
        Ok(b) => b,
        Err(err) => {
            eprintln!("anotherim: unifiedpush: {err}");
            return;
        }
    };
    let summary = body
        .enc
        .as_deref()
        .and_then(|e| keys.x25519().ok().and_then(|s| open_envelope(e, &s).ok()))
        .map(|json| summary_of(&json));
    // For an account logged out or wiped since: nothing, whatever its server
    // goes on sending (push_notice.rs nobodys).
    if crate::push_notice::nobodys(
        &body.t,
        keys.tags.get(&body.t).map(String::as_str),
        summary.as_ref().map(|s| s.account.as_str()),
        false,
        keys.tags.values().map(String::as_str),
    ) {
        eprintln!("anotherim: unifiedpush: a push for no account here, dropped");
        return;
    }
    // The tag says whose push it is; every server of the user's has the one
    // endpoint and envelope key, so a summary naming another account is a
    // forgery, dropped, and one under a tag the map does not know is not
    // believed (push_notice.rs push_account).
    let Some((acc, believed)) = crate::push_notice::push_account(
        &body.t,
        keys.tags.get(&body.t).map(String::as_str),
        summary.as_ref().map(|s| s.account.as_str()),
        false,
        keys.tags.values().map(String::as_str),
    ) else {
        eprintln!("anotherim: unifiedpush: a summary naming another account than its tag, dropped");
        return;
    };
    let summary = summary.filter(|_| believed);
    let kind = crate::push_notice::push_kind(&body.kind, summary.as_ref());
    // A call's end whose envelope did not open: no call to name, and a
    // "New message" for it would be a notice for nothing (as Android's
    // PushRoute.isCallEnd).
    if kind == crate::push_notice::PushKind::Nothing {
        return;
    }
    // Who and how many, never what was said (push_notice.rs).
    let (title, text) = notice(&body.kind, &acc, summary.as_ref());
    let call = kind == crate::push_notice::PushKind::Call;
    let mention = summary.as_ref().is_some_and(|s| s.mention);
    // Sent quietly (mod_apush's `silent`): shown, without sound or banner.
    let quiet = !call && summary.as_ref().is_some_and(|s| s.silent);
    // Held back over a sleep and told or read by the live session since: its
    // count would take the place of the words, or tell of nothing unread.
    let live = &app.state::<crate::notify::Notices>().live;
    if !call && summary.as_ref().is_some_and(|s| live.lock().is_ok_and(|l| l.knows(&crate::push_notice::notice_key(&acc, &s.sender), s))) {
        return;
    }
    // The message, by the id the push gives it: what `notify told` names.
    let (id, t, count) =
        summary.as_ref().map(|s| (if s.archive_id.is_empty() { s.id.clone() } else { s.archive_id.clone() }, s.t, s.count)).unwrap_or_default();
    let jid = summary.map(|s| s.sender).unwrap_or_default();
    // A call over elsewhere (mod_apush's callend push: answered or declined
    // on another device, or given up by the caller): the call's notice, keyed
    // as the call push's was, goes -- only while it is the call's, not a
    // message's from the caller that replaced it -- and nothing is shown.
    if kind == crate::push_notice::PushKind::CallEnd {
        let key = crate::push_notice::notice_key(&acc, &jid);
        let notices = app.state::<crate::notify::Notices>();
        if notices.call_ended(&key) {
            crate::notify::withdraw_where(&notices, |keys| keys.iter().filter(|k| **k == key).cloned().collect());
        }
        return;
    }
    match crate::push_notice::desktop_act(kind, &jid) {
        crate::push_notice::DesktopAct::Nothing => return,
        // A push naming no chat: the backend catches up and alerts for what
        // deserves it, mutes applied; the senderless notice only if the
        // account has not connected half a minute on (docs/push.md "A push
        // that names no chat").
        crate::push_notice::DesktopAct::CatchUp => return catch_up(app, acc, title, text),
        crate::push_notice::DesktopAct::Show => {}
    }
    // A chat the page said is muted (push_mutes.rs): nothing for one muted
    // outright, mention or not; where mentions get through, a push the
    // summary flags as a mention rings and any other shows nothing, as on
    // Android (PushMutes.kt); a quiet chat's is shown silent.
    let decision = app.state::<PushMutes>().decide(&acc, &jid, call, mention, now_ms());
    if decision == Decision::Drop {
        return;
    }
    // As the page keys the chat (state/notifications.ts keyFor): lower case
    // but for a resource, since the summary's sender is the server's.
    let key = crate::push_notice::notice_key(&acc, &jid);
    let notices = app.state::<crate::notify::Notices>();
    // A repeat inside the window (notify.rs, REPEAT_WINDOW_MS) replaces the
    // notice without a second sound: one message pushed three times rings once.
    let repeat = !notices.push_rings(&key, now_ms());
    let shown = crate::notify::show_for(&notices, key.clone(), &title, &text, decision == Decision::Silent || quiet || repeat);
    if call && shown.is_ok() {
        notices.call_shown(&key);
    }
    // One the mute list kept silent is no telling: the message may name the
    // person, which the server cannot see in an encrypted room.
    if kind == crate::push_notice::PushKind::Message && shown.is_ok() && decision != Decision::Silent {
        app.state::<crate::push_told::PushTold>().shown(crate::push_told::Row { acc, chat: jid, id, t, count, at: now_ms() });
        let _ = app.emit(TOLD_EVENT, ());
    }
}

/// When each account last connected (`conn <State>` `connected`, by
/// notice JID), the senderless notices' last showing, and the nudges: what
/// a push naming no chat looks at (push_notice.rs `senderless_shows`).
#[cfg(all(unix, not(target_os = "macos"), not(target_os = "android")))]
#[derive(Default)]
struct Senderless {
    connected: std::collections::HashMap<String, u64>,
    shown: std::collections::HashMap<String, u64>,
    nudges: crate::push_notice::Nudges,
}

#[cfg(all(unix, not(target_os = "macos"), not(target_os = "android")))]
static SENDERLESS: std::sync::LazyLock<Mutex<Senderless>> = std::sync::LazyLock::new(Mutex::default);

/// A backend frame on its way to the page (app.rs `shell_takes`): an
/// account's connect is noted for the senderless notices, a chat's read
/// point for a push that comes late.
#[cfg(all(unix, not(target_os = "macos"), not(target_os = "android")))]
pub fn on_frame(frame: &str) {
    if frame.starts_with(r#"["event","message",""#) && frame.contains("OwnRead") {
        return read_to(frame);
    }
    if !frame.starts_with(r#"["event","conn","#) || !frame.contains("connected") {
        return;
    }
    let Ok(v) = serde_json::from_str::<serde_json::Value>(frame) else { return };
    let Some(args) = v.get(3) else { return };
    if args.get("state").and_then(|s| s.as_str()) != Some("connected") {
        return;
    }
    let acc = args.get("acc").and_then(|a| a.as_str()).unwrap_or("");
    if acc.is_empty() {
        return;
    }
    if let Ok(mut s) = SENDERLESS.lock() {
        s.connected.insert(crate::push_notice::notice_jid(acc), now_ms() as u64);
    }
}

/// `message <OwnRead>`: its stamp (µs) is the read point's message's; none
/// is the chat wholly read, now.
#[cfg(all(unix, not(target_os = "macos"), not(target_os = "android")))]
fn read_to(frame: &str) {
    let Ok(v) = serde_json::from_str::<serde_json::Value>(frame) else { return };
    let s = |k: &str| v[3][k].as_str().unwrap_or("");
    if v[2].as_str().map(|n| n.trim_matches(['<', '>'])) != Some("OwnRead") || s("acc").is_empty() || s("jid").is_empty() {
        return;
    }
    let up_to = v[3]["timestamp"].as_u64().filter(|t| *t > 0).map_or_else(|| now_ms().max(0) as u64, |us| us / 1000);
    let Some(app) = crate::app::app_handle() else { return };
    let Some(notices) = app.try_state::<crate::notify::Notices>() else { return };
    if let Ok(mut live) = notices.live.lock() {
        live.read(&crate::push_notice::notice_key(s("acc"), s("jid")), up_to);
    };
}

/// The running backend told to look at its session, at most once a minute.
#[cfg(all(unix, not(target_os = "macos"), not(target_os = "android")))]
fn nudge() {
    let due = SENDERLESS.lock().map(|mut s| s.nudges.due(now_ms() as u64)).unwrap_or(false);
    if due {
        let (module, method, args) = crate::device_lock::NETWORK_CHANGED;
        let _ = crate::app::shell_request(module, method, args);
    }
}

/// A push for `acc` naming no chat: the backend catches up -- the app made
/// with its window hidden where a push started it (the tray's backend), the
/// running one told to look -- and the senderless notice shows quietly only
/// if the account has not connected [crate::push_notice::SENDERLESS_LATE_MS]
/// on, and not twice in a quarter of an hour.
#[cfg(all(unix, not(target_os = "macos"), not(target_os = "android")))]
fn catch_up(app: &AppHandle, acc: String, title: String, text: String) {
    let heard = now_ms() as u64;
    if crate::app::risen() {
        nudge();
    } else {
        crate::app::rise_hidden(app);
    }
    let app = app.clone();
    let _ = std::thread::Builder::new().name("push-senderless".into()).spawn(move || {
        std::thread::sleep(std::time::Duration::from_millis(crate::push_notice::SENDERLESS_LATE_MS));
        let key = crate::push_notice::notice_key(&acc, "");
        let who = crate::push_notice::notice_jid(&acc);
        let now = now_ms() as u64;
        let shows = SENDERLESS.lock().map(|mut s| {
            let yes = crate::push_notice::senderless_shows(heard, s.connected.get(&who).copied(), s.shown.get(&who).copied(), now);
            if yes {
                s.shown.insert(who.clone(), now);
            }
            yes
        });
        if shows.unwrap_or(false) {
            let _ = crate::notify::show_for(&app.state::<crate::notify::Notices>(), key, &title, &text, true);
        }
    });
}

#[cfg(all(unix, not(target_os = "macos"), not(target_os = "android")))]
fn on_endpoint(app: &AppHandle, token: &str, endpoint: &str) {
    let up = app.state::<UnifiedPush>();
    let matched = up.with(|k| {
        if !crate::apphost_logic::same_secret(&k.token, token) {
            return false;
        }
        k.endpoint = endpoint.to_owned();
        true
    });
    if matched {
        if let Ok(public) = up.keys.lock().map_err(|_| ()).and_then(|k| k.public().map_err(|_| ())) {
            let _ = app.emit(ENDPOINT_EVENT, &public);
        }
    }
}

#[cfg(all(unix, not(target_os = "macos"), not(target_os = "android")))]
fn on_unregistered(app: &AppHandle, token: &str) {
    let up = app.state::<UnifiedPush>();
    // Another registration's word (a token not ours) changes nothing here and
    // tells the page nothing.
    let matched = up.with(|k| {
        if !crate::apphost_logic::same_secret(&k.token, token) {
            return false;
        }
        k.endpoint.clear();
        true
    });
    if matched {
        let _ = app.emit(ENDPOINT_EVENT, serde_json::json!({ "endpoint": "" }));
    }
}

#[cfg(all(unix, not(target_os = "macos"), not(target_os = "android")))]
mod platform {
    use std::collections::HashMap;
    use std::time::Instant;

    use tauri::AppHandle;
    use zbus::zvariant::{OwnedValue, Value};

    use crate::bus_logic::Backoff;

    const DIST_PATH: &str = "/org/unifiedpush/Distributor";
    const DIST_IFACE: &str = "org.unifiedpush.Distributor2";

    /// Every name on the session bus (`super::pick` picks the distributor
    /// among them); none where there is no bus. A bus that does not answer
    /// is an error, not a word that there is no distributor (issue #344).
    pub fn bus_names() -> Result<Vec<String>, String> {
        let Ok(conn) = crate::bus::session() else { return Ok(Vec::new()) };
        conn.call_method(Some("org.freedesktop.DBus"), "/org/freedesktop/DBus", Some("org.freedesktop.DBus"), "ListNames", &())
            .and_then(|reply| reply.body().deserialize::<Vec<String>>())
            .map_err(|e| format!("the session bus did not answer: {e}"))
    }

    pub fn register(distributor: &str, service: &str, token: &str, vapid: &str) -> Result<(), String> {
        let conn = crate::bus::session()?;
        let mut args: HashMap<&str, Value<'_>> = HashMap::new();
        args.insert("service", Value::from(service));
        args.insert("token", Value::from(token));
        args.insert("description", Value::from("New messages and calls"));
        if !vapid.is_empty() {
            args.insert("vapid", Value::from(vapid));
        }
        let reply = conn
            .call_method(Some(distributor), DIST_PATH, Some(DIST_IFACE), "Register", &(args,))
            .map_err(|e| format!("Register failed: {e}"))?;
        let out: HashMap<String, OwnedValue> = reply.body().deserialize().map_err(|e| e.to_string())?;
        let get = |k: &str| out.get(k).and_then(|v| String::try_from(v.clone()).ok()).unwrap_or_default();
        if get("success") == "REGISTRATION_SUCCEEDED" {
            Ok(())
        } else {
            Err(format!("the distributor refused: {}", get("reason")))
        }
    }

    pub fn unregister(distributor: &str, token: &str) {
        if let Ok(conn) = crate::bus::session() {
            let mut args: HashMap<&str, Value<'_>> = HashMap::new();
            args.insert("token", Value::from(token));
            let _ = conn.call_method(Some(distributor), DIST_PATH, Some(DIST_IFACE), "Unregister", &(args,));
        }
    }

    struct Connector {
        app: AppHandle,
    }

    fn string(args: &HashMap<String, OwnedValue>, k: &str) -> String {
        args.get(k).and_then(|v| String::try_from(v.clone()).ok()).unwrap_or_default()
    }

    #[zbus::interface(name = "org.unifiedpush.Connector2")]
    impl Connector {
        fn message(&self, args: HashMap<String, OwnedValue>) -> HashMap<String, OwnedValue> {
            let token = string(&args, "token");
            let bytes: Vec<u8> = args.get("message").and_then(|v| Vec::<u8>::try_from(v.clone()).ok()).unwrap_or_default();
            // A panic in a push's handling (a crate's, on bytes from whoever
            // can POST to the endpoint) would end the object server's task,
            // and with it every push until a restart (B2-M3): this one is
            // dropped instead.
            let app = &self.app;
            if std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| super::on_message(app, &token, &bytes))).is_err() {
                eprintln!("anotherim: unifiedpush: a push could not be handled and was dropped");
            }
            let mut out = HashMap::new();
            if let Some(id) = args.get("id") {
                out.insert("id".to_owned(), id.clone());
            }
            out
        }

        fn new_endpoint(&self, args: HashMap<String, OwnedValue>) -> HashMap<String, OwnedValue> {
            super::on_endpoint(&self.app, &string(&args, "token"), &string(&args, "endpoint"));
            HashMap::new()
        }

        fn unregistered(&self, args: HashMap<String, OwnedValue>) -> HashMap<String, OwnedValue> {
            super::on_unregistered(&self.app, &string(&args, "token"));
            HashMap::new()
        }
    }

    /// Own the app id on the session bus and serve the connector there, for
    /// the life of the process. On a connection of its own, not bus.rs's
    /// shared one: a push's handler shows its notice with a blocking call on
    /// the shared connection, which would wait on the very executor that is
    /// running the handler (the pushes scenario of app_tests hung so).
    pub fn serve(app: AppHandle) {
        let name = app.config().identifier.clone();
        std::thread::Builder::new()
            .name("unifiedpush".into())
            .spawn(move || {
                let mut backoff = Backoff::new();
                let mut served = false;
                loop {
                    let began = Instant::now();
                    let conn = zbus::blocking::connection::Builder::session()
                        .and_then(|b| b.name(name.as_str()))
                        .and_then(|b| b.serve_at("/org/unifiedpush/Connector", Connector { app: app.clone() }))
                        .and_then(|b| b.build());
                    match conn {
                        // Held, not dropped: the object is served while it
                        // lives. Ended with the bus, it is served anew
                        // (bus.rs, whose own connection says it in the log).
                        Ok(conn) => {
                            served = true;
                            conn.closed();
                            let _ = conn.close();
                            backoff.ended(began.elapsed());
                        }
                        Err(e) if !served || matches!(e, zbus::Error::NameTaken) => {
                            eprintln!("anotherim: unifiedpush: not serving the connector: {e}");
                            return;
                        }
                        Err(_) => {}
                    }
                    std::thread::sleep(backoff.wait());
                }
            })
            .ok();
    }
}

#[cfg(not(all(unix, not(target_os = "macos"), not(target_os = "android"))))]
mod platform {
    // UnifiedPush's D-Bus spec is a Linux one; elsewhere there is no
    // distributor and these say so.
    pub fn bus_names() -> Result<Vec<String>, String> {
        Ok(Vec::new())
    }
    pub fn register(_: &str, _: &str, _: &str, _: &str) -> Result<(), String> {
        Err("UnifiedPush is not available on this platform".into())
    }
    pub fn unregister(_: &str, _: &str) {}
    pub fn serve(_app: tauri::AppHandle) {}
}

#[cfg(test)]
mod tests {
    use super::{Pick, load_keys, pick};

    fn names(n: &[&str]) -> Vec<String> {
        n.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn the_distributor_is_never_the_first_of_several_by_name() {
        const KDE: &str = "org.unifiedpush.Distributor.kde";
        const NTFY: &str = "org.unifiedpush.Distributor.ntfy";
        const AAA: &str = "org.unifiedpush.Distributor.aaa";
        let bus = names(&[":1.4", "org.freedesktop.Notifications", NTFY, AAA, KDE, "org.unifiedpush.Distributor."]);
        // Several, none picked before: the reader picks.
        assert_eq!(pick(bus.clone(), "", None), Pick { list: names(&[AAA, KDE, NTFY]), chosen: None });
        // The one picked before, while it runs.
        assert_eq!(pick(bus.clone(), NTFY, None).chosen.as_deref(), Some(NTFY));
        assert_eq!(pick(names(&[AAA, KDE]), NTFY, None).chosen, None, "gone: picked again");
        // $UNIFIEDPUSH_DISTRIBUTOR, short or full, before the remembered one.
        assert_eq!(pick(bus.clone(), NTFY, Some("kde")).chosen.as_deref(), Some(KDE));
        assert_eq!(pick(bus.clone(), "", Some(KDE)).chosen.as_deref(), Some(KDE));
        assert_eq!(pick(bus.clone(), NTFY, Some("gone")).chosen.as_deref(), Some(NTFY));
        assert_eq!(pick(bus.clone(), "", Some("")).chosen, None);
        // The only one: used.
        assert_eq!(pick(names(&[NTFY, ":1.2"]), "", None), Pick { list: names(&[NTFY]), chosen: Some(NTFY.into()) });
        // None.
        assert_eq!(pick(names(&[":1.2"]), NTFY, None), Pick::default());
    }

    #[test]
    fn a_key_file_that_cannot_be_used_is_said_and_left_alone() {
        let dir = std::env::temp_dir().join(format!("anotherim-up-keys-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("unifiedpush.json");
        // One instantiation of load_keys for every check here.
        let any: &dyn Fn(&crate::push_crypto::Keys) -> bool = &|_| true;
        let with_secret: &dyn Fn(&crate::push_crypto::Keys) -> bool = &|k| !k.p256_secret.is_empty();
        assert!(load_keys(&path, any).unwrap().is_none(), "no file: new keys may be made");
        // A directory where the file should be: it cannot be read.
        std::fs::create_dir_all(&path).unwrap();
        let e = load_keys(&path, any).err().unwrap();
        assert!(e.contains("cannot be read") && e.contains("pushes stay off until it is moved away"), "{e}");
        std::fs::remove_dir(&path).unwrap();
        // Keys without the secret.
        std::fs::write(&path, br#"{"p256_secret":"","auth":"","x25519_secret":"","token":"t","endpoint":"","distributor":"","tags":{}}"#).unwrap();
        assert!(load_keys(&path, with_secret).err().unwrap().contains("has no secret key"));
        assert_eq!(load_keys(&path, any).unwrap().map(|k| k.token), Some("t".to_owned()));
        let _ = std::fs::remove_dir_all(&dir);
    }
}
