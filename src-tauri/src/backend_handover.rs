//! The stop of Android's headless backend and the start of the next one on
//! the same store, kept apart (headless.rs). Plain `std`, so `make
//! test-shell` compiles it alone.
//!
//! `tacky_destroy` gives up after its own two seconds and leaves a slower
//! backend to finish by itself (libtacky embed/tacky.h), so a stop that
//! merely drops the backend can return with it still closing the stores and
//! the streams; a start after that put a second backend on the same store
//! beside it. The stop therefore marks itself here before it lets the slot
//! go ([`Handover::begin`]), destroys with no bound on a thread of its own
//! and clears the mark only once the backend is gone ([`Handover::end`]);
//! every start waits for the mark, each with its own bound
//! ([`Handover::wait_clear`]).

//!
//! # A destroy that hangs (0.10.0's black window)
//!
//! Before 0.10.0 the app's take-over of the store (`headless::adopt`) ran
//! in the app's setup, on Tauri's event-loop thread, ahead of the window:
//! a push's backend still being destroyed when a notice was tapped held
//! that thread for the whole wait (ten seconds at most), and no WebView
//! was made meanwhile -- a black window. A destroy stuck on the network
//! (Android blocks a background app's network once its job is over, and
//! a stream's last write or a request still out then waits on a socket
//! that gets no answer) lasted the whole bound, after which the app put a
//! second backend on the store beside the dying one after all. So:
//!
//! - the take-over runs on a thread of its own ([`off_thread`]); the
//!   window is made at once and its page waits for the backend
//!   (`tacky_ready`) under the shell's spinner;
//! - it waits for the old backend with no bound ([`Handover::wait_clear_saying`]):
//!   a second backend on one store is never the way out;
//! - the stop cuts what the destroy may be stuck on instead: a destroy
//!   still running [`CUT_AFTER`] after it began has the sockets the
//!   process held as the stop began shut down ([`Sockets`]), which ends a
//!   write or a read waiting on the network at once, and the destroy then
//!   goes on to close the store ([`Handover::wait_with_cut`]). Not closed:
//!   the descriptors stay the backend's, which closes them itself.
//!
//! The headless backend runs only in a process whose app (and WebView)
//! never started (headless.rs refuses it beside the app), so the sockets
//! open as its stop begins are its own streams.

use std::sync::{Condvar, Mutex};
use std::time::{Duration, Instant};

/// How long a stop waits for its destroy before it cuts the sockets: a
/// polite close (`</stream:stream>` written, the store committed) is over
/// well within it; past it the destroy is stuck on the network.
pub const CUT_AFTER: Duration = Duration::from_secs(5);

/// How long a stop waits for the destroy once the sockets are cut.
pub const AFTER_CUT: Duration = Duration::from_secs(10);

/// How a stop's wait for its destroy ended ([`Handover::wait_with_cut`]).
#[derive(Debug, PartialEq, Eq)]
pub enum Waited {
    /// Gone within [`CUT_AFTER`].
    Gone,
    /// Gone after this many sockets were cut.
    GoneAfterCut(usize),
    /// Still going after the cut of this many: the mark stays, and every
    /// start goes on waiting for it.
    Still(usize),
}

/// Whether a backend is being stopped, and the wake-up for those waiting.
pub struct Handover {
    stopping: Mutex<bool>,
    done: Condvar,
}

impl Handover {
    pub const fn new() -> Self {
        Self { stopping: Mutex::new(false), done: Condvar::new() }
    }

    /// A stop begins: starts wait from now on.
    pub fn begin(&self) {
        *self.stopping.lock().unwrap_or_else(|e| e.into_inner()) = true;
    }

    /// The stopped backend is gone: the waiting starts go on.
    pub fn end(&self) {
        *self.stopping.lock().unwrap_or_else(|e| e.into_inner()) = false;
        self.done.notify_all();
    }

