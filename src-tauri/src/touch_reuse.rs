//! Touch ID reuse after the Mac's own unlock (macos-3, ruling R3 of
//! 2026-11-02): the plain-std half of presence_keyring.rs's macOS reads.
//!
//! The messages close at every sleep (device_lock.rs) and stay that way: K2
//! never outlives a sleep. What changed is the second prompt. After a short
//! idle sleep on a MacBook the person unlocks the Mac with Touch ID and the
//! app then asked for Touch ID again. A `LAContext` whose
//! `touchIDAuthenticationAllowableReuseDuration` is set succeeds by itself
//! when the Mac was unlocked with Touch ID within that many seconds, so the
//! read first evaluates such a context without any interaction allowed:
//!
//! - it succeeds: the Mac's own unlock was a Touch ID within [REUSE_SECS],
//!   and the context is handed to the keychain (`kSecUseAuthenticationContext`)
//!   for the enclave key, the ACL'd item, or instead of the plain entry's
//!   LocalAuthentication prompt, so the messages open with no second sheet;
//! - it is refused because it would need the person (LAErrorNotInteractive,
//!   the unlock was longer ago or by password) or for any other reason:
//!   the read goes on as before and the system's sheet asks.
//!
//! The window is the system's to measure, ours only to set: never longer
//! than [REUSE_SECS], never longer than the system's own maximum, and no
//! setting (R3). lock.log says which way each read went ([log_line]).

/// The reuse window: how long after the Mac's own Touch ID unlock that
/// unlock opens the messages too.
pub const REUSE_SECS: f64 = 30.0;

/// `LATouchIDAuthenticationMaximumAllowableReuseDuration`: the most the
/// system accepts (5 min). A larger value is cut to it by the system; ours
/// is far below anyway.
pub const SYSTEM_MAX_SECS: f64 = 300.0;

/// LAError codes the silent evaluation can answer.
pub const LA_NOT_INTERACTIVE: isize = -1004;
pub const LA_BIOMETRY_NOT_AVAILABLE: isize = -6;
pub const LA_BIOMETRY_NOT_ENROLLED: isize = -7;
pub const LA_BIOMETRY_LOCKOUT: isize = -8;

/// The duration set on the context: [REUSE_SECS], within the system's
/// maximum, never negative.
pub fn reuse_window() -> f64 {
    REUSE_SECS.clamp(0.0, SYSTEM_MAX_SECS)
}

/// What the silent evaluation came to.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Silent {
    /// The Mac's own Touch ID unlock, within the window: no prompt.
    Taken,
    /// The unlock was not a recent Touch ID (or not by Touch ID at all):
    /// the system's sheet asks, as before.
    NotRecent,
    /// No Touch ID here (none, none enrolled, locked out): the sheet asks.
    NoTouchId,
    /// Anything else, said in lock.log: the sheet asks.
    Other(isize),
}

/// The evaluation's answer: success, else LAError's code.
pub fn classify(ok: bool, code: Option<isize>) -> Silent {
    if ok {
        return Silent::Taken;
    }
    match code {
        Some(LA_NOT_INTERACTIVE) | None => Silent::NotRecent,
        Some(LA_BIOMETRY_NOT_AVAILABLE | LA_BIOMETRY_NOT_ENROLLED | LA_BIOMETRY_LOCKOUT) => Silent::NoTouchId,
        Some(c) => Silent::Other(c),
    }
}

/// Whether the read hands the evaluated context on (and skips its own prompt).
pub fn reuses(s: &Silent) -> bool {
    *s == Silent::Taken
}

/// The lock.log line for a read's silent evaluation. Never a key: what was
/// decided, and the window.
pub fn log_line(s: &Silent) -> String {
    let secs = reuse_window() as u32;
    match s {
        Silent::Taken => format!("presence key read: reused the Mac's own Touch ID unlock (within {secs} s), no prompt"),
        Silent::NotRecent => format!("presence key read: no Touch ID unlock within {secs} s to reuse, asking"),
        Silent::NoTouchId => "presence key read: no Touch ID to reuse, asking".to_owned(),
        Silent::Other(c) => format!("presence key read: Touch ID reuse refused (LAError {c}), asking"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_window_is_thirty_seconds_and_never_more_than_the_system_allows() {
        assert_eq!(reuse_window(), 30.0);
        assert!(reuse_window() <= SYSTEM_MAX_SECS);
        assert!(REUSE_SECS <= 30.0, "R3: never longer than 30 s");
    }

    #[test]
    fn only_a_success_is_reused() {
        assert!(reuses(&classify(true, None)));
        assert!(!reuses(&classify(false, Some(LA_NOT_INTERACTIVE))));
        assert!(!reuses(&classify(false, Some(-2))));
        assert!(!reuses(&classify(false, None)));
    }

    #[test]
    fn refusals_are_told_apart() {
        assert_eq!(classify(false, Some(LA_NOT_INTERACTIVE)), Silent::NotRecent);
        assert_eq!(classify(false, None), Silent::NotRecent);
        assert_eq!(classify(false, Some(LA_BIOMETRY_NOT_AVAILABLE)), Silent::NoTouchId);
        assert_eq!(classify(false, Some(LA_BIOMETRY_NOT_ENROLLED)), Silent::NoTouchId);
        assert_eq!(classify(false, Some(LA_BIOMETRY_LOCKOUT)), Silent::NoTouchId);
        assert_eq!(classify(false, Some(-1)), Silent::Other(-1));
    }

    #[test]
    fn the_log_says_which_way_and_the_window() {
        assert_eq!(log_line(&Silent::Taken), "presence key read: reused the Mac's own Touch ID unlock (within 30 s), no prompt");
        assert!(log_line(&Silent::NotRecent).contains("within 30 s"));
        assert!(log_line(&Silent::Other(-9)).contains("LAError -9"));
        assert!(!log_line(&Silent::NoTouchId).is_empty());
    }
}
