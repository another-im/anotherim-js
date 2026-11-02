//! When the desktop is kept from idling and suspending during calls
//! (inhibit.rs): from the first call window to the last one gone, one
//! inhibition however many calls overlap. Plain `std`, so `make test-shell`
//! compiles this file alone.

/// The XDG Inhibit portal's flags: 4 suspend, 8 idle (the screen blanking,
/// locking, and on battery the idle suspend). Logout and user switch (1, 2)
/// are left alone: those the user asks for.
pub const PORTAL_FLAGS: u32 = 4 | 8;

/// What the inhibitor does on hearing how many call windows there are.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Step {
    /// Ask for an inhibition: the first call.
    Take,
    /// End the one held: the last call is gone.
    Release,
    /// Nothing to change.
    Keep,
}

/// The step for `calls` call windows when an inhibition is `held` or not.
pub fn step(held: bool, calls: usize) -> Step {
    match (held, calls) {
        (false, n) if n > 0 => Step::Take,
        (true, 0) => Step::Release,
        _ => Step::Keep,
    }
}

/// Which way an inhibition was taken, and what ends it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Held {
    /// org.freedesktop.portal.Inhibit: the request object to Close.
    Portal(String),
    /// org.freedesktop.ScreenSaver.Inhibit (no portal): the cookie to UnInhibit.
    ScreenSaver(u32),
}

/// The portal's `handle_token` for the `n`th inhibition: letters, digits
/// and underscores, as the portal wants.
pub fn handle_token(n: u64) -> String {
    format!("anotherim_call_{n}")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn one_inhibition_from_the_first_call_to_the_last() {
        assert_eq!(step(false, 0), Step::Keep, "no call, nothing held");
        assert_eq!(step(false, 1), Step::Take, "the first call window");
        assert_eq!(step(true, 2), Step::Keep, "a second call overlaps: still the one");
        assert_eq!(step(true, 1), Step::Keep, "one of two gone");
        assert_eq!(step(true, 0), Step::Release, "the last one gone");
        assert_eq!(step(false, 3), Step::Take, "a take that failed is tried again on the next change");
    }

    #[test]
    fn idle_and_suspend_but_not_logout() {
        assert_eq!(PORTAL_FLAGS & 8, 8, "idle");
        assert_eq!(PORTAL_FLAGS & 4, 4, "suspend");
        assert_eq!(PORTAL_FLAGS & 3, 0, "logout and user switch are the user's");
    }

    #[test]
    fn the_token_is_what_the_portal_takes() {
        let t = handle_token(42);
        assert_eq!(t, "anotherim_call_42");
        assert!(t.chars().all(|c| c.is_ascii_alphanumeric() || c == '_'));
    }
}
