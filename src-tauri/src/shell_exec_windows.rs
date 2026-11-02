//! Opening a file or a link on Windows: ShellExecuteExW, what Explorer
//! does on a double-click, in place of a `rundll32 url.dll,
//! FileProtocolHandler` child per open, whose every failure (no program
//! for the kind, access denied) was lost with it (the shell audit of
//! 2026-11-02, windows-10). open.rs and links.rs check what may be opened
//! and say a failure in the page's words; this only hands it over.
//!
//! On a thread of its own with COM in a single-threaded apartment, as the
//! shell's verbs want, waited for: SEE_MASK_NOASYNC lets the call finish
//! its work (a DDE conversation, a handler's start) before it returns, and
//! SEE_MASK_FLAG_NO_UI leaves the error to the page rather than a system
//! box. Answers the Win32 error when Windows would not open it.

use windows::Win32::Foundation::{ERROR_SUCCESS, GetLastError};
use windows::Win32::System::Com::{COINIT_APARTMENTTHREADED, COINIT_DISABLE_OLE1DDE, CoInitializeEx, CoUninitialize};
use windows::Win32::UI::Shell::{SEE_MASK_FLAG_NO_UI, SEE_MASK_NOASYNC, SHELLEXECUTEINFOW, ShellExecuteExW};
use windows::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;
use windows::core::{HSTRING, PCWSTR, w};

/// Open `target` (a file's path, or an address) with what Windows has for it.
pub fn open(target: &str) -> Result<(), u32> {
    let target = HSTRING::from(target);
    std::thread::Builder::new()
        .name("anotherim-open".to_owned())
        .spawn(move || {
            // SAFETY: this thread's own apartment, left again below.
            let com = unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE) };
            let mut info = SHELLEXECUTEINFOW {
                cbSize: std::mem::size_of::<SHELLEXECUTEINFOW>() as u32,
                fMask: SEE_MASK_NOASYNC | SEE_MASK_FLAG_NO_UI,
                lpVerb: w!("open"),
                lpFile: PCWSTR(target.as_ptr()),
                nShow: SW_SHOWNORMAL.0,
                ..Default::default()
            };
            // SAFETY: `info` is filled as the call wants; its strings outlive it.
            let done = unsafe { ShellExecuteExW(&mut info) };
            let result = match done {
                Ok(()) => Ok(()),
                Err(e) => {
                    let hr = e.code().0 as u32;
                    // A Win32 error carried in an HRESULT (0x8007xxxx), else the last error.
                    let code = if hr & 0xFFFF_0000 == 0x8007_0000 { hr & 0xFFFF } else { unsafe { GetLastError() }.0 };
                    Err(if code == ERROR_SUCCESS.0 { hr } else { code })
                }
            };
            if com.is_ok() {
                // SAFETY: paired with the CoInitializeEx that succeeded above.
                unsafe { CoUninitialize() };
            }
            result
        })
        .map_err(|_| 8u32)? // ERROR_NOT_ENOUGH_MEMORY: no thread to open it on
        .join()
        .unwrap_or(Err(1u32))
}
