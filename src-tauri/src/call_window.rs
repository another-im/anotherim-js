//! The call's own window on the desktop: the commands and the window events
//! (`call_windows.rs` keeps the plain-std half, which is tested alone; the
//! page's half is `ui/src/state/call-window.ts`).
//!
//! From the main window's page, which owns the call (its `Calls`, its
//! actions, its notices):
//!
//! - `call_window_open`: the call's window, made, or brought up when `raise`
//!   says so (a call just placed or ringing at us; a page reloaded under a
//!   running call only makes one that is missing, it steals no focus);
//! - `call_window_raise`: the window brought up, out of the tile (the main
//!   window's "Return to call");
//! - `call_window_close`: the call is over and dismissed: the window goes,
//!   hanging nothing up.
//!
//! These three are refused from anything but a page window (a call window
//! has its own, smaller capability, `capabilities/call.json`, without them,
//! and is refused here too), and the ids they take are capped
//! (`call_windows::ids_fit`).
//!
//! From the call window's own page:
//!
//! - `call_window_attach`: it is up; answers its call and its mode;
//! - `call_window_done`: it has hung up (or declined, or the call was over)
//!   and the window may go; with `hang_up`, the main window did not take
//!   the page's hang-up (it never told the page its call, or did not answer
//!   in time, reloading), and the shell ends the call as the window goes,
//!   by `action` (`reject` for a call ringing at us, else `hangup`);
//! - `call_window_mini`, `call_window_pin`, `call_window_fullscreen`,
//!   `call_window_snap`: the floating tile, on top, full screen, and the
//!   tile let go after a drag, to its nearest corner.
//!
//! The system's close (the title bar's, Alt+F4) is held once the page is up
//! and handed to it as `call-window://close`: it hangs up, declines, or asks
//! first for a call that is connected, and then says `call_window_done`. A
//! window that goes without that (its page never came up, the app quitting)
//! hangs its call up on the way out. Every change of mode is told to the
//! page as `call-window://mode` `{mini, pinned, fullscreen}`.
//!
//! The window's ordinary place and size, and whether it was pinned, are kept
//! in `call-window.json` for the next call.

use tauri::{AppHandle, WebviewWindow};

use crate::call_windows::Registry;

/// The open, raise and close commands are a page window's alone.
fn from_page(window: &WebviewWindow) -> Result<(), String> {
    if crate::page_windows::is_page(window.label()) && !crate::call_windows::is_call_label(window.label()) {
        Ok(())
    } else {
        Err("not from this window".to_owned())
    }
}

/// A call key a page hands over, capped.
fn key_fits(key: &str) -> Result<(), String> {
    if key.len() <= crate::call_windows::MAX_ID { Ok(()) } else { Err("no call".to_owned()) }
}

/// The call windows there are.
pub(crate) static CALLS: Registry = Registry::new();

/// Open the call's window, or bring up the one there is when `raise`.
/// `title` is the page's, in its language ("Call with …"). Answers the
/// window's label.
#[tauri::command]
/// `ringing`: an incoming call not yet answered, which on a Mac comes up in
/// front without the keyboard and bounces the Dock; optional, so
/// a page from before it raises as it did.
pub async fn call_window_open(app: AppHandle, window: WebviewWindow, key: String, acc: String, sid: String, title: String, raise: bool, ringing: Option<bool>) -> Result<String, String> {
    from_page(&window)?;
    if !crate::call_windows::ids_fit(&key, &acc, &sid) {
        return Err("no call".to_owned());
    }
    #[cfg(mobile)]
    {
        let _ = (app, key, acc, sid, title, raise, ringing);
        Err(MOBILE.to_owned())
    }
    #[cfg(desktop)]
    {
        desk::call_window_open(app, key, acc, sid, title, raise, ringing.unwrap_or(false))
    }
}

/// The call no longer rings (answered, declined, over): on a Mac the Dock
/// stops bouncing and the window stops floating unless pinned.
#[tauri::command]
pub async fn call_window_rang(app: AppHandle, window: WebviewWindow, key: String) -> Result<(), String> {
    from_page(&window)?;
    key_fits(&key)?;
    #[cfg(mobile)]
    {
        let _ = (app, key);
        Err(MOBILE.to_owned())
    }
    #[cfg(desktop)]
    {
        desk::call_window_rang(app, key)
    }
}

