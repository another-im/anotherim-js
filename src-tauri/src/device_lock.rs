//! The messages lock with the device (the user, 2026-10-25: "cold start -
//! fingerprint", then "When the app starts - its required. When the phone
//! locks - I guess it's required too"; for the desktop "macOS - ... maybe
//! they have API to do it cheap", "yes, add Windows Hello too").
//!
//! The store's main tier -- every account's messages -- opens with K2, which
//! the platform releases only to the person: Touch ID or the password on a
//! Mac, Windows Hello on Windows (presence_keyring.rs). When the computer
//! goes to sleep, the shell asks libtacky to close that tier again
//! (`storage close_main`): its stores shut, K2 dropped, the accounts kept connected in
//! the call tier so calls still ring, and what arrives meanwhile kept sealed
//! for the main tier. The page reloads on libtacky's `storage <Locked>
//! -reason main` and its storage gate asks for K2 at the next show
//! (ui/src/state/device-lock.ts); the `device-locked` event arms that prompt
//! again where the tier was closed already. When the person is back after
//! the wake (the screen unlocked), a close libtacky was still holding back
//! (a call or a transfer under way) is called off. The wake itself tells
//! libtacky `conn network_changed`, once per sleep: the sleep killed the
//! sessions' sockets, and where the adapter kept its address the page's
//! engine says nothing, so they would otherwise wait out their ping
//! before redialling (Android's NetworkState.kt says the same word).
//!
//! Only the system's sleep closes the tier, not the screen's or the
//! session's lock (the user, 2026-10-27: "macos build locking too by
//! timeout.. it should ask only after first launch and after suspend
//! resume", then "windows hello follows same rules as mac"): the lock
//! screen, Win+L, the screen saver, the display's sleep and the idle
//! timeout that brings them only hold the gate's prompt while they last
//! (`device-screen-off`, [SleepLock]). Touch ID and Windows Hello are asked
//! at the app's start and after a sleep, nowhere else.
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

/// A close of the main tier, or its cancel ([request]).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Change {
    Locked,
    Unlocked,
}

/// What the platform said: the screen's (the session's) lock and unlock,
/// the system's sleep and wake.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Event {
    ScreenLocked,
    ScreenUnlocked,
    WillSleep,
    DidWake,
}

/// `WM_WTSSESSION_CHANGE`: Windows' word on the session, to a window that
/// asked for it with `WTSRegisterSessionNotification`.
pub const WM_WTSSESSION_CHANGE: u32 = 0x02B1;
/// Its `wParam` when the session locks (Win+L, the screen saver's lock, a
/// lid closed under a policy that locks).
pub const WTS_SESSION_LOCK: usize = 0x7;
/// Its `wParam` when the session is unlocked again.
pub const WTS_SESSION_UNLOCK: usize = 0x8;
/// `WM_POWERBROADCAST`: the system's sleep and wake, to every top-level
/// window and to one registered with `RegisterSuspendResumeNotification`.
pub const WM_POWERBROADCAST: u32 = 0x0218;
/// Its `wParam` as the system suspends (sleep, hibernation; on a Modern
/// Standby machine, possibly late, once the standby goes deep).
pub const PBT_APMSUSPEND: usize = 0x4;
/// As it resumes for the person (a key, the lid), after the automatic one.
pub const PBT_APMRESUMESUSPEND: usize = 0x7;
/// As it resumes at all: always sent, before PBT_APMRESUMESUSPEND.
pub const PBT_APMRESUMEAUTOMATIC: usize = 0x12;

