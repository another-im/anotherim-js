//! The messages lock with the device (the user, 2026-10-25: "cold start -
//! fingerprint", then "When the app starts - its required. When the phone
//! locks - I guess it's required too"; for the desktop "macOS - ... maybe
//! they have API to do it cheap", "yes, add Windows Hello too").
//!
//! The store's main tier -- every account's messages -- opens with K2, which
//! the platform releases only to the person: Touch ID or the password on a
//! Mac, Windows Hello on Windows (presence_keyring.rs). When Windows'
//! session locks, or the Mac goes to sleep, the shell asks libtacky to
//! close that tier again (`storage close_main`): its stores shut, K2 dropped, the accounts kept connected in
//! the call tier so calls still ring, and what arrives meanwhile kept sealed
//! for the main tier. The page reloads on libtacky's `storage <Locked>
//! -reason main` and its storage gate asks for K2 at the next show
//! (ui/src/state/device-lock.ts); the `device-locked` event arms that prompt
//! again where the tier was closed already. When the session unlocks (on
//! the Mac: the screen unlocked after the wake), a close libtacky was
//! still holding back (a call or a transfer under way) is called off: the
//! person is back.
//!
//! On the Mac only the system's sleep closes the tier, not the screen's
//! lock (the user, 2026-10-27: "macos build locking too by timeout.. it
//! should ask only after first launch and after suspend resume"): the lock
//! screen, the screen saver, the display's sleep and the idle timeout that
//! brings them only hold the gate's prompt while they last
//! (`device-screen-off`, [MacLock]). Touch ID is asked at the app's start
//! and after a sleep, nowhere else.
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
/// screen, the screen saver's or the display's sleep when a password is
/// asked, or none at all where none is).
pub const MAC_LOCKED: &str = "com.apple.screenIsLocked";
/// And as it is unlocked.
pub const MAC_UNLOCKED: &str = "com.apple.screenIsUnlocked";
/// What `NSWorkspace`'s own centre posts as the Mac goes to sleep (the
/// system's, not the display's: the lid closed, the Apple menu's Sleep,
/// the energy settings' idle sleep), the value of
/// `NSWorkspaceWillSleepNotification`.
pub const MAC_WILL_SLEEP: &str = "NSWorkspaceWillSleepNotification";
/// And as it wakes (`NSWorkspaceDidWakeNotification`).
pub const MAC_DID_WAKE: &str = "NSWorkspaceDidWakeNotification";

/// What the Mac said. Only its sleep closes the messages (the user,
/// 2026-10-27: "macos build locking too by timeout.. it should ask only
/// after first launch and after suspend resume"): the screen's lock -- the
/// lock screen, the screen saver, the display's sleep, an idle timeout --
/// only holds the gate's prompt, which would fail behind it, until the
/// screen is unlocked.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum MacEvent {
    ScreenLocked,
    ScreenUnlocked,
    WillSleep,
    DidWake,
}

/// A notification's name, as what the Mac said: the distributed centre's
/// screen lock and unlock, the workspace centre's sleep and wake.
pub fn from_mac(name: &str) -> Option<MacEvent> {
    match name {
        MAC_LOCKED => Some(MacEvent::ScreenLocked),
        MAC_UNLOCKED => Some(MacEvent::ScreenUnlocked),
        MAC_WILL_SLEEP => Some(MacEvent::WillSleep),
        MAC_DID_WAKE => Some(MacEvent::DidWake),
        _ => None,
    }
}

/// How long after the wake the shell waits for the screen's lock to be
/// said before it takes the person to be back at an unlocked screen. A
/// password asked "after 5 minutes" locks the screen at the wake, and its
/// notification may come a moment after `NSWorkspaceDidWakeNotification`;
/// a prompt put up before it would fail behind the lock screen.
pub const WAKE_SETTLE_MS: u64 = 2000;

