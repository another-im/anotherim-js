//! The log file and the start's message boxes on Windows (log_file.rs and
//! startup_text.rs say what and why).
//!
//! - [at_start], first thing in `app::run`: the process's stderr becomes
//!   a pipe whose other end a thread writes into the log, stamped and
//!   rotated, and on to the console that was there before, if any. Rust's
//!   `eprintln!` asks Windows for the stderr handle at every write, and
//!   the backend's Tcl takes it when its channel is made (after this), and
//!   the C runtime's descriptor 2 is made a copy of the pipe too (C's
//!   `stderr`, which was bound at the process's start), so all three land
//!   in the log. A panic hook writes each panic straight to the
//!   file as well.
//! - [webview2_present] / [say_webview2_missing]: before the app is built,
//!   whether the Evergreen (or a fixed) WebView2 runtime is there, and if
//!   not a box that says so and offers Microsoft's installer.
//! - [say_start_failed]: the box for any other failure to start, naming
//!   the log's folder.

use std::fs::File;
use std::io::{Read, Write};
use std::mem::ManuallyDrop;
use std::os::windows::io::{AsRawHandle, FromRawHandle, RawHandle};
use std::path::{Path, PathBuf};
use std::sync::OnceLock;

use webview2_com::Microsoft::Web::WebView2::Win32::GetAvailableCoreWebView2BrowserVersionString;
use windows::Win32::Foundation::HANDLE;
use windows::Win32::Globalization::GetUserDefaultUILanguage;
use windows::Win32::System::Com::CoTaskMemFree;
use windows::Win32::System::Console::{GetStdHandle, STD_ERROR_HANDLE, SetStdHandle};
use windows::Win32::UI::Shell::ShellExecuteW;
use windows::Win32::UI::WindowsAndMessaging::{IDYES, MB_ICONERROR, MB_OK, MB_SETFOREGROUND, MB_YESNO, MessageBoxW, SW_SHOWNORMAL};
use windows::core::{HSTRING, PCWSTR, PWSTR, w};

use crate::log_file::{self, KEEP, MAX_BYTES, Rotating};
use crate::startup_text;

static DIR: OnceLock<PathBuf> = OnceLock::new();

fn now() -> String {
    let secs = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
    crate::lock_log::stamp(secs)
}

/// The logs' folder, once [at_start] made it.
pub fn dir() -> Option<&'static Path> {
    DIR.get().map(PathBuf::as_path)
}

// The C runtime's own (msvcrt's or the UCRT's, whichever MinGW links: both
// export these): a file descriptor for an OS handle, and one descriptor
// made a copy of another.
unsafe extern "C" {
    fn _open_osfhandle(handle: isize, flags: i32) -> i32;
    fn _dup2(from: i32, to: i32) -> i32;
}

const O_WRONLY: i32 = 0x0001;
const O_BINARY: i32 = 0x8000;

/// The C runtime's descriptor 2 (`stderr`, what any `fprintf(stderr, ..)`
/// in the backend's C, SQLCipher or a C library's default log writes to)
/// onto `pipe` as well: SetStdHandle changes only what GetStdHandle
/// answers from now on, and the CRT bound its descriptor 2 at the start,
/// to nothing under the GUI subsystem. Binary, so the bytes reach the log as written. The descriptor
/// `_open_osfhandle` makes owns `pipe` and is kept, as the pipe is, for
/// the life of the process; `_dup2` gives descriptor 2 a handle of its own.
/// A failure leaves the C runtime's stderr as it was.
fn crt_stderr_to(pipe: RawHandle) {
    // SAFETY: `pipe` is an open handle this process keeps for its life;
    // the descriptor made for it is never closed.
    let fd = unsafe { _open_osfhandle(pipe as isize, O_WRONLY | O_BINARY) };
    if fd < 0 {
        eprintln!("anotherim: the C runtime's stderr was not sent to the log (no descriptor for the pipe)");
        return;
    }
    // SAFETY: two descriptors of this process's C runtime.
    if fd != 2 && unsafe { _dup2(fd, 2) } != 0 {
        eprintln!("anotherim: the C runtime's stderr was not sent to the log");
    }
}

