//! The XML console's own windows, one per account (the page's
//! `state/xml-console-window.ts`).
//!
//! On the desktop the console is not a sheet over the chat but a second
//! window, `xml-console-<hash of the account>`, loading the same page as
//! `index.html?view=xml-console&acc=...`, which draws the console and nothing
//! else. That window gets no backend of its own and no `tacky://frames`
//! events: its capability (`capabilities/xml-console.json`) allows it two
//! commands, `xml_console_attach` and `xml_console_detach`, and nothing of
//! the core's, so it cannot listen to the main window's frames or send the
//! backend anything. It attaches with a channel, the shell turns the
//! account's console on (`account xml_console -enabled 1`) and from then on
//! every `account <XmlConsole>` of that account goes down that channel
//! instead of to the main window. The window going away turns the console
//! off again (`app.rs`).
//!
//! Which account a window is for is the shell's to say, kept here when it
//! made the window: the page never names it to attach, so a console window
//! can only turn on the console of the account it was opened for.
//!
//! Plain `std`, generic over the sink, so `make test-shell` runs its tests
//! without a webview.

use std::collections::BTreeMap;
use std::sync::Mutex;

/// The start of every console window's label.
pub const LABEL_PREFIX: &str = "xml-console-";

/// The window label for an account: the prefix and a 64-bit FNV-1a of the
/// address in hex. A label allows only letters, digits and `-/:_`, which an
/// address need not keep to; the hash is the same in every run, so an account
/// always gets the same window.
pub fn label_for(acc: &str) -> String {
    let mut h: u64 = 0xcbf2_9ce4_8422_2325;
    for b in acc.bytes() {
        h ^= u64::from(b);
        h = h.wrapping_mul(0x0000_0100_0000_01b3);
    }
    format!("{LABEL_PREFIX}{h:016x}")
}

/// Whether a window label is a console window's.
pub fn is_console_label(label: &str) -> bool {
    label.starts_with(LABEL_PREFIX)
}

/// The page a console window loads, relative to the app's root.
pub fn console_path(acc: &str) -> String {
    format!("index.html?view=xml-console&acc={}", percent_encode(acc))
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

/// The account of an `["event","account","XmlConsole",{...,"acc":"...",...}]`
/// frame, None for every other frame. The argument object is walked key by
/// key, so an `acc` inside the element's text (`xml`) is never taken for it.
pub fn xml_console_acc(frame: &str) -> Option<String> {
    let rest = frame.trim_start().strip_prefix('[')?.trim_start();
    let rest = rest.strip_prefix("\"event\"")?.trim_start().strip_prefix(',')?.trim_start();
    let rest = rest.strip_prefix("\"account\"")?.trim_start().strip_prefix(',')?.trim_start();
    let rest = rest.strip_prefix("\"XmlConsole\"")?.trim_start().strip_prefix(',')?.trim_start();
    let mut s = Scanner { b: rest.as_bytes(), i: 0 };
    s.eat(b'{')?;
    loop {
        s.ws();
        if s.peek()? == b'}' {
            return None;
        }
        let key = s.string()?;
        s.ws();
        s.eat(b':')?;
        s.ws();
        if key == "acc" {
            return if s.peek()? == b'"' { s.string() } else { None };
        }
        s.skip_value()?;
        s.ws();
        match s.peek()? {
            b',' => s.i += 1,
            _ => return None,
        }
    }
}

/// Just enough of a JSON reader for `xml_console_acc`.
struct Scanner<'a> {
    b: &'a [u8],
    i: usize,
}

