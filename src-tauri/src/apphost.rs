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
) -> Result<String, String> {
    page_only(&webview)?;
    let kind = Kind::parse(&kind).ok_or("kind is xdc or web")?;
    if !logic::valid_instance(&instance) {
        return Err("bad instance".to_owned());
    }
    #[cfg(mobile)]
    {
        let _ = (app, kind, title, url, width, height);
        Err("apps open in their own activity here".to_owned())
    }
    #[cfg(desktop)]
    {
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
            Opened::Existing(label) => {
                if let Some(w) = app.get_webview_window(&label) {
                    crate::app::bring_up(&w);
                }
                return Ok(label);
            }
            Opened::New(label) => label,
        };
        // Known before the window is made: its first requests (the
        // navigation guard, the scheme) come while `build` runs.
        // The chrome's token: 128 random bits, in its address alone.
        let token = format!("{:032x}", rand::random::<u128>());
        HOSTS.made(&label, Entry { instance: instance.clone(), kind, opener: webview.label().to_owned(), token: token.clone() });
        match make_window(&app, &label, kind, &instance, &frame, &token, &title, width, height) {
            Ok(()) => Ok(label),
            Err(e) => {
                HOSTS.remove(&label);
                INBOX.forget(&label);
                Err(e)
            }
        }
    }
}

#[cfg(desktop)]
#[allow(clippy::too_many_arguments)]
fn make_window(app: &AppHandle, label: &str, kind: Kind, instance: &str, frame: &str, token: &str, title: &str, width: Option<f64>, height: Option<f64>) -> Result<(), String> {
    let title: String = title.trim().chars().filter(|c| !c.is_control()).take(200).collect();
    let title = if title.is_empty() { "App".to_owned() } else { title };
    let fit = |v: Option<f64>, d: f64, lo: f64, hi: f64| v.filter(|v| v.is_finite()).map(|v| v.clamp(lo, hi)).unwrap_or(d);
    let (w, h) = (fit(width, DEFAULT_SIZE.0, MIN_SIZE.0, MAX_SIZE.0), fit(height, DEFAULT_SIZE.1, MIN_SIZE.1, MAX_SIZE.1));
    let frames = logic::frame_sources(kind, instance, cfg!(windows));
    let path = logic::chrome_path(kind, label, frame, token);
    let builder = tauri::WebviewWindowBuilder::new(app, label, tauri::WebviewUrl::App(path.into()))
        .title(title)
        .inner_size(w, h)
        .min_inner_size(MIN_SIZE.0, MIN_SIZE.1)
        .resizable(true)
        // Dropped files stay the page's (an app's own drop zone), never
        // the shell's (files.rs takes drops on page windows alone).
        .disable_drag_drop_handler()
        // The chrome's own policy: its frame may load the instance alone
        // (xdc) or an https page (web); the global one frames nothing.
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
            eprintln!("anotherim: an app window asked for a new window ({url}): refused");
            tauri::webview::NewWindowResponse::Deny
        })
        .on_download(|webview, event| {
            if let tauri::webview::DownloadEvent::Requested { url, .. } = event {
                eprintln!("anotherim: {} asked to download {url}: refused", webview.label());
            }
            false
        })
        .on_page_load(|window, payload| on_page_load(&window, payload.url().as_str()));
    let builder = seal_data(app, builder, instance);
    let builder = match kind {
        Kind::Xdc => {
            let proxy = blackhole().ok_or("no blackhole proxy, the app is not opened")?;
            let builder = builder.initialization_script_for_all_frames(logic::NO_RTC_SCRIPT);
            let builder = builder.proxy_url(proxy.parse().map_err(|e| format!("{e}"))?);
            #[cfg(windows)]
            let builder = builder.additional_browser_args(&logic::webview2_args(&proxy));
            builder
        }
        Kind::Web => builder,
    };
    let window = builder.build().map_err(|e| e.to_string())?;
    crate::screen_protect::dress(&window);
    #[cfg(all(unix, not(target_os = "macos"), not(target_os = "android")))]
    {
        seal_webkit(&window, kind);
        crate::app::no_native_menu(&window, false);
    }
    Ok(())
}