/// The call's window brought up, out of the tile.
#[tauri::command]
pub async fn call_window_raise(app: AppHandle, window: WebviewWindow, key: String) -> Result<(), String> {
    from_page(&window)?;
    key_fits(&key)?;
    #[cfg(mobile)]
    {
        let _ = (app, key);
        Err(MOBILE.to_owned())
    }
    #[cfg(desktop)]
    {
        desk::call_window_raise(app, key)
    }
}

/// The window the screen picker of call `key` comes up over: the
/// call's own window where it has one, else the page window that asks
/// (a group call drawn in the main window), named as the desktop portal
/// takes a parent -- `wayland:<xdg-foreign handle>` or `x11:<XID>` --
/// and kept exported while that window lasts, so the picker can still
/// find it when the person takes their time. "" where none can be named
/// (not Linux, no GDK backend that knows): the picker comes up on its own.
#[tauri::command]
pub async fn call_window_parent(app: AppHandle, window: WebviewWindow, key: String) -> Result<String, String> {
    from_page(&window)?;
    key_fits(&key)?;
    #[cfg(all(feature = "desktop", unix, not(target_os = "macos"), not(target_os = "android")))]
    {
        Ok(parents::name(&app, &window, &key).await)
    }
    #[cfg(not(all(feature = "desktop", unix, not(target_os = "macos"), not(target_os = "android"))))]
    {
        let _ = (app, key);
        Ok(String::new())
    }
}

/// Whether the call `key`'s window is up where the person sees it: there,
/// neither minimised nor hidden. Its notices go to the system's
/// notifications otherwise (the page's line under the call's name is
/// not seen in a window that is down).
#[tauri::command]
pub async fn call_window_shown(app: AppHandle, window: WebviewWindow, key: String) -> Result<bool, String> {
    from_page(&window)?;
    key_fits(&key)?;
    #[cfg(mobile)]
    {
        let _ = (app, key);
        Err(MOBILE.to_owned())
    }
    #[cfg(desktop)]
    {
        use tauri::Manager;
        let Some(w) = CALLS.label_of(&key).and_then(|label| app.get_webview_window(&label)) else { return Ok(false) };
        Ok(w.is_visible().unwrap_or(false) && !w.is_minimized().unwrap_or(false))
    }
}

/// The parents named to the portal, by window: exported once per window
/// and let go with it.
#[cfg(all(feature = "desktop", unix, not(target_os = "macos"), not(target_os = "android")))]
mod parents {
    use std::collections::HashMap;
    use std::sync::Mutex;

    use tauri::{AppHandle, Manager, WebviewWindow};

    use crate::portal::{self, Parent};

    static KEPT: Mutex<Option<HashMap<String, Parent>>> = Mutex::new(None);

    pub(super) async fn name(app: &AppHandle, asking: &WebviewWindow, key: &str) -> String {
        let window = super::CALLS.label_of(key).and_then(|label| app.get_webview_window(&label)).unwrap_or_else(|| asking.clone());
        let label = window.label().to_owned();
        if let Some(id) = KEPT.lock().unwrap_or_else(|e| e.into_inner()).get_or_insert_with(HashMap::new).get(&label).map(|p| p.id.clone()) {
            return id;
        }
        let parent = portal::parent(&window).await;
        let id = parent.id.clone();
        if !id.is_empty() {
            // Another ask may have kept one meanwhile: the first stays, this one is taken back.
            KEPT.lock().unwrap_or_else(|e| e.into_inner()).get_or_insert_with(HashMap::new).entry(label).or_insert(parent);
        }
        id
    }

    /// The window `label` went: its handle is taken back.
    pub(super) fn forget(label: &str) {
        let gone = KEPT.lock().unwrap_or_else(|e| e.into_inner()).as_mut().and_then(|m| m.remove(label));
        drop(gone);
    }
}

/// The call is over and dismissed: its window goes, hanging nothing up.
#[tauri::command]
pub async fn call_window_close(app: AppHandle, window: WebviewWindow, key: String) -> Result<(), String> {
    from_page(&window)?;
    key_fits(&key)?;
    #[cfg(mobile)]
    {
        let _ = (app, key);
        Err(MOBILE.to_owned())
    }
    #[cfg(desktop)]
    {
        desk::call_window_close(app, key)
    }
}

/// The call window's page is up: its call (`key`, `acc`, `sid`) and its
/// mode. Refused for any window the shell did not make as a call's.
#[tauri::command]
pub async fn call_window_attach(window: WebviewWindow) -> Result<serde_json::Value, String> {
    #[cfg(mobile)]
    {
        let _ = window;
        Err(MOBILE.to_owned())
    }
    #[cfg(desktop)]
    {
        desk::call_window_attach(window)
    }
}

