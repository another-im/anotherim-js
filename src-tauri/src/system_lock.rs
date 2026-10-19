//! The app lock on the desktop is the system's own "confirm it's you"
//! (state/app-lock.ts; the user, 2026-10-12: "we want to avoid entrying PIN
//! ourself because this way attakcers can steal the db and brute the pin"):
//! Windows Hello on Windows (the Windows PIN, a fingerprint or a face), and
//! LocalAuthentication on macOS (Touch ID, else the login password). The
//! system counts the tries and makes the waits; the app keeps no secret of
//! its own to check, so there is nothing in the store to guess against.
//!
//! Linux has no such thing a sandboxed app can call: polkit's dialog needs
//! the system bus and an action file installed on the host, which neither
//! the Flatpak nor the AppImage can bring. There `available` is false and
//! the app has no lock of its own; the session's screen lock covers it.
//!
//! The Android app's lock is the phone's (ScreenLock.kt), through the shell.
//!
//! `system_lock_ask` answers "" when the person proved it is them,
//! `cancelled` when they backed out, or `error:<why>`.
//!
//! Since the split-vault design (2026-10-20) the start's prompt is the
//! presence key's (src/presence_keyring.rs): opening the messages' tier asks
//! for Touch ID or Windows Hello itself, and the page then lifts the app lock
//! with that answer (state/app-lock.ts `grantFromStore`) rather than putting
//! this prompt up a second time. After time away this one stays what it was,
//! a gate over the screen that drops no key (dropping the messages' key at
//! every idle timeout would tear down every session and fetch the archives
//! again each time; the design keeps the main tier closed until the person's
//! first proof, which the start gate enforces).

/// Whether there is a lock to ask for: `false` only when the system says none
/// is set up; an error when it could not say (the page then keeps the lock
/// as it was rather than taking it for "none").
#[tauri::command]
pub async fn system_lock_available() -> Result<bool, String> {
    tauri::async_runtime::spawn_blocking(imp::available).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn system_lock_ask(window: tauri::WebviewWindow, reason: String) -> String {
    #[cfg(target_os = "windows")]
    let parent = window.hwnd().map(|h| h.0 as isize).unwrap_or(0);
    #[cfg(not(target_os = "windows"))]
    let parent = {
        let _ = &window;
        0isize
    };
    tauri::async_runtime::spawn_blocking(move || imp::ask(parent, &reason))
        .await
        .unwrap_or_else(|e| format!("error:{e}"))
}

#[cfg(target_os = "windows")]
mod imp {
    use windows::core::{factory, HSTRING};
    use windows_future::IAsyncOperation;
    use windows::Security::Credentials::UI::{UserConsentVerificationResult, UserConsentVerifier, UserConsentVerifierAvailability};
    use windows::Win32::Foundation::HWND;
    use windows::Win32::System::WinRT::IUserConsentVerifierInterop;

    /// Not set up, turned off by policy or no device: none. Busy or a
    /// failure to ask: not known.
    pub fn available() -> Result<bool, String> {
        let a = UserConsentVerifier::CheckAvailabilityAsync()
            .and_then(|op| op.get())
            .map_err(|e| e.message().to_string())?;
        if a == UserConsentVerifierAvailability::Available {
            Ok(true)
        } else if a == UserConsentVerifierAvailability::DeviceBusy {
            Err("Windows Hello is busy".into())
        } else {
            Ok(false)
        }
    }

    /// Windows Hello's prompt, owned by the app's window so it comes up in
    /// front of it rather than behind.
    pub fn ask(parent: isize, reason: &str) -> String {
        let result = (|| -> windows::core::Result<UserConsentVerificationResult> {
            let interop = factory::<UserConsentVerifier, IUserConsentVerifierInterop>()?;
            let op: IAsyncOperation<UserConsentVerificationResult> =
                unsafe { interop.RequestVerificationForWindowAsync(HWND(parent as _), &HSTRING::from(reason))? };
            op.get()
        })();
        match result {
            Ok(UserConsentVerificationResult::Verified) => String::new(),
            Ok(UserConsentVerificationResult::Canceled) => "cancelled".into(),
            Ok(other) => format!("error:{}", other.0),
            Err(e) => format!("error:{}", e.message()),
        }
    }
}

#[cfg(target_os = "macos")]
mod imp {
    use block2::RcBlock;
    use objc2::runtime::Bool;
    use objc2_foundation::{NSError, NSString};
    use objc2_local_authentication::{LAContext, LAError, LAPolicy};
    use std::sync::mpsc;

    /// Touch ID where the Mac has it, the login password otherwise: what
    /// the system calls the device owner.
    const POLICY: LAPolicy = LAPolicy::DeviceOwnerAuthentication;

    /// No passcode set: none. Any other refusal: not known.
    pub fn available() -> Result<bool, String> {
        let context = unsafe { LAContext::new() };
        match unsafe { context.canEvaluatePolicy_error(POLICY) } {
            Ok(()) => Ok(true),
            Err(e) if e.code() == LAError::PasscodeNotSet.0 => Ok(false),
            Err(e) => Err(e.localizedDescription().to_string()),
        }
    }

    pub fn ask(_parent: isize, reason: &str) -> String {
        let context = unsafe { LAContext::new() };
        let (tx, rx) = mpsc::channel::<String>();
        let reply = RcBlock::new(move |ok: Bool, error: *mut NSError| {
            let answer = if ok.as_bool() {
                String::new()
            } else if let Some(error) = unsafe { error.as_ref() } {
                let code = error.code();
                if code == LAError::UserCancel.0 || code == LAError::SystemCancel.0 || code == LAError::AppCancel.0 {
                    "cancelled".into()
                } else {
                    format!("error:{}", error.localizedDescription())
                }
            } else {
                "error:refused".into()
            };
            let _ = tx.send(answer);
        });
        unsafe { context.evaluatePolicy_localizedReason_reply(POLICY, &NSString::from_str(reason), &reply) };
        rx.recv().unwrap_or_else(|_| "error:no answer".into())
    }
}

#[cfg(not(any(target_os = "windows", target_os = "macos")))]
mod imp {
    pub fn available() -> Result<bool, String> {
        Ok(false)
    }

    pub fn ask(_parent: isize, _reason: &str) -> String {
        "error:no system lock here".into()
    }
}