    /// Whether a stop is under way.
    pub fn stopping(&self) -> bool {
        *self.stopping.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Wait until no stop is under way, `max` at most: true once none is,
    /// false when one still is at the bound.
    pub fn wait_clear(&self, max: Duration) -> bool {
        let guard = self.stopping.lock().unwrap_or_else(|e| e.into_inner());
        let (guard, _) = self.done.wait_timeout_while(guard, max, |s| *s).unwrap_or_else(|e| e.into_inner());
        !*guard
    }

    /// The stop's wait for its destroy: up to `cut_after`; then `cut` (the
    /// sockets shut down, how many), and up to `after_cut` more.
    pub fn wait_with_cut(&self, cut_after: Duration, cut: impl FnOnce() -> usize, after_cut: Duration) -> Waited {
        if self.wait_clear(cut_after) {
            return Waited::Gone;
        }
        let n = cut();
        if self.wait_clear(after_cut) { Waited::GoneAfterCut(n) } else { Waited::Still(n) }
    }

    /// Wait until no stop is under way, however long it takes, `say` told
    /// how long so far every `every`. Never on a thread that draws: the
    /// app's take-over of the store, on a thread of its own.
    pub fn wait_clear_saying(&self, every: Duration, mut say: impl FnMut(Duration)) {
        let began = Instant::now();
        while !self.wait_clear(every) {
            say(began.elapsed());
        }
    }

    /// [`wait_clear`](Self::wait_clear) up to `deadline`.
    pub fn wait_clear_until(&self, deadline: Instant) -> bool {
        self.wait_clear(deadline.saturating_duration_since(Instant::now()))
    }
}

/// `take` on a thread of its own and `then` its result there: the caller
/// (Tauri's event-loop thread, which makes the window next) goes on at once.
pub fn off_thread<T: 'static>(name: &str, take: impl FnOnce() -> T + Send + 'static, then: impl FnOnce(T) + Send + 'static) -> std::io::Result<()> {
    std::thread::Builder::new().name(name.to_owned()).spawn(move || then(take())).map(|_| ())
}

/// The process's internet sockets at a moment ([`snapshot`](Self::snapshot)):
/// each descriptor's number with what it named then (`socket:[inode]`), so
/// [`shut`](Self::shut) leaves alone a number closed and given to another
/// socket since.
pub struct Sockets(Vec<(i32, std::path::PathBuf)>);

impl Sockets {
    /// The process's open internet sockets (TCP or UDP, any state), read
    /// from /proc/self/fd; none where there is no such directory.
    pub fn snapshot() -> Self {
        let mut found = Vec::new();
        #[cfg(unix)]
        if let Ok(dir) = std::fs::read_dir("/proc/self/fd") {
            for entry in dir.flatten() {
                let Some(fd) = entry.file_name().to_str().and_then(|n| n.parse::<i32>().ok()) else { continue };
                let Ok(link) = std::fs::read_link(entry.path()) else { continue };
                if link.to_string_lossy().starts_with("socket:[") && inet(fd) {
                    found.push((fd, link));
                }
            }
        }
        Self(found)
    }

    /// How many there are.
    pub fn len(&self) -> usize {
        self.0.len()
    }

    /// Whether there are none.
    pub fn is_empty(&self) -> bool {
        self.0.is_empty()
    }

    /// Each still open as the same socket shut down both ways (not closed:
    /// the descriptor stays its owner's): a read on it returns at once with
    /// nothing, a write fails, a connect under way gives up. How many were.
    pub fn shut(&self) -> usize {
        let mut n = 0;
        #[cfg(unix)]
        for (fd, link) in &self.0 {
            if std::fs::read_link(format!("/proc/self/fd/{fd}")).is_ok_and(|now| &now == link) {
                // SAFETY: `fd` is an open socket (just read as the same
                // `socket:[inode]`), borrowed for the call: ManuallyDrop,
                // so it is never closed here.
                let s = std::mem::ManuallyDrop::new(unsafe { <std::net::TcpStream as std::os::fd::FromRawFd>::from_raw_fd(*fd) });
                if s.shutdown(std::net::Shutdown::Both).is_ok() {
                    n += 1;
                }
            }
        }
        n
    }
}

/// Whether socket `fd` is an internet one (IPv4 or IPv6): its own address
/// reads as one, which a Unix socket's does not.
#[cfg(unix)]
fn inet(fd: i32) -> bool {
    // SAFETY: `fd` is an open socket (its /proc link says so), borrowed for
    // the call and never closed here (ManuallyDrop).
    let s = std::mem::ManuallyDrop::new(unsafe { <std::net::TcpStream as std::os::fd::FromRawFd>::from_raw_fd(fd) });
    s.local_addr().is_ok()
}

