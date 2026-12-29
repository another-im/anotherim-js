//! The Tauri application, desktop and Android alike.
//!
//! It is a *pipe*, not a client: the window holds the same UI a browser loads
//! from `ui/`, and this process links `libtacky.a` and moves JSON frames
//! between the two. Nothing here knows what a roster or a message is, which is
//! the whole point -- Tacky's ~230 methods of business logic stay where they
//! are (README.md §1).
//!
//! ```text
//!  webview (ui/)  --invoke("tacky_send", frame)-->  this process
//!                 <--emit("tacky://frames") ------   (a run of frames each)
//!                                                  |
//!                                   tacky_send / tacky_emit (embed/tacky.h)
//!                                                  v
//!                                              libtacky.a
//! ```

//! On Android the same `run` is the activity's entry point
//! (`tauri::mobile_entry_point`): the window is the system WebView, the
//! backend runs in-process from `libtacky-android.a` exactly as it does on
//! the desktop, and what has no meaning there -- one instance per session,
//! D-Bus notifications, the UnifiedPush connector -- is compiled out.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, OnceLock};

use crate::Tacky;
use crate::frame_batch::{self, FrameQueue};
use crate::page_windows;
use crate::shell_frames::{Pending, TOKEN_PREFIX};
use crate::{background, badge, call_notice, call_window, call_windows, clipboard, console_window, console_windows, device_keyring, device_lock_watch, files, presence_keyring, sticker_webp, screen_protect, notify, page_window, sso, tray, unifiedpush, window_frame};
use tauri::{AppHandle, Emitter, Manager, State};

/// The event the backend's frames arrive on in the webview, a run of them
/// each time: a JSON array of frames (`frame_batch.rs`).
const FRAMES_EVENT: &str = "tacky://frames";

/// The frames on their way to the page windows (`frame_batch.rs`), each
/// with the window it is for: a reply's, by its token, or None for an event,
/// which every page window gets (`page_windows.rs`).
static FRAMES: FrameQueue<(Option<u64>, String)> = FrameQueue::new();

/// The main page listens for frames: set by its first `tacky_ready`.
static PAGE_READY: ReadyFlag = ReadyFlag::new();

/// Set once the app's backend is in `Backend` (or its start failed):
/// `tacky_ready` waits for it. On Android the backend is taken or made on a
/// thread of its own, after the window (`start_backend`).
static BACKEND_PLACED: ReadyFlag = ReadyFlag::new();

/// Set by the first `start_backend`: the setup's and a push start's
/// `make_the_rest` start it once between them, placed or not yet.
static BACKEND_BEGUN: AtomicBool = AtomicBool::new(false);

/// How long `tacky_ready` waits for the backend to be placed: past it the
/// page hears there is none and says so (its start's own watch, boot-watch.ts).
const BACKEND_PLACED_WAIT: std::time::Duration = std::time::Duration::from_secs(120);

/// How long the frames wait for the main page before they go anyway.
const PAGE_READY_WAIT: std::time::Duration = std::time::Duration::from_secs(10);

/// A flag set once, with a wait for it.
struct ReadyFlag {
    set: Mutex<bool>,
    changed: std::sync::Condvar,
}

impl ReadyFlag {
    const fn new() -> Self {
        Self { set: Mutex::new(false), changed: std::sync::Condvar::new() }
    }

    fn set(&self) {
        *self.set.lock().unwrap_or_else(|e| e.into_inner()) = true;
        self.changed.notify_all();
    }

    /// Until it is set, or `limit` has passed: whether it is.
    fn wait(&self, limit: std::time::Duration) -> bool {
        let guard = self.set.lock().unwrap_or_else(|e| e.into_inner());
        let (guard, _) = self.changed.wait_timeout_while(guard, limit, |set| !*set).unwrap_or_else(|e| e.into_inner());
        *guard
    }
}

/// Hand each page window its share of the queued frames, a run per event,
/// for as long as the app runs. On a thread of its own, so the backend's
/// emit callback only queues. `Emitter::emit_str_to` takes the payload as
/// JSON as it is. To each page window by name: an XML console window has no
/// business with the backend's frames (and no permission to listen for
/// them).
fn send_frames(app: AppHandle) {
    // Nothing until the main page listens (`tacky_ready`): what the backend
    // says as it starts (`account <Added>` for every account it knows) would
    // otherwise reach a page that has no listener yet and be lost, which
    // the backend's start begun before the window makes likelier. Queued
    // meanwhile; a page that never says so (it failed to start) gets them
    // after PAGE_READY_WAIT, as before.
    PAGE_READY.wait(PAGE_READY_WAIT);
    loop {
        let run = FRAMES.take(frame_batch::GATHER);
        // The page windows and the call windows (call_window.rs), each by
        // its number, which says whose a reply is.
        let labels: Vec<(u64, String)> = app
            .webview_windows()
            .keys()
            .filter_map(|l| page_windows::number_of(l).or_else(|| call_windows::number_of(l)).map(|n| (n, l.clone())))
            .collect();
        let windows: Vec<u64> = labels.iter().map(|(n, _)| *n).collect();
        let is_json = |f: &str| serde_json::from_str::<serde::de::IgnoredAny>(f).is_ok();
        for (n, frames) in page_windows::share(&run, &windows) {
            let Some(label) = labels.iter().find(|(m, _)| *m == n).map(|(_, l)| l.clone()) else { continue };
            for event in frame_batch::events(frames, frame_batch::MAX_EVENT_BYTES, is_json) {
                if let Err(err) = app.emit_str_to(label.as_str(), FRAMES_EVENT, event) {
                    eprintln!("anotherim: could not deliver the backend's frames to {label}: {err}");
                }
            }
        }
    }
}

/// The window the page and its backend live in (tauri.conf.json); the
/// others beside it are `main-N` (`page_windows.rs`).
const MAIN_WINDOW: &str = page_windows::MAIN;

/// Print every frame in both directions when `$ANOTHERIM_TRACE` is set.
///
/// The webview's own console is inside the window and awkward to read while
/// the backend is being brought up; this puts both halves of the conversation
/// on the terminal, in order, which is how the protocol is actually debugged.
/// Bring a window to the front: out of the dock or the taskbar, shown and
/// focused. Android's activity has no minimised state, nor the method.
pub(crate) fn bring_up(window: &tauri::WebviewWindow) {
    bring_up_with(window, None);
}

/// `bring_up` with the desktop's startup token for it, when the click or
/// the launch that asked brought one (a notice's, a second launch's): on
/// Wayland the window takes the focus only with one (activation.rs).
pub(crate) fn bring_up_with(window: &tauri::WebviewWindow, token: Option<String>) {
    #[cfg(not(target_os = "android"))]
    let _ = window.unminimize();
    let _ = window.show();
    crate::activation::present(window, token);
}

/// `bring_up` for a drop on the window (`files.rs`'s `window_drop_raise`),
/// with the time of the drag's last motion over it (GDK's; 0 for none):
/// X11's window managers give the focus to a window presented with a time
/// later than the user's last action elsewhere.
pub(crate) fn bring_up_at(window: &tauri::WebviewWindow, time: u32) {
    #[cfg(not(target_os = "android"))]
    let _ = window.unminimize();
    let _ = window.show();
    crate::activation::present_at(window, time);
}

/// `ANOTHERIM_TRACE` set: every frame to and from the backend on stderr,
/// keys, passphrases and what people wrote taken out
/// (`shell_frames::redacted`): on Windows and macOS stderr is the kept log.
pub(crate) fn tracing() -> bool {
    static ON: OnceLock<bool> = OnceLock::new();
    *ON.get_or_init(|| std::env::var_os("ANOTHERIM_TRACE").is_some())
}

/// A frame as the trace writes it: without a backup code either (log_mask.rs).
fn traced(frame: &str) -> String {
    crate::log_mask::mask(&crate::shell_frames::redacted(frame))
}

/// The running backend, once the app has one.
struct Backend(Mutex<Option<Tacky>>);

/// Whether webview `label` may read the native engine's video (the
/// `tackyvideo` scheme): the page windows (`main`, `main-N`; on Android
/// the one), which draw a call in the page, and the call windows
/// (`call-N`). Never an app window (`app-N`: a webxdc app or a gateway's
/// web app, in a window or attached in the page), an XML console, or
/// anything else.
pub(crate) fn plays_video(label: &str) -> bool {
    page_windows::is_page(label) || call_windows::is_call_label(label)
}

/// Stop the backend, if one runs: `Tacky::drop` is `tacky_destroy`, which
/// runs `taco destroy` -- the stores closed, every stream closed politely.
///
/// Managed state is never dropped by Tauri, so without this the process
/// would exit with the backend still in it: the server would keep a
/// hibernated stream-management session and hold or lose what was sent to
/// it meanwhile, and no store would be closed. Called from
/// `RunEvent::Exit` and before the push-started path's own `exit`, and
/// ahead of the exit for a signal (`quit_on_signal`), each with its bound. The
/// backend is taken out under the lock and dropped after it, so a
/// `tacky_send` racing the exit finds "not running" rather than waiting on
/// the destroy.
fn stop_backend(app: &AppHandle, max_ms: u32) {
    let Some(state) = app.try_state::<Backend>() else { return };
    let tacky = state.0.lock().ok().and_then(|mut guard| guard.take());
    // Waited for, since the process exits next: tacky_destroy's two seconds
    // left a slower destroy (three accounts, a request in flight) running
    // into the exit, and its last store commit crashed in SQLCipher under
    // the exit handlers on every quit. Bounded all the same, so a wedged
    // backend cannot hold the quit for good; the windows are gone by now.
    if let Some(tacky) = tacky {
        tacky.destroy_waiting(max_ms);
    }
}

/// How long the way out waits for the backend's destroy (`stop_backend`).
const QUIT_WAIT_MS: u32 = 10_000;

/// How long a quit by SIGTERM, SIGINT or SIGHUP waits for it
/// (quit_signal.rs): a logout or shutdown is not held up longer by a slow
/// server. Long enough for `</stream:stream>` on every account, which goes
/// out first; a store commit still running at the bound is cut short.
pub(crate) const SIGNAL_WAIT_MS: u32 = 2_000;

/// Quit for a signal (quit_signal.rs, interop#88), off the main thread: the
/// backend stopped here first, every stream closed as Quit closes them and
/// within `SIGNAL_WAIT_MS`, without waiting on the event loop; then Quit's
/// own way out on the main thread, whose `RunEvent::Exit` finds the
/// backend gone. The backend before the exit, since the process ends with
/// the loop and would cut its destroy short.
#[cfg(all(unix, not(target_os = "android")))]
pub(crate) fn quit_on_signal(app: &AppHandle) {
    tray::let_pages_write(app);
    stop_backend(app, SIGNAL_WAIT_MS);
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || handle.exit(0));
}

/// Set once, so the emit callback -- which fires on the backend thread, and
/// can fire before `Tacky::new` has even returned -- has somewhere to put a
/// frame without borrowing anything from the app's setup closure.
static APP: OnceLock<AppHandle> = OnceLock::new();

/// Queue one frame for the backend.
///
/// Returns an error string rather than panicking, because the only ways this
/// fails are a frame holding a NUL and a backend that never started, and both
/// belong in the UI's console rather than in a crash.
#[tauri::command]
fn tacky_send(frame: String, backend: State<'_, Backend>) -> Result<(), String> {
    if claims_a_shell_token(&frame) {
        return Err("tokens beginning \"shell-\" are the shell's own".to_owned());
    }
    let guard = backend.0.lock().map_err(|_| "backend lock poisoned".to_owned())?;
    let tacky = guard.as_ref().ok_or_else(|| "backend is not running".to_owned())?;
    if tracing() {
        eprintln!("-> {}", traced(&frame));
    }
    if tacky.send(&frame) {
        Ok(())
    } else {
        Err("frame holds a NUL byte".to_owned())
    }
}

/// The shell's requests in flight (`shell_frames.rs`): their replies are
/// taken out of the stream before it reaches the page.
static SHELL_REQUESTS: Pending = Pending::new();


/// A page frame whose token is a string the shell would use. Refused, so the
/// page cannot have a reply to it taken for the shell's (or one of the
/// shell's taken for its own). One that might name such a token and is not
/// JSON serde reads (a trailing comma, a lone surrogate's escape) is
/// refused too (B1-L1): the backend's reader may be more lenient and read a
/// shell token in it after all.
fn claims_a_shell_token(frame: &str) -> bool {
    if !crate::shell_frames::may_name_a_shell_token(frame) {
        return false;
    }
    match serde_json::from_str::<serde_json::Value>(frame) {
        Ok(v) => v.get(3).and_then(|t| t.as_str()).is_some_and(|t| t.starts_with(TOKEN_PREFIX)),
        Err(_) => true,
    }
}

/// Queue a frame of the shell's own on whichever backend is up: the app's,
/// or on Android the one a push started with no activity (`headless.rs`),
/// so the call buttons and the network watch reach a backend that runs
/// without a page as well.
fn backend_send(frame: &str) -> Result<(), String> {
    if let Some(backend) = APP.get().and_then(|app| app.try_state::<Backend>()) {
        let guard = backend.0.lock().map_err(|_| "backend lock poisoned".to_owned())?;
        if let Some(tacky) = guard.as_ref() {
            return if tacky.send(frame) { Ok(()) } else { Err("frame holds a NUL byte".to_owned()) };
        }
    }
    #[cfg(target_os = "android")]
    if let Some(sent) = crate::headless::send(frame) {
        return sent;
    }
    Err("backend is not running".to_owned())
}

