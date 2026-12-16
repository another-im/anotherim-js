//! The backend a push starts on Android while no activity is up: the same
//! libtacky, on the same store, with no WebView (docs/push.md, "Connected
//! by a push").
//!
//! The Tauri app makes its backend in its setup, which runs only when
//! MainActivity is created. For a push that wakes the process with no
//! activity, `PushConnectWorker.kt` starts a backend here, lets it connect and catch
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
//! already up. `stop` takes the backend out under the lock and marks the
//! stop (backend_handover.rs) before it lets the lock go; the destroy then
//! runs with no bound on a reaper thread, and the mark goes only once the
//! old backend is gone. `tacky_destroy`'s own two seconds are not enough
//! for that: past them a slower backend is left to finish by itself, still
//! closing the stores and streams (C-1). A start, the app's `adopt`
//! included, waits for the mark (`HANDOVER_WAIT`) before it makes or
//! takes a backend.
//!
//! # Started early by the activity
//!
//! A cold start of the app spends most of its first seconds in the
//! backend's own start (the interpreter and its packages), which the page
//! then waits for. MainActivity therefore starts the backend here at the
//! top of its `onCreate` (`startEarly`), on a thread of its own, so that
//! start runs while Tauri builds the app and the WebView loads the page,
//! and the setup adopts it as it would a push's. Until it is up, `adopt`
//! waits for it rather than make a second; what it said meanwhile (there
//! is no job polling it) goes to the page with the rest.
use std::collections::VecDeque;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Condvar, Mutex};
use std::time::{Duration, Instant};

use jni::objects::{JObject, JString};
use jni::sys::{jboolean, jlong, jstring, JNI_FALSE, JNI_TRUE};
use jni::JNIEnv;

use crate::Tacky;
use crate::backend_handover::Handover;
use crate::jni_util::{ret, string};

/// The headless backend while one runs.
static SLOT: Mutex<Option<Tacky>> = Mutex::new(None);

/// A stopped backend still being destroyed (`stop`); begun under SLOT's
/// lock, so whoever holds that lock and finds it clear finds the store free.
static HANDOVER: Handover = Handover::new();

/// How long a start (`start`, `adopt`) waits for a stop under way to end.
/// `adopt` runs in the app's setup on the main thread, so this is what the
/// main thread may wait at most for it; a destroy normally ends well
/// within it (the desktop's quit gives one ten seconds, app.rs
/// QUIT_WAIT_MS).
const HANDOVER_WAIT: Duration = Duration::from_secs(10);

/// How long `stop` holds its caller (a job's thread, never the main one)
/// for the destroy; past it the reaper goes on by itself, the mark kept.
const STOP_WAIT: Duration = Duration::from_secs(10);

/// Set once the app has taken the backend over: its frames go to the page
/// from then on, and the job's poll returns at once.
static ADOPTED: AtomicBool = AtomicBool::new(false);

/// The frames Kotlin has not polled yet, and the wake-up for its poll.
static FRAMES: Mutex<VecDeque<String>> = Mutex::new(VecDeque::new());
static ARRIVED: Condvar = Condvar::new();

/// Set by `wake`: the poll waiting now (or the next one) returns at once
/// with nothing, so a long-waiting session (ConnectedService's, which
/// polls for many seconds) looks at
/// its stop without a timer.
static WOKEN: AtomicBool = AtomicBool::new(false);

/// An early start under way (`start_early`), for `adopt` to wait for, and
/// whether the backend in the slot was started early (its queued frames
/// are the page's: nobody polls them).
static EARLY: Mutex<Early> = Mutex::new(Early { pending: false, started: false });
static EARLY_DONE: Condvar = Condvar::new();

struct Early {
    pending: bool,
    started: bool,
}

/// How long `adopt` waits for an early start: a backend's start, with room
/// for a slow phone; past it the app makes its own (which the profile lock
/// refuses only if the early one did come up after all).
const EARLY_WAIT: Duration = Duration::from_secs(30);

/// A job that stops polling (stopped by the system mid-run) must not let
/// the queue grow for as long as the backend lives: past this many, the
/// oldest go.
const FRAMES_MAX: usize = 4096;

fn queue_in(frames: &mut VecDeque<String>, frame: &str) {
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
    // Under the queue's lock, which `adopt` holds while it hands the queued
    // frames on: a frame never overtakes one queued before it.
    let mut frames = FRAMES.lock().unwrap_or_else(|e| e.into_inner());
    if ADOPTED.load(Ordering::SeqCst) {
        crate::app::to_page(frame);
    } else {
        queue_in(&mut frames, frame);
    }
}

/// SLOT's lock once no stop is under way, waiting up to `deadline` for one
/// to end; None when one still is at the deadline.
fn slot_when_stopped(deadline: Instant) -> Option<std::sync::MutexGuard<'static, Option<Tacky>>> {
    loop {
        let slot = SLOT.lock().unwrap_or_else(|e| e.into_inner());
        if !HANDOVER.stopping() {
            return Some(slot);
        }
        drop(slot);
        if !HANDOVER.wait_clear_until(deadline) {
            return None;
        }
    }
}

