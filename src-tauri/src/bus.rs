//! The process's D-Bus connections on Linux: one to the session bus and one
//! to the system bus (logind's), each opened on first use, kept, and shared
//! by everything that speaks D-Bus (a clone shares the connection).
//!
//! Kept, not opened per call, because the far side ties what we asked to
//! the connection: GNOME Shell drops every notice of a sender whose bus
//! name goes away (notify.rs), and an inhibition (inhibit.rs) or a portal
//! request ends with the connection that made it. One connection also
//! means one socket and one executor thread instead of one per caller.
//!
//! A connection that ends (the bus restarted, or it dropped us) is said in
//! the log once and opened anew by a thread of its own, with waits that
//! grow to a minute (bus_logic.rs), or at once when something asks for it
//! meanwhile (issue #334). Whoever holds something on the connection follows
//! it: `follow` for signals, `each_session` for the rest; both hear of
//! every new connection and whether the bus is the same one. A bus that was
//! not there at the start is not waited for, as ever.

use std::sync::{Condvar, Mutex, MutexGuard};
use std::time::{Duration, Instant};

use futures_lite::{FutureExt, StreamExt};
use zbus::blocking::Connection;

use crate::bus_logic::{self, Backoff};
pub use crate::bus_logic::Place;

/// One bus's connection, kept and opened again.
pub struct Kept {
    what: &'static str,
    open: fn() -> zbus::Result<Connection>,
    now: Mutex<Now>,
    opened: Condvar,
}

struct Now {
    conn: Option<Connection>,
    /// How many connections there have been, this one counted.
    count: u64,
    /// How many buses (a restarted one is another), and this one's GUID.
    buses: u64,
    guid: String,
}

/// The session bus.
pub static SESSION: Kept = Kept::new("session", || zbus::blocking::connection::Builder::session()?.method_timeout(SESSION_TIMEOUT).build());

/// The system bus (logind's sleep and wake, device_lock_watch.rs).
pub static SYSTEM: Kept = Kept::new("system", Connection::system);

impl Kept {
    const fn new(what: &'static str, open: fn() -> zbus::Result<Connection>) -> Self {
        Kept { what, open, now: Mutex::new(Now { conn: None, count: 0, buses: 0, guid: String::new() }), opened: Condvar::new() }
    }

    fn now(&self) -> MutexGuard<'_, Now> {
        self.now.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// The connection, opened if there is none or the last one ended.
    fn get(&'static self) -> Result<Connection, String> {
        let mut now = self.now();
        match now.live() {
            Some(c) => Ok(c),
            None => self.open_in(&mut now),
        }
    }

    fn open_in(&'static self, now: &mut Now) -> Result<Connection, String> {
        let c = (self.open)().map_err(|e| format!("no {} bus: {e}", self.what))?;
        let guid = c.server_guid().to_string();
        if now.buses == 0 || now.guid != guid {
            now.buses += 1;
            now.guid = guid;
        }
        now.count += 1;
        now.conn = Some(c.clone());
        self.opened.notify_all();
        if now.count == 1 {
            let kept = std::thread::Builder::new().name(format!("bus-{}", self.what)).spawn(move || self.keep());
            if let Err(e) = kept {
                eprintln!("anotherim: the {} bus is not opened again when it ends: {e}", self.what);
            }
        }
        Ok(c)
    }

    /// Wait for each connection's end and open the next.
    fn keep(&'static self) {
        let mut backoff = Backoff::new();
        loop {
            let Some(conn) = self.now().conn.clone() else { return };
            let began = Instant::now();
            conn.closed();
            // Closed on our side as well: a connection only our reader gave
            // up would keep its names on the bus and its socket open.
            let _ = conn.close();
            eprintln!("anotherim: the connection to the {} bus ended; opening it again", self.what);
            backoff.ended(began.elapsed());
            loop {
                let wait = backoff.wait();
                let (mut now, _) = self.opened.wait_timeout_while(self.now(), wait, |n| n.live().is_none()).unwrap_or_else(|e| e.into_inner());
                if now.live().is_some() || self.open_in(&mut now).is_ok() {
                    break;
                }
            }
            eprintln!("anotherim: connected to the {} bus again", self.what);
        }
    }

    /// The next connection after the `count`th, waited for: at most
    /// `within`, if given.
    fn after(&self, count: u64, within: Option<Duration>) -> Option<(Connection, u64, u64)> {
        let none = |n: &mut Now| n.count <= count || n.live().is_none();
        let now = match within {
            Some(d) => self.opened.wait_timeout_while(self.now(), d, none).unwrap_or_else(|e| e.into_inner()).0,
            None => self.opened.wait_while(self.now(), none).unwrap_or_else(|e| e.into_inner()),
        };
        (now.count > count).then(|| now.live().map(|c| (c, now.count, now.buses))).flatten()
    }
}

impl Now {
    fn live(&self) -> Option<Connection> {
        self.conn.clone().filter(|c| !c.is_closed())
    }
}

/// How long any method call on the session connection may take: the
/// reference bus's own default reply timeout. Without one a peer that never
/// answers (or a connection whose reader stopped, B2-M1) hung its caller's
/// thread for good. Every call made on it returns at once with what it
/// asked (a portal's request handle, whose answer comes as a signal; an
/// inhibition's cookie; a setting), so none is cut short by it; the
/// notices' own calls give up sooner (`call_within`).
pub const SESSION_TIMEOUT: Duration = Duration::from_secs(25);

/// How long the bus may be gone before `Event::Gone`: a restart is over
/// well before.
const GONE_AFTER: Duration = Duration::from_secs(10);

