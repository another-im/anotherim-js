//! The device's lock, heard on macOS and Windows (device_lock.rs says what
//! for, and what is sent): the system's sleep closes the messages' tier,
//! the screen's lock only holds the gate's prompt, and the person's return
//! after the wake brings it and calls off a close libtacky was still
//! holding back. Both platforms feed one [SleepLock].
//!
//! - macOS: the distributed notifications `com.apple.screenIsLocked` and
//!   `com.apple.screenIsUnlocked`, which the login window posts as the
//!   screen locks (the lock screen, the screen saver or the display's
//!   sleep where a password is asked) and is unlocked, and
//!   `NSWorkspaceWillSleepNotification` and `NSWorkspaceDidWakeNotification`
//!   on `NSWorkspace`'s own centre (not the distributed one), the system's
//!   sleep and wake. All come on the main thread's run loop, which is
//!   AppKit's.
//! - Windows: the main window's procedure is subclassed to hear
//!   `WM_WTSSESSION_CHANGE` (`WTSRegisterSessionNotification`: Win+L, a
//!   lock by policy or by the screen saver) and `WM_POWERBROADCAST`
//!   (`RegisterSuspendResumeNotification`: the suspend and the resume).
//!   The main window lives as long as the app: closing it to the tray
//!   hides it.
//!
//! - Linux: logind's `PrepareForSleep` on the system bus. No lock is kept on
//!   sleep here; the wake sends `conn network_changed` alone
//!   (device_lock.rs `linux_sleep_frame`), so a stream that died in the
//!   sleep is reconnected at once (the Flatpak has
//!   `--system-talk-name=org.freedesktop.login1` for it).
//!
//! Each request goes to the backend from a thread of its own, since the
//! shell's request waits for libtacky's answer and these hooks run on the
//! UI thread; the sleep's hook then waits for that answer, at most
//! `device_lock::SLEEP_WAIT_MS`, since the system sleeps as soon as the hook
//! returns (macos-4) and the answer comes on the backend's thread. Neither arm can be run here (the build host is Linux): the
//! macOS one is compiled and its observers seen registering on a Mac, the
//! Windows one compiled against x86_64-pc-windows-gnu.

use tauri::{AppHandle, Emitter};

use crate::device_lock::{self, Event, SleepLock, Step};

/// Listen for the screen's lock and the system's sleep, where the platform says them.
pub fn install(app: &AppHandle) {
    #[cfg(target_os = "macos")]
    mac::install(app.clone());
    #[cfg(target_os = "windows")]
    win::install(app);
    #[cfg(all(unix, not(target_os = "macos"), not(target_os = "android")))]
    {
        let _ = app;
        linux::install();
    }
    #[cfg(target_os = "android")]
    let _ = app;
}

/// logind's sleep and wake on the system bus, heard on a thread of its own.
#[cfg(all(unix, not(target_os = "macos"), not(target_os = "android")))]
mod linux {
    use zbus::MatchRule;
    use zbus::message::Type;

    pub fn install() {
        let spawned = std::thread::Builder::new().name("logind".into()).spawn(|| {
            let conn = match crate::bus::system() {
                Ok(c) => c,
                Err(err) => {
                    eprintln!("anotherim: no wake heard after a sleep: {err}");
                    return;
                }
            };
            let rule = MatchRule::builder()
                .msg_type(Type::Signal)
                .sender("org.freedesktop.login1")
                .and_then(|b| b.interface("org.freedesktop.login1.Manager"))
                .and_then(|b| b.member("PrepareForSleep"))
                .map(|b| b.build());
            let signals = match crate::bus::signals(&conn, rule) {
                Ok(it) => it,
                Err(err) => {
                    eprintln!("anotherim: no wake heard after a sleep: {err}");
                    return;
                }
            };
            for msg in signals {
                let Ok(msg) = msg else { continue };
                let Ok(start) = msg.body().deserialize::<bool>() else { continue };
                crate::lock_log::note(&format!("logind said PrepareForSleep({start})"));
                if let Some((module, method)) = crate::device_lock::linux_sleep_frame(start) {
                    let _ = crate::app::shell_request(module, method, "{}");
                }
            }
        });
        if let Err(err) = spawned {
            eprintln!("anotherim: no wake heard after a sleep: {err}");
        }
    }
}

