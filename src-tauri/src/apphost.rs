//! The app host's windows (DESIGN webxdc §3): a webxdc app, or later a
//! gateway's web app, in a window of its own, sealed off from the app and
//! from the network. `apphost_logic.rs` keeps the plain-std half.
//!
//! An app window (`app-N`) loads our own chrome page (`apphost.html`),
//! which holds the untrusted app in one cross-origin iframe and talks to it
//! by `postMessage` alone. The chrome's link to the page window that opened
//! it is two commands, and its capability (capabilities/apphost.json) has
//! nothing else:
//!
//! - `apphost_attach` (the chrome, once up): the channel the opener's
//!   messages come down from now on, with any sent before it attached;
//! - `apphost_post` (the chrome): a message to the opener, which hears it as
//!   `apphost://message` `{label, message}`; the label is the shell's.
//!
//! Both take the window's token, 128 random bits the shell puts in the
//! chrome's address alone. Tauri counts a URL of any registered scheme as
//! the app's own on Linux and macOS (`Webview::is_local_url`), so the app's
//! frame at `webxdc://<instance>.localhost` falls under the `app-*`
//! capability there; it cannot read the chrome's address (another origin,
//! no referrer), nor Tauri's invoke key, which only the top frame gets.
//!
//! No event permission: Tauri hands every event, the backend's frames
//! included, to a listener of any webview that asks for "any target".
//!
//! The page windows have the other four (default.json): `apphost_files`
//! (an xdc instance's files, kept in memory), `apphost_open`,
//! `apphost_send` and `apphost_close`; the window going is told to its
//! opener as `apphost://closed` `{label}`. `apphost_forget` and
//! `apphost_forget_all` delete apps' own storage (the webview data).
//!
//! The files are served under the `webxdc` scheme ([`serve`]), one origin
//! per instance, with the webxdc policy on every answer, and only to the
//! app window that holds that instance.
//!
//! The seal of an xdc window, beyond the policy:
//! - its own webview data directory (the app cache's `apphost/<instance>`;
//!   on macOS a data store keyed on the instance), so storage is per
//!   instance and the proxy below is that webview's alone;
//! - every request through a blackhole proxy, a listener of ours that
//!   closes each connection (Linux and Windows; macOS 11 has no per-view
//!   proxy, Tauri's needs macOS 14), and on Windows no host name resolved;
//! - WebRTC off (WebKitGTK's switch) and its constructors removed in every
//!   frame ([`apphost_logic::NO_RTC_SCRIPT`]);
//! - the navigation guard (app.rs's plugin, [`may_load`]): the chrome and
//!   the instance's origin, nothing else, and the top frame held to the
//!   chrome ([`on_page_load`]);
//! - no new windows, no downloads, every permission request refused
//!   (WebKitGTK), the chrome's own `frame-src` narrowed to the instance.

use std::borrow::Cow;
use std::sync::{LazyLock, OnceLock};

use base64::Engine as _;
use tauri::ipc::Channel;
use tauri::{AppHandle, Emitter, Manager, Webview};

use crate::apphost_logic::{self as logic, Delivery, Entry, Hosts, Inbox, Kind, Opened};

/// The seal every app webview is built with, wherever it is shown after:
/// - its webview data of its own: a directory per instance (WebKitGTK and
///   WebView2: a web context, and so a proxy, of its own too); on macOS a
///   data store keyed on the instance (macOS 14 and later; earlier ones
///   share the default store, the origin still the instance's own);
/// - the chrome's own policy: its frame may load the instance alone (xdc)
///   or an https page (web); the global one frames nothing;
/// - no new windows, no downloads, no file drops taken by the shell;
/// - an xdc app: the blackhole proxy, WebView2's arguments, and the RTC
///   constructors removed in every frame.
#[cfg(desktop)]
macro_rules! sealed {
    ($builder:expr, $app:expr, $kind:expr, $instance:expr) => {{
        let frames = logic::frame_sources($kind, $instance, cfg!(windows));
        let b = $builder
            // Dropped files stay the page's (an app's own drop zone), never
            // the shell's (files.rs takes drops on page windows alone).
            .disable_drag_drop_handler()
            .on_web_resource_request(move |_request, response| {
                let narrowed = response
                    .headers()
                    .get("Content-Security-Policy")
                    .and_then(|v| v.to_str().ok())
                    .map(|base| logic::chrome_csp(base, &frames));
                if let Some(csp) = narrowed.and_then(|c| tauri::http::HeaderValue::from_str(&c).ok()) {
                    response.headers_mut().insert("Content-Security-Policy", csp);
                }
            })
            .on_new_window(|url, _| {
                eprintln!("anotherim: an app asked for a new window ({}): refused", crate::navigation::log_origin(url.as_str()));
                tauri::webview::NewWindowResponse::Deny
            })
            .on_download(|webview, event| {
                if let tauri::webview::DownloadEvent::Requested { url, .. } = event {
                    eprintln!("anotherim: {} asked to download {}: refused", webview.label(), crate::navigation::log_origin(url.as_str()));
                }
                false
            });
        #[cfg(target_os = "macos")]
        let b = match logic::instance_bytes($instance) {
            Some(id) => b.data_store_identifier(id),
            None => b,
        };
        #[cfg(not(target_os = "macos"))]
        let b = match data_dir_for($app, $instance) {
            Some(dir) => b.data_directory(dir),
            None => b,
        };
        match $kind {
            Kind::Xdc => {
                let proxy = blackhole().ok_or("no blackhole proxy, the app is not opened")?;
                let b = b.initialization_script_for_all_frames(logic::NO_RTC_SCRIPT);
                let b = b.proxy_url(proxy.parse().map_err(|e| format!("{e}"))?);
                #[cfg(windows)]
                let b = b.additional_browser_args(&logic::webview2_args(&proxy));
                b
            }
            Kind::Web => b,
        }
    }};
}

/// The app windows there are and their instances' files.
pub(crate) static HOSTS: LazyLock<Hosts> = LazyLock::new(Hosts::new);

/// Each chrome's channel, and what waits for it.
static INBOX: LazyLock<Inbox<Channel<String>>> = LazyLock::new(Inbox::new);

/// Told to the opener: a message from its app window, `{label, message}`.
pub(crate) const MESSAGE_EVENT: &str = "apphost://message";

