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

use std::sync::{Condvar, Mutex};
use std::time::{Duration, Instant};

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

    /// [`wait_clear`](Self::wait_clear) up to `deadline`.
    pub fn wait_clear_until(&self, deadline: Instant) -> bool {
        self.wait_clear(deadline.saturating_duration_since(Instant::now()))
    }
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
}
