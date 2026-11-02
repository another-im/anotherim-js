//! The start's timeline on the shell's side, for measuring it
//! (tools/perf/startup-webkit.py): with `ANOTHERIM_TRACE_START=1` each step
//! from the process's start to the backend's first frame is said on stderr
//! as `anotherim: start <step> +<ms>`, and the page is given the start time
//! (`window.__ANOTHERIM_TRACE_START__`, epoch milliseconds) so its own steps
//! (ui/src/startup-trace.ts) count from the same moment. Unset, nothing is
//! read twice and nothing said: one relaxed load per step.
//! Plain `std`.

use std::sync::OnceLock;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Instant, SystemTime, UNIX_EPOCH};

/// The switch, read once.
pub const VAR: &str = "ANOTHERIM_TRACE_START";

static ON: AtomicBool = AtomicBool::new(false);
static START: OnceLock<(Instant, u128)> = OnceLock::new();
static FIRST_FRAME: AtomicBool = AtomicBool::new(false);

/// At the top of `run`: whether the start is traced, and its moment.
pub fn begin() {
    if std::env::var(VAR).is_ok_and(|v| v.trim() == "1") {
        let epoch = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis()).unwrap_or(0);
        let _ = START.set((Instant::now(), epoch));
        ON.store(true, Ordering::Relaxed);
        step("run");
    }
}

/// One step, said with the milliseconds since `begin`.
pub fn step(what: &str) {
    if !ON.load(Ordering::Relaxed) {
        return;
    }
    if let Some((at, _)) = START.get() {
        eprintln!("anotherim: start {what} +{}", at.elapsed().as_millis());
    }
}

/// The backend's first frame for the page, once.
pub fn frame() {
    if ON.load(Ordering::Relaxed) && !FIRST_FRAME.swap(true, Ordering::Relaxed) {
        step("first-frame");
    }
}

/// The page's init script: the start's epoch milliseconds, or nothing.
pub fn init_script() -> String {
    match START.get() {
        Some((_, epoch)) if ON.load(Ordering::Relaxed) => format!("window.__ANOTHERIM_TRACE_START__ = {epoch};"),
        _ => String::new(),
    }
}