/// Told to the opener: its app window is gone, `{label}`.
pub(crate) const CLOSED_EVENT: &str = "apphost://closed";

#[cfg(desktop)]
const DEFAULT_SIZE: (f64, f64) = (420.0, 720.0);
#[cfg(desktop)]
const MIN_SIZE: (f64, f64) = (240.0, 240.0);
#[cfg(desktop)]
const MAX_SIZE: (f64, f64) = (4000.0, 3000.0);

/// One file the page hands over.
#[derive(serde::Deserialize)]
pub struct FileIn {
    name: String,
    #[serde(default)]
    mime: String,
    /// Base64.
    data: String,
}

/// The files of an xdc instance, for its window to load. Several calls add
/// up; bounded (64 MiB an instance).
#[tauri::command]
pub async fn apphost_files(webview: Webview, instance: String, files: Vec<FileIn>) -> Result<(), String> {
    page_only(&webview)?;
    let decoded = tauri::async_runtime::spawn_blocking(move || {
        let mut out = Vec::with_capacity(files.len());
        let mut total = 0usize;
        for f in files {
            // Refused before decoding what could not fit anyway.
            total += f.data.len() / 4 * 3;
            if total > logic::MAX_INSTANCE_BYTES + 4 {
                return Err("the app's files are too large".to_owned());
            }
            let bytes = base64::engine::general_purpose::STANDARD.decode(f.data.as_bytes()).map_err(|e| format!("{}: {e}", f.name))?;
            out.push((f.name, f.mime, bytes));
        }
        Ok(out)
    })
    .await
    .map_err(|e| e.to_string())??;
    HOSTS.put_files(&instance, decoded)
}

/// Only a page window (`main`, `main-N`) feeds and opens apps; the
/// capability says so too.
fn page_only(webview: &Webview) -> Result<(), String> {
    if crate::page_windows::is_page(webview.label()) { Ok(()) } else { Err("not a page window".to_owned()) }
}

/// Open the app window of `instance`, or bring up the one open. Answers
/// its label. Kind `xdc`: its files must have been handed over, an
/// `index.html` among them; kind `web`: `url` is the https page.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn apphost_open(
    app: AppHandle,
    webview: Webview,
    instance: String,
    kind: String,
    title: String,
    url: Option<String>,
    width: Option<f64>,
    height: Option<f64>,
    attach: Option<Rect>,
    log: Option<bool>,
) -> Result<String, String> {
    page_only(&webview)?;
    let kind = Kind::parse(&kind).ok_or("kind is xdc or web")?;
    if !logic::valid_instance(&instance) {
        return Err("bad instance".to_owned());
    }
    #[cfg(mobile)]
    {
        let _ = (app, kind, title, url, width, height, attach, log);
        Err("apps open in their own activity here".to_owned())
    }
    #[cfg(desktop)]
    {
        if attach.is_some() && !ATTACHED_SUPPORTED {
            return Err("attached unsupported".to_owned());
        }
        let attach = attach.map(Rect::checked).transpose()?;
        let frame = match kind {
            Kind::Xdc => {
                if HOSTS.file(&instance, "index.html").is_none() {
                    return Err("the app has no index.html".to_owned());
                }
                logic::frame_url(&instance, cfg!(windows))
            }
            Kind::Web => match url {
                Some(u) if logic::web_url_ok(&u) => u,
                _ => return Err("a web app's address is https".to_owned()),
            },
        };
        let label = match HOSTS.open(&instance) {
            // Another page window's: it is brought to the front where it is,
            // and this one, which could neither place nor hear it, told so.
            Opened::Existing(label) if HOSTS.entry(&label).is_some_and(|e| e.opener != webview.label()) => {
                let at = HOSTS.entry(&label).map(|e| if e.attached { e.opener } else { label });
                if let Some(w) = at.and_then(|l| app.get_webview_window(&l)) {
                    present(&app, &w);
                }
                return Err("open from another window".to_owned());
            }
            Opened::Existing(label) => {
                if let Some(w) = app.get_webview_window(&label).filter(|_| !is_attached(&label)) {
                    present(&app, &w);
                }
                return Ok(label);
            }
            Opened::New(label) => label,
        };
        // Known before the window is made: its first requests (the
        // navigation guard, the scheme) come while `build` runs.
        // The chrome's token: 128 random bits, in its address alone.
        let token = format!("{:032x}", rand::random::<u128>());
        let opener = webview.label().to_owned();
        HOSTS.made(&label, Entry { instance: instance.clone(), kind, opener: opener.clone(), token: token.clone(), attached: attach.is_some(), title: title.clone() });
        // Its console and network for the log (Enable logging on): watched from its first load.
        if log == Some(true) {
            crate::apphost_log::start(&label, &opener, &title);
        }
        #[cfg(test)]
        if let Some(meanwhile) = MEANWHILE.lock().unwrap().take() {
            meanwhile(&app, &opener);
        }
        let made = make_window(&app, &label, kind, &instance, &frame, &token, &title, width, height, attach.map(|r| (opener.as_str(), r)));
        // The page went or loaded anew meanwhile and took "its apps" along,
        // this one before it had a window to close: nobody's now.
        let made = made.and_then(|()| HOSTS.entry(&label).map(|_| ()).ok_or_else(|| "the page is gone".to_owned()));
        match made {
            Ok(()) => Ok(label),
            Err(e) => {
                if let Some(w) = app.get_webview_window(&label) {
                    leave(&w);
                    let _ = w.destroy();
                }
                HOSTS.remove(&label);
                INBOX.forget(&label);
                Err(e)
            }
        }
    }
}

/// What the seal's test does while a window is being made.
#[cfg(test)]
pub(crate) static MEANWHILE: std::sync::Mutex<Option<fn(&AppHandle, &str)>> = std::sync::Mutex::new(None);

/// Whether app window `label`'s app lies over its opener's page.
fn is_attached(label: &str) -> bool {
    HOSTS.entry(label).is_some_and(|e| e.attached)
}