/// The page has hung up (declined, or the call was over): the window goes.
/// `hang_up`: the main window did not take the page's hang-up, and the
/// shell ends the call, by `action` (`reject` or `hangup`).
#[tauri::command]
pub async fn call_window_done(window: WebviewWindow, hang_up: Option<bool>, action: Option<String>) -> Result<(), String> {
    #[cfg(mobile)]
    {
        let _ = (window, hang_up, action);
        Err(MOBILE.to_owned())
    }
    #[cfg(desktop)]
    {
        let ending = crate::call_windows::Ending::from_action(action.as_deref());
        desk::call_window_done(window, hang_up.unwrap_or(false), ending)
    }
}

/// The floating tile, or back to the window.
#[tauri::command]
pub async fn call_window_mini(window: WebviewWindow, on: bool) -> Result<(), String> {
    #[cfg(mobile)]
    {
        let _ = (window, on);
        Err(MOBILE.to_owned())
    }
    #[cfg(desktop)]
    {
        desk::call_window_mini(window, on)
    }
}

/// Kept on top of the other windows, or not; kept for the next call too.
#[tauri::command]
pub async fn call_window_pin(app: AppHandle, window: WebviewWindow, on: bool) -> Result<(), String> {
    #[cfg(mobile)]
    {
        let _ = (app, window, on);
        Err(MOBILE.to_owned())
    }
    #[cfg(desktop)]
    {
        desk::call_window_pin(app, window, on)
    }
}

/// Full screen on or off (`on` left out: the other way). Answers whether it
/// is full screen now. The tile goes back to the window first.
#[tauri::command]
pub async fn call_window_fullscreen(window: WebviewWindow, on: Option<bool>) -> Result<bool, String> {
    #[cfg(mobile)]
    {
        let _ = (window, on);
        Err(MOBILE.to_owned())
    }
    #[cfg(desktop)]
    {
        desk::call_window_fullscreen(window, on)
    }
}

/// The tile let go after a drag: to the nearest corner of its screen.
#[tauri::command]
pub async fn call_window_snap(app: AppHandle, window: WebviewWindow) -> Result<(), String> {
    #[cfg(mobile)]
    {
        let _ = (app, window);
        Err(MOBILE.to_owned())
    }
    #[cfg(desktop)]
    {
        desk::call_window_snap(app, window)
    }
}

/// The asking page window is in a group or voice call (`on`), or in none:
/// those have no window of their own, and the computer is kept awake for
/// them as for one that has. A page just loaded says none.
#[tauri::command]
pub async fn call_group(window: WebviewWindow, on: bool) -> Result<(), String> {
    from_page(&window)?;
    group_call(window.label(), on);
    Ok(())
}

/// [`call_group`], and a page window gone.
pub(crate) fn group_call(label: &str, on: bool) {
    CALLS.group(label, on);
    keep_awake();
}

#[cfg(mobile)]
const MOBILE: &str = "the call is a screen here";

/// The display kept awake while any call has a window, on macOS and Windows
/// (`call_windows::awake_change`): an NSProcessInfo activity with
/// idle display sleep disabled, user-initiated (no idle system sleep, no
/// App Nap) and latency-critical, as FaceTime and Zoom hold one. The shell
/// does not know whether a call is audio or video, so a voice call keeps
/// the display on too. On Linux the portal's Inhibit (inhibit.rs);
/// Windows has `awake_win` below.
#[cfg_attr(not(desktop), allow(dead_code))]
fn keep_awake() {
    #[cfg(target_os = "macos")]
    awake::sync(CALLS.calls());
    #[cfg(target_os = "windows")]
    awake_win::sync(CALLS.calls());
    #[cfg(all(desktop, unix, not(target_os = "macos")))]
    crate::inhibit::calls(CALLS.calls());
}

/// Windows: `SetThreadExecutionState` (`call_windows::execution_state`)
/// while any call has a window, from a thread of its own that lives for the
/// process: the state is the asking thread's, ended when it asks again or
/// exits, and a call window's events come on whatever thread Tauri runs
/// them on. Without it Windows idled to sleep in the middle of a call, and
/// the resume brought the video back but not the sound (2026-12-07).
#[cfg(target_os = "windows")]
mod awake_win {
    use std::sync::Mutex;
    use std::sync::mpsc::{Sender, channel};

