//! A safe Rust binding over `embed/tacky.h` -- the same three C functions
//! `anotherim-desktop` links.
//!
//! This makes the Tauri shell the **fourth host** of the JSON protocol, beside
//! anotherim-desktop (links `libtacky.a` in process), anotherim-gtk (spawns
//! `tackyd-json`) and the browser worker (Tacky under Emscripten, planned).
//! None of them reimplements Tacky's ~230 methods of business logic; they
//! exchange the frames of libtacky's docs/using.md ("Requests, replies,
//! events") and nothing else.
//!
//! # The threading contract, and what this type does about it
//!
//! `tacky.h` is explicit: the emit callback fires on the **backend thread**,
//! the bytes are not valid after it returns, and the callback must not block
//! or re-enter `tacky_send`/`tacky_destroy`. It can also fire *before*
//! `tacky_create` returns.
//!
//! So [`Tacky::new`] takes an ordinary Rust closure and does three things
//! before it ever reaches C: it boxes the closure so the pointer handed over
//! outlives the call, it copies each frame into a `String` before the closure
//! sees it, and it catches a panic escaping the closure rather than letting it
//! unwind through the C frame, which would be undefined behaviour.
//!
//! The closure runs on the backend thread. Hand the frame to your own loop --
//! in the Tauri shell that is `AppHandle::emit`, which is `Send` and does not
//! re-enter -- and return.

/// std's, but a line that cannot be written is let go of rather than a
/// panic: the terminal the app was started from may be closed (`anotherim &`),
/// and a panic then ended whatever thread had something to say, or the app.
#[allow(unused_macros)]
macro_rules! eprintln {
    ($($line:tt)*) => {{
        use std::io::Write as _;
        let _ = writeln!(std::io::stderr(), $($line)*);
    }};
}