/// The app's window, shown in front of its opener, or (`attach`) kept hidden
/// with its webview laid over the opener's page (`dock`). The webview is the
/// window's own either way: the same seal, label, token and data.
#[cfg(desktop)]
#[allow(clippy::too_many_arguments)]
fn make_window(
    app: &AppHandle,
    label: &str,
    kind: Kind,
    instance: &str,
    frame: &str,
    token: &str,
    title: &str,
    width: Option<f64>,
    height: Option<f64>,
    attach: Option<(&str, Rect)>,
) -> Result<(), String> {
    let title: String = title.trim().chars().filter(|c| !c.is_control()).take(200).collect();
    let title = if title.is_empty() { "App".to_owned() } else { title };
    let fit = |v: Option<f64>, d: f64, lo: f64, hi: f64| v.filter(|v| v.is_finite()).map(|v| v.clamp(lo, hi)).unwrap_or(d);
    let (w, h) = (fit(width, DEFAULT_SIZE.0, MIN_SIZE.0, MAX_SIZE.0), fit(height, DEFAULT_SIZE.1, MIN_SIZE.1, MAX_SIZE.1));
    // Over the pane the header is the page's.
    let path = format!("{}{}", logic::chrome_path(kind, label, frame, token), if attach.is_some() { "&header=0" } else { "" });
    let builder = tauri::WebviewWindowBuilder::new(app, label, tauri::WebviewUrl::App(path.into()))
        .title(title)
        .inner_size(w, h)
        .min_inner_size(MIN_SIZE.0, MIN_SIZE.1)
        .resizable(true);
    // One header, the app's own, as the main window's (window_frame.rs).
    let builder = crate::window_frame::dress_app(app, builder);
    let app_ = app.clone();
    let builder = sealed!(builder, app, kind, instance).on_page_load(move |w, payload| on_page_load(&app_, w.label(), payload.url().as_str()));
    let window = builder.build().map_err(|e| e.to_string())?;
    crate::apphost_log::watch(app, window.as_ref(), kind);
    crate::screen_protect::dress(&window);
    #[cfg(all(unix, not(target_os = "macos"), not(target_os = "android")))]
    {
        seal_webkit(window.as_ref(), kind);
        crate::app::no_native_menu(&window, false);
        crate::app::own_file_chooser(&window);
    }
    crate::window_frame::app_made(&window);
    if let Some((opener, rect)) = attach {
        return dock(app, &window, opener, rect);
    }
    crate::window_frame::app_show(&window, true);
    // In front of the page window whose Open asked for it.
    present(app, &window);
    Ok(())
}

/// The data directory of an instance's webview now: the generation the
/// instance is at, any older one swept (WebKit may write a forgotten one
/// back; it keeps storage in memory).
#[cfg(all(desktop, not(target_os = "macos")))]
fn data_dir_for(app: &AppHandle, instance: &str) -> Option<std::path::PathBuf> {
    let root = data_root(app)?;
    let generation = generation(&root, instance);
    let _ = sweep(&root, instance, Some(generation));
    Some(root.join(logic::data_dir_name(instance, generation)))
}


/// Where an attached app sits over its opener's page: the page's viewport
/// pixels (`getBoundingClientRect`), which are the window's logical pixels
/// (the app zooms its interface with CSS, not the webview).
#[derive(serde::Deserialize, Clone, Copy, Debug)]
pub struct Rect {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
}

impl Rect {
    fn checked(self) -> Result<Rect, String> {
        let ok = [self.x, self.y, self.width, self.height].iter().all(|v| v.is_finite() && (-1.0e5..=1.0e5).contains(v));
        if ok && self.width >= 0.0 && self.height >= 0.0 { Ok(self) } else { Err("bad rectangle".to_owned()) }
    }

    /// Large enough to draw anything in.
    #[cfg(all(unix, not(target_os = "macos"), not(target_os = "android")))]
    fn shows(self) -> bool {
        self.width >= 1.0 && self.height >= 1.0
    }
}

/// Whether an app can be attached here: on Linux, where the app window's
/// webview moves into an overlay over the opener's page ([`dock`]). Not on
/// Windows and macOS: Tauri lays a webview over another only with its
/// `unstable` child webviews, which change how every window holds its own.
#[cfg(desktop)]
const ATTACHED_SUPPORTED: bool = cfg!(all(unix, not(target_os = "macos"), not(target_os = "android")));

/// Whether an app opens over its opener's page here (`ATTACHED_SUPPORTED`):
/// where not, the page opens its window at once and offers no docking.
#[tauri::command]
pub fn apphost_docks() -> bool {
    #[cfg(desktop)]
    {
        ATTACHED_SUPPORTED
    }
    #[cfg(mobile)]
    {
        false
    }
}

/// An app's webview by label, wherever it is shown, for the seal's test.
#[cfg(test)]
pub(crate) fn find_webview(app: &AppHandle, label: &str) -> Option<tauri::Webview> {
    app.get_webview_window(label).map(|w| w.as_ref().clone())
}

#[cfg(all(desktop, not(all(unix, not(target_os = "macos"), not(target_os = "android")))))]
use elsewhere::{dock, leave, place, undock};
#[cfg(all(unix, not(target_os = "macos"), not(target_os = "android")))]
use overlay::{dock, leave, place, undock};

/// No app over a page here (`ATTACHED_SUPPORTED`).
#[cfg(all(desktop, not(all(unix, not(target_os = "macos"), not(target_os = "android")))))]
mod elsewhere {
    use super::{AppHandle, Rect};
    use tauri::WebviewWindow;

    pub(super) fn dock(_: &AppHandle, _: &WebviewWindow, _: &str, _: Rect) -> Result<(), String> {
        Err("attached unsupported".to_owned())
    }
    pub(super) fn undock(_: &WebviewWindow, _: bool) -> Result<(), String> {
        Err("attached unsupported".to_owned())
    }
    pub(super) fn place(_: &WebviewWindow, _: Rect, _: bool) {}
    pub(super) fn leave(_: &WebviewWindow) {}
}

/// An app over its opener's page (Linux): the app window stays hidden and
/// its WebKitWebView moves, as it is, into a GtkOverlay over the page's own,
/// and back. The app is neither loaded again nor told: moving a view
/// between windows is what a browser does with a tab. The page's view goes
/// into the overlay, one per page window, with the first app.
#[cfg(all(unix, not(target_os = "macos"), not(target_os = "android")))]
pub(crate) mod overlay {
    use std::collections::{BTreeMap, BTreeSet};
    use std::sync::{Mutex, MutexGuard};

    use gtk::prelude::*;
    use tauri::{AppHandle, Manager, WebviewWindow};

    use super::Rect;