    use windows::Win32::System::Power::{EXECUTION_STATE, SetThreadExecutionState};

    static WORKER: Mutex<Option<Sender<usize>>> = Mutex::new(None);

    pub(super) fn sync(calls: usize) {
        let mut guard = WORKER.lock().unwrap_or_else(|e| e.into_inner());
        if guard.is_none() {
            let (tx, rx) = channel::<usize>();
            let spawned = std::thread::Builder::new().name("call-awake".into()).spawn(move || {
                let mut held = false;
                while let Ok(mut count) = rx.recv() {
                    // Only the latest count matters.
                    while let Ok(later) = rx.try_recv() {
                        count = later;
                    }
                    let Some(hold) = crate::call_windows::awake_change(held, count) else { continue };
                    // SAFETY: a plain Win32 call with flags only, on this thread.
                    let before = unsafe { SetThreadExecutionState(EXECUTION_STATE(crate::call_windows::execution_state(hold))) };
                    if before.0 == 0 {
                        eprintln!("anotherim: SetThreadExecutionState refused: the system may sleep during the call");
                    } else {
                        held = hold;
                    }
                }
            });
            if spawned.is_err() {
                eprintln!("anotherim: no thread to keep the system awake during the call");
                return;
            }
            *guard = Some(tx);
        }
        if let Some(tx) = guard.as_ref() {
            let _ = tx.send(calls);
        }
    }
}

#[cfg(target_os = "macos")]
mod awake {
    use std::sync::Mutex;

    use objc2::rc::Retained;
    use objc2::runtime::{NSObjectProtocol, ProtocolObject};
    use objc2_foundation::{NSActivityOptions, NSProcessInfo, NSString};

    /// The activity's token while it is held.
    struct Token(Retained<ProtocolObject<dyn NSObjectProtocol>>);
    // SAFETY: the token is only handed back to `endActivity`, and
    // NSProcessInfo's activity methods may be called from any thread.
    unsafe impl Send for Token {}

    static HELD: Mutex<Option<Token>> = Mutex::new(None);

    pub(super) fn sync(calls: usize) {
        let mut held = HELD.lock().unwrap_or_else(|e| e.into_inner());
        match crate::call_windows::awake_change(held.is_some(), calls) {
            Some(true) => {
                let options = NSActivityOptions::IdleDisplaySleepDisabled | NSActivityOptions::UserInitiated | NSActivityOptions::LatencyCritical;
                let token = NSProcessInfo::processInfo().beginActivityWithOptions_reason(options, &NSString::from_str("A call"));
                *held = Some(Token(token));
            }
            Some(false) => {
                if let Some(Token(token)) = held.take() {
                    // SAFETY: the token beginActivityWithOptions handed out.
                    unsafe { NSProcessInfo::processInfo().endActivity(&token) };
                }
            }
            None => {}
        }
    }
}

/// The system's close of a call window. Returns whether the close is held
/// (the page decides, `call-window://close`).
pub(crate) fn on_close_requested(window: &tauri::Window) -> bool {
    #[cfg(desktop)]
    return desk::on_close_requested(window);
    #[cfg(mobile)]
    {
        let _ = window;
        false
    }
}

/// A call window moved or was resized: its ordinary place and size kept.
pub(crate) fn on_geometry(window: &tauri::Window) {
    #[cfg(desktop)]
    desk::on_geometry(window);
    #[cfg(mobile)]
    let _ = window;
}

/// The call `key`'s window brought up, out of the tile, with the desktop's
/// activation token for the click that asked (its notice's Answer:
/// call_notice.rs); false when the call has no window of its own.
#[cfg_attr(not(all(unix, not(target_os = "macos"), not(target_os = "android"))), allow(dead_code))]
pub(crate) fn bring_up_call(app: &AppHandle, key: &str, token: Option<String>) -> bool {
    #[cfg(desktop)]
    return desk::bring_up_call(app, key, token);
    #[cfg(mobile)]
    {
        let _ = (app, key, token);
        false
    }
}

/// A call window is gone: what it kept is written down, and its call hung
/// up when nobody let it go.
pub(crate) fn gone(app: &AppHandle, label: &str) {
    #[cfg(all(feature = "desktop", unix, not(target_os = "macos"), not(target_os = "android")))]
    parents::forget(label);
    #[cfg(desktop)]
    desk::gone(app, label);
    #[cfg(mobile)]
    let _ = (app, CALLS.gone(label));
}