/// The device's lock, as the shell keeps it (device_lock.rs [SleepLock]).
static LOCK: std::sync::Mutex<SleepLock> = std::sync::Mutex::new(SleepLock::new());

/// What the platform said: the pages told and libtacky asked as
/// [SleepLock] decides, and the wake's wait run on a thread of its own.
#[cfg_attr(not(any(target_os = "macos", target_os = "windows")), allow(dead_code))]
pub(crate) fn heard(app: &AppHandle, event: Event) {
    crate::lock_log::note(&format!("the device said {event:?}"));
    let steps = {
        let mut lock = LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let steps = lock.heard(event);
        device_lock::note_held(lock.held());
        steps
    };
    let answers = run(app, steps);
    // The sleep's close waited for, boundedly, before the hook returns and
    // the system goes on to sleep (device_lock.rs, SLEEP_WAIT_MS). The
    // answer comes on the backend's thread (`shell_takes`), never this one.
    if let Some(budget) = device_lock::wait_for(event).filter(|_| !answers.is_empty()) {
        let asked = answers.len();
        let (answered, waited) = device_lock::wait_answers(answers, budget);
        crate::lock_log::note(&format!("the sleep waited {waited} ms for libtacky: {answered} of {asked} answered"));
    }
}

/// The wake's wait is over (device_lock.rs [WAKE_SETTLE_MS]).
#[cfg_attr(not(any(target_os = "macos", target_os = "windows")), allow(dead_code))]
fn settled(app: &AppHandle, sleeps: u64) {
    let steps = {
        let mut lock = LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let steps = lock.settled(sleeps);
        device_lock::note_held(lock.held());
        steps
    };
    run(app, steps);
}

/// Carry out `steps`. Answers one receiver per libtacky ask, which hears
/// (or is dropped) once that ask has its answer.
#[cfg_attr(not(any(target_os = "macos", target_os = "windows")), allow(dead_code))]
fn run(app: &AppHandle, steps: Vec<Step>) -> Vec<std::sync::mpsc::Receiver<()>> {
    let mut answers = Vec::new();
    // The sleep's close, and the pages' `device-locked` with it, only where
    // the store has a main tier to close (device_lock.rs [device_lock::closes_main]):
    // `storage info` asked first, on a thread of its own as every request here;
    // the sleep's wait (SLEEP_WAIT_MS) covers both, the info and the close.
    let (module, method, args) = device_lock::request(device_lock::Change::Locked);
    let close = Step::Ask(module, method, args);
    let closing = steps.contains(&close);
    if closing {
        let app = app.clone();
        let (done, answer) = std::sync::mpsc::channel();
        answers.push(answer);
        std::thread::spawn(move || {
            let info = crate::app::shell_request("storage", "info", "{}").ok();
            let status = info.as_ref().and_then(|i| i.get("status")).and_then(|s| s.as_str());
            let split = info.as_ref().and_then(|i| i.get("split")).and_then(split_flag);
            if !device_lock::closes_main(status, split) {
                crate::lock_log::note(&format!("nothing to close: storage is {}, split {split:?}", status.unwrap_or("?")));
                let _ = done.send(());
                return;
            }
            run_one(&app, Step::Page(device_lock::PAGE_EVENT));
            if let Some(closed) = run_one(&app, close) {
                let _ = closed.recv();
            }
            let _ = done.send(());
        });
    }
    for step in steps {
        if closing && (step == close || step == Step::Page(device_lock::PAGE_EVENT)) {
            continue;
        }
        answers.extend(run_one(app, step));
    }
    answers
}

/// `storage info`'s `split` as the wire may give it: a bool, a number or "1"/"true".
#[cfg_attr(not(any(target_os = "macos", target_os = "windows")), allow(dead_code))]
fn split_flag(v: &serde_json::Value) -> Option<bool> {
    match v {
        serde_json::Value::Bool(b) => Some(*b),
        serde_json::Value::Number(n) => n.as_i64().map(|n| n != 0),
        serde_json::Value::String(s) => Some(s == "1" || s == "true"),
        _ => None,
    }
}