/// Send the backend a request of the shell's own and wait for its reply:
/// the result's data, or the backend's error text. `args` is the argument
/// object's JSON. On Android this is how the native call surface answers,
/// declines and hangs up while the page is asleep (`native_calls.rs`); on
/// the desktop it is how an XML console window's console is turned on and
/// off (`console_window.rs`), that window having no backend of its own.
pub(crate) fn shell_request(module: &str, method: &str, args: &str) -> Result<serde_json::Value, String> {
    // A method the backend never answers goes without a token and is not
    // waited for (shell_frames.rs, NOT_ANSWERED).
    if crate::shell_frames::not_answered(module, method) {
        let frame = format!("[{},{},{args}]", serde_json::Value::from(module), serde_json::Value::from(method));
        if tracing() {
            eprintln!("-> {} (the shell's own, unanswered)", traced(&frame));
        }
        return backend_send(&frame).map(|()| serde_json::Value::Null);
    }
    let (token, rx) = SHELL_REQUESTS.begin();
    let frame = format!(
        "[{},{},{args},{}]",
        serde_json::Value::from(module),
        serde_json::Value::from(method),
        serde_json::Value::from(token.as_str())
    );
    if tracing() {
        eprintln!("-> {} (the shell's own request)", traced(&frame));
    }
    if let Err(err) = backend_send(&frame) {
        SHELL_REQUESTS.cancel(&token);
        return Err(err);
    }
    let reply = rx.recv_timeout(crate::shell_frames::reply_wait(module, method)).map_err(|_| {
        SHELL_REQUESTS.cancel(&token);
        format!("the backend did not answer {module} {method}")
    })?;
    let v: serde_json::Value = serde_json::from_str(&reply).map_err(|e| format!("the backend's reply was not JSON: {e}"))?;
    match v.get(0).and_then(|k| k.as_str()) {
        Some("result") => Ok(v.get(2).cloned().unwrap_or(serde_json::Value::Null)),
        _ => Err(v.get(2).and_then(|m| m.as_str()).unwrap_or("the backend refused").to_owned()),
    }
}

/// A frame the shell takes before the page sees it: a reply to the shell's
/// own request goes to it and never to the page (true). On the way past, on
/// Android, the native call surface hears a call's life from here, since the
/// page may be asleep (native_calls.rs). On the backend thread, for the
/// app's backend and for the one a push started (headless.rs).
pub(crate) fn shell_takes(frame: &str) -> bool {
    if SHELL_REQUESTS.deliver(frame) {
        if tracing() {
            eprintln!("<- {} (a reply to the shell's own request)", traced(frame));
        }
        return true;
    }
    if tracing() {
        eprintln!("<- {}", traced(frame));
    }
    note_storage_event(frame);
    #[cfg(target_os = "android")]
    crate::native_calls::on_frame(frame);
    #[cfg(feature = "desktop")]
    crate::notify::on_frame(frame);
    // An account's connect, for a push that named no chat (unifiedpush.rs).
    #[cfg(all(unix, not(target_os = "macos"), not(target_os = "android")))]
    crate::unifiedpush::on_frame(frame);
    #[cfg(feature = "xml-log")]
    crate::xml_log::on_frame(frame);
    false
}

/// The app's handle, once its setup has begun.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub(crate) fn app_handle() -> Option<AppHandle> {
    APP.get().cloned()
}

/// libtacky's storage events in the lock's log (lock_log.rs): the name and
/// the reason, nothing else of the frame.
fn note_storage_event(frame: &str) {
    if !frame.starts_with(r#"["event","storage","#) {
        return;
    }
    let Ok(v) = serde_json::from_str::<serde_json::Value>(frame) else { return };
    let name = v.get(2).and_then(|n| n.as_str()).unwrap_or("");
    if !name.contains("ock") && !name.contains("Destroyed") {
        return;
    }
    let reason = v.get(3).and_then(|a| a.get("reason")).map(|r| r.to_string()).unwrap_or_default();
    crate::lock_log::note(&format!("libtacky: storage {name} {reason}"));
}

/// A backend frame to the page's window.
pub(crate) fn to_page(frame: &str) {
    // An account's XML console events go to its console window once that
    // window's page has attached (console_window.rs), and then not to the
    // main window, which has no use for them. A channel's send queues like
    // `emit`.
    if let Some(sinks) = console_window::CONSOLES.route(frame) {
        for sink in sinks {
            let _ = sink.send(frame.to_owned());
        }
        return;
    }
    // On the backend thread, which only queues it, so the header's "do not
    // block, do not re-enter" holds: `send_frames` hands each page window a
    // run of frames at a time (`frame_batch.rs`), a reply to the window
    // whose token it carries and an event to all (`page_windows.rs`).
    crate::start_trace::frame();
    FRAMES.push((page_windows::reply_window(frame), frame.to_owned()));
}

/// Whether the Tauri app runs in this process: set as its setup begins,
/// and kept for the life of the process (the activity may come and go; the
/// app and its backend stay).
#[cfg(target_os = "android")]
pub(crate) fn app_up() -> bool {
    APP.get().is_some()
}

/// Answer once the backend exists.
///
/// The webview calls this before sending anything. It says nothing about
/// whether the *interpreter* has finished booting -- `tacky_create` returns as
/// soon as requests can be queued, and queued requests are processed in order
/// once it is up, so there is nothing to wait for beyond this.
///
/// On Android the backend may not be placed yet when the page asks: the app
/// takes it over from a push's run, or waits for one still stopping, on a
/// thread of its own (`start_backend`). The answer waits for it then, off
/// the event loop (an async command), and the page's start with it, under
/// the shell's spinner.
#[tauri::command]
async fn tacky_ready(app: AppHandle) -> Result<bool, String> {
    crate::start_trace::step("ready");
    // Called once the page listens (ui/src/protocol/tauri-transport.ts):
    // the frames held for it go now (`send_frames`).
    PAGE_READY.set();
    let placed = tauri::async_runtime::spawn_blocking(|| BACKEND_PLACED.wait(BACKEND_PLACED_WAIT)).await.unwrap_or(false);
    if !placed {
        eprintln!("anotherim: the page asked for the backend and none was placed within {BACKEND_PLACED_WAIT:?}");
    }
    let backend = app.state::<Backend>();
    let guard = backend.0.lock().map_err(|_| "backend lock poisoned".to_owned())?;
    Ok(guard.is_some())
}

/// What every page window gets once made, the main one and those beside it
/// (page_window.rs): on Linux, its own microphone and camera answered and
/// no pinch zoom, and in the Flatpak dropped files through the portal.
pub(crate) fn page_window_made(window: &tauri::WebviewWindow) {
    #[cfg(all(unix, not(target_os = "macos"), not(target_os = "android")))]
    {
        whole_frames(window);
        allow_own_capture(window);
        no_pinch_zoom(window);
        no_native_menu(window, true);
        own_file_chooser(window);
        no_empty_paste(window);
        revive_on_death(window);
        if crate::files::NATIVE_DROPS {
            own_drags(window);
        }
        if crate::files::NATIVE_DROPS && in_flatpak() {
            portal_drops(window);
        }
    }
    #[cfg(not(all(unix, not(target_os = "macos"), not(target_os = "android"))))]
    let _ = window;
}

/// The page of `window` loaded again: its web process is gone (web_process.rs).
#[cfg(all(unix, not(target_os = "android")))]
fn revive(label: &str, reload: impl FnOnce() -> Result<(), String>) {
    static RELOADS: Mutex<Option<crate::web_process::Reloads>> = Mutex::new(None);
    let again = RELOADS.lock().map(|mut r| r.get_or_insert_default().again(label, std::time::Instant::now())).unwrap_or(false);
    if !again {
        eprintln!("anotherim: {label}: its page's process is gone again and again; left as it is");
        return;
    }
    eprintln!("anotherim: {label}: its page's process is gone, the page loaded again");
    if let Err(err) = reload() {
        eprintln!("anotherim: {label}: the page was not loaded again: {err}");
    }
}

#[cfg(all(unix, not(target_os = "macos"), not(target_os = "android")))]
fn revive_on_death(window: &tauri::WebviewWindow) {
    let label = window.label().to_owned();
    let done = window.with_webview(move |wv| {
        use webkit2gtk::WebViewExt;
        wv.inner().connect_web_process_terminated(move |view, _| {
            revive(&label, || {
                view.reload();
                Ok(())
            });
        });
    });
    if let Err(err) = done {
        eprintln!("anotherim: a page whose process dies will stay blank, the webview was not reached: {err}");
    }
}

/// WebKitGTK's compositor set to paint whole frames (webkit_damage.rs):
/// the header's blink between two chats, a buffer of the compositor's swap
/// chain kept stale. The page still reports the damage of each frame; the
/// GTK3 UI process redraws the view whole regardless.
///
/// Before the view's first load (L-9): the web process takes the
/// preferences as they are when its page is made, at the view's first
/// load, which wry issues inside the window's `build()`; `with_webview`
/// runs only on a later turn of the loop, after it. So the features are
/// set from an emission hook on GtkWidget's `parent-set`, which wry's
/// `new_gtk` emits when it packs the new view into the window, before it
/// loads anything (wry 0.57 `add_to_container`, then `load_uri`): every
/// view of the process, the first window's included. Installed once,
/// before the main window is made (`make_window`); where it cannot be,
/// each page window's view is reached as before (`whole_frames`). The
/// line said once on stderr names whether the view had begun to load.
#[cfg(all(unix, not(target_os = "macos"), not(target_os = "android")))]
static DAMAGE_HOOKED: AtomicBool = AtomicBool::new(false);

/// The features to turn off, from `ANOTHERIM_WEBKIT_DAMAGE`; empty, said
/// once, when they are kept as they are.
#[cfg(all(unix, not(target_os = "macos"), not(target_os = "android")))]
fn damage_off() -> &'static [&'static str] {
    use crate::webkit_damage;
    static OFF: OnceLock<&'static [&'static str]> = OnceLock::new();
    OFF.get_or_init(|| {
        let keep = std::env::var(webkit_damage::KEEP_VAR).ok();
        let off = webkit_damage::off_features(keep.as_deref());
        if off.is_empty() {
            eprintln!("anotherim: WebKitGTK's damage features kept as they are ({}={})", webkit_damage::KEEP_VAR, keep.unwrap_or_default());
        }
        off
    })
}

/// The features off on `view`'s settings; said once, with whether the
/// view had already begun its first load. On GTK's thread.
#[cfg(all(unix, not(target_os = "macos"), not(target_os = "android")))]
fn damage_apply(view: &webkit2gtk::WebView, off: &'static [&'static str]) {
    use crate::webkit_damage::{self, Applied};
    use gtk::glib::translate::ToGlibPtr;
    use webkit2gtk::WebViewExt;
    static SAID: AtomicBool = AtomicBool::new(false);
    let Some(settings) = view.settings() else {
        eprintln!("anotherim: the webview has no settings, WebKit's damage features stay as they are");
        return;
    };
    let loading = view.is_loading() || view.uri().is_some_and(|u| !u.is_empty());
    let raw: *mut webkit2gtk::ffi::WebKitSettings = settings.to_glib_none().0;
    // SAFETY: the view's own WebKitSettings, alive for the call, on GTK's thread.
    let applied = unsafe { webkit_damage::apply(raw.cast::<std::ffi::c_void>(), off) };
    if SAID.swap(true, Ordering::SeqCst) {
        return;
    }
    let when = if loading { "after its first load began" } else { "before its first load" };
    match applied {
        Applied::NoApi => eprintln!("anotherim: WebKitGTK before 2.42, no feature API: damage features left as they are"),
        Applied::Off(turned) if turned.is_empty() => eprintln!("anotherim: WebKitGTK lists no damage feature, nothing to turn off"),
        Applied::Off(turned) => eprintln!(
            "anotherim: WebKitGTK damage features off {when}: {} ({}=1 keeps WebKit's default, =0 turns both off)",
            turned.join(", "),
            webkit_damage::KEEP_VAR
        ),
    }
}

/// The `parent-set` emission hook (`DAMAGE_HOOKED`), installed once on
/// the main thread. Its failure leaves the per-window path.
#[cfg(all(unix, not(target_os = "macos"), not(target_os = "android")))]
fn whole_frames_before_load() {
    use gtk::glib::gobject_ffi;
    use gtk::glib::translate::IntoGlib;
    use gtk::prelude::StaticType;
    if DAMAGE_HOOKED.load(Ordering::SeqCst) || !gtk::is_initialized_main_thread() {
        return;
    }
    if damage_off().is_empty() {
        DAMAGE_HOOKED.store(true, Ordering::SeqCst);
        return;
    }
    // On GTK's thread, for every `parent-set` of any widget: `values[0]` is
    // the widget; only a WebKitWebView's settings are touched.
    unsafe extern "C" fn hook(
        _hint: *mut gobject_ffi::GSignalInvocationHint,
        n: u32,
        values: *const gobject_ffi::GValue,
        _data: gtk::glib::ffi::gpointer,
    ) -> gtk::glib::ffi::gboolean {
        use gtk::glib::translate::FromGlibPtrNone;
        // SAFETY: GLib hands the emission's `n` values, the instance first;
        // the object is checked to be a WebKitWebView before it is taken as
        // one, and a reference is held for the call.
        unsafe {
            if n == 0 || values.is_null() {
                return gtk::glib::ffi::GTRUE;
            }
            let obj = gobject_ffi::g_value_get_object(values);
            if obj.is_null() || gobject_ffi::g_type_check_instance_is_a(obj.cast(), webkit2gtk::ffi::webkit_web_view_get_type()) == 0 {
                return gtk::glib::ffi::GTRUE;
            }
            let view = webkit2gtk::WebView::from_glib_none(obj.cast::<webkit2gtk::ffi::WebKitWebView>());
            damage_apply(&view, damage_off());
        }
        gtk::glib::ffi::GTRUE
    }
    let widget = gtk::Widget::static_type().into_glib();
    // SAFETY: GTK is initialised and this is its thread; the class is
    // referenced for good so its signals exist, and the hook is a plain
    // function with no data to free.
    let id = unsafe {
        gobject_ffi::g_type_class_ref(widget);
        gobject_ffi::g_signal_lookup(c"parent-set".as_ptr(), widget)
    };
    if id == 0 {
        eprintln!("anotherim: GtkWidget has no parent-set signal, WebKit's damage features follow each window");
        return;
    }
    // SAFETY: as above; `parent-set` is not a G_SIGNAL_NO_HOOKS signal.
    unsafe {
        gobject_ffi::g_signal_add_emission_hook(id, 0, Some(hook), std::ptr::null_mut(), None);
    }
    DAMAGE_HOOKED.store(true, Ordering::SeqCst);
}

