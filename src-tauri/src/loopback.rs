//! The loopback redirect of a state sign-in (RFC 8252 §7.3): one HTTP request
//! on 127.0.0.1, read to the end of its headers and answered with a page that
//! says to go back to the app. `SsoLogin::openLoopback` and
//! `onLoopbackConnection` in anotherim-desktop, in Rust.
//!
//! Plain `std`, no webview and no runtime, so it lives in the library and is
//! tested without a window; `src/sso.rs` puts it behind the page's commands.
//!
//! Anything that is not our callback -- a favicon, a port scan, an old tab,
//! someone else's `state` -- gets the "nothing to do here" page and changes
//! nothing, so a stray hit cannot end a real sign-in. What counts as ours is
//! the page's rule as well (`ui/src/state/sso.ts`, `readCallback`): the path
//! `/callback`, our `state`, and a `code` or an `error`.

use std::io::{self, Read, Write};
use std::net::{Ipv4Addr, TcpListener, TcpStream};
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant};

/// A request that has not ended its headers by this many bytes is not one.
const MAX_HEAD: usize = 16 * 1024;

/// How long one connection may take to send its whole request.
const READ_TIMEOUT: Duration = Duration::from_secs(5);

/// Connections read at once; past that a new one is closed unanswered.
const MAX_READERS: usize = 32;

/// The pause after an accept that failed (no file descriptor left, a reset
/// before it was accepted), so a lasting failure does not spin. The accept
/// itself blocks: a cancel or the deadline wakes it (`Cancel`, L-7), with
/// no polling meanwhile.
const AFTER_ERROR: Duration = Duration::from_millis(250);

/// The stop of one sign-in's wait (`Loopback::serve`): `cancel` ends it at
/// once, as the deadline does, by waking its blocking accept with a
/// connection of its own to the port.
#[derive(Clone, Default)]
pub struct Cancel(Arc<(Mutex<Stop>, Condvar)>);

#[derive(Default)]
struct Stop {
    cancelled: bool,
    /// The wait is over and the port given back: nothing to wake.
    done: bool,
}

impl Cancel {
    pub fn new() -> Self {
        Self::default()
    }

    /// End the wait; `serve` returns `None`.
    pub fn cancel(&self) {
        let (lock, cv) = &*self.0;
        if let Ok(mut s) = lock.lock() {
            s.cancelled = true;
        }
        cv.notify_all();
    }

    fn cancelled(&self) -> bool {
        self.0.0.lock().map(|s| s.cancelled).unwrap_or(true)
    }

    fn finish(&self) {
        let (lock, cv) = &*self.0;
        if let Ok(mut s) = lock.lock() {
            s.done = true;
        }
        cv.notify_all();
    }

    /// On a thread of its own while `serve` waits: asleep until the
    /// cancel or the deadline, then one connection to `port`, which ends
    /// the blocking accept; nothing once the wait is over.
    fn watch(&self, port: u16, deadline: Instant) -> io::Result<()> {
        let me = self.clone();
        std::thread::Builder::new().name("sso-loopback-stop".into()).spawn(move || {
            let (lock, cv) = &*me.0;
            let Ok(mut s) = lock.lock() else { return };
            loop {
                if s.done {
                    return;
                }
                let now = Instant::now();
                if s.cancelled || now >= deadline {
                    break;
                }
                s = match cv.wait_timeout(s, deadline - now) {
                    Ok((s, _)) => s,
                    Err(_) => return,
                };
            }
            drop(s);
            let _ = TcpStream::connect_timeout(&(Ipv4Addr::LOCALHOST, port).into(), Duration::from_secs(1));
        })?;
        Ok(())
    }
}

/// The request target of a `GET`, from the head of an HTTP/1 request.
pub fn request_target(head: &[u8]) -> Option<&str> {
    let line_end = head.windows(2).position(|w| w == b"\r\n").unwrap_or(head.len());
    let line = std::str::from_utf8(&head[..line_end]).ok()?;
    let mut parts = line.split(' ');
    if parts.next()? != "GET" {
        return None;
    }
    let target = parts.next()?;
    target.starts_with('/').then_some(target)
}

