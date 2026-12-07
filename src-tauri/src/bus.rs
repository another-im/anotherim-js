//! The process's D-Bus connections on Linux: one to the session bus and one
//! to the system bus (logind's), each opened on first use and kept for the
//! app's life, shared by everything that speaks D-Bus (a clone shares the
//! connection).
//!
//! Kept, not opened per call, because the far side ties what we asked to
//! the connection: GNOME Shell drops every notice of a sender whose bus
//! name goes away (notify.rs), and an inhibition (inhibit.rs) or a portal
//! request ends with the connection that made it. One connection also
//! means one socket and one executor thread instead of one per caller.

use zbus::blocking::Connection;

fn kept(bus: &'static std::sync::OnceLock<Connection>, open: fn() -> zbus::Result<Connection>, what: &str) -> Result<Connection, String> {
    if let Some(c) = bus.get() {
        return Ok(c.clone());
    }
    let c = open().map_err(|e| format!("no {what} bus: {e}"))?;
    Ok(bus.get_or_init(|| c).clone())
}

/// How long any method call on the session connection may take: the
/// reference bus's own default reply timeout. Without one a peer that never
/// answers (or a connection whose reader stopped, B2-M1) hung its caller's
/// thread for good. Every call made on it returns at once with what it
/// asked (a portal's request handle, whose answer comes as a signal; an
/// inhibition's cookie; a setting), so none is cut short by it; the
/// notices' own calls give up sooner (`call_within`).
pub const SESSION_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(25);

/// The session bus.
pub fn session() -> Result<Connection, String> {
    static BUS: std::sync::OnceLock<Connection> = std::sync::OnceLock::new();
    kept(&BUS, || zbus::blocking::connection::Builder::session()?.method_timeout(SESSION_TIMEOUT).build(), "session")
}

/// The system bus (logind's sleep and wake, device_lock_watch.rs).
pub fn system() -> Result<Connection, String> {
    static BUS: std::sync::OnceLock<Connection> = std::sync::OnceLock::new();
    kept(&BUS, Connection::system, "system")
}

/// A method call on `conn` given up after `within`, sooner than the
/// connection's `SESSION_TIMEOUT`, the connection left as it is for every
/// other caller. For a call that must not hang its caller for long: a
/// notification daemon that never answers `Notify` (notify.rs,
/// call_notice.rs). The reply, if it comes later, is dropped.
pub fn call_within<B>(conn: &Connection, dest: &str, path: &str, iface: &str, method: &str, body: &B, within: std::time::Duration) -> Result<zbus::Message, String>
where
    B: serde::Serialize + zbus::zvariant::DynamicType,
{
    use futures_lite::FutureExt;
    let call = async { conn.inner().call_method(Some(dest), path, Some(iface), method, body).await.map_err(|e| e.to_string()) };
    let late = async {
        async_io::Timer::after(within).await;
        Err(format!("no answer within {} s", within.as_secs()))
    };
    async_io::block_on(call.or(late))
}

/// The signals `rule` matches on `conn`, the match added on the bus and
/// removed with the iterator (zbus's own bookkeeping, in place of each
/// watcher's hand-rolled AddMatch and filtering of every message).
pub fn signals(conn: &Connection, rule: zbus::Result<zbus::MatchRule<'static>>) -> Result<zbus::blocking::MessageIterator, String> {
    rule.and_then(|r| zbus::blocking::MessageIterator::for_match_rule(r, conn, None)).map_err(|e| e.to_string())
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
