//! The call's own window on the desktop (the page's `state/call-window.ts`),
//! the plain-std half: labels, the registry of open call windows, where a
//! window goes on the screen, the floating tile's corners, and the size and
//! place kept between calls (`call-window.json`). `call_window.rs` is the
//! front, with the commands and the window events.
//!
//! The call in a window of its
//! own, as Signal Desktop and Telegram Desktop have it, resizable and
//! remembered, full screen and pinned on top at will, the main window left
//! fully usable; minimised, a small floating tile with the peer's picture
//! instead of the strip.
//!
//! A call window is `call-N`, N drawn from the same counter as the page
//! windows' `main-N` (page_window.rs), so its page has a block of request
//! tokens of its own and the backend's replies find it (`page_windows.rs`,
//! `TOKEN_SHIFT`); the backend's events reach it as they reach every page
//! window. Its page draws the call alone (`index.html?view=call&window=N`).
//!
//! Plain `std`, so `make test-shell` runs its tests without a webview.

use std::collections::{BTreeMap, BTreeSet};
use std::sync::Mutex;

/// The start of every call window's label.
pub const LABEL_PREFIX: &str = "call-";

/// The window's size when none is kept, and the bounds of one that is.
pub const DEFAULT_SIZE: (f64, f64) = (560.0, 720.0);
pub const MIN_SIZE: (f64, f64) = (360.0, 480.0);
pub const MAX_SIZE: (f64, f64) = (8000.0, 6000.0);

/// The floating tile (minimised): 16:9, as most cameras send.
pub const TILE_SIZE: (f64, f64) = (288.0, 162.0);
/// The tile's distance from the screen's edges.
pub const TILE_MARGIN: f64 = 16.0;

/// How much of a kept window must be on a screen for its place to be used:
/// its top strip, where the title bar is, this tall and this wide.
const GRIP: (f64, f64) = (48.0, 32.0);

/// The longest call key, account or session id a page may hand the shell,
/// in bytes: a JID is at most 3071, a Jingle sid a few
/// dozen.
pub const MAX_ID: usize = 3072;

/// Whether a call's key, account and sid are ones the shell takes: a key
/// and a sid, none of the three longer than [`MAX_ID`].
pub fn ids_fit(key: &str, acc: &str, sid: &str) -> bool {
    !key.trim().is_empty() && !sid.trim().is_empty() && [key, acc, sid].iter().all(|s| s.len() <= MAX_ID)
}

/// How the shell ends a call whose window goes without the main window
/// having taken the page's hang-up (`call_window_done`'s `action`, libtacky
/// `calls hangup` or `calls reject`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum Ending {
    #[default]
    Hangup,
    /// A call ringing at us, declined.
    Reject,
}

impl Ending {
    /// The page's word for it; anything else is a hang-up.
    pub fn from_action(action: Option<&str>) -> Self {
        if action == Some("reject") { Self::Reject } else { Self::Hangup }
    }

    /// libtacky's `calls` method.
    pub fn method(self) -> &'static str {
        match self {
            Self::Hangup => "hangup",
            Self::Reject => "reject",
        }
    }
}

/// A call to end as its window goes: the account, the sid and how.
pub type Hang = (String, String, Ending);

/// The label of call window `n`.
pub fn label_for(n: u64) -> String {
    format!("{LABEL_PREFIX}{n}")
}

/// The number of a call window's label, or None for any other window.
pub fn number_of(label: &str) -> Option<u64> {
    let n: u64 = label.strip_prefix(LABEL_PREFIX)?.parse().ok()?;
    (n >= 2 && label_for(n) == label).then_some(n)
}

/// Whether `label` is a call window's.
pub fn is_call_label(label: &str) -> bool {
    number_of(label).is_some()
}

/// The page a call window loads: the window's number (its token block), the
/// account and the call's key, all of which the page reads.
pub fn call_path(n: u64, acc: &str, key: &str) -> String {
    format!("index.html?view=call&window={n}&acc={}&call={}", percent_encode(acc), percent_encode(key))
}