/// The session bus's connection.
pub fn session() -> Result<Connection, String> {
    SESSION.get()
}

/// What one who follows a bus hears, in order.
pub enum Event<'a> {
    /// Connected, the signals asked for already coming: what holds at this
    /// moment is asked now.
    Up(&'a Connection, Place),
    /// A signal the rule matches.
    Signal(&'a zbus::Message),
    /// The bus has been gone for `GONE_AFTER`. It is still waited for.
    Gone,
}

/// The signals `rule` matches, on this connection to `bus` and on every one
/// opened after it, for the app's life on the caller's own thread. Returns
/// only when they cannot be had: no bus at the start (nothing is heard
/// then), or the bus refuses the match (after `Up`).
pub fn follow(bus: &'static Kept, queued: Option<usize>, rule: impl Fn() -> zbus::Result<zbus::MatchRule<'static>>, mut hear: impl FnMut(Event<'_>)) -> String {
    if let Err(e) = bus.get() {
        return e;
    }
    let (mut count, mut had) = (0, 0);
    loop {
        let next = bus.after(count, Some(GONE_AFTER)).or_else(|| {
            hear(Event::Gone);
            bus.after(count, None)
        });
        let Some((conn, n, buses)) = next else { continue };
        let place = bus_logic::place(had, buses);
        count = n;
        match rule().map_err(|e| e.to_string()).and_then(|r| signals_queued(&conn, r, queued)) {
            Ok(signals) => {
                had = buses;
                hear(Event::Up(&conn, place));
                signals.for_each(|msg| hear(Event::Signal(&msg)));
            }
            // It ended meanwhile: the next one.
            Err(_) if conn.is_closed() => {}
            Err(e) => {
                hear(Event::Up(&conn, place));
                return e;
            }
        }
    }
}

/// `again` on every session connection opened after the first (never for
/// that one), on a thread of its own for the app's life.
pub fn each_session(name: &str, mut again: impl FnMut(&Connection, Place) + Send + 'static) {
    let spawned = std::thread::Builder::new().name(name.to_owned()).spawn(move || {
        if SESSION.get().is_err() {
            return;
        }
        let (mut count, mut had) = (0, 0);
        loop {
            let Some((conn, n, buses)) = SESSION.after(count, None) else { continue };
            let place = bus_logic::place(had, buses);
            (count, had) = (n, buses);
            if place != Place::First {
                again(&conn, place);
            }
        }
    });
    if let Err(e) = spawned {
        eprintln!("anotherim: {name}: the session bus is not followed: {e}");
    }
}

/// The unique name that owns `name` on `conn`'s bus, if anyone does.
pub fn owner(conn: &Connection, name: &str) -> Option<String> {
    const DBUS: &str = "org.freedesktop.DBus";
    conn.call_method(Some(DBUS), "/org/freedesktop/DBus", Some(DBUS), "GetNameOwner", &(name,)).ok()?.body().deserialize().ok()
}

/// A method call on `conn` given up after `within`, sooner than the
/// connection's `SESSION_TIMEOUT`, the connection left as it is for every
/// other caller. For a call that must not hang its caller for long: a
/// notification daemon that never answers `Notify` (notify.rs,
/// call_notice.rs). The reply, if it comes later, is dropped.
pub fn call_within<B>(conn: &Connection, dest: &str, path: &str, iface: &str, method: &str, body: &B, within: Duration) -> Result<zbus::Message, String>
where
    B: serde::Serialize + zbus::zvariant::DynamicType,
{
    let call = async { conn.inner().call_method(Some(dest), path, Some(iface), method, body).await.map_err(|e| e.to_string()) };
    let late = async {
        async_io::Timer::after(within).await;
        Err(format!("no answer within {} s", within.as_secs()))
    };
    async_io::block_on(call.or(late))
}

/// The signals a rule matches on one connection, until it ends.
pub struct Signals {
    stream: zbus::MessageStream,
    conn: zbus::Connection,
}

impl Iterator for Signals {
    type Item = zbus::Message;

    fn next(&mut self) -> Option<zbus::Message> {
        loop {
            // The end is waited for beside the stream: one made just as the
            // connection ended would never be told of it.
            let ended = async {
                self.conn.closed().await;
                None
            };
            match async_io::block_on(self.stream.next().or(ended)) {
                Some(Ok(msg)) => return Some(msg),
                Some(Err(_)) => {}
                None => return None,
            }
        }
    }
}

/// The signals `rule` matches on `conn`, the match added on the bus and
/// removed with the iterator (zbus's own bookkeeping, in place of each
/// watcher's hand-rolled AddMatch and filtering of every message).
pub fn signals(conn: &Connection, rule: zbus::Result<zbus::MatchRule<'static>>) -> Result<Signals, String> {
    rule.map_err(|e| e.to_string()).and_then(|r| signals_queued(conn, r, None))
}

fn signals_queued(conn: &Connection, rule: zbus::MatchRule<'static>, queued: Option<usize>) -> Result<Signals, String> {
    let conn = conn.inner().clone();
    let stream = async_io::block_on(zbus::MessageStream::for_match_rule(rule, &conn, queued)).map_err(|e| e.to_string())?;
    Ok(Signals { stream, conn })
}

/// The match for `NameOwnerChanged` of the one name `name`.
pub fn owner_changes(name: &'static str) -> zbus::Result<zbus::MatchRule<'static>> {
    const DBUS: &str = "org.freedesktop.DBus";
    Ok(zbus::MatchRule::builder()
        .msg_type(zbus::message::Type::Signal)
        .sender(DBUS)?
        .interface(DBUS)?
        .member("NameOwnerChanged")?
        .arg(0, name)?
        .build())
}
