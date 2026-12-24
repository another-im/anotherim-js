//! The Windows toasts, on `Windows.UI.Notifications` directly: notify-rust puts a
//! toast up and forgets it, so a click would do nothing, every message would be a new
//! entry in the Action Center, reading a chat would leave them all there,
//! and a quiet notice would still pop a banner.
//!
//! Here a chat has one toast, tagged with the chat and grouped by account
//! (toast.rs; with the instance's store folded into the group for a
//! `--profile` one, so instances never touch each other's toasts): a new
//! message replaces it in place, reading the chat on any
//! device removes it from the Action Center (`notify_withdraw`, the same
//! path the page takes on Linux), a click opens the chat, and its Reply box
//! sends a message to it. Toasts go out as the app's AppUserModelID
//! (aumid.rs), which the installer's shortcut or the portable copy's key
//! registers.
//!
//! The click comes back through the toast's own `Activated` event, in this
//! process. That is what an unpackaged exe can rely on without more
//! registration: protocol activation would hand the click to whichever app
//! holds the URI scheme (`xmpp:` may be Gajim's, url_scheme.rs) and start a
//! second process that has to pass it on through the single-instance plugin,
//! which loses the foreground right Windows gave the click; a COM activator
//! (`INotificationActivationCallback` with a `ToastActivatorCLSID` on the
//! shortcut and a `LocalServer32` registration) is what reaches an app that
//! has quit, at the price of a COM server in the exe and registry state per
//! copy. While the app runs -- and it runs in the tray all day -- `Activated`
//! fires for the banner and for the Action Center alike. A toast clicked
//! after the app has quit would only start it, without the chat and with the
//! reply's text lost, so the app takes its toasts with it when it quits
//! ([`clear`]).
//!
//! Whether Windows wants quiet now ([`quiet_now`]): the user's
//! notification state (`SHQueryUserNotificationState`: a game, a
//! presentation), Do Not Disturb or Focus assist
//! (`NotificationMode`), and the app's own switch in Settings. The rules are
//! toast.rs's `quiet`; `notify_show` holds back the banner and tells the
//! page not to play its sound.

use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};

use windows::core::{HSTRING, IInspectable, Interface};
use windows::Data::Xml::Dom::XmlDocument;
use windows::Foundation::{IPropertyValue, TypedEventHandler};
use windows::UI::Notifications::{NotificationSetting, ToastActivatedEventArgs, ToastDismissedEventArgs, ToastNotification, ToastNotificationManager};

use crate::toast;

type OnClick = Box<dyn Fn(u32, bool, Option<String>) + Send + Sync>;
type OnOpen = Box<dyn Fn(&str) + Send + Sync>;
type OnReply = Box<dyn Fn(&str, String) + Send + Sync>;

/// A toast up: its tag and group for the withdraw, and the toast itself,
/// held so its event handlers stay registered while it is listed.
struct Up {
    tag: HSTRING,
    group: HSTRING,
    _toast: ToastNotification,
}

fn up() -> &'static Mutex<HashMap<u32, Up>> {
    static UP: OnceLock<Mutex<HashMap<u32, Up>>> = OnceLock::new();
    UP.get_or_init(Default::default)
}

/// Each chat's toast id for this process (toast.rs `Ids`): never one id
/// for two chats, so notify.rs's id-to-chat lookup for a click is the
/// toast's own chat.
fn id_for(key: &str) -> u32 {
    static IDS: OnceLock<Mutex<toast::Ids>> = OnceLock::new();
    IDS.get_or_init(Default::default).lock().unwrap_or_else(|e| e.into_inner()).id_for(key)
}

static CLICK: OnceLock<OnClick> = OnceLock::new();
static OPEN: OnceLock<OnOpen> = OnceLock::new();
static READ: OnceLock<OnOpen> = OnceLock::new();
static REPLY: OnceLock<OnReply> = OnceLock::new();

fn aumid() -> HSTRING {
    HSTRING::from(crate::aumid::AUMID)
}