impl Default for Handover {
    fn default() -> Self {
        Self::new()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Arc;

    #[test]
    fn with_no_stop_a_start_goes_at_once() {
        let h = Handover::new();
        assert!(!h.stopping());
        let t = Instant::now();
        assert!(h.wait_clear(Duration::from_secs(5)));
        assert!(t.elapsed() < Duration::from_secs(1));
    }

    #[test]
    fn a_start_waits_for_the_stop_to_end() {
        let h = Arc::new(Handover::new());
        h.begin();
        assert!(h.stopping());
        let stopper = Arc::clone(&h);
        let t = Instant::now();
        let reaper = std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(300));
            stopper.end();
        });
        assert!(h.wait_clear(Duration::from_secs(10)));
        assert!(t.elapsed() >= Duration::from_millis(250), "{:?}", t.elapsed());
        assert!(!h.stopping());
        reaper.join().unwrap();
    }

    #[test]
    fn a_stop_that_outlasts_the_bound_is_not_taken_for_done() {
        // C-1: past the bound the old backend may still be closing the store.
        let h = Handover::new();
        h.begin();
        let t = Instant::now();
        assert!(!h.wait_clear(Duration::from_millis(100)));
        assert!(t.elapsed() >= Duration::from_millis(100));
        assert!(h.stopping());
        assert!(!h.wait_clear_until(Instant::now()));
        h.end();
        assert!(h.wait_clear_until(Instant::now()));
    }

    #[test]
    fn the_window_thread_is_not_held_by_a_destroy_that_hangs() {
        // 0.10.0: a notice tapped while a push's backend was being destroyed
        // (its sockets stuck on a blocked network) held the app's setup, and
        // with it the window, for the whole wait: a black window.
        let h = Arc::new(Handover::new());
        h.begin();
        let stopper = Arc::clone(&h);
        let ender = std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(1000));
            stopper.end();
        });
        let waiter = Arc::clone(&h);
        let (tx, rx) = std::sync::mpsc::channel();
        let t = Instant::now();
        off_thread("adopt-test", move || {
            waiter.wait_clear_saying(Duration::from_millis(50), |_| {});
            "the app's backend"
        }, move |b| {
            let _ = tx.send(b);
        })
        .unwrap();
        // The setup goes on to make the window at once...
        assert!(t.elapsed() < Duration::from_millis(100), "the setup was held {:?}", t.elapsed());
        // ...and no backend is placed while the old one may hold the store.
        assert!(rx.recv_timeout(Duration::from_millis(300)).is_err());
        assert!(h.stopping());
        // Placed once it is gone.
        assert_eq!(rx.recv_timeout(Duration::from_secs(5)), Ok("the app's backend"));
        assert!(t.elapsed() >= Duration::from_millis(900), "{:?}", t.elapsed());
        ender.join().unwrap();
    }

    #[test]
    fn a_destroy_stuck_on_a_socket_ends_once_the_sockets_are_cut() {
        use std::io::Read;
        use std::os::fd::AsRawFd;
        // A server that accepts and then says nothing, as one behind a
        // network Android has blocked: a read on the stream never returns.
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let mut stream = std::net::TcpStream::connect(listener.local_addr().unwrap()).unwrap();
        let (_peer, _) = listener.accept().unwrap();
        let fd = stream.as_raw_fd();
        let all = Sockets::snapshot();
        let ours: Vec<_> = all.0.iter().filter(|(f, _)| *f == fd).cloned().collect();
        assert_eq!(ours.len(), 1, "the stream is among the process's sockets");
        // Only this test's stream: the other tests' threads share the process.
        let cut = Sockets(ours);

        let h = Arc::new(Handover::new());
        h.begin();
        let stopper = Arc::clone(&h);
        let destroy = std::thread::spawn(move || {
            let mut buf = [0u8; 16];
            let n = stream.read(&mut buf);
            stopper.end();
            n.map(|n| n == 0).unwrap_or(true)
        });
        let t = Instant::now();
        assert_eq!(h.wait_with_cut(Duration::from_millis(200), || cut.shut(), Duration::from_secs(5)), Waited::GoneAfterCut(1));
        assert!(t.elapsed() < Duration::from_secs(3), "{:?}", t.elapsed());
        assert!(destroy.join().unwrap(), "the read ended at the cut");
        assert!(!h.stopping());
        // A number closed since is not cut again.
        assert_eq!(cut.shut(), 0);
    }

    #[test]
    fn a_destroy_that_outlasts_the_cut_keeps_its_mark() {
        let h = Handover::new();
        assert_eq!(h.wait_with_cut(Duration::from_millis(10), || 7, Duration::from_millis(10)), Waited::Gone);
        h.begin();
        assert_eq!(h.wait_with_cut(Duration::from_millis(30), || 0, Duration::from_millis(30)), Waited::Still(0));
        assert!(h.stopping(), "never taken for done: no second backend beside it");
        let mut said = Vec::new();
        std::thread::scope(|s| {
            s.spawn(|| {
                std::thread::sleep(Duration::from_millis(200));
                h.end();
            });
            h.wait_clear_saying(Duration::from_millis(40), |d| said.push(d));
        });
        assert!(!said.is_empty(), "the wait says it waits");
        assert!(!h.stopping());
    }
}