    /// Where each app goes in its overlay, by label.
    static PLACES: Mutex<BTreeMap<String, Rect>> = Mutex::new(BTreeMap::new());
    /// The apps that had the keyboard's focus as they were hidden: they get
    /// it back as they are shown, unless the page was pressed or typed into
    /// meanwhile (`over_page`): the person is there then, not in the app.
    static FOCUSED: Mutex<BTreeSet<String>> = Mutex::new(BTreeSet::new());

    fn held<T>(m: &'static Mutex<T>) -> MutexGuard<'static, T> {
        m.lock().unwrap_or_else(|p| p.into_inner())
    }

    /// `f` on the window's webview, on the main thread; its answer waited for.
    fn on_view<T: Send + 'static>(window: &WebviewWindow, f: impl FnOnce(gtk::Widget) -> T + Send + 'static) -> Result<T, String> {
        let (tx, rx) = std::sync::mpsc::channel();
        window
            .with_webview(move |wv| {
                let _ = tx.send(f(wv.inner().upcast()));
            })
            .map_err(|e| e.to_string())?;
        rx.recv_timeout(std::time::Duration::from_secs(10)).map_err(|_| "the app's webview was not reached".to_owned())
    }

    /// Lay the app of `window` over `opener`'s page.
    pub(crate) fn dock(app: &AppHandle, window: &WebviewWindow, opener: &str, rect: Rect) -> Result<(), String> {
        let page = app.get_webview_window(opener).ok_or("the opener's window is gone")?;
        let label = window.label().to_owned();
        on_view(window, move |view| {
            let overlay = page.default_vbox().ok().and_then(|b| over_page(&b)).ok_or("the page has no view to lie over")?;
            if let Some(from) = view.parent().and_then(|p| p.downcast::<gtk::Container>().ok()) {
                from.remove(&view);
            }
            held(&PLACES).insert(label.clone(), rect);
            view.set_widget_name(&label);
            overlay.add_overlay(&view);
            // The keyboard stays with the page until the person presses into
            // the app: what is being typed there must not reach it.
            view.set_visible(rect.shows());
            Ok::<(), String>(())
        })??;
        window.hide().map_err(|e| e.to_string())
    }

    /// The app of `window` back in it, `front`: with the keyboard; the window is shown by the caller.
    pub(crate) fn undock(window: &WebviewWindow, front: bool) -> Result<(), String> {
        let w = window.clone();
        on_view(window, move |view| {
            let own = w.default_vbox().map_err(|e| e.to_string())?;
            take_out(w.label(), &view);
            own.pack_start(&view, true, true, 0);
            view.show();
            if front {
                view.grab_focus();
            }
            Ok(())
        })?
    }

    /// Before the app's window goes: its view out of the page, the keyboard back to the page.
    pub(crate) fn leave(window: &WebviewWindow) {
        let label = window.label().to_owned();
        let _ = window.with_webview(move |wv| take_out(&label, &wv.inner().upcast()));
    }

    fn take_out(label: &str, view: &gtk::Widget) {
        held(&PLACES).remove(label);
        held(&FOCUSED).remove(label);
        if let Some(overlay) = view.parent().and_then(|p| p.downcast::<gtk::Overlay>().ok()) {
            let focused = view.is_focus();
            overlay.remove(view);
            if focused {
                focus_page(&overlay);
            }
        }
    }

    /// The same for a finger, which the page's own handler takes (window_frame.rs `on_touch`).
    pub(crate) fn page_used() {
        held(&FOCUSED).clear();
    }

    /// The page was pressed or typed into: no app takes the keyboard from it.
    fn used() -> gtk::glib::Propagation {
        page_used();
        gtk::glib::Propagation::Proceed
    }

    fn focus_page(overlay: &gtk::Overlay) {
        if let Some(page) = overlay.child() {
            page.grab_focus();
        }
    }

    /// Moved, resized, hidden or shown. A hidden one does not keep the
    /// keyboard: what the page shows over it is answered there.
    pub(crate) fn place(window: &WebviewWindow, rect: Rect, visible: bool) {
        let label = window.label().to_owned();
        let done = window.with_webview(move |wv| {
            let view: gtk::Widget = wv.inner().upcast();
            let Some(overlay) = view.parent().and_then(|p| p.downcast::<gtk::Overlay>().ok()) else { return };
            held(&PLACES).insert(label.clone(), rect);
            let show = visible && rect.shows();
            if !show && view.is_focus() {
                held(&FOCUSED).insert(label.clone());
                focus_page(&overlay);
            }
            view.set_visible(show);
            if show && held(&FOCUSED).remove(&label) {
                view.grab_focus();
            }
            view.queue_resize();
        });
        if let Err(err) = done {
            eprintln!("anotherim: an app was not placed over its page: {err}");
        }
    }

    /// The overlay in a page window's box, the page's view under it: the one
    /// there is, or one made now and the view moved into it.
    fn over_page(vbox: &gtk::Box) -> Option<gtk::Overlay> {
        let children = vbox.children();
        if let Some(o) = children.iter().find_map(|w| w.clone().downcast::<gtk::Overlay>().ok()) {
            return Some(o);
        }
        let page = children.into_iter().find(|w| w.is::<webkit2gtk::WebView>())?;
        let overlay = gtk::Overlay::new();
        // Each app exactly where the page said, not at its preferred size.
        overlay.connect_get_child_position(|_, child| {
            let r = *held(&PLACES).get(child.widget_name().as_str())?;
            Some(gtk::Rectangle::new(r.x.round() as i32, r.y.round() as i32, r.width.round().max(1.0) as i32, r.height.round().max(1.0) as i32))
        });
        page.connect_key_press_event(|_, _| used());
        page.connect_button_press_event(|_, _| used());
        let focused = page.is_focus();
        vbox.remove(&page);
        overlay.add(&page);
        vbox.pack_start(&overlay, true, true, 0);
        overlay.show();
        page.show();
        if focused {
            page.grab_focus();
        }
        Some(overlay)
    }
}

/// Move, resize, hide or show an attached app (its opener alone): the page
/// calls it as its layout changes, and hides the app while an overlay of
/// its own (a dialog, a menu, the media viewer) would be under it.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn apphost_place(app: AppHandle, webview: Webview, label: String, x: f64, y: f64, width: f64, height: f64, visible: bool) -> Result<(), String> {
    page_only(&webview)?;
    let entry = HOSTS.entry(&label).filter(|e| e.opener == webview.label()).ok_or("not this window's app")?;
    if !entry.attached {
        return Err("not an attached app".to_owned());
    }
    let rect = Rect { x, y, width, height }.checked()?;
    #[cfg(desktop)]
    {
        place(&app.get_webview_window(&label).ok_or("the app is gone")?, rect, visible);
        Ok(())
    }
    #[cfg(mobile)]
    {
        let _ = (app, rect, visible);
        Err("attached unsupported".to_owned())
    }
}