/// This instance's toast scope (toast.rs `group_in`): none for the default
/// instance, its store's name for one with a store of its own.
fn scope() -> Option<&'static str> {
    static SCOPE: OnceLock<Option<String>> = OnceLock::new();
    SCOPE.get_or_init(|| crate::profile::own_store().then(|| crate::profile::store_scoped("toast"))).as_deref()
}

fn group(key: &str) -> HSTRING {
    HSTRING::from(toast::group_in(key, scope()))
}

fn failed(what: &str, e: windows::core::Error) -> String {
    format!("{what} failed: {e}")
}

/// Put up (or replace) the toast for `key`; its id for notify.rs's map.
/// `popup` false: listed in the Action Center without a banner, as a
/// `silent` one is.
pub fn show(key: &str, title: &str, body: &str, silent: bool, image: Option<&str>, reply: Option<toast::Reply<'_>>, popup: bool) -> Result<Option<u32>, String> {
    let id = id_for(key);
    let tag = HSTRING::from(toast::tag(key));
    let group = group(key);
    let doc = XmlDocument::new().map_err(|e| failed("XmlDocument", e))?;
    doc.LoadXml(&HSTRING::from(toast::xml(title, body, image, reply))).map_err(|e| failed("the toast's XML", e))?;
    let t = ToastNotification::CreateToastNotification(&doc).map_err(|e| failed("CreateToastNotification", e))?;
    t.SetTag(&tag).map_err(|e| failed("SetTag", e))?;
    t.SetGroup(&group).map_err(|e| failed("SetGroup", e))?;
    t.SetSuppressPopup(silent || !popup).map_err(|e| failed("SetSuppressPopup", e))?;
    // The chat's key rides in the toast's own closure: a click and a Reply
    // go to the chat this toast is for, never to one looked up by its id
    // (B2-M2), which notify.rs forgets once the banner is closed.
    let chat = key.to_owned();
    t.Activated(&TypedEventHandler::<ToastNotification, IInspectable>::new(move |_, args| {
        activated(&chat, args.as_ref());
        Ok(())
    }))
    .map_err(|e| failed("Activated", e))?;
    t.Dismissed(&TypedEventHandler::<ToastNotification, ToastDismissedEventArgs>::new(move |_, args| {
        let reason = args.as_ref().and_then(|a| a.Reason().ok()).map_or(-1, |r| r.0);
        // notify.rs is told the banner was closed; the toast itself is kept
        // (`up`): Windows 10 moves a closed banner to the Action Center,
        // where its click must still find these handlers, and the app's
        // exit still takes it along (`clear`).
        if toast::dismissal_forgets(reason) {
            if let Some(on) = CLICK.get() {
                on(id, true, None);
            }
        }
        Ok(())
    }))
    .map_err(|e| failed("Dismissed", e))?;
    let notifier = ToastNotificationManager::CreateToastNotifierWithId(&aumid()).map_err(|e| failed("CreateToastNotifierWithId", e))?;
    notifier.Show(&t).map_err(|e| failed("Show", e))?;
    if let Ok(mut up) = up().lock() {
        up.insert(id, Up { tag, group, _toast: t });
    }
    Ok(Some(id))
}

/// A click: the body opens the chat, the Reply button with text sends it
/// to `key`, the chat the toast was put up for, and Mark read reads it.
fn activated(key: &str, args: Option<&IInspectable>) {
    let args = args.and_then(|a| a.cast::<ToastActivatedEventArgs>().ok());
    let arguments = args.as_ref().and_then(|a| a.Arguments().ok()).map(|s| s.to_string_lossy()).unwrap_or_default();
    let text = args.as_ref().and_then(|a| a.UserInput().ok()).and_then(|input| input.Lookup(&HSTRING::from(toast::REPLY)).ok()).and_then(|v| v.cast::<IPropertyValue>().ok()).and_then(|v| v.GetString().ok()).map(|s| s.to_string_lossy());
    match toast::click(&arguments, text.as_deref()) {
        toast::Click::Open => {
            if let Some(on) = OPEN.get() {
                on(key);
            }
        }
        toast::Click::Reply(text) => {
            if let Some(on) = REPLY.get() {
                on(key, text);
            }
        }
        toast::Click::Read => {
            if let Some(on) = READ.get() {
                on(key);
            }
        }
    }
}