impl Scanner<'_> {
    fn peek(&self) -> Option<u8> {
        self.b.get(self.i).copied()
    }

    fn ws(&mut self) {
        while matches!(self.peek(), Some(b' ' | b'\t' | b'\n' | b'\r')) {
            self.i += 1;
        }
    }

    fn eat(&mut self, c: u8) -> Option<()> {
        if self.peek()? == c {
            self.i += 1;
            Some(())
        } else {
            None
        }
    }

    /// A string, its escapes undone.
    fn string(&mut self) -> Option<String> {
        self.eat(b'"')?;
        let mut out: Vec<u8> = Vec::new();
        loop {
            let c = self.peek()?;
            self.i += 1;
            match c {
                b'"' => return String::from_utf8(out).ok(),
                b'\\' => {
                    let e = self.peek()?;
                    self.i += 1;
                    match e {
                        b'"' | b'\\' | b'/' => out.push(e),
                        b'b' => out.push(8),
                        b'f' => out.push(12),
                        b'n' => out.push(b'\n'),
                        b'r' => out.push(b'\r'),
                        b't' => out.push(b'\t'),
                        b'u' => {
                            let mut cp = self.hex4()?;
                            if (0xD800..0xDC00).contains(&cp) {
                                // A surrogate pair, the second half escaped too.
                                self.eat(b'\\')?;
                                self.eat(b'u')?;
                                let lo = self.hex4()?;
                                if !(0xDC00..0xE000).contains(&lo) {
                                    return None;
                                }
                                cp = 0x10000 + ((cp - 0xD800) << 10) + (lo - 0xDC00);
                            }
                            let ch = char::from_u32(cp)?;
                            let mut buf = [0u8; 4];
                            out.extend_from_slice(ch.encode_utf8(&mut buf).as_bytes());
                        }
                        _ => return None,
                    }
                }
                _ => out.push(c),
            }
        }
    }

    fn hex4(&mut self) -> Option<u32> {
        let h = self.b.get(self.i..self.i + 4)?;
        self.i += 4;
        u32::from_str_radix(std::str::from_utf8(h).ok()?, 16).ok()
    }

    /// Past one value of any kind.
    fn skip_value(&mut self) -> Option<()> {
        match self.peek()? {
            b'"' => self.string().map(|_| ()),
            b'{' | b'[' => {
                let mut depth = 0usize;
                loop {
                    match self.peek()? {
                        b'"' => {
                            self.string()?;
                            continue;
                        }
                        b'{' | b'[' => depth += 1,
                        b'}' | b']' => {
                            depth -= 1;
                            if depth == 0 {
                                self.i += 1;
                                return Some(());
                            }
                        }
                        _ => {}
                    }
                    self.i += 1;
                }
            }
            _ => {
                while !matches!(self.peek()?, b',' | b'}' | b']') {
                    self.i += 1;
                }
                Some(())
            }
        }
    }
}

struct Entry<S> {
    acc: String,
    sink: Option<S>,
}

/// The console windows there are: each one's account, and once its page has
/// attached, the sink its account's console events go to.
pub struct Consoles<S> {
    windows: Mutex<BTreeMap<String, Entry<S>>>,
}

impl<S: Clone> Default for Consoles<S> {
    fn default() -> Self {
        Self::new()
    }
}