/// Carry out one step; a libtacky ask answers a receiver that hears (or is
/// dropped) once the ask has its answer.
#[cfg_attr(not(any(target_os = "macos", target_os = "windows")), allow(dead_code))]
fn run_one(app: &AppHandle, step: Step) -> Option<std::sync::mpsc::Receiver<()>> {
    match step {
        Step::Page(event) => {
            crate::lock_log::note(&format!("to the pages: {event}"));
            let _ = app.emit(event, ());
            None
        }
        Step::Ask(module, method, args) => {
            crate::lock_log::note(&format!("asking libtacky: {module} {method} {args}"));
            let (done, answer) = std::sync::mpsc::channel();
            std::thread::spawn(move || {
                match crate::app::shell_request(module, method, args) {
                    Ok(reply) => crate::lock_log::note(&format!("libtacky answered {module} {method} {args}: {reply}")),
                    Err(err) => {
                        crate::lock_log::note(&format!("libtacky refused {module} {method} {args}: {err}"));
                        eprintln!("anotherim: {module} {method} {args} on the device's sleep or wake: {err}");
                    }
                }
                let _ = done.send(());
            });
            Some(answer)
        }
        Step::Settle(sleeps) => {
            let app = app.clone();
            std::thread::spawn(move || {
                std::thread::sleep(std::time::Duration::from_millis(device_lock::WAKE_SETTLE_MS));
                settled(&app, sleeps);
            });
            None
        }
    }
}

/// Whether the screen is locked now, as last heard (device_lock.rs): the
/// storage gate holds its prompt while it is. Always false on Linux, which
/// hears nothing.
#[tauri::command]
pub fn device_screen_locked() -> bool {
    device_lock::screen_locked()
}

#[cfg(target_os = "macos")]
mod mac {
    use std::ptr::NonNull;

    use block2::RcBlock;
    use objc2_app_kit::{NSWorkspace, NSWorkspaceDidWakeNotification, NSWorkspaceWillSleepNotification};
    use objc2_foundation::{NSDistributedNotificationCenter, NSNotification, NSNotificationCenter, NSNotificationName, NSString};
    use tauri::AppHandle;

    use crate::device_lock::{self, MAC_LOCKED, MAC_UNLOCKED};

    pub fn install(app: AppHandle) {
        observe_all(move |event| super::heard(&app, event));
        if crate::app::tracing() {
            eprintln!("anotherim: observing the screen's lock and the Mac's sleep and wake");
        }
    }

    /// Every notification the lock hears, to `heard` as what the Mac said.
    fn observe_all(heard: impl Fn(device_lock::Event) + Clone + 'static) {
        // The screen's lock and unlock: the login window's, distributed.
        let distributed = NSDistributedNotificationCenter::defaultCenter();
        for name in [MAC_LOCKED, MAC_UNLOCKED] {
            observe(&distributed, &NSString::from_str(name), heard.clone());
        }
        // The system's sleep and wake: posted on the workspace's own
        // centre only, never the default or the distributed one.
        let workspace = NSWorkspace::sharedWorkspace().notificationCenter();
        // SAFETY: AppKit's constant notification names, set at load.
        for name in unsafe { [NSWorkspaceWillSleepNotification, NSWorkspaceDidWakeNotification] } {
            observe(&workspace, name, heard.clone());
        }
    }

    fn observe(center: &NSNotificationCenter, name: &NSNotificationName, heard: impl Fn(device_lock::Event) + 'static) {
        let block = RcBlock::new(move |note: NonNull<NSNotification>| {
            // SAFETY: the centre hands the block a live notification.
            let name = unsafe { note.as_ref() }.name().to_string();
            if let Some(event) = device_lock::from_mac(&name) {
                heard(event);
            }
        });
        // SAFETY: no object filter; no queue, so the block runs where the
        // notification is delivered (the main run loop); the block only
        // takes a lock for a moment, emits and spawns threads.
        let observer = unsafe { center.addObserverForName_object_queue_usingBlock(Some(name), None, None, &block) };
        // Observed for the life of the app: the centre keeps the block
        // while the observer token lives.
        std::mem::forget(observer);
    }