/// The desktop's half: the windows' modes, places and sizes.
#[cfg(desktop)]
mod desk {
    use std::sync::Mutex;

    use tauri::{AppHandle, Emitter, LogicalPosition, LogicalSize, Manager, WebviewWindow};

    use super::CALLS;
    use crate::call_windows::{self, Corner, Kept, Rect};

    /// What is kept between calls, read from its file on first use.
    static KEPT: Mutex<Option<Kept>> = Mutex::new(None);

    const MODE_EVENT: &str = "call-window://mode";
    const CLOSE_EVENT: &str = "call-window://close";

    fn kept(app: &AppHandle) -> Kept {
        let mut guard = KEPT.lock().unwrap_or_else(|e| e.into_inner());
        *guard.get_or_insert_with(|| {
            std::fs::read_to_string(crate::config_file::path(app, "call-window.json"))
                .map(|t| call_windows::kept_from_json(&t))
                .unwrap_or_default()
        })
    }

    fn keep(app: &AppHandle, f: impl FnOnce(&mut Kept)) {
        let k = {
            let mut guard = KEPT.lock().unwrap_or_else(|e| e.into_inner());
            let k = guard.get_or_insert_with(Kept::default);
            f(k);
            *k
        };
        let path = crate::config_file::path(app, "call-window.json");
        if let Err(err) = crate::config_file::save(&path, call_windows::kept_json(&k).as_bytes(), false) {
            eprintln!("anotherim: could not keep the call window's place: {err}");
        }
    }

    /// The screens' work areas, in logical pixels.
    fn screens(app: &AppHandle) -> Vec<Rect> {
        app.available_monitors()
            .unwrap_or_default()
            .iter()
            .map(|m| {
                let s = m.scale_factor();
                let a = m.work_area();
                Rect::new(f64::from(a.position.x) / s, f64::from(a.position.y) / s, f64::from(a.size.width) / s, f64::from(a.size.height) / s)
            })
            .collect()
    }

    /// The window's place (outer) and size (inner), in logical pixels. On
    /// native Wayland, where every window reads as at 0,0, the place is the
    /// one kept before (`call_windows::frame_seen`).
    fn frame_of(window: &WebviewWindow) -> Option<Rect> {
        let s = window.scale_factor().ok()?;
        let p = window.outer_position().ok()?;
        let z = window.inner_size().ok()?;
        let seen = Rect::new(f64::from(p.x) / s, f64::from(p.y) / s, f64::from(z.width) / s, f64::from(z.height) / s);
        if can_place() {
            return Some(seen);
        }
        let before = CALLS.get(window.label()).and_then(|e| e.frame).or_else(|| kept(window.app_handle()).frame);
        Some(call_windows::frame_seen(seen, before, false))
    }

    /// Whether the app can place its windows (not on native Wayland:
    /// window_frame.rs `native_wayland`).
    fn can_place() -> bool {
        !crate::window_frame::native_wayland()
    }

    fn tell_mode(window: &WebviewWindow) {
        if let Some(e) = CALLS.get(window.label()) {
            let _ = window.emit_to(window.label(), MODE_EVENT, serde_json::json!({ "mini": e.mini, "pinned": e.pinned, "fullscreen": e.fullscreen }));
        }
    }