// The application itself, with the `desktop` feature (the name predates
// Android: it means "the Tauri app", on any platform). Without it this crate
// is the libtacky binding alone, which is what the tests exercise.
#[cfg(feature = "desktop")]
pub mod app;
/// The package and the system the version foot names.
pub mod build_info;
pub mod args;
#[cfg(feature = "desktop")]
mod clipboard;
// Which clipboard target a pasted picture is read from: plain std.
// macOS takes its picture gate (`sniff`, `size_ok`) for clipboard_put_image.
#[cfg(all(feature = "desktop", unix, not(target_os = "android")))]
#[cfg_attr(target_os = "macos", allow(dead_code))]
mod clipboard_pick;
#[cfg(feature = "desktop")]
mod files;
#[cfg(feature = "desktop")]
mod photo_meta;
// A picture added as a sticker, made lossless WebP of at most 512 px.
#[cfg(feature = "desktop")]
mod sticker_webp;
#[cfg(feature = "desktop")]
mod notify;
// The ids' bookkeeping around a notice's show (notify.rs), plain `std` (`make test-shell`).
#[cfg(feature = "desktop")]
mod notice_ids;
// An incoming call's own notice (Linux), over call_notice_logic's
// decisions, which are plain `std` (`make test-shell`).
#[cfg(feature = "desktop")]
mod call_notice;
pub mod call_notice_logic;
// The XDG portal's asking requests (Linux): the Flatpak's save dialog and
// the Background portal, over portal_logic's plain-`std` half.
#[cfg(all(feature = "desktop", unix, not(target_os = "macos"), not(target_os = "android")))]
mod portal;
#[cfg(unix)]
pub mod portal_logic;
// The system's 12- or 24-hour clock for the page (clock.rs), read by
// clock_logic, which is plain `std` (`make test-shell`).
pub mod clock_logic;
#[cfg(feature = "desktop")]
mod clock;
// Staying in the background and autostart in the Flatpak through the
// Background portal (Linux).
#[cfg(all(feature = "desktop", unix, not(target_os = "macos"), not(target_os = "android")))]
mod background_portal;
// macOS's notices on UNUserNotificationCenter (notify.rs), over notice_mac's
// rules, which are plain std (`make test-shell`).
#[cfg(all(feature = "desktop", target_os = "macos"))]
mod notify_mac;
#[cfg(all(feature = "desktop", target_os = "macos"))]
mod notice_mac;
// The process's kept D-Bus connections on Linux (session and system), over
// bus_logic's waits, which are plain `std` (`make test-shell`).
#[cfg(all(feature = "desktop", unix, not(target_os = "macos"), not(target_os = "android")))]
mod bus;
#[cfg(all(feature = "desktop", unix, not(target_os = "macos"), not(target_os = "android")))]
mod bus_logic;
// The one listener on the notification server's signals (Linux), over
// notice_signals' decisions, which are plain `std` (`make test-shell`).
#[cfg(all(feature = "desktop", unix, not(target_os = "macos"), not(target_os = "android")))]
mod notice_bus;
#[cfg(all(feature = "desktop", unix, not(target_os = "macos"), not(target_os = "android")))]
mod notice_signals;
// The desktop kept awake during a call (Linux), over inhibit_logic's
// decisions, which are plain `std` (`make test-shell`).
#[cfg(all(feature = "desktop", unix, not(target_os = "macos"), not(target_os = "android")))]
mod inhibit;
pub mod inhibit_logic;
#[cfg(feature = "desktop")]
mod push_crypto;
// A push's notice words, plain std (`make test-shell`).
#[cfg(feature = "desktop")]
mod push_notice;
// The picture beside a desktop notice, plain std (`make test-shell`).
#[cfg(feature = "desktop")]
mod notify_icon;
#[cfg(feature = "desktop")]
mod unifiedpush;
// How long an instance started for a push stays up, plain std
// (`make test-shell`).
pub mod push_linger;
// Android's headless backend stopped before the next one starts on the
// store (headless.rs), plain std (`make test-shell`).
pub mod backend_handover;
// The shell's own scratch and copies, the user's alone (files.rs, notify.rs),
// plain std (`make test-shell`).
pub mod private_files;
// One running instance's transfer folder (files.rs), plain std (`make test-shell`).
pub mod xfer_runs;
// What a logged-out account leaves in the shell's folders (files.rs), plain std (`make test-shell`).
pub mod account_files;
// One instance per store of its own (a profile, directories by hand): plain
// `std`, tested alone under `make test-shell`.
#[cfg_attr(target_os = "android", allow(dead_code))]
pub mod store_lock;
// Windows: the messages and keys deleted for the uninstaller, over
// uninstall's folders, plain std (`make test-shell`).
pub mod uninstall;
#[cfg(all(feature = "desktop", target_os = "windows"))]
mod uninstall_windows;
#[cfg(feature = "desktop")]
mod background;
// The app host's windows (a webxdc app sealed in a window of its own):
// the commands, the `webxdc` scheme and the seal, over `apphost_logic`,
// which is plain std (`make test-shell`).
#[cfg(feature = "desktop")]
mod apphost;
pub mod apphost_logic;
// A hosted app's console and network for the log: the engines' hooks
// (apphost_log), the lines' format, redaction and budget plain std
// (webapp_log, `make test-shell`).
#[cfg(feature = "desktop")]
mod apphost_log;
pub mod webapp_log;
// The XML console's own windows: the commands and window events, over
// `console_windows` below.
#[cfg(feature = "desktop")]
mod console_window;
// The XML log, in a build with the `xml-log` feature alone (`make ...
// XML_LOG=1`): every account's XML console to the file ANOTHERIM_XML_LOG
// names, over `xml_log_logic`, which is plain std (`make test-shell`).
#[cfg(feature = "xml-log")]
mod xml_log;
pub mod xml_log_logic;
// The page windows beside the main one (`window_open`) and their window
// events, over `page_windows` below.
#[cfg(feature = "desktop")]
mod page_window;
// The call's own window (`call_window_open` and the rest) and its window
// events, over `call_windows` below.
#[cfg(feature = "desktop")]
mod call_window;
// Which window a console event goes to, and the console windows' labels and
// pages: plain `std`, tested under `make test-shell`.
pub mod console_windows;
// The unread count on the launcher (`unread_badge`), and the plain-std half
// that says which desktop IDs it goes to (`make test-shell`).
#[cfg(feature = "desktop")]
mod badge;
// The Windows taskbar overlay's words and pixels (`badge.rs`): plain
// std (`make test-shell`).
pub mod overlay_badge;
#[cfg(all(feature = "desktop", unix, not(target_os = "macos"), not(target_os = "android")))]
mod launcher;
// The old app ID's directories moved to the new one's at start: plain std
// (`make test-shell`).
#[cfg(all(feature = "desktop", not(target_os = "android")))]
mod id_migrate;
// The AppUserModelID Windows toasts go out as, and what registers it:
// plain std (`make test-shell`), the Windows calls in aumid_windows.rs.
pub mod aumid;
#[cfg(all(feature = "desktop", target_os = "windows"))]
mod aumid_windows;
// HKEY_CURRENT_USER's few calls (the AUMID, the autostart, the xmpp: scheme).
#[cfg(all(feature = "desktop", target_os = "windows"))]
mod win_registry;
// The autostart's `Run` value on Windows: plain std (`make test-shell`).
pub mod autostart_run;
// When a notice flashes the Windows taskbar button: plain std (`make test-shell`).
pub mod attention;
// The Windows toasts' XML, tag and group, and the quiet-state rule: plain
// std (`make test-shell`), the WinRT calls in notify_windows.rs.
pub mod toast;
#[cfg(all(feature = "desktop", target_os = "windows"))]
mod notify_windows;
// The main window's place kept between starts on Windows: plain std
// (`make test-shell`), the window's calls in window_frame.rs.
pub mod main_place;
// The log file on Windows and the start's message boxes: plain std
// (`make test-shell`), the pipe, the panic hook and the boxes in log_windows.rs.
pub mod log_file;
// A day's log file: the old days removed, today's checked before it is
// opened; plain std (`make test-shell`), the commands in files.rs.
pub mod log_days;
// A backup code in a log's text or file, masked: plain std (`make test-shell`).
pub mod log_mask;
pub mod startup_text;
#[cfg(all(feature = "desktop", target_os = "windows"))]
mod log_windows;
// This app offered for tg: links while an account is linked to Telegram.
#[cfg(feature = "desktop")]
mod telegram_links;
// The xmpp: scheme and the Default apps entry on Windows: plain std
// (`make test-shell`), written at start by url_scheme_windows.rs.
pub mod url_scheme;
#[cfg(all(feature = "desktop", target_os = "windows"))]
mod url_scheme_windows;
#[cfg(all(feature = "desktop", target_os = "android"))]
mod push_android;
// The JNI string conversions the Android entries share.
#[cfg(all(feature = "desktop", target_os = "android"))]
mod jni_util;
// The backend a push starts while no activity is up, driven from Kotlin
// (PushConnectWorker.kt) and adopted by the app if the activity starts.
#[cfg(all(feature = "desktop", target_os = "android"))]
mod headless;
// The Android app's native call surface: Kotlin's Answer, Decline and Hang up
// to the backend past a sleeping page, and the backend's call events to
// Kotlin (docs/android-calls.md).
#[cfg(all(feature = "desktop", target_os = "android"))]
mod native_calls;
// Which frames are a call's life events, for the Android surface: plain
// `std`, tested under `make test-shell`.
pub mod call_events;
// Which pages may open the microphone and the camera (the voice and video
// messages the page records): plain `std`, tested under `make test-shell`.
pub mod media_permission;
// When the webview's own context menu is shown (only in a text field):
// plain `std`, tested under `make test-shell`.
pub mod context_menu;
// The filters of a page's file picker under WebKitGTK (issue #244): plain
// `std`, tested under `make test-shell`.
pub mod file_chooser;
// The shell's own requests to the backend (the Android call controls, whose
// page may be asleep): plain `std`, tested under `make test-shell`.
pub mod shell_frames;
// The loopback redirect of a state sign-in: plain `std`, here rather than
// behind the feature so its tests need no webview (`src/sso.rs` is its front).
pub mod loopback;
// The check behind `file_open` (`src/files.rs`): plain `std`, tested alone
// under `make test-shell` like the loopback.
pub mod open;
// The Windows opener behind open.rs and links.rs: ShellExecuteExW.
#[cfg(all(feature = "desktop", target_os = "windows"))]
mod shell_exec_windows;
// The files just dropped on a page window, which `src/files.rs`'s
// `file_dropped` reads back to its page and nothing else: plain `std`,
// tested alone under `make test-shell` like the two above.
pub mod dropped;
// Which addresses a page window may load (the app's own page; `app.rs`
// refuses the rest): plain `std`, tested alone under `make test-shell`.
pub mod navigation;
// No webview's reputation lookups (SmartScreen, Safe Browsing lists): the
// plugin app.rs installs, on every webview.
#[cfg(feature = "desktop")]
mod no_lookups;
// The bound on the outbox (`src/files.rs`'s `file_keep`): plain `std`,
// tested alone under `make test-shell` like the two above.
pub mod outbox;
// Which pushes a muted chat silences or drops, and the lists kept for it
// (`src/unifiedpush.rs`'s `push_mutes`): plain `std`, tested alone under
// `make test-shell` like the above.
pub mod push_mutes;
// What the connector's notices told of, for the page to tell libtacky
// (`src/unifiedpush.rs`): plain `std`, tested alone under `make test-shell`.
pub mod push_told;
// The bytes of a file the page hands `src/files.rs`, raw or Android's JSON
// array: plain `std`, tested alone under `make test-shell` like the above.
pub mod ipc_body;
// The one opener for a link and a saved file, its environment cleaned of
// the AppImage's: plain `std` but for the portal (`make test-shell`).
pub mod opener;
// A second launch's startup token, and the X11 time in one: plain `std`
// (`make test-shell`), for `activation` below.
pub mod activation_logic;
// A window raised with the desktop's startup token, and one asked of GTK
// for a program the app starts.
#[cfg(feature = "desktop")]
mod activation;
// The check and the opener behind `link_open` (a link in a message, sent to
// the system browser): plain `std`, tested alone under `make test-shell`.
pub mod links;
// An `xmpp:` URI the system opened the app with, kept for the page: plain
// `std`, tested alone under `make test-shell` like the above.
pub mod deep_link;
// The XDG autostart entry's rules (what it starts, its name per profile,
// whether it is stale): plain `std`, tested alone under `make test-shell`.
pub mod autostart_entry;
// The shell's settings files, each written whole or not at all: plain
// `std` but for finding the directory (`make test-shell`).
pub mod config_file;
// NVIDIA's explicit sync off under Wayland, before WebKitGTK starts:
// plain `std`, tested alone under `make test-shell`.
#[cfg(all(unix, not(target_os = "macos"), not(target_os = "android")))]
pub mod nvidia_wayland;
// WebKitGTK's compositor painting whole frames on every page window, so no
// buffer keeps a stale corner, the window still redrawing only what changed:
// plain `std` (`make test-shell`), applied in app.rs.
#[cfg(all(unix, not(target_os = "macos"), not(target_os = "android")))]
pub mod webkit_damage;
#[cfg(feature = "desktop")]
mod sso;
// The start's timeline for measuring it (`ANOTHERIM_TRACE_START=1`): plain `std`.
#[cfg(feature = "desktop")]
pub mod start_trace;
// The message store's device key in the platform's credential store: its
// rules plain `std` (`make test-shell`), its commands over `keyring`.
pub mod device_key;
#[cfg(feature = "desktop")]
mod device_keyring;
// Both keys written to Secret Service as bytes, not text (issue #198).
#[cfg(all(feature = "desktop", not(target_os = "android")))]
mod secret_bytes;
// The message store's presence key (K2 of the split vault), which opens
// the messages' tier only with the person there:
// its rules plain `std` (`make test-shell`), its platforms and commands in
// presence_keyring.rs (the Secure Enclave, Windows Hello, Secret Service).
pub mod presence_key;
#[cfg(feature = "desktop")]
mod presence_keyring;
// The credential store's entries read once per process (else the Mac's
// keychain asks ten times at a start), and the lock's
// own log: plain `std` (`make test-shell`).
pub mod kept_cache;
pub mod lock_log;
// The messages lock with the device: what macOS and Windows
// say of the session's lock and what the shell sends libtacky for it,
// plain `std` (`make test-shell`); the hooks in device_lock_watch.rs.
pub mod device_lock;
#[cfg(feature = "desktop")]
mod device_lock_watch;
// The network changed under the app: what counts and when libtacky is
// told, plain `std` (`make test-shell`); the hooks in net_change_watch.rs.
pub mod net_change;
#[cfg(all(feature = "desktop", any(target_os = "linux", target_os = "windows", target_os = "macos")))]
mod net_change_watch;
#[cfg(feature = "desktop")]
/// Screenshot protection: the windows' content protection (macOS).
mod screen_protect;
// The system tray (desktop only), over `tray_logic` below.
#[cfg(feature = "desktop")]
mod tray;
// SIGTERM, SIGINT and SIGHUP quit as Quit does, the streams closed
// (interop#88).
#[cfg(all(feature = "desktop", unix, not(target_os = "android")))]
mod quit_signal;
// Linux's tray icon as the app's own StatusNotifierItem (ksni), its
// clicks the app's; tray.rs falls back to the AppIndicator one.
#[cfg(all(feature = "desktop", unix, not(target_os = "macos"), not(target_os = "android")))]
mod tray_sni;
// macOS's menu bar and Dock menu in the page's words, over `tray_logic`.
#[cfg(feature = "desktop")]
mod app_menu;
// Open at Login on macOS (background.rs): plain std, `make test-shell`.
#[cfg(all(feature = "desktop", target_os = "macos"))]
mod login_item;
// A window whose web process died loads its page again (app.rs `revive`):
// plain std, `make test-shell`.
#[cfg(all(feature = "desktop", unix, not(target_os = "android")))]
mod web_process;
// A closed window's web view freed, so that its page's process ends (Linux).
#[cfg(all(feature = "desktop", unix, not(target_os = "macos"), not(target_os = "android")))]
mod view_let_go;
// Touch ID reuse after the Mac's own unlock (presence_keyring.rs): plain
// std, `make test-shell`.
#[cfg(all(feature = "desktop", target_os = "macos"))]
mod touch_reuse;
// The tray's badge, what closing the window does (hide or quit) and its menu's words: plain
// `std`, tested alone under `make test-shell` like the above.
pub mod tray_logic;
// The main window's title bar: its own on Linux, macOS's overlay on macOS
// (desktop only), over `frame_logic` below.
#[cfg(feature = "desktop")]
mod window_frame;
// Whether the app draws its title bar, the desktop's title-bar settings'
// defaults and the setting's file: plain `std` (`make test-shell`).
pub mod frame_logic;
// The backend's frames gathered into runs on their way to the page
// (`app.rs`): plain `std` (`make test-shell`).
pub mod frame_batch;
// The page windows, and which of the backend's frames each one gets
// (`app.rs`): plain `std` (`make test-shell`).
pub mod page_windows;
// The call windows: labels, registry, places on the screen and the tile's
// corners, and what is kept between calls (`call_window.rs`): plain `std`
// (`make test-shell`).
pub mod call_windows;
// `--profile NAME`: a store of its own and several instances, its flag,
// directories and names (`app.rs`): plain `std` (`make test-shell`).
pub mod profile;
// The native engine's video frame streams, read for the page's
// `tackyvideo` requests (`app.rs`): plain `std` (`make test-shell`).
pub mod video_frames;