/// The per-window path, where the hook is not installed: the window's view
/// reached on a later turn of the loop, after its first load was issued.
#[cfg(all(unix, not(target_os = "macos"), not(target_os = "android")))]
fn whole_frames(window: &tauri::WebviewWindow) {
    if DAMAGE_HOOKED.load(Ordering::SeqCst) {
        return;
    }
    let off = damage_off();
    if off.is_empty() {
        return;
    }
    if let Err(err) = window.with_webview(move |wv| damage_apply(&wv.inner(), off)) {
        eprintln!("anotherim: WebKit's damage features stay as they are, the webview was not reached: {err}");
    }
}

/// Whether this process runs in the Flatpak, whose sandbox has
/// `/.flatpak-info`. The glue's tests name a file in their own home instead
/// (app_tests.rs), to run the Flatpak's drops.
#[cfg(all(unix, not(target_os = "macos"), not(target_os = "android")))]
fn in_flatpak() -> bool {
    #[cfg(not(test))]
    let info = std::path::PathBuf::from("/.flatpak-info");
    #[cfg(test)]
    let info = std::path::Path::new(&std::env::var_os("HOME").unwrap_or_default()).join(".flatpak-info");
    info.exists()
}

/// Answer WebKitGTK's microphone and camera requests: granted for the app's
/// own page, refused for any other (src/media_permission.rs). Unanswered,
/// WebKitGTK refuses them all, and the page could record nothing.
#[cfg(all(unix, not(target_os = "macos"), not(target_os = "android")))]
fn allow_own_capture(window: &tauri::WebviewWindow) {
    let done = window.with_webview(|wv| {
        use gtk::glib::prelude::*;
        use webkit2gtk::{PermissionRequestExt, UserMediaPermissionRequest, WebViewExt};
        wv.inner().connect_permission_request(|view, request| {
            if !request.is::<UserMediaPermissionRequest>() {
                return false;
            }
            let uri = view.uri().map(|u| u.to_string()).unwrap_or_default();
            if crate::media_permission::may_capture(&uri) {
                request.allow();
            } else {
                request.deny();
            }
            true
        });
    });
    if let Err(err) = done {
        eprintln!("anotherim: the microphone and camera stay refused, the webview was not reached: {err}");
    }
}

/// No WebKitGTK context menu outside a text field (src/context_menu.rs):
/// its page menu is Back, Forward and Reload, nothing of this app's. The
/// page cancels such a right-click itself (ui/src/views/empty-space.ts),
/// and WebKit emits `context-menu` only for one the page did not cancel;
/// this answers the rest, by WebKit's own hit test, so a field keeps Cut,
/// Copy, Paste and spelling and anything else shows nothing. The field
/// menu's Insert Emoji is the app's own (`emoji_entry`), or gone where the
/// window has no picker (`has_picker` false, the XML console).
#[cfg(all(unix, not(target_os = "macos"), not(target_os = "android")))]
pub(crate) fn no_native_menu(window: &tauri::WebviewWindow, has_picker: bool) {
    let win = window.clone();
    let done = window.with_webview(move |wv| {
        use webkit2gtk::{HitTestResultExt, WebViewExt};
        wv.inner().connect_context_menu(move |_view, menu, event, hit| {
            let shift = event.state().is_some_and(|s| s.contains(gtk::gdk::ModifierType::SHIFT_MASK));
            let shown = crate::context_menu::native_menu_shown(hit.context_is_editable(), shift, cfg!(debug_assertions));
            if shown {
                emoji_entry(menu, &win, crate::context_menu::own_emoji_entry(has_picker));
            }
            !shown
        });
    });
    if let Err(err) = done {
        eprintln!("anotherim: the webview's own context menu stays, the webview was not reached: {err}");
    }
}

/// The page's file pickers (`<input type=file>`) opened by the shell, not by
/// WebKitGTK: its own filters by the MIME types of `accept` alone, as the one
/// filter of the dialog, so a type the system does not know (a stock system
/// has no `application/webxdc+zip`) showed no file at all and offered nothing
/// else (issue #244). Here the filters are src/file_chooser.rs's: what was
/// asked, a known type's suffix glob with it (`*.xdc`), then every file. An
/// `accept` with no type keeps WebKitGTK's picker, which filters nothing. The
/// native dialog goes through the desktop portal where GTK does (Flatpak).
#[cfg(all(unix, not(target_os = "macos"), not(target_os = "android")))]
pub(crate) fn own_file_chooser(window: &tauri::WebviewWindow) {
    let done = window.with_webview(|wv| {
        use gtk::prelude::*;
        use std::{cell::RefCell, rc::Rc};
        use webkit2gtk::{FileChooserRequestExt, WebViewExt};
        wv.inner().connect_run_file_chooser(|view, request| {
            let asked: Vec<String> = request.mime_types().iter().map(|m| m.to_string()).collect();
            let filters = crate::file_chooser::filters(&asked);
            if filters.is_empty() {
                return false;
            }
            let multiple = request.selects_multiple();
            let title = webkit2gtk::glib::dgettext(Some(crate::context_menu::WEBKIT_DOMAIN), if multiple { "Select Files" } else { "Select File" });
            let parent = view.toplevel().and_then(|w| w.downcast::<gtk::Window>().ok());
            let dialog = gtk::FileChooserNative::new(Some(&title), parent.as_ref(), gtk::FileChooserAction::Open, None, None);
            dialog.set_modal(true);
            dialog.set_select_multiple(multiple);
            for (i, f) in filters.iter().enumerate() {
                let filter = gtk::FileFilter::new();
                filter.set_name(Some(&f.name));
                for m in &f.mime_types {
                    filter.add_mime_type(m);
                }
                for p in &f.patterns {
                    filter.add_pattern(p);
                }
                dialog.add_filter(filter.clone());
                if i == 0 {
                    dialog.set_filter(&filter);
                }
            }
            if !multiple {
                if let Some(file) = request.selected_files().first() {
                    dialog.set_filename(file.as_str());
                }
            }
            // Kept until it answers (WebKitGTK holds a reference the same way),
            // or until the page's webview goes first: then the dialog goes
            // with it and the request is cancelled (RVJ-6), rather than both
            // kept by their own reference cycle, unanswered.
            let held = Rc::new(RefCell::new(Some(dialog.clone())));
            let on_gone = Rc::new(RefCell::new(None));
            *on_gone.borrow_mut() = Some(view.connect_destroy({
                let (held, request) = (held.clone(), request.clone());
                move |_| {
                    if let Some(d) = held.borrow_mut().take() {
                        request.cancel();
                        d.destroy();
                    }
                }
            }));
            let request = request.clone();
            let view = view.clone();
            dialog.connect_response(move |d, response| {
                if held.borrow_mut().take().is_none() {
                    return;
                }
                if let Some(id) = on_gone.borrow_mut().take() {
                    view.disconnect(id);
                }
                let picked = if response == gtk::ResponseType::Accept { d.filenames() } else { Vec::new() };
                // WebKitGTK takes UTF-8 paths alone: one that is not is left
                // out, and said so (RVJ-5).
                let files: Vec<String> = picked.iter().filter_map(|p| p.to_str().map(str::to_owned)).collect();
                if files.len() < picked.len() {
                    eprintln!("anotherim: {} picked file(s) left out: the path is not UTF-8", picked.len() - files.len());
                }
                if files.is_empty() {
                    request.cancel();
                } else {
                    request.select_files(&files.iter().map(String::as_str).collect::<Vec<_>>());
                }
                d.destroy();
            });
            dialog.show();
            true
        });
    });
    if let Err(err) = done {
        eprintln!("anotherim: the page's file pickers stay WebKitGTK's, the webview was not reached: {err}");
    }
}

/// WebKitGTK's Insert Emoji in a field's menu taken out (src/context_menu.rs
/// says why) and, with `own`, an entry in its place, in WebKitGTK's own
/// words, that tells this window's page to open its picker for the field.
#[cfg(all(unix, not(target_os = "macos"), not(target_os = "android")))]
fn emoji_entry(menu: &webkit2gtk::ContextMenu, window: &tauri::WebviewWindow, own: bool) {
    use webkit2gtk::{ContextMenuAction, ContextMenuExt, ContextMenuItem, ContextMenuItemExt};
    let Some((at, item)) = menu.items().into_iter().enumerate().find(|(_, i)| i.stock_action() == ContextMenuAction::InsertEmoji) else {
        return;
    };
    menu.remove(&item);
    if !own {
        return;
    }
    let action = webkit2gtk::gio::SimpleAction::new("aim-insert-emoji", None);
    let win = window.clone();
    action.connect_activate(move |_, _| {
        let _ = win.emit_to(win.label(), crate::context_menu::INSERT_EMOJI_EVENT, ());
    });
    let label = webkit2gtk::glib::dgettext(Some(crate::context_menu::WEBKIT_DOMAIN), crate::context_menu::INSERT_EMOJI_LABEL);
    menu.insert(&ContextMenuItem::from_gaction(&action, &label, None), at as i32);
}

/// No pinch-zoom of the page on a touchpad: WebKitGTK scales the page on
/// GTK's touchpad pinch itself, before the page could cancel anything
/// (ui/src/views/no-zoom.ts stops the other engines). Two holds on it. The
/// view's GDK window stops asking for touchpad gestures; that alone lets the
/// pinch through: the view shares its toplevel's GDK window, which GTK keeps
/// asking for them, so they still arrive. So the view's own `event` signal,
/// whose handlers run before WebKit's class handler (it is RUN_LAST), stops
/// every touchpad pinch outright: WebKit's zoom gesture never sees one. A
/// touchscreen's pinch is touch events, which WebKit zooms on unless the
/// page cancels them (it ignores `touch-action`): no-zoom.ts cancels every
/// touch of two fingers or more, and the media viewer's own pinch is
/// pointer events, untouched.
#[cfg(all(unix, not(target_os = "macos"), not(target_os = "android")))]
fn no_pinch_zoom(window: &tauri::WebviewWindow) {
    let done = window.with_webview(|wv| {
        use gtk::prelude::*;
        fn drop_gestures(widget: &impl IsA<gtk::Widget>) {
            if let Some(gdk_window) = widget.window() {
                gdk_window.set_events(gdk_window.events() - gtk::gdk::EventMask::TOUCHPAD_GESTURE_MASK);
            }
        }
        let view = wv.inner();
        if view.is_realized() {
            drop_gestures(&view);
        }
        view.connect_realize(|v| drop_gestures(v));
        view.connect_event(|_, event| {
            if event.event_type() == gtk::gdk::EventType::TouchpadPinch {
                gtk::glib::Propagation::Stop
            } else {
                gtk::glib::Propagation::Proceed
            }
        });
    });
    if let Err(err) = done {
        eprintln!("anotherim: a touchpad pinch may still zoom the page, the webview was not reached: {err}");
    }
}

/// How many times a drag over a view was looked at for the document
/// portal's key (asked of it where it offers one), for the glue's tests
/// (app_tests.rs, `portal_drop`; broadway's drags list no targets).
#[cfg(all(test, unix, not(target_os = "macos"), not(target_os = "android")))]
pub(crate) static PORTAL_ASKS: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);

/// A drag that starts in the page itself is no file drop. GTK hands the view's drag destination every drag over
/// it, its own included, and WebKitGTK offers as `text/uri-list` whatever
/// the page set in its `dataTransfer`, which wry reads as dropped paths; so
/// a page with script in it could name any file and read it back with
/// `file_dropped`. At each motion the drag's source is looked at: a widget
/// of this process (gtk_drag_get_source_widget) is the page's own drag, and
/// `files.rs`'s drop notes nothing for it (`Dropped::own_drag`); a drag
/// from another program has no source widget here. Every drop comes after
/// motions of its own drag (wry drops only the paths WebKit asked for
/// during them), and each motion says again whose drag it is.
#[cfg(all(unix, not(target_os = "macos"), not(target_os = "android")))]
fn own_drags(window: &tauri::WebviewWindow) {
    use tauri::Manager;
    let label = window.label().to_owned();
    let app = window.app_handle().clone();
    let done = window.with_webview(move |wv| {
        use gtk::prelude::*;
        let view = wv.inner();
        view.connect_drag_motion(move |_, drag, _, _, time| {
            let dropped = app.state::<crate::dropped::Dropped>();
            dropped.own_drag(&label, drag.drag_get_source_widget().is_some());
            // The time a drop of it raises the window with.
            dropped.drag_moved(&label, time);
            false
        });
    });
    if let Err(err) = done {
        eprintln!("anotherim: a drag started in the page could not be told from a file drop, the webview was not reached: {err}");
    }
}

