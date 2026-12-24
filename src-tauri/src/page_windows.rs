//! The app's page windows: the main one and any opened beside it (the
//! account menu's More › New window, an account's "Open in new window"),
//! each the whole app on one backend, with its own account in front and
//! its own chat open (two accounts side by side over the one store).
//!
//! One backend answers them all, so its frames are shared out here:
//!
//! - an event goes to every page window;
//! - a reply goes to the window that asked. Each page numbers its requests
//!   from its own block of tokens (`ui/src/state/windows.ts`): the main
//!   window from 1 as it always has, window N (labelled `main-N`) from
//!   N × 2^[`TOKEN_SHIFT`], so the reply's token says whose it is and
//!   nothing has to be rewritten on the way down or back. A reply for a
//!   window that has gone is dropped.
//!
//! Window numbers are never reused while the app runs, so a reply late for a
//! closed window cannot reach a new one.
//!
//! Plain `std`, so `make test-shell` runs its tests without a webview;
//! `app.rs` is the front.

use std::sync::Mutex;
use std::sync::atomic::{AtomicU64, Ordering};

/// The main window's label (tauri.conf.json).
pub const MAIN: &str = "main";

/// A page window's tokens start at its number shifted this far: 2^40, a
/// trillion requests a window, and room for 8191 windows below 2^53, the
/// largest integer a page's number holds exactly.
pub const TOKEN_SHIFT: u32 = 40;

/// The label of window `n`: the main window is 0, the others `main-N` from 2.
pub fn label_for(n: u64) -> String {
    if n == 0 { MAIN.to_owned() } else { format!("{MAIN}-{n}") }
}

/// The number of a page window's label, or None for any other window (an
/// XML console's).
pub fn number_of(label: &str) -> Option<u64> {
    if label == MAIN {
        return Some(0);
    }
    let n: u64 = label.strip_prefix(MAIN)?.strip_prefix('-')?.parse().ok()?;
    // `main-02` is not window 2's label, nor is `main-0` or `main-1`.
    (n >= 2 && label_for(n) == label).then_some(n)
}

/// Whether `label` is a page window's.
pub fn is_page(label: &str) -> bool {
    number_of(label).is_some()
}

/// The first token of window `n`'s block.
pub fn first_token(n: u64) -> u64 {
    if n == 0 { 1 } else { n << TOKEN_SHIFT }
}

/// The window a frame is for: Some(n) for a reply (`["result"|"error",
/// <token>, …]`) whose token is a number, None for anything else (an event,
/// which goes to every window, or a frame that is not one). The backend
/// writes no whitespace; some is allowed anyway.
pub fn reply_window(frame: &str) -> Option<u64> {
    let rest = frame.trim_start().strip_prefix('[')?.trim_start();
    let rest = rest.strip_prefix("\"result\"").or_else(|| rest.strip_prefix("\"error\""))?;
    let rest = rest.trim_start().strip_prefix(',')?.trim_start();
    let end = rest.find(|c: char| !c.is_ascii_digit()).unwrap_or(rest.len());
    if end == 0 || end > 20 {
        return None;
    }
    let after = rest[end..].trim_start();
    if !(after.starts_with(',') || after.starts_with(']')) {
        // `3.5`, `3e2`: not a token any page sent.
        return None;
    }
    let token: u64 = rest[..end].parse().ok()?;
    Some(token >> TOKEN_SHIFT)
}

/// Share a run of frames, each with the window it is for (None: every
/// window), among the windows there are: for each window its frames, in the
/// run's order. A window with nothing in the run is left out, and a frame
/// for a window that is not there goes nowhere.
pub fn share<'a>(run: &'a [(Option<u64>, String)], windows: &[u64]) -> Vec<(u64, Vec<&'a str>)> {
    windows
        .iter()
        .map(|&w| (w, run.iter().filter(|(to, _)| to.is_none_or(|n| n == w)).map(|(_, f)| f.as_str()).collect::<Vec<_>>()))
        .filter(|(_, frames)| !frames.is_empty())
        .collect()
}