/// An attached app to a window of its own; the app goes on as it is. In
/// front and with the keyboard, as the button asks, or (`front` false, its
/// column wanted for something else) without taking either from the page.
#[tauri::command]
pub async fn apphost_detach(app: AppHandle, webview: Webview, label: String, front: Option<bool>) -> Result<(), String> {
    move_app(app, webview, label, None, front.unwrap_or(true)).await
}

/// A detached app back over its opener's page, at `attach`; its window hidden.
#[tauri::command]
pub async fn apphost_reattach(app: AppHandle, webview: Webview, label: String, attach: Rect) -> Result<(), String> {
    move_app(app, webview, label, Some(attach), true).await
}

async fn move_app(app: AppHandle, webview: Webview, label: String, attach: Option<Rect>, front: bool) -> Result<(), String> {
    page_only(&webview)?;
    let entry = HOSTS.entry(&label).filter(|e| e.opener == webview.label()).ok_or("not this window's app")?;
    if entry.attached == attach.is_some() {
        return Err(if entry.attached { "already attached" } else { "already in a window" }.to_owned());
    }
    #[cfg(mobile)]
    {
        let _ = (app, front);
        Err("attached unsupported".to_owned())
    }
    #[cfg(desktop)]
    {
        let attach = attach.map(Rect::checked).transpose()?;
        let window = app.get_webview_window(&label).ok_or("the app is gone")?;
        match attach {
            Some(rect) => dock(&app, &window, &entry.opener, rect)?,
            None => {
                undock(&window, front)?;
                crate::window_frame::app_show(&window, front);
            }
        }
        HOSTS.set_attached(&label, attach.is_some());
        if attach.is_none() && front {
            present(&app, &window);
        }
        Ok(())
    }
}

/// Where the app windows' webview data directories are: the cache's
/// `apphost/`, one directory per instance (not macOS, whose are data
/// stores keyed on the instance).
#[cfg_attr(target_os = "macos", allow(dead_code))]
pub(crate) fn data_root(app: &AppHandle) -> Option<std::path::PathBuf> {
    crate::profile::cache_dir().or_else(|| app.path().app_cache_dir().ok()).map(|b| b.join("apphost"))
}

/// Instances whose data goes as soon as their window does
/// ([`apphost_forget_all`] with the window still open).
static FORGET_ON_CLOSE: std::sync::Mutex<Vec<String>> = std::sync::Mutex::new(Vec::new());

/// An app's own storage (its localStorage, IndexedDB, cache) deleted: the
/// page forgets an app (its message deleted). Refused while its window is
/// open.
#[tauri::command]
pub async fn apphost_forget(app: AppHandle, webview: Webview, instance: String) -> Result<(), String> {
    page_only(&webview)?;
    if !logic::valid_instance(&instance) {
        return Err("bad instance".to_owned());
    }
    if HOSTS.is_open(&instance) {
        return Err("the app is open".to_owned());
    }
    forget_data(&app, &instance).await
}

/// Every app's storage deleted (Start over): the app windows close, and
/// each one's data goes as its window does.
#[tauri::command]
pub async fn apphost_forget_all(app: AppHandle, webview: Webview) -> Result<(), String> {
    page_only(&webview)?;
    for label in HOSTS.labels() {
        if let Some(e) = HOSTS.entry(&label) {
            FORGET_ON_CLOSE.lock().unwrap_or_else(|p| p.into_inner()).push(e.instance);
        }
        close(&app, &label);
    }
    #[cfg(not(target_os = "macos"))]
    {
        let Some(root) = data_root(&app) else { return Ok(()) };
        let Ok(dir) = std::fs::read_dir(&root) else { return Ok(()) };
        let mut instances: Vec<String> = dir.flatten().filter_map(|e| logic::data_entry(&e.file_name().to_string_lossy()).map(|(i, _)| i)).collect();
        instances.sort();
        instances.dedup();
        // One that cannot go (WebView2 still letting go of it) keeps none of the others.
        let mut failed = Ok(());
        for instance in instances.iter().filter(|i| !HOSTS.is_open(i)) {
            if let Err(e) = forget_data(&app, instance).await {
                failed = Err(e);
            }
        }
        failed
    }
    #[cfg(target_os = "macos")]
    {
        // Every data store the app made is an app window's (the page
        // windows use the default one).
        let ids = app.fetch_data_store_identifiers().await.map_err(|e| e.to_string())?;
        let mut failed = Ok(());
        for id in ids {
            let hex: String = id.iter().map(|b| format!("{b:02x}")).collect();
            if !HOSTS.is_open(&hex) {
                if let Err(e) = app.remove_data_store(id).await {
                    failed = Err(e.to_string());
                }
            }
        }
        failed
    }
}

/// The generation of an instance's data directory (`<instance>.gen`, 0
/// when there is none).
#[cfg(not(target_os = "macos"))]
fn generation(root: &std::path::Path, instance: &str) -> u64 {
    std::fs::read_to_string(root.join(format!("{instance}.gen"))).ok().and_then(|t| t.trim().parse().ok()).unwrap_or(0)
}

/// Every data directory of `instance` but `keep`'s generation deleted.
#[cfg(not(target_os = "macos"))]
fn sweep(root: &std::path::Path, instance: &str, keep: Option<u64>) -> Result<(), String> {
    let Ok(dir) = std::fs::read_dir(root) else { return Ok(()) };
    for e in dir.flatten() {
        let name = e.file_name().to_string_lossy().into_owned();
        if let Some((i, Some(g))) = logic::data_entry(&name) {
            if i == instance && Some(g) != keep {
                std::fs::remove_dir_all(e.path()).map_err(|err| format!("{name}: {err}"))?;
            }
        }
    }
    Ok(())
}