fn start(app_data: PathBuf, app_cache: PathBuf) -> Result<(), String> {
    // Never beside a backend still being destroyed on the same store (C-1).
    let mut slot = slot_when_stopped(Instant::now() + HANDOVER_WAIT).ok_or_else(|| "the last backend is still stopping".to_owned())?;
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

/// The activity's start, before Tauri's: the backend started on a thread
/// of its own, marked pending first so the setup's `adopt` waits for it.
/// False when none was started (one runs, or the app's own is up).
fn start_early(app_data: PathBuf, app_cache: PathBuf) -> bool {
    {
        let slot = SLOT.lock().unwrap_or_else(|e| e.into_inner());
        if slot.is_some() || ADOPTED.load(Ordering::SeqCst) || crate::app::app_up() {
            return false;
        }
        let mut early = EARLY.lock().unwrap_or_else(|e| e.into_inner());
        if early.pending {
            return false;
        }
        early.pending = true;
        early.started = false;
    }
    let spawned = std::thread::Builder::new().name("anotherim-early".to_owned()).spawn(move || {
        let started = match start(app_data, app_cache) {
            Ok(()) => true,
            Err(e) => {
                eprintln!("anotherim: the early backend did not start: {e}");
                false
            }
        };
        let mut early = EARLY.lock().unwrap_or_else(|e| e.into_inner());
        early.pending = false;
        early.started = started;
        EARLY_DONE.notify_all();
    });
    if spawned.is_err() {
        let mut early = EARLY.lock().unwrap_or_else(|e| e.into_inner());
        early.pending = false;
        EARLY_DONE.notify_all();
        return false;
    }
    true
}

/// The app's setup, on Android: the headless backend, if one runs, now the
/// app's. Called after the app has published its handle, so frames that
/// arrive from here on have a page route to take. An early start still
/// under way is waited for (EARLY_WAIT at most); the frames it queued go
/// to the page, a push job's (which it polled) do not.
pub fn adopt() -> Option<Tacky> {
    // On the main thread: the stop's wait bounded from here (C-1).
    let deadline = Instant::now() + HANDOVER_WAIT;
    let early = {
        let guard = EARLY.lock().unwrap_or_else(|e| e.into_inner());
        let (mut guard, _) = EARLY_DONE
            .wait_timeout_while(guard, EARLY_WAIT, |e| e.pending)
            .unwrap_or_else(|e| e.into_inner());
        std::mem::replace(&mut guard.started, false)
    };
    // A stop under way: the app makes its own only once the old backend is
    // gone. Past the bound (a destroy that hangs) it goes on, and libtacky's
    // profile lock keeps the new one off the store while the old holds it.
    let Some(mut slot) = slot_when_stopped(deadline) else {
        eprintln!("anotherim: the headless backend is still stopping after {HANDOVER_WAIT:?}; starting the app's own");
        return None;
    };
    let tacky = slot.take()?;
    let mut frames = FRAMES.lock().unwrap_or_else(|e| e.into_inner());
    ADOPTED.store(true, Ordering::SeqCst);
    for frame in frames.drain(..) {
        if early {
            crate::app::to_page(&frame);
        }
    }
    drop(frames);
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
    // Taken out and the stop marked under the lock: a start that gets the
    // lock after this waits for the mark, not for the lock (the main
    // thread's `adopt` among them, which must not wait on a destroy
    // without a bound).
    let tacky = {
        let mut slot = SLOT.lock().unwrap_or_else(|e| e.into_inner());
        let tacky = slot.take();
        if tacky.is_some() {
            HANDOVER.begin();
        }
        tacky
    };
    FRAMES.lock().unwrap_or_else(|e| e.into_inner()).clear();
    let Some(tacky) = tacky else { return };
    // Destroyed with no bound (`tacky_destroy`'s two seconds leave a slower
    // backend running): the mark goes once the backend is truly gone. On a
    // thread of its own, so a destroy that hangs holds the mark, not the
    // caller past STOP_WAIT.
    let (tx, rx) = std::sync::mpsc::channel::<Tacky>();
    let reaper = std::thread::Builder::new().name("anotherim-reap".to_owned()).spawn(move || {
        if let Ok(tacky) = rx.recv() {
            tacky.destroy_waiting(0);
            HANDOVER.end();
        }
    });
    match reaper {
        Ok(_) => {
            if let Err(std::sync::mpsc::SendError(tacky)) = tx.send(tacky) {
                tacky.destroy_waiting(0);
                HANDOVER.end();
            } else if !HANDOVER.wait_clear(STOP_WAIT) {
                eprintln!("anotherim: the headless backend is still stopping after {STOP_WAIT:?}");
            }
        }
        Err(_) => {
            tacky.destroy_waiting(0);
            HANDOVER.end();
        }
    }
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

/// Start the backend early, for the activity being created (see "Started
/// early by the activity"): true when a start is under way.
#[unsafe(no_mangle)]
pub extern "system" fn Java_im_another_messenger_HeadlessBackend_startEarly(mut env: JNIEnv, _this: JObject, data: JString, cache: JString) -> jboolean {
    let (data, cache) = (string(&mut env, &data), string(&mut env, &cache));
    flag(start_early(PathBuf::from(data), PathBuf::from(cache)))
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
/// the destroy (STOP_WAIT at most; a start waits for the rest), so Kotlin
/// calls it off the main thread.
#[unsafe(no_mangle)]
pub extern "system" fn Java_im_another_messenger_HeadlessBackend_stop(_env: JNIEnv, _this: JObject) {
    stop();
}