use std::ffi::{CString, c_char, c_void};
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::ptr;

#[repr(C)]
struct CTacky {
    _opaque: [u8; 0],
}

type EmitFn = unsafe extern "C" fn(ud: *mut c_void, json: *const c_char, len: usize);

#[cfg(not(feature = "fake-tacky"))]
unsafe extern "C" {
    fn tacky_create(backend_args: *const *const c_char, emit: EmitFn, ud: *mut c_void) -> *mut CTacky;
    fn tacky_send(t: *mut CTacky, json: *const c_char, len: usize);
    fn tacky_destroy(t: *mut CTacky);
    fn tacky_destroy_wait(t: *mut CTacky, max_ms: std::ffi::c_uint);
}

// The four functions in Rust, for the tests of the binding and the glue
// over it without libtacky.a (`make coverage-shell-all`): build.rs links no
// archive under this feature. Never in a build anyone runs.
#[cfg(feature = "fake-tacky")]
pub mod fake_tacky;
// The Tauri glue's tests, on the real app under a display of their own.
#[cfg(all(test, feature = "fake-tacky", feature = "desktop", unix, not(target_os = "macos"), not(target_os = "android")))]
mod app_tests;
#[cfg(feature = "fake-tacky")]
use fake_tacky::{tacky_create, tacky_destroy, tacky_destroy_wait, tacky_send};