/// Files dragged into the Flatpak from outside it come through the document
/// portal (GNOME on Wayland, files from Nautilus). The file manager offers them
/// as `text/uri-list` with the host's paths, which the sandbox cannot open,
/// and as `application/vnd.portal.files` (`.filetransfer` before it), a key
/// GTK trades with the portal's RetrieveFiles for the same files under
/// `/run/user/<uid>/doc`. WebKitGTK asks for `text/uri-list` alone
/// (DropTargetGtk3.cpp, a fixed list, 2.54), and wry reads the paths of what
/// WebKit got, so every drop named host paths and dropped.rs left them all
/// out: nothing was attached.
///
/// So the shell asks for the portal's key itself, once a drag is over the
/// view (every drag, and again each time one comes back over it), and
/// notes the files GTK retrieves with it (`Dropped::portal_offered`);
/// `files.rs`'s drop takes those in place of wry's. The
/// key's data comes to the view's `drag-data-received` under an info of its
/// own (the target list's portal entries re-added with `PORTAL_INFO`), so
/// wry, which reads only WebKit's URI list (info 2), passes it by; the
/// handler here stops the signal there, before WebKit's (connected after),
/// which would count it as one of its own requests. The portal stops a
/// transfer at its first retrieval, so only one handler may read it.
#[cfg(all(unix, not(target_os = "macos"), not(target_os = "android")))]
fn portal_drops(window: &tauri::WebviewWindow) {
    use tauri::Manager;
    /// Not one of WebKit's DropTargetType values (0 to 5).
    const PORTAL_INFO: u32 = 0x5050;
    let label = window.label().to_owned();
    let app = window.app_handle().clone();
    let done = window.with_webview(move |wv| {
        use gtk::gdk;
        use gtk::prelude::*;
        use std::rc::Rc;
        let view = wv.inner();
        let Some(targets) = view.drag_dest_get_target_list() else {
            eprintln!("anotherim: {label} takes no drops, so none through the document portal");
            return;
        };
        // The newer name first, as GTK 4 offers both.
        let atoms = [gdk::Atom::intern("application/vnd.portal.files"), gdk::Atom::intern("application/vnd.portal.filetransfer")];
        for atom in &atoms {
            targets.remove(atom);
            targets.add(atom, 0, PORTAL_INFO);
        }
        // Asked once per drag over the view, and again when it comes back
        // after leaving (dropped.rs, `PortalAsk`): never by the drag's
        // GdkDragContext, which on Wayland is the same for every drag.
        let ask = Rc::new(crate::dropped::PortalAsk::default());
        {
            let (app, label, ask) = (app.clone(), label.clone(), ask.clone());
            view.connect_drag_motion(move |view, drag, _, _, time| {
                if ask.motion() {
                    #[cfg(test)]
                    PORTAL_ASKS.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                    let offered = drag.list_targets();
                    match atoms.iter().find(|a| offered.contains(a)) {
                        Some(atom) => view.drag_get_data(drag, atom, time),
                        None => app.state::<crate::dropped::Dropped>().portal_forget(&label),
                    }
                }
                false
            });
        }
        view.connect_drag_leave(move |_, _, _| ask.leave());
        view.connect_drag_data_received(move |view, _, _, _, data, info, _| {
            if info != PORTAL_INFO {
                return;
            }
            view.stop_signal_emission_by_name("drag-data-received");
            let dropped = app.state::<crate::dropped::Dropped>();
            let now = std::time::Instant::now();
            // The same transfer as the files held: the drag came back over
            // the view. The portal would not trade its key a second time.
            let key = data.data();
            if dropped.portal_holds(&label, &key, now) {
                return;
            }
            // gtk_selection_data_get_uris trades the key with the portal.
            let paths: Vec<std::path::PathBuf> = data.uris().iter().filter_map(|uri| gtk::glib::filename_from_uri(uri).ok().map(|(path, _)| path)).collect();
            if paths.is_empty() {
                eprintln!("anotherim: the document portal gave no files for the drag over {label}");
            }
            dropped.portal_offered(&label, key, paths, now);
        });
    });
    if let Err(err) = done {
        eprintln!("anotherim: files dragged in from outside the Flatpak stay unreadable, the webview was not reached: {err}");
    }
}

/// Ctrl+V or Shift+Insert with nothing on the clipboard never reaches
/// WebKitGTK, which crashed on it. Its GTK 3 clipboard reads the formats
/// with gtk_clipboard_request_targets, whose callback GTK calls with no
/// atoms and a count of -1 when the clipboard has no owner (an empty one on
/// Wayland); WebKit walks that as a span of -1 entries and the app died with
/// SIGSEGV (Source/WebKit/UIProcess/gtk/ClipboardGtk3.cpp, Clipboard::formats,
/// as of WebKitGTK 2.54.1 and WebKit main; https://bugs.webkit.org/show_bug.cgi?id=324466).
///
/// Whether the clipboard is empty is kept, not asked for at the key: GTK's
/// own way of asking at once (wait_for_targets) runs a nested main loop
/// inside the key handler. The same request WebKit makes is made here, with
/// a callback that reads the -1 right, when the window is made and whenever
/// the clipboard changes hands (owner-change). Until the first answer the
/// clipboard counts as not empty, so a real paste is never lost; the key's
/// own handler runs before WebKit's (the view's `key-press-event`, RUN_LAST
/// in WebKit's class).
#[cfg(all(unix, not(target_os = "macos"), not(target_os = "android")))]
fn no_empty_paste(window: &tauri::WebviewWindow) {
    use std::cell::Cell;
    use std::os::raw::{c_int, c_void};

    thread_local! {
        /// The clipboard was found to have no owner (GTK's main thread only).
        static CLIPBOARD_EMPTY: Cell<bool> = const { Cell::new(false) };
        /// The clipboard is watched once, whatever the number of windows.
        static WATCHED: Cell<bool> = const { Cell::new(false) };
    }

    unsafe extern "C" fn targets_received(
        _clipboard: *mut gtk::ffi::GtkClipboard,
        atoms: *mut gtk::gdk::ffi::GdkAtom,
        count: c_int,
        _data: *mut c_void,
    ) {
        CLIPBOARD_EMPTY.with(|e| e.set(atoms.is_null() || count <= 0));
    }

    fn refresh(clipboard: &gtk::Clipboard) {
        use gtk::glib::translate::ToGlibPtr;
        // SAFETY: the clipboard is GTK's own, alive for the display's life;
        // the callback reads the count before the atoms, takes no data.
        unsafe {
            gtk::ffi::gtk_clipboard_request_targets(clipboard.to_glib_none().0, Some(targets_received), std::ptr::null_mut());
        }
    }

    let done = window.with_webview(|wv| {
        use gtk::prelude::*;
        if !WATCHED.with(|w| w.replace(true)) {
            let clipboard = gtk::Clipboard::get(&gtk::gdk::SELECTION_CLIPBOARD);
            refresh(&clipboard);
            // owner-change is not bound by gtk-rs 0.18; connected by name.
            clipboard.connect_local("owner-change", false, |args| {
                if let Some(Ok(clipboard)) = args.first().map(|v| v.get::<gtk::Clipboard>()) {
                    refresh(&clipboard);
                }
                None
            });
        }
        wv.inner().connect_key_press_event(|_, event| {
            use gtk::gdk::keys::constants as key;
            use gtk::gdk::ModifierType;
            let state = event.state() & (ModifierType::CONTROL_MASK | ModifierType::SHIFT_MASK | ModifierType::MOD1_MASK);
            let keyval = event.keyval();
            // Ctrl+V on a layout whose V key gives another letter (Cyrillic
            // em, say) is still a paste to WebKit, which reads the key by
            // its Latin level; so is the key here, whatever group is on.
            let is_v = |kv: u32| kv == *key::v || kv == *key::V;
            let latin_v = || {
                gtk::gdk::Display::default()
                    .and_then(|d| gtk::gdk::Keymap::for_display(&d))
                    .map(|km| km.entries_for_keycode(u32::from(event.hardware_keycode())).iter().any(|(_, kv)| is_v(*kv)))
                    .unwrap_or(false)
            };
            let paste = (state == ModifierType::CONTROL_MASK && (is_v(*keyval) || latin_v()))
                || (state == ModifierType::SHIFT_MASK && (keyval == key::Insert || keyval == key::KP_Insert));
            if paste && CLIPBOARD_EMPTY.with(|e| e.get()) {
                gtk::glib::Propagation::Stop
            } else {
                gtk::glib::Propagation::Proceed
            }
        });
    });
    if let Err(err) = done {
        eprintln!("anotherim: a paste of an empty clipboard may still crash WebKitGTK, the webview was not reached: {err}");
    }
}

/// What taco is constructed with.
///
/// **`-transient 0` is the important one.** `taco_type`'s `-transient` option
/// defaults to **1**, which puts every store in a temporary directory that
/// vanishes with the process -- so a desktop app started without it looks like
/// it works and then forgets the account, the roster and every message. The Qt
/// client passes the same pair for the same reason (`AppController.cpp`).
///
/// No `-config-dir` either: with none, taco derives the directories from
/// `-app-name another-im-js` (`args.rs`), `~/.config/libtacky/another-im-js` and
/// its siblings, this product's own. With `--profile NAME`
/// (profile.rs) the three are named outright, taco's own with
/// `profiles/NAME` after them, and made here first; the shell's flag itself
/// never reaches the backend.
///
/// The media backend is `webrtc`, and it is not a choice: this shell is
/// built for libwebrtc (ROBOTS.md §10.80), as the Qt client is, so the
/// backend does a call's media itself and the page only draws the card.
/// [`media_args`] names the backend and the library, `libtackymedia_webrtc`
/// beside the executable (where the AppImage and the Windows bundle put it;
/// `libtackymedia_webrtc.so` by bare name on Android, where the activity has
/// already loaded it) or in Tauri's resource directory. tacky refuses to
/// start when the file is not there: a bundle without it is broken and says
/// so, rather than running calls on `rtc`. There is no setting and no flag
/// for it; the browser build's `remote` engine (the page owns the
/// `RTCPeerConnection`) is the worker's, not this shell's -- WebKitGTK's
/// WebRTC is compiled out of Debian's build (2.52: `getUserMedia` present,
/// `RTCPeerConnection` undefined).
///
/// Anything on our own command line is appended, so `--debug-level`,
/// `--debug-file`, `--config-dir` and friends reach taco the way they reach
/// `tackyd-json`. They come last deliberately: snit applies options in order,
/// so `anotherim --transient 1` still gets a throwaway session.
///
/// `ANOTHERIM_DEBUG_LEVEL` and `ANOTHERIM_DEBUG_FILE` in the environment
/// stand in for `--debug-level` and `--debug-file` when the command line
/// names neither: an app opened from the Finder or the Dock has no command
/// line to give, but `launchctl setenv ANOTHERIM_DEBUG_LEVEL verbose` (or an
/// `open` from a Terminal that exported them) reaches it. `verbose` is the
/// level at which the connection library says what it resolved, which
/// address it dialled, what failed and how long the next wait is
/// (another-xmpp-session's `log` events, filed under `axs`). The same two
/// settings are on the Diagnostics card of the preferences, which is the
/// way in when the window is already open.
#[cfg(target_os = "android")]
const CLIENT_FORM: &str = "phone";
#[cfg(not(target_os = "android"))]
const CLIENT_FORM: &str = "pc";

/// The `xmpp:` URI the system opened the app with, once (`deep_link.rs`):
/// the page asks at start and again on `DEEP_LINK_EVENT`.
#[tauri::command]
fn deep_link_take() -> Option<String> {
    crate::deep_link::take()
}

/// Which package of the desktop app this is, for the settings' version
/// foot: `build_info::package_kind` (flatpak, appimage, deb, rpm, aur, nix,
/// linux, windows-setup, windows-portable, macos). The Android app has
/// one build.
#[tauri::command]
fn build_kind() -> String {
    crate::build_info::package_kind()
}

/// What the version foot says of the shell (`build_target`).
#[derive(serde::Serialize)]
struct BuildTarget {
    /// The system and CPU the binary runs on, as Rust names them (`build_info::target`).
    os: &'static str,
    arch: &'static str,
    /// The Tauri the shell is built on.
    tauri: &'static str,
    /// The webview's version (WebKitGTK's, WebView2's, WebKit's, the Android System WebView's), "" when it does not say.
    webview: String,
}

/// The system, the CPU, Tauri and the webview the app runs on, for the
/// settings' version foot. Async: Android's webview version is read on its
/// activity's thread.
#[tauri::command]
async fn build_target() -> BuildTarget {
    let [os, arch] = crate::build_info::target();
    BuildTarget { os, arch, tauri: tauri::VERSION, webview: tauri::webview_version().unwrap_or_default() }
}

/// Our own command line as the backend takes it: an `xmpp:` URI is the
/// page's (`deep_link.rs`), and `--profile NAME` the shell's (profile.rs),
/// never the backend's; nothing after `--url` or a URI is a flag at all
/// (`args::flags_part`).
fn own_args() -> Vec<String> {
    let all = crate::args::shell_flags();
    crate::profile::strip(&all)
        .into_iter()
        .filter(|a| {
            a != UNIFIEDPUSH_FLAG
                && a != background::BACKGROUND_FLAG
                && a != crate::frame_logic::NO_CUSTOM_CSS_FLAG
                && !crate::deep_link::has_link_scheme(a)
        })
        .collect()
}

/// Which of the log's two switches this run was started with, by the
/// command line or by `ANOTHERIM_DEBUG_LEVEL` / `ANOTHERIM_DEBUG_FILE`
/// (`args::debug_given`).
#[derive(serde::Serialize)]
struct DebugGiven {
    /// `--debug-level` was given.
    level: bool,
    /// `--debug-file` was given.
    file: bool,
}

/// For the page's preferences: a level or a file given at the start wins
/// over the stored `log_level` / `log_to_file` for the run,
/// so the page does not push the stored ones over them.
#[tauri::command]
fn debug_given() -> DebugGiven {
    let (level, file) = crate::args::debug_given(&own_args(), env_var);
    DebugGiven { level, file }
}

fn env_var(k: &str) -> Option<String> {
    std::env::var_os(k).map(|v| v.to_string_lossy().into_owned())
}

