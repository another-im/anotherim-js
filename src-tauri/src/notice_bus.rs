//! The one listener on the Linux notification server's signals, for the
//! chats' notices (notify.rs) and the calls' (call_notice.rs) alike.
//!
//! One subscription and one thread, which only reads, decides
//! (notice_signals.rs) and hands each signal on through a channel per
//! subscriber: it never takes a lock that a `Notify` may be held under and
//! never calls the bus itself (B2-M1). zbus's socket reader stops reading
//! the shared session connection -- no reply, no signal for anyone --
//! while a subscription's queue is full, so whatever may block belongs on
//! the subscriber's thread, not here. Two subscriptions with the same rule
//! also shared one queue of 64, which one blocked handler filled.
//!
//! Only the server's signals are handed on (B2-H1): the rule names the
//! server's well-known name, its path and its interface, and each signal's
//! sender must be the unique name that answered our last `Notify`
//! (`answered`), cleared when it leaves the bus (`owner_gone`) and when a
//! new connection finds another in its place.

use std::sync::mpsc::{Receiver, Sender, channel};
use std::sync::{Mutex, MutexGuard, Once};

use zbus::blocking::Connection;

use crate::bus::{self, Event, Place};
use crate::notice_signals::{Listener, Signal};

const DEST: &str = "org.freedesktop.Notifications";
const PATH: &str = "/org/freedesktop/Notifications";
/// The subscription's queue: generous, as the thread empties it at once.
const QUEUED: usize = 1024;

static LISTENER: Mutex<Listener> = Mutex::new(Listener::new());
static SUBSCRIBERS: Mutex<Vec<Sender<Signal>>> = Mutex::new(Vec::new());
static START: Once = Once::new();

fn listener() -> MutexGuard<'static, Listener> {
    LISTENER.lock().unwrap_or_else(|e| e.into_inner())
}

/// The server's signals from now on, for the life of the process.
pub fn subscribe() -> Receiver<Signal> {
    let (tx, rx) = channel();
    SUBSCRIBERS.lock().unwrap_or_else(|e| e.into_inner()).push(tx);
    START.call_once(start);
    rx
}

/// A `Notify` of ours was answered: its sender is the server.
pub fn answered(reply: &zbus::Message) {
    if let Some(sender) = reply.header().sender() {
        listener().answered(sender.as_str());
    }
}

/// `old` gave up org.freedesktop.Notifications (notify.rs `watch_daemon`).
pub fn owner_gone(old: &str) {
    listener().gone(old);
}

/// Whether the server we know is the one on `conn`'s bus.
fn known(conn: &Connection) -> bool {
    let owner = bus::owner(conn, DEST);
    listener().from_server(owner.as_deref())
}

/// Whether the notices shown before the connection was opened again are
/// still up, as far as can be told: the same server on the same bus. (GNOME
/// Shell takes them down with our old name even so, and a server that sends
/// a click to the name that asked reaches nobody; KDE's and mako's come.)
pub fn notices_kept(conn: &Connection, place: Place) -> bool {
    match place {
        Place::First => true,
        Place::SameBus => known(conn),
        Place::NewBus => false,
    }
}

fn start() {
    let started = std::thread::Builder::new().name("notice-signals".into()).spawn(|| {
        let rule = || Ok(zbus::MatchRule::builder().msg_type(zbus::message::Type::Signal).sender(DEST)?.path(PATH)?.interface(DEST)?.build());
        let err = bus::follow(&bus::SESSION, Some(QUEUED), rule, |event| match event {
            // Before any signal of the new connection is read.
            Event::Up(conn, place) => {
                if place != Place::First && !known(conn) {
                    listener().forget();
                }
            }
            Event::Signal(msg) => {
                if let Some(signal) = decide(msg) {
                    SUBSCRIBERS.lock().unwrap_or_else(|e| e.into_inner()).retain(|tx| tx.send(signal.clone()).is_ok());
                }
            }
            Event::Gone => {}
        });
        eprintln!("anotherim: notices: no listener for clicks: {err}");
    });
    if let Err(e) = started {
        eprintln!("anotherim: notices: no listener for clicks: {e}");
    }
}

fn decide(msg: &zbus::Message) -> Option<Signal> {
    let header = msg.header();
    if header.interface().map(|i| i.as_str()) != Some(DEST) || header.path().map(|p| p.as_str()) != Some(PATH) {
        return None;
    }
    let sender = header.sender().map(|s| s.as_str());
    let body = msg.body();
    match header.member().map(|m| m.as_str()) {
        Some("ActivationToken") => {
            let (id, token) = body.deserialize::<(u32, String)>().ok()?;
            listener().token(sender, id, token);
            None
        }
        Some("ActionInvoked") => {
            let (id, action) = body.deserialize::<(u32, String)>().ok()?;
            listener().action(sender, id, &action)
        }
        Some("NotificationClosed") => {
            let (id, _reason) = body.deserialize::<(u32, u32)>().ok()?;
            listener().closed(sender, id)
        }
        _ => None,
    }
}