/// Everything but the unreserved characters of RFC 3986 as `%XX`.
fn percent_encode(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for b in s.bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'.' | b'_' | b'~') {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

/// A rectangle in logical pixels: a window's place and size, or a screen's
/// work area.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Rect {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}

impl Rect {
    pub const fn new(x: f64, y: f64, w: f64, h: f64) -> Self {
        Self { x, y, w, h }
    }

    fn finite(&self) -> bool {
        self.x.is_finite() && self.y.is_finite() && self.w.is_finite() && self.h.is_finite()
    }

    fn contains(&self, x: f64, y: f64) -> bool {
        x >= self.x && y >= self.y && x <= self.x + self.w && y <= self.y + self.h
    }
}

/// What is kept between calls: the window's last place and size in its
/// ordinary state (not full screen, not the tile), and whether it was
/// pinned on top.
#[derive(Debug, Clone, Copy, PartialEq, Default)]
pub struct Kept {
    pub frame: Option<Rect>,
    pub pinned: bool,
}

/// Where a new call window goes: the size kept, within the bounds, and the
/// place kept when its top strip is on one of the screens there are now
/// (a screen unplugged since leaves it to the system, which centres it).
pub fn place(kept: Option<Rect>, screens: &[Rect]) -> (f64, f64, Option<(f64, f64)>) {
    let clamp = |v: f64, d: f64, lo: f64, hi: f64| if v.is_finite() && v > 0.0 { v.clamp(lo, hi) } else { d };
    let Some(k) = kept.filter(Rect::finite) else {
        return (DEFAULT_SIZE.0, DEFAULT_SIZE.1, None);
    };
    let w = clamp(k.w, DEFAULT_SIZE.0, MIN_SIZE.0, MAX_SIZE.0);
    let h = clamp(k.h, DEFAULT_SIZE.1, MIN_SIZE.1, MAX_SIZE.1);
    // The middle of the title bar, and a grip's reach to either side of it.
    let (cx, cy) = (k.x + w / 2.0, k.y + GRIP.1 / 2.0);
    let on = screens.iter().filter(|s| s.finite()).any(|s| s.contains(cx - GRIP.0 / 2.0, cy) && s.contains(cx + GRIP.0 / 2.0, cy));
    // A window bigger than every screen is shrunk to the largest's work area.
    let (w, h) = match screens
        .iter()
        .filter(|s| s.finite() && s.w > 0.0 && s.h > 0.0)
        .map(|s| (s.w, s.h))
        .reduce(|a, b| (a.0.max(b.0), a.1.max(b.1)))
    {
        Some((sw, sh)) => (w.min(sw.max(MIN_SIZE.0)), h.min(sh.max(MIN_SIZE.1))),
        None => (w, h),
    };
    (w, h, on.then_some((k.x, k.y)))
}

/// The frame to keep of a call window seen at `seen`: as it is where the
/// app can read a window's place, else (native Wayland, where every window
/// reads as at 0,0) its size at the place kept `before`, so a
/// session on X11 later does not find it put in the corner.
pub fn frame_seen(seen: Rect, before: Option<Rect>, can_place: bool) -> Rect {
    match before {
        Some(b) if !can_place => Rect::new(b.x, b.y, seen.w, seen.h),
        _ => seen,
    }
}

/// A corner of the screen, for the tile.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Corner {
    TopLeft,
    TopRight,
    BottomLeft,
    BottomRight,
}

/// The screen corner nearest to the middle of `r`, within `area`.
pub fn nearest_corner(r: Rect, area: Rect) -> Corner {
    let (cx, cy) = (r.x + r.w / 2.0, r.y + r.h / 2.0);
    let left = cx < area.x + area.w / 2.0;
    let top = cy < area.y + area.h / 2.0;
    match (top, left) {
        (true, true) => Corner::TopLeft,
        (true, false) => Corner::TopRight,
        (false, true) => Corner::BottomLeft,
        (false, false) => Corner::BottomRight,
    }
}

