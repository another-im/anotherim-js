//! The start's timeline on the shell's side, for measuring it
//! (tools/perf/startup-webkit.py): with `ANOTHERIM_TRACE_START=1` each step
//! from the process's start to the backend's first frame is said on stderr
//! as `anotherim: start <step> +<ms>`, and the page is given the start time
//! (`window.__ANOTHERIM_TRACE_START__`, epoch milliseconds) so its own steps
//! (ui/src/startup-trace.ts) count from the same moment. Unset, nothing is
//! read twice and nothing said: one relaxed load per step.
//!
//! On Android, where nothing sets the process's environment and stderr goes
//! nowhere, the switch is the system property `debug.anotherim.trace` (`adb
//! shell setprop debug.anotherim.trace 1`, kept until the phone restarts),
//! read at every start, and the steps go to the system log under the tag
//! `anotherim-start`, so a cold start after an hour away can be measured on
//! the phone it is slow on (docs/android.md, "Timing a start").
//! Plain `std`, and bionic's log and property calls on Android.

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
    if switched_on() {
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
        say(&format!("anotherim: start {what} +{}", at.elapsed().as_millis()));
    }
}

#[cfg(not(target_os = "android"))]
fn switched_on() -> bool {
    std::env::var(VAR).is_ok_and(|v| v.trim() == "1")
}

#[cfg(not(target_os = "android"))]
fn say(line: &str) {
    eprintln!("{line}");
}

/// The property that turns it on, on Android.
#[cfg(target_os = "android")]
pub const PROPERTY: &str = "debug.anotherim.trace";

#[cfg(target_os = "android")]
mod bionic {
    use std::ffi::{c_char, c_int};
    unsafe extern "C" {
        pub fn __system_property_get(name: *const c_char, value: *mut c_char) -> c_int;
        pub fn __android_log_write(prio: c_int, tag: *const c_char, text: *const c_char) -> c_int;
    }
    /// PROP_VALUE_MAX in <sys/system_properties.h>.
    pub const PROP_VALUE_MAX: usize = 92;
    /// ANDROID_LOG_INFO in <android/log.h>.
    pub const INFO: c_int = 4;
}

#[cfg(target_os = "android")]
fn switched_on() -> bool {
    let name = std::ffi::CString::new(PROPERTY).expect("no NUL in the name");
    let mut value = [0 as std::ffi::c_char; bionic::PROP_VALUE_MAX];
    // SAFETY: a NUL-terminated name and a buffer of PROP_VALUE_MAX bytes, as
    // the call requires; it writes at most that many, NUL included.
    let n = unsafe { bionic::__system_property_get(name.as_ptr(), value.as_mut_ptr()) };
    if n <= 0 {
        return false;
    }
    // SAFETY: the call NUL-terminates what it wrote into the buffer.
    let v = unsafe { std::ffi::CStr::from_ptr(value.as_ptr()) };
    v.to_bytes() == b"1"
}

#[cfg(target_os = "android")]
fn say(line: &str) {
    let Ok(text) = std::ffi::CString::new(line) else { return };
    // SAFETY: two NUL-terminated strings that outlive the call.
    unsafe {
        bionic::__android_log_write(bionic::INFO, c"anotherim-start".as_ptr(), text.as_ptr());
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
