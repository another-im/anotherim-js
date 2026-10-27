//! The device's lock, heard on macOS and Windows (device_lock.rs says what
//! for, and what is sent): Windows' session lock and the Mac's sleep close
//! the messages' tier, the unlock calls off a close libtacky was still
//! holding back.
//!
//! - macOS: the distributed notifications `com.apple.screenIsLocked` and
//!   `com.apple.screenIsUnlocked`, which the login window posts as the
//!   screen locks (the lock screen, the screen saver or the display's
//!   sleep where a password is asked) and is unlocked -- these only hold
//!   the gate's prompt -- and `NSWorkspaceWillSleepNotification` and
//!   `NSWorkspaceDidWakeNotification` on `NSWorkspace`'s own centre (not
//!   the distributed one), the system's sleep and wake, which close the
//!   tier and bring the prompt back (device_lock.rs [MacLock]). All come
//!   on the main thread's run loop, which is AppKit's.
//! - Windows: `WTSRegisterSessionNotification` on the main window, whose
//!   procedure is subclassed to hear `WM_WTSSESSION_CHANGE` (Win+L, a lock
//!   by policy or by the screen saver). The main window lives as long as
//!   the app: closing it to the tray hides it.
//!
//! Each change goes to the backend from a thread of its own, since the
//! shell's request waits for libtacky's answer and these hooks run on the
//! UI thread. Neither arm can be run here (the build host is Linux); both
//! are read and compiled against the crates' bindings only.

use tauri::{AppHandle, Emitter};

use crate::device_lock::{self, Change};

/// Listen for the session's lock and unlock, where the platform says them.
pub fn install(app: &AppHandle) {
    #[cfg(target_os = "macos")]
    mac::install(app.clone());
    #[cfg(target_os = "windows")]
    win::install(app);
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    let _ = app;
}

/// A change heard: remembered, the page windows told (the lock, and the
/// unlock, at which the storage gate prompts by itself), then libtacky asked.
#[cfg_attr(not(any(target_os = "macos", target_os = "windows")), allow(dead_code))]
pub(crate) fn changed(app: &AppHandle, change: Change) {
    device_lock::note(change);
    let _ = app.emit(device_lock::page_event(change), ());
    std::thread::spawn(move || {
        let (module, method, args) = device_lock::request(change);
        if let Err(err) = crate::app::shell_request(module, method, args) {
            eprintln!("anotherim: {module} {method} {args} on the device's {change:?}: {err}");
        }
    });
}

/// The Mac's lock, as the shell keeps it (device_lock.rs [MacLock]).
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
static MAC: std::sync::Mutex<device_lock::MacLock> = std::sync::Mutex::new(device_lock::MacLock::new());

/// What the Mac said: the pages told and libtacky asked as [MacLock]
/// decides, and the wake's wait run on a thread of its own.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub(crate) fn mac_heard(app: &AppHandle, event: device_lock::MacEvent) {
    let steps = {
        let mut mac = MAC.lock().unwrap_or_else(|e| e.into_inner());
        let steps = mac.heard(event);
        device_lock::note_held(mac.held());
        steps
    };
    mac_run(app, steps);
}

/// The wake's wait is over (device_lock.rs [WAKE_SETTLE_MS]).
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub(crate) fn mac_settled(app: &AppHandle, sleeps: u64) {
    let steps = {
        let mut mac = MAC.lock().unwrap_or_else(|e| e.into_inner());
        let steps = mac.settled(sleeps);
        device_lock::note_held(mac.held());
        steps
    };
    mac_run(app, steps);
}

#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn mac_run(app: &AppHandle, steps: Vec<device_lock::Step>) {
    for step in steps {
        match step {
            device_lock::Step::Page(event) => {
                let _ = app.emit(event, ());
            }
            device_lock::Step::Ask(module, method, args) => {
                std::thread::spawn(move || {
                    if let Err(err) = crate::app::shell_request(module, method, args) {
                        eprintln!("anotherim: {module} {method} {args} on the Mac's sleep or wake: {err}");
                    }
                });
            }
            device_lock::Step::Settle(sleeps) => {
                let app = app.clone();
                std::thread::spawn(move || {
                    std::thread::sleep(std::time::Duration::from_millis(device_lock::WAKE_SETTLE_MS));
                    mac_settled(&app, sleeps);
                });
            }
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
        // The screen's lock and unlock: the login window's, distributed.
        let distributed = NSDistributedNotificationCenter::defaultCenter();
        for name in [MAC_LOCKED, MAC_UNLOCKED] {
            observe(&distributed, &NSString::from_str(name), app.clone());
        }
        // The system's sleep and wake: posted on the workspace's own
        // centre only, never the default or the distributed one.
        let workspace = NSWorkspace::sharedWorkspace().notificationCenter();
        // SAFETY: AppKit's constant notification names, set at load.
        for name in unsafe { [NSWorkspaceWillSleepNotification, NSWorkspaceDidWakeNotification] } {
            observe(&workspace, name, app.clone());
        }
    }

    fn observe(center: &NSNotificationCenter, name: &NSNotificationName, app: AppHandle) {
        let block = RcBlock::new(move |note: NonNull<NSNotification>| {
            // SAFETY: the centre hands the block a live notification.
            let name = unsafe { note.as_ref() }.name().to_string();
            if let Some(event) = device_lock::from_mac(&name) {
                super::mac_heard(&app, event);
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
}

#[cfg(target_os = "windows")]
mod win {
    use std::ffi::c_void;
    use std::sync::OnceLock;

    use tauri::{AppHandle, Manager};
    use windows::Win32::Foundation::{HWND, LPARAM, LRESULT, WPARAM};
    use windows::Win32::System::RemoteDesktop::{NOTIFY_FOR_THIS_SESSION, WTSRegisterSessionNotification};
    use windows::Win32::UI::Shell::{DefSubclassProc, SetWindowSubclass};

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
                eprintln!("anotherim: WTSRegisterSessionNotification: {err}; the device's lock is not heard");
            }
        }
    }

    unsafe extern "system" fn session_proc(hwnd: HWND, msg: u32, wparam: WPARAM, lparam: LPARAM, _id: usize, _data: usize) -> LRESULT {
        if let (Some(change), Some(app)) = (device_lock::from_wts(msg, wparam.0), APP.get()) {
            super::changed(app, change);
        }
        // SAFETY: the next procedure in the chain, with what came.
        unsafe { DefSubclassProc(hwnd, msg, wparam, lparam) }
    }
}