/// The tile's place in `corner` of `area`, `TILE_MARGIN` in from its edges.
pub fn corner_spot(area: Rect, corner: Corner, tile: (f64, f64)) -> (f64, f64) {
    let left = area.x + TILE_MARGIN;
    let right = area.x + area.w - tile.0 - TILE_MARGIN;
    let top = area.y + TILE_MARGIN;
    let bottom = area.y + area.h - tile.1 - TILE_MARGIN;
    match corner {
        Corner::TopLeft => (left, top),
        Corner::TopRight => (right.max(left), top),
        Corner::BottomLeft => (left, bottom.max(top)),
        Corner::BottomRight => (right.max(left), bottom.max(top)),
    }
}

/// The screen a window is on: the one holding its middle, else the first.
pub fn screen_of(r: Rect, screens: &[Rect]) -> Option<Rect> {
    let (cx, cy) = (r.x + r.w / 2.0, r.y + r.h / 2.0);
    screens.iter().copied().find(|s| s.contains(cx, cy)).or_else(|| screens.first().copied())
}

/// What a close of a call window asked for by the system (its title bar's
/// close, Alt+F4) does.
#[derive(Debug, PartialEq, Eq)]
pub enum CloseStep {
    /// The page decides (hang up, decline, or ask first) and closes the
    /// window itself (`call_window_done`): the close is held.
    AskPage,
    /// Let it close: its page never came up, or it already said it is done.
    /// The call is hung up as the window goes (`Registry::gone`).
    Close,
}

pub fn close_step(attached: bool, released: bool) -> CloseStep {
    if attached && !released { CloseStep::AskPage } else { CloseStep::Close }
}

/// Whether the display's idle sleep is to be held off now, given whether it
/// is (`held`) and how many calls there are ([`Registry::calls`]): begun as the first one
/// opens (Some(true)), ended as the last one goes (Some(false)), else
/// nothing. The far end's video is drawn from `tackyvideo:`
/// frames, not a `<video>` element, so WebKit takes no display assertion
/// of its own, and the screen dimmed, slept and locked in the middle of a
/// video call nobody typed in.
pub fn awake_change(held: bool, calls: usize) -> Option<bool> {
    match (held, calls > 0) {
        (false, true) => Some(true),
        (true, false) => Some(false),
        _ => None,
    }
}

/// Windows' `SetThreadExecutionState` flags for holding (`true`) or ending
/// (`false`) the call's wakefulness (call_window.rs `awake_win`): ES_CONTINUOUS
/// keeps the state on the asking thread until it asks again;
/// ES_SYSTEM_REQUIRED holds off the idle sleep (the system's suspend that
/// took a call's sound for good, 2026-12-07) and ES_DISPLAY_REQUIRED the
/// screen's dimming and blanking, as the macOS activity does. A sleep the
/// user asks for (the lid, the Start menu) is not held off.
pub const ES_CONTINUOUS: u32 = 0x8000_0000;
pub const ES_SYSTEM_REQUIRED: u32 = 0x0000_0001;
pub const ES_DISPLAY_REQUIRED: u32 = 0x0000_0002;
pub fn execution_state(hold: bool) -> u32 {
    if hold { ES_CONTINUOUS | ES_SYSTEM_REQUIRED | ES_DISPLAY_REQUIRED } else { ES_CONTINUOUS }
}

/// How a call's window comes up: with the keyboard focus, or in
/// front of every app without it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Showing {
    /// Made key, the app activated (`bring_up`): a call we placed, a
    /// "Return to call".
    pub focus: bool,
    /// Ordered in front of every app's windows without taking the keyboard
    /// (`orderFrontRegardless`), and floating until answered.
    pub front_quietly: bool,
    /// The Dock icon bounces until the app is activated, or the ring stops.
    pub bounce: bool,
}