/// One instance's data deleted. WebKitGTK keeps a data directory's storage
/// in memory for the life of the process (seen in `make apphost-seal`: a
/// directory deleted, then opened again, read the old values), so the
/// instance's next window gets a directory of a new generation, and every
/// earlier one is deleted now and again at that open.
async fn forget_data(app: &AppHandle, instance: &str) -> Result<(), String> {
    #[cfg(not(target_os = "macos"))]
    {
        let Some(root) = data_root(app) else { return Ok(()) };
        let next = generation(&root, instance) + 1;
        std::fs::create_dir_all(&root).map_err(|e| e.to_string())?;
        std::fs::write(root.join(format!("{instance}.gen")), next.to_string()).map_err(|e| e.to_string())?;
        sweep(&root, instance, None)
    }
    #[cfg(target_os = "macos")]
    {
        // macOS 14 and later; an earlier one has no store of the app's own.
        let Some(id) = logic::instance_bytes(instance) else { return Ok(()) };
        let known = app.fetch_data_store_identifiers().await.unwrap_or_default();
        if known.contains(&id) {
            app.remove_data_store(id).await.map_err(|e| e.to_string())?;
        }
        Ok(())
    }
}

/// The blackhole proxy's address: a listener on the loopback that closes
/// every connection it is handed (as Delta Chat's), started once. None
/// when no port could be had, and then no xdc app opens.
fn blackhole() -> Option<String> {
    static PROXY: OnceLock<Option<String>> = OnceLock::new();
    PROXY
        .get_or_init(|| {
            let listener = std::net::TcpListener::bind(("127.0.0.1", 0)).ok()?;
            let port = listener.local_addr().ok()?.port();
            std::thread::Builder::new()
                .name("apphost-blackhole".into())
                .spawn(move || {
                    for conn in listener.incoming() {
                        if let Ok(c) = conn {
                            BLACKHOLED.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                            // The seal's test notes what was asked of it.
                            #[cfg(test)]
                            {
                                use std::io::Read;
                                let _ = c.set_read_timeout(Some(std::time::Duration::from_millis(300)));
                                let mut buf = [0u8; 256];
                                let n = (&c).read(&mut buf).unwrap_or(0);
                                BLACKHOLE_ASKED.lock().unwrap().push(String::from_utf8_lossy(&buf[..n]).lines().next().unwrap_or("").to_owned());
                            }
                            let _ = c.shutdown(std::net::Shutdown::Both);
                        }
                    }
                })
                .ok()?;
            Some(format!("http://127.0.0.1:{port}"))
        })
        .clone()
}

/// What each connection to the blackhole asked first, for the seal's test.
#[cfg(test)]
pub(crate) static BLACKHOLE_ASKED: std::sync::Mutex<Vec<String>> = std::sync::Mutex::new(Vec::new());

/// Connections the blackhole closed, for the seal's test.
pub(crate) static BLACKHOLED: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);

/// WebKitGTK's own switches for an app window: no WebRTC, no capture, no
/// windows opened by script, no hyperlink pings; and every permission
/// request (camera, microphone, location, notifications, clipboard,
/// storage access, ...) refused.
#[cfg(all(unix, not(target_os = "macos"), not(target_os = "android")))]
fn seal_webkit(window: &tauri::Webview, kind: Kind) {
    let label = window.label().to_owned();
    let done = window.with_webview(move |wv| {
        use webkit2gtk::{PermissionRequestExt, SettingsExt, WebViewExt};
        let view = wv.inner();
        if let Some(settings) = WebViewExt::settings(&view) {
            settings.set_enable_webrtc(false);
            settings.set_enable_media_stream(false);
            settings.set_javascript_can_open_windows_automatically(false);
            settings.set_allow_file_access_from_file_urls(false);
            settings.set_allow_universal_access_from_file_urls(false);
            settings.set_enable_dns_prefetching(false);
            if kind == Kind::Xdc {
                settings.set_enable_encrypted_media(false);
            }
        }
        // The seal test's https pages (tools/apphost-web-server.py) are on
        // 127.0.0.1 under a certificate of the run's own: trusted for that
        // host in a test build alone, never in a release.
        #[cfg(test)]
        if kind == Kind::Web {
            use webkit2gtk::WebContextExt;
            if let Some(pem) = std::env::var_os("APPHOST_TEST_TLS_CERT") {
                match (webkit2gtk::gio::TlsCertificate::from_file(std::path::Path::new(&pem)), WebViewExt::context(&view)) {
                    (Ok(cert), Some(ctx)) => ctx.allow_tls_certificate_for_host(&cert, "127.0.0.1"),
                    (Err(e), _) => eprintln!("apphost_web: the test certificate was not read: {e}"),
                    _ => eprintln!("apphost_web: no web context to trust the test certificate in"),
                }
            }
        }
        let label = label.clone();
        view.connect_permission_request(move |_, request| {
            eprintln!("anotherim: {label} asked for a permission: refused");
            #[cfg(test)]
            PERMISSIONS_REFUSED.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            request.deny();
            true
        });
    });
    if let Err(err) = done {
        eprintln!("anotherim: an app window's WebKit switches stay as they are, the webview was not reached: {err}");
    }
}

/// Permission requests refused, for the seal's test.
#[cfg(all(test, unix, not(target_os = "macos"), not(target_os = "android")))]
pub(crate) static PERMISSIONS_REFUSED: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);

/// The top frame loading anything but the chrome (an app that got its own
/// origin into the top frame, past the iframe's sandbox): the window
/// closes. The engines' navigation hooks do not say which frame navigates,
/// so [`may_load`] lets the instance's origin through for both.
#[cfg(desktop)]
fn on_page_load(app: &AppHandle, label: &str, url: &str) {
    if !logic::is_chrome(url) && url != "about:blank" {
        eprintln!("anotherim: {label} left its chrome for {}: closed", crate::navigation::log_origin(url));
        #[cfg(test)]
        TOP_LEFT.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        if let Some(w) = app.get_webview_window(label) {
            leave(&w);
            let _ = w.destroy();
        }
    }
}

/// Top frames that left the chrome, for the seal's test.
#[cfg(test)]
pub(crate) static TOP_LEFT: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);

/// Navigations an app window was asked about, and the answer, for the
/// seal's test (which frames the engine asks about at all).
#[cfg(test)]
pub(crate) static ASKED: std::sync::Mutex<Vec<(String, bool)>> = std::sync::Mutex::new(Vec::new());

