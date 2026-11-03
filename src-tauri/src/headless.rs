//! The backend a push starts on Android while no activity is up: the same
//! libtacky, on the same store, with no WebView (docs/push.md, "Connected
//! by a push").
//!
//! The Tauri app makes its backend in its setup, which runs only when
//! MainActivity is created. A push that wakes the process with no activity
//! used to show the sealed summary alone ("who and how many"). Now
//! `PushConnectWorker.kt` starts a backend here, lets it connect and catch
//! up, posts the real notices and stops it again. Kotlin drives it over JNI
//! (`HeadlessBackend.kt`) and reads its frames by polling, so the backend
//! thread never calls into Java for them.
//!
//! # One backend per store
//!
//! libtacky refuses a second backend on one profile (its profile lock), so
//! the two must never overlap. They do not: the slot below holds the one
//! headless backend, `start` refuses while the app's own runs (`app_up`,
//! read under the slot's lock), and the app's setup takes the headless one
//! over instead of making its own (`adopt`). A frame then goes to the page
//! as the app's own backend's would, and the job sees `adopted` and leaves
//! without stopping it: the activity gets a backend whose sessions are
//! already up. `stop` destroys under the lock, so a setup that comes during
//! a stop waits for the store to close and then makes its own.
use std::collections::VecDeque;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Condvar, Mutex};
use std::time::Duration;

use jni::objects::{JObject, JString};
use jni::sys::{jboolean, jlong, jstring, JNI_FALSE, JNI_TRUE};
use jni::JNIEnv;

use crate::Tacky;
use crate::jni_util::{ret, string};

/// The headless backend while one runs.
static SLOT: Mutex<Option<Tacky>> = Mutex::new(None);

/// Set once the app has taken the backend over: its frames go to the page
/// from then on, and the job's poll returns at once.
static ADOPTED: AtomicBool = AtomicBool::new(false);

/// The frames Kotlin has not polled yet, and the wake-up for its poll.
static FRAMES: Mutex<VecDeque<String>> = Mutex::new(VecDeque::new());
static ARRIVED: Condvar = Condvar::new();

/// Set by `wake`: the poll waiting now (or the next one) returns at once
/// with nothing, so a long-waiting session (ConnectedService's, which
/// polls for many seconds; the shell audit of 2026-11-03, A-7) looks at
/// its stop without a timer.
static WOKEN: AtomicBool = AtomicBool::new(false);

/// A job that stops polling (stopped by the system mid-run) must not let
/// the queue grow for as long as the backend lives: past this many, the
/// oldest go.
const FRAMES_MAX: usize = 4096;

fn queue(frame: &str) {
    let mut frames = FRAMES.lock().unwrap_or_else(|e| e.into_inner());
    if frames.len() >= FRAMES_MAX {
        frames.pop_front();
    }
    frames.push_back(frame.to_owned());
    ARRIVED.notify_all();
}

/// The backend's frames: the shell's own replies and the call surface's
/// events first, as for the app's backend; then the page once adopted, else
/// the queue Kotlin polls. On the backend thread.
fn on_frame(frame: &str) {
    if crate::app::shell_takes(frame) {
        return;
    }
    if ADOPTED.load(Ordering::SeqCst) {
        crate::app::to_page(frame);
    } else {
        queue(frame);
    }
}

fn start(app_data: PathBuf, app_cache: PathBuf) -> Result<(), String> {
    let mut slot = SLOT.lock().map_err(|_| "headless lock poisoned".to_owned())?;
    if slot.is_some() {
        return Err("a headless backend is running already".to_owned());
    }
    if ADOPTED.load(Ordering::SeqCst) || crate::app::app_up() {
        return Err("the app's own backend is up".to_owned());
    }
    FRAMES.lock().unwrap_or_else(|e| e.into_inner()).clear();
    let args = crate::app::headless_args(&app_data, &app_cache).map_err(|e| format!("the store's directories: {e}"))?;
    let argv: Vec<&str> = args.iter().map(String::as_str).collect();
    let tacky = Tacky::new(&argv, on_frame).map_err(|e| e.to_string())?;
    *slot = Some(tacky);
    Ok(())
}

/// The app's setup, on Android: the headless backend, if one runs, now the
/// app's. Called after the app has published its handle, so frames that
/// arrive from here on have a page route to take.
pub fn adopt() -> Option<Tacky> {
    let mut slot = SLOT.lock().unwrap_or_else(|e| e.into_inner());
    let tacky = slot.take()?;
    ADOPTED.store(true, Ordering::SeqCst);
    FRAMES.lock().unwrap_or_else(|e| e.into_inner()).clear();
    ARRIVED.notify_all();
    Some(tacky)
}