    /// Open the call's window, or bring up the one there is when `raise`.
    /// `title` is the page's, in its language ("Call with …"). Answers the
    /// window's label.
    pub(super) fn call_window_open(app: AppHandle, key: String, acc: String, sid: String, title: String, raise: bool, ringing: bool) -> Result<String, String> {
        let key = key.trim();
        if key.is_empty() || sid.trim().is_empty() {
            return Err("no call".to_owned());
        }
        let showing = call_windows::showing(raise, ringing, cfg!(target_os = "macos"));
        if let Some(label) = CALLS.label_of(key) {
            if let Some(w) = app.get_webview_window(&label) {
                if raise {
                    set_mini(&w, false);
                    show(&w, showing);
                }
                return Ok(label);
            }
            // Known but gone (closed as this was asked): made anew, the
            // call ended first if that window went without letting it go
            // (a hang-up asked of it, the main window reloading).
            gone(&app, &label);
        }
        let n = crate::page_window::NUMBERS.next();
        let label = call_windows::label_for(n);
        let title: String = title.trim().chars().take(200).collect();
        let title = if title.is_empty() { "another.im".to_owned() } else { title };
        let k = kept(&app);
        let (w, h, at) = call_windows::place(k.frame, &screens(&app));
        let builder = tauri::WebviewWindowBuilder::new(&app, &label, tauri::WebviewUrl::App(call_windows::call_path(n, acc.trim(), key).into()))
            .title(crate::profile::title(&title))
            .inner_size(w, h)
            .min_inner_size(call_windows::MIN_SIZE.0, call_windows::MIN_SIZE.1)
            .resizable(true)
            .always_on_top(k.pinned || showing.front_quietly)
            .focused(showing.focus)
            // Nothing is dropped on a call.
            .disable_drag_drop_handler();
        let builder = match at {
            Some((x, y)) => builder.position(x, y),
            None => builder.center(),
        };
        // On Linux without GTK's frame where the page draws the title bar
        // (window_frame.rs), so it is in the app's theme.
        let (builder, bare) = crate::window_frame::dress_call(&app, builder);
        CALLS.add(&label, key, acc.trim(), sid.trim(), k.pinned);
        CALLS.with(&label, |e| e.bare = bare);
        super::keep_awake();
        match crate::window_frame::own_webview_data(builder).build() {
            Ok(window) => {
                crate::screen_protect::dress(&window);
                crate::app::page_window_made(&window);
                // A finger moves it, the tile as the window, and resizes it
                // only from its edges (Linux).
                crate::window_frame::touch_window(&window);
                show(&window, showing);
                Ok(label)
            }
            Err(err) => {
                CALLS.release(&label);
                CALLS.gone(&label);
                super::keep_awake();
                Err(err.to_string())
            }
        }
    }

    /// `super::bring_up_call`.
    #[cfg_attr(not(all(unix, not(target_os = "macos"))), allow(dead_code))]
    pub(super) fn bring_up_call(app: &AppHandle, key: &str, token: Option<String>) -> bool {
        let Some(w) = CALLS.label_of(key).and_then(|label| app.get_webview_window(&label)) else { return false };
        set_mini(&w, false);
        crate::app::bring_up_with(&w, token);
        true
    }

    /// A call window brought up as `showing` says: with the focus, or (a
    /// ring on a Mac) in front of every app without it, floating, the Dock
    /// bouncing until the app is activated or the ring stops.
    fn show(window: &WebviewWindow, showing: call_windows::Showing) {
        if showing.focus {
            crate::app::bring_up(window);
            return;
        }
        if !showing.front_quietly {
            return;
        }
        let _ = window.unminimize();
        let _ = window.set_always_on_top(true);
        #[cfg(target_os = "macos")]
        {
            let w = window.clone();
            let _ = window.run_on_main_thread(move || front_regardless(&w));
        }
        #[cfg(not(target_os = "macos"))]
        let _ = window.show();
        if showing.bounce {
            let _ = window.request_user_attention(Some(tauri::UserAttentionType::Critical));
        }
    }

    /// `orderFrontRegardless`: in front of the active app's windows, the
    /// app left inactive and the keyboard where it was. On the main thread.
    #[cfg(target_os = "macos")]
    fn front_regardless(window: &WebviewWindow) {
        use objc2::msg_send;
        use objc2::runtime::AnyObject;
        let Ok(ns) = window.ns_window() else { return };
        let Some(ns) = (unsafe { (ns as *mut AnyObject).as_ref() }) else { return };
        let _: () = unsafe { msg_send![ns, orderFrontRegardless] };
    }

    /// The ring is over: no more bouncing, and floating only when pinned.
    pub(super) fn call_window_rang(app: AppHandle, key: String) -> Result<(), String> {
        let Some(label) = CALLS.label_of(&key) else { return Ok(()) };
        let Some(w) = app.get_webview_window(&label) else { return Ok(()) };
        let _ = w.request_user_attention(None);
        // The tile floats as well, whatever the pin.
        let floats = CALLS.get(&label).is_some_and(|e| e.pinned || e.mini);
        let _ = w.set_always_on_top(floats);
        Ok(())
    }

    /// The call's window brought up, out of the tile.
    pub(super) fn call_window_raise(app: AppHandle, key: String) -> Result<(), String> {
        let label = CALLS.label_of(&key).ok_or_else(|| "no window for that call".to_owned())?;
        let w = app.get_webview_window(&label).ok_or_else(|| "the window is gone".to_owned())?;
        set_mini(&w, false);
        crate::app::bring_up(&w);
        Ok(())
    }