/// What closing a page window does.
#[derive(Debug, PartialEq, Eq)]
pub enum CloseStep {
    /// Let it close; another page window is still up.
    Close,
    /// The main window, with another page window up: hidden, not closed,
    /// since its page is the one that keeps the notices, the tray and the
    /// push, and comes back from the tray or a notice.
    HideMain,
    /// The last window up: what the tray says (hidden to it or the app
    /// quits, `tray_logic::CloseAction`). A window beside the main one is
    /// closed first; the main one stays for the tray to hide.
    TrayRule { close_it: bool },
    /// The last page window up while a call has a window of its own
    /// (`call_windows.rs`): the main window is hidden, a window beside it
    /// closes, and the tray's rule waits until the call's window goes
    /// ([`after_call_window`]), so closing the chats never quits the app
    /// under a live call.
    AfterCall { close_it: bool },
}

/// Closing window `label` while `others_shown` other page windows and
/// `calls_shown` call windows are shown.
pub fn on_close(label: &str, others_shown: usize, calls_shown: usize) -> CloseStep {
    let main = label == MAIN;
    match (main, others_shown > 0, calls_shown > 0) {
        (true, true, _) => CloseStep::HideMain,
        (false, true, _) => CloseStep::Close,
        (main, false, true) => CloseStep::AfterCall { close_it: !main },
        (main, false, false) => CloseStep::TrayRule { close_it: !main },
    }
}

/// A call window has gone. `deferred`: a close took [`CloseStep::AfterCall`]
/// and its tray rule has not run; `pages_shown`, `calls_shown`: the page
/// and call windows still shown. Answers whether the tray's rule runs now:
/// the last call window gone with no page window brought back meanwhile.
pub fn after_call_window(deferred: bool, pages_shown: usize, calls_shown: usize) -> bool {
    deferred && pages_shown == 0 && calls_shown == 0
}

/// What a click on the app's Dock icon brings up (macOS's reopen,
/// `applicationShouldHandleReopen:hasVisibleWindows:`): nothing while a
/// window of the app is on screen, which AppKit answers by itself; else the
/// page window `page` (the one used last, or the main one) and then every
/// call window in `calls`, last so a live call takes the focus. AppKit
/// brings back no window that was ordered out (the close that keeps the
/// app connected hides the main window), so without this the Dock click
/// did nothing.
pub fn reopen_targets(has_visible_windows: bool, page: &str, calls: &[String]) -> Vec<String> {
    if has_visible_windows {
        return Vec::new();
    }
    std::iter::once(page.to_owned()).chain(calls.iter().cloned()).collect()
}

/// What the system's close of a page window (Alt+F4, Cmd+W, the title bar's
/// button) goes to.
#[derive(Debug, PartialEq, Eq)]
pub enum CloseTo {
    /// The window, as [`on_close`] has it.
    Window,
    /// What is open over the page: the page is asked to put away the top
    /// one, as Esc does; the number names this asking.
    Page(u64),
}

#[derive(Debug, Default)]
struct Layered {
    /// Something is open over the page, by the page's own word.
    open: bool,
    /// The asking the page has not answered.
    asked: Option<u64>,
    /// The next close is the window's, whatever is open.
    window: bool,
}

/// Settings, a sheet, a dialog, a menu open over a page window's page: the
/// system's close puts away the top one, not the window. The page says as
/// they come and go, so with nothing open a close asks nobody; a page that
/// does not answer, or a second close before it did, closes the window.
#[derive(Default)]
pub struct Layers(Mutex<(u64, std::collections::BTreeMap<String, Layered>)>);

impl Layers {
    pub const fn new() -> Self {
        Self(Mutex::new((0, std::collections::BTreeMap::new())))
    }

    fn of<T>(&self, label: &str, f: impl FnOnce(&mut u64, &mut Layered) -> T) -> T {
        let mut g = self.0.lock().unwrap_or_else(|e| e.into_inner());
        let (n, windows) = &mut *g;
        f(n, windows.entry(label.to_owned()).or_default())
    }

    /// The page's word on whether anything is open over it.
    pub fn open(&self, label: &str, open: bool) {
        self.of(label, |_, l| l.open = open);
    }