fn backend_args() -> Vec<String> {
    let mut args = crate::args::fixed_backend_args(CLIENT_FORM);
    let own = own_args();
    let named = |flag: &str| crate::args::names(&own, flag);
    args.extend(crate::args::env_debug_args(&own, env_var));
    // A profile's store (profile.rs): taco's own directories with
    // `profiles/NAME` after them, made now. A directory the command line
    // names wins over the profile's, and is not given twice.
    if let Some(name) = crate::profile::current() {
        let dirs = crate::profile::dir_args(&name, crate::profile::Os::this(), crate::args::APP_NAME, |k| std::env::var(k).ok());
        for (flag, dir) in dirs {
            if named(flag.trim_start_matches('-')) {
                continue;
            }
            if let Err(e) = crate::profile::make_dir(&dir) {
                eprintln!("anotherim: profile {name}: cannot make {}: {e}", dir.display());
            }
            args.push(flag.to_owned());
            args.push(dir.to_string_lossy().into_owned());
        }
    }
    // Only the flags the backend may take from a command line; another
    // media library only in a debug build (`args::backend_flags`).
    args.extend(crate::args::backend_flags(&own, cfg!(debug_assertions)));
    args
}

/// The library's file name on this platform, as `webrtc.mk` and the
/// packaging scripts stage it (`libtackymedia_webrtc-win.dll` is renamed on
/// the way into the bundle).
#[cfg(target_os = "windows")]
const WEBRTC_LIB: &str = "libtackymedia_webrtc.dll";
#[cfg(target_os = "macos")]
const WEBRTC_LIB: &str = "libtackymedia_webrtc.dylib";
#[cfg(not(any(target_os = "windows", target_os = "macos")))]
const WEBRTC_LIB: &str = "libtackymedia_webrtc.so";

/// `-media-backend webrtc -webrtc-lib <path>`, ahead of the command line so
/// a `--webrtc-lib` given there (a developer's copy elsewhere) still wins.
///
/// On Android the name is bare: the loader finds it in the apk's jniLibs,
/// and `MainActivity` has loaded it already so libwebrtc's Java half is
/// initialised. Elsewhere the file is beside the executable, or, when Tauri
/// bundled it as a resource, in the resource directory; when neither has
/// it, the path beside the executable is passed anyway and tacky's "no
/// library at ..." is the error the user sees.
fn media_args(app: &AppHandle, args: &mut Vec<String>) {
    splice_media(args, webrtc_lib_path(app));
}

fn splice_media(args: &mut Vec<String>, lib: String) {
    let mut media = vec!["-media-backend", "webrtc", "-webrtc-lib", &lib];
    media.extend_from_slice(two_videos(shows_two_videos()));
    args.splice(2..2, media.into_iter().map(str::to_owned));
}

/// The word that a peer's shared screen is shown beside its camera (the page
/// does: ui/src/state/call-video.ts), by which libtacky tells the peers so
/// and shares ours that way with one that takes both. Not said, the app is
/// to its peers one of one video, the screen in the camera's place.
fn two_videos(both: bool) -> &'static [&'static str] {
    if both { &["-media-sfu-caps", "twoVideos"] } else { &[] }
}

/// Whether this device is to decode and draw a peer's two pictures at once:
/// any computer, and a phone that is not a small one. libwebrtc decodes on
/// the CPU, so it is asked for that and for memory. libtacky reads the word
/// once, when it is made: there is no taking it back in a call.
fn shows_two_videos() -> bool {
    if cfg!(not(target_os = "android")) {
        return true;
    }
    let read = |path: &str| std::fs::read_to_string(path).unwrap_or_default();
    crate::args::phone_shows_two(&read("/sys/devices/system/cpu/possible"), &read("/proc/meminfo"))
}

#[cfg(target_os = "android")]
fn webrtc_lib_path(_app: &AppHandle) -> String {
    WEBRTC_LIB.to_owned()
}

#[cfg(not(target_os = "android"))]
fn webrtc_lib_path(app: &AppHandle) -> String {
    let beside = std::env::current_exe()
        .ok()
        .and_then(|exe| exe.parent().map(|d| d.join(WEBRTC_LIB)));
    if let Some(p) = &beside {
        if p.exists() {
            return p.to_string_lossy().into_owned();
        }
    }
    if let Ok(dir) = app.path().resource_dir() {
        let p = dir.join(WEBRTC_LIB);
        if p.exists() {
            return p.to_string_lossy().into_owned();
        }
    }
    // A build against an installed libtacky (build.rs, LIBTACKY_PREBUILT):
    // the media library where that package put it.
    if let Some(p) = option_env!("ANOTHERIM_PREBUILT_WEBRTC") {
        if std::path::Path::new(p).exists() {
            return p.to_owned();
        }
    }
    beside.map(|p| p.to_string_lossy().into_owned()).unwrap_or_else(|| WEBRTC_LIB.to_owned())
}

/// Where the backend keeps its store on Android: the app's own private
/// directories, named outright, under the product's `libtacky/another-im-js`
/// segment as the desktop's are (`args.rs`). Tacky's `appdirs` derives its
/// directories from `$HOME` and the XDG variables, and an Android process
/// has neither; the Qt client has the same three directories set by its
/// Java side. Elsewhere nothing is added and `-app-name` decides.
#[cfg(target_os = "android")]
fn android_dirs(app: &AppHandle, args: &mut Vec<String>) -> Result<(), Box<dyn std::error::Error>> {
    store_dirs(&app.path().app_data_dir()?, &app.path().app_cache_dir()?, args)?;
    Ok(())
}

/// The three directories under the app's data and cache directories, which
/// Tauri's `app_data_dir` and `app_cache_dir` are on Android: the
/// Context's `dataDir` and `cacheDir`, which is what Kotlin names for the
/// backend a push starts (headless.rs), so both open the one store.
#[cfg(target_os = "android")]
fn store_dirs(app_data: &std::path::Path, app_cache: &std::path::Path, args: &mut Vec<String>) -> std::io::Result<()> {
    let data = app_data.join(crate::args::PRODUCT_SEGMENT);
    let cache = app_cache.join(crate::args::PRODUCT_SEGMENT);
    for (flag, dir) in [("-config-dir", data.join("config")), ("-data-dir", data.join("data")), ("-cache-dir", cache.clone())] {
        std::fs::create_dir_all(&dir)?;
        args.push(flag.to_owned());
        args.push(dir.to_string_lossy().into_owned());
    }
    // For whatever else in the backend reaches for a home; and for its
    // temporary files (Tcl's `file tempfile`, the call tier's throwaway
    // store among them): Android gives an app no TMPDIR, and Tcl's fallback
    // is a directory the app may not write, so on such a phone every start
    // of a split store failed its first unlock with "can't create temporary
    // file: permission denied". Kotlin sets both before any native thread
    // runs (NativeEnv.kt, MainActivity's onCreate, a headless session's
    // start); here only where it did not, so this process's other threads
    // (ART's, the WebView's, a headless backend's) never see a setenv.
    for (name, value) in [("HOME", data.as_os_str()), ("TMPDIR", app_cache.as_os_str())] {
        if std::env::var_os(name).as_deref() != Some(value) {
            // SAFETY: reached only where Kotlin could not set it, before
            // the backend thread exists (the app's setup, or the headless
            // start, which the app's setup then adopts).
            unsafe { std::env::set_var(name, value) };
        }
    }
    // The log the page chose (log_days.rs CHOICE_FILE): today's file at its
    // level from the first line, whichever start this is (forge #283: a
    // push's run with no page wrote nowhere), its folder looked after (a thread
    // of its own, so after the setenv above).
    if let Some(level) = crate::log_days::choice_read(&cache) {
        let (y, m, d) = local_day();
        let name = crate::log_days::day_name(y, m, d);
        let _ = crate::log_days::prune(&cache.join(&name).to_string_lossy(), crate::log_days::KEEP_DAYS);
        args.extend(crate::log_days::start_args(&cache, &level, &name));
        // The days kept are the page's to have read (`log_prune`): a push's start waits for none.
        crate::log_days::keep(cache, crate::log_mask::follow);
    }
    Ok(())
}

/// Today by the phone's clock and zone, as the page names a day's log (log-days.ts).
#[cfg(target_os = "android")]
fn local_day() -> (i32, u32, u32) {
    // SAFETY: time and localtime_r write only the values given.
    unsafe {
        let now = libc::time(std::ptr::null_mut());
        let mut tm: libc::tm = std::mem::zeroed();
        if libc::localtime_r(&now, &mut tm).is_null() {
            return (1970, 1, 1);
        }
        (tm.tm_year + 1900, (tm.tm_mon + 1) as u32, tm.tm_mday as u32)
    }
}

/// The backend's arguments for one a push starts with no activity
/// (headless.rs): the app's own, as `run`'s setup builds them, so the
/// backend the app may later adopt is the one it would have made.
#[cfg(target_os = "android")]
pub(crate) fn headless_args(app_data: &std::path::Path, app_cache: &std::path::Path) -> std::io::Result<Vec<String>> {
    let mut args = backend_args();
    splice_media(&mut args, WEBRTC_LIB.to_owned());
    store_dirs(app_data, app_cache, &mut args)?;
    Ok(args)
}

#[cfg(not(target_os = "android"))]
fn android_dirs(_app: &AppHandle, _args: &mut Vec<String>) -> Result<(), Box<dyn std::error::Error>> {
    Ok(())
}

/// The backend's frame directory (video_frames.rs): `<cache>/frames`, the
/// cache directory the backend was given, as libtacky's client makes it
/// (tacky/xmpp/client/client.tcl, `-frame-dir`). On Android the one
/// `store_dirs` names; elsewhere the command line's, the profile's or
/// taco's own (profile.rs).
fn frame_dir(app: &AppHandle) -> Option<std::path::PathBuf> {
    #[cfg(target_os = "android")]
    let cache = app.path().app_cache_dir().ok().map(|c| c.join(crate::args::PRODUCT_SEGMENT));
    #[cfg(not(target_os = "android"))]
    let cache = {
        let _ = app;
        crate::profile::cache_dir()
    };
    cache.map(|c| c.join("frames"))
}

/// How the D-Bus service file (dbus/) starts the app for a push.
const UNIFIEDPUSH_FLAG: &str = "--unifiedpush";

pub(crate) fn started_for_a_push() -> bool {
    crate::args::shell_flags().iter().any(|a| a == UNIFIEDPUSH_FLAG)
}

/// Whether the whole app is made: the main window, the tray, the backend.
/// At once for any start but a push's; for a push's once a notice is
/// clicked or the app launched again (`rise`).
static RISEN: crate::activation_logic::Making = crate::activation_logic::Making::new();

/// The push start's clock (push_linger.rs), once it runs.
static LINGER: Mutex<Option<crate::push_linger::Linger>> = Mutex::new(None);

/// The push start's bell (L-6): a count rung by `linger_wake` and the
/// condvar the `push-linger` thread sleeps on until its next deadline.
/// Apart from `LINGER`, so a ring never waits on the thread's clock or on
/// the notices' lock, which notify.rs may hold while it rings.
static LINGER_BELL: (Mutex<u64>, std::sync::Condvar) = (Mutex::new(0), std::sync::Condvar::new());

/// Something the push start's clock looks at changed: a push heard, a
/// notice of it gone, the app made. Cheap and safe from any thread.
pub(crate) fn linger_wake() {
    let (count, cv) = &LINGER_BELL;
    if let Ok(mut n) = count.lock() {
        *n = n.wrapping_add(1);
    }
    cv.notify_all();
}

/// Milliseconds on the process's monotonic clock.
fn mono_ms() -> u64 {
    static T0: OnceLock<std::time::Instant> = OnceLock::new();
    T0.get_or_init(std::time::Instant::now).elapsed().as_millis() as u64
}

/// The main window and what goes with it (window_frame.rs): on Linux with
/// an alpha channel and, when the app draws its own title bar, no frame
/// from its first drawing on; on macOS with the overlay title bar.
/// `chat`: the account and the chat the page opens at start (a push's
/// notice clicked before there was a page, boot.ts's `chat`).
fn make_window(app: &AppHandle, chat: Option<(String, String)>) {
    // Its page may ask at once: every state its commands read is there.
    tray::prepare(app);
    debug_assert!(
        app.try_state::<unifiedpush::UnifiedPush>().is_some()
            && app.try_state::<crate::push_mutes::PushMutes>().is_some()
            && app.try_state::<crate::push_told::PushTold>().is_some()
            && app.try_state::<background::Background>().is_some(),
        "a state the page asks for is set up after its window"
    );
    // Before any view is made (L-9, `DAMAGE_HOOKED`).
    #[cfg(all(unix, not(target_os = "macos"), not(target_os = "android")))]
    whole_frames_before_load();
    if let Err(e) = window_frame::setup(app, chat) {
        no_window(app, &e);
    }
    // The system's sleep closes the messages' tier on macOS and Windows,
    // the screen's lock holds the prompt (device_lock.rs); nothing on
    // Linux and Android.
    #[cfg(not(target_os = "android"))]
    if let Some(dir) = crate::profile::data_dir() {
        crate::lock_log::set_file(dir.join("lock.log"));
        crate::lock_log::note(&format!("started, version {}", env!("CARGO_PKG_VERSION")));
    }
    crate::device_lock_watch::install(app);
    // A changed network heard from the system (net_change.rs); Android's
    // half is NetworkWatch.kt.
    #[cfg(any(target_os = "linux", target_os = "windows", target_os = "macos"))]
    crate::net_change_watch::install();
    if let Some(w) = app.get_webview_window(MAIN_WINDOW) {
        page_window_made(&w);
        // "another.im — NAME" under a profile (profile.rs), so two
        // instances are told apart; the page keeps the name on when it
        // sets the unread count (ui/src/state/unread.ts).
        if let (Some(_), Ok(t)) = (crate::profile::current(), w.title()) {
            let _ = w.set_title(&crate::profile::title(&t));
        }
    }
}