/// One query parameter of a request target, percent-decoded (`+` is a space).
pub fn query_param(target: &str, name: &str) -> Option<String> {
    let query = target.split_once('?')?.1;
    let query = query.split('#').next().unwrap_or("");
    query.split('&').find_map(|pair| {
        let (k, v) = pair.split_once('=').unwrap_or((pair, ""));
        (decode(k)? == name).then(|| decode(v)).flatten()
    })
}

fn decode(s: &str) -> Option<String> {
    let bytes = s.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        match bytes[i] {
            b'+' => out.push(b' '),
            b'%' => {
                let hex = bytes.get(i + 1..i + 3)?;
                let hex = std::str::from_utf8(hex).ok()?;
                out.push(u8::from_str_radix(hex, 16).ok()?);
                i += 2;
            }
            b => out.push(b),
        }
        i += 1;
    }
    String::from_utf8(out).ok()
}

/// Whether a request target is the sign-in coming back: `/callback`, our
/// `state`, and a `code`, an `access_token` (ejabberd's implicit grant puts
/// the token in the query) or an `error` for the page to read.
pub fn is_ours(target: &str, state: &str) -> bool {
    let path = target.split(['?', '#']).next().unwrap_or("");
    if path != "/callback" || state.is_empty() {
        return false;
    }
    if !query_param(target, "state").is_some_and(|given| same_secret(&given, state)) {
        return false;
    }
    let present = |k| query_param(target, k).is_some_and(|v| !v.is_empty());
    present("code") || present("access_token") || present("error")
}

/// Whether `a` and `b` are the same secret, in a time that does not depend
/// on where they differ (AUD-N C-4).
fn same_secret(a: &str, b: &str) -> bool {
    let (a, b) = (a.as_bytes(), b.as_bytes());
    a.len() == b.len() && a.iter().zip(b).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

/// The whole HTTP response for either kind of hit, in the Qt client's colours.
pub fn page(ours: bool) -> Vec<u8> {
    let text = if ours {
        "Signed in. You can close this page and return to another.im."
    } else {
        "Nothing to do here. Return to another.im."
    };
    let body = format!(
        "<!doctype html><meta charset=utf-8><title>another.im</title>\
         <body style=\"font-family:sans-serif;background:#01355f;color:#eee;display:flex;\
         align-items:center;justify-content:center;height:100vh;margin:0\"><p>{text}</p></body>"
    );
    format!(
        "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nCache-Control: no-store\r\n\
         Connection: close\r\nContent-Length: {}\r\n\r\n{body}",
        body.len()
    )
    .into_bytes()
}

/// A bound loopback port, waiting for the browser to come back to it.
pub struct Loopback {
    listener: TcpListener,
    port: u16,
}

impl Loopback {
    /// Bind 127.0.0.1 on a port of the system's choosing. `127.0.0.1` and
    /// not `localhost`: the broker refuses the name (docs/sso-broker.md).
    pub fn bind() -> io::Result<Self> {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0))?;
        let port = listener.local_addr()?.port();
        Ok(Self { listener, port })
    }

    /// The `redirect_uri` the broker is told: `http://127.0.0.1:<port>/callback`.
    pub fn redirect_uri(&self) -> String {
        format!("http://127.0.0.1:{}/callback", self.port)
    }

    /// Answer requests until one is ours, and return the URL it asked for
    /// (`http://127.0.0.1:<port>/callback?code=…&state=…`). `None` when
    /// `cancel` was cancelled or `deadline` passed first. Blocking; run it on
    /// a thread of its own.
    pub fn serve(self, state: &str, cancel: &Cancel, deadline: Instant) -> Option<String> {
        self.serve_expecting(&Mutex::new(state.to_owned()), cancel, deadline)
    }

    /// `serve` with the state read afresh for every request, so it can be
    /// named after the port is bound: an OAuth sign-in learns its `state`
    /// from libtacky's `account oauth_begin`, which wants the `redirect_uri`
    /// first (ui/src/state/oauth-signin.ts). Until one is set (`""`), no
    /// request is ours.
    pub fn serve_expecting(self, state: &Mutex<String>, cancel: &Cancel, deadline: Instant) -> Option<String> {
        let Loopback { listener, port } = self;
        let over = |cancel: &Cancel| cancel.cancelled() || Instant::now() >= deadline;
        // Each connection is read on a thread of its own (B1-L2): one that
        // sends a byte now and then, or nothing, cannot hold the accept
        // while the browser's callback waits behind it. The one that is
        // ours leaves its target here and wakes the accept.
        let found: Arc<Mutex<Option<String>>> = Arc::default();
        let live = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let taken = |found: &Mutex<Option<String>>| found.lock().ok().and_then(|f| f.clone());
        let got = if cancel.watch(port, deadline).is_err() {
            None
        } else {
            loop {
                if let Some(target) = taken(&found) {
                    break Some(format!("http://127.0.0.1:{port}{target}"));
                }
                if over(cancel) {
                    break None;
                }
                match listener.accept() {
                    // A reader's wake-up, ours found.
                    Ok(_) if taken(&found).is_some() => continue,
                    // The stop's own connection, or one that came with it.
                    Ok(_) if over(cancel) => break None,
                    Ok((stream, _)) => {
                        use std::sync::atomic::Ordering;
                        if live.load(Ordering::SeqCst) >= MAX_READERS {
                            continue;
                        }
                        let expected = state.lock().map(|s| s.clone()).unwrap_or_default();
                        let (found, live2) = (found.clone(), live.clone());
                        live.fetch_add(1, Ordering::SeqCst);
                        let spawned = std::thread::Builder::new().name("sso-loopback-read".into()).spawn(move || {
                            if let Some(target) = answer(stream, &expected) {
                                if let Ok(mut f) = found.lock() {
                                    f.get_or_insert(target);
                                }
                                let _ = TcpStream::connect_timeout(&(Ipv4Addr::LOCALHOST, port).into(), Duration::from_secs(1));
                            }
                            live2.fetch_sub(1, Ordering::SeqCst);
                        });
                        if spawned.is_err() {
                            live.fetch_sub(1, Ordering::SeqCst);
                        }
                    }
                    // A connection reset before it was accepted is the browser's
                    // business, not a reason to stop listening.
                    Err(_) => std::thread::sleep(AFTER_ERROR),
                }
            }
        };
        drop(listener);
        cancel.finish();
        got
    }
}