/// What went wrong before the backend was ever running.
#[derive(Debug)]
pub enum StartError {
    /// An argument held an interior NUL, so it cannot cross as a C string.
    BadArgument(String),
    /// `tacky_create` returned NULL: allocation or thread spawn failed.
    Create,
}

impl std::fmt::Display for StartError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::BadArgument(a) => write!(f, "backend argument holds a NUL byte: {a:?}"),
            Self::Create => f.write_str("tacky_create failed (allocation or thread spawn)"),
        }
    }
}

impl std::error::Error for StartError {}

/// A running backend.
///
/// Dropping it calls `tacky_destroy`, which stops the event loop, joins the
/// backend thread and guarantees no further callbacks. That is why the boxed
/// closure is freed only after the destroy call returns.
pub struct Tacky {
    handle: *mut CTacky,
    /// The boxed sink, kept alive for exactly as long as C holds its pointer.
    sink: *mut Box<dyn Fn(&str) + Send + 'static>,
}

// The C side is explicitly safe to send to and from any thread (`tacky_send`
// queues; create/destroy are driven from one owning thread, which `&mut self`
// and `Drop` already enforce). It is **not** `Sync`: two threads calling
// `send` concurrently is allowed by the header, but nothing here needs it, and
// claiming it would be a promise this type has not been tested to keep.
unsafe impl Send for Tacky {}