/// The main window could not be made (WebView2 refused, a broken data
/// folder): said and the app ended. Left running it had no window, and took
/// every later launch for its own.
fn no_window(app: &AppHandle, error: &str) -> ! {
    eprintln!("anotherim: the main window could not be made: {error}");
    stop_backend(app, SIGNAL_WAIT_MS);
    #[cfg(target_os = "windows")]
    crate::log_windows::say_start_failed(error);
    std::process::exit(1);
}

/// The tray, the menus, the frames' thread and the backend: the app's
/// setup after its window, and a push start's `rise`.
fn make_the_rest(app: &AppHandle, hidden_start: bool) -> Result<(), Box<dyn std::error::Error>> {
    // The tray icon and its host watch (tray.rs), after the hidden start
    // above, so its Show / Hide item reads the window right.
    tray::setup(app, hidden_start);
    // macOS's menu bar and Dock menu (app_menu.rs): English until the page
    // says its words through `tray_labels`.
    crate::app_menu::setup(app);
    // The update check is gone: its leftover answer goes with it.
    let _ = std::fs::remove_file(crate::config_file::path(app, "update-check.txt"));

    // The backend, unless the start began it before the window already
    // (`start_backend` begins it once).
    start_backend(app)
}

/// The frames' thread and the backend (libtacky's start on a thread of its
/// own): before the window at a plain start, at `rise` in a push start.
fn start_backend(app: &AppHandle) -> Result<(), Box<dyn std::error::Error>> {
    if BACKEND_BEGUN.swap(true, Ordering::SeqCst) {
        return Ok(());
    }
    // Before the backend, which may emit while it is made.
    let frames_app = app.clone();
    std::thread::Builder::new().name("anotherim-frames".to_owned()).spawn(move || send_frames(frames_app))?;

    let mut args = backend_args();
    media_args(app, &mut args);
    android_dirs(app, &mut args)?;

    // On Android a push may have started the backend already, with no
    // activity (headless.rs): the app takes that one over, its sessions
    // connected, rather than start a second on the same store. That may
    // mean a wait -- for the activity's early start, or for a push's
    // backend still being destroyed, which a blocked network can stretch
    // (0.10.0's black window: this wait ran here, on the event-loop thread,
    // ahead of the window) -- so it runs on a thread of its own, and the
    // setup goes on to make the window at once; the page's `tacky_ready`
    // waits for the backend instead (backend_handover.rs, "A destroy that
    // hangs").
    #[cfg(target_os = "android")]
    {
        let app = app.clone();
        crate::backend_handover::off_thread("anotherim-adopt", crate::headless::adopt, move |adopted| {
            let tacky = match adopted {
                Some(tacky) => Ok(tacky),
                None => make_backend(&args),
            };
            place_backend(&app, tacky);
        })?;
    }
    // Elsewhere nothing to wait for: made here, before the window, and a
    // start that failed fails the setup, as it always did.
    #[cfg(not(target_os = "android"))]
    {
        let made = make_backend(&args);
        let failed = made.as_ref().err().cloned();
        place_backend(app, made);
        if let Some(e) = failed {
            return Err(e.into());
        }
    }
    Ok(())
}

/// The app's own backend over `args`.
fn make_backend(args: &[String]) -> Result<Tacky, String> {
    let argv: Vec<&str> = args.iter().map(String::as_str).collect();
    Tacky::new(&argv, |frame| {
        if !shell_takes(frame) {
            to_page(frame);
        }
    })
    .map_err(|e| e.to_string())
}

/// The backend in `Backend`, and `tacky_ready` told; a start that failed
/// is said and leaves none (the page hears so from `tacky_ready`).
fn place_backend(app: &AppHandle, tacky: Result<Tacky, String>) {
    match tacky {
        Ok(tacky) => {
            crate::start_trace::step("tacky");
            *app.state::<Backend>().0.lock().unwrap_or_else(|e| e.into_inner()) = Some(tacky);
        }
        Err(e) => eprintln!("anotherim: the backend did not start: {e}"),
    }
    BACKEND_PLACED.set();
}

/// A push start waiting with its notices (push_linger.rs): it
/// leaves once none of its notices is up and no push came for a while, or
/// after a long while with no push at all, unless the app was made
/// meanwhile. The decision is the main thread's, after any `rise` queued
/// before it.
///
/// It sleeps until the clock's next deadline (`Linger::wait`) or a ring of
/// `linger_wake`, not on a tick (L-6): nothing wakes the process otherwise.
fn linger(app: AppHandle) {
    let (grace, cap) = if cfg!(test) {
        (LINGER_TEST_GRACE_MS, crate::push_linger::IDLE_CAP_MS)
    } else {
        (crate::push_linger::GRACE_MS, crate::push_linger::IDLE_CAP_MS)
    };
    if let Ok(mut l) = LINGER.lock() {
        *l = Some(crate::push_linger::Linger::new(mono_ms(), grace, cap));
    }
    let watcher = app.clone();
    let spawned = std::thread::Builder::new().name("push-linger".into()).spawn(move || {
        let app = watcher;
        let (count, cv) = &LINGER_BELL;
        loop {
            // The ring as of now: one after it wakes the wait below at once.
            let seen = count.lock().map(|n| *n).unwrap_or(0);
            if RISEN.taken() {
                return;
            }
            let up = app.state::<notify::Notices>().any_up();
            let now = mono_ms();
            let looked = LINGER.lock().ok().and_then(|mut l| l.as_mut().map(|l| (l.leaves(now, up), l.wait(now, up))));
            let (leaves, wait) = looked.unwrap_or((true, 0));
            if !leaves {
                if let Ok(n) = count.lock() {
                    if *n == seen {
                        let _ = cv.wait_timeout(n, std::time::Duration::from_millis(wait));
                    }
                }
                continue;
            }
            let handle = app.clone();
            let _ = app.run_on_main_thread(move || {
                if !RISEN.taken() {
                    handle.exit(0);
                }
            });
            return;
        }
    });
    if let Err(e) = spawned {
        eprintln!("anotherim: the push start cannot wait for its notices: {e}");
        app.exit(0);
    }
}

/// The push start's grace in the glue's tests (app_tests.rs), which watch
/// it leave.
const LINGER_TEST_GRACE_MS: u64 = 2_000;

/// A push heard by the connector (unifiedpush.rs): a push start's clock
/// starts again.
#[cfg_attr(not(all(unix, not(target_os = "macos"), not(target_os = "android"))), allow(dead_code))]
pub(crate) fn push_heard() {
    if let Ok(mut l) = LINGER.lock() {
        if let Some(l) = l.as_mut() {
            l.heard(mono_ms());
        }
    }
    linger_wake();
}

/// Make the whole app in a push start, once: a notice of its
/// clicked (`chat`: the notice's account and chat, opened by the page at
/// start) or the app launched again. Then, and in an app already made,
/// the window used last brought up with the click's or the launch's
/// startup token (activation.rs). On the main thread.
pub(crate) fn rise(app: &AppHandle, token: Option<String>, chat: Option<(String, String)>) {
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        if RISEN.take() {
            linger_wake();
            make_window(&handle, chat);
            if let Err(e) = make_the_rest(&handle, false) {
                eprintln!("anotherim: the app could not be made after a push: {e}");
            }
        }
        if let Some(window) = page_window::latest(&handle) {
            bring_up_with(&window, token);
        } else {
            RISEN.launched_early();
        }
    });
}

/// What a second launch handed over, its arguments (the single-instance
/// plug-in's callback, or activation.rs's own on a bus that came back).
#[cfg(not(target_os = "android"))]
#[cfg_attr(target_os = "openbsd", allow(dead_code))] // no single-instance plug-in there
pub(crate) fn launched_again(app: &AppHandle, argv: Vec<String>) {
    // `anotherim xmpp:...` from a link clicked elsewhere: kept for
    // the page, which is told one is waiting (`deep_link.rs`).
    if let Some(uri) = crate::deep_link::link_in(argv.iter().skip(1)) {
        crate::deep_link::put(uri);
        let _ = app.emit(crate::deep_link::DEEP_LINK_EVENT, ());
    }
    // The window used last, of those shown; else the main one,
    // with the second launch's startup token (activation.rs).
    // A push start makes the whole app first (`rise`).
    // A second launch with `--background` (the session's autostart
    // reaching a push start, or a script) shows nothing (`relaunched`).
    relaunched(app, argv);
}

/// A second launch reaching this instance (`launched_again`): `rise`, unless it asked for a hidden start (`--background`):
/// then a push start is made with its window hidden, as setup does for a
/// hidden start, and an app already made is left as it is. On the main
/// thread, where `RISEN` is decided.
#[cfg(not(target_os = "android"))]
#[cfg_attr(target_os = "openbsd", allow(dead_code))] // no single-instance plug-in there
fn relaunched(app: &AppHandle, argv: Vec<String>) {
    use crate::activation_logic::{second_launch, SecondLaunch};
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || match second_launch(std::iter::once("").chain(crate::args::flags_part(argv.get(1..).unwrap_or_default()).iter().map(String::as_str)), background::BACKGROUND_FLAG, RISEN.taken()) {
        SecondLaunch::BringUp => {
            let token = crate::activation_logic::token_in(argv.iter());
            // A link is opened by the main window's page, whichever window
            // was used last.
            let link = crate::deep_link::link_in(argv.iter().skip(1)).is_some();
            match handle.get_webview_window(MAIN_WINDOW).filter(|_| link) {
                Some(main) => bring_up_with(&main, token),
                None => rise(&handle, token, None),
            }
        }
        SecondLaunch::Nothing => {}
        SecondLaunch::MakeHidden => make_hidden(&handle),
    });
}

/// A push start made whole with its window hidden, as a hidden start is:
/// the tray and the backend, which connects and catches up. Once; on the
/// main thread.
#[cfg(not(target_os = "android"))]
fn make_hidden(handle: &AppHandle) {
    if !RISEN.take() {
        return;
    }
    linger_wake();
    make_window(handle, None);
    if let Some(w) = handle.get_webview_window(MAIN_WINDOW) {
        let _ = w.hide();
    }
    if let Err(e) = make_the_rest(handle, true) {
        eprintln!("anotherim: the app could not be made after a push: {e}");
    }
}

/// A push that named no chat in a push start (unifiedpush.rs `catch_up`):
/// the app made with its window hidden, so its backend catches up and the
/// page alerts for what deserves it.
#[cfg(not(target_os = "android"))]
#[cfg_attr(not(all(unix, not(target_os = "macos"))), allow(dead_code))]
pub(crate) fn rise_hidden(app: &AppHandle) {
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || make_hidden(&handle));
}

/// Whether the whole app is made (`RISEN`).
#[cfg_attr(not(test), allow(dead_code))]
pub(crate) fn risen() -> bool {
    RISEN.taken()
}

/// The application. On Android this is what the activity calls.
#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // The uninstaller's run (uninstall.rs): before the log, whose folder it
    // deletes, and anything that would make the folders again.
    #[cfg(target_os = "windows")]
    if crate::uninstall::asked(&std::env::args_os().skip(1).map(|a| a.to_string_lossy().into_owned()).collect::<Vec<_>>()) {
        std::process::exit(crate::uninstall_windows::run());
    }
    // On a Mac started from the Finder or the Dock, stderr goes nowhere:
    // there the shell's diagnostics go to ~/Library/Logs/another.im
    // (lock_log.rs, shell_log). Before anything says anything.
    #[cfg(target_os = "macos")]
    stderr_to_log();
    // Windows: stderr and panics into %LOCALAPPDATA%\another.im\logs, since
    // a release build has no console (log_file.rs); first, so that what
    // follows is in it.
    #[cfg(target_os = "windows")]
    crate::log_windows::at_start();
    crate::start_trace::begin();
    // `--profile NAME` (or ANOTHER_IM_PROFILE) that cannot name a directory:
    // said and refused before anything opens (profile.rs).
    #[cfg(not(target_os = "android"))]
    if let Err(e) = crate::profile::from_process() {
        eprintln!("anotherim: {e}");
        std::process::exit(2);
    }
    // Before GTK, WebKit or any thread: on Wayland with NVIDIA's driver the
    // page dies with a Wayland protocol error unless explicit sync is off
    // (nvidia_wayland.rs).
    #[cfg(all(unix, not(target_os = "macos"), not(target_os = "android")))]
    if crate::nvidia_wayland::apply() {
        eprintln!("anotherim: NVIDIA under Wayland: __NV_DISABLE_EXPLICIT_SYNC=1");
        // Ours, not a browser's the opener starts (opener.rs).
        crate::opener::set_here("__NV_DISABLE_EXPLICIT_SYNC");
    }
    // A second launch from the dock or a file manager, with the desktop's
    // startup token: handed to the instance already up, token and all, and
    // gone (activation.rs); the single-instance plug-in's own hand-over
    // carries no token, and the window would not come up on Wayland.
    #[cfg(not(target_os = "android"))]
    if !crate::profile::own_store() || own_instance().is_some() {
        crate::activation::forward_second_launch();
    }
    // The directories of the app's old ID (im.another.desktop, up to 0.4.5)
    // under the new one's names, before the window or the backend opens
    // anything there (id_migrate.rs).
    #[cfg(not(target_os = "android"))]
    for said in crate::id_migrate::at_start() {
        eprintln!("anotherim: {said}");
    }
    // Windows: the process's AppUserModelID, before any window, and a
    // portable copy's registration of it, so its toasts are headed
    // another.im rather than Windows PowerShell (aumid.rs).
    #[cfg(target_os = "windows")]
    crate::aumid_windows::at_start();
    // Windows: xmpp: links routed here and the app in Default apps, for
    // the portable copy and an installed one whose keys went missing
    // (url_scheme.rs); the default instance's alone.
    #[cfg(target_os = "windows")]
    crate::url_scheme_windows::at_start();
    // Windows: no WebView2 runtime (a portable copy on LTSC or Server, a
    // broken Evergreen install) is said in a box that offers Microsoft's
    // installer, rather than a process that ends unseen.
    // ANOTHERIM_SKIP_WEBVIEW2_CHECK: the wine smoke's, which has no
    // runtime and wants the exe to go on to its window as before.
    #[cfg(target_os = "windows")]
    if std::env::var_os("ANOTHERIM_SKIP_WEBVIEW2_CHECK").is_none() && !crate::log_windows::webview2_present() {
        crate::log_windows::say_webview2_missing();
        std::process::exit(1);
    }
    let app = match builder().build(context()) {
        Ok(app) => app,
        Err(e) => {
            // In a box on Windows, naming the log, before the panic that
            // ends the process and goes into the log too.
            #[cfg(target_os = "windows")]
            crate::log_windows::say_start_failed(&e.to_string());
            panic!("anotherim: the Tauri app failed to start: {e}");
        }
    };
    app.run(on_run_event);
}