/// The webview's data of its own: a directory per instance (WebKitGTK and
/// WebView2: a web context, and so a proxy, of its own too); on macOS a
/// data store keyed on the instance (macOS 14 and later; earlier ones share
/// the default store, the origin still the instance's own).
#[cfg(desktop)]
fn seal_data<'a>(app: &AppHandle, builder: tauri::WebviewWindowBuilder<'a, tauri::Wry, AppHandle>, instance: &str) -> tauri::WebviewWindowBuilder<'a, tauri::Wry, AppHandle> {
    #[cfg(target_os = "macos")]
    {
        let _ = app;
        match logic::instance_bytes(instance) {
            Some(id) => builder.data_store_identifier(id),
            None => builder,
        }
    }
    #[cfg(not(target_os = "macos"))]
    {
        match data_root(app) {
            Some(root) => {
                let generation = generation(&root, instance);
                // A forgotten generation the engine wrote back after it was
                // deleted (it keeps storage in memory) goes now.
                sweep(&root, instance, Some(generation));
                builder.data_directory(root.join(logic::data_dir_name(instance, generation)))
            }
            None => builder,
        }
    }
}

/// Where the app windows' webview data directories are: the cache's
/// `apphost/`, one directory per instance (not macOS, whose are data
/// stores keyed on the instance).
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
        for instance in instances.iter().filter(|i| !HOSTS.is_open(i)) {
            forget_data(&app, instance).await?;
        }
        Ok(())
    }
    #[cfg(target_os = "macos")]
    {
        // Every data store the app made is an app window's (the page
        // windows use the default one).
        let ids = app.fetch_data_store_identifiers().await.map_err(|e| e.to_string())?;
        for id in ids {
            let hex: String = id.iter().map(|b| format!("{b:02x}")).collect();
            if !HOSTS.is_open(&hex) {
                app.remove_data_store(id).await.map_err(|e| e.to_string())?;
            }
        }
        Ok(())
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
fn seal_webkit(window: &tauri::WebviewWindow, kind: Kind) {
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
fn on_page_load(window: &tauri::WebviewWindow, url: &str) {
    if !logic::is_chrome(url) && url != "about:blank" {
        eprintln!("anotherim: {} left its chrome for {url}: closed", window.label());
        #[cfg(test)]
        TOP_LEFT.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        let _ = window.destroy();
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

/// Close an app window.
#[tauri::command]
pub async fn apphost_close(app: AppHandle, webview: Webview, label: String) -> Result<(), String> {
    page_only(&webview)?;
    if !logic::is_app_label(&label) {
        return Err("not an app window".to_owned());
    }
    match app.get_webview_window(&label) {
        Some(w) => w.close().map_err(|e| e.to_string()),
        None => {
            gone(&app, &label);
            Ok(())
        }
    }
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

/// An app window is gone: forgotten with its files, and its opener told.
pub(crate) fn gone(app: &AppHandle, label: &str) {
    INBOX.forget(label);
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

/// A page window is gone: the app windows it opened go with it.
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
    match app.get_webview_window(label) {
        Some(w) => {
            let _ = w.close();
        }
        None => gone(app, label),
    }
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
    use jni::sys::{jbyteArray, jstring};

    use crate::jni_util::{ret, string};

    fn asset(path: String) -> Option<tauri::Asset> {
        // The chrome's own page and its scripts, styles and pictures: never
        // a path that leaves the bundle.
        let path = crate::apphost_logic::clean_name(&path)?;
        crate::app::app_handle()?.asset_resolver().get(path)
    }

    /// `AppHosts.chromeAsset(path)`: the file's bytes, or null.
    #[unsafe(no_mangle)]
    pub extern "system" fn Java_im_another_messenger_AppHosts_chromeAsset(mut env: JNIEnv, _this: JObject, path: JString) -> jbyteArray {
        let path = string(&mut env, &path);
        match asset(path) {
            Some(a) => env.byte_array_from_slice(a.bytes()).map(|b| b.into_raw()).unwrap_or(std::ptr::null_mut()),
            None => std::ptr::null_mut(),
        }
    }

    /// `AppHosts.chromeCsp(path, frames)`: the file's policy with its
    /// `frame-src` narrowed to `frames`; "" for a file with none.
    #[unsafe(no_mangle)]
    pub extern "system" fn Java_im_another_messenger_AppHosts_chromeCsp(mut env: JNIEnv, _this: JObject, path: JString, frames: JString) -> jstring {
        let (path, frames) = (string(&mut env, &path), string(&mut env, &frames));
        let csp = asset(path).and_then(|a| a.csp_header().map(|c| crate::apphost_logic::chrome_csp(c, &frames))).unwrap_or_default();
        ret(&env, csp)
    }
}