impl Tacky {
    /// Start the backend.
    ///
    /// `args` are forwarded to taco's constructor -- the same strings the other
    /// hosts pass, such as `--transient 1`. `sink` receives every frame the
    /// backend emits, **on the backend thread**.
    pub fn new<F>(args: &[&str], sink: F) -> Result<Self, StartError>
    where
        F: Fn(&str) + Send + 'static,
    {
        let boxed: Box<Box<dyn Fn(&str) + Send + 'static>> = Box::new(Box::new(sink));
        let sink = Box::into_raw(boxed);

        let owned: Vec<CString> = args
            .iter()
            .map(|a| CString::new(*a).map_err(|_| StartError::BadArgument((*a).to_owned())))
            .collect::<Result<_, _>>()
            .inspect_err(|_| {
                // Nothing has reached C yet, so the box is ours to free.
                drop(unsafe { Box::from_raw(sink) });
            })?;
        let mut argv: Vec<*const c_char> = owned.iter().map(|c| c.as_ptr()).collect();
        argv.push(ptr::null());

        // SAFETY: `argv` is NULL-terminated and outlives the call; `sink` is a
        // live pointer that stays live until `Drop`; `on_emit` matches the
        // header's signature. The callback may fire before this returns, which
        // is fine -- `sink` is already fully initialised.
        let handle = unsafe { tacky_create(argv.as_ptr(), on_emit, sink.cast()) };
        if handle.is_null() {
            drop(unsafe { Box::from_raw(sink) });
            return Err(StartError::Create);
        }
        Ok(Self { handle, sink })
    }