/// The name an instance with a store of its own goes by (`store-TAG`,
/// profile.rs): a second launch on Linux finds it on the session bus under
/// it, and its lock's file is named so. None for the default store, and for
/// one kept nowhere (`--transient`), which any number may have.
#[cfg(not(target_os = "android"))]
pub(crate) fn own_instance() -> Option<String> {
    if !crate::profile::own_store() || crate::args::names(&crate::args::shell_flags(), "transient") {
        return None;
    }
    crate::profile::store().map(|s| format!("store-{}", s.tag(crate::profile::Os::this())))
}

/// Whether a second launch is handed to this instance over the
/// single-instance plug-in (`builder` says for which it is).
#[cfg(not(any(target_os = "android", target_os = "openbsd")))]
pub(crate) fn one_instance() -> bool {
    !crate::profile::own_store() || (cfg!(target_os = "linux") && own_instance().is_some())
}

/// How long a start waits for the instance holding its store to quit.
#[cfg(not(target_os = "android"))]
const STORE_WAIT: std::time::Duration = std::time::Duration::from_secs(5);

/// This process's store held until it ends (store_lock.rs), where no
/// single-instance plug-in keeps a second launch away: said and ended when
/// another instance runs on it.
#[cfg(not(target_os = "android"))]
fn hold_store(app: &AppHandle) {
    use crate::store_lock::{Taken, take};
    static HELD: OnceLock<std::fs::File> = OnceLock::new();
    let name = own_instance().or_else(|| cfg!(target_os = "openbsd").then(|| "store".to_owned()));
    let Some(name) = name else { return };
    match take(&crate::config_file::path(app, &format!("{name}.lock")), STORE_WAIT) {
        Taken::Held(file) => {
            let _ = HELD.set(file);
        }
        Taken::Busy => {
            eprintln!("anotherim: another.im is already running on this store");
            #[cfg(target_os = "windows")]
            crate::log_windows::say_already_running();
            std::process::exit(1);
        }
        Taken::Unknown(e) => eprintln!("anotherim: the store's lock was not taken, going on without it: {e}"),
    }
}

/// Stop every page window's taskbar flash (attention.rs). Directly, since
/// Tauri's `request_user_attention(None)` skips the window in front.
#[cfg(target_os = "windows")]
fn stop_flashing(app: &AppHandle) {
    use windows::Win32::Foundation::HWND;
    use windows::Win32::UI::WindowsAndMessaging::{FLASHW_STOP, FLASHWINFO, FlashWindowEx};
    for (label, w) in app.webview_windows() {
        if !page_windows::is_page(&label) {
            continue;
        }
        let Ok(hwnd) = w.hwnd() else { continue };
        let info = FLASHWINFO {
            cbSize: std::mem::size_of::<FLASHWINFO>() as u32,
            hwnd: HWND(hwnd.0 as *mut std::ffi::c_void),
            dwFlags: FLASHW_STOP,
            uCount: 0,
            dwTimeout: 0,
        };
        // SAFETY: a live window of this app, on its own (the main) thread.
        unsafe {
            let _ = FlashWindowEx(&info);
        }
    }
}

/// stderr into the shell log (lock_log.rs [`crate::lock_log::shell_log`]),
/// unless it is a terminal (`make app`, a run from Terminal), where it is
/// read as it comes. The file is cut to its newer half at the start and,
/// while the app runs, whenever a check every few minutes finds it past
/// `SHELL_MAX_BYTES` (D-7): a Mac in the tray for weeks, with libtacky's
/// `ANOTHERIM_DEBUG_LEVEL=verbose` writing here, filled the disk. fd 2 is
/// open to append, so its writes go on at the cut file's new end; a line
/// written in the instant between the cut's read and its write is lost.
#[cfg(target_os = "macos")]
fn stderr_to_log() {
    use std::io::Write;
    use std::os::fd::AsRawFd;
    unsafe extern "C" {
        fn isatty(fd: i32) -> i32;
        fn dup2(from: i32, to: i32) -> i32;
    }
    // SAFETY: plain libc calls on fd 2.
    if unsafe { isatty(2) } == 1 {
        return;
    }
    let Some(home) = std::env::var_os("HOME") else { return };
    let path = crate::lock_log::shell_log(std::path::Path::new(&home), crate::profile::current().as_deref());
    if let Some(dir) = path.parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    let Ok(mut file) = crate::lock_log::open_trimmed(&path, crate::lock_log::SHELL_MAX_BYTES) else { return };
    let _ = writeln!(file, "{}", crate::lock_log::started_line(env!("CARGO_PKG_VERSION")));
    // SAFETY: both descriptors are open; fd 2 becomes a copy of the file's,
    // which stays open after `file` is dropped.
    unsafe { dup2(file.as_raw_fd(), 2) };
    // A backup code masked (log_mask.rs).
    const LOOK_EVERY: std::time::Duration = std::time::Duration::from_secs(30);
    const TRIM_EACH: u32 = 10;
    let _ = std::thread::Builder::new().name("shell-log".into()).spawn(move || {
        for n in (0..TRIM_EACH).cycle() {
            if let Some(dir) = path.parent() {
                crate::log_mask::sweep(dir);
            }
            std::thread::sleep(LOOK_EVERY);
            if n == TRIM_EACH - 1 {
                let _ = crate::lock_log::open_trimmed(&path, crate::lock_log::SHELL_MAX_BYTES);
            }
        }
    });
}

/// The app's config and assets. On macOS and Linux the main window is made
/// in setup rather than from the config: with the overlay title bar or
/// not, with an alpha channel (window_frame.rs).
pub(crate) fn context() -> tauri::Context {
    let mut context = tauri::generate_context!();
    window_frame::prepare(&mut context);
    context
}

/// The event loop's own events: the way out (the backend stopped once the
/// loop has ended) and, on macOS, a click on the Dock icon.
pub(crate) fn on_run_event(app: &AppHandle, event: tauri::RunEvent) {
    match event {
        tauri::RunEvent::Exit => {
            #[cfg(target_os = "windows")]
            window_frame::win_place::save(app);
            notify::clear_all();
            call_notice::clear_all(app);
            #[cfg(feature = "xml-log")]
            crate::xml_log::restore();
            stop_backend(app, QUIT_WAIT_MS);
        }
        #[cfg(target_os = "macos")]
        tauri::RunEvent::Reopen { has_visible_windows, .. } => reopen(app, has_visible_windows),
        #[cfg(target_os = "macos")]
        tauri::RunEvent::Opened { urls } => opened(app, &urls),
        _ => {}
    }
}

/// A link the system opened the app with on macOS (Info.plist declares
/// `xmpp:`), handed over the way the single-instance plugin hands a second
/// launch's: kept for the page, the page told, the window brought up. At a
/// start for the link the page is not up yet and takes it once it is.
#[cfg(target_os = "macos")]
fn opened(app: &AppHandle, urls: &[tauri::Url]) {
    let Some(uri) = crate::deep_link::link_in(urls.iter().map(tauri::Url::as_str)) else { return };
    crate::deep_link::put(uri);
    let _ = app.emit(crate::deep_link::DEEP_LINK_EVENT, ());
    // The main window's page is the one that opens it.
    if let Some(window) = app.get_webview_window(MAIN_WINDOW) {
        bring_up(&window);
        tray::refresh_as(app, true);
    }
}

/// A click on the Dock icon (or `open -a`) with every window hidden or
/// minimised: the page window used last, else the main one, comes back, and
/// a call window after it (page_windows.rs, `reopen_targets`).
#[cfg(target_os = "macos")]
fn reopen(app: &AppHandle, has_visible_windows: bool) {
    let page = page_window::latest(app).map_or_else(|| MAIN_WINDOW.to_owned(), |w| w.label().to_owned());
    let calls: Vec<String> = app.webview_windows().into_keys().filter(|l| call_windows::is_call_label(l)).collect();
    let targets = page_windows::reopen_targets(has_visible_windows, &page, &calls);
    for label in &targets {
        if let Some(w) = app.get_webview_window(label) {
            bring_up(&w);
        }
    }
    if !targets.is_empty() {
        tray::refresh_as(app, true);
    }
}