/// Whether app window `label` may load `uri` (app.rs's navigation plugin).
pub(crate) fn may_load(label: &str, uri: &str) -> bool {
    let ok = HOSTS.entry(label).is_some_and(|e| logic::may_load(uri, e.kind, &e.instance));
    #[cfg(test)]
    ASKED.lock().unwrap().push((uri.to_owned(), ok));
    ok
}

/// A message from the opener to its app window's chrome.
#[tauri::command]
pub async fn apphost_send(webview: Webview, label: String, message: String) -> Result<(), String> {
    page_only(&webview)?;
    let entry = HOSTS.entry(&label).ok_or("no such app window")?;
    if entry.opener != webview.label() {
        return Err("not this window's app".to_owned());
    }
    if message.len() > logic::MAX_SEND_BYTES {
        return Err("message too large".to_owned());
    }
    match INBOX.send(&label, message.clone()) {
        Delivery::Now(channel) => channel.send(message).map_err(|e| e.to_string()),
        Delivery::Queued => Ok(()),
        Delivery::Full => Err("the app window is not listening".to_owned()),
    }
}

/// Bring this window's app window to the front (Open pressed again on an
/// app that runs): shown, unminimised and given the focus, on Wayland with
/// a token on the press that asked ([`present`]). An attached app is over
/// its pane already: nothing to do.
#[tauri::command]
pub async fn apphost_focus(app: AppHandle, webview: Webview, label: String) -> Result<(), String> {
    page_only(&webview)?;
    let entry = HOSTS.entry(&label).ok_or("no such app window")?;
    if entry.opener != webview.label() {
        return Err("not this window's app".to_owned());
    }
    #[cfg(desktop)]
    if let Some(w) = app.get_webview_window(&label).filter(|_| !entry.attached) {
        present(&app, &w);
    }
    #[cfg(mobile)]
    let _ = app;
    Ok(())
}

/// An app window to the front, as the press on Open that asked for it
/// would have it: on Wayland a window takes the focus only with an
/// xdg-activation token, which GTK gives for the last input (that press)
/// on the main thread; without one GNOME maps a new window under the page
/// window that has the focus, and Open looks as if it did nothing.
#[cfg(desktop)]
fn present(app: &AppHandle, window: &tauri::WebviewWindow) {
    #[cfg(test)]
    PRESENTED.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
    let w = window.clone();
    let ran = app.run_on_main_thread(move || {
        let token = crate::activation::launch_token();
        crate::app::bring_up_with(&w, token);
    });
    if ran.is_err() {
        crate::app::bring_up(window);
    }
}

/// App windows brought to the front, for the seal's test.
#[cfg(test)]
pub(crate) static PRESENTED: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);

/// Close an app window: the opener's own alone.
#[tauri::command]
pub async fn apphost_close(app: AppHandle, webview: Webview, label: String) -> Result<(), String> {
    page_only(&webview)?;
    if !logic::is_app_label(&label) {
        return Err("not an app window".to_owned());
    }
    if !HOSTS.may_close(&label, webview.label()) {
        return Err("not this window's app".to_owned());
    }
    close(&app, &label);
    Ok(())
}