    /// The call is over and dismissed: its window goes, hanging nothing up.
    pub(super) fn call_window_close(app: AppHandle, key: String) -> Result<(), String> {
        if let Some(label) = CALLS.label_of(&key) {
            CALLS.release(&label);
            match app.get_webview_window(&label) {
                Some(w) => w.destroy().map_err(|e| e.to_string())?,
                None => gone(&app, &label),
            }
        }
        Ok(())
    }

    /// The call window's page is up: its call (`key`, `acc`, `sid`) and its
    /// mode. Refused for any window the shell did not make as a call's.
    pub(super) fn call_window_attach(window: WebviewWindow) -> Result<serde_json::Value, String> {
        let e = CALLS.attach(window.label()).ok_or_else(|| "not a call window".to_owned())?;
        Ok(serde_json::json!({ "key": e.key, "acc": e.acc, "sid": e.sid, "mini": e.mini, "pinned": e.pinned, "fullscreen": e.fullscreen }))
    }

    /// The page has hung up (declined, or the call was over): the window goes.
    pub(super) fn call_window_done(window: WebviewWindow, hang_up: bool, ending: call_windows::Ending) -> Result<(), String> {
        // Let go, unless the main window did not take the page's hang-up:
        // then the shell ends the call as the window goes (`gone`).
        let known = if hang_up { CALLS.with(window.label(), |e| e.ending = ending).is_some() } else { CALLS.release(window.label()) };
        if !known {
            return Err("not a call window".to_owned());
        }
        window.destroy().map_err(|e| e.to_string())
    }

    /// The floating tile, or back to the window.
    pub(super) fn call_window_mini(window: WebviewWindow, on: bool) -> Result<(), String> {
        CALLS.get(window.label()).ok_or_else(|| "not a call window".to_owned())?;
        set_mini(&window, on);
        Ok(())
    }

    /// Kept on top of the other windows, or not; kept for the next call too.
    pub(super) fn call_window_pin(app: AppHandle, window: WebviewWindow, on: bool) -> Result<(), String> {
        let mini = CALLS.with(window.label(), |e| {
            e.pinned = on;
            e.mini
        });
        let mini = mini.ok_or_else(|| "not a call window".to_owned())?;
        // The tile is always on top; the pin is for the window.
        if !mini {
            let _ = window.set_always_on_top(on);
        }
        keep(&app, |k| k.pinned = on);
        tell_mode(&window);
        Ok(())
    }

    /// Full screen on or off (`on` left out: the other way). Answers whether it
    /// is full screen now. The tile goes back to the window first.
    pub(super) fn call_window_fullscreen(window: WebviewWindow, on: Option<bool>) -> Result<bool, String> {
        let e = CALLS.get(window.label()).ok_or_else(|| "not a call window".to_owned())?;
        let on = on.unwrap_or(!e.fullscreen);
        if e.mini {
            set_mini(&window, false);
        }
        if on && !e.fullscreen {
            let frame = frame_of(&window);
            CALLS.with(window.label(), |e| {
                if frame.is_some() {
                    e.frame = frame;
                }
            });
        }
        CALLS.with(window.label(), |e| e.fullscreen = on);
        window.set_fullscreen(on).map_err(|e| e.to_string())?;
        tell_mode(&window);
        Ok(on)
    }

    /// The tile let go after a drag: to the nearest corner of its screen.
    pub(super) fn call_window_snap(app: AppHandle, window: WebviewWindow) -> Result<(), String> {
        let e = CALLS.get(window.label()).ok_or_else(|| "not a call window".to_owned())?;
        // No corner to go to where the app cannot place a window.
        if !e.mini || !can_place() {
            return Ok(());
        }
        let here = frame_of(&window).ok_or_else(|| "no place".to_owned())?;
        let Some(area) = call_windows::screen_of(here, &screens(&app)) else { return Ok(()) };
        let corner = call_windows::nearest_corner(here, area);
        let (x, y) = call_windows::corner_spot(area, corner, call_windows::TILE_SIZE);
        window.set_position(LogicalPosition::new(x, y)).map_err(|e| e.to_string())
    }