/// The app as `run` builds it: its plugins, state, commands, setup and
/// window events (the glue's tests build the same one, app_tests.rs).
pub(crate) fn builder() -> tauri::Builder<tauri::Wry> {
    let builder = tauri::Builder::default();
    // On Linux each window's own signal (`revive_on_death`). An app's window
    // is its opener's to close and open again.
    #[cfg(target_os = "macos")]
    let builder = builder.on_web_content_process_terminate(|w| {
        if !crate::apphost_logic::is_app_label(w.label()) {
            revive(w.label(), || w.reload().map_err(|e| e.to_string()));
        }
    });
    // One instance, however many times the app is launched -- for the
    // default store. Not on Android, where the system runs one activity
    // anyway and the plugin does not build.
    //
    // Two reasons, and the second is the serious one. A second window is
    // never what was wanted from a chat client -- but more than that, two
    // instances on one store would connect as the *same* full JID, because
    // taco keeps a stable per-account resource (`tacky.<hex>`) in that store.
    // The server then kicks one session, the loser reconnects, and the two
    // clients knock each other off the server indefinitely: `stream error:
    // conflict`, then `undefined-condition`. Focusing the window that already
    // exists is what stops that.
    //
    // An instance with a store of its own -- `--profile NAME` (profile.rs),
    // or `--config-dir`, `--data-dir` and `--cache-dir` given by hand --
    // starts beside any other. A second launch of it is handed over on Linux
    // under a bus name of its own (`own_instance`); on Windows and macOS the
    // plugin knows one name per app, so there it is refused by the store's
    // lock (`hold_store`). An `xmpp:` link opened from elsewhere reaches
    // whichever instance the desktop launches: the default profile.
    //
    // Not on OpenBSD, where the plugin does not compile (Cargo.toml): the
    // store's lock is what refuses a second launch there.
    #[cfg(not(any(target_os = "android", target_os = "openbsd")))]
    let builder = if !one_instance() {
        builder
    } else {
        let plugin = tauri_plugin_single_instance::Builder::new();
        #[cfg(target_os = "linux")]
        let plugin = plugin.dbus_id(crate::activation::instance_bus());
        builder.plugin(plugin.callback(|app, argv, _cwd| launched_again(app, argv)).build())
    };
    #[cfg(not(target_os = "android"))]
    let builder = builder
        // The save dialog behind `file_save` (files.rs), used from Rust
        // alone: no capability grants the page any of its commands.
        .plugin(tauri_plugin_dialog::init());
    builder
        // The native engine's video for the page (video_frames.rs): each
        // request on a thread of its own, since it may wait for a frame.
        // Only the backend's own streams, in its frame directory, are
        // dialled; only the app's own page may read the answer, and only
        // the windows that draw a call ask (`plays_video`): any other
        // webview -- an app window's webxdc or web app, an XML console --
        // is refused before a thread is spent on it.
        .register_asynchronous_uri_scheme_protocol("tackyvideo", |ctx, request, responder| {
            if !plays_video(ctx.webview_label()) {
                responder.respond(
                    tauri::http::Response::builder()
                        .status(403)
                        .header("Cache-Control", "no-store")
                        .body(Vec::new())
                        .unwrap_or_default(),
                );
                return;
            }
            let path = request.uri().path().to_owned();
            let query = request.uri().query().map(str::to_owned);
            let origin = request.headers().get("Origin").and_then(|v| v.to_str().ok()).map(str::to_owned);
            let app = ctx.app_handle().clone();
            static POOL: std::sync::OnceLock<crate::video_frames::Pool> = std::sync::OnceLock::new();
            POOL.get_or_init(|| crate::video_frames::Pool::new(crate::video_frames::REQUEST_THREADS)).run(move || {
                static STREAMS: std::sync::OnceLock<crate::video_frames::Streams> = std::sync::OnceLock::new();
                let streams = STREAMS.get_or_init(|| crate::video_frames::Streams::under(frame_dir(&app)));
                let (status, body, seq) =
                    crate::video_frames::respond(streams, &path, query.as_deref(), crate::video_frames::WAIT);
                let mut response = tauri::http::Response::builder()
                    .status(status)
                    .header("Content-Type", "application/octet-stream")
                    .header("Cache-Control", "no-store")
                    .header("Vary", "Origin")
                    .header("X-Frame-Seq", seq.to_string());
                if let Some(own) = crate::navigation::cors_origin(origin.as_deref()) {
                    response = response.header("Access-Control-Allow-Origin", own).header("Access-Control-Expose-Headers", "X-Frame-Seq");
                }
                responder.respond(response.body(body).unwrap_or_default());
            });
        })
        // A webxdc app's files (apphost.rs): from memory, to the app window
        // holding the instance the host names and to nobody else.
        .register_asynchronous_uri_scheme_protocol(crate::apphost_logic::SCHEME, |ctx, request, responder| {
            responder.respond(crate::apphost::serve(ctx.webview_label(), &request));
        })
        .manage(Backend(Mutex::new(None)))
        .manage(notify::Notices::default())
        .manage(call_notice::CallNotices::default())
        .manage(sso::Sso::default())
        // The files `file_save` wrote, for `file_open` (open.rs).
        .manage(crate::open::Saved::default())
        // The folders picked for "Save all" (files.rs `file_pick_folder`).
        .manage(crate::files::Folders::default())
        // The files just dropped on a page window, for `file_dropped`
        // (dropped.rs).
        .manage(crate::dropped::Dropped::default())
        // The files the page is writing in pieces (files.rs `file_begin`).
        .manage(crate::files::Begun::default())
        // No webview loads anything but the app's own page (navigation.rs):
        // a link or a file dropped where the page does not take it would
        // otherwise be loaded in the window in the app's place. Every webview's,
        // the XML console's too, on every platform; the refused address's
        // scheme and host are said on stderr (`log_origin`: never its path,
        // query or fragment).
        .plugin(
            tauri::plugin::Builder::<tauri::Wry>::new("navigation")
                .on_navigation(|webview, url| {
                    // An app window (apphost.rs): its chrome and its own app.
                    let ok = if crate::apphost_logic::is_app_label(webview.label()) {
                        crate::apphost::may_load(webview.label(), url.as_str())
                    } else {
                        crate::navigation::may_load(url.as_str())
                    };
                    if !ok {
                        eprintln!("anotherim: {} refused to load {}: not the app's own page", webview.label(), crate::navigation::log_origin(url.as_str()));
                    }
                    ok
                })
                // A page loading anew (the language changed, the device lock)
                // knows nothing of the apps it opened: they go, one laid over
                // it above all, which nothing there could close any more.
                .on_page_load(|webview, payload| {
                    if page_windows::is_page(webview.label()) && payload.event() == tauri::webview::PageLoadEvent::Started {
                        crate::apphost::opener_gone(webview.app_handle(), webview.label());
                    }
                })
                .build(),
        )
        // No webview asks Microsoft's SmartScreen or Apple's Safe Browsing
        // lists about what it loads (no_lookups.rs): each one, as it is made.
        // On Linux its web process also ends with its window (view_let_go.rs).
        .plugin(
            tauri::plugin::Builder::<tauri::Wry>::new("no-lookups")
                .on_webview_ready(|webview| {
                    crate::no_lookups::apply(&webview);
                    #[cfg(all(unix, not(target_os = "macos"), not(target_os = "android")))]
                    crate::view_let_go::apply(&webview);
                })
                .build(),
        )
        // The profile's name for every page (profile.rs), which the unread
        // count's window title keeps after the app's name
        // (in the top frame alone: WebView2 runs it in a hosted app's too)
        // (ui/src/state/unread.ts); nothing under the default one.
        // And the system's 12- or 24-hour clock (clock.rs), which every
        // time the page writes follows (ui/src/views/format.ts).
        .plugin(
            tauri::plugin::Builder::<tauri::Wry>::new("profile")
                .js_init_script(match crate::profile::current() {
                    Some(name) => format!("if (window.top === window) window.__ANOTHERIM_PROFILE__ = {};", serde_json::Value::String(name)),
                    None => String::new(),
                } + &crate::start_trace::init_script()
                    + &crate::clock::init_script())
                .build(),
        )
        .invoke_handler(tauri::generate_handler![tacky_send, tacky_ready, files::file_put, files::file_keep, files::file_begin, files::file_append, files::file_end, files::file_adopt, files::file_adopt_photo, files::file_photo_jpeg, files::outbox_trim, files::outbox_usage, files::account_files_forget, files::file_scratch, files::file_take, files::file_drop, files::file_save, files::file_save_from, files::file_pick_folder, files::file_open, files::log_prune, files::log_choice, files::log_open, files::log_files, files::log_file_read, files::file_dropped, files::file_dropped_hold, files::file_dropped_release, files::window_drop_raise, clipboard::clipboard_image, clipboard::clipboard_put_image, sticker_webp::sticker_webp, notify::notify_show, notify::notify_withdraw, notify::notify_context, call_notice::notify_call, call_notice::notify_call_withdraw, unifiedpush::unifiedpush_status, unifiedpush::unifiedpush_register, unifiedpush::unifiedpush_choose, unifiedpush::unifiedpush_map, unifiedpush::unifiedpush_unregister, unifiedpush::push_forget, unifiedpush::push_mutes, unifiedpush::pushes_told, unifiedpush::pushes_told_drop, notify::notice_showing, background::background_status, background::background_set, sso::sso_listen, sso::sso_expect, sso::sso_wait, sso::sso_cancel, sso::sso_open, device_keyring::device_key_probe, device_keyring::device_key_create, device_keyring::device_key_read, device_keyring::device_key_delete, presence_keyring::presence_key_probe, presence_keyring::presence_key_create, presence_keyring::presence_key_read, presence_keyring::presence_key_delete, presence_keyring::presence_key_moved, screen_protect::screen_protect, device_lock_watch::device_screen_locked, console_window::xml_console_window, console_window::xml_console_attach, console_window::xml_console_detach, console_window::xml_console_close_all, call_window::call_window_open, call_window::call_window_rang, call_window::call_window_raise, call_window::call_window_close, call_window::call_window_parent, call_window::call_window_shown, call_window::call_window_attach, call_window::call_window_done, call_window::call_window_mini, call_window::call_window_pin, call_window::call_window_fullscreen, call_window::call_window_snap, call_window::call_group, tray::tray_status, tray::tray_set, tray::tray_unread, tray::tray_labels, tray::app_quit, badge::unread_badge, sso::link_open, deep_link_take, crate::telegram_links::telegram_links_available, crate::telegram_links::telegram_links_set, build_kind, build_target, debug_given, window_frame::window_frame, window_frame::window_frame_set, window_frame::window_frame_desktop, window_frame::window_caption, page_window::window_open, page_window::window_close, window_frame::window_touch_move, window_frame::display_caps, crate::apphost::apphost_files, crate::apphost::apphost_open, crate::apphost::apphost_send, crate::apphost::apphost_close, crate::apphost::apphost_focus, crate::apphost::apphost_attach, crate::apphost::apphost_post, crate::apphost::apphost_window, crate::apphost::apphost_forget, crate::apphost::apphost_forget_all, crate::apphost::apphost_docks, crate::apphost::apphost_place, crate::apphost::apphost_detach, crate::apphost::apphost_reattach])
        .setup(|app| {
            // Publish the handle before starting the backend: the emit callback
            // may fire during `tacky_create`, and a frame that arrives before
            // the handle is set would otherwise be dropped.
            let _ = APP.set(app.handle().clone());
            crate::start_trace::step("setup");
            // Before anything of the store is opened.
            #[cfg(not(target_os = "android"))]
            hold_store(app.handle());
            // The transfer folders of runs gone, removed (files.rs, C3-1);
            // the shell's own folders the user's alone (N3-3).
            crate::files::sweep_xfer(app.handle());
            crate::files::sweep_private(app.handle());
            // No file dropped on a window is read from the user's keys or
            // the app's own store (dropped.rs).
            if crate::files::NATIVE_DROPS {
                // Dropped files an earlier run held and never sent.
                crate::files::sweep_dropped(app.handle());
                let paths = app.path();
                let own = [paths.app_config_dir(), paths.app_data_dir(), paths.app_local_data_dir()].into_iter().filter_map(Result::ok).chain(crate::profile::backend_dirs());
                let home = std::env::var_os("HOME").map(std::path::PathBuf::from);
                app.state::<crate::dropped::Dropped>().refuse_under(crate::dropped::sensitive_dirs(home.as_deref(), own));
            }
            // Started for a link (`anotherim xmpp:...`): the page takes it once up.
            if let Some(uri) = crate::deep_link::link_in(std::env::args_os().skip(1).map(|a| a.to_string_lossy().into_owned())) {
                crate::deep_link::put(uri);
            }
            // SIGTERM, SIGINT and SIGHUP quit as Quit does, the streams
            // closed (quit_signal.rs, interop#88): a logout's or a kill's.
            #[cfg(all(unix, not(target_os = "android")))]
            crate::quit_signal::watch(app.handle().clone());
            // The bus restarted under the app neither ends it nor leaves a
            // second launch without an instance to reach (issue #334).
            #[cfg(target_os = "linux")]
            crate::activation::outlive_the_bus(app.handle());
            // Started by the UnifiedPush distributor for a push:
            // no window, no backend, until a notice is clicked or the app
            // is launched (`rise`); only the connector and the notices.
            let push = started_for_a_push();
            if !push {
                // Before the window: a second launch heard while it is made
                // finds the app taken (activation_logic.rs `Making`).
                RISEN.take();
                // The backend first of all, before the window: its start (the
                // interpreter, the store) runs on a thread of its own and is what
                // the page's first answer waits for, so it goes on while GTK makes
                // the window and WebKit loads the page rather than after: the
                // first answer some 60 ms sooner under broadway, more where the
                // window is slower to make (tools/perf/startup-webkit.py).
                start_backend(app.handle())?;
            }
            // What the page's commands read, before there is a window: a
            // page that asked in between was told that its push is not set
            // up (issue #344; `make_window` checks). And before the
            // connector serves: a push that started the app is filtered by
            // the list the page left last time.
            app.manage(unifiedpush::UnifiedPush::load(app.handle()));
            app.manage(unifiedpush::load_mutes(app.handle()));
            app.manage(unifiedpush::load_told(app.handle()));
            app.manage(background::Background::load(app.handle()));
            if !push {
                make_window(app.handle(), None);
                crate::start_trace::step("window");
            }
            notify::listen(app.handle().clone());
            call_notice::listen(app.handle().clone());
            unifiedpush::serve(app.handle().clone());
            if push {
                linger(app.handle().clone());
                return Ok(());
            }
            // An autostart entry whose program is gone pointed at this copy
            // (background.rs); none is ever written by default.
            background::at_start(app.handle());
            let hidden_start = RISEN.stays_hidden(background::started_in_background());
            if hidden_start {
                // Autostarted with the session (background.rs): connected,
                // announcing, no window until a notice is clicked or the app
                // is launched again -- as long as the tray icon is shown and
                // "Stay connected when closed" is on; tray.rs shows the
                // window otherwise, once it knows.
                if let Some(w) = app.get_webview_window("main") {
                    let _ = w.hide();
                }
            }
            make_the_rest(app.handle(), hidden_start)
        })
        // The main window's close (tray.rs): hidden to the tray with the
        // icon shown and "Stay connected when closed" on, the app going on
        // connected; else the app quits, whole. Either way the XML console
        // windows close with it; one of those closing turns its console off
        // (console_window.rs). Android's shell takes no part: its own
        // background mode is the ConnectedService.
        //
        // With other page windows beside it (page_window.rs), a page window
        // closes alone and the main one hides, and only the last one shown
        // follows those rules.
        .on_window_event(|window, event| match event {
            tauri::WindowEvent::CloseRequested { api, .. } if page_windows::is_page(window.label()) => {
                #[cfg(target_os = "windows")]
                if window.label() == MAIN_WINDOW {
                    window_frame::win_place::save(window.app_handle());
                }
                if page_window::put_away_first(window) || page_window::on_close_requested(window) {
                    api.prevent_close();
                }
            }
            // Shown, hidden, minimised or brought back by anyone (a notice's
            // click, a second launch): the tray's Show / Hide item follows.
            tauri::WindowEvent::Focused(focused) if page_windows::is_page(window.label()) => {
                page_window::on_focus(window, *focused);
                // A taskbar button lit for a message (attention.rs) goes
                // out as the app is brought forward.
                #[cfg(target_os = "windows")]
                if *focused {
                    stop_flashing(window.app_handle());
                } else if window.label() == MAIN_WINDOW {
                    window_frame::win_place::save(window.app_handle());
                }
                if window.label() == MAIN_WINDOW {
                    tray::refresh(window.app_handle());
                }
            }
            // Files dragged over a page window, where the shell takes the
            // drop (files.rs, `NATIVE_DROPS`: Linux).
            tauri::WindowEvent::DragDrop(dragged) if page_windows::is_page(window.label()) => files::on_drag_drop(window, dragged),
            tauri::WindowEvent::Destroyed if page_windows::is_page(window.label()) => {
                crate::apphost::opener_gone(window.app_handle(), window.label());
                call_window::group_call(window.label(), false);
                page_window::gone(window.app_handle(), window.label())
            }
            // An app window (apphost.rs): forgotten, its opener told.
            tauri::WindowEvent::Destroyed if crate::apphost_logic::is_app_label(window.label()) => crate::apphost::gone(window.app_handle(), window.label()),
            tauri::WindowEvent::Destroyed if console_windows::is_console_label(window.label()) => {
                console_window::gone(window.label());
            }
            // A call window (call_window.rs): its close goes to its page,
            // which hangs up first; its place and size are kept.
            tauri::WindowEvent::CloseRequested { api, .. } if call_windows::is_call_label(window.label()) => {
                if call_window::on_close_requested(window) {
                    api.prevent_close();
                }
            }
            tauri::WindowEvent::Moved(_) | tauri::WindowEvent::Resized(_) if call_windows::is_call_label(window.label()) => call_window::on_geometry(window),
            // The main window's place, kept between starts on Windows (main_place.rs).
            #[cfg(target_os = "windows")]
            tauri::WindowEvent::Moved(_) | tauri::WindowEvent::Resized(_) if window.label() == MAIN_WINDOW => window_frame::win_place::moved(window),
            // The last one going runs the tray's rule a close of the last
            // page window left waiting for it (page_window.rs).
            tauri::WindowEvent::Destroyed if call_windows::is_call_label(window.label()) => {
                call_window::gone(window.app_handle(), window.label());
                page_window::call_window_gone(window.app_handle(), window.label());
            }
            _ => {}
        })
}
