//! A window whose page's process died (WebKit's web process: a crash, or the
//! system short of memory) loads its page again: WebKit itself leaves it
//! blank, while the backend here stays online. Plain `std`, tested alone under
//! `make test-shell`; app.rs hooks WebKitGTK's `web-process-terminated` and
//! macOS's own word to it. Android's twin is RendererGuard.kt.

use std::collections::HashMap;
use std::time::{Duration, Instant};

/// A page that dies as it loads is not loaded for ever: at most [MAX] times in [WINDOW].
pub const MAX: usize = 3;
pub const WINDOW: Duration = Duration::from_secs(60);

/// When each window's page was last loaded again, by its label.
#[derive(Default)]
pub struct Reloads(HashMap<String, Vec<Instant>>);

impl Reloads {
    /// `label`'s page died at `now`: whether to load it again.
    pub fn again(&mut self, label: &str, now: Instant) -> bool {
        let at = self.0.entry(label.to_owned()).or_default();
        at.retain(|t| now.duration_since(*t) < WINDOW);
        let again = at.len() < MAX;
        if again {
            at.push(now);
        }
        again
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_page_that_keeps_dying_is_given_up_on_for_a_while_and_another_window_is_not() {
        let mut r = Reloads::default();
        let t0 = Instant::now();
        let s = Duration::from_secs;
        assert!(r.again("main", t0) && r.again("main", t0 + s(1)) && r.again("main", t0 + s(2)));
        assert!(!r.again("main", t0 + s(3)));
        assert!(r.again("main-2", t0 + s(3)));
        // The first is a minute old: one more.
        assert!(r.again("main", t0 + s(60)));
        assert!(!r.again("main", t0 + s(60)));
    }
}