/// What the shell does for what the Mac said, in order.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Step {
    /// Tell every page window this event.
    Page(&'static str),
    /// Send libtacky this `(module, method, args)`.
    Ask(&'static str, &'static str, &'static str),
    /// Call [MacLock::settled] with this number after [WAKE_SETTLE_MS].
    Settle(u64),
}

/// The Mac's lock as the shell keeps it. The sleep closes the main tier
/// (`storage close_main`, held back by libtacky while a call or a transfer
/// is under way) and tells the pages `device-locked`, which arms the
/// gate's prompt and holds it; the wake, once the screen is unlocked (or
/// [WAKE_SETTLE_MS] after it where no lock was said), tells them
/// `device-unlocked`, at which the prompt comes, and calls off a close
/// libtacky was still holding back. The screen's lock alone tells them
/// `device-screen-off` (the prompt held, nothing closed) and its unlock
/// `device-unlocked`.
#[derive(Debug)]
pub struct MacLock {
    /// The screen is locked, as last said.
    screen: bool,
    /// Asleep, or woken and not yet settled.
    asleep: bool,
    /// A sleep's close was asked and not yet called off.
    closed: bool,
    /// The sleeps heard: a settle from before the last sleep is stale.
    sleeps: u64,
}

impl Default for MacLock {
    fn default() -> Self {
        Self::new()
    }
}

impl MacLock {
    /// Awake, the screen unlocked (the app is started by someone at it).
    pub const fn new() -> Self {
        Self { screen: false, asleep: false, closed: false, sleeps: 0 }
    }

    /// What to do for what the Mac said.
    pub fn heard(&mut self, event: MacEvent) -> Vec<Step> {
        match event {
            MacEvent::ScreenLocked => {
                self.screen = true;
                vec![Step::Page(PAGE_SCREEN_OFF_EVENT)]
            }
            MacEvent::ScreenUnlocked => {
                self.screen = false;
                // Woken and not settled: the settle tells the pages.
                if self.asleep { Vec::new() } else { self.back() }
            }
            MacEvent::WillSleep => {
                self.asleep = true;
                self.closed = true;
                self.sleeps += 1;
                let (module, method, args) = request(Change::Locked);
                vec![Step::Page(PAGE_EVENT), Step::Ask(module, method, args)]
            }
            MacEvent::DidWake => {
                if self.asleep { vec![Step::Settle(self.sleeps)] } else { Vec::new() }
            }
        }
    }

    /// The wake's wait is over ([Step::Settle] with `sleeps`): the person
    /// is back where the screen is not locked; else the unlock says it.
    pub fn settled(&mut self, sleeps: u64) -> Vec<Step> {
        if !self.asleep || sleeps != self.sleeps {
            return Vec::new();
        }
        self.asleep = false;
        if self.screen { Vec::new() } else { self.back() }
    }

    /// The person is at the unlocked screen: the pages told (the prompt
    /// held comes now), and a sleep's close still held back called off.
    fn back(&mut self) -> Vec<Step> {
        let mut steps = vec![Step::Page(PAGE_UNLOCK_EVENT)];
        if std::mem::take(&mut self.closed) {
            let (module, method, args) = request(Change::Unlocked);
            steps.push(Step::Ask(module, method, args));
        }
        steps
    }

    /// Whether a page's prompt is to wait: the screen locked, or the Mac
    /// asleep or just woken.
    pub fn held(&self) -> bool {
        self.screen || self.asleep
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
/// The Mac's screen locked with nothing closed: the gate's prompt, if it
/// is up, waits for `device-unlocked`.
pub const PAGE_SCREEN_OFF_EVENT: &str = "device-screen-off";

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
    note_held(change == Change::Locked);
}

/// Remember whether a page's prompt is to wait (the Mac's [MacLock::held]).
pub fn note_held(held: bool) {
    SCREEN_LOCKED.store(held, std::sync::atomic::Ordering::SeqCst);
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
    fn the_mac_notifications_are_its_screen_and_its_sleep() {
        assert_eq!(from_mac("com.apple.screenIsLocked"), Some(MacEvent::ScreenLocked));
        assert_eq!(from_mac("com.apple.screenIsUnlocked"), Some(MacEvent::ScreenUnlocked));
        assert_eq!(from_mac("NSWorkspaceWillSleepNotification"), Some(MacEvent::WillSleep));
        assert_eq!(from_mac("NSWorkspaceDidWakeNotification"), Some(MacEvent::DidWake));
        // The display's sleep and the screen saver are not the Mac's.
        assert_eq!(from_mac("NSWorkspaceScreensDidSleepNotification"), None);
        assert_eq!(from_mac("com.apple.screensaver.didstart"), None);
        assert_eq!(from_mac(""), None);
    }

    const CLOSE: Step = Step::Ask("storage", "close_main", "{}");
    const CANCEL: Step = Step::Ask("storage", "close_main", "{\"cancel\":true}");

    #[test]
    fn the_mac_screen_lock_closes_nothing_and_only_holds_the_prompt() {
        // The user, 2026-10-27: "macos build locking too by timeout".
        let mut mac = MacLock::default();
        assert_eq!(mac.heard(MacEvent::ScreenLocked), vec![Step::Page("device-screen-off")]);
        assert!(mac.held(), "a prompt behind the lock screen would fail");
        assert_eq!(mac.heard(MacEvent::ScreenUnlocked), vec![Step::Page("device-unlocked")], "no close to call off");
        assert!(!mac.held());
    }

    #[test]
    fn the_mac_sleep_closes_the_tier_and_the_unlock_after_the_wake_brings_the_prompt() {
        let mut mac = MacLock::default();
        // The lid closed with a password asked: the screen locks, then the Mac sleeps.
        mac.heard(MacEvent::ScreenLocked);
        assert_eq!(mac.heard(MacEvent::WillSleep), vec![Step::Page("device-locked"), CLOSE]);
        assert!(mac.held());
        assert_eq!(mac.heard(MacEvent::DidWake), vec![Step::Settle(1)]);
        // The wait ends with the screen still locked: still held.
        assert_eq!(mac.settled(1), vec![]);
        assert!(mac.held());
        // The password typed: the prompt comes, a close held back for a call is called off.
        assert_eq!(mac.heard(MacEvent::ScreenUnlocked), vec![Step::Page("device-unlocked"), CANCEL]);
        assert!(!mac.held());
        // Later screen locks call nothing off.
        mac.heard(MacEvent::ScreenLocked);
        assert_eq!(mac.heard(MacEvent::ScreenUnlocked), vec![Step::Page("device-unlocked")]);
    }

    #[test]
    fn a_wake_with_no_password_brings_the_prompt_once_its_wait_is_over() {
        let mut mac = MacLock::default();
        mac.heard(MacEvent::WillSleep);
        assert_eq!(mac.heard(MacEvent::DidWake), vec![Step::Settle(1)]);
        assert!(mac.held(), "the screen's lock may still be said");
        assert_eq!(mac.settled(1), vec![Step::Page("device-unlocked"), CANCEL]);
        assert!(!mac.held());
        assert_eq!(mac.settled(1), vec![], "once");
    }

    #[test]
    fn a_lock_said_just_after_the_wake_holds_the_prompt_to_the_unlock() {
        let mut mac = MacLock::default();
        mac.heard(MacEvent::WillSleep);
        mac.heard(MacEvent::DidWake);
        mac.heard(MacEvent::ScreenLocked);
        assert_eq!(mac.settled(1), vec![]);
        assert_eq!(mac.heard(MacEvent::ScreenUnlocked), vec![Step::Page("device-unlocked"), CANCEL]);
        // An unlock inside the wait leaves the telling to the settle.
        mac.heard(MacEvent::WillSleep);
        mac.heard(MacEvent::DidWake);
        mac.heard(MacEvent::ScreenLocked);
        assert_eq!(mac.heard(MacEvent::ScreenUnlocked), vec![]);
        assert_eq!(mac.settled(2), vec![Step::Page("device-unlocked"), CANCEL]);
    }

    #[test]
    fn a_settle_from_before_the_next_sleep_is_stale() {
        let mut mac = MacLock::default();
        mac.heard(MacEvent::WillSleep);
        mac.heard(MacEvent::DidWake);
        // Back to sleep inside the wait.
        mac.heard(MacEvent::WillSleep);
        assert_eq!(mac.settled(1), vec![]);
        assert!(mac.held());
        assert_eq!(mac.heard(MacEvent::DidWake), vec![Step::Settle(2)]);
        assert_eq!(mac.settled(2), vec![Step::Page("device-unlocked"), CANCEL]);
        // A wake with no sleep heard is nothing.
        assert_eq!(mac.heard(MacEvent::DidWake), vec![]);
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
