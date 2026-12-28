//! The desktop kept awake during a call (Linux): the screen does not blank
//! or lock and the machine does not idle-suspend from the first call
//! to the last one gone (call_window.rs says how many there are). The media
//! are libwebrtc's inside the backend, drawn through `tackyvideo:`, so
//! WebKit sees no playing video and inhibits nothing itself.
//!
//! The XDG Inhibit portal first (`Inhibit("", idle|suspend, {reason})`,
//! inside and outside the Flatpak; the request object it answers is closed
//! to end it), else org.freedesktop.ScreenSaver's `Inhibit` (idle; a desktop
//! without the portal). Both end with the connection that asked, so they go
//! over bus.rs's kept session connection, and a crash ends them too; asked
//! again when that connection was opened anew during a call.
//! Everything runs on a thread of its own: a call window's events come on
//! GTK's thread, which no D-Bus round trip should hold.
//!
//! The decisions are inhibit_logic.rs's (`make test-shell`).

use std::sync::Mutex;
use std::sync::mpsc::{Sender, channel};

use crate::inhibit_logic::{self, Held, Step};

static WORKER: Mutex<Option<Sender<Post>>> = Mutex::new(None);

/// What the worker is told.
enum Post {
    /// How many calls there are.
    Calls(usize),
    /// The session connection is a new one: what the old one held is over.
    Reconnected,
}

/// There are now `calls` calls: take or end the inhibition.
pub fn calls(calls: usize) {
    let mut guard = WORKER.lock().unwrap_or_else(|e| e.into_inner());
    if guard.is_none() {
        let (tx, rx) = channel::<Post>();
        let spawned = std::thread::Builder::new().name("inhibit".into()).spawn(move || {
            let mut held: Option<Held> = None;
            let mut n = 0u64;
            let mut count = 0;
            while let Ok(first) = rx.recv() {
                // Only the latest count matters.
                for post in std::iter::once(first).chain(rx.try_iter()) {
                    match post {
                        Post::Calls(calls) => count = calls,
                        Post::Reconnected => held = None,
                    }
                }
                match inhibit_logic::step(held.is_some(), count) {
                    Step::Take => {
                        n += 1;
                        held = take(n);
                    }
                    Step::Release => {
                        if let Some(h) = held.take() {
                            release(&h);
                        }
                    }
                    Step::Keep => {}
                }
            }
        });
        if spawned.is_err() {
            return;
        }
        let again = tx.clone();
        crate::bus::each_session("inhibit-bus", move |_, _| {
            let _ = again.send(Post::Reconnected);
        });
        *guard = Some(tx);
    }
    if let Some(tx) = guard.as_ref() {
        let _ = tx.send(Post::Calls(calls));
    }
}

const REASON: &str = "A call is in progress";

const PORTAL: &str = "org.freedesktop.portal.Desktop";
const PORTAL_PATH: &str = "/org/freedesktop/portal/desktop";
const SCREENSAVER: &str = "org.freedesktop.ScreenSaver";
const SCREENSAVER_PATH: &str = "/org/freedesktop/ScreenSaver";

fn take(n: u64) -> Option<Held> {
    use std::collections::HashMap;
    use zbus::zvariant::{OwnedObjectPath, Value};
    let conn = match crate::bus::session() {
        Ok(c) => c,
        Err(err) => {
            eprintln!("anotherim: the screen may blank during the call: {err}");
            return None;
        }
    };
    let mut options: HashMap<&str, Value<'_>> = HashMap::new();
    options.insert("reason", Value::from(REASON));
    let token = inhibit_logic::handle_token(n);
    options.insert("handle_token", Value::from(token.as_str()));
    let portal = conn
        .call_method(Some(PORTAL), PORTAL_PATH, Some("org.freedesktop.portal.Inhibit"), "Inhibit", &("", inhibit_logic::PORTAL_FLAGS, options))
        .and_then(|reply| reply.body().deserialize::<OwnedObjectPath>().map_err(Into::into));
    let portal_err = match portal {
        Ok(handle) => return Some(Held::Portal(handle.as_str().to_owned())),
        Err(err) => err,
    };
    let saver = conn
        .call_method(Some(SCREENSAVER), SCREENSAVER_PATH, Some(SCREENSAVER), "Inhibit", &("another.im", REASON))
        .and_then(|reply| reply.body().deserialize::<u32>().map_err(Into::into));
    match saver {
        Ok(cookie) => Some(Held::ScreenSaver(cookie)),
        Err(err) => {
            eprintln!("anotherim: the screen may blank during the call: no Inhibit portal ({portal_err}) and no screensaver ({err})");
            None
        }
    }
}

fn release(held: &Held) {
    let Ok(conn) = crate::bus::session() else { return };
    let done = match held {
        Held::Portal(handle) => conn.call_method(Some(PORTAL), handle.as_str(), Some("org.freedesktop.portal.Request"), "Close", &()),
        Held::ScreenSaver(cookie) => conn.call_method(Some(SCREENSAVER), SCREENSAVER_PATH, Some(SCREENSAVER), "UnInhibit", &(*cookie,)),
    };
    if let Err(err) = done {
        eprintln!("anotherim: could not end the call's inhibition: {err}");
    }
}
