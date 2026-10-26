//! The backend's frames on their way to the page, a run of them per event.
//!
//! Each frame used to be its own `emit_to`: Tauri quoted the frame into a
//! JSON string, wrapped it in a script and evaluated that script in the
//! webview, so every frame was one evaluation -- on Android one
//! `evaluateJavascript`, a hop to the UI thread and a script compiled
//! afresh -- and the page parsed the frame out of the string again. A
//! catch-up is thousands of frames (the user, 2026-10-12: 4,242 stanzas,
//! each a message's `<New>`, `<Tail>` and `chatlist <Item>` or a receipt's
//! `<Status>`, and with the XML console open an `<XmlConsole>` more), and
//! one stanza's frames come from the backend within microseconds of each
//! other. Now the frames that arrive within [`GATHER`] of the first go as
//! one event, a JSON array with each frame in it as the backend wrote it:
//! one evaluation for the run, no quoting, no second parse, and the page's
//! work for the run in one task. The order is the backend's.
//!
//! A frame that is not JSON (a backend bug) goes in as a JSON string, so
//! the page reports it as it always did and the rest of the run is read.
//!
//! Plain `std`, so `make test-shell` runs its tests without a webview;
//! `app.rs` is the front, and checks a frame with serde_json.

use std::sync::{Condvar, Mutex};
use std::time::Duration;

/// How long a run gathers after its first frame: well under a frame of the
/// page's, long enough for one stanza's frames (and a burst's) to go
/// together.
pub const GATHER: Duration = Duration::from_millis(4);

/// The most bytes one event carries; a longer run goes as several, in order.
/// A frame longer than this goes alone.
pub const MAX_EVENT_BYTES: usize = 512 * 1024;

/// The frames waiting for the page (with whatever goes along with each:
/// `app.rs` queues the window a frame is for). `push` from the backend's
/// thread, `take` from the thread that emits them.
pub struct FrameQueue<T = String> {
    frames: Mutex<Vec<T>>,
    ready: Condvar,
}

impl<T> Default for FrameQueue<T> {
    fn default() -> Self {
        Self::new()
    }
}

impl<T> FrameQueue<T> {
    pub const fn new() -> Self {
        Self { frames: Mutex::new(Vec::new()), ready: Condvar::new() }
    }

    /// Queue a frame. Never blocks for longer than the lock, as the
    /// backend's emit callback must not.
    pub fn push(&self, frame: T) {
        let mut frames = self.frames.lock().unwrap_or_else(|e| e.into_inner());
        frames.push(frame);
        if frames.len() == 1 {
            self.ready.notify_one();
        }
    }

    /// Wait for a frame, then `gather` more, and hand over every frame
    /// queued by then, oldest first.
    pub fn take(&self, gather: Duration) -> Vec<T> {
        {
            let mut frames = self.frames.lock().unwrap_or_else(|e| e.into_inner());
            while frames.is_empty() {
                frames = self.ready.wait(frames).unwrap_or_else(|e| e.into_inner());
            }
        }
        if !gather.is_zero() {
            std::thread::sleep(gather);
        }
        std::mem::take(&mut *self.frames.lock().unwrap_or_else(|e| e.into_inner()))
    }
}

/// The events for a run of frames: JSON arrays of at most `max_bytes` (but
/// at least one frame each), each frame as it came when `is_json` says it
/// is JSON, else as a JSON string.
pub fn events<S: AsRef<str>>(frames: impl IntoIterator<Item = S>, max_bytes: usize, is_json: impl Fn(&str) -> bool) -> Vec<String> {
    let mut out = Vec::new();
    let mut cur = String::new();
    for frame in frames {
        let frame = frame.as_ref();
        let quoted;
        let item = if is_json(frame) {
            frame
        } else {
            quoted = quote(frame);
            &quoted
        };
        if !cur.is_empty() && cur.len() + 1 + item.len() + 1 > max_bytes {
            cur.push(']');
            out.push(std::mem::take(&mut cur));
        }
        cur.push(if cur.is_empty() { '[' } else { ',' });
        cur.push_str(item);
    }
    if !cur.is_empty() {
        cur.push(']');
        out.push(cur);
    }
    out
}