/// Read one request, answer it, and say whether it was ours. The whole
/// request within `READ_TIMEOUT`, however it trickles in.
fn answer(mut stream: TcpStream, state: &str) -> Option<String> {
    let _ = stream.set_nonblocking(false);
    let until = Instant::now() + READ_TIMEOUT;
    let mut head = Vec::new();
    let mut buf = [0u8; 2048];
    while head.len() < MAX_HEAD && !head.windows(4).any(|w| w == b"\r\n\r\n") {
        let left = until.saturating_duration_since(Instant::now());
        if left.is_zero() || stream.set_read_timeout(Some(left)).is_err() {
            break;
        }
        match stream.read(&mut buf) {
            Ok(0) => break,
            Ok(n) => head.extend_from_slice(&buf[..n]),
            Err(_) => break,
        }
    }
    let target = request_target(&head).map(str::to_owned);
    let ours = target.as_deref().is_some_and(|t| is_ours(t, state));
    let _ = stream.write_all(&page(ours));
    let _ = stream.flush();
    let _ = stream.shutdown(std::net::Shutdown::Write);
    if ours { target } else { None }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_connection_closed_or_silent_before_its_request_is_not_ours() {
        let lb = Loopback::bind().unwrap();
        let port = lb.port;
        let cancel = Cancel::new();
        let state = Mutex::new(STATE.to_owned());
        let flag = cancel.clone();
        let waiter = std::thread::spawn(move || lb.serve_expecting(&state, &flag, Instant::now() + Duration::from_secs(10)));
        // Closed at once: nothing read.
        drop(std::net::TcpStream::connect(("127.0.0.1", port)).unwrap());
        // Then ours.
        std::thread::sleep(Duration::from_millis(200));
        let answer = get(port, &format!("/callback?state={STATE}&code=c"));
        assert!(answer.contains("Signed in."), "{answer}");
        assert_eq!(waiter.join().unwrap(), Some(format!("http://127.0.0.1:{port}/callback?state={STATE}&code=c")));
    }

    const STATE: &str = "Zm9vYmFyYmF6cXV4MTIzNA";

    #[test]
    fn the_target_is_read_off_a_get() {
        assert_eq!(request_target(b"GET /callback?code=a HTTP/1.1\r\nHost: x\r\n\r\n"), Some("/callback?code=a"));
        assert_eq!(request_target(b"POST /callback HTTP/1.1\r\n\r\n"), None);
        assert_eq!(request_target(b"GET http://evil/ HTTP/1.1\r\n\r\n"), None);
        assert_eq!(request_target(b""), None);
        assert_eq!(request_target(b"\xff\xfe"), None);
    }

    #[test]
    fn parameters_are_decoded() {
        let t = "/callback?code=a%2Bb&state=s&error_description=code+expired%21";
        assert_eq!(query_param(t, "code").as_deref(), Some("a+b"));
        assert_eq!(query_param(t, "error_description").as_deref(), Some("code expired!"));
        assert_eq!(query_param(t, "missing"), None);
        assert_eq!(query_param("/callback", "code"), None);
        // A broken escape is not a value.
        assert_eq!(query_param("/callback?code=%zz", "code"), None);
    }

    #[test]
    fn only_our_state_on_our_path_counts() {
        assert!(is_ours(&format!("/callback?code=c0de&state={STATE}"), STATE));
        assert!(is_ours(&format!("/callback?error=access_denied&error_description=no&state={STATE}"), STATE));
        // The broker may append to a redirect URI in either order.
        assert!(is_ours(&format!("/callback?state={STATE}&code=c0de"), STATE));
        assert!(!is_ours(&format!("/callback?code=c0de&state={STATE}x"), STATE));
        assert!(!is_ours("/callback?code=c0de", STATE));
        assert!(!is_ours(&format!("/favicon.ico?state={STATE}&code=c"), STATE));
        assert!(!is_ours(&format!("/callback?state={STATE}"), STATE));
        assert!(!is_ours(&format!("/callback?state={STATE}&code="), STATE));
        assert!(!is_ours("/callback?state=&code=c", ""));
        // ejabberd's page sends the token itself back (the implicit grant, in the query).
        assert!(is_ours(&format!("/callback?access_token=t0k&token_type=bearer&expires_in=3600&scope=sasl_auth&state={STATE}"), STATE));
        assert!(!is_ours("/callback?access_token=t0k&state=theirs", STATE));
    }

    #[test]
    fn the_page_is_a_whole_response() {
        let p = String::from_utf8(page(true)).unwrap();
        let (head, body) = p.split_once("\r\n\r\n").unwrap();
        assert!(head.starts_with("HTTP/1.1 200 OK\r\n"));
        assert!(head.contains(&format!("Content-Length: {}", body.len())));
        assert!(body.contains("Signed in"));
        assert!(String::from_utf8(page(false)).unwrap().contains("Nothing to do here"));
    }

    fn get(port: u16, target: &str) -> String {
        let mut s = TcpStream::connect((Ipv4Addr::LOCALHOST, port)).unwrap();
        write!(s, "GET {target} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n\r\n").unwrap();
        let mut out = String::new();
        s.read_to_string(&mut out).unwrap();
        out
    }

    #[test]
    fn a_stray_hit_is_answered_and_the_callback_ends_it() {
        let lb = Loopback::bind().unwrap();
        let port = lb.port;
        assert_eq!(lb.redirect_uri(), format!("http://127.0.0.1:{port}/callback"));
        let cancel = Cancel::new();
        let c = cancel.clone();
        let waiter = std::thread::spawn(move || lb.serve(STATE, &c, Instant::now() + Duration::from_secs(10)));
        assert!(get(port, "/favicon.ico").contains("Nothing to do here"));
        assert!(get(port, "/callback?code=c&state=theirs").contains("Nothing to do here"));
        assert!(get(port, &format!("/callback?code=c0de&state={STATE}")).contains("Signed in"));
        assert_eq!(waiter.join().unwrap(), Some(format!("http://127.0.0.1:{port}/callback?code=c0de&state={STATE}")));
        // And the port is given back.
        assert!(TcpStream::connect((Ipv4Addr::LOCALHOST, port)).is_err());
    }

    #[test]
    fn a_state_named_after_the_bind_is_the_one_awaited() {
        let lb = Loopback::bind().unwrap();
        let port = lb.port;
        let cancel = Cancel::new();
        let c = cancel.clone();
        let state = Arc::new(Mutex::new(String::new()));
        let s = state.clone();
        let waiter = std::thread::spawn(move || lb.serve_expecting(&s, &c, Instant::now() + Duration::from_secs(10)));
        // Nothing is ours before the state is known, not even a callback with one.
        assert!(get(port, &format!("/callback?code=c0de&state={STATE}")).contains("Nothing to do here"));
        *state.lock().unwrap() = STATE.to_owned();
        assert!(get(port, &format!("/callback?code=c0de&state={STATE}")).contains("Signed in"));
        assert_eq!(waiter.join().unwrap(), Some(format!("http://127.0.0.1:{port}/callback?code=c0de&state={STATE}")));
    }

    #[test]
    fn cancelling_stops_the_wait() {
        let lb = Loopback::bind().unwrap();
        let cancel = Cancel::new();
        let c = cancel.clone();
        let port = lb.port;
        let waiter = std::thread::spawn(move || lb.serve(STATE, &c, Instant::now() + Duration::from_secs(10)));
        std::thread::sleep(Duration::from_millis(100));
        let started = Instant::now();
        cancel.cancel();
        assert_eq!(waiter.join().unwrap(), None);
        assert!(started.elapsed() < Duration::from_secs(2), "the blocking accept was woken");
        assert!(TcpStream::connect((Ipv4Addr::LOCALHOST, port)).is_err(), "and the port given back");
    }

    #[test]
    fn a_deadline_wakes_the_blocking_accept() {
        let lb = Loopback::bind().unwrap();
        let cancel = Cancel::new();
        let started = Instant::now();
        assert_eq!(lb.serve(STATE, &cancel, Instant::now() + Duration::from_millis(300)), None);
        let took = started.elapsed();
        assert!(took >= Duration::from_millis(300) && took < Duration::from_secs(3), "{took:?}");
    }

    #[test]
    fn a_deadline_stops_the_wait() {
        let lb = Loopback::bind().unwrap();
        let cancel = Cancel::new();
        assert_eq!(lb.serve(STATE, &cancel, Instant::now()), None);
    }

    #[test]
    fn a_connection_that_trickles_holds_up_neither_the_callback_nor_itself() {
        let lb = Loopback::bind().unwrap();
        let port = lb.port;
        let cancel = Cancel::new();
        let c = cancel.clone();
        let waiter = std::thread::spawn(move || lb.serve(STATE, &c, Instant::now() + Duration::from_secs(30)));
        // A byte every 300 ms, never a whole request, on two connections.
        let stop = Arc::new(std::sync::atomic::AtomicBool::new(false));
        let trickles: Vec<_> = (0..2)
            .map(|_| {
                let stop = stop.clone();
                std::thread::spawn(move || {
                    let mut s = TcpStream::connect((Ipv4Addr::LOCALHOST, port)).unwrap();
                    let started = Instant::now();
                    while !stop.load(std::sync::atomic::Ordering::SeqCst) && s.write_all(b"G").is_ok() {
                        std::thread::sleep(Duration::from_millis(300));
                    }
                    started.elapsed()
                })
            })
            .collect();
        std::thread::sleep(Duration::from_millis(200));
        let started = Instant::now();
        assert!(get(port, &format!("/callback?code=c0de&state={STATE}")).contains("Signed in"));
        assert!(started.elapsed() < Duration::from_secs(2), "the callback waited {:?}", started.elapsed());
        assert_eq!(waiter.join().unwrap(), Some(format!("http://127.0.0.1:{port}/callback?code=c0de&state={STATE}")));
        // And the trickle is cut off once its time is up, not kept for ever.
        for t in trickles {
            let held = t.join().unwrap();
            assert!(held < Duration::from_secs(12), "{held:?}");
        }
        stop.store(true, std::sync::atomic::Ordering::SeqCst);
    }
}