/// The chrome attaching its channel (each load of it): what the opener sent
/// meanwhile comes down first.
#[tauri::command]
pub async fn apphost_attach(webview: Webview, token: String, events: Channel<String>) -> Result<(), String> {
    let label = webview.label().to_owned();
    // The token in the chrome's address: the app's frame, which may reach
    // this window's capability (`webxdc:` is a registered scheme, a local
    // URL to Tauri on Linux and macOS), cannot read it.
    if !HOSTS.token_ok(&label, &token) {
        return Err("not this app window's chrome".to_owned());
    }
    for m in INBOX.attach(&label, events.clone()) {
        events.send(m).map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// A message from an app window's chrome to its opener.
#[tauri::command]
pub async fn apphost_post(app: AppHandle, webview: Webview, token: String, message: String) -> Result<(), String> {
    let label = webview.label().to_owned();
    if !HOSTS.token_ok(&label, &token) {
        return Err("not this app window's chrome".to_owned());
    }
    let entry = HOSTS.entry(&label).ok_or("not an app window")?;
    if message.len() > logic::MAX_POST_BYTES {
        return Err("message too large".to_owned());
    }
    app.emit_to(tauri::EventTarget::webview_window(entry.opener), MESSAGE_EVENT, serde_json::json!({ "label": label, "message": message }))
        .map_err(|e| e.to_string())
}

/// What an app window's own header does with its window, as the main
/// window's does with its own (window_frame.rs): `status` (the title bar the
/// page draws, maximised, full screen), `desktop` (the buttons' order, the
/// double click), `minimize`, `maximize` (or back), `drag`, `touch-drag`, and
/// `resize:<direction>`. The chrome alone, by its token: one command rather
/// than the core's window permissions, which take no token and which the
/// app's frame would come under (`apphost_attach`). Closing is the opener's.
#[tauri::command]
pub async fn apphost_window(app: AppHandle, webview: Webview, token: String, act: String) -> Result<serde_json::Value, String> {
    let label = webview.label().to_owned();
    if !HOSTS.token_ok(&label, &token) {
        return Err("not this app window's chrome".to_owned());
    }
    if HOSTS.entry(&label).is_none_or(|e| e.attached) {
        return Err("not in a window of its own".to_owned());
    }
    #[cfg(mobile)]
    {
        let _ = (app, act);
        Err("no window of its own here".to_owned())
    }
    #[cfg(desktop)]
    {
        let w = app.get_webview_window(&label).ok_or("the app is gone")?;
        let done = match act.as_str() {
            "status" => {
                let frame = app.try_state::<crate::window_frame::WindowFrame>().ok_or("no frame")?;
                return Ok(serde_json::json!({
                    "frame": crate::window_frame::status_of(&w, &frame),
                    "maximized": w.is_maximized().unwrap_or(false),
                    "fullscreen": w.is_fullscreen().unwrap_or(false),
                }));
            }
            "desktop" => return serde_json::to_value(crate::window_frame::window_frame_desktop()).map_err(|e| e.to_string()),
            "minimize" => w.minimize(),
            "maximize" if w.is_maximized().unwrap_or(false) => w.unmaximize(),
            "maximize" => w.maximize(),
            "drag" => w.start_dragging(),
            "touch-drag" => {
                crate::window_frame::window_touch_move(w);
                Ok(())
            }
            _ => {
                let direction = act.strip_prefix("resize:").and_then(|d| serde_json::from_value(d.into()).ok()).ok_or("no such act")?;
                w.as_ref().window().start_resize_dragging(direction)
            }
        };
        done.map(|()| serde_json::Value::Null).map_err(|e| e.to_string())
    }
}

/// An app window is gone: forgotten with its files, and its opener told.
pub(crate) fn gone(app: &AppHandle, label: &str) {
    INBOX.forget(label);
    crate::apphost_log::end(app, label);
    if let Some(entry) = HOSTS.remove(label) {
        let forget = {
            let mut f = FORGET_ON_CLOSE.lock().unwrap_or_else(|p| p.into_inner());
            let had = f.contains(&entry.instance) && !HOSTS.is_open(&entry.instance);
            f.retain(|i| *i != entry.instance);
            had
        };
        if forget {
            let (app, instance) = (app.clone(), entry.instance.clone());
            // Now, and again once the engine has let go of the window's data
            // (WebKitGTK writes it back as the closed view's context goes).
            tauri::async_runtime::spawn(async move {
                if let Err(e) = forget_data(&app, &instance).await {
                    eprintln!("anotherim: an app's data was not deleted: {e}");
                }
                #[cfg(not(target_os = "macos"))]
                std::thread::spawn(move || {
                    for wait in [1, 3] {
                        std::thread::sleep(std::time::Duration::from_secs(wait));
                        if let Some(root) = data_root(&app) {
                            let keep = HOSTS.is_open(&instance).then(|| generation(&root, &instance));
                            if let Err(e) = sweep(&root, &instance, keep) {
                                eprintln!("anotherim: an app's data was not deleted: {e}");
                            }
                        }
                    }
                });
            });
        }
        let _ = app.emit_to(tauri::EventTarget::webview_window(entry.opener), CLOSED_EVENT, serde_json::json!({ "label": label }));
    }
}

/// A page window is gone, or its page loads anew: the apps it opened go with it.
pub(crate) fn opener_gone(app: &AppHandle, opener: &str) {
    for label in HOSTS.opened_by(opener) {
        close(app, &label);
    }
}

/// Every app window closed (the main window going, as the XML consoles).
pub(crate) fn close_all(app: &AppHandle) {
    for label in HOSTS.labels() {
        close(app, &label);
    }
}

fn close(app: &AppHandle, label: &str) {
    if let Some(w) = app.get_webview_window(label) {
        #[cfg(desktop)]
        leave(&w);
        // Its Destroyed event says it is gone (app.rs).
        let _ = w.close();
        return;
    }
    gone(app, label);
}

/// The `webxdc` scheme: a file of the instance the host names, to the app
/// window holding that instance and to nobody else.
pub(crate) fn serve(caller: &str, request: &tauri::http::Request<Vec<u8>>) -> tauri::http::Response<Cow<'static, [u8]>> {
    let reply = |status: u16, mime: &str, body: Vec<u8>| {
        let mut r = tauri::http::Response::builder().status(status).header("Content-Type", mime);
        for (k, v) in logic::xdc_headers() {
            r = r.header(k, v);
        }
        r.body(Cow::Owned(body)).unwrap_or_default()
    };
    let method = request.method();
    let head = method == tauri::http::Method::HEAD;
    if method != tauri::http::Method::GET && !head {
        return reply(405, "text/plain", b"method not allowed".to_vec());
    }
    let uri = request.uri();
    let Some((instance, name)) = uri.host().and_then(|h| logic::request_target(h, uri.path())) else {
        return reply(404, "text/plain", b"not found".to_vec());
    };
    if !HOSTS.may_serve(caller, &instance) {
        eprintln!("anotherim: {caller} asked for an app's file it does not hold: refused");
        return reply(404, "text/plain", b"not found".to_vec());
    }
    match HOSTS.file(&instance, &name) {
        Some(f) => reply(200, &f.mime, if head { Vec::new() } else { f.bytes.to_vec() }),
        None => reply(404, "text/plain", b"not found".to_vec()),
    }
}

/// The chrome's files on Android (AppHostActivity.kt serves them itself,
/// in a WebView of its own, at `https://apphost.localhost/`): the app's UI
/// bundle, as Tauri serves it to the main WebView.
#[cfg(target_os = "android")]
mod android {
    use jni::JNIEnv;
    use jni::objects::{JObject, JString};
    use jni::sys::jobjectArray;

    use crate::jni_util::string;

    fn asset(path: String) -> Option<tauri::Asset> {
        // The chrome's own page and its scripts, styles and pictures: never
        // a path that leaves the bundle.
        let path = crate::apphost_logic::clean_name(&path)?;
        crate::app::app_handle()?.asset_resolver().get(path)
    }

    /// `AppHosts.chromeFile(path, frames)`: the file's bytes and its policy
    /// with `frame-src` narrowed to `frames` ("" for a file with none), as
    /// `[byte[], String]`; null when there is no such file.
    ///
    /// Both from ONE read of the bundle: Tauri gives every read of an HTML
    /// file fresh nonces, written into its `<style>` elements and into the
    /// policy that allows them, so the bytes of one read under the policy of
    /// another have every inline style refused -- apphost.html's own layout
    /// lost, the app's frame at a frame's 150 px default (#245).
    #[unsafe(no_mangle)]
    pub extern "system" fn Java_im_another_messenger_AppHosts_chromeFile(mut env: JNIEnv, _this: JObject, path: JString, frames: JString) -> jobjectArray {
        let (path, frames) = (string(&mut env, &path), string(&mut env, &frames));
        let Some(a) = asset(path) else {
            return std::ptr::null_mut();
        };
        let csp = a.csp_header().map(|c| crate::apphost_logic::chrome_csp(c, &frames)).unwrap_or_default();
        pair(&mut env, a.bytes(), &csp).unwrap_or(std::ptr::null_mut())
    }

    /// `[bytes, text]` as a Java `Object[]`.
    fn pair(env: &mut JNIEnv, bytes: &[u8], text: &str) -> jni::errors::Result<jobjectArray> {
        let b = env.byte_array_from_slice(bytes)?;
        let t = env.new_string(text)?;
        let out = env.new_object_array(2, "java/lang/Object", JObject::null())?;
        env.set_object_array_element(&out, 0, b)?;
        env.set_object_array_element(&out, 1, t)?;
        Ok(out.into_raw())
    }
}