    /// Queue one frame. Safe from any thread; returns as soon as it is queued.
    ///
    /// A frame holding an interior NUL is refused rather than truncated: the C
    /// side takes a pointer and a length, but a NUL inside JSON is not
    /// something Tacky could parse anyway.
    pub fn send(&self, frame: &str) -> bool {
        if frame.as_bytes().contains(&0) {
            return false;
        }
        // SAFETY: the bytes are copied by the callee, and the handle is live
        // for as long as `self` is.
        unsafe { tacky_send(self.handle, frame.as_ptr().cast(), frame.len()) };
        true
    }
}

impl Tacky {
    /// Stop the backend as dropping does, but waiting up to `max_ms` for its
    /// destroy to end (0: until it has) rather than tacky_destroy's two
    /// seconds. For the process's way out: a destroy still running when the
    /// process exits had its last store commit crash under the exit
    /// handlers (`tacky_destroy_wait`, libtacky embed/tacky.h).
    pub fn destroy_waiting(self, max_ms: u32) {
        let this = std::mem::ManuallyDrop::new(self);
        // SAFETY: as in `drop`: no callback is in flight once the call has
        // returned, so the sink is ours to free; `drop` does not run again.
        unsafe {
            tacky_destroy_wait(this.handle, max_ms);
            drop(Box::from_raw(this.sink));
        }
    }
}

impl Drop for Tacky {
    fn drop(&mut self) {
        // SAFETY: destroy joins the backend thread, so no callback can be in
        // flight afterwards and the sink is ours to free again.
        unsafe {
            tacky_destroy(self.handle);
            drop(Box::from_raw(self.sink));
        }
    }
}