/// The call window's showing: `raise` as the page asks it, `ringing` an
/// incoming call not yet answered, `mac` the platform where a ring must not
/// take the keyboard. On a Mac an incoming call activated the app mid-
/// sentence in another one, and a Return or Space meant for that app landed
/// on the call's focused Answer button; FaceTime and Zoom show the ring in
/// front without making it key and bounce the Dock instead. Elsewhere, and
/// for a call of our own, the window comes up with the focus as before.
pub fn showing(raise: bool, ringing: bool, mac: bool) -> Showing {
    let quiet = raise && ringing && mac;
    Showing { focus: raise && !quiet, front_quietly: quiet, bounce: quiet }
}

/// One call window.
#[derive(Debug, Clone, PartialEq)]
pub struct Entry {
    /// The page's key for the call (`Call.key`).
    pub key: String,
    pub acc: String,
    pub sid: String,
    /// The page is up and said so (`call_window_attach`).
    pub attached: bool,
    /// The page (or the main window, the call being over) let it go: no
    /// hang-up when it is destroyed.
    pub released: bool,
    /// How the call is ended when the window goes unreleased.
    pub ending: Ending,
    /// Shown as the floating tile.
    pub mini: bool,
    pub pinned: bool,
    pub fullscreen: bool,
    /// The ordinary place and size, kept while it is the tile or full
    /// screen, to go back to.
    pub frame: Option<Rect>,
    /// Made without the system's frame, the page drawing the title bar in
    /// the app's theme (window_frame.rs `dress_call`: Linux, "Use the
    /// system title bar" off), as the main and the XML console windows are.
    pub bare: bool,
}

impl Entry {
    /// The page draws the window's title bar now: the window was made
    /// without the system's frame (`bare`) and is not the tile, which has
    /// no title bar at all (window_frame.rs `window_frame`).
    pub fn draws_title_bar(&self) -> bool {
        self.bare && !self.mini
    }

    /// The system's frame, as the window was made: what it gets back when
    /// it comes out of the tile (which has none). On Linux with the page's
    /// title bar that is none, so GTK's light header bar does not come back
    /// over the page's.
    pub fn decorated(&self) -> bool {
        !self.bare
    }
}

/// The call windows there are, by label.
pub struct Registry {
    windows: Mutex<BTreeMap<String, Entry>>,
    /// The page windows in a group or voice call, which has no window of its own.
    groups: Mutex<BTreeSet<String>>,
}

impl Default for Registry {
    fn default() -> Self {
        Self::new()
    }
}