    /// On a Mac (cargo test there): the workspace centre's sleep and wake
    /// reach the lock by their names. Posted here by hand, as the system
    /// would; a block with no queue runs as the post is made.
    #[cfg(test)]
    #[test]
    fn the_workspace_sleep_and_wake_reach_the_lock() {
        use std::sync::{Arc, Mutex};
        let got = Arc::new(Mutex::new(Vec::new()));
        let seen = got.clone();
        observe_all(move |event| seen.lock().unwrap().push(event));
        let workspace = NSWorkspace::sharedWorkspace().notificationCenter();
        // SAFETY: AppKit's constant names, no object.
        unsafe {
            workspace.postNotificationName_object(NSWorkspaceWillSleepNotification, None);
            workspace.postNotificationName_object(NSWorkspaceDidWakeNotification, None);
            // The default centre's are not the workspace's.
            NSNotificationCenter::defaultCenter().postNotificationName_object(NSWorkspaceWillSleepNotification, None);
        }
        assert_eq!(*got.lock().unwrap(), vec![device_lock::Event::WillSleep, device_lock::Event::DidWake]);
    }
}

#[cfg(target_os = "windows")]
mod win {
    use std::ffi::c_void;
    use std::sync::OnceLock;

    use tauri::{AppHandle, Manager};
    use windows::Win32::Foundation::{HANDLE, HWND, LPARAM, LRESULT, WPARAM};
    use windows::Win32::System::Power::RegisterSuspendResumeNotification;
    use windows::Win32::System::RemoteDesktop::{NOTIFY_FOR_THIS_SESSION, WTSRegisterSessionNotification};
    use windows::Win32::UI::Shell::{DefSubclassProc, SetWindowSubclass};
    use windows::Win32::UI::WindowsAndMessaging::DEVICE_NOTIFY_WINDOW_HANDLE;

    use crate::device_lock;

    /// This module's id among the main window's subclasses.
    const SUBCLASS_ID: usize = 0x0A11_0C4D;

    static APP: OnceLock<AppHandle> = OnceLock::new();

    pub fn install(app: &AppHandle) {
        let Some(window) = app.get_webview_window(crate::page_windows::MAIN) else { return };
        let Ok(handle) = window.hwnd() else { return };
        let _ = APP.set(app.clone());
        let hwnd = HWND(handle.0 as *mut c_void);
        // SAFETY: the main window's handle, on its own thread (setup runs
        // on the main thread, which owns it); the procedure below is
        // 'static and only reads its arguments.
        unsafe {
            if !SetWindowSubclass(hwnd, Some(session_proc), SUBCLASS_ID, 0).as_bool() {
                eprintln!("anotherim: the main window could not be subclassed; the device's lock is not heard");
                return;
            }
            if let Err(err) = WTSRegisterSessionNotification(hwnd, NOTIFY_FOR_THIS_SESSION) {
                eprintln!("anotherim: WTSRegisterSessionNotification: {err}; the session's lock is not heard");
            }
            // A top-level window hears WM_POWERBROADCAST unasked on most
            // machines; registered, it hears the suspend and the resume on
            // a Modern Standby one too. Kept for the life of the app.
            if let Err(err) = RegisterSuspendResumeNotification(HANDLE(hwnd.0), DEVICE_NOTIFY_WINDOW_HANDLE) {
                eprintln!("anotherim: RegisterSuspendResumeNotification: {err}; only the unasked power messages are heard");
            }
        }
    }

    unsafe extern "system" fn session_proc(hwnd: HWND, msg: u32, wparam: WPARAM, lparam: LPARAM, _id: usize, _data: usize) -> LRESULT {
        if let (Some(event), Some(app)) = (device_lock::from_win(msg, wparam.0), APP.get()) {
            super::heard(app, event);
        }
        // SAFETY: the next procedure in the chain, with what came.
        unsafe { DefSubclassProc(hwnd, msg, wparam, lparam) }
    }
}