/// Send stderr to the log, and panics with it. Nothing changes when the
/// folder cannot be made or the pipe set: the app starts as before.
pub fn at_start() {
    let Some(local) = std::env::var_os("LOCALAPPDATA") else { return };
    let dir = log_file::dir_under(Path::new(&local));
    let name = log_file::file_name(crate::profile::current().as_deref());
    let Ok(mut log) = Rotating::open(&dir, &name, MAX_BYTES, KEEP) else { return };
    let path = log.path();
    let path_read = path.clone();
    let _ = DIR.set(dir);
    // The console's handle, where there is one (a debug build, a start
    // from a terminal); none under the GUI subsystem.
    // SAFETY: a plain query of this process's standard handle.
    let console = unsafe { GetStdHandle(STD_ERROR_HANDLE) }.ok().filter(|h| !h.0.is_null()).map(|h| h.0 as usize);
    let Ok((mut reader, writer)) = std::io::pipe() else { return };
    // SAFETY: the pipe's write end, alive for the life of the process (forgotten below).
    if unsafe { SetStdHandle(STD_ERROR_HANDLE, HANDLE(writer.as_raw_handle())) }.is_err() {
        return;
    }
    crt_stderr_to(writer.as_raw_handle());
    std::mem::forget(writer);
    let _ = log.write(format!("started, version {}\n", env!("CARGO_PKG_VERSION")).as_bytes(), &now());
    let spawned = std::thread::Builder::new().name("anotherim-log".to_owned()).spawn(move || {
        // The console is the process's, never closed here.
        // SAFETY: a handle Windows gave this process, alive as long as it.
        let mut out = console.map(|raw| ManuallyDrop::new(unsafe { File::from_raw_handle(raw as RawHandle) }));
        let mut buf = [0u8; 8192];
        // A backup code masked (log_mask.rs): in what older builds wrote, in
        // each piece as it comes, and where two pieces share one.
        if let Some(dir) = path_read.parent() {
            crate::log_mask::sweep(dir);
        }
        let mut seen = 0;
        loop {
            match reader.read(&mut buf) {
                Ok(0) | Err(_) => break,
                Ok(n) => {
                    crate::log_mask::cover_in(&mut buf[..n]);
                    let _ = log.write(&buf[..n], &now());
                    seen = crate::log_mask::scrub(&path_read, seen).unwrap_or(0);
                    if let Some(out) = out.as_mut() {
                        let _ = out.write_all(&buf[..n]);
                    }
                }
            }
        }
    });
    if spawned.is_err() {
        return;
    }
    let had_console = console.is_some();
    let default = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        let thread = std::thread::current();
        let at = info.location().map(|l| l.to_string());
        let record = log_file::panic_record(&now(), thread.name(), &log_file::panic_message(info.payload()), at.as_deref());
        let _ = log_file::append(&path, &crate::log_mask::mask(&record));
        // Rust's own report too where someone watches a console (it
        // reaches the log a second time, through the pipe).
        if had_console {
            default(info);
        }
    }));
}

fn ui_lang() -> &'static str {
    // SAFETY: a plain query.
    startup_text::lang(unsafe { GetUserDefaultUILanguage() })
}

/// Whether a WebView2 runtime the app can use is installed.
pub fn webview2_present() -> bool {
    let mut version = PWSTR::null();
    // SAFETY: no folder (the installed runtimes, or the one
    // WEBVIEW2_BROWSER_EXECUTABLE_FOLDER names); `version` is freed below.
    let found = unsafe { GetAvailableCoreWebView2BrowserVersionString(PCWSTR::null(), &mut version) }.is_ok();
    let present = found && !version.is_null();
    if !version.is_null() {
        // SAFETY: the string the call allocated with CoTaskMemAlloc.
        unsafe { CoTaskMemFree(Some(version.0 as *const _)) };
    }
    present
}

/// Say the runtime is missing; Yes opens Microsoft's installer download.
pub fn say_webview2_missing() {
    eprintln!("anotherim: no WebView2 runtime is installed; it is at {}", startup_text::WEBVIEW2_URL);
    let (title, text) = startup_text::webview2_missing(ui_lang());
    // SAFETY: no owner window; the strings outlive the call.
    let answer = unsafe { MessageBoxW(None, &HSTRING::from(text), &HSTRING::from(title), MB_YESNO | MB_ICONERROR | MB_SETFOREGROUND) };
    if answer == IDYES {
        // SAFETY: a fixed https URL handed to its default handler.
        unsafe { ShellExecuteW(None, w!("open"), &HSTRING::from(startup_text::WEBVIEW2_URL), PCWSTR::null(), PCWSTR::null(), SW_SHOWNORMAL) };
    }
}

/// Say that this store is open in an instance already running.
pub fn say_already_running() {
    let (title, text) = startup_text::already_running(ui_lang());
    // SAFETY: no owner window; the strings outlive the call.
    unsafe { MessageBoxW(None, &HSTRING::from(text), &HSTRING::from(title), MB_OK | MB_SETFOREGROUND) };
}

/// Say what the uninstaller could not delete (uninstall_windows.rs).
pub fn say_data_left(what: &str) {
    let (title, text) = startup_text::data_left(ui_lang(), what);
    // SAFETY: no owner window; the strings outlive the call.
    unsafe { MessageBoxW(None, &HSTRING::from(text), &HSTRING::from(title), MB_OK | MB_ICONERROR | MB_SETFOREGROUND) };
}

/// Say the app could not start, and where the log is.
pub fn say_start_failed(error: &str) {
    let dir = dir().map(|d| d.display().to_string()).unwrap_or_else(|| r"%LOCALAPPDATA%\another.im\logs".to_owned());
    let (title, text) = startup_text::start_failed(ui_lang(), error, &dir);
    // SAFETY: no owner window; the strings outlive the call.
    unsafe { MessageBoxW(None, &HSTRING::from(text), &HSTRING::from(title), MB_OK | MB_ICONERROR | MB_SETFOREGROUND) };
}