/// `s` as a JSON string.
pub fn quote(s: &str) -> String {
    let mut out = String::with_capacity(s.len() + 2);
    out.push('"');
    for c in s.chars() {
        match c {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            // Control characters, and the two line separators a script
            // reads as line ends in older engines.
            c if (c as u32) < 0x20 || c == '\u{2028}' || c == '\u{2029}' => {
                out.push_str(&format!("\\u{:04x}", c as u32));
            }
            c => out.push(c),
        }
    }
    out.push('"');
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Arc;

    /// `m` poisoned, as a panic while it is held leaves it.
    fn poison<T>(m: &std::sync::Mutex<T>) {
        let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            let _held = m.lock();
            panic!("poisoned on purpose");
        }));
        assert!(m.is_poisoned());
    }

    #[test]
    fn a_queue_whose_lock_was_poisoned_still_hands_its_frames_over() {
        let q: FrameQueue = FrameQueue::new();
        poison(&q.frames);
        q.push("[1]".to_owned());
        assert_eq!(q.take(Duration::ZERO), vec!["[1]".to_owned()]);
        // Poisoned while a taker waits: it wakes to the frame all the same.
        let q = Arc::new(FrameQueue::new());
        let taker = {
            let q = Arc::clone(&q);
            std::thread::spawn(move || q.take(Duration::ZERO))
        };
        std::thread::sleep(Duration::from_millis(50));
        poison(&q.frames);
        q.push("[2]".to_owned());
        assert_eq!(taker.join().unwrap(), vec!["[2]".to_owned()]);
    }

    #[test]
    fn a_default_queue_is_an_empty_one() {
        let q: FrameQueue = FrameQueue::default();
        q.push("[1]".to_owned());
        assert_eq!(q.take(std::time::Duration::ZERO), vec!["[1]".to_owned()]);
    }

    /// Good enough for the tests: what the backend writes starts `[`.
    fn looks_json(f: &str) -> bool {
        f.starts_with('[') && f.ends_with(']')
    }

    #[test]
    fn a_run_is_one_array_of_the_frames_as_they_came_in_order() {
        let frames = vec![
            r#"["event","message","New",{"acc":"a","jid":"b"}]"#.to_owned(),
            r#"["event","message","Tail",{"acc":"a","jid":"b"}]"#.to_owned(),
            r#"["result",3,{"x":"é \" \\"}]"#.to_owned(),
        ];
        let got = events(frames.clone(), MAX_EVENT_BYTES, looks_json);
        assert_eq!(got, vec![format!("[{}]", frames.join(","))]);
        assert!(events(Vec::<String>::new(), MAX_EVENT_BYTES, looks_json).is_empty());
    }

    #[test]
    fn a_long_run_is_split_in_order_and_a_long_frame_goes_alone() {
        let f = |i: usize| format!(r#"["event","m","N",{{"i":{i}}}]"#);
        let frames: Vec<String> = (0..10).map(f).collect();
        // Room for three frames an event, brackets and commas included.
        let max = 3 * f(0).len() + 4;
        let got = events(frames.clone(), max, looks_json);
        assert_eq!(got.len(), 4);
        assert!(got.iter().all(|e| e.len() <= max));
        assert_eq!(got[0], format!("[{},{},{}]", f(0), f(1), f(2)));
        assert_eq!(got[3], format!("[{}]", f(9)));
        let big = format!(r#"["event","m","N",{{"x":"{}"}}]"#, "x".repeat(100));
        let got = events(vec![f(0), big.clone(), f(1)], 50, looks_json);
        assert_eq!(got, vec![format!("[{}]", f(0)), format!("[{big}]"), format!("[{}]", f(1))]);
    }

    #[test]
    fn a_frame_that_is_not_json_goes_as_a_string_beside_the_others() {
        let got = events(vec!["[1]".to_owned(), "not \"json\"\n".to_owned(), "[2]".to_owned()], MAX_EVENT_BYTES, looks_json);
        assert_eq!(got, vec![r#"[[1],"not \"json\"\n",[2]]"#.to_owned()]);
    }

    #[test]
    fn quote_escapes_what_json_and_a_script_need() {
        assert_eq!(quote("a\"b\\c"), r#""a\"b\\c""#);
        assert_eq!(quote("\u{1}\t\r\n"), r#""\u0001\t\r\n""#);
        assert_eq!(quote("x\u{2028}y\u{2029}"), r#""x\u2028y\u2029""#);
        assert_eq!(quote("ä 🦆"), "\"ä 🦆\"");
    }

    #[test]
    fn the_queue_hands_over_what_came_within_the_gather_in_order() {
        let q = Arc::new(FrameQueue::new());
        let (tx, rx) = std::sync::mpsc::channel();
        let taker = {
            let q = Arc::clone(&q);
            std::thread::spawn(move || {
                let mut seen = Vec::new();
                while seen.len() < 6 {
                    let run = q.take(Duration::from_millis(200));
                    tx.send(run.len()).unwrap();
                    seen.extend(run);
                }
                seen
            })
        };
        // One stanza's frames, microseconds apart: one run.
        for i in 0..3 {
            q.push(format!("[{i}]"));
        }
        assert_eq!(rx.recv_timeout(Duration::from_secs(5)).unwrap(), 3);
        // Another, after the first was handed over.
        for i in 3..6 {
            q.push(format!("[{i}]"));
        }
        assert_eq!(rx.recv_timeout(Duration::from_secs(5)).unwrap(), 3);
        let seen = taker.join().unwrap();
        assert_eq!(seen, (0..6).map(|i| format!("[{i}]")).collect::<Vec<_>>());
    }
}