    /// The window's close asked for.
    pub fn close(&self, label: &str) -> CloseTo {
        self.of(label, |n, l| {
            let unanswered = l.asked.take().is_some();
            if std::mem::take(&mut l.window) || !l.open || unanswered {
                return CloseTo::Window;
            }
            *n += 1;
            l.asked = Some(*n);
            CloseTo::Page(*n)
        })
    }

    /// The page's answer: it put something away, or had nothing to. Whether
    /// the window is to be closed now.
    pub fn answered(&self, label: &str, put_away: bool) -> bool {
        self.of(label, |_, l| {
            l.window = l.asked.take().is_some() && !put_away;
            l.window
        })
    }

    /// The time for asking `n` is over: whether it went unanswered and the
    /// window is to be closed now.
    pub fn overdue(&self, label: &str, n: u64) -> bool {
        self.of(label, |_, l| {
            if l.asked != Some(n) {
                return false;
            }
            l.asked = None;
            l.window = true;
            true
        })
    }

    /// The next close is the window's: its own button in a frame we draw.
    pub fn window(&self, label: &str) {
        self.of(label, |_, l| l.window = true);
    }

    pub fn forget(&self, label: &str) {
        self.0.lock().unwrap_or_else(|e| e.into_inner()).1.remove(label);
    }
}

/// The numbers handed to new windows, from 2, never twice.
pub struct Numbers(AtomicU64);

impl Numbers {
    pub const fn new() -> Self {
        Self(AtomicU64::new(2))
    }

    pub fn next(&self) -> u64 {
        self.0.fetch_add(1, Ordering::Relaxed)
    }
}

impl Default for Numbers {
    fn default() -> Self {
        Self::new()
    }
}

/// The page windows by when they last had the focus, the latest last: a
/// second launch brings up the one used last.
pub struct Recent(Mutex<Vec<String>>);

impl Recent {
    pub const fn new() -> Self {
        Self(Mutex::new(Vec::new()))
    }

    /// `label` had the focus.
    pub fn touch(&self, label: &str) {
        let mut v = self.0.lock().unwrap_or_else(|e| e.into_inner());
        v.retain(|l| l != label);
        v.push(label.to_owned());
    }

    /// `label` is gone.
    pub fn forget(&self, label: &str) {
        self.0.lock().unwrap_or_else(|e| e.into_inner()).retain(|l| l != label);
    }

    /// The latest of the windows `alive` says are still there (and shown),
    /// else the main window.
    pub fn latest(&self, alive: impl Fn(&str) -> bool) -> String {
        let v = self.0.lock().unwrap_or_else(|e| e.into_inner());
        v.iter().rev().find(|l| alive(l)).cloned().unwrap_or_else(|| MAIN.to_owned())
    }
}

impl Default for Recent {
    fn default() -> Self {
        Self::new()
    }
}