/// A window message, as what Windows said: the session's lock and unlock,
/// the system's suspend and resume.
pub fn from_win(msg: u32, wparam: usize) -> Option<Event> {
    match (msg, wparam) {
        (WM_WTSSESSION_CHANGE, WTS_SESSION_LOCK) => Some(Event::ScreenLocked),
        (WM_WTSSESSION_CHANGE, WTS_SESSION_UNLOCK) => Some(Event::ScreenUnlocked),
        (WM_POWERBROADCAST, PBT_APMSUSPEND) => Some(Event::WillSleep),
        (WM_POWERBROADCAST, PBT_APMRESUMEAUTOMATIC | PBT_APMRESUMESUSPEND) => Some(Event::DidWake),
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

/// A notification's name, as what the Mac said: the distributed centre's
/// screen lock and unlock, the workspace centre's sleep and wake.
pub fn from_mac(name: &str) -> Option<Event> {
    match name {
        MAC_LOCKED => Some(Event::ScreenLocked),
        MAC_UNLOCKED => Some(Event::ScreenUnlocked),
        MAC_WILL_SLEEP => Some(Event::WillSleep),
        MAC_DID_WAKE => Some(Event::DidWake),
        _ => None,
    }
}

/// How long after the wake the shell waits for the screen's lock to be
/// said before it takes the person to be back at an unlocked screen. A
/// password asked "after 5 minutes" locks the screen at the wake, and its
/// word may come a moment after the wake's; a prompt put up before it
/// would fail behind the lock screen.
pub const WAKE_SETTLE_MS: u64 = 2000;

/// How long the sleep's hook waits for libtacky's answer to its close
/// before it returns (macos-4): AppKit lets the Mac sleep as soon as the
/// `NSWorkspaceWillSleepNotification` observers return, and Windows gives
/// `PBT_APMSUSPEND` about two seconds, so a close only spawned could lose
/// the race and run after the wake, K2 and the open stores kept in memory
/// (and in a hibernation image) through the sleep. Bounded, so a wedged or
/// slow backend never holds the sleep: past it the close still runs, late.
pub const SLEEP_WAIT_MS: u64 = 2000;

/// How long the hook that heard `event` waits for libtacky's answers to
/// the asks it made: the sleep's [SLEEP_WAIT_MS], nothing for the others,
/// whose asks (a cancel, nothing at a lock) gain nothing from being waited
/// for on the UI thread.
pub fn wait_for(event: Event) -> Option<u64> {
    match event {
        Event::WillSleep => Some(SLEEP_WAIT_MS),
        Event::ScreenLocked | Event::ScreenUnlocked | Event::DidWake => None,
    }
}

/// Wait for every one of `answers` (a sender dropped counts as answered:
/// the thread is over) until `budget_ms` has passed in all. Answers how
/// many came in time and how long it waited, for the lock's log.
pub fn wait_answers(answers: Vec<std::sync::mpsc::Receiver<()>>, budget_ms: u64) -> (usize, u64) {
    let start = std::time::Instant::now();
    let deadline = start + std::time::Duration::from_millis(budget_ms);
    let mut answered = 0;
    for rx in answers {
        let left = deadline.saturating_duration_since(std::time::Instant::now());
        match rx.recv_timeout(left) {
            Ok(()) | Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => answered += 1,
            Err(std::sync::mpsc::RecvTimeoutError::Timeout) => {}
        }
    }
    (answered, start.elapsed().as_millis() as u64)
}

/// What the shell does for what the platform said, in order.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Step {
    /// Tell every page window this event.
    Page(&'static str),
    /// Send libtacky this `(module, method, args)`.
    Ask(&'static str, &'static str, &'static str),
    /// Call [SleepLock::settled] with this number after [WAKE_SETTLE_MS].
    Settle(u64),
}

/// The device's lock as the shell keeps it, the Mac's and Windows' alike.
/// The sleep closes the main tier (`storage close_main`, held back by
/// libtacky while a call or a transfer is under way) and tells the pages
/// `device-locked`, which arms the gate's prompt and holds it; the wake,
/// once the screen is unlocked (or [WAKE_SETTLE_MS] after it where no lock
/// was said), tells them `device-unlocked`, at which the prompt comes, and
/// calls off a close libtacky was still holding back. A wake with no sleep
/// heard before it (a Modern Standby machine that said its suspend late or
/// never) counts as both. The screen's lock alone tells them
/// `device-screen-off` (the prompt held, nothing closed) and its unlock
/// `device-unlocked`.
#[derive(Debug)]
pub struct SleepLock {
    /// The screen is locked, as last said.
    screen: bool,
    /// Asleep, or woken and not yet settled.
    asleep: bool,
    /// A sleep's close was asked and the person is not back yet.
    closed: bool,
    /// The sleeps heard: a settle from before the last sleep is stale.
    sleeps: u64,
    /// The last sleep's wake was heard: its network word went out.
    woken: bool,
}

impl Default for SleepLock {
    fn default() -> Self {
        Self::new()
    }
}

impl SleepLock {
    /// Awake, the screen unlocked (the app is started by someone at it).
    pub const fn new() -> Self {
        Self { screen: false, asleep: false, closed: false, sleeps: 0, woken: false }
    }

    /// What to do for what the platform said.
    pub fn heard(&mut self, event: Event) -> Vec<Step> {
        match event {
            Event::ScreenLocked => {
                self.screen = true;
                vec![Step::Page(PAGE_SCREEN_OFF_EVENT)]
            }
            Event::ScreenUnlocked => {
                self.screen = false;
                // Woken and not settled: the settle tells the pages.
                if self.asleep { Vec::new() } else { self.back() }
            }
            Event::WillSleep => self.sleep(),
            Event::DidWake => {
                // Windows says its resume twice (automatic, then the
                // person's): a wake while the last one waits is the same.
                if self.asleep || self.closed {
                    self.asleep = true;
                    let mut steps = self.wake();
                    steps.push(Step::Settle(self.sleeps));
                    return steps;
                }
                // Woken with no sleep heard: it slept all the same.
                let mut steps = self.sleep();
                steps.extend(self.wake());
                steps.push(Step::Settle(self.sleeps));
                steps
            }
        }
    }

    fn sleep(&mut self) -> Vec<Step> {
        self.asleep = true;
        self.closed = true;
        self.woken = false;
        self.sleeps += 1;
        let (module, method, args) = request(Change::Locked);
        vec![Step::Page(PAGE_EVENT), Step::Ask(module, method, args)]
    }

    /// The first wake after a sleep: libtacky told the network changed, so
    /// the sessions redial at once rather than wait out a socket the sleep
    /// killed (an adapter that kept its address makes the page's engine
    /// say nothing). Once: Windows' second resume is the same wake.
    fn wake(&mut self) -> Vec<Step> {
        if std::mem::replace(&mut self.woken, true) {
            return Vec::new();
        }
        let (module, method, args) = NETWORK_CHANGED;
        vec![Step::Ask(module, method, args)]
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

    /// Whether a page's prompt is to wait: the screen locked, or the
    /// computer asleep or just woken.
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

/// Whether the sleep has a main tier to close, by `storage info` (`status`
/// and `split`, each None where the answer had none or there was no
/// answer): not on a plaintext store or one that is not split, which
/// libtacky refuses `close_main` for ("storage is not split"), and whose
/// pages need no `device-locked` for a lock that closed nothing (the audit
/// of 2026-11-02, P2: a Mac with database encryption off logged the refusal
/// at every lid close). Unknown is closed, as before.
pub fn closes_main(status: Option<&str>, split: Option<bool>) -> bool {
    status != Some("plaintext") && split != Some(false)
}

/// What libtacky is asked at a wake: the network changed under its
/// sessions (the page's own word for an `online` event, ui/src/state/shell.ts).
pub const NETWORK_CHANGED: (&str, &str, &str) = ("conn", "network_changed", "{}");

/// The event every page window hears when the device locked.
pub const PAGE_EVENT: &str = "device-locked";
/// And when it is unlocked again: the storage gate's prompt comes then.
pub const PAGE_UNLOCK_EVENT: &str = "device-unlocked";
/// The screen locked with nothing closed: the gate's prompt, if it is
/// up, waits for `device-unlocked`.
pub const PAGE_SCREEN_OFF_EVENT: &str = "device-screen-off";

/// The last word heard: whether the screen is locked now. False until a
/// lock is heard (the app is started by someone at an unlocked screen).
static SCREEN_LOCKED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// Remember whether a page's prompt is to wait ([SleepLock::held]).
pub fn note_held(held: bool) {
    SCREEN_LOCKED.store(held, std::sync::atomic::Ordering::SeqCst);
}

/// Whether the screen is locked, as last heard: what a page reloaded under
/// the lock screen asks before it prompts, since the unlock's event may
/// have gone out before it listened.
pub fn screen_locked() -> bool {
    SCREEN_LOCKED.load(std::sync::atomic::Ordering::SeqCst)
}

/// logind's `PrepareForSleep(start)` on Linux, as what the shell sends
/// libtacky: on the wake (`start` false) `conn network_changed`, so a
/// stream that died while the machine slept is found and reconnected at
/// once rather than at the ping's timeout -- WebKit's `online` event does
/// that only where the network went down with the sleep, not on a wired
/// box, under systemd-networkd or after a short sleep. Nothing as it goes
/// to sleep: Linux keeps no lock on sleep (not asked of this shell).
pub fn linux_sleep_frame(start: bool) -> Option<(&'static str, &'static str)> {
    (!start).then_some(("conn", "network_changed"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_sleep_waits_for_its_close() {
        assert_eq!(wait_for(Event::WillSleep), Some(SLEEP_WAIT_MS));
        assert!(SLEEP_WAIT_MS <= 2000, "Windows gives the suspend about two seconds");
        for e in [Event::ScreenLocked, Event::ScreenUnlocked, Event::DidWake] {
            assert_eq!(wait_for(e), None);
        }
        // The sleep asks for the close: that is what is waited for.
        assert!(SleepLock::new().heard(Event::WillSleep).iter().any(|s| matches!(s, Step::Ask(_, "close_main", _))));
    }

    #[test]
    fn the_wait_ends_at_the_answers_or_the_budget() {
        use std::sync::mpsc::channel;
        // Answered, and a thread over without a word: no wait.
        let (tx1, rx1) = channel();
        let (tx2, rx2) = channel::<()>();
        tx1.send(()).unwrap();
        drop(tx2);
        let (n, ms) = wait_answers(vec![rx1, rx2], 2000);
        assert_eq!(n, 2);
        assert!(ms < 1000, "{ms}");
        // An answer a moment later is waited for.
        let (tx, rx) = channel();
        std::thread::spawn(move || {
            std::thread::sleep(std::time::Duration::from_millis(50));
            let _ = tx.send(());
        });
        assert_eq!(wait_answers(vec![rx], 2000).0, 1);
        // None at all: the budget, shared by all of them, and no more.
        let (_held1, rx1) = channel::<()>();
        let (_held2, rx2) = channel::<()>();
        let (n, ms) = wait_answers(vec![rx1, rx2], 100);
        assert_eq!(n, 0);
        assert!((100..1000).contains(&ms), "{ms}");
    }

    #[test]
    fn linux_wake_pokes_the_connection_and_the_sleep_does_nothing() {
        assert_eq!(linux_sleep_frame(false), Some(("conn", "network_changed")));
        assert_eq!(linux_sleep_frame(true), None);
    }

    #[test]
    fn windows_session_lock_and_power_messages_are_the_events() {
        assert_eq!(from_win(WM_WTSSESSION_CHANGE, WTS_SESSION_LOCK), Some(Event::ScreenLocked));
        assert_eq!(from_win(WM_WTSSESSION_CHANGE, WTS_SESSION_UNLOCK), Some(Event::ScreenUnlocked));
        // Console connect/disconnect, remote sessions, logon: not a lock.
        for other in [0x1usize, 0x2, 0x3, 0x4, 0x5, 0x6, 0x9] {
            assert_eq!(from_win(WM_WTSSESSION_CHANGE, other), None);
        }
        assert_eq!(from_win(0x0218, 0x4), Some(Event::WillSleep));
        assert_eq!(from_win(0x0218, 0x12), Some(Event::DidWake));
        assert_eq!(from_win(0x0218, 0x7), Some(Event::DidWake));
        // The battery's and the power source's words are nothing.
        for other in [0x8usize, 0x9, 0xA, 0x8013] {
            assert_eq!(from_win(WM_POWERBROADCAST, other), None);
        }
        // Another message with the same wParam is nothing.
        assert_eq!(from_win(0x0010, WTS_SESSION_LOCK), None);
    }

    #[test]
    fn the_mac_notifications_are_its_screen_and_its_sleep() {
        assert_eq!(from_mac("com.apple.screenIsLocked"), Some(Event::ScreenLocked));
        assert_eq!(from_mac("com.apple.screenIsUnlocked"), Some(Event::ScreenUnlocked));
        assert_eq!(from_mac("NSWorkspaceWillSleepNotification"), Some(Event::WillSleep));
        assert_eq!(from_mac("NSWorkspaceDidWakeNotification"), Some(Event::DidWake));
        // The display's sleep and the screen saver are not the Mac's.
        assert_eq!(from_mac("NSWorkspaceScreensDidSleepNotification"), None);
        assert_eq!(from_mac("com.apple.screensaver.didstart"), None);
        assert_eq!(from_mac(""), None);
    }

    #[test]
    fn a_plaintext_or_unsplit_store_has_nothing_for_the_sleep_to_close() {
        assert!(!closes_main(Some("plaintext"), Some(false)));
        assert!(!closes_main(Some("plaintext"), None));
        assert!(!closes_main(Some("unlocked"), Some(false)));
        assert!(closes_main(Some("unlocked"), Some(true)));
        assert!(closes_main(Some("call"), Some(true)));
        // No answer, or an older libtacky without `split`: as before.
        assert!(closes_main(None, None));
        assert!(closes_main(Some("unlocked"), None));
    }

    const CLOSE: Step = Step::Ask("storage", "close_main", "{}");
    const CANCEL: Step = Step::Ask("storage", "close_main", "{\"cancel\":true}");
    const NET: Step = Step::Ask("conn", "network_changed", "{}");

    #[test]
    fn the_screen_lock_closes_nothing_and_only_holds_the_prompt() {
        // The user, 2026-10-27: "macos build locking too by timeout"; Win+L alike.
        let mut lock = SleepLock::default();
        assert_eq!(lock.heard(Event::ScreenLocked), vec![Step::Page("device-screen-off")]);
        assert!(lock.held(), "a prompt behind the lock screen would fail");
        assert_eq!(lock.heard(Event::ScreenUnlocked), vec![Step::Page("device-unlocked")], "no close to call off");
        assert!(!lock.held());
    }

    #[test]
    fn the_sleep_closes_the_tier_and_the_unlock_after_the_wake_brings_the_prompt() {
        let mut lock = SleepLock::default();
        // The lid closed with a password asked: the screen locks, then the computer sleeps.
        lock.heard(Event::ScreenLocked);
        assert_eq!(lock.heard(Event::WillSleep), vec![Step::Page("device-locked"), CLOSE]);
        assert!(lock.held());
        assert_eq!(lock.heard(Event::DidWake), vec![NET, Step::Settle(1)]);
        // The wait ends with the screen still locked: still held.
        assert_eq!(lock.settled(1), vec![]);
        assert!(lock.held());
        // The password typed: the prompt comes, a close held back for a call is called off.
        assert_eq!(lock.heard(Event::ScreenUnlocked), vec![Step::Page("device-unlocked"), CANCEL]);
        assert!(!lock.held());
        // Later screen locks call nothing off.
        lock.heard(Event::ScreenLocked);
        assert_eq!(lock.heard(Event::ScreenUnlocked), vec![Step::Page("device-unlocked")]);
    }

    #[test]
    fn a_wake_with_no_password_brings_the_prompt_once_its_wait_is_over() {
        let mut lock = SleepLock::default();
        lock.heard(Event::WillSleep);
        assert_eq!(lock.heard(Event::DidWake), vec![NET, Step::Settle(1)]);
        assert!(lock.held(), "the screen's lock may still be said");
        assert_eq!(lock.settled(1), vec![Step::Page("device-unlocked"), CANCEL]);
        assert!(!lock.held());
        assert_eq!(lock.settled(1), vec![], "once");
    }

    #[test]
    fn a_lock_said_just_after_the_wake_holds_the_prompt_to_the_unlock() {
        let mut lock = SleepLock::default();
        lock.heard(Event::WillSleep);
        lock.heard(Event::DidWake);
        lock.heard(Event::ScreenLocked);
        assert_eq!(lock.settled(1), vec![]);
        assert_eq!(lock.heard(Event::ScreenUnlocked), vec![Step::Page("device-unlocked"), CANCEL]);
        // An unlock inside the wait leaves the telling to the settle.
        lock.heard(Event::WillSleep);
        lock.heard(Event::DidWake);
        lock.heard(Event::ScreenLocked);
        assert_eq!(lock.heard(Event::ScreenUnlocked), vec![]);
        assert_eq!(lock.settled(2), vec![Step::Page("device-unlocked"), CANCEL]);
    }

    #[test]
    fn a_settle_from_before_the_next_sleep_is_stale() {
        let mut lock = SleepLock::default();
        lock.heard(Event::WillSleep);
        lock.heard(Event::DidWake);
        // Back to sleep inside the wait.
        lock.heard(Event::WillSleep);
        assert_eq!(lock.settled(1), vec![]);
        assert!(lock.held());
        assert_eq!(lock.heard(Event::DidWake), vec![NET, Step::Settle(2)], "a new sleep's wake says it again");
        assert_eq!(lock.settled(2), vec![Step::Page("device-unlocked"), CANCEL]);
    }

    #[test]
    fn windows_two_resumes_are_one_wake() {
        // PBT_APMRESUMEAUTOMATIC, then PBT_APMRESUMESUSPEND at the person's key.
        let mut lock = SleepLock::default();
        lock.heard(Event::ScreenLocked);
        lock.heard(Event::WillSleep);
        assert_eq!(lock.heard(Event::DidWake), vec![NET, Step::Settle(1)], "the network word at the first resume");
        assert_eq!(lock.heard(Event::DidWake), vec![Step::Settle(1)], "inside the wait, once");
        assert_eq!(lock.settled(1), vec![]);
        assert_eq!(lock.settled(1), vec![]);
        // After the wait, the person not back yet: still the same wake, no second close.
        assert_eq!(lock.heard(Event::DidWake), vec![Step::Settle(1)]);
        assert_eq!(lock.settled(1), vec![]);
        assert_eq!(lock.heard(Event::ScreenUnlocked), vec![Step::Page("device-unlocked"), CANCEL]);
    }

    #[test]
    fn a_wake_with_no_sleep_heard_slept_all_the_same() {
        // A Modern Standby machine that said its suspend late, or never.
        let mut lock = SleepLock::default();
        assert_eq!(lock.heard(Event::DidWake), vec![Step::Page("device-locked"), CLOSE, NET, Step::Settle(1)]);
        assert!(lock.held());
        assert_eq!(lock.settled(1), vec![Step::Page("device-unlocked"), CANCEL]);
        // The suspend said after the person came back is a sleep of its own.
        assert_eq!(lock.heard(Event::WillSleep), vec![Step::Page("device-locked"), CLOSE]);
    }

    #[test]
    fn a_lock_closes_the_main_tier_and_an_unlock_calls_a_held_close_off() {
        assert_eq!(request(Change::Locked), ("storage", "close_main", "{}"));
        let (module, method, args) = request(Change::Unlocked);
        assert_eq!((module, method), ("storage", "close_main"));
        assert_eq!(args, r#"{"cancel":true}"#);
    }

    #[test]
    fn the_shell_remembers_whether_a_prompt_is_to_wait() {
        assert!(!screen_locked(), "unlocked until a lock is heard");
        note_held(true);
        assert!(screen_locked());
        note_held(false);
        assert!(!screen_locked());
    }
}