impl<S: Clone> Consoles<S> {
    pub const fn new() -> Self {
        Self { windows: Mutex::new(BTreeMap::new()) }
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, BTreeMap<String, Entry<S>>> {
        self.windows.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// The account's window: its label, and true when it is new (and the
    /// caller is to make it), false when there is one already (to be
    /// focused).
    pub fn open(&self, acc: &str) -> (String, bool) {
        let label = label_for(acc);
        let mut w = self.lock();
        if w.contains_key(&label) {
            return (label, false);
        }
        w.insert(label.clone(), Entry { acc: acc.to_owned(), sink: None });
        (label, true)
    }

    /// A window's page attaching: its account, or None for a label the shell
    /// did not make. A page loaded again attaches again, its new sink in
    /// place of the old.
    pub fn attach(&self, label: &str, sink: S) -> Option<String> {
        let mut w = self.lock();
        let e = w.get_mut(label)?;
        e.sink = Some(sink);
        Some(e.acc.clone())
    }

    /// A window's page letting go: its account, when it was attached.
    pub fn detach(&self, label: &str) -> Option<String> {
        let mut w = self.lock();
        let e = w.get_mut(label)?;
        e.sink.take().map(|_| e.acc.clone())
    }

    /// A window gone: its account, and whether its page had attached (and
    /// the console is to be turned off).
    pub fn remove(&self, label: &str) -> Option<(String, bool)> {
        self.lock().remove(label).map(|e| (e.acc, e.sink.is_some()))
    }

    /// Every console window's label.
    pub fn labels(&self) -> Vec<String> {
        self.lock().keys().cloned().collect()
    }

    /// Where a frame goes instead of the main window: the sinks of the
    /// account's console window when it is an `account <XmlConsole>` of an
    /// account whose window has attached, None for every other frame.
    pub fn route(&self, frame: &str) -> Option<Vec<S>> {
        // Cheap before the walk: almost no frame is one.
        if !frame.contains("\"XmlConsole\"") {
            return None;
        }
        let acc = xml_console_acc(frame)?;
        let w = self.lock();
        let sinks: Vec<S> = w.values().filter(|e| e.acc == acc).filter_map(|e| e.sink.clone()).collect();
        (!sinks.is_empty()).then_some(sinks)
    }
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
    fn the_console_windows_survive_a_poisoned_lock() {
        let c: Consoles<u32> = Consoles::new();
        poison(&c.windows);
        let (label, new) = c.open("ann@another.im");
        assert!(new);
        assert_eq!(c.labels(), vec![label]);
    }

    #[test]
    fn escapes_are_read_as_json_reads_them_and_anything_else_names_no_account() {
        let ev = |args: &str| xml_console_acc(&format!(r#"["event","account","XmlConsole",{args}]"#));
        // Every escape in a key before the account is passed over, and the
        // account's own are undone, a surrogate pair included.
        assert_eq!(ev(r#"{"k\"\\\/\b\f\n\r\t\u0041":1,"acc":"\u0061nn\u00e9\ud83d\ude00@x"}"#).as_deref(), Some("anné😀@x"));
        assert_eq!(ev(r#"{"xml":"<a/>"}"#), None, "no account");
        assert_eq!(ev(r#"{"acc":5}"#), None, "not a string");
        assert_eq!(ev(r#"{"acc":"\q"}"#), None, "no such escape");
        assert_eq!(ev(r#"{"acc":"\ud83d"}"#), None, "half a pair");
        assert_eq!(ev(r#"{"acc":"\ud83d\u0041"}"#), None, "not a low half");
        assert_eq!(ev(r#"{"acc":"\udc00"}"#), None, "a lone low half is no character");
        assert_eq!(ev(r#"{"acc":"\uzzzz"}"#), None, "not hex");
        assert_eq!(ev(r#"{"acc":"\u00"#), None, "cut short");
        let c: Consoles<u32> = Consoles::default();
        assert!(c.labels().is_empty());
    }

    #[test]
    fn a_label_is_stable_valid_and_per_account() {
        let a = label_for("ann@another.im");
        assert_eq!(a, label_for("ann@another.im"));
        assert_ne!(a, label_for("bob@another.im"));
        assert!(is_console_label(&a));
        assert!(!is_console_label("main"));
        assert_eq!(a.len(), LABEL_PREFIX.len() + 16);
        assert!(a.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-'));
        // FNV-1a of the empty string is its offset basis.
        assert_eq!(label_for(""), "xml-console-cbf29ce484222325");
    }

    #[test]
    fn the_page_names_the_account_encoded() {
        assert_eq!(console_path("ann@another.im"), "index.html?view=xml-console&acc=ann%40another.im");
        assert_eq!(console_path("a b&c=d#é"), "index.html?view=xml-console&acc=a%20b%26c%3Dd%23%C3%A9");
    }

    #[test]
    fn the_account_of_a_console_event_and_nothing_else() {
        let f = r#"["event","account","XmlConsole",{"acc":"ann@another.im","dir":"in","xml":"<a/>","bytes":4,"ts":1}]"#;
        assert_eq!(xml_console_acc(f).as_deref(), Some("ann@another.im"));
        // The account last, after an element that names one in its text.
        let f = r#"["event","account","XmlConsole",{"dir":"in","xml":"<x \"acc\":\"bob@x\" y='{['/>","bytes":4,"meta":{"acc":"no"},"list":[1,{"acc":"no"}],"ts":1,"acc":"ann@another.im"}]"#;
        assert_eq!(xml_console_acc(f).as_deref(), Some("ann@another.im"));
        // Escapes undone, a surrogate pair included.
        let f = r#"[ "event" , "account" , "XmlConsole" , { "acc" : "aé😀\/b" } ]"#;
        assert_eq!(xml_console_acc(f).as_deref(), Some("aé😀/b"));
        assert_eq!(xml_console_acc(r#"["event","account","Connected",{"acc":"ann@another.im"}]"#), None);
        assert_eq!(xml_console_acc(r#"["result",3,{"acc":"ann@another.im"}]"#), None);
        assert_eq!(xml_console_acc(r#"["event","account","XmlConsole",{"dir":"in"}]"#), None);
        assert_eq!(xml_console_acc(r#"["event","account","XmlConsole",{"acc":7}]"#), None);
        assert_eq!(xml_console_acc(r#"["event","account","XmlConsole",{"acc":"unterminated"#), None);
        assert_eq!(xml_console_acc("not a frame"), None);
    }

    #[test]
    fn a_window_is_made_once_and_focused_after() {
        let c: Consoles<u32> = Consoles::new();
        let (a, new) = c.open("ann@another.im");
        assert!(new);
        let (again, new) = c.open("ann@another.im");
        assert_eq!(again, a);
        assert!(!new);
        let (b, new) = c.open("bob@another.im");
        assert!(new);
        assert_ne!(a, b);
        assert_eq!(c.labels().len(), 2);
    }

    #[test]
    fn events_go_to_the_attached_window_of_their_account_only() {
        let c: Consoles<u32> = Consoles::new();
        let (a, _) = c.open("ann@another.im");
        let (b, _) = c.open("bob@another.im");
        let ann = r#"["event","account","XmlConsole",{"acc":"ann@another.im","dir":"in","xml":"<a/>"}]"#;
        let bob = r#"["event","account","XmlConsole",{"acc":"bob@another.im","dir":"in","xml":"<a/>"}]"#;
        // Not attached yet: the main window keeps them.
        assert_eq!(c.route(ann), None);
        assert_eq!(c.attach(&a, 1).as_deref(), Some("ann@another.im"));
        assert_eq!(c.route(ann), Some(vec![1]));
        assert_eq!(c.route(bob), None);
        assert_eq!(c.route(r#"["event","roster","Updated",{"acc":"ann@another.im"}]"#), None);
        // A label the shell never made gets nothing.
        assert_eq!(c.attach("xml-console-0000000000000000", 9), None);
        assert_eq!(c.attach("main", 9), None);
        // Loaded again: the new sink in place of the old.
        c.attach(&a, 2);
        assert_eq!(c.route(ann), Some(vec![2]));
        assert_eq!(c.detach(&a).as_deref(), Some("ann@another.im"));
        assert_eq!(c.detach(&a), None);
        assert_eq!(c.route(ann), None);
        c.attach(&b, 3);
        assert_eq!(c.remove(&b), Some(("bob@another.im".to_owned(), true)));
        assert_eq!(c.route(bob), None);
        assert_eq!(c.remove(&a), Some(("ann@another.im".to_owned(), false)));
        assert_eq!(c.remove(&a), None);
        assert!(c.labels().is_empty());
        // Gone, it is made anew.
        assert!(c.open("ann@another.im").1);
    }
}
