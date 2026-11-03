//! How long an instance the UnifiedPush distributor started stays up
//! (linux-3, 2026-11-02); the glue is app.rs's push start. Plain `std`, so
//! `make test-shell` compiles it alone.
//!
//! The distributor starts `anotherim --unifiedpush` for a push when no
//! instance owns the connector's bus name. That instance makes no window
//! and no backend: it serves the connector, posts the push's notice
//! (unifiedpush.rs, notify.rs) and waits. GNOME Shell takes down every
//! notice a sender posted the moment its bus name goes away
//! (notificationDaemon.js, `_onNameVanished`), so the instance stays while
//! any of its notices is up -- not a fixed time, as before, when it left
//! after 90 s and took the notice it was started for with it.
//!
//! It leaves:
//! - `GRACE` after its last notice went (dismissed, withdrawn, or muted
//!   before it was shown) and no push came meanwhile, so a burst of pushes
//!   finds it still up rather than starting it again for each;
//! - `IDLE_CAP` after the last push even with notices up, so a forgotten
//!   notice does not keep a process for good. Long, since the instance is
//!   cheap (no WebKit, no backend, nothing connected, so no presence that
//!   contacts would see come and go) and leaving takes the notices down.
//!
//! A click on a notice, or a launch of the app meanwhile, makes the whole
//! app in the same process (app.rs `rise`), and this no longer applies.

/// After the last notice went, how long without a push before leaving.
pub const GRACE_MS: u64 = 30_000;

/// With notices up, how long without a push before leaving all the same.
pub const IDLE_CAP_MS: u64 = 8 * 60 * 60 * 1000;

/// The longest the push start sleeps at once: its clock is only looked at
/// again when something happened (a push, a notice gone, `rise`) or the
/// next deadline comes (`Linger::wait`); this only bounds what a wakeup
/// lost to a bug would cost: a few looks an hour, not one a second.
pub const MAX_SLEEP_MS: u64 = 10 * 60 * 1000;

/// The push start's clock: when it last heard a push and since when it has
/// had no notice up. Times in ms on any monotonic clock.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Linger {
    grace: u64,
    cap: u64,
    last_push: u64,
    quiet_since: Option<u64>,
}

impl Linger {
    /// Started at `now` (the start is the first push's), with no notice up.
    pub fn new(now: u64, grace: u64, cap: u64) -> Self {
        Self { grace, cap, last_push: now, quiet_since: Some(now) }
    }

    /// A push heard at `now`, whether or not it put a notice up.
    pub fn heard(&mut self, now: u64) {
        self.last_push = self.last_push.max(now);
    }

    /// Whether to leave at `now`, `notices_up` saying whether any notice of
    /// this process is on screen.
    pub fn leaves(&mut self, now: u64, notices_up: bool) -> bool {
        let since_push = now.saturating_sub(self.last_push);
        if notices_up {
            self.quiet_since = None;
            return since_push >= self.cap;
        }
        let quiet = *self.quiet_since.get_or_insert(now);
        now.saturating_sub(quiet) >= self.grace && since_push >= self.grace
    }

    /// How long from `now` until `leaves` can next say yes when nothing
    /// happens meanwhile (no push, no notice up or gone), as asked right
    /// after `leaves(now, notices_up)`; at least 1, at most `MAX_SLEEP_MS`.
    /// The push start sleeps that long unless woken (app.rs `linger`).
    pub fn wait(&self, now: u64, notices_up: bool) -> u64 {
        let at = if notices_up {
            self.last_push.saturating_add(self.cap)
        } else {
            let quiet = self.quiet_since.unwrap_or(now);
            quiet.saturating_add(self.grace).max(self.last_push.saturating_add(self.grace))
        };
        at.saturating_sub(now).clamp(1, MAX_SLEEP_MS)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_push_that_put_nothing_up_leaves_after_the_grace() {
        let mut l = Linger::new(1_000, GRACE_MS, IDLE_CAP_MS);
        assert!(!l.leaves(1_000, false));
        assert!(!l.leaves(1_000 + GRACE_MS - 1, false));
        assert!(l.leaves(1_000 + GRACE_MS, false));
    }

    #[test]
    fn stays_while_a_notice_is_up() {
        let mut l = Linger::new(0, GRACE_MS, IDLE_CAP_MS);
        for t in [0, GRACE_MS, 10 * GRACE_MS, IDLE_CAP_MS - 1] {
            assert!(!l.leaves(t, true), "at {t}");
        }
    }

    #[test]
    fn the_grace_counts_from_the_last_notice_going() {
        let mut l = Linger::new(0, 100, 10_000);
        assert!(!l.leaves(50, true));
        assert!(!l.leaves(500, true));
        // Gone at 600: not before 700.
        assert!(!l.leaves(600, false));
        assert!(!l.leaves(699, false));
        assert!(l.leaves(700, false));
    }

    #[test]
    fn a_push_meanwhile_holds_it_up() {
        let mut l = Linger::new(0, 100, 10_000);
        assert!(!l.leaves(10, false));
        l.heard(90);
        assert!(!l.leaves(150, false), "the grace counts from the push too");
        assert!(l.leaves(190, false));
        // An older stamp never moves the clock back.
        l.heard(5);
        assert!(l.leaves(191, false));
    }

    #[test]
    fn a_notice_up_and_no_push_for_the_cap_leaves() {
        let mut l = Linger::new(0, 100, 1_000);
        assert!(!l.leaves(999, true));
        assert!(l.leaves(1_000, true));
        l.heard(1_500);
        assert!(!l.leaves(2_000, true));
        assert!(l.leaves(2_500, true));
    }

    #[test]
    fn it_sleeps_until_the_next_deadline_only() {
        let mut l = Linger::new(0, 100, 1_000);
        assert!(!l.leaves(10, false));
        assert_eq!(l.wait(10, false), 90, "the grace from the start");
        assert!(l.leaves(10 + l.wait(10, false), false), "and it leaves then");
        let mut l = Linger::new(0, 100, 10 * MAX_SLEEP_MS);
        assert!(!l.leaves(5, true));
        assert_eq!(l.wait(5, true), MAX_SLEEP_MS, "a notice up: the cap, in bounded sleeps");
        // The notice went at 50, a push came at 120: the later of the two graces.
        assert!(!l.leaves(50, false));
        l.heard(120);
        assert!(!l.leaves(130, false));
        assert_eq!(l.wait(130, false), 90);
        assert!(!l.leaves(219, false));
        assert!(l.leaves(220, false));
        // Past a deadline (a late wakeup): the next look at once.
        assert_eq!(l.wait(10_000, false), 1);
    }

    #[test]
    fn the_numbers() {
        assert_eq!(GRACE_MS, 30_000);
        assert_eq!(IDLE_CAP_MS, 28_800_000);
        assert!(MAX_SLEEP_MS < IDLE_CAP_MS);
    }
}
