//! Opening a file or a link on Windows: ShellExecuteExW, what Explorer
//! does on a double-click, in place of a `rundll32 url.dll,
//! FileProtocolHandler` child per open, whose every failure (no program
//! for the kind, access denied) was lost with it (the shell audit of
//! 2026-11-02, windows-10). open.rs and links.rs check what may be opened
//! and say a failure in the page's words; this only hands it over.
//!
//! On a thread of its own with COM in a single-threaded apartment, as the
//! shell's verbs want: SEE_MASK_NOASYNC lets the call finish its work (a
//! DDE conversation, a handler's start) before that thread lets go, and
//! SEE_MASK_FLAG_NO_UI leaves the error to the page rather than a system
//! box. The caller is a sync command on the main thread, which is also the
//! one that pumps this process's windows: it waits only `ANSWER_WAIT` for
//! the answer (the 2026-11-03 audit, D-1). A refusal comes back within
//! that (no program for the kind, no such file, access denied: a registry
//! look), so the page still says it; a handler's start that takes longer
//! (a browser's cold start, a Store app, Office's DDE, which broadcasts to
//! every top-level window including ours, a SmartScreen prompt) goes on
//! with the main thread free, and a failure at its end goes to the log.

use std::sync::mpsc;
use std::time::Duration;

use windows::Win32::Foundation::{ERROR_SUCCESS, GetLastError};
use windows::Win32::System::Com::{COINIT_APARTMENTTHREADED, COINIT_DISABLE_OLE1DDE, CoInitializeEx, CoUninitialize};
use windows::Win32::UI::Shell::{SEE_MASK_FLAG_NO_UI, SEE_MASK_NOASYNC, SHELLEXECUTEINFOW, ShellExecuteExW};
use windows::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;
use windows::core::{HSTRING, PCWSTR, w};

/// How long the calling (main) thread waits for ShellExecuteExW's answer.
const ANSWER_WAIT: Duration = Duration::from_millis(250);

/// Open `target` (a file's path, or an address) with what Windows has for
/// it. `Err` is the Win32 error when Windows answered "no" within
/// `ANSWER_WAIT`; `Ok` once it opened, or when it is still at work then.
pub fn open(target: &str) -> Result<(), u32> {
    let shown = target.to_owned();
    let target = HSTRING::from(target);
    let (tx, rx) = mpsc::sync_channel::<Result<(), u32>>(1);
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
            // The caller gone (it stopped waiting): the outcome is the log's.
            if let Err(mpsc::TrySendError::Disconnected(Err(code)) | mpsc::TrySendError::Full(Err(code))) = tx.try_send(result) {
                eprintln!("anotherim: Windows did not open {} (error {code})", what(&shown));
            }
        })
        .map_err(|_| 8u32)?; // ERROR_NOT_ENOUGH_MEMORY: no thread to open it on
    answer(rx.recv_timeout(ANSWER_WAIT))
}

/// The caller's result from what the wait gave.
fn answer(got: Result<Result<(), u32>, mpsc::RecvTimeoutError>) -> Result<(), u32> {
    match got {
        Ok(result) => result,
        // Still at work: the main thread goes back to its windows.
        Err(mpsc::RecvTimeoutError::Timeout) => Ok(()),
        // The thread ended without a word (it panicked).
        Err(mpsc::RecvTimeoutError::Disconnected) => Err(1),
    }
}

/// `target` as the log names it: a link without its query and fragment
/// (they may carry a token), a file by its name alone.
fn what(target: &str) -> String {
    if target.contains("://") || target.starts_with("mailto:") {
        let end = target.find(['?', '#']).unwrap_or(target.len());
        let cut = target.get(..end).unwrap_or(target);
        // mailto: the address is the person's; the scheme says enough.
        if cut.starts_with("mailto:") { "a mail link".to_owned() } else { cut.to_owned() }
    } else {
        target.rsplit(['\\', '/']).next().unwrap_or(target).to_owned()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_quick_answer_is_the_callers_a_slow_one_is_ok() {
        assert_eq!(answer(Ok(Err(1155))), Err(1155));
        assert_eq!(answer(Ok(Ok(()))), Ok(()));
        assert_eq!(answer(Err(mpsc::RecvTimeoutError::Timeout)), Ok(()));
        assert_eq!(answer(Err(mpsc::RecvTimeoutError::Disconnected)), Err(1));
    }

    #[test]
    fn the_log_names_no_query_and_no_folder() {
        assert_eq!(what("https://example.org/a?token=x#y"), "https://example.org/a");
        assert_eq!(what("mailto:someone@example.org"), "a mail link");
        assert_eq!(what(r"C:\Users\p\Downloads\a b.pdf"), "a b.pdf");
    }
}
