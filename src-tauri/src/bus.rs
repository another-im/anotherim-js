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

/// The session bus.
pub fn session() -> Result<Connection, String> {
    static BUS: std::sync::OnceLock<Connection> = std::sync::OnceLock::new();
    kept(&BUS, Connection::session, "session")
}

/// The system bus (logind's sleep and wake, device_lock_watch.rs).
pub fn system() -> Result<Connection, String> {
    static BUS: std::sync::OnceLock<Connection> = std::sync::OnceLock::new();
    kept(&BUS, Connection::system, "system")
}