/// The page's address for window `n` on account `acc`: the page reads both
/// (`ui/src/state/windows.ts`). `acc` is percent-encoded.
pub fn page_path(n: u64, acc: &str, view: &str) -> String {
    let mut out = format!("index.html?window={n}");
    for (key, value) in [("acc", acc), ("view", view)] {
        if value.is_empty() {
            continue;
        }
        out.push('&');
        out.push_str(key);
        out.push('=');
        for b in value.bytes() {
            if b.is_ascii_alphanumeric() || b"-._~".contains(&b) {
                out.push(b as char);
            } else {
                out.push_str(&format!("%{b:02X}"));
            }
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    /// `m` poisoned, as a panic while it is held leaves it.
    fn poison<T>(m: &std::sync::Mutex<T>) {
        let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            let _held = m.lock();
            panic!("poisoned on purpose");
        }));
        assert!(m.is_poisoned());
    }

    #[test]
    fn the_systems_close_puts_away_what_is_open_first() {
        let l = Layers::new();
        assert_eq!(l.close(MAIN), CloseTo::Window, "nothing open, or a page not up yet: at once");
        l.open(MAIN, true);
        let CloseTo::Page(n) = l.close(MAIN) else { panic!("Settings first") };
        assert!(!l.answered(MAIN, true), "put away, the window stays");
        assert!(!l.overdue(MAIN, n), "answered in time");
        // Another one under it, then nothing.
        assert!(matches!(l.close(MAIN), CloseTo::Page(m) if m != n));
        assert!(!l.answered(MAIN, true));
        l.open(MAIN, false);
        assert_eq!(l.close(MAIN), CloseTo::Window);
        // Another window's page is its own.
        l.open("main-2", true);
        assert_eq!(l.close(MAIN), CloseTo::Window);
        l.forget("main-2");
        assert_eq!(l.close("main-2"), CloseTo::Window);
    }

    #[test]
    fn a_page_that_does_not_answer_keeps_no_window_open() {
        let l = Layers::new();
        l.open(MAIN, true);
        // A second close before the answer.
        let CloseTo::Page(n) = l.close(MAIN) else { panic!() };
        assert_eq!(l.close(MAIN), CloseTo::Window);
        assert!(!l.overdue(MAIN, n) && !l.answered(MAIN, false), "a late answer closes nothing more");
        // No answer in time: closed, once.
        let CloseTo::Page(n) = l.close(MAIN) else { panic!() };
        assert!(l.overdue(MAIN, n));
        assert_eq!(l.close(MAIN), CloseTo::Window);
        assert!(matches!(l.close(MAIN), CloseTo::Page(_)));
        // The page had nothing it could put away.
        assert!(l.answered(MAIN, false));
        assert_eq!(l.close(MAIN), CloseTo::Window);
        // The window's own button.
        l.window(MAIN);
        assert_eq!(l.close(MAIN), CloseTo::Window);
        assert!(matches!(l.close(MAIN), CloseTo::Page(_)));
    }

    #[test]
    fn the_recent_windows_survive_a_poisoned_lock() {
        let r = Recent::new();
        poison(&r.0);
        r.touch("main-2");
        r.touch("main-3");
        r.forget("main-3");
        assert_eq!(r.latest(|_| true), "main-2");
    }

    #[test]
    fn the_defaults_start_where_new_does() {
        assert_eq!(Numbers::default().next(), 2);
        assert_eq!(Recent::default().latest(|_| true), MAIN);
    }

    #[test]
    fn labels_and_numbers_go_both_ways() {
        assert_eq!(label_for(0), "main");
        assert_eq!(label_for(2), "main-2");
        assert_eq!(number_of("main"), Some(0));
        assert_eq!(number_of("main-2"), Some(2));
        assert_eq!(number_of("main-17"), Some(17));
        for not in ["main-0", "main-1", "main-02", "main-", "main-x", "mainly", "xml-console-1", ""] {
            assert_eq!(number_of(not), None, "{not}");
        }
        assert!(is_page("main") && is_page("main-3") && !is_page("xml-console-2"));
    }

    #[test]
    fn a_reply_names_its_window_by_its_token() {
        assert_eq!(reply_window(r#"["result",1,null]"#), Some(0));
        assert_eq!(reply_window(r#"["error",12345,"no"]"#), Some(0));
        let t2 = first_token(2);
        assert_eq!(t2, 2 << 40);
        assert_eq!(reply_window(&format!(r#"["result",{t2},{{"a":1}}]"#)), Some(2));
        assert_eq!(reply_window(&format!(r#"[ "error" , {} , "x"]"#, first_token(7) + 99)), Some(7));
        assert_eq!(reply_window(&format!(r#"["result",{}]"#, first_token(3))), Some(3));
        // The main window's block ends where window 1's would begin.
        assert_eq!(reply_window(&format!(r#"["result",{},null]"#, (1u64 << 40) - 1)), Some(0));
        // Events, the shell's own string tokens, and nonsense are no one's reply.
        assert_eq!(reply_window(r#"["event","message","New",{"acc":"a"}]"#), None);
        assert_eq!(reply_window(r#"["result","shell-3",null]"#), None);
        assert_eq!(reply_window(r#"["result",3.5,null]"#), None);
        assert_eq!(reply_window(r#"["result",-3,null]"#), None);
        assert_eq!(reply_window(r#"["result",99999999999999999999999,null]"#), None);
        assert_eq!(reply_window("not a frame"), None);
    }

    #[test]
    fn events_go_to_every_window_and_replies_to_theirs_in_order() {
        let run = vec![
            (None, "e1".to_owned()),
            (Some(0), "r-main".to_owned()),
            (Some(2), "r-two".to_owned()),
            (None, "e2".to_owned()),
            (Some(5), "r-gone".to_owned()),
        ];
        let got = share(&run, &[0, 2]);
        assert_eq!(got, vec![(0, vec!["e1", "r-main", "e2"]), (2, vec!["e1", "r-two", "e2"])]);
        // A window with nothing in the run hears nothing.
        let run = vec![(Some(0), "r".to_owned())];
        assert_eq!(share(&run, &[0, 2]), vec![(0, vec!["r"])]);
        // One window, as before: everything for it.
        let run = vec![(None, "e".to_owned()), (Some(0), "r".to_owned())];
        assert_eq!(share(&run, &[0]), vec![(0, vec!["e", "r"])]);
    }

    #[test]
    fn closing_keeps_the_others_and_the_last_follows_the_tray() {
        assert_eq!(on_close("main-2", 1, 0), CloseStep::Close);
        assert_eq!(on_close("main", 1, 0), CloseStep::HideMain);
        assert_eq!(on_close("main", 0, 0), CloseStep::TrayRule { close_it: false });
        assert_eq!(on_close("main-3", 0, 0), CloseStep::TrayRule { close_it: true });
        // Other page windows decide first, whatever the calls.
        assert_eq!(on_close("main", 1, 1), CloseStep::HideMain);
        assert_eq!(on_close("main-2", 1, 1), CloseStep::Close);
    }

    #[test]
    fn closing_the_last_page_window_under_a_call_window_waits_for_the_call() {
        // Never the tray's rule (quitting, by default) while a call has its window.
        assert_eq!(on_close("main", 0, 1), CloseStep::AfterCall { close_it: false });
        assert_eq!(on_close("main-3", 0, 2), CloseStep::AfterCall { close_it: true });
        // The last call window going runs the rule that waited.
        assert!(after_call_window(true, 0, 0));
        // Not while another call has its window, nor once a page window is back.
        assert!(!after_call_window(true, 0, 1));
        assert!(!after_call_window(true, 1, 0));
        // Nothing waited: a call ending changes nothing.
        assert!(!after_call_window(false, 0, 0));
    }

    #[test]
    fn a_dock_click_brings_up_the_chats_and_then_a_call() {
        assert!(reopen_targets(true, "main", &["call-3".to_owned()]).is_empty());
        assert_eq!(reopen_targets(false, "main", &[]), ["main"]);
        assert_eq!(reopen_targets(false, "main-2", &["call-3".to_owned(), "call-4".to_owned()]), ["main-2", "call-3", "call-4"]);
    }

    #[test]
    fn numbers_are_never_handed_out_twice() {
        let n = Numbers::new();
        assert_eq!((n.next(), n.next(), n.next()), (2, 3, 4));
    }

    #[test]
    fn the_latest_window_still_there_is_brought_up() {
        let r = Recent::new();
        assert_eq!(r.latest(|_| true), "main");
        r.touch("main");
        r.touch("main-2");
        r.touch("main-3");
        r.touch("main-2");
        assert_eq!(r.latest(|_| true), "main-2");
        assert_eq!(r.latest(|l| l != "main-2"), "main-3");
        r.forget("main-3");
        assert_eq!(r.latest(|l| l != "main-2"), "main");
    }

    #[test]
    fn the_page_path_carries_the_window_and_the_account() {
        assert_eq!(page_path(2, "me@example.org", ""), "index.html?window=2&acc=me%40example.org");
        assert_eq!(page_path(3, "a b&c=d/é", ""), "index.html?window=3&acc=a%20b%26c%3Dd%2F%C3%A9");
        assert_eq!(page_path(4, "", ""), "index.html?window=4");
        assert_eq!(page_path(5, "me@example.org", "w01ab"), "index.html?window=5&acc=me%40example.org&view=w01ab");
        assert_eq!(page_path(6, "", "w01ab"), "index.html?window=6&view=w01ab");
    }
}