impl Registry {
    pub const fn new() -> Self {
        Self { windows: Mutex::new(BTreeMap::new()), groups: Mutex::new(BTreeSet::new()) }
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, BTreeMap<String, Entry>> {
        self.windows.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// The window showing the call `key`, if there is one.
    pub fn label_of(&self, key: &str) -> Option<String> {
        self.lock().iter().find(|(_, e)| e.key == key).map(|(l, _)| l.clone())
    }

    /// A new window `label` for the call.
    pub fn add(&self, label: &str, key: &str, acc: &str, sid: &str, pinned: bool) {
        self.lock().insert(
            label.to_owned(),
            Entry {
                key: key.to_owned(),
                acc: acc.to_owned(),
                sid: sid.to_owned(),
                attached: false,
                released: false,
                ending: Ending::Hangup,
                mini: false,
                pinned,
                fullscreen: false,
                frame: None,
                bare: false,
            },
        );
    }

    pub fn get(&self, label: &str) -> Option<Entry> {
        self.lock().get(label).cloned()
    }

    /// Change the window's entry; None for a window that is not a call's.
    pub fn with<T>(&self, label: &str, f: impl FnOnce(&mut Entry) -> T) -> Option<T> {
        self.lock().get_mut(label).map(f)
    }

    /// The page in `label` came up: its entry, None for a window the shell
    /// did not make as a call window.
    pub fn attach(&self, label: &str) -> Option<Entry> {
        self.with(label, |e| {
            e.attached = true;
            e.clone()
        })
    }

    /// The window is let go: closing it hangs nothing up.
    pub fn release(&self, label: &str) -> bool {
        self.with(label, |e| e.released = true).is_some()
    }

    /// The window is gone: its entry, and the call to hang up when nobody
    /// let it go first (its page never came up, or the app is quitting).
    pub fn gone(&self, label: &str) -> Option<(Entry, Option<Hang>)> {
        let e = self.lock().remove(label)?;
        let hang = (!e.released).then(|| (e.acc.clone(), e.sid.clone(), e.ending));
        Some((e, hang))
    }

    pub fn labels(&self) -> Vec<String> {
        self.lock().keys().cloned().collect()
    }

    /// The page window `label` is in a group or voice call, or in none.
    pub fn group(&self, label: &str, on: bool) {
        let mut groups = self.groups.lock().unwrap_or_else(|e| e.into_inner());
        if on {
            groups.insert(label.to_owned());
        } else {
            groups.remove(label);
        }
    }

    /// How many windows have a call: what keeps the computer awake ([`awake_change`]).
    pub fn calls(&self) -> usize {
        self.lock().len() + self.groups.lock().unwrap_or_else(|e| e.into_inner()).len()
    }
}

/// `call-window.json`'s text for what is kept.
pub fn kept_json(k: &Kept) -> String {
    match k.frame {
        Some(r) => format!(r#"{{"x":{},"y":{},"width":{},"height":{},"pinned":{}}}"#, r.x, r.y, r.w, r.h, k.pinned),
        None => format!(r#"{{"pinned":{}}}"#, k.pinned),
    }
}

/// What `call-window.json` kept; the defaults for anything else.
pub fn kept_from_json(text: &str) -> Kept {
    let num = |key: &str| number_after(text, key);
    let frame = match (num("x"), num("y"), num("width"), num("height")) {
        (Some(x), Some(y), Some(w), Some(h)) => Some(Rect::new(x, y, w, h)).filter(Rect::finite),
        _ => None,
    };
    let pinned = value_after(text, "pinned").is_some_and(|v| v.starts_with("true"));
    Kept { frame, pinned }
}

/// The text after `"key":`, its leading blanks gone.
fn value_after<'a>(text: &'a str, key: &str) -> Option<&'a str> {
    let quoted = format!("\"{key}\"");
    let at = text.find(&quoted)?;
    let rest = text[at + quoted.len()..].trim_start().strip_prefix(':')?;
    Some(rest.trim_start())
}

fn number_after(text: &str, key: &str) -> Option<f64> {
    let rest = value_after(text, key)?;
    let end = rest.find(|c: char| !(c.is_ascii_digit() || matches!(c, '-' | '+' | '.' | 'e' | 'E'))).unwrap_or(rest.len());
    rest[..end].parse().ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    const SCREEN: Rect = Rect::new(0.0, 0.0, 1920.0, 1080.0);
    const SECOND: Rect = Rect::new(1920.0, 0.0, 1280.0, 1024.0);

    #[test]
    fn the_display_is_kept_awake_while_a_call_has_a_window() {
        assert_eq!(awake_change(false, 1), Some(true));
        assert_eq!(awake_change(true, 2), None);
        assert_eq!(awake_change(true, 0), Some(false));
        assert_eq!(awake_change(false, 0), None);
    }

    #[test]
    fn a_group_call_counts_as_a_call_window_does() {
        let r = Registry::new();
        r.group("main", true);
        r.group("main", true);
        r.add("call-2", "k", "a@x", "s", false);
        assert_eq!(r.calls(), 2);
        r.group("main", false);
        assert_eq!(r.calls(), 1);
        r.gone("call-2");
        assert_eq!(r.calls(), 0);
        assert!(r.labels().is_empty());
    }

    #[test]
    fn windows_holds_the_system_and_the_display_and_lets_both_go() {
        // The values of winbase.h: what SetThreadExecutionState takes.
        assert_eq!(execution_state(true), 0x8000_0003);
        assert_eq!(execution_state(false), 0x8000_0000);
        // Never ES_AWAYMODE_REQUIRED (0x40): a media centre's, it fakes a sleep.
        assert_eq!(execution_state(true) & 0x40, 0);
    }

    #[test]
    fn labels_and_numbers_go_both_ways() {
        assert_eq!(label_for(5), "call-5");
        assert_eq!(number_of("call-5"), Some(5));
        assert_eq!(number_of("call-12"), Some(12));
        for not in ["call-0", "call-1", "call-05", "call-", "call-x", "main-5", "xml-console-5", ""] {
            assert_eq!(number_of(not), None, "{not}");
        }
        assert!(is_call_label("call-3") && !is_call_label("main-3"));
    }

    #[test]
    fn the_page_path_carries_the_window_the_account_and_the_call() {
        assert_eq!(call_path(4, "me@example.org", "sid-1"), "index.html?view=call&window=4&acc=me%40example.org&call=sid-1");
        assert_eq!(call_path(7, "a b", "a@b|x/y"), "index.html?view=call&window=7&acc=a%20b&call=a%40b%7Cx%2Fy");
    }

    #[test]
    fn a_first_window_takes_the_default_size_where_the_system_puts_it() {
        assert_eq!(place(None, &[SCREEN]), (DEFAULT_SIZE.0, DEFAULT_SIZE.1, None));
        let nan = Rect::new(f64::NAN, 0.0, 600.0, 600.0);
        assert_eq!(place(Some(nan), &[SCREEN]), (DEFAULT_SIZE.0, DEFAULT_SIZE.1, None));
    }

    #[test]
    fn a_kept_window_comes_back_where_it_was() {
        let k = Rect::new(100.0, 80.0, 800.0, 600.0);
        assert_eq!(place(Some(k), &[SCREEN]), (800.0, 600.0, Some((100.0, 80.0))));
        // On the second screen too.
        let k = Rect::new(2000.0, 100.0, 700.0, 700.0);
        assert_eq!(place(Some(k), &[SCREEN, SECOND]), (700.0, 700.0, Some((2000.0, 100.0))));
    }

    #[test]
    fn a_window_kept_on_a_screen_now_gone_is_centred_by_the_system() {
        let k = Rect::new(2000.0, 100.0, 700.0, 700.0);
        assert_eq!(place(Some(k), &[SCREEN]), (700.0, 700.0, None));
        // Its title bar above the top of every screen: out of reach.
        let k = Rect::new(100.0, -200.0, 700.0, 700.0);
        assert_eq!(place(Some(k), &[SCREEN]).2, None);
    }

    #[test]
    fn a_kept_size_stays_within_the_bounds_and_the_screens() {
        let small = Rect::new(10.0, 10.0, 100.0, 100.0);
        assert_eq!(place(Some(small), &[SCREEN]), (MIN_SIZE.0, MIN_SIZE.1, Some((10.0, 10.0))));
        let huge = Rect::new(0.0, 0.0, 5000.0, 4000.0);
        let (w, h, _) = place(Some(huge), &[SCREEN, SECOND]);
        assert_eq!((w, h), (1920.0, 1080.0));
        // No screens known: the bounds alone.
        assert_eq!(place(Some(huge), &[]), (5000.0, 4000.0, None));
    }

    #[test]
    fn the_tile_goes_to_the_nearest_corner() {
        let tile = |x, y| Rect::new(x, y, TILE_SIZE.0, TILE_SIZE.1);
        assert_eq!(nearest_corner(tile(10.0, 10.0), SCREEN), Corner::TopLeft);
        assert_eq!(nearest_corner(tile(1500.0, 20.0), SCREEN), Corner::TopRight);
        assert_eq!(nearest_corner(tile(30.0, 900.0), SCREEN), Corner::BottomLeft);
        assert_eq!(nearest_corner(tile(1700.0, 800.0), SCREEN), Corner::BottomRight);
        // On the second screen, its own corners.
        assert_eq!(nearest_corner(tile(1950.0, 900.0), SECOND), Corner::BottomLeft);
    }

    #[test]
    fn the_tile_sits_a_margin_in_from_the_corner() {
        assert_eq!(corner_spot(SCREEN, Corner::TopLeft, TILE_SIZE), (16.0, 16.0));
        assert_eq!(corner_spot(SCREEN, Corner::BottomRight, TILE_SIZE), (1920.0 - 288.0 - 16.0, 1080.0 - 162.0 - 16.0));
        assert_eq!(corner_spot(SECOND, Corner::TopRight, TILE_SIZE), (1920.0 + 1280.0 - 288.0 - 16.0, 16.0));
        // A screen smaller than the tile: its top left, never off it.
        let tiny = Rect::new(0.0, 0.0, 100.0, 100.0);
        assert_eq!(corner_spot(tiny, Corner::BottomRight, TILE_SIZE), (16.0, 16.0));
    }

    #[test]
    fn a_window_is_on_the_screen_that_holds_its_middle() {
        assert_eq!(screen_of(Rect::new(2100.0, 50.0, 300.0, 300.0), &[SCREEN, SECOND]), Some(SECOND));
        assert_eq!(screen_of(Rect::new(-5000.0, 0.0, 10.0, 10.0), &[SCREEN, SECOND]), Some(SCREEN));
        assert_eq!(screen_of(Rect::new(0.0, 0.0, 10.0, 10.0), &[]), None);
    }

    #[test]
    fn a_close_waits_for_the_page_once_it_is_up() {
        assert_eq!(close_step(true, false), CloseStep::AskPage);
        assert_eq!(close_step(false, false), CloseStep::Close);
        assert_eq!(close_step(true, true), CloseStep::Close);
    }

    #[test]
    fn a_window_going_unreleased_hangs_its_call_up() {
        let r = Registry::new();
        r.add("call-2", "k1", "me@x", "s1", false);
        r.add("call-3", "k2", "me@x", "s2", true);
        assert_eq!(r.label_of("k2").as_deref(), Some("call-3"));
        assert_eq!(r.label_of("nope"), None);
        assert!(r.attach("call-2").is_some_and(|e| e.attached && e.key == "k1"));
        assert!(r.attach("main").is_none());
        assert!(r.release("call-2"));
        assert!(!r.release("call-9"));
        let (e, hang) = r.gone("call-2").unwrap();
        assert!(e.released);
        assert_eq!(hang, None);
        let (e, hang) = r.gone("call-3").unwrap();
        assert!(e.pinned);
        assert_eq!(hang, Some(("me@x".to_owned(), "s2".to_owned(), Ending::Hangup)));
        assert!(r.gone("call-3").is_none());
        assert!(r.labels().is_empty());
    }

    #[test]
    fn a_window_going_with_a_decline_left_to_the_shell_rejects_its_call() {
        // The page's decline the main window did not take.
        let r = Registry::new();
        r.add("call-5", "k5", "me@x", "s5", false);
        assert!(r.with("call-5", |e| e.ending = Ending::from_action(Some("reject"))).is_some());
        let (_, hang) = r.gone("call-5").unwrap();
        assert_eq!(hang.map(|h| h.2.method()), Some("reject"));
        assert_eq!(Ending::from_action(Some("hangup")).method(), "hangup");
        assert_eq!(Ending::from_action(Some("drop tables")), Ending::Hangup);
        assert_eq!(Ending::from_action(None), Ending::Hangup);
    }

    #[test]
    fn the_ids_a_page_hands_over_are_capped() {
        // Ids past their caps are refused.
        assert!(ids_fit("k1", "me@x", "s1"));
        assert!(ids_fit("k1", "", "s1"));
        assert!(!ids_fit(" ", "me@x", "s1"));
        assert!(!ids_fit("k1", "me@x", ""));
        let long = "x".repeat(MAX_ID + 1);
        assert!(!ids_fit(&long, "me@x", "s1"));
        assert!(!ids_fit("k1", &long, "s1"));
        assert!(!ids_fit("k1", "me@x", &long));
        assert!(ids_fit(&"x".repeat(MAX_ID), "me@x", "s1"));
    }

    #[test]
    fn an_entry_changes_in_place() {
        let r = Registry::default();
        r.add("call-4", "k", "a", "s", false);
        assert_eq!(
            r.with("call-4", |e| {
                e.mini = true;
                e.frame = Some(SCREEN);
                1
            }),
            Some(1)
        );
        let e = r.get("call-4").unwrap();
        assert!(e.mini && e.frame == Some(SCREEN));
        assert_eq!(r.with("call-5", |_| ()), None);
        assert_eq!(r.labels(), vec!["call-4".to_owned()]);
    }

    #[test]
    fn a_window_made_bare_draws_its_title_bar_except_as_the_tile() {
        let r = Registry::default();
        r.add("call-6", "k", "a", "s", false);
        // Made with the system's frame (Windows, macOS, the setting on).
        let e = r.get("call-6").unwrap();
        assert!(!e.bare && !e.draws_title_bar() && e.decorated());
        // Made without it (Linux): the page's title bar, and no frame back
        // from the tile, which draws none.
        r.with("call-6", |e| e.bare = true);
        let e = r.get("call-6").unwrap();
        assert!(e.draws_title_bar() && !e.decorated());
        r.with("call-6", |e| e.mini = true);
        let e = r.get("call-6").unwrap();
        assert!(!e.draws_title_bar() && !e.decorated());
        r.with("call-6", |e| e.mini = false);
        assert!(r.get("call-6").unwrap().draws_title_bar());
    }

    #[test]
    fn the_registry_survives_a_poisoned_lock() {
        let r = Registry::new();
        let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            let _held = r.windows.lock();
            panic!("poisoned on purpose");
        }));
        r.add("call-2", "k", "a", "s", false);
        assert!(r.get("call-2").is_some());
    }

    #[test]
    fn what_is_kept_goes_to_its_file_and_back() {
        let k = Kept {
            frame: Some(Rect::new(-120.5, 40.0, 800.0, 600.0)),
            pinned: true,
        };
        assert_eq!(kept_from_json(&kept_json(&k)), k);
        let k = Kept { frame: None, pinned: false };
        assert_eq!(kept_from_json(&kept_json(&k)), k);
        assert_eq!(kept_from_json(r#"{ "x" : 1e2, "y":2, "width":3.5, "height":4 }"#).frame, Some(Rect::new(100.0, 2.0, 3.5, 4.0)));
        // Anything else is the defaults.
        for bad in ["", "nonsense", r#"{"x":1,"y":2}"#, r#"{"x":"1","y":2,"width":3,"height":4}"#, r#"{"pinned":"yes"}"#] {
            assert_eq!(kept_from_json(bad), Kept::default(), "{bad}");
        }
    }

    #[test]
    fn on_wayland_the_size_is_kept_and_the_place_is_not() {
        let before = Some(Rect::new(300.0, 200.0, 640.0, 480.0));
        let seen = Rect::new(0.0, 0.0, 800.0, 600.0);
        assert_eq!(frame_seen(seen, before, false), Rect::new(300.0, 200.0, 800.0, 600.0));
        assert_eq!(frame_seen(seen, before, true), seen);
        assert_eq!(frame_seen(seen, None, false), seen, "nothing kept before: as seen");
    }

    #[test]
    fn a_ring_on_a_mac_comes_up_in_front_without_the_keyboard() {
        assert_eq!(showing(true, true, true), Showing { focus: false, front_quietly: true, bounce: true });
        // A call we placed takes the focus, as everywhere.
        assert_eq!(showing(true, false, true), Showing { focus: true, front_quietly: false, bounce: false });
        // Elsewhere a ring comes up with the focus, as before.
        assert_eq!(showing(true, true, false), Showing { focus: true, front_quietly: false, bounce: false });
        // A call found running (the page reloaded) is not raised at all.
        assert_eq!(showing(false, true, true), Showing { focus: false, front_quietly: false, bounce: false });
    }
}