    /// The tile, or the window back as it was.
    fn set_mini(window: &WebviewWindow, on: bool) {
        let label = window.label();
        let Some(e) = CALLS.get(label) else { return };
        if e.mini == on {
            tell_mode(window);
            return;
        }
        if on {
            // Where to come back to: the window as it is, or as it was before
            // it went full screen.
            let frame = if e.fullscreen { e.frame } else { frame_of(window).or(e.frame) };
            CALLS.with(label, |e| {
                e.mini = true;
                e.fullscreen = false;
                e.frame = frame;
            });
            let _ = window.set_fullscreen(false);
            let _ = window.unmaximize();
            let _ = window.set_decorations(false);
            let _ = window.set_resizable(false);
            let _ = window.set_min_size(None::<LogicalSize<f64>>);
            let _ = window.set_size(LogicalSize::new(call_windows::TILE_SIZE.0, call_windows::TILE_SIZE.1));
            let _ = window.set_always_on_top(true);
            let app = window.app_handle();
            if let Some(area) = frame.and_then(|f| call_windows::screen_of(f, &screens(app))) {
                let (x, y) = call_windows::corner_spot(area, Corner::BottomRight, call_windows::TILE_SIZE);
                let _ = window.set_position(LogicalPosition::new(x, y));
            }
        } else {
            CALLS.with(label, |e| e.mini = false);
            // The frame it was made with: none where the page draws the
            // title bar (Linux), so GTK's does not come back.
            let _ = window.set_decorations(e.decorated());
            let _ = window.set_resizable(true);
            let _ = window.set_min_size(Some(LogicalSize::new(call_windows::MIN_SIZE.0, call_windows::MIN_SIZE.1)));
            let _ = window.set_always_on_top(e.pinned);
            let (w, h, at) = call_windows::place(e.frame, &screens(window.app_handle()));
            let _ = window.set_size(LogicalSize::new(w, h));
            match at {
                Some((x, y)) => {
                    let _ = window.set_position(LogicalPosition::new(x, y));
                }
                None => {
                    let _ = window.center();
                }
            }
        }
        tell_mode(window);
    }

    /// The system's close of a call window. Returns whether the close is held
    /// (the page decides, `call-window://close`).
    pub(super) fn on_close_requested(window: &tauri::Window) -> bool {
        let Some(e) = CALLS.get(window.label()) else { return false };
        match call_windows::close_step(e.attached, e.released) {
            call_windows::CloseStep::AskPage => {
                // The tile has no title bar; a close asked of it (Alt+F4) shows
                // the window again, so the question has room.
                if e.mini {
                    if let Some(w) = window.app_handle().get_webview_window(window.label()) {
                        set_mini(&w, false);
                    }
                }
                let _ = window.emit_to(window.label(), CLOSE_EVENT, ());
                true
            }
            call_windows::CloseStep::Close => false,
        }
    }

    /// A call window moved or was resized: its ordinary place and size kept
    /// (not the tile's, not full screen's, not maximised).
    pub(super) fn on_geometry(window: &tauri::Window) {
        let label = window.label();
        let Some(e) = CALLS.get(label) else { return };
        let fullscreen = window.is_fullscreen().unwrap_or(false);
        if e.fullscreen != fullscreen && !e.mini {
            // Left by the system's own key or menu.
            CALLS.with(label, |e| e.fullscreen = fullscreen);
            if let Some(w) = window.app_handle().get_webview_window(label) {
                tell_mode(&w);
            }
        }
        if e.mini || fullscreen || window.is_maximized().unwrap_or(false) {
            return;
        }
        let Some(w) = window.app_handle().get_webview_window(label) else { return };
        let Some(frame) = frame_of(&w) else { return };
        // A size the window cannot have is the tile's, on its way back.
        if frame.w + 1.0 < call_windows::MIN_SIZE.0 || frame.h + 1.0 < call_windows::MIN_SIZE.1 {
            return;
        }
        CALLS.with(label, |e| e.frame = Some(frame));
    }

    /// A call window is gone: what it kept is written down, and its call hung
    /// up when nobody let it go (its page never came up, the app quitting).
    pub(super) fn gone(app: &AppHandle, label: &str) {
        let Some((e, hang)) = CALLS.gone(label) else { return };
        super::keep_awake();
        if let Some(frame) = e.frame {
            keep(app, |k| k.frame = Some(frame));
        }
        if let Some((acc, sid, ending)) = hang {
            std::thread::spawn(move || {
                let args = serde_json::json!({ "acc": acc, "sid": sid }).to_string();
                let _ = crate::app::shell_request("calls", ending.method(), &args);
            });
        }
    }
}
