//! When a D-Bus connection that ended is opened again (bus.rs), apart from
//! D-Bus so `make test-shell` compiles it alone.

use std::time::Duration;

/// The first wait before a connection that ended is tried again: a bus
/// restarted by the system listens again within moments.
pub const FIRST_WAIT: Duration = Duration::from_millis(250);

/// The longest wait between two tries: with no bus at all, one refused
/// `connect` a minute.
pub const LONGEST_WAIT: Duration = Duration::from_secs(60);

/// A connection that lasted this long was a good one: the next end starts
/// from `FIRST_WAIT` again. One that ends sooner goes on from where the
/// waits were, so a bus that drops every connection is no busy loop either.
pub const STEADY: Duration = Duration::from_secs(60);

/// The waits between tries, doubled each time up to `LONGEST_WAIT`.
#[derive(Debug)]
pub struct Backoff {
    next: Duration,
}

impl Backoff {
    pub const fn new() -> Self {
        Backoff { next: FIRST_WAIT }
    }

    /// A connection ended after `lived`.
    pub fn ended(&mut self, lived: Duration) {
        if lived >= STEADY {
            self.next = FIRST_WAIT;
        }
    }

    /// How long to wait before the next try.
    pub fn wait(&mut self) -> Duration {
        let now = self.next;
        self.next = (now * 2).min(LONGEST_WAIT);
        now
    }
}

/// What a connection is to one who had the one before it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Place {
    /// There was none before.
    First,
    /// Opened again to the same bus: our unique name is new, everyone
    /// else's is as it was.
    SameBus,
    /// The bus itself is another (it was restarted): every unique name
    /// counts from the start again and may be anyone's.
    NewBus,
}

/// `had`: the number of the bus one was last connected to (0 for none yet),
/// `now` the one connected to.
pub fn place(had: u64, now: u64) -> Place {
    match had {
        0 => Place::First,
        h if h == now => Place::SameBus,
        _ => Place::NewBus,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_waits_grow_to_a_minute_and_stay_there() {
        let mut b = Backoff::new();
        let waits: Vec<u128> = (0..12).map(|_| b.wait().as_millis()).collect();
        assert_eq!(waits, [250, 500, 1000, 2000, 4000, 8000, 16000, 32000, 60000, 60000, 60000, 60000]);
    }

    #[test]
    fn only_a_connection_that_lasted_starts_them_again() {
        let mut b = Backoff::new();
        for _ in 0..4 {
            b.wait();
        }
        // a bus that drops every connection at once: no busy loop
        b.ended(Duration::from_millis(3));
        assert_eq!(b.wait(), Duration::from_secs(4));
        b.ended(STEADY);
        assert_eq!(b.wait(), FIRST_WAIT);
    }

    #[test]
    fn a_restarted_bus_is_told_from_one_that_only_dropped_us() {
        assert_eq!(place(0, 1), Place::First);
        assert_eq!(place(1, 1), Place::SameBus);
        assert_eq!(place(1, 2), Place::NewBus);
        assert_eq!(place(1, 3), Place::NewBus, "one missed in between");
    }
}