impl std::fmt::Debug for Tacky {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Tacky").finish_non_exhaustive()
    }
}

/// The page's copy of one frame the backend emitted.
///
/// The header says UTF-8. Anything else is a backend bug, and decoding it
/// lossily would put an invented frame into the UI -- but dropping it
/// silently would leave a request waiting out its timeout with nothing
/// said. So it becomes an `error Background` event, the
/// one the page's backend notice already shows, naming what was lost.
fn frame_text(bytes: &[u8]) -> String {
    match std::str::from_utf8(bytes) {
        Ok(text) => text.to_owned(),
        Err(_) => format!(
            r#"["event","error","Background",{{"message":"the backend sent a frame that was not UTF-8 ({} bytes); it was dropped","errorinfo":""}}]"#,
            bytes.len()
        ),
    }
}

#[cfg(test)]
mod tests {
    use super::frame_text;

    #[test]
    fn a_frame_that_is_not_utf8_becomes_an_error_event_rather_than_silence() {
        assert_eq!(frame_text("[\"result\",1,\"é\"]".as_bytes()), "[\"result\",1,\"é\"]");
        let text = frame_text(b"[\"result\",1,\"\xed\xa0\x80\"]");
        assert!(text.starts_with(r#"["event","error","Background",{"message":"the backend sent a frame that was not UTF-8 (18 bytes)"#), "{text}");
    }
}

/// The C callback. Copies, then calls the boxed closure, catching any panic.
unsafe extern "C" fn on_emit(ud: *mut c_void, json: *const c_char, len: usize) {
    if ud.is_null() || json.is_null() {
        return;
    }
    // SAFETY: `ud` is the pointer handed to `tacky_create`, still live because
    // `Drop` frees it only after `tacky_destroy` has joined this thread.
    let sink = unsafe { &*(ud as *const Box<dyn Fn(&str) + Send + 'static>) };
    // SAFETY: the header guarantees `len` readable bytes for the duration of
    // the call; the copy ends before it returns.
    let bytes = unsafe { std::slice::from_raw_parts(json.cast::<u8>(), len) };
    let owned = frame_text(bytes);
    // Unwinding through a C frame is undefined behaviour, so a panicking sink
    // is swallowed here rather than taking the process down from inside Tcl.
    let _ = catch_unwind(AssertUnwindSafe(|| sink(&owned)));
}

/// The binding against the fake backend (`fake_tacky.rs`), as the header
/// says it behaves: the callback on the backend thread, copied bytes, no
/// callback after destroy.
#[cfg(all(test, feature = "fake-tacky"))]
mod binding_tests {
    use super::fake_tacky::{Event, log};
    use super::{StartError, Tacky};
    use std::sync::mpsc::{Receiver, channel};
    use std::sync::{Arc, Mutex};
    use std::time::Duration;

    /// Every test's sink is of this one type, so `Tacky::new` is
    /// instantiated once for them all.
    type Sink = Box<dyn Fn(&str) + Send + 'static>;

    fn sink(f: impl Fn(&str) + Send + 'static) -> Sink {
        Box::new(f)
    }

    fn start(id: &str, extra: &[&str]) -> (Tacky, Receiver<(String, std::thread::ThreadId)>) {
        let (tx, rx) = channel();
        let tx = Mutex::new(tx);
        let mut args = vec!["--fake-id", id];
        args.extend_from_slice(extra);
        let t = Tacky::new(
            &args,
            sink(move |f| {
                let _ = tx.lock().unwrap().send((f.to_owned(), std::thread::current().id()));
            }),
        )
        .expect("started");
        (t, rx)
    }

    fn next(rx: &Receiver<(String, std::thread::ThreadId)>) -> (String, std::thread::ThreadId) {
        rx.recv_timeout(Duration::from_secs(5)).expect("a frame")
    }

    #[test]
    fn the_arguments_reach_the_backend_in_order_and_frames_come_back_on_its_thread() {
        let (t, rx) = start("b-args", &["--transient", "1"]);
        assert_eq!(log("b-args"), vec![Event::Created(vec!["--fake-id".into(), "b-args".into(), "--transient".into(), "1".into()])]);
        assert!(t.send(r#"["roster","list",{},1]"#));
        let (frame, thread) = next(&rx);
        assert_eq!(frame, r#"["roster","list",{},1]"#);
        assert_ne!(thread, std::thread::current().id(), "the sink runs on the backend thread");
        assert_eq!(format!("{t:?}"), "Tacky { .. }");
        drop(t);
        assert_eq!(log("b-args").last(), Some(&Event::Destroyed));
    }

    #[test]
    fn a_frame_holding_a_nul_is_refused_and_never_sent() {
        let (t, rx) = start("b-nul", &[]);
        assert!(!t.send("[\"a\0\"]"));
        assert!(t.send("[]"));
        assert_eq!(next(&rx).0, "[]");
        assert_eq!(log("b-nul"), vec![Event::Created(vec!["--fake-id".into(), "b-nul".into()]), Event::Sent("[]".into())]);
    }

    #[test]
    fn an_argument_holding_a_nul_is_refused_before_c_sees_anything() {
        let err = Tacky::new(&["--fake-id", "b-badarg", "a\0b"], sink(|_| {})).unwrap_err();
        assert!(matches!(&err, StartError::BadArgument(a) if a == "a\0b"));
        assert_eq!(err.to_string(), "backend argument holds a NUL byte: \"a\\0b\"");
        assert!(log("b-badarg").is_empty(), "nothing was created");
    }

    #[test]
    fn a_backend_that_cannot_be_made_is_an_error() {
        let err = Tacky::new(&["--fake-fail", "1"], sink(|_| {})).unwrap_err();
        assert!(matches!(err, StartError::Create));
        assert_eq!(err.to_string(), "tacky_create failed (allocation or thread spawn)");
        let _: &dyn std::error::Error = &err;
    }

    #[test]
    fn a_frame_emitted_while_the_backend_is_made_is_not_lost() {
        let (_t, rx) = start("b-hello", &["--fake-hello", r#"["event","ready"]"#]);
        assert_eq!(next(&rx).0, r#"["event","ready"]"#);
    }

    #[test]
    fn a_frame_that_is_not_utf8_reaches_the_sink_as_an_error_event() {
        let (t, rx) = start("b-bytes", &[]);
        assert!(t.send("!bytes"));
        let frame = next(&rx).0;
        assert!(frame.starts_with(r#"["event","error","Background",{"message":"the backend sent a frame that was not UTF-8 (3 bytes)"#), "{frame}");
    }

    #[test]
    fn a_panicking_sink_is_caught_and_the_next_frame_still_arrives() {
        let (tx, rx) = channel();
        let tx = Mutex::new(tx);
        let t = Tacky::new(
            &["--fake-id", "b-panic"],
            sink(move |f| {
                if f == "boom" {
                    panic!("the sink panicked");
                }
                let _ = tx.lock().unwrap().send(f.to_owned());
            }),
        )
        .unwrap();
        assert!(t.send("boom"));
        assert!(t.send("after"));
        assert_eq!(rx.recv_timeout(Duration::from_secs(5)).unwrap(), "after");
    }

    #[test]
    fn destroy_waiting_names_its_bound_and_no_frame_comes_after_it() {
        let seen = Arc::new(Mutex::new(Vec::<String>::new()));
        let s = seen.clone();
        let t = Tacky::new(&["--fake-id", "b-wait"], sink(move |f| s.lock().unwrap().push(f.to_owned()))).unwrap();
        for n in 0..50 {
            assert!(t.send(&format!("[{n}]")));
        }
        t.destroy_waiting(1234);
        let after = seen.lock().unwrap().len();
        assert_eq!(log("b-wait").last(), Some(&Event::DestroyedWaiting(1234)));
        std::thread::sleep(Duration::from_millis(50));
        assert_eq!(seen.lock().unwrap().len(), after);
    }

    #[test]
    fn the_callback_ignores_a_null_user_data_or_frame() {
        // SAFETY: both nulls are what the callback must refuse to read.
        unsafe {
            super::on_emit(std::ptr::null_mut(), c"x".as_ptr(), 1);
            let sink: Box<Box<dyn Fn(&str) + Send>> = Box::new(Box::new(|_| panic!("called")));
            let ud = Box::into_raw(sink);
            super::on_emit(ud.cast(), std::ptr::null(), 0);
            drop(Box::from_raw(ud));
        }
    }
}
