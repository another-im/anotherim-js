//! The messages lock with the device (the user, 2026-10-25: "cold start -
//! fingerprint", then "When the app starts - its required. When the phone
//! locks - I guess it's required too"; for the desktop "macOS - ... maybe
//! they have API to do it cheap", "yes, add Windows Hello too").
//!
//! The store's main tier -- every account's messages -- opens with K2, which
//! the platform releases only to the person: Touch ID or the password on a
//! Mac, Windows Hello on Windows (presence_keyring.rs). When the session
//! locks, the shell asks libtacky to close that tier again (`storage
//! close_main`): its stores shut, K2 dropped, the accounts kept connected in
//! the call tier so calls still ring, and what arrives meanwhile kept sealed
//! for the main tier. The page reloads on libtacky's `storage <Locked>
//! -reason main` and its storage gate asks for K2 at the next show
//! (ui/src/state/device-lock.ts); the `device-locked` event arms that prompt
//! again where the tier was closed already. When the session unlocks, a
//! close libtacky was still holding back (a call or a transfer under way)
//! is called off: the person is back.
//!
//! The page hears the unlock too (`device-unlocked`), and can ask whether
//! the screen is locked right now (`device_screen_locked`, the shell's
//! memory of the last word it heard): the user, 2026-10-27, trying 0.7.10,
//! "in both android and macos the prompt to use touch id or fingerprint
//! should come automatically", the Unlock button met with no prompt "Mac:
//! after screen lock". The page reloaded into its gate while the screen was
//! still locked, WebKit called the window in sight, and Touch ID was asked
//! for behind the lock screen, where it failed and used up the gate's one
//! prompt. The gate now holds its prompt while the screen is locked and
//! puts it up by itself at the unlock.
//!
//! Linux hears nothing: its K2 is a keyring entry that needs nobody, so
//! there is nothing to drop that the next show would not hand back
//! unasked; the messages open at start and stay open. Android's half is
//! DeviceLock.kt.
//!
//! What the platforms say, and what the shell sends for it, as plain `std`
//! (`make test-shell`); the hooks themselves are device_lock_watch.rs.

/// What the platform said.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Change {
    Locked,
    Unlocked,
}

/// `WM_WTSSESSION_CHANGE`: Windows' word on the session, to a window that
/// asked for it with `WTSRegisterSessionNotification`.
pub const WM_WTSSESSION_CHANGE: u32 = 0x02B1;
/// Its `wParam` when the session locks (Win+L, the screen saver's lock, a
/// lid closed under a policy that locks).
pub const WTS_SESSION_LOCK: usize = 0x7;
/// Its `wParam` when the session is unlocked again.
pub const WTS_SESSION_UNLOCK: usize = 0x8;

/// A window message, as a change: only the session's lock and unlock.
pub fn from_wts(msg: u32, wparam: usize) -> Option<Change> {
    if msg != WM_WTSSESSION_CHANGE {
        return None;
    }
    match wparam {
        WTS_SESSION_LOCK => Some(Change::Locked),
        WTS_SESSION_UNLOCK => Some(Change::Unlocked),
        _ => None,
    }
}

/// The distributed notification macOS posts as the screen locks (the lock
/// screen, the screen saver's or the lid's when a password is asked).
pub const MAC_LOCKED: &str = "com.apple.screenIsLocked";
/// And as it is unlocked.
pub const MAC_UNLOCKED: &str = "com.apple.screenIsUnlocked";

/// A distributed notification's name, as a change.
pub fn from_mac(name: &str) -> Option<Change> {
    match name {
        MAC_LOCKED => Some(Change::Locked),
        MAC_UNLOCKED => Some(Change::Unlocked),
        _ => None,
    }
}

/// The request the shell sends libtacky for a change: `(module, method,
/// args)`. A lock closes the main tier (at once, or as soon as no call
/// or transfer needs it); an unlock calls off a close still held back.
pub fn request(change: Change) -> (&'static str, &'static str, &'static str) {
    match change {
        Change::Locked => ("storage", "close_main", "{}"),
        Change::Unlocked => ("storage", "close_main", "{\"cancel\":true}"),
    }
}

/// The event every page window hears when the device locked.
pub const PAGE_EVENT: &str = "device-locked";
/// And when it is unlocked again: the storage gate's prompt comes then.
pub const PAGE_UNLOCK_EVENT: &str = "device-unlocked";

/// The page event for a change.
pub fn page_event(change: Change) -> &'static str {
    match change {
        Change::Locked => PAGE_EVENT,
        Change::Unlocked => PAGE_UNLOCK_EVENT,
    }
}

/// The last word heard: whether the screen is locked now. False until a
/// lock is heard (the app is started by someone at an unlocked screen).
static SCREEN_LOCKED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// Remember a change, for [screen_locked].
pub fn note(change: Change) {
    SCREEN_LOCKED.store(change == Change::Locked, std::sync::atomic::Ordering::SeqCst);
}

/// Whether the screen is locked, as last heard: what a page reloaded under
/// the lock screen asks before it prompts, since the unlock's event may
/// have gone out before it listened.
pub fn screen_locked() -> bool {
    SCREEN_LOCKED.load(std::sync::atomic::Ordering::SeqCst)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn windows_session_lock_and_unlock_are_the_only_changes() {
        assert_eq!(from_wts(WM_WTSSESSION_CHANGE, WTS_SESSION_LOCK), Some(Change::Locked));
        assert_eq!(from_wts(WM_WTSSESSION_CHANGE, WTS_SESSION_UNLOCK), Some(Change::Unlocked));
        // Console connect/disconnect, remote sessions, logon: not a lock.
        for other in [0x1usize, 0x2, 0x3, 0x4, 0x5, 0x6, 0x9] {
            assert_eq!(from_wts(WM_WTSSESSION_CHANGE, other), None);
        }
        // Another message with the same wParam is nothing.
        assert_eq!(from_wts(0x0010, WTS_SESSION_LOCK), None);
    }

    #[test]
    fn the_mac_screen_lock_notifications_are_the_changes() {
        assert_eq!(from_mac("com.apple.screenIsLocked"), Some(Change::Locked));
        assert_eq!(from_mac("com.apple.screenIsUnlocked"), Some(Change::Unlocked));
        assert_eq!(from_mac("com.apple.screensaver.didstart"), None);
        assert_eq!(from_mac(""), None);
    }

    #[test]
    fn a_lock_closes_the_main_tier_and_an_unlock_calls_a_held_close_off() {
        assert_eq!(request(Change::Locked), ("storage", "close_main", "{}"));
        let (module, method, args) = request(Change::Unlocked);
        assert_eq!((module, method), ("storage", "close_main"));
        assert_eq!(args, r#"{"cancel":true}"#);
    }

    #[test]
    fn the_page_hears_both_and_the_shell_remembers_the_last() {
        assert_eq!(page_event(Change::Locked), "device-locked");
        assert_eq!(page_event(Change::Unlocked), "device-unlocked");
        assert!(!screen_locked(), "unlocked until a lock is heard");
        note(Change::Locked);
        assert!(screen_locked());
        note(Change::Locked);
        assert!(screen_locked());
        note(Change::Unlocked);
        assert!(!screen_locked());
    }
}