fn remove(tag: &HSTRING, group: &HSTRING) {
    match ToastNotificationManager::History() {
        Ok(history) => {
            if let Err(e) = history.RemoveGroupedTagWithId(tag, group, &aumid()) {
                eprintln!("anotherim: a toast was not withdrawn: {e}");
            }
        }
        Err(e) => eprintln!("anotherim: no toast history: {e}"),
    }
}

/// Withdraw the toast notify.rs knows as `id`.
pub fn close(id: u32) {
    let gone = up().lock().ok().and_then(|mut up| up.remove(&id));
    if let Some(gone) = gone {
        remove(&gone.tag, &gone.group);
    }
}

/// Withdraw `key`'s toast whether or not this process put it up: one a
/// run before this one left in the Action Center goes too.
pub fn close_key(key: &str) {
    if let Ok(mut up) = up().lock() {
        up.remove(&id_for(key));
    }
    remove(&HSTRING::from(toast::tag(key)), &group(key));
}

/// Every toast this process put up out of the Action Center: at the app's
/// exit, after which a click could no longer open its chat (see the top).
/// Its own only, one by one: `ClearWithId` took every toast of the
/// AppUserModelID, another instance's too (D-8).
pub fn clear() {
    let gone: Vec<Up> = match up().lock() {
        Ok(mut up) => up.drain().map(|(_, u)| u).collect(),
        Err(_) => return,
    };
    for u in &gone {
        remove(&u.tag, &u.group);
    }
}

/// `on(id, true, None)` for a toast the user closed; set once, from
/// notify.rs's `listen`, whose platforms share the shape.
pub fn listen(on: impl Fn(u32, bool, Option<String>) + Send + Sync + 'static) {
    let _ = CLICK.set(Box::new(on));
}

/// `on(key)` for a click on a toast's body: the chat's key the toast was
/// put up for.
pub fn listen_open(on: impl Fn(&str) + Send + Sync + 'static) {
    let _ = OPEN.set(Box::new(on));
}

/// `on(key)` for a toast's Mark read button.
pub fn listen_read(on: impl Fn(&str) + Send + Sync + 'static) {
    let _ = READ.set(Box::new(on));
}

/// `on(key, text)` for a reply typed into a toast: the chat's key the
/// toast was put up for, and the text.
pub fn listen_reply(on: impl Fn(&str, String) + Send + Sync + 'static) {
    let _ = REPLY.set(Box::new(on));
}

/// Windows' state now, read for one notice.
pub fn quiet_now() -> toast::Quiet {
    use windows::Win32::UI::Shell::SHQueryUserNotificationState;
    // SAFETY: an out-parameter call with no other arguments.
    let quns = unsafe { SHQueryUserNotificationState() }.ok().map(|q| q.0);
    // Windows 10 2004 and later; an older one has no Do Not Disturb to read.
    let mode = ToastNotificationManager::GetDefault().and_then(|m| m.NotificationMode()).ok().map(|m| m.0);
    let enabled = ToastNotificationManager::CreateToastNotifierWithId(&aumid()).and_then(|n| n.Setting()).ok().map(|s| s == NotificationSetting::Enabled);
    toast::quiet(toast::State { quns, mode, enabled })
}

/// Whether Windows has the app's toasts turned off (toast.rs `turned_off`),
/// for the delivery sheet (background.rs).
pub fn turned_off() -> bool {
    let setting = ToastNotificationManager::CreateToastNotifierWithId(&aumid()).and_then(|n| n.Setting()).ok().map(|s| s.0);
    toast::turned_off(setting)
}