/// A frame to the headless backend, if one runs (`app::backend_send` falls
/// back to it while the app has none).
pub fn send(frame: &str) -> Option<Result<(), String>> {
    let slot = SLOT.lock().ok()?;
    let tacky = slot.as_ref()?;
    Some(if tacky.send(frame) { Ok(()) } else { Err("frame holds a NUL byte".to_owned()) })
}

fn stop() {
    let mut slot = SLOT.lock().unwrap_or_else(|e| e.into_inner());
    // Dropped under the lock: `Tacky::drop` is `tacky_destroy`, which closes
    // the streams and the stores, and an `adopt` waiting here must find the
    // profile free once it gets the lock.
    drop(slot.take());
    FRAMES.lock().unwrap_or_else(|e| e.into_inner()).clear();
}

fn poll(timeout: Duration) -> Option<String> {
    let frames = FRAMES.lock().unwrap_or_else(|e| e.into_inner());
    let (mut frames, _) = ARRIVED
        .wait_timeout_while(frames, timeout, |f| f.is_empty() && !ADOPTED.load(Ordering::SeqCst) && !WOKEN.load(Ordering::SeqCst))
        .unwrap_or_else(|e| e.into_inner());
    WOKEN.store(false, Ordering::SeqCst);
    frames.pop_front()
}

/// The poll waiting now, or the next one, returns at once. Set under the
/// queue's lock so a poll between its check and its wait cannot miss it.
fn wake() {
    let _frames = FRAMES.lock().unwrap_or_else(|e| e.into_inner());
    WOKEN.store(true, Ordering::SeqCst);
    ARRIVED.notify_all();
}

fn flag(b: bool) -> jboolean {
    if b { JNI_TRUE } else { JNI_FALSE }
}

/// Start the backend over the app's data and cache directories
/// (`Context.dataDir`, `cacheDir`): "" when it started, else why not.
#[unsafe(no_mangle)]
pub extern "system" fn Java_im_another_messenger_HeadlessBackend_start(mut env: JNIEnv, _this: JObject, data: JString, cache: JString) -> jstring {
    let (data, cache) = (string(&mut env, &data), string(&mut env, &cache));
    let out = match start(PathBuf::from(data), PathBuf::from(cache)) {
        Ok(()) => String::new(),
        Err(e) => e,
    };
    ret(&env, out)
}

/// One frame to the headless backend; false when none runs or the frame
/// holds a NUL.
#[unsafe(no_mangle)]
pub extern "system" fn Java_im_another_messenger_HeadlessBackend_send(mut env: JNIEnv, _this: JObject, frame: JString) -> jboolean {
    let frame = string(&mut env, &frame);
    flag(matches!(send(&frame), Some(Ok(()))))
}

/// The next frame, waiting up to `timeout_ms`; null when none came or the
/// app has adopted the backend.
#[unsafe(no_mangle)]
pub extern "system" fn Java_im_another_messenger_HeadlessBackend_poll(env: JNIEnv, _this: JObject, timeout_ms: jlong) -> jstring {
    match poll(Duration::from_millis(timeout_ms.max(0) as u64)) {
        Some(frame) => ret(&env, frame),
        None => std::ptr::null_mut(),
    }
}

/// The session's poll returns now (its service stopping).
#[unsafe(no_mangle)]
pub extern "system" fn Java_im_another_messenger_HeadlessBackend_wake(_env: JNIEnv, _this: JObject) {
    wake();
}

/// Whether the app has taken the backend over.
#[unsafe(no_mangle)]
pub extern "system" fn Java_im_another_messenger_HeadlessBackend_adopted(_env: JNIEnv, _this: JObject) -> jboolean {
    flag(ADOPTED.load(Ordering::SeqCst))
}

/// Whether the Tauri app (and so its backend) runs in this process.
#[unsafe(no_mangle)]
pub extern "system" fn Java_im_another_messenger_HeadlessBackend_appUp(_env: JNIEnv, _this: JObject) -> jboolean {
    flag(ADOPTED.load(Ordering::SeqCst) || crate::app::app_up())
}

/// Stop the headless backend, if one runs and the app has not taken it:
/// the streams and the stores closed, as the app's exit does. Blocks for
/// the destroy, so Kotlin calls it off the main thread.
#[unsafe(no_mangle)]
pub extern "system" fn Java_im_another_messenger_HeadlessBackend_stop(_env: JNIEnv, _this: JObject) {
    stop();
}
