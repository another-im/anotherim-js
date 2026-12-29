//! The Tauri glue on the real app: the app `run` builds (`app::builder`),
//! its windows WebKitGTK's under GTK's broadway display, its backend the
//! fake (`fake_tacky.rs`), its bus the session bus dbus-run-session gave
//! the test process (`make coverage-shell-all`, tools/coverage-shell-all.sh).
//!
//! One app per process, and GTK on one thread: the whole suite is one
//! test, whose scenarios run in order on a thread of their own while the
//! test's thread runs the event loop (`any_thread`, `run_return`). The
//! last scenario quits the app as the page's Ctrl+Q does.
//!
//! The page's commands go through Tauri's own IPC (`Webview::on_message`,
//! the invoke key, the capabilities), as the page's `invoke` does.

use std::collections::HashMap;
use std::sync::mpsc::{Receiver, channel};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde_json::{Value, json};
use tauri::ipc::{CallbackFn, InvokeBody, InvokeResponse, InvokeResponseBody};
use tauri::webview::InvokeRequest;
use tauri::{AppHandle, Listener, Manager, WebviewWindow};

use crate::fake_tacky::{self, Event};

const WAIT: Duration = Duration::from_secs(10);

/// What a command answered: its JSON, or the raw bytes of a `Response`.
#[derive(Debug)]
enum Answer {
    Json(Value),
    Raw(Vec<u8>),
}

impl Answer {
    fn json(self) -> Value {
        match self {
            Answer::Json(v) => v,
            Answer::Raw(b) => panic!("expected JSON, got {} raw bytes", b.len()),
        }
    }
    fn raw(self) -> Vec<u8> {
        match self {
            Answer::Raw(b) => b,
            Answer::Json(v) => panic!("expected bytes, got {v}"),
        }
    }
}

/// The page's `invoke(cmd, args)` in `window`, from the app's own origin.
fn invoke(window: &WebviewWindow, cmd: &str, args: Value) -> Result<Answer, Value> {
    invoke_with(window, cmd, InvokeBody::Json(args), &[])
}

fn invoke_with(window: &WebviewWindow, cmd: &str, body: InvokeBody, headers: &[(&str, &str)]) -> Result<Answer, Value> {
    let mut map = tauri::http::HeaderMap::new();
    for (k, v) in headers {
        map.insert(tauri::http::HeaderName::from_bytes(k.as_bytes()).unwrap(), tauri::http::HeaderValue::from_str(v).unwrap());
    }
    let request = InvokeRequest {
        cmd: cmd.into(),
        callback: CallbackFn(0),
        error: CallbackFn(1),
        url: "tauri://localhost".parse().unwrap(),
        body,
        headers: map,
        invoke_key: window.app_handle().invoke_key().to_owned(),
    };
    let (tx, rx) = channel();
    let webview: &tauri::Webview = window.as_ref();
    webview.clone().on_message(
        request,
        Box::new(move |_w, _cmd, response, _cb, _err| {
            let _ = tx.send(response);
        }),
    );
    match rx.recv_timeout(Duration::from_secs(60)).expect("the command answered") {
        InvokeResponse::Ok(InvokeResponseBody::Json(text)) => Ok(Answer::Json(serde_json::from_str(&text).unwrap())),
        InvokeResponse::Ok(InvokeResponseBody::Raw(bytes)) => Ok(Answer::Raw(bytes)),
        InvokeResponse::Err(e) => Err(e.0),
    }
}

/// `invoke`, expected to succeed: its JSON.
fn ok(window: &WebviewWindow, cmd: &str, args: Value) -> Value {
    invoke(window, cmd, args).unwrap_or_else(|e| panic!("{cmd} failed: {e}")).json()
}

/// `invoke`, expected to fail: its error text.
fn err(window: &WebviewWindow, cmd: &str, args: Value) -> String {
    match invoke(window, cmd, args) {
        Ok(a) => panic!("{cmd} answered {a:?}"),
        Err(e) => e.as_str().map(str::to_owned).unwrap_or_else(|| e.to_string()),
    }
}

/// The app `next` nudges.
static HEARD: std::sync::OnceLock<AppHandle> = std::sync::OnceLock::new();
const NUDGE: &str = "app-tests-nudge";

/// Every payload of `event`, to any target, from now on.
fn hear(app: &AppHandle, event: &str) -> Receiver<Value> {
    if HEARD.set(app.clone()).is_ok() {
        app.listen_any(NUDGE, |_| {});
    }
    let (tx, rx) = channel();
    let tx = Mutex::new(tx);
    app.listen_any(event.to_owned(), move |e| {
        let _ = tx.lock().unwrap().send(serde_json::from_str(e.payload()).unwrap_or(Value::Null));
    });
    rx
}

/// The next one. An event emitted while another thread emits is queued by
/// Tauri for listeners in Rust (these tests alone; a page hears it at once)
/// till a later one that has any (tauri's event/listener.rs, `emit_filter`):
/// `NUDGE` is that one, and brings nothing nobody emitted.
fn next(rx: &Receiver<Value>) -> Value {
    use tauri::Emitter as _;
    let end = Instant::now() + WAIT;
    loop {
        match rx.recv_timeout(Duration::from_millis(500)) {
            Ok(v) => return v,
            Err(e) if Instant::now() >= end => panic!("the event came: {e:?}"),
            Err(_) => {
                let _ = HEARD.get().map(|app| app.emit(NUDGE, ()));
            }
        }
    }
}

/// Wait until `cond` holds, or fail saying `what`.
fn until(what: &str, mut cond: impl FnMut() -> bool) {
    let end = Instant::now() + WAIT;
    while !cond() {
        assert!(Instant::now() < end, "timed out waiting for {what}");
        std::thread::sleep(Duration::from_millis(20));
    }
}

/// The frames the app's backend was sent so far.
fn sent() -> Vec<String> {
    fake_tacky::log("")
        .into_iter()
        .filter_map(|e| match e {
            Event::Sent(f) => Some(f),
            _ => None,
        })
        .collect()
}

/// The main window, once setup has made it.
fn main_window(app: &AppHandle) -> WebviewWindow {
    until("the main window", || app.get_webview_window("main").is_some());
    app.get_webview_window("main").unwrap()
}

/// Run on the main thread and wait for the answer.
fn on_main<T: Send + 'static>(app: &AppHandle, f: impl FnOnce() -> T + Send + 'static) -> T {
    let (tx, rx) = channel();
    app.run_on_main_thread(move || {
        let _ = tx.send(f());
    })
    .unwrap();
    rx.recv_timeout(WAIT).expect("the main thread ran it")
}

/// A header value, from bytes that need not be text.
/// A drop stage without its paths' sizes (files.rs `DropStage`), for a
/// test that is about which paths and not how large they are.
fn without_sizes(mut v: Value) -> Value {
    if let Some(o) = v.as_object_mut() {
        o.remove("sizes");
    }
    v
}

fn hv(bytes: &[u8]) -> tauri::http::HeaderValue {
    tauri::http::HeaderValue::from_bytes(bytes).unwrap()
}

/// `invoke_with` with raw headers, expected to fail: its error text.
fn err_with(window: &WebviewWindow, cmd: &str, body: InvokeBody, headers: &[(&str, tauri::http::HeaderValue)]) -> String {
    match invoke_raw(window, cmd, body, headers) {
        Ok(a) => panic!("{cmd} answered {a:?}"),
        Err(e) => e.as_str().map(str::to_owned).unwrap_or_else(|| e.to_string()),
    }
}

fn invoke_raw(window: &WebviewWindow, cmd: &str, body: InvokeBody, headers: &[(&str, tauri::http::HeaderValue)]) -> Result<Answer, Value> {
    let mut map = tauri::http::HeaderMap::new();
    for (k, v) in headers {
        map.insert(tauri::http::HeaderName::from_bytes(k.as_bytes()).unwrap(), v.clone());
    }
    invoke_map(window, cmd, body, map)
}

fn invoke_map(window: &WebviewWindow, cmd: &str, body: InvokeBody, headers: tauri::http::HeaderMap) -> Result<Answer, Value> {
    let request = InvokeRequest {
        cmd: cmd.into(),
        callback: CallbackFn(0),
        error: CallbackFn(1),
        url: "tauri://localhost".parse().unwrap(),
        body,
        headers,
        invoke_key: window.app_handle().invoke_key().to_owned(),
    };
    let (tx, rx) = channel();
    let webview: &tauri::Webview = window.as_ref();
    webview.clone().on_message(
        request,
        Box::new(move |_w, _cmd, response, _cb, _err| {
            let _ = tx.send(response);
        }),
    );
    match rx.recv_timeout(Duration::from_secs(60)).expect("the command answered") {
        InvokeResponse::Ok(InvokeResponseBody::Json(text)) => Ok(Answer::Json(serde_json::from_str(&text).unwrap())),
        InvokeResponse::Ok(InvokeResponseBody::Raw(bytes)) => Ok(Answer::Raw(bytes)),
        InvokeResponse::Err(e) => Err(e.0),
    }
}

/// The lines the opener stub (tools/coverage-shell-all.sh) was handed.
fn opened() -> Vec<String> {
    let home = std::env::var("HOME").unwrap();
    std::fs::read_to_string(format!("{home}/opened.txt")).unwrap_or_default().lines().map(str::to_owned).collect()
}

/// No event on `rx` for a moment.
fn quiet(rx: &Receiver<Value>) {
    if let Ok(v) = rx.recv_timeout(Duration::from_millis(400)) {
        panic!("an event came that should not have: {v}");
    }
}

// -- the platform's services, faked ---------------------------------------------

/// The keyring crate's credential store, in memory for the process: what
/// Secret Service keeps, by service and user. `FAIL` makes every call fail
/// as a locked store (1), a missing daemon (2) or a bad attribute (3) does.
mod store {
    use std::any::Any;
    use std::collections::BTreeMap;
    use std::sync::Mutex;
    use std::sync::atomic::{AtomicU8, Ordering};

    use keyring::credential::{Credential, CredentialApi, CredentialBuilderApi};

    pub static FAIL: AtomicU8 = AtomicU8::new(0);

    /// The credential store failing as FAIL's `mode` says (0: not), from a
    /// process's start: this process's cache (kept_cache.rs) forgets what
    /// reads found, as it keeps an entry read for the process (a locked
    /// store would not be asked again).
    pub fn fail(mode: u8) {
        FAIL.store(mode, Ordering::SeqCst);
        crate::kept_cache::global().forget_all();
    }
    static KEPT: Mutex<BTreeMap<(String, String), Vec<u8>>> = Mutex::new(BTreeMap::new());

    fn failure() -> keyring::Result<()> {
        match FAIL.load(Ordering::SeqCst) {
            1 => Err(keyring::Error::NoStorageAccess(Box::new(std::io::Error::other("the collection is locked")))),
            2 => Err(keyring::Error::PlatformFailure(Box::new(std::io::Error::other("no Secret Service")))),
            3 => Err(keyring::Error::Invalid("user".into(), "too long".into())),
            _ => Ok(()),
        }
    }

    struct Cred(String, String);

    impl CredentialApi for Cred {
        fn set_secret(&self, secret: &[u8]) -> keyring::Result<()> {
            failure()?;
            KEPT.lock().unwrap().insert((self.0.clone(), self.1.clone()), secret.to_vec());
            Ok(())
        }
        fn get_secret(&self) -> keyring::Result<Vec<u8>> {
            failure()?;
            KEPT.lock().unwrap().get(&(self.0.clone(), self.1.clone())).cloned().ok_or(keyring::Error::NoEntry)
        }
        fn delete_credential(&self) -> keyring::Result<()> {
            failure()?;
            KEPT.lock().unwrap().remove(&(self.0.clone(), self.1.clone())).map(|_| ()).ok_or(keyring::Error::NoEntry)
        }
        fn as_any(&self) -> &dyn Any {
            self
        }
    }

    struct Builder;

    impl CredentialBuilderApi for Builder {
        fn build(&self, _target: Option<&str>, service: &str, user: &str) -> keyring::Result<Box<Credential>> {
            Ok(Box::new(Cred(service.to_owned(), user.to_owned())))
        }
        fn as_any(&self) -> &dyn Any {
            self
        }
    }

    pub fn install() {
        keyring::set_default_credential_builder(Box::new(Builder));
    }

    pub fn kept(service: &str, user: &str) -> Option<Vec<u8>> {
        KEPT.lock().unwrap().get(&(service.to_owned(), user.to_owned())).cloned()
    }

    /// Keep `secret` as if an install had: another store's, or one from before the scoping.
    /// The entry is forgotten by this process's cache (kept_cache.rs), as if the app
    /// started after the install: the cache keeps what a read found for the process
    /// (an absent entry too), so an entry made behind its back was never read.
    pub fn put(service: &str, user: &str, secret: Option<&[u8]>) {
        let mut k = KEPT.lock().unwrap();
        match secret {
            Some(s) => k.insert((service.to_owned(), user.to_owned()), s.to_vec()),
            None => k.remove(&(service.to_owned(), user.to_owned())),
        };
        crate::kept_cache::global().written(user);
    }
}

use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use zbus::zvariant::{OwnedValue, Value as ZValue};

/// A connection of the test's own on the session bus, owning `name` and
/// serving `obj` at `path`.
fn serve<I: zbus::object_server::Interface>(name: &str, path: &str, obj: I) -> zbus::blocking::Connection {
    zbus::blocking::connection::Builder::session()
        .unwrap()
        .name(name.to_owned())
        .unwrap()
        .serve_at(path.to_owned(), obj)
        .unwrap()
        .build()
        .unwrap()
}

fn owned(v: ZValue<'_>) -> OwnedValue {
    OwnedValue::try_from(v).unwrap()
}

/// One notice the fake notification server was asked to show.
#[derive(Debug, Clone)]
struct Shown {
    replaces: u32,
    id: u32,
    summary: String,
    body: String,
    image: Option<String>,
    urgency: u8,
    quiet: bool,
    actions: Vec<String>,
    resident: bool,
    category: Option<String>,
    timeout: i32,
}

/// org.freedesktop.Notifications, as a desktop's notification server.
#[derive(Default, Clone)]
struct Notices {
    shown: Arc<Mutex<Vec<Shown>>>,
    closed: Arc<Mutex<Vec<u32>>>,
    next: Arc<AtomicU32>,
    refuse: Arc<AtomicBool>,
    /// A call's `Notify` is not answered while this is set ...
    hold: Arc<AtomicBool>,
    /// ... and this says one is being held.
    holding: Arc<AtomicBool>,
}

#[zbus::interface(name = "org.freedesktop.Notifications")]
impl Notices {
    #[allow(clippy::too_many_arguments)]
    async fn notify(
        &self,
        _app: String,
        replaces_id: u32,
        _icon: String,
        summary: String,
        body: String,
        actions: Vec<String>,
        hints: HashMap<String, OwnedValue>,
        timeout: i32,
    ) -> zbus::fdo::Result<u32> {
        if self.refuse.load(Ordering::SeqCst) {
            return Err(zbus::fdo::Error::Failed("the server is going away".into()));
        }
        let image = hints.get("image-path").and_then(|v| String::try_from(v.clone()).ok());
        let urgency = hints.get("urgency").and_then(|v| u8::try_from(v.clone()).ok()).unwrap_or(9);
        let quiet = hints.get("suppress-sound").and_then(|v| bool::try_from(v.clone()).ok()).unwrap_or(false);
        let resident = hints.get("resident").and_then(|v| bool::try_from(v.clone()).ok()).unwrap_or(false);
        let category = hints.get("category").and_then(|v| String::try_from(v.clone()).ok());
        if category.as_deref() == Some("call.incoming") && self.hold.load(Ordering::SeqCst) {
            self.holding.store(true, Ordering::SeqCst);
            while self.hold.load(Ordering::SeqCst) {
                async_io::Timer::after(Duration::from_millis(20)).await;
            }
            self.holding.store(false, Ordering::SeqCst);
        }
        let id = if replaces_id != 0 { replaces_id } else { self.next.fetch_add(1, Ordering::SeqCst) + 1 };
        self.shown.lock().unwrap().push(Shown { replaces: replaces_id, id, summary, body, image, urgency, quiet, actions, resident, category, timeout });
        Ok(id)
    }

    fn close_notification(&self, id: u32) {
        self.closed.lock().unwrap().push(id);
    }
}

/// A UnifiedPush distributor (org.unifiedpush.Distributor2).
#[derive(Default, Clone)]
struct Distributor {
    registered: Arc<Mutex<Vec<HashMap<String, String>>>>,
    unregistered: Arc<Mutex<Vec<String>>>,
    refuse: Arc<AtomicBool>,
}

fn strings(args: HashMap<String, OwnedValue>) -> HashMap<String, String> {
    args.into_iter().filter_map(|(k, v)| String::try_from(v).ok().map(|v| (k, v))).collect()
}

#[zbus::interface(name = "org.unifiedpush.Distributor2")]
impl Distributor {
    fn register(&self, args: HashMap<String, OwnedValue>) -> HashMap<String, OwnedValue> {
        self.registered.lock().unwrap().push(strings(args));
        let mut out = HashMap::new();
        if self.refuse.load(Ordering::SeqCst) {
            out.insert("success".to_owned(), owned(ZValue::from("REGISTRATION_FAILED")));
            out.insert("reason".to_owned(), owned(ZValue::from("INTERNAL_ERROR")));
        } else {
            out.insert("success".to_owned(), owned(ZValue::from("REGISTRATION_SUCCEEDED")));
        }
        out
    }

    fn unregister(&self, args: HashMap<String, OwnedValue>) {
        let token = strings(args).remove("token").unwrap_or_default();
        self.unregistered.lock().unwrap().push(token);
    }
}

/// A StatusNotifierWatcher, as a panel with tray icons runs one: the items
/// that registered, by their sender and the path they gave.
#[derive(Default, Clone)]
struct Watcher {
    items: Arc<Mutex<Vec<(String, String)>>>,
}

#[zbus::interface(name = "org.kde.StatusNotifierWatcher")]
impl Watcher {
    fn register_status_notifier_item(&self, service: String, #[zbus(header)] header: zbus::message::Header<'_>) {
        let sender = header.sender().map(|s| s.to_string()).unwrap_or_default();
        self.items.lock().unwrap().push((sender, service));
    }

    fn register_status_notifier_host(&self, _service: String) {}

    #[zbus(property)]
    fn is_status_notifier_host_registered(&self) -> bool {
        true
    }

    #[zbus(property)]
    fn protocol_version(&self) -> i32 {
        0
    }

    #[zbus(property)]
    fn registered_status_notifier_items(&self) -> Vec<String> {
        self.items.lock().unwrap().iter().map(|(s, p)| format!("{s}{p}")).collect()
    }
}

/// The XDG Settings portal: `ReadOne` answers the button layout (a number,
/// which is no layout, once `odd` is set); the double-click is only
/// answered by the older `Read`, a variant in a variant.
#[derive(Default, Clone)]
struct Portal {
    odd: Arc<AtomicBool>,
}

#[zbus::interface(name = "org.freedesktop.portal.Settings")]
impl Portal {
    fn read_one(&self, _namespace: String, key: String) -> zbus::fdo::Result<OwnedValue> {
        match key.as_str() {
            "button-layout" if self.odd.load(Ordering::SeqCst) => Ok(owned(ZValue::from(7u32))),
            "button-layout" => Ok(owned(ZValue::from("close,minimize:appmenu"))),
            _ => Err(zbus::fdo::Error::UnknownMethod("no ReadOne for this key".into())),
        }
    }

    fn read(&self, _namespace: String, key: String) -> zbus::fdo::Result<OwnedValue> {
        match key.as_str() {
            "action-double-click-titlebar" => Ok(owned(ZValue::Value(Box::new(ZValue::from("minimize"))))),
            _ => Err(zbus::fdo::Error::Failed("no such key".into())),
        }
    }
}

/// The XDG FileChooser portal's SaveFile: what was asked (parent, title,
/// options), answered on the request's path a moment later with `answer`
/// (the response code and the uris), as the portal does once the person
/// has picked.
#[derive(Default, Clone)]
struct Chooser {
    asked: Arc<Mutex<Vec<(String, String, HashMap<String, OwnedValue>)>>>,
    answer: Arc<Mutex<(u32, Vec<String>)>>,
    conn: Arc<Mutex<Option<zbus::blocking::Connection>>>,
    /// Another peer on the bus that answers first, granting `forged` (N3-4).
    forger: Arc<Mutex<Option<(zbus::blocking::Connection, String)>>>,
}

/// Answer the portal request at `path` with `code` and `results`, from
/// `conn`, a moment later (after the method's reply).
fn respond(conn: zbus::blocking::Connection, path: String, code: u32, results: HashMap<String, OwnedValue>) {
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(100));
        conn.emit_signal(None::<&str>, path.as_str(), "org.freedesktop.portal.Request", "Response", &(code, results)).unwrap();
    });
}

/// The request path a portal call with these options answers on.
fn request_of(header: &zbus::message::Header<'_>, options: &HashMap<String, OwnedValue>) -> String {
    let sender = header.sender().map(|s| s.to_string()).unwrap_or_default();
    let token = options.get("handle_token").and_then(|v| String::try_from(v.try_clone().unwrap()).ok()).unwrap_or_default();
    crate::portal_logic::request_path(&sender, &token)
}

#[zbus::interface(name = "org.freedesktop.portal.FileChooser")]
impl Chooser {
    fn save_file(&self, parent: String, title: String, options: HashMap<String, OwnedValue>, #[zbus(header)] header: zbus::message::Header<'_>) -> zbus::zvariant::OwnedObjectPath {
        let path = request_of(&header, &options);
        self.asked.lock().unwrap().push((parent, title, options));
        let (code, uris) = self.answer.lock().unwrap().clone();
        let mut results = HashMap::new();
        if !uris.is_empty() {
            results.insert("uris".to_owned(), owned(ZValue::from(uris)));
        }
        if let Some((stranger, forged)) = self.forger.lock().unwrap().clone() {
            let p = path.clone();
            std::thread::spawn(move || {
                std::thread::sleep(Duration::from_millis(30));
                let mut r: HashMap<String, OwnedValue> = HashMap::new();
                r.insert("uris".to_owned(), owned(ZValue::from(vec![forged])));
                stranger.emit_signal(None::<&str>, p.as_str(), "org.freedesktop.portal.Request", "Response", &(0u32, r)).unwrap();
            });
        }
        respond(self.conn.lock().unwrap().clone().unwrap(), path.clone(), code, results);
        zbus::zvariant::OwnedObjectPath::try_from(path).unwrap()
    }

    fn open_file(&self, parent: String, title: String, options: HashMap<String, OwnedValue>, #[zbus(header)] header: zbus::message::Header<'_>) -> zbus::zvariant::OwnedObjectPath {
        self.save_file(parent, title, options, header)
    }

    #[zbus(property, name = "version")]
    fn version(&self) -> u32 {
        4
    }
}

/// The XDG Background portal's RequestBackground: the options asked,
/// answered with `answer` (the response code, and the `background` and
/// `autostart` results).
#[derive(Default, Clone)]
struct Backgrounder {
    asked: Arc<Mutex<Vec<HashMap<String, OwnedValue>>>>,
    answer: Arc<Mutex<(u32, bool, bool)>>,
    conn: Arc<Mutex<Option<zbus::blocking::Connection>>>,
}

#[zbus::interface(name = "org.freedesktop.portal.Background")]
impl Backgrounder {
    fn request_background(&self, _parent: String, options: HashMap<String, OwnedValue>, #[zbus(header)] header: zbus::message::Header<'_>) -> zbus::zvariant::OwnedObjectPath {
        let path = request_of(&header, &options);
        self.asked.lock().unwrap().push(options);
        let (code, background, autostart) = *self.answer.lock().unwrap();
        let mut results = HashMap::new();
        results.insert("background".to_owned(), owned(ZValue::from(background)));
        results.insert("autostart".to_owned(), owned(ZValue::from(autostart)));
        respond(self.conn.lock().unwrap().clone().unwrap(), path.clone(), code, results);
        zbus::zvariant::OwnedObjectPath::try_from(path).unwrap()
    }

    #[zbus(property, name = "version")]
    fn version(&self) -> u32 {
        2
    }
}

/// org.freedesktop.ScreenSaver, as a desktop without the Inhibit portal has
/// it: what was inhibited, with which reason, and the cookies let go.
#[derive(Default, Clone)]
struct Saver {
    inhibited: Arc<Mutex<Vec<(String, String)>>>,
    uninhibited: Arc<Mutex<Vec<u32>>>,
}

#[zbus::interface(name = "org.freedesktop.ScreenSaver")]
impl Saver {
    fn inhibit(&self, app: String, reason: String) -> u32 {
        self.inhibited.lock().unwrap().push((app, reason));
        77
    }

    #[zbus(name = "UnInhibit")]
    fn un_inhibit(&self, cookie: u32) {
        self.uninhibited.lock().unwrap().push(cookie);
    }
}

/// The XDG Inhibit portal: the flags, reason and token asked, answering
/// one request object, whose closes `Request` counts.
#[derive(Default, Clone)]
struct Inhibitor {
    asked: Arc<Mutex<Vec<(u32, String, String)>>>,
}

const INHIBIT_REQUEST: &str = "/org/freedesktop/portal/desktop/request/test/anotherim_call";

#[zbus::interface(name = "org.freedesktop.portal.Inhibit")]
impl Inhibitor {
    fn inhibit(&self, _window: String, flags: u32, options: HashMap<String, OwnedValue>) -> zbus::zvariant::OwnedObjectPath {
        let o = strings(options);
        self.asked.lock().unwrap().push((flags, o.get("reason").cloned().unwrap_or_default(), o.get("handle_token").cloned().unwrap_or_default()));
        zbus::zvariant::OwnedObjectPath::try_from(INHIBIT_REQUEST).unwrap()
    }
}

#[derive(Default, Clone)]
struct Request {
    closed: Arc<AtomicU32>,
}

#[zbus::interface(name = "org.freedesktop.portal.Request")]
impl Request {
    fn close(&self) {
        self.closed.fetch_add(1, Ordering::SeqCst);
    }
}

/// The menu a tray item exports (com.canonical.dbusmenu), as a panel reads
/// it: each item's id and label.
fn menu_items(conn: &zbus::blocking::Connection, dest: &str, path: &str) -> Vec<(i32, String)> {
    fn walk(v: &ZValue<'_>, out: &mut Vec<(i32, String)>) {
        match v {
            ZValue::Value(inner) => walk(inner, out),
            ZValue::Structure(s) => {
                let f = s.fields();
                if let (Some(ZValue::I32(id)), Some(ZValue::Dict(props))) = (f.first(), f.get(1)) {
                    let label = props.get::<&str, ZValue<'_>>(&"label").ok().flatten().and_then(|l| match l {
                        ZValue::Str(s) => Some(s.to_string()),
                        ZValue::Value(b) => match *b {
                            ZValue::Str(s) => Some(s.to_string()),
                            _ => None,
                        },
                        _ => None,
                    });
                    out.push((*id, label.unwrap_or_default()));
                }
                if let Some(ZValue::Array(children)) = f.get(2) {
                    for c in children.iter() {
                        walk(c, out);
                    }
                }
            }
            _ => {}
        }
    }
    let reply = conn
        .call_method(Some(dest), path, Some("com.canonical.dbusmenu"), "GetLayout", &(0i32, -1i32, Vec::<String>::new()))
        .expect("the menu's layout");
    let (_rev, (_root, _props, children)): (u32, (i32, HashMap<String, OwnedValue>, Vec<OwnedValue>)) = reply.body().deserialize().unwrap();
    let mut out = Vec::new();
    for c in &children {
        walk(c, &mut out);
    }
    out
}

/// Click a tray menu item as a panel does.
fn click(conn: &zbus::blocking::Connection, dest: &str, path: &str, id: i32) {
    conn.call_method(Some(dest), path, Some("com.canonical.dbusmenu"), "Event", &(id, "clicked", ZValue::from(0i32), 0u32))
        .expect("the click was taken");
}

/// The item whose label, mnemonics aside, is `label`.
fn item(items: &[(i32, String)], label: &str) -> i32 {
    items.iter().find(|(_, l)| l.replace('_', "") == label).unwrap_or_else(|| panic!("no menu item {label:?} in {items:?}")).0
}

/// The settings files the app finds at start, written before it starts: the
/// push keys (an envelope key the test vectors were sealed to) and the old
/// background setting the tray's "Stay connected when closed" grew out of.
fn seed_config() -> crate::push_crypto::Keys {
    use base64::Engine as _;
    let dir = config_home().join(crate::launcher::APP_ID);
    std::fs::create_dir_all(&dir).unwrap();
    if crate::background::started_in_background() && !crate::app::started_for_a_push() {
        // The background start's: the tray icon off, and push keys that do
        // not read, which are left alone.
        std::fs::write(dir.join("tray.json"), br#"{"show_icon":false}"#).unwrap();
        std::fs::write(dir.join("unifiedpush.json"), b"{").unwrap();
        return crate::push_crypto::Keys::default();
    }
    let mut keys = crate::push_crypto::Keys::fresh();
    let x: Vec<u8> = (1..=32).collect();
    keys.x25519_secret = base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(x);
    keys.token = "anotherim-test".into();
    // A push start's tag: no page there to map it.
    if crate::app::started_for_a_push() {
        keys.tags.insert("T1".into(), "ann@another.im".into());
    }
    std::fs::write(dir.join("unifiedpush.json"), serde_json::to_vec(&keys).unwrap()).unwrap();
    // A profile's own (profile.rs), where the push start reads them.
    if let Ok(name) = std::env::var("ANOTHER_IM_PROFILE") {
        let own = dir.join("profiles").join(name);
        std::fs::create_dir_all(&own).unwrap();
        std::fs::write(own.join("unifiedpush.json"), serde_json::to_vec(&keys).unwrap()).unwrap();
    }
    std::fs::write(dir.join("background.json"), br#"{"hide_on_close":true}"#).unwrap();
    // The Flatpak's drops (app.rs's in_flatpak, a file of the tests' own).
    std::fs::write(std::path::PathBuf::from(std::env::var("HOME").unwrap()).join(".flatpak-info"), b"[Application]
").unwrap();
    keys
}

/// `$XDG_CONFIG_HOME`, or `~/.config` when it is empty, as the app reads it.
fn config_home() -> std::path::PathBuf {
    match std::env::var("XDG_CONFIG_HOME") {
        Ok(d) if !d.is_empty() => d.into(),
        _ => std::path::PathBuf::from(std::env::var("HOME").unwrap()).join(".config"),
    }
}

/// A push as apushd sends one, RFC 8291-sealed to `keys`: mod_apush's
/// envelope of a message from Pavel (push_crypto.rs's test vector).
fn push_for(keys: &crate::push_crypto::Keys, tag: &str) -> Vec<u8> {
    const MESSAGE: &str = "AXmmMe7eG/nJjxIDLN6t0OegeTmPx4a4jMhG7ImvhaUaAAECAwQFBgcICQoLMX8yI590gzTARBxQVA9FWSrKPlP9k3wjYbpB1goYtW5dUHni7uaWy0CGGouySZLKlpgMDUJsKvX4K6kGP2Jh/Cyoq7uauZ1Q5Q2SXmh60ttG30IxjlSLH2+ksum0XF9fW+Tu5daZZGSWRxDmbSwY0uYamZb2KG+l+HvXqn3gT04=";
    let body = json!({ "v": 2, "kind": "message", "t": tag, "enc": MESSAGE }).to_string().into_bytes();
    web_push_native::encrypt(body, &keys.p256().unwrap().public_key(), web_push_native::Auth::from_slice(&keys.auth().unwrap())).unwrap()
}

// -- the scenarios --------------------------------------------------------------

/// What the scenarios share: the app, the push keys it was started with,
/// and the services faked on the bus (kept alive with their connections).
struct Ctx {
    app: AppHandle,
    keys: crate::push_crypto::Keys,
    notices: Notices,
    bus: zbus::blocking::Connection,
    held: Mutex<Vec<zbus::blocking::Connection>>,
}

impl Ctx {
    fn main(&self) -> WebviewWindow {
        main_window(&self.app)
    }
    fn keep(&self, c: zbus::blocking::Connection) {
        self.held.lock().unwrap().push(c);
    }
}

/// The backend is made in setup with the app's arguments, and the page's
/// frames go to it and its replies come back to the page's window.
fn backend_and_frames(cx: &Ctx) {
    let app = &cx.app;
    let main = cx.main();
    until("the backend", || ok(&main, "tacky_ready", json!({})) == json!(true));
    let created = fake_tacky::log("");
    let Some(Event::Created(args)) = created.first() else { panic!("no backend made: {created:?}") };
    let at = |flag: &str| args.iter().position(|a| a == flag).map(|i| args[i + 1].clone());
    assert_eq!(at("-media-backend").as_deref(), Some("webrtc"), "{args:?}");
    assert!(at("-webrtc-lib").is_some_and(|p| p.ends_with("libtackymedia_webrtc.so")), "{args:?}");
    assert_eq!(at("-media-sfu-caps").as_deref(), Some("twoVideos"), "{args:?}");
    assert_eq!(at("-transient").as_deref(), Some("0"), "{args:?}");

    let frames = hear(app, "tacky://frames");
    // A reply to the main window's request (token 7: window 0) comes back to it.
    ok(&main, "tacky_send", json!({ "frame": r#"["roster","list",{},7]"# }));
    assert_eq!(next(&frames), json!([["result", 7, { "module": "roster", "method": "list", "args": {} }]]));
    assert!(sent().contains(&r#"["roster","list",{},7]"#.to_owned()));
    // An event goes to every page window.
    ok(&main, "tacky_send", json!({ "frame": r#"["fake","emit",{"frames":["[\"event\",\"presence\",\"a@b\"]"]}]"# }));
    assert_eq!(next(&frames), json!([["event", "presence", "a@b"]]));
    // More than one event's bytes goes as several events, in order: cut by
    // size, and by time too, so how many there are is the machine's (under
    // coverage each frame came by itself).
    let big = |n: usize| json!(["event", "big", n, "x".repeat(200 * 1024)]).to_string();
    let emit = json!(["fake", "emit", { "frames": [big(1), big(2), big(3)] }]).to_string();
    ok(&main, "tacky_send", json!({ "frame": emit }));
    let (mut order, mut runs) = (Vec::new(), 0);
    while order.len() < 3 {
        let run = next(&frames);
        runs += 1;
        order.extend(run.as_array().unwrap().iter().map(|f| f[2].as_u64().unwrap()));
    }
    assert_eq!(order, vec![1, 2, 3]);
    assert!(runs > 1, "three frames of 200 KiB in one event");
    // A frame that is not JSON reaches the page as a JSON string in its run.
    ok(&main, "tacky_send", json!({ "frame": r#"["fake","emit",{"frames":["not json"]}]"# }));
    assert_eq!(next(&frames), json!(["not json"]));

    // The page may not use the shell's tokens, spelt plainly or escaped.
    assert_eq!(err(&main, "tacky_send", json!({ "frame": r#"["conn","x",{},"shell-1"]"# })), "tokens beginning \"shell-\" are the shell's own");
    assert_eq!(err(&main, "tacky_send", json!({ "frame": r#"["conn","x",{},"\u0073hell-1"]"# })), "tokens beginning \"shell-\" are the shell's own");
    // A frame naming no shell token gets through, a JSON escape or not.
    ok(&main, "tacky_send", json!({ "frame": r#"["fake","emit",{"frames":["[\"event\",\"x\",\"\\u00e9\"]"]}]"# }));
    assert_eq!(next(&frames), json!([["event", "x", "é"]]));
    // One that is not JSON serde reads but might name a shell token is
    // refused (a lenient reader may find one in it), and one that cannot
    // name one reaches the backend as it is.
    let shell_own = "tokens beginning \"shell-\" are the shell's own";
    assert_eq!(err(&main, "tacky_send", json!({ "frame": r#"not json \ shell-"# })), shell_own);
    assert_eq!(err(&main, "tacky_send", json!({ "frame": r#"["m","x",{},"shell-5",]"# })), shell_own);
    assert_eq!(err(&main, "tacky_send", json!({ "frame": r#"["m","x",{"a":"\ud800"},"t1"]"# })), shell_own);
    ok(&main, "tacky_send", json!({ "frame": "not json at all" }));
    assert!(sent().contains(&"not json at all".to_owned()));
    assert_eq!(err(&main, "tacky_send", json!({ "frame": "[\"a\u{0}\"]" })), "frame holds a NUL byte");

    // The shell's own requests: answered, refused, and the unanswered kind;
    // their replies never reach the page.
    assert_eq!(crate::app::shell_request("roster", "get", "{}").unwrap(), json!({ "module": "roster", "method": "get", "args": {} }));
    assert_eq!(crate::app::shell_request("roster", "get", r#"{"fail":"no such account"}"#).unwrap_err(), "no such account");
    assert_eq!(crate::app::shell_request("roster", "get", r#"{"fail":{}}"#).unwrap_err(), "the backend refused");
    assert_eq!(crate::app::shell_request("conn", "set_online", r#"{"online":1}"#).unwrap(), Value::Null);
    assert!(sent().contains(&r#"["conn","set_online",{"online":1}]"#.to_owned()));
    assert_eq!(crate::app::shell_request("roster", "get", "{\"a\":\"\u{0}\"}").unwrap_err(), "frame holds a NUL byte");
    quiet(&frames);
}

/// This app offered for `tg:` links and taken back (telegram_links.rs): its
/// desktop file in the user's applications folder, and nothing else there touched.
fn telegram_links(cx: &Ctx) {
    let main = cx.main();
    let dir = std::path::PathBuf::from(std::env::var_os("XDG_DATA_HOME").unwrap()).join("applications");
    let file = dir.join(crate::autostart_entry::TELEGRAM_FILE);
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(dir.join("other.desktop"), "[Desktop Entry]\n").unwrap();
    assert_eq!(ok(&main, "telegram_links_available", json!({})), json!(true));
    // Not linked, as every start says: nothing written.
    assert_eq!(ok(&main, "telegram_links_set", json!({ "on": false })), Value::Null);
    assert!(!file.exists());
    ok(&main, "telegram_links_set", json!({ "on": true }));
    let text = std::fs::read_to_string(&file).unwrap();
    assert!(text.contains("MimeType=x-scheme-handler/tg;"), "{text}");
    // Said again at the next start: left as it is; one that starts a program moved since: written anew.
    let at = std::fs::metadata(&file).unwrap().modified().unwrap();
    ok(&main, "telegram_links_set", json!({ "on": true }));
    assert_eq!(std::fs::metadata(&file).unwrap().modified().unwrap(), at);
    std::fs::write(&file, text.replace("Exec=", "Exec=/gone")).unwrap();
    ok(&main, "telegram_links_set", json!({ "on": true }));
    assert_eq!(std::fs::read_to_string(&file).unwrap(), text);
    ok(&main, "telegram_links_set", json!({ "on": false }));
    assert!(!file.exists() && dir.join("other.desktop").exists());
}

/// `build_kind`, `debug_given`, `build_target`, `deep_link_take`, `tacky_ready`.
fn small_commands(cx: &Ctx) {
    let main = cx.main();
    assert_eq!(ok(&main, "build_kind", json!({})), json!("linux"));
    let given = ok(&main, "debug_given", json!({}));
    assert!(given["level"].is_boolean() && given["file"].is_boolean(), "{given}");
    let target = ok(&main, "build_target", json!({}));
    assert_eq!((&target["os"], &target["arch"], &target["tauri"]), (&json!(std::env::consts::OS), &json!(std::env::consts::ARCH), &json!(tauri::VERSION)));
    assert!(target["webview"].is_string(), "{target}");
    assert_eq!(ok(&main, "deep_link_take", json!({})), Value::Null);
    crate::deep_link::put("xmpp:ann@example.org?message".into());
    assert_eq!(ok(&main, "deep_link_take", json!({})), json!("xmpp:ann@example.org?message"));
    assert_eq!(ok(&main, "deep_link_take", json!({})), Value::Null);
}

/// The files between the page and the backend's disk.
fn files(cx: &Ctx) {
    use tauri::Emitter as _;
    let app = &cx.app;
    let main = cx.main();
    let raw = |b: &[u8]| InvokeBody::Raw(b.to_vec());
    let xfer_root = app.path().app_cache_dir().unwrap().join("xfer");

    // file_put: the bytes where the backend can open them, never over another file.
    let put = |name: &[u8], body: InvokeBody| invoke_raw(&main, "file_put", body, &[("x-name", hv(name))]);
    let first = put(b"note one.txt", raw(b"hello")).unwrap().json();
    let first = std::path::PathBuf::from(first.as_str().unwrap());
    // In this process's own run folder (xfer_runs.rs, C3-1), held by its lock.
    let xfer = first.parent().unwrap().to_path_buf();
    assert_eq!(xfer.parent(), Some(xfer_root.as_path()));
    assert!(xfer.file_name().unwrap().to_string_lossy().starts_with(&format!("run-{}-", std::process::id())), "{}", xfer.display());
    assert!(xfer.join(".lock").exists());
    // The user's alone (N3-3): the folders 0700, the file 0600.
    {
        use std::os::unix::fs::PermissionsExt;
        let mode = |p: &std::path::Path| std::fs::metadata(p).unwrap().permissions().mode() & 0o777;
        assert_eq!((mode(&xfer_root), mode(&xfer), mode(&first)), (0o700, 0o700, 0o600));
    }
    assert_eq!(first, xfer.join("note one.txt"));
    assert_eq!(std::fs::read(&first).unwrap(), b"hello");
    let second = std::path::PathBuf::from(put(b"note one.txt", raw(b"again")).unwrap().json().as_str().unwrap());
    assert_eq!(second, xfer.join("note one-2.txt"));
    // A name in any script keeps its letters (a Cyrillic name is not
    // staged as one `_` a letter); x-name is
    // percent-encoded UTF-8.
    let cyr = put(b"%D0%A4%D0%BE%D1%82%D0%BE.png", raw(b"pic")).unwrap().json();
    assert_eq!(std::path::PathBuf::from(cyr.as_str().unwrap()), xfer.join("Фото.png"));
    // Android's body: a JSON array of numbers.
    let android = put(b"a.bin", InvokeBody::Json(json!([104, 105]))).unwrap().json();
    assert_eq!(std::fs::read(android.as_str().unwrap()).unwrap(), b"hi");
    // An empty file is one the page said is empty.
    let empty = invoke_raw(&main, "file_put", raw(b""), &[("x-name", hv(b"e.txt")), ("x-size", hv(b"0"))]).unwrap().json();
    assert_eq!(std::fs::read(empty.as_str().unwrap()).unwrap(), b"");
    assert!(put(b"e2.txt", raw(b"")).is_err(), "an empty body the page did not declare is refused");
    for shape in [json!(null), json!(true), json!(1), json!("bytes"), json!({ "a": 1 })] {
        assert!(put(b"x.txt", InvokeBody::Json(shape.clone())).is_err(), "{shape}");
    }
    assert_eq!(err_with(&main, "file_put", raw(b"x"), &[]), "x-name missing");
    assert_eq!(err_with(&main, "file_put", raw(b"x"), &[("x-name", hv(b"caf\xe9"))]), "x-name is not text");
    assert_eq!(err_with(&main, "file_put", raw(b"x"), &[("x-name", hv(b"a")), ("x-size", hv(b"\xff"))]), "x-size is not text");

    // file_keep, the outbox, its usage and its trim.
    let keep = |name: &[u8], b: &[u8]| invoke_raw(&main, "file_keep", raw(b), &[("x-name", hv(name))]).unwrap().json();
    let outbox = app.path().app_data_dir().unwrap().join("outbox");
    let k1 = keep(b"photo.jpg", b"12345");
    let k2 = keep(b"older.jpg", b"1234567890");
    assert_eq!(std::path::Path::new(k1.as_str().unwrap()).parent(), Some(outbox.as_path()));
    assert_eq!(ok(&main, "outbox_usage", json!({})), json!(15));
    // Just kept, on no list yet: left alone, whatever the cap.
    assert_eq!(ok(&main, "outbox_trim", json!({ "cap": 0, "keep": [] })), json!([0, 0, 15, 0]));
    for k in [&k1, &k2] {
        let old = std::time::SystemTime::now() - crate::outbox::GRACE - std::time::Duration::from_secs(1);
        std::fs::File::options().write(true).open(k.as_str().unwrap()).unwrap().set_modified(old).unwrap();
    }
    let trimmed = ok(&main, "outbox_trim", json!({ "cap": 0, "keep": [k1.clone(), "/elsewhere/x.jpg"] }));
    assert_eq!(trimmed, json!([1, 10, 5, 5]), "the copy not pending is removed, the pending one kept");
    assert!(std::path::Path::new(k1.as_str().unwrap()).exists() && !std::path::Path::new(k2.as_str().unwrap()).exists());

    // account_files_forget: the logged-out account's copy goes, whatever its age; a file elsewhere stays.
    let k3 = keep(b"mine.jpg", b"123");
    let elsewhere = app.path().app_cache_dir().unwrap().join("not-ours.txt");
    std::fs::write(&elsewhere, b"x").unwrap();
    assert_eq!(ok(&main, "account_files_forget", json!({ "acc": "ann@example.org", "paths": [k3.clone(), elsewhere], "all": false })), json!([]));
    assert!(!std::path::Path::new(k3.as_str().unwrap()).exists() && std::path::Path::new(k1.as_str().unwrap()).exists() && elsewhere.exists());

    // file_adopt: a shared file moved from the shell's incoming copy into the outbox, nothing else.
    let share = app.path().app_cache_dir().unwrap().join("incoming").join("s-1");
    std::fs::create_dir_all(&share).unwrap();
    std::fs::write(share.join("0"), b"shared video").unwrap();
    let adopted = ok(&main, "file_adopt", json!({ "path": share.join("0"), "name": "clip 1.mp4" }));
    let adopted = std::path::PathBuf::from(adopted.as_str().unwrap());
    assert_eq!(adopted.parent(), Some(outbox.as_path()));
    assert_eq!(std::fs::read(&adopted).unwrap(), b"shared video");
    assert!(!share.join("0").exists());
    assert_eq!(err(&main, "file_adopt", json!({ "path": share.join("0"), "name": "x" })), "not a shared file");
    assert_eq!(err(&main, "file_adopt", json!({ "path": k1, "name": "x" })), "not a shared file");
    std::fs::remove_file(&adopted).unwrap();

    // file_adopt_photo: a copy of the picture without what is written beside it, or as it is; the picture itself stays.
    let cases: Value = serde_json::from_str(include_str!("../../ui/test/fixtures/photo-meta.json")).unwrap();
    let case = |name: &str, of: &str| {
        use base64::Engine;
        let c = cases.as_array().unwrap().iter().find(|c| c["name"] == name).unwrap();
        base64::engine::general_purpose::STANDARD.decode(c[of].as_str().unwrap()).unwrap()
    };
    for (name, clean, out, unread) in [
        ("a phone jpeg on its side", true, "out", false),
        ("a phone jpeg on its side", false, "in", false),
        ("a clean png", true, "in", false),
        ("a phone heic", true, "out", false),
        ("a scan with an exif and a gps directory", true, "out", false),
        ("a heic with exif", true, "in", true),
        ("a heic with exif", false, "in", false),
    ] {
        std::fs::write(share.join("1"), case(name, "in")).unwrap();
        let got = ok(&main, "file_adopt_photo", json!({ "path": share.join("1"), "name": "IMG 1.jpg", "clean": clean }));
        let path = std::path::PathBuf::from(got["path"].as_str().unwrap());
        assert_eq!(path.parent(), Some(outbox.as_path()));
        assert!(std::fs::read(&path).unwrap() == case(name, out), "{name}, clean {clean}");
        assert_eq!((&got["size"], &got["unread"]), (&json!(case(name, out).len()), &json!(unread)));
        assert!(std::fs::read(share.join("1")).unwrap() == case(name, "in"), "the picture stays");
        std::fs::remove_file(&path).unwrap();
    }
    // A raw's own JPEG, clean; nothing for any other file, and none from outside.
    let dng = case("a dng, broken", "in");
    std::fs::write(share.join("1"), &dng).unwrap();
    assert!(invoke(&main, "file_photo_jpeg", json!({ "path": share.join("1") })).unwrap().raw() == case("a dng, broken", "jpeg"));
    assert!(std::fs::read(share.join("1")).unwrap() == dng, "the raw stays as it was");
    std::fs::write(share.join("1"), case("a phone heic", "in")).unwrap();
    assert!(invoke(&main, "file_photo_jpeg", json!({ "path": share.join("1") })).unwrap().raw().is_empty());
    assert_eq!(err(&main, "file_photo_jpeg", json!({ "path": k1 })), "not a shared file");
    // Of no told type: by its first bytes. A picture is copied as above, anything else moved.
    std::fs::write(share.join("1"), case("a phone heic", "in")).unwrap();
    let got = ok(&main, "file_adopt_photo", json!({ "path": share.join("1"), "name": "photo", "clean": true, "unsure": true }));
    assert!(std::fs::read(got["path"].as_str().unwrap()).unwrap() == case("a phone heic", "out"));
    assert!(got["moved"].is_null() && share.join("1").exists());
    std::fs::remove_file(got["path"].as_str().unwrap()).unwrap();
    std::fs::write(share.join("1"), b"just words").unwrap();
    let got = ok(&main, "file_adopt_photo", json!({ "path": share.join("1"), "name": "notes", "clean": true, "unsure": true }));
    assert_eq!((&got["size"], &got["unread"], &got["moved"]), (&json!(10), &json!(false), &json!(true)));
    assert_eq!(std::fs::read(got["path"].as_str().unwrap()).unwrap(), b"just words");
    assert!(!share.join("1").exists());
    std::fs::remove_file(got["path"].as_str().unwrap()).unwrap();
    std::fs::write(share.join("1"), b"x").unwrap();
    assert_eq!(err(&main, "file_adopt_photo", json!({ "path": k1, "name": "x", "clean": true })), "not a shared file");
    std::fs::remove_file(share.join("1")).unwrap();

    // A download: a scratch path, the backend writes it, file_take collects and removes.
    let scratch = ok(&main, "file_scratch", json!({ "name": "dl.bin" }));
    let scratch = std::path::PathBuf::from(scratch.as_str().unwrap());
    assert_eq!(scratch.parent(), Some(xfer.as_path()));
    std::fs::write(&scratch, b"downloaded").unwrap();
    assert_eq!(invoke(&main, "file_take", json!({ "path": scratch })).unwrap().raw(), b"downloaded");
    assert!(!scratch.exists());
    assert!(err(&main, "file_take", json!({ "path": scratch })).contains("dl"), "a file already taken");
    assert_eq!(err(&main, "file_take", json!({ "path": "/etc/passwd" })), "not a transfer path");

    // file_drop: what file_put left, removed; gone already is fine; nothing outside.
    ok(&main, "file_drop", json!({ "path": first }));
    assert!(!first.exists());
    ok(&main, "file_drop", json!({ "path": first }));
    std::fs::create_dir_all(xfer.join("sub")).unwrap();
    assert!(err(&main, "file_drop", json!({ "path": xfer.join("sub") })).contains("sub"));
    assert_eq!(err(&main, "file_drop", json!({ "path": "/tmp/x" })), "not a transfer path");

    // file_save, quietly: into the downloads folder; then opened.
    let saved = invoke_raw(&main, "file_save", raw(b"keep me"), &[("x-name", hv(b"report.pdf")), ("x-quiet", hv(b"1"))]).unwrap().json();
    let saved = std::path::PathBuf::from(saved.as_str().unwrap());
    assert_eq!(saved.file_name().unwrap(), "report.pdf");
    assert_eq!(std::fs::read(&saved).unwrap(), b"keep me");
    ok(&main, "file_open", json!({ "path": saved }));
    // Opened by the path it resolves to, never the spelling sent (B1-H1).
    let real = std::fs::canonicalize(&saved).unwrap().to_string_lossy().into_owned();
    until("the opener", || opened().contains(&real));
    // A kind never opened is saved quietly into a folder of its own, not
    // beside the installers in Downloads (B1-L4), and not opened.
    let program = invoke_raw(&main, "file_save", raw(b"MZ"), &[("x-name", hv(b"version.dll")), ("x-quiet", hv(b"1"))]).unwrap().json();
    let program = std::path::PathBuf::from(program.as_str().unwrap());
    assert_eq!(program.parent(), Some(saved.parent().unwrap().join("another.im").as_path()));
    assert!(err(&main, "file_open", json!({ "path": program })).starts_with(crate::open::NOT_OPENED));
    assert!(err(&main, "file_open", json!({ "path": "/etc/passwd" })).len() > 0);
    // A link to nothing in Downloads under the same name is a name taken,
    // never written through.
    let target = std::path::PathBuf::from(std::env::var("HOME").unwrap()).join("planted-target.desktop");
    let _ = std::fs::remove_file(&target);
    std::os::unix::fs::symlink(&target, saved.with_file_name("notes.txt")).unwrap();
    let beside = invoke_raw(&main, "file_save", raw(b"[Desktop Entry]"), &[("x-name", hv(b"notes.txt")), ("x-quiet", hv(b"1"))]).unwrap().json();
    assert_eq!(std::path::Path::new(beside.as_str().unwrap()).file_name().unwrap(), "notes-2.txt");
    assert!(!target.exists(), "nothing written through the link");

    // file_begin + file_append: a file handed over in pieces, each where the
    // last one ended; a piece out of order, or a path elsewhere, refused.
    let begun = ok(&main, "file_begin", json!({ "place": "outbox", "name": "big clip.mp4" }));
    let begun = std::path::PathBuf::from(begun.as_str().unwrap());
    assert_eq!(begun.parent(), Some(outbox.as_path()));
    let enc = |p: &std::path::Path| {
        p.to_string_lossy().bytes().map(|b| if b.is_ascii_alphanumeric() || b == b'/' || b == b'.' || b == b'_' || b == b'-' { (b as char).to_string() } else { format!("%{b:02X}") }).collect::<String>()
    };
    let append = |p: &std::path::Path, at: &str, b: InvokeBody| {
        invoke_raw(&main, "file_append", b, &[("x-path", hv(enc(p).as_bytes())), ("x-offset", hv(at.as_bytes()))])
            .map_err(|e| e.as_str().map(str::to_owned).unwrap_or_else(|| e.to_string()))
    };
    append(&begun, "0", raw(b"first ")).unwrap();
    append(&begun, "6", raw(b"second")).unwrap();
    assert!(append(&begun, "6", raw(b"again")).unwrap_err().contains("12 bytes so far, not 6"), "a piece sent twice");
    // Android's body: a JSON array of numbers.
    append(&begun, "12", InvokeBody::Json(json!([33]))).unwrap();
    assert_eq!(std::fs::read(&begun).unwrap(), b"first second!");
    assert_eq!(append(std::path::Path::new("/tmp/elsewhere"), "0", raw(b"x")).unwrap_err(), "not a transfer path");
    assert_eq!(err(&main, "file_begin", json!({ "place": "home", "name": "x" })), "no such place: home");
    // Only a file file_begin started takes pieces, and only until file_end:
    // a kept copy a Retry sends from is not one.
    assert_eq!(append(std::path::Path::new(k1.as_str().unwrap()), "5", raw(b"x")).unwrap_err(), "not a file being written");
    ok(&main, "file_end", json!({ "path": begun }));
    assert_eq!(append(&begun, "13", raw(b"x")).unwrap_err(), "not a file being written");
    // An ended outbox file is a sent copy: file_drop leaves it alone.
    assert_eq!(err(&main, "file_drop", json!({ "path": begun })), "not a transfer path");
    assert!(begun.exists());
    std::fs::remove_file(&begun).unwrap();
    // A piecewise write into the outbox that failed is dropped whole.
    let partial = std::path::PathBuf::from(ok(&main, "file_begin", json!({ "place": "outbox", "name": "half.mp4" })).as_str().unwrap().to_owned());
    append(&partial, "0", raw(b"half of it")).unwrap();
    ok(&main, "file_drop", json!({ "path": partial }));
    assert!(!partial.exists(), "the partial is gone");
    assert_eq!(append(&partial, "0", raw(b"x")).unwrap_err(), "not a file being written");

    // file_save_from, quietly: a file in the transfer folder moved into the
    // downloads folder, never over what is there; then opened. Nothing
    // outside the transfer folder is taken.
    let staged = ok(&main, "file_begin", json!({ "place": "xfer", "name": "big.bin" }));
    let staged = std::path::PathBuf::from(staged.as_str().unwrap());
    std::fs::write(&staged, b"large bytes").unwrap();
    let moved = ok(&main, "file_save_from", json!({ "path": staged, "name": "report.pdf", "quiet": true }));
    let moved = std::path::PathBuf::from(moved.as_str().unwrap());
    assert_eq!(moved.file_name().unwrap(), "report-2.pdf", "report.pdf is taken by the save above");
    assert_eq!(std::fs::read(&moved).unwrap(), b"large bytes");
    assert!(!staged.exists(), "moved, not copied");
    ok(&main, "file_open", json!({ "path": moved }));
    assert_eq!(err(&main, "file_save_from", json!({ "path": "/etc/passwd", "name": "p", "quiet": true })), "not a transfer path");
    assert!(err(&main, "file_save_from", json!({ "path": staged, "name": "p", "quiet": true })).contains("not a file"));

    // "Save all" into a folder the reader picked (file_pick_folder, whose
    // chooser is not run here, as the save dialog's below): each file under
    // a name nothing there has, by bytes or moved, never over what is there;
    // a folder the page was never given is refused.
    let picked = app.path().app_cache_dir().unwrap().join("picked-folder");
    std::fs::create_dir_all(&picked).unwrap();
    std::fs::write(picked.join("pond.png"), b"already here").unwrap();
    let id = app.state::<crate::files::Folders>().add(picked.clone());
    let into = std::path::PathBuf::from(
        invoke_raw(&main, "file_save", InvokeBody::Raw(b"one".to_vec()), &[("x-name", hv(b"pond.png")), ("x-folder", hv(id.as_bytes()))]).unwrap().json().as_str().unwrap(),
    );
    assert_eq!(into, picked.join("pond-2.png"));
    assert_eq!(std::fs::read(picked.join("pond.png")).unwrap(), b"already here");
    let staged = std::path::PathBuf::from(ok(&main, "file_begin", json!({ "place": "xfer", "name": "two.bin" })).as_str().unwrap().to_owned());
    std::fs::write(&staged, b"two").unwrap();
    let moved = ok(&main, "file_save_from", json!({ "path": staged, "name": "pond.png", "folder": id }));
    assert_eq!(moved, json!(picked.join("pond-3.png")));
    assert_eq!(std::fs::read(picked.join("pond-3.png")).unwrap(), b"two");
    assert!(!staged.exists());
    ok(&main, "file_open", json!({ "path": picked.join("pond-3.png") }));
    let staged = std::path::PathBuf::from(ok(&main, "file_begin", json!({ "place": "xfer", "name": "three.bin" })).as_str().unwrap().to_owned());
    std::fs::write(&staged, b"three").unwrap();
    assert_eq!(err(&main, "file_save_from", json!({ "path": staged, "name": "x", "folder": "/etc" })), "no such folder");
    assert!(invoke_raw(&main, "file_save", InvokeBody::Raw(b"x".to_vec()), &[("x-name", hv(b"x")), ("x-folder", hv(b"folder-99"))]).is_err());
    std::fs::remove_file(&staged).unwrap();
    std::fs::remove_dir_all(&picked).unwrap();

    // file_save through the plugin's save dialog is not run here: the
    // dialog is parented to the window through its X11 or Wayland handle,
    // which a broadway window has not (gdk_x11_window_get_xid on it
    // aborts). The Flatpak's portal dialog is (`portal_save`).

    // Files dropped on the window: the stages told to its page, the files
    // read back once.
    let drops = hear(app, crate::files::DROP_EVENT);
    let dropped = std::path::PathBuf::from(std::env::var("HOME").unwrap()).join("dropped.txt");
    std::fs::write(&dropped, b"dropped bytes").unwrap();
    let window = main.as_ref().window();
    let at = tauri::PhysicalPosition::new(10.0, 10.0);
    // No drop yet: the page cannot bring its window forward at will.
    assert_eq!(ok(&main, "window_drop_raise", json!({})), json!(false));
    crate::files::on_drag_drop(&window, &tauri::DragDropEvent::Enter { paths: vec![dropped.clone()], position: at });
    assert_eq!(next(&drops), json!({ "stage": "enter" }));
    crate::files::on_drag_drop(&window, &tauri::DragDropEvent::Over { position: at });
    crate::files::on_drag_drop(&window, &tauri::DragDropEvent::Drop { paths: vec![dropped.clone(), "/nonexistent/x".into()], position: at });
    assert_eq!(next(&drops), json!({ "stage": "drop", "paths": [dropped], "sizes": [13] }));
    // The drop gave the page a file: one raise for it (none when the window
    // is in front already), and no second.
    let _ = ok(&main, "window_drop_raise", json!({}));
    assert_eq!(ok(&main, "window_drop_raise", json!({})), json!(false), "once per drop");
    assert_eq!(invoke(&main, "file_dropped", json!({ "path": dropped })).unwrap().raw(), b"dropped bytes");
    assert!(invoke(&main, "file_dropped", json!({ "path": dropped })).is_err(), "read back once");
    // A folder is never noted, and counted for the page to refuse at once.
    let folder = dropped.parent().unwrap().to_path_buf();
    crate::files::on_drag_drop(&window, &tauri::DragDropEvent::Drop { paths: vec![folder.clone()], position: at });
    assert_eq!(next(&drops), json!({ "stage": "drop", "paths": [], "folders": 1, "sizes": [] }));
    assert_eq!(ok(&main, "window_drop_raise", json!({})), json!(false), "a folder alone gave the page nothing");
    assert!(invoke(&main, "file_dropped", json!({ "path": folder })).is_err(), "a folder is not read");
    // A large one held instead: copied beside the shared files, by its path,
    // for file_adopt to move into the outbox; the user's own file stays.
    crate::files::on_drag_drop(&window, &tauri::DragDropEvent::Drop { paths: vec![dropped.clone()], position: at });
    assert_eq!(next(&drops), json!({ "stage": "drop", "paths": [dropped], "sizes": [13] }));
    let held = ok(&main, "file_dropped_hold", json!({ "path": dropped }));
    assert_eq!(held["size"], json!(13));
    let held_path = std::path::PathBuf::from(held["path"].as_str().unwrap());
    assert_eq!(held_path.parent().and_then(|d| d.parent()), Some(app.path().app_cache_dir().unwrap().join("incoming").as_path()));
    assert_eq!(std::fs::read(&held_path).unwrap(), b"dropped bytes");
    assert!(dropped.exists(), "the user's file stays");
    assert!(invoke(&main, "file_dropped_hold", json!({ "path": dropped })).is_err(), "held once");
    let adopted = ok(&main, "file_adopt", json!({ "path": held_path, "name": "dropped.txt" }));
    assert_eq!(std::fs::read(adopted.as_str().unwrap()).unwrap(), b"dropped bytes");
    assert!(!held_path.parent().unwrap().exists(), "its emptied folder goes with it (M1)");
    std::fs::remove_file(adopted.as_str().unwrap()).unwrap();
    // One taken back out of the tray unsent: released, copy and folder.
    crate::files::on_drag_drop(&window, &tauri::DragDropEvent::Drop { paths: vec![dropped.clone()], position: at });
    let _ = next(&drops);
    let held = ok(&main, "file_dropped_hold", json!({ "path": dropped }));
    let held_path = std::path::PathBuf::from(held["path"].as_str().unwrap());
    ok(&main, "file_dropped_release", json!({ "path": held_path }));
    assert!(!held_path.parent().unwrap().exists(), "nothing left under incoming");
    ok(&main, "file_dropped_release", json!({ "path": held_path }));
    assert_eq!(err(&main, "file_dropped_release", json!({ "path": dropped })), "not a held drop");
    let share_dir = app.path().app_cache_dir().unwrap().join("incoming").join("s-9");
    std::fs::create_dir_all(&share_dir).unwrap();
    std::fs::write(share_dir.join("0"), b"a share").unwrap();
    assert_eq!(err(&main, "file_dropped_release", json!({ "path": share_dir.join("0") })), "not a held drop");
    // At start, every held drop of an earlier run goes, and nothing else
    // (a pid past the kernel's largest: no such process).
    let stale = app.path().app_cache_dir().unwrap().join("incoming").join("drop-4194999-1");
    std::fs::create_dir_all(&stale).unwrap();
    std::fs::write(stale.join("0"), b"left over").unwrap();
    crate::files::sweep_dropped(app);
    assert!(!stale.exists() && share_dir.join("0").exists());
    std::fs::remove_dir_all(&share_dir).unwrap();
    crate::files::on_drag_drop(&window, &tauri::DragDropEvent::Leave);
    assert_eq!(next(&drops), json!({ "stage": "leave" }));
    quiet(&drops);
    let _ = app.emit("unused", ());

    // sticker_webp: a picture as a WebP sticker, raw and as Android's
    // numbers; anything else an error the page keeps the original on.
    let mut png = Vec::new();
    {
        use image::ImageEncoder as _;
        image::codecs::png::PngEncoder::new(&mut png).write_image(&[255, 0, 0, 255].repeat(4), 2, 2, image::ExtendedColorType::Rgba8).unwrap();
    }
    let webp = invoke_raw(&main, "sticker_webp", raw(&png), &[]).unwrap().raw();
    assert!(webp.starts_with(b"RIFF") && &webp[8..12] == b"WEBP");
    let numbers = InvokeBody::Json(json!(png.iter().map(|&b| u64::from(b)).collect::<Vec<_>>()));
    assert_eq!(invoke_raw(&main, "sticker_webp", numbers, &[]).unwrap().raw(), webp);
    assert!(invoke_raw(&main, "sticker_webp", raw(b"<svg/>"), &[]).is_err());
    assert!(invoke_raw(&main, "sticker_webp", raw(&png[..20]), &[]).is_err());
}

/// The state sign-in's loopback, and the system browser for links.
fn sso_and_links(cx: &Ctx) {
    use std::io::{Read as _, Write as _};
    let main = cx.main();
    assert_eq!(err(&main, "sso_wait", json!({})), "no sign-in is waiting");
    assert_eq!(err(&main, "sso_expect", json!({ "state": "s" })), "no sign-in is listening");

    // Listened for with no state, named after (an OAuth sign-in), then the
    // browser's redirect comes back.
    let uri = ok(&main, "sso_listen", json!({ "state": "" }));
    let uri = uri.as_str().unwrap().to_owned();
    assert!(uri.starts_with("http://127.0.0.1:") && uri.ends_with("/callback"), "{uri}");
    ok(&main, "sso_expect", json!({ "state": "s1" }));
    let port: u16 = uri.trim_start_matches("http://127.0.0.1:").trim_end_matches("/callback").parse().unwrap();
    let browser = std::thread::spawn(move || {
        let mut s = std::net::TcpStream::connect(("127.0.0.1", port)).unwrap();
        s.write_all(b"GET /callback?state=s1&code=abc HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n").unwrap();
        let mut page = String::new();
        let _ = s.read_to_string(&mut page);
        page
    });
    assert_eq!(ok(&main, "sso_wait", json!({})), json!(format!("{uri}?state=s1&code=abc")));
    assert!(browser.join().unwrap().contains("Signed in."));

    // A second listen gives up the first; a cancel ends the wait.
    ok(&main, "sso_listen", json!({ "state": "s2" }));
    ok(&main, "sso_listen", json!({ "state": "s3" }));
    let w = main.clone();
    let canceller = std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(300));
        ok(&w, "sso_cancel", json!({}));
    });
    assert_eq!(err(&main, "sso_wait", json!({})), "The sign-in took too long, or was cancelled. Start it again.");
    canceller.join().unwrap();

    // The system browser: http and https only for a sign-in; a link's check.
    assert_eq!(err(&main, "sso_open", json!({ "url": "ftp://example.org/" })), "only http and https");
    ok(&main, "sso_open", json!({ "url": "https://sso.example.org/authorize?x=1" }));
    ok(&main, "link_open", json!({ "url": "mailto:ann@example.org" }));
    assert!(!err(&main, "link_open", json!({ "url": "javascript:alert(1)" })).is_empty());
    until("the opener", || {
        let o = opened();
        o.contains(&"https://sso.example.org/authorize?x=1".to_owned()) && o.contains(&"mailto:ann@example.org".to_owned())
    });
}

/// The store's device key and presence key, in the credential store.
fn keys(cx: &Ctx) {
    use base64::Engine as _;
    let main = cx.main();
    let b64 = |v: &Value| base64::engine::general_purpose::STANDARD.decode(v.as_str().unwrap()).unwrap();

    // The store's own names, and the ones from before.
    const SVC: &str = "im.another.desktop";
    let k1_own = crate::profile::store_scoped("message-store-device-key");
    let k2_own = crate::profile::store_scoped("message-store-presence-key");
    assert!(k1_own.starts_with("message-store-device-key.store."), "{k1_own}");
    let (k1_old, k2_old) = ("message-store-device-key", "message-store-presence-key");
    // The names 0.7.5-rc1 gave the store: the
    // data directory as spelled. tools/coverage-shell-all.sh reaches the
    // home's data directory through a link, so the store's own name, over
    // the directory resolved, is another.
    let k1_rc1 = crate::profile::rc1_scoped("message-store-device-key");
    let k2_rc1 = crate::profile::rc1_scoped("message-store-presence-key");
    assert_ne!(k1_rc1, k1_own, "XDG_DATA_HOME is not reached through a link here");

    assert_eq!(ok(&main, "device_key_probe", json!({})), json!(true));
    assert_eq!(ok(&main, "device_key_read", json!({})), Value::Null);
    // Another install's store, keyed before the scoping: left as it is by everything below.
    store::put(SVC, k1_old, Some(&[0x1e; 32]));
    let made = ok(&main, "device_key_create", json!({}));
    assert_eq!(b64(&made).len(), crate::device_key::KEY_LEN);
    assert_eq!(store::kept(SVC, &k1_own), Some(b64(&made)));
    assert_eq!(store::kept(SVC, k1_old), Some(vec![0x1e; 32]));
    assert_eq!(ok(&main, "device_key_read", json!({})), made);
    // Asked again: the kept key, never a new one over it.
    assert_eq!(ok(&main, "device_key_create", json!({})), made);
    ok(&main, "device_key_delete", json!({}));
    assert_eq!(store::kept(SVC, k1_old), Some(vec![0x1e; 32]), "the old entry is never removed");
    // A store keyed under the old name still opens with it.
    let old = ok(&main, "device_key_read", json!({}));
    assert_eq!(b64(&old), vec![0x1e; 32]);
    // A store keyed by rc1: its name before the oldest, and left by a delete.
    store::put(SVC, &k1_rc1, Some(&[0xc1; 32]));
    assert_eq!(b64(&ok(&main, "device_key_read", json!({}))), vec![0xc1; 32]);
    ok(&main, "device_key_delete", json!({}));
    assert_eq!(store::kept(SVC, &k1_rc1), Some(vec![0xc1; 32]), "rc1's entry is never removed");
    assert_eq!(store::kept(SVC, k1_old), Some(vec![0x1e; 32]));
    // Asked for a key, the one kept under rc1's name is no reason to make none:
    // the store's own entry gets one, rc1's stays.
    let mine = ok(&main, "device_key_create", json!({}));
    assert_eq!(store::kept(SVC, &k1_own), Some(b64(&mine)));
    assert_eq!(store::kept(SVC, &k1_rc1), Some(vec![0xc1; 32]));
    ok(&main, "device_key_delete", json!({}));
    assert_eq!(store::kept(SVC, &k1_own), None);
    store::put(SVC, &k1_rc1, None);
    store::put(SVC, k1_old, None);
    assert_eq!(ok(&main, "device_key_read", json!({})), Value::Null);
    ok(&main, "device_key_delete", json!({}));
    // The empty item a Secret Service left when it refused the key as
    // text (issue #198): refused unless the page says the store is plaintext,
    // then a new key over it.
    store::put(SVC, &k1_own, Some(&[]));
    assert!(err(&main, "device_key_create", json!({})).contains("0 bytes"));
    assert!(err(&main, "device_key_create", json!({ "plain": false })).contains("not written over"));
    assert_eq!(store::kept(SVC, &k1_own), Some(vec![]));
    let healed = ok(&main, "device_key_create", json!({ "plain": true }));
    assert_eq!(store::kept(SVC, &k1_own), Some(b64(&healed)));
    assert_eq!(ok(&main, "device_key_read", json!({})), healed);
    assert_eq!(ok(&main, "device_key_create", json!({ "plain": true })), healed, "a key is never written over");
    ok(&main, "device_key_delete", json!({}));
    // A locked store: no key to be had, and said so.
    store::fail(1);
    assert_eq!(ok(&main, "device_key_probe", json!({})), json!(false));
    assert!(err(&main, "device_key_read", json!({})).contains("locked"));
    assert!(err(&main, "device_key_delete", json!({})).contains("locked"));
    store::fail(2);
    assert!(err(&main, "device_key_create", json!({})).contains("Secret Service"));
    store::fail(3);
    assert!(!err(&main, "device_key_read", json!({})).is_empty());
    store::fail(0);

    assert_eq!(ok(&main, "presence_key_probe", json!({})), json!({ "available": true, "hardware": false, "kind": "secret-service" }));
    assert_eq!(ok(&main, "presence_key_read", json!({ "reason": "unlock" })), Value::Null);
    store::put(SVC, k2_old, Some(&[0x2e; 32]));
    // A store split before the scoping opens with the old K2.
    let old = ok(&main, "presence_key_read", json!({ "reason": "unlock" }));
    assert_eq!(b64(&old["key"]), vec![0x2e; 32]);
    let k2 = ok(&main, "presence_key_create", json!({ "reason": "unlock" }));
    assert_eq!(k2["prompted"], json!(false), "nobody was asked: the page must not take it as the person's");
    assert_eq!(b64(&k2["key"]).len(), 32);
    assert_ne!(b64(&k2["key"]), vec![0x2e; 32]);
    assert_eq!(store::kept(SVC, &k2_own), Some(b64(&k2["key"])));
    assert_eq!(store::kept(SVC, k2_old), Some(vec![0x2e; 32]));
    assert_eq!(ok(&main, "presence_key_read", json!({ "reason": "unlock" })), k2);
    // Kept: handed back, unless the page says it replaces it.
    assert_eq!(ok(&main, "presence_key_create", json!({ "reason": "unlock" })), k2);
    let k2 = ok(&main, "presence_key_create", json!({ "reason": "unlock", "replace": true }));
    assert_eq!(store::kept(SVC, &k2_own), Some(b64(&k2["key"])));
    ok(&main, "presence_key_delete", json!({}));
    assert_eq!(store::kept(SVC, k2_old), Some(vec![0x2e; 32]), "the old entry is never removed");
    // A store split by rc1: its K2 before the oldest, and left by a delete.
    store::put(SVC, &k2_rc1, Some(&[0xc2; 32]));
    assert_eq!(b64(&ok(&main, "presence_key_read", json!({ "reason": "unlock" }))["key"]), vec![0xc2; 32]);
    ok(&main, "presence_key_delete", json!({}));
    assert_eq!(store::kept(SVC, &k2_rc1), Some(vec![0xc2; 32]), "rc1's entry is never removed");
    assert_eq!(store::kept(SVC, k2_old), Some(vec![0x2e; 32]));
    store::put(SVC, &k2_rc1, None);
    store::put(SVC, k2_old, None);
    assert_eq!(ok(&main, "presence_key_read", json!({ "reason": "unlock" })), Value::Null);
    store::fail(1);
    assert_eq!(ok(&main, "presence_key_probe", json!({})), json!({ "available": false, "hardware": false, "kind": "none" }));
    assert!(err(&main, "presence_key_read", json!({ "reason": "r" })).contains("locked"));
    store::fail(3);
    assert!(!err(&main, "presence_key_create", json!({ "reason": "r" })).is_empty());
    store::fail(0);
}

/// The delivery sheet's two settings: hide on close (the tray's "Stay
/// connected", carried over from background.json at start) and autostart.
fn background(cx: &Ctx) {
    let main = cx.main();
    let entry = std::path::PathBuf::from(std::env::var("XDG_CONFIG_HOME").unwrap()).join("autostart").join("im.another.messenger.desktop");
    let config = cx.app.path().app_config_dir().unwrap().join("background.json");
    let s = ok(&main, "background_status", json!({}));
    assert_eq!(s["hide_on_close"], json!(true), "the old setting carried over into the tray's: {s}");
    // Never set: off, nothing written, nothing kept (never on by default;
    // nor once the tray icon is shown, `tray` below).
    assert_eq!((s["autostart"].clone(), s["autostart_stale"].clone()), (json!(false), json!(false)), "{s}");
    assert_eq!(s["autostart_available"], json!(true));
    assert_eq!(s["notifications_off"], json!(false));
    assert!(!entry.exists());
    let kept: Value = serde_json::from_slice(&std::fs::read(&config).unwrap()).unwrap();
    assert_eq!(kept.get("autostart"), None, "{kept}");
    let exe = std::env::current_exe().unwrap();
    let s = ok(&main, "background_set", json!({ "autostart": true }));
    let text = std::fs::read_to_string(&entry).unwrap();
    assert!(text.contains(&format!("Exec={} --background", exe.display())), "{text}");
    assert_eq!(s["autostart"], json!(true));
    assert_eq!(s["autostart_stale"], json!(false));
    // An entry left by an AppImage's mount, gone since: on, and stale.
    std::fs::write(&entry, "[Desktop Entry]\nType=Application\nExec=/tmp/.mount_gone/usr/bin/anotherim --background\n").unwrap();
    let s = ok(&main, "background_status", json!({}));
    assert_eq!((s["autostart"].clone(), s["autostart_stale"].clone()), (json!(true), json!(true)), "{s}");
    let s = ok(&main, "background_set", json!({ "autostart": true }));
    assert_eq!(s["autostart_stale"], json!(false), "written afresh: {s}");
    // The next start points a stale one at this copy by itself.
    std::fs::write(&entry, "[Desktop Entry]\nType=Application\nExec=/tmp/.mount_gone/usr/bin/anotherim --background\n").unwrap();
    crate::background::at_start(&cx.app);
    let s = ok(&main, "background_status", json!({}));
    assert_eq!((s["autostart"].clone(), s["autostart_stale"].clone()), (json!(true), json!(false)), "{s}");
    assert!(std::fs::read_to_string(&entry).unwrap().contains(&format!("Exec={} --background", exe.display())));
    let s = ok(&main, "background_set", json!({ "autostart": false }));
    assert_eq!(s["autostart"], json!(false));
    assert!(!entry.exists());
    // Turned off, it stays off at the next start.
    crate::background::at_start(&cx.app);
    assert!(!entry.exists(), "the person's off is kept");
    // On as 0.8 recorded it by default, its entry removed: not written back.
    crate::background::default_autostart_of_08(&cx.app);
    crate::background::at_start(&cx.app);
    assert!(!entry.exists(), "an autostart the person did not choose is not written back");
    // Turned on by the person, its entry removed: written back.
    ok(&main, "background_set", json!({ "autostart": true }));
    let kept: Value = serde_json::from_slice(&std::fs::read(&config).unwrap()).unwrap();
    assert_eq!(kept["autostart_chosen"], json!(true), "{kept}");
    std::fs::remove_file(&entry).unwrap();
    crate::background::at_start(&cx.app);
    assert!(entry.exists(), "the person's on is written back");
    ok(&main, "background_set", json!({ "autostart": false }));
    assert!(!entry.exists());
    // Removing what is not there is fine.
    ok(&main, "background_set", json!({ "autostart": false }));
    let s = ok(&main, "background_set", json!({ "hideOnClose": false }));
    assert_eq!(s["hide_on_close"], json!(false));
    assert_eq!(ok(&main, "tray_status", json!({}))["stay_connected"], json!(false));
    let s = ok(&main, "background_set", json!({ "hideOnClose": true }));
    assert_eq!(s["hide_on_close"], json!(true));
    let kept: Value = serde_json::from_slice(&std::fs::read(&config).unwrap()).unwrap();
    assert_eq!(kept["autostart"], json!(false));
}

/// Desktop notices over org.freedesktop.Notifications, and their clicks.
fn notices(cx: &Ctx) {
    let app = &cx.app;
    let main = cx.main();
    // A picture: the smallest PNG there is.
    const PNG: &str = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
    let key = "Ann@Example.org\u{1f}Bob@Example.org/Phone";
    let norm = "ann@example.org\u{1f}bob@example.org/Phone";
    let shown = |n: usize| {
        until("the notice", || cx.notices.shown.lock().unwrap().len() >= n);
        cx.notices.shown.lock().unwrap()[n - 1].clone()
    };
    ok(&main, "notify_show", json!({ "key": key, "title": "Bob", "body": "<b>tea</b> & cake", "icon": format!("data:image/png;base64,{PNG}"), "silent": true }));
    let first = shown(1);
    assert_eq!((first.replaces, first.summary.as_str(), first.body.as_str()), (0, "Bob", "&lt;b&gt;tea&lt;/b&gt; &amp; cake"));
    assert_eq!((first.urgency, first.quiet), (0, true));
    let image = first.image.clone().expect("the chat's picture beside it");
    assert!(std::path::Path::new(&image).starts_with(app.path().app_cache_dir().unwrap().join("notify-icons")));
    // The same chat again, its notice replaced, with the same picture and
    // then with none (a URL that is not a picture).
    ok(&main, "notify_show", json!({ "key": norm, "title": "Bob", "body": "two", "icon": format!("data:image/png;base64,{PNG}") }));
    let second = shown(2);
    assert_eq!((second.replaces, second.urgency, second.quiet, second.image.as_deref()), (first.id, 1, false, Some(image.as_str())));
    // The page's sound plays (Linux never holds it back, only Windows'
    // quiet state does), and a Reply box's words, Windows' alone,
    // change nothing here.
    let sound = ok(&main, "notify_show", json!({ "key": norm, "title": "Bob", "body": "three", "icon": "data:text/plain,hi", "replyLabel": "Reply", "replyHint": "Write a message…" }));
    assert_eq!(sound, json!(true));
    assert_eq!(shown(3).image, None);
    ok(&main, "notify_withdraw", json!({ "key": key }));
    assert_eq!(*cx.notices.closed.lock().unwrap(), vec![first.id]);
    ok(&main, "notify_withdraw", json!({ "key": key }));
    assert_eq!(cx.notices.closed.lock().unwrap().len(), 1, "nothing up, nothing withdrawn");

    // A click on a notice: the main window up and the page told the chat.
    let clicks = hear(app, "notification://activated");
    ok(&main, "notify_show", json!({ "key": key, "title": "Bob", "body": "four" }));
    let up = shown(4);
    main.hide().unwrap();
    until("hidden", || !main.is_visible().unwrap());
    cx.bus.emit_signal(None::<&str>, "/org/freedesktop/Notifications", "org.freedesktop.Notifications", "ActionInvoked", &(999u32, "default")).unwrap();
    // The server's activation token first (spec 1.2), kept for the click
    // and handed to the window's present (activation.rs; X11's here).
    cx.bus.emit_signal(None::<&str>, "/org/freedesktop/Notifications", "org.freedesktop.Notifications", "ActivationToken", &(up.id, "notice-token_TIME42")).unwrap();
    cx.bus.emit_signal(None::<&str>, "/org/freedesktop/Notifications", "org.freedesktop.Notifications", "ActionInvoked", &(up.id, "default")).unwrap();
    let (acc, jid) = norm.split_once('\u{1f}').unwrap();
    assert_eq!(next(&clicks), json!({ "key": norm, "acc": acc, "jid": jid }));
    until("shown", || main.is_visible().unwrap());
    // Dismissed by the person: forgotten, so a withdraw has nothing to close.
    cx.bus.emit_signal(None::<&str>, "/org/freedesktop/Notifications", "org.freedesktop.Notifications", "NotificationClosed", &(up.id, 2u32)).unwrap();
    cx.bus.emit_signal(None::<&str>, "/org/freedesktop/Notifications", "org.freedesktop.Notifications", "Other", &(1u32,)).unwrap();
    std::thread::sleep(Duration::from_millis(300));
    ok(&main, "notify_withdraw", json!({ "key": key }));
    assert_eq!(cx.notices.closed.lock().unwrap().len(), 1);
    quiet(&clicks);

    // A server that refuses.
    cx.notices.refuse.store(true, Ordering::SeqCst);
    assert!(err(&main, "notify_show", json!({ "key": key, "title": "Bob", "body": "five" })).starts_with("Notify failed"));
    cx.notices.refuse.store(false, Ordering::SeqCst);
}

/// The UnifiedPush connector: registering with a distributor, its
/// endpoint, and a push opened, worded and shown as a notice.
fn pushes(cx: &Ctx) {
    use base64::Engine as _;
    let app = &cx.app;
    let main = cx.main();
    let s = ok(&main, "unifiedpush_status", json!({}));
    assert_eq!((s["available"].clone(), s["distributor"].clone(), s["endpoint"].clone()), (json!(false), json!(""), json!("")));
    let public = cx.keys.public().unwrap();
    assert_eq!(s["envelope_key"], json!(public.envelope_key));
    assert_eq!(s["p256dh"], json!(public.p256dh));
    assert_eq!(err(&main, "unifiedpush_register", json!({ "vapid": "BKEY" })), "no UnifiedPush distributor is running");

    let dist = Distributor::default();
    cx.keep(serve("org.unifiedpush.Distributor.fake", "/org/unifiedpush/Distributor", dist.clone()));
    let s = ok(&main, "unifiedpush_status", json!({}));
    assert_eq!((s["available"].clone(), s["distributor"].clone()), (json!(true), json!("org.unifiedpush.Distributor.fake")));
    let endpoints = hear(app, "unifiedpush://endpoint");
    ok(&main, "unifiedpush_register", json!({ "vapid": "BKEY" }));
    let reg = dist.registered.lock().unwrap()[0].clone();
    assert_eq!(reg.get("service").map(String::as_str), Some("im.another.messenger"));
    assert_eq!(reg.get("token").map(String::as_str), Some("anotherim-test"));
    assert_eq!(reg.get("vapid").map(String::as_str), Some("BKEY"));
    quiet(&endpoints);

    // The connector, as the distributor calls it.
    let connector = |method: &str, args: HashMap<&str, ZValue<'_>>| -> HashMap<String, OwnedValue> {
        cx.bus
            .call_method(Some("im.another.messenger"), "/org/unifiedpush/Connector", Some("org.unifiedpush.Connector2"), method, &(args,))
            .unwrap()
            .body()
            .deserialize()
            .unwrap()
    };
    let with = |pairs: &[(&'static str, &'static str)]| pairs.iter().map(|(k, v)| (*k, ZValue::from(*v))).collect::<HashMap<_, _>>();
    connector("NewEndpoint", with(&[("token", "someone-else"), ("endpoint", "https://push.example/bad")]));
    connector("NewEndpoint", with(&[("token", "anotherim-test"), ("endpoint", "https://push.example/ep")]));
    let e = next(&endpoints);
    assert_eq!(e["endpoint"], json!("https://push.example/ep"), "{e}");
    assert_eq!(e["envelope_key"], json!(public.envelope_key));
    // Registered again with the endpoint known: told at once.
    ok(&main, "unifiedpush_register", json!({ "vapid": "" }));
    assert_eq!(next(&endpoints)["endpoint"], json!("https://push.example/ep"));
    assert!(!dist.registered.lock().unwrap()[1].contains_key("vapid"));
    dist.refuse.store(true, Ordering::SeqCst);
    assert_eq!(err(&main, "unifiedpush_register", json!({ "vapid": "BKEY" })), "the distributor refused: INTERNAL_ERROR");
    dist.refuse.store(false, Ordering::SeqCst);
    connector("Unregistered", with(&[("token", "someone-else")]));
    connector("Unregistered", with(&[("token", "anotherim-test")]));
    assert_eq!(next(&endpoints), json!({ "endpoint": "" }));
    connector("NewEndpoint", with(&[("token", "anotherim-test"), ("endpoint", "https://push.example/ep2")]));
    assert_eq!(next(&endpoints)["endpoint"], json!("https://push.example/ep2"));

    // A push: the tag's account, Pavel's message, a notice -- with no page
    // window in front.
    ok(&main, "unifiedpush_map", json!({ "tag": "T1", "acc": "ann@another.im" }));
    ok(&main, "unifiedpush_map", json!({ "tag": "T0", "acc": "gone@another.im" }));
    ok(&main, "unifiedpush_map", json!({ "tag": "T0", "acc": "" }));
    main.hide().unwrap();
    until("hidden", || !main.is_visible().unwrap());
    let before = cx.notices.shown.lock().unwrap().len();
    let message = |token: &'static str, bytes: Vec<u8>| {
        let mut args: HashMap<&str, ZValue<'_>> = HashMap::new();
        args.insert("token", ZValue::from(token));
        args.insert("message", ZValue::from(bytes));
        args.insert("id", ZValue::from("m1"));
        connector("Message", args)
    };
    let answered = message("anotherim-test", push_for(&cx.keys, "T1"));
    assert_eq!(answered.get("id").map(|v| String::try_from(v.clone()).unwrap()), Some("m1".into()));
    until("the push's notice", || cx.notices.shown.lock().unwrap().len() == before + 1);
    let n = cx.notices.shown.lock().unwrap()[before].clone();
    assert!(n.summary.contains("Pavel") || n.body.contains("Pavel"), "{n:?}");
    assert!(!n.body.contains("Hello"), "never what was said: {n:?}");
    assert_eq!((n.urgency, n.quiet), (1, false));
    // The same push again at once: the notice replaced, without a sound.
    message("anotherim-test", push_for(&cx.keys, "T1"));
    until("the repeat", || cx.notices.shown.lock().unwrap().len() == before + 2);
    let again = cx.notices.shown.lock().unwrap()[before + 1].clone();
    assert_eq!((again.replaces, again.quiet), (n.id, true));
    // Not ours, or not a push: nothing.
    message("someone-else", push_for(&cx.keys, "T1"));
    message("anotherim-test", b"not sealed".to_vec());
    let other = crate::push_crypto::Keys::fresh();
    message("anotherim-test", push_for(&other, "T1"));
    // A record size of 0 (RFC 8188's header: salt(16) || rs(4) || ...)
    // is refused, and the connector answers on (B2-M3).
    let mut zero = push_for(&cx.keys, "T1");
    zero[16..20].copy_from_slice(&0u32.to_be_bytes());
    message("anotherim-test", zero);
    std::thread::sleep(Duration::from_millis(300));
    assert_eq!(cx.notices.shown.lock().unwrap().len(), before + 2);

    // Muted outright: its notice withdrawn, its pushes dropped; muted but
    // for mentions: a push that is no mention shows nothing either, as on
    // Android (push_mutes.rs); a quiet chat: shown silent.
    let closed = cx.notices.closed.lock().unwrap().len();
    assert!(err(&main, "push_mutes", json!({ "acc": "ann@another.im", "json": "{" })).starts_with("the mute list does not read"));
    ok(&main, "push_mutes", json!({ "acc": "ann@another.im", "json": r#"[{"jid":"pavel@another.im"}]"# }));
    assert_eq!(cx.notices.closed.lock().unwrap().len(), closed + 1, "the muted chat's notice is withdrawn");
    message("anotherim-test", push_for(&cx.keys, "T1"));
    std::thread::sleep(Duration::from_millis(300));
    assert_eq!(cx.notices.shown.lock().unwrap().len(), before + 2);
    ok(&main, "push_mutes", json!({ "acc": "ann@another.im", "json": r#"[{"jid":"pavel@another.im","mentions":true,"until":""}]"# }));
    std::thread::sleep(Duration::from_millis(1100));
    message("anotherim-test", push_for(&cx.keys, "T1"));
    std::thread::sleep(Duration::from_millis(300));
    assert_eq!(cx.notices.shown.lock().unwrap().len(), before + 2, "a mentions-only chat's push that is no mention shows nothing");
    ok(&main, "push_mutes", json!({ "acc": "ann@another.im", "json": r#"[{"jid":"pavel@another.im","mentions":true,"quiet":true,"until":""}]"# }));
    std::thread::sleep(Duration::from_millis(1100));
    message("anotherim-test", push_for(&cx.keys, "T1"));
    until("the quiet chat's silent notice", || cx.notices.shown.lock().unwrap().len() == before + 3);
    assert!(cx.notices.shown.lock().unwrap()[before + 2].quiet);
    ok(&main, "push_mutes", json!({ "acc": "ann@another.im", "json": "[]" }));
    // A list for no account changes nothing.
    ok(&main, "push_mutes", json!({ "acc": "", "json": r#"[{"jid":"x@y"}]"# }));
    let mutes = std::fs::read_to_string(app.path().app_data_dir().unwrap().join("push-mutes.tsv")).unwrap_or_default();
    assert!(!mutes.contains("pavel"), "{mutes}");

    // The page told that message (its id is the push's), then the
    // distributor hands over the push it held: nothing in the words' place.
    let key = crate::push_notice::notice_key("ann@another.im", "pavel@another.im");
    ok(&main, "notify_show", json!({ "key": key, "title": "Pavel", "body": "Hello", "ids": ["m1", "A1"] }));
    until("the page's notice", || cx.notices.shown.lock().unwrap().len() == before + 4);
    message("anotherim-test", push_for(&cx.keys, "T1"));
    std::thread::sleep(Duration::from_millis(300));
    assert_eq!(cx.notices.shown.lock().unwrap().len(), before + 4, "a push for a message told");
    // Read elsewhere: noted off the backend's frame.
    let late = crate::push_notice::Summary { t: 1_700_000_000_000, ..Default::default() };
    let knows = || app.state::<crate::notify::Notices>().live.lock().unwrap().knows(&key, &late);
    assert!(!knows());
    crate::unifiedpush::on_frame(r#"["event","message","<OwnRead>",{"acc":"ann@another.im","jid":"pavel@another.im","timestamp":1700000000000000}]"#);
    assert!(knows());

    ok(&main, "unifiedpush_unregister", json!({}));
    assert_eq!(*dist.unregistered.lock().unwrap(), vec!["anotherim-test".to_owned()]);
    let kept: crate::push_crypto::Keys = serde_json::from_slice(&std::fs::read(app.path().app_config_dir().unwrap().join("unifiedpush.json")).unwrap()).unwrap();
    assert_eq!((kept.endpoint.as_str(), kept.tags.get("T1").map(String::as_str)), ("", Some("ann@another.im")));

    // A second distributor on the bus (B2-L1): never taken for being first
    // by name; the one in use stays until the reader picks another, which
    // leaves the one before.
    let other = Distributor::default();
    cx.keep(serve("org.unifiedpush.Distributor.aaa", "/org/unifiedpush/Distributor", other.clone()));
    let s = ok(&main, "unifiedpush_status", json!({}));
    assert_eq!(s["distributor"], json!("org.unifiedpush.Distributor.fake"), "{s}");
    assert_eq!(s["distributors"], json!(["org.unifiedpush.Distributor.aaa", "org.unifiedpush.Distributor.fake"]));
    assert_eq!(s["choose"], json!(false));
    assert_eq!(err(&main, "unifiedpush_choose", json!({ "id": "org.unifiedpush.Distributor.gone" })), "no such UnifiedPush distributor is running");
    let s = ok(&main, "unifiedpush_choose", json!({ "id": "org.unifiedpush.Distributor.aaa" }));
    assert_eq!((s["distributor"].clone(), s["choose"].clone()), (json!("org.unifiedpush.Distributor.aaa"), json!(false)));
    assert_eq!(dist.unregistered.lock().unwrap().len(), 2, "the one before is left");
    ok(&main, "unifiedpush_register", json!({ "vapid": "BKEY" }));
    assert_eq!(other.registered.lock().unwrap().len(), 1);
    // And back: the one picked, whatever its name's place.
    ok(&main, "unifiedpush_choose", json!({ "id": "org.unifiedpush.Distributor.fake" }));
    assert_eq!(*other.unregistered.lock().unwrap(), vec!["anotherim-test".to_owned()]);
    let before = dist.registered.lock().unwrap().len();
    ok(&main, "unifiedpush_register", json!({ "vapid": "BKEY" }));
    assert_eq!(dist.registered.lock().unwrap().len(), before + 1);
    assert_eq!(other.registered.lock().unwrap().len(), 1);
    ok(&main, "unifiedpush_unregister", json!({}));

    // An account logged out: its tag, mutes, told messages and notices go,
    // and with the last one the registration. A push its server sends on
    // shows nothing and names nobody.
    let kept = || -> crate::push_crypto::Keys { serde_json::from_slice(&std::fs::read(app.path().app_config_dir().unwrap().join("unifiedpush.json")).unwrap()).unwrap() };
    let data = |name: &str| std::fs::read_to_string(app.path().app_data_dir().unwrap().join(name)).unwrap_or_default();
    let fill = || {
        ok(&main, "unifiedpush_map", json!({ "tag": "T1", "acc": "ann@another.im" }));
        ok(&main, "push_mutes", json!({ "acc": "ann@another.im", "json": r#"[{"jid":"lobby@muc.another.im"}]"# }));
        app.state::<crate::push_told::PushTold>().shown(crate::push_told::Row { acc: "ann@another.im".into(), chat: "pavel@another.im".into(), id: "A9".into(), t: 9, count: 1, at: crate::push_mutes::now_ms() });
        ok(&main, "notify_show", json!({ "key": key, "title": "Pavel", "body": "Hello", "ids": ["m9", "A9"] }));
        assert!(data("push-mutes.tsv").contains("lobby") && data("push-told.tsv").contains("A9") && kept().tags.contains_key("T1"));
    };
    let nothing = |what: &str| {
        let shown = cx.notices.shown.lock().unwrap().len();
        message("anotherim-test", push_for(&cx.keys, "T1"));
        std::thread::sleep(Duration::from_millis(300));
        assert_eq!(cx.notices.shown.lock().unwrap().len(), shown, "{what}");
        assert!(!data("push-mutes.tsv").contains("another.im\t"), "{what}: {}", data("push-mutes.tsv"));
        assert_eq!((data("push-told.tsv").as_str(), kept().tags.len()), ("", 0), "{what}");
    };
    fill();
    let (gone, closed) = (dist.unregistered.lock().unwrap().len(), cx.notices.closed.lock().unwrap().len());
    ok(&main, "push_forget", json!({ "acc": "eve@another.im" }));
    assert!(kept().tags.contains_key("T1"), "another account's log out");
    ok(&main, "push_forget", json!({ "acc": "Ann@another.im" }));
    assert_eq!((dist.unregistered.lock().unwrap().len(), cx.notices.closed.lock().unwrap().len()), (gone + 1, closed + 1));
    nothing("logged out");
    // The page forgets the tag itself where it still has the record.
    ok(&main, "unifiedpush_map", json!({ "tag": "T1", "acc": "ann@another.im" }));
    ok(&main, "unifiedpush_map", json!({ "tag": "T1", "acc": "" }));
    assert_eq!(dist.unregistered.lock().unwrap().len(), gone + 2);
    // Start over: the same of all, and the keys and the token are new ones.
    fill();
    ok(&main, "push_forget", json!({ "acc": "" }));
    assert_eq!(dist.unregistered.lock().unwrap().last().map(String::as_str), Some("anotherim-test"));
    let new = kept();
    assert!(new.token != "anotherim-test" && new.x25519_secret != cx.keys.x25519_secret && new.distributor == "org.unifiedpush.Distributor.fake");
    nothing("started over");
    let _ = base64::engine::general_purpose::STANDARD.encode([0u8]);
    main.show().unwrap();
}

/// The launcher's unread count, as com.canonical.Unity.LauncherEntry
/// broadcasts, again whenever a dock takes the bus name.
fn badge(cx: &Ctx) {
    let main = cx.main();
    let listen = zbus::blocking::Connection::session().unwrap();
    listen
        .call_method(Some("org.freedesktop.DBus"), "/org/freedesktop/DBus", Some("org.freedesktop.DBus"), "AddMatch", &("type='signal',interface='com.canonical.Unity.LauncherEntry'",))
        .unwrap();
    let (tx, rx) = channel::<(String, i64, bool)>();
    let it = zbus::blocking::MessageIterator::from(&listen);
    std::thread::spawn(move || {
        for m in it {
            let Ok(m) = m else { continue };
            if m.header().member().map(|n| n.as_str()) != Some("Update") {
                continue;
            }
            if let Ok((uri, props)) = m.body().deserialize::<(String, HashMap<String, OwnedValue>)>() {
                let count = props.get("count").and_then(|v| i64::try_from(v.clone()).ok()).unwrap_or(-1);
                let visible = props.get("count-visible").and_then(|v| bool::try_from(v.clone()).ok()).unwrap_or(false);
                if tx.send((uri, count, visible)).is_err() {
                    return;
                }
            }
        }
    });
    let got = || rx.recv_timeout(WAIT).expect("the launcher entry's update");
    ok(&main, "unread_badge", json!({ "count": 5 }));
    let (uri, count, visible) = got();
    assert_eq!((uri.as_str(), count, visible), (crate::launcher::app_uri("im.another.messenger.desktop").as_str(), 5, true));
    while rx.recv_timeout(Duration::from_millis(300)).is_ok() {}
    // A dock taking the name has the count sent again.
    let dock = zbus::blocking::connection::Builder::session().unwrap().name("com.canonical.Unity").unwrap().build().unwrap();
    assert_eq!(got().1, 5);
    drop(dock);
    while rx.recv_timeout(Duration::from_millis(300)).is_ok() {}
    ok(&main, "unread_badge", json!({ "count": 0 }));
    assert_eq!(got().2, false);
}

/// The tray: its host followed on the bus, its menu as a panel reads and
/// clicks it (com.canonical.dbusmenu), the badge, the settings.
fn tray(cx: &Ctx) {
    let app = &cx.app;
    let main = cx.main();
    assert_eq!(ok(&main, "tray_status", json!({})), json!({ "supported": false, "available": false, "show_icon": true, "stay_connected": true, "background": "" }));
    // The autostart never set: off, with no tray host and with the icon on
    // the panel alike (start at login only by the person's choice).
    let entry = config_home().join("autostart").join("im.another.messenger.desktop");
    let config = app.path().app_config_dir().unwrap().join("background.json");
    crate::background::forget_autostart(app);
    crate::tray::settle(app);
    std::thread::sleep(Duration::from_millis(200));
    assert!(!entry.exists(), "no tray host: not started at login");
    let hosts = hear(app, "tray://host");
    let watcher = Watcher::default();
    let watching = serve("org.kde.StatusNotifierWatcher", "/StatusNotifierWatcher", watcher.clone());
    assert_eq!(next(&hosts), json!({ "supported": true }));
    assert_eq!(ok(&main, "tray_status", json!({})), json!({ "supported": true, "available": true, "show_icon": true, "stay_connected": true, "background": "" }));
    until("the tray item", || !watcher.items.lock().unwrap().is_empty());
    crate::tray::settle(app);
    std::thread::sleep(Duration::from_millis(300));
    assert!(!entry.exists(), "the icon shown: still not started at login");
    assert_eq!(ok(&main, "background_status", json!({}))["autostart"], json!(false));
    let kept: Value = serde_json::from_slice(&std::fs::read(&config).unwrap()).unwrap();
    assert_eq!(kept.get("autostart"), None, "nothing recorded: {kept}");
    ok(&main, "background_set", json!({ "autostart": false }));

    // The item, its menu, as the panel finds them.
    until("the tray item", || !watcher.items.lock().unwrap().is_empty());
    let (sender, service) = watcher.items.lock().unwrap()[0].clone();
    let item_path = if service.starts_with('/') { service } else { "/StatusNotifierItem".to_owned() };
    let menu: OwnedValue = cx
        .bus
        .call_method(Some(sender.as_str()), item_path.as_str(), Some("org.freedesktop.DBus.Properties"), "Get", &("org.kde.StatusNotifierItem", "Menu"))
        .unwrap()
        .body()
        .deserialize()
        .unwrap();
    let menu = zbus::zvariant::OwnedObjectPath::try_from(menu).unwrap().to_string();
    let items = || menu_items(&cx.bus, &sender, &menu);
    let labels = |want: &[&str]| {
        let end = Instant::now() + WAIT;
        loop {
            let have = items();
            if want.iter().all(|w| have.iter().any(|(_, l)| l.replace('_', "") == *w)) {
                break;
            }
            assert!(Instant::now() < end, "the menu has {have:?}, not {want:?}");
            std::thread::sleep(Duration::from_millis(50));
        }
    };
    labels(&["Hide window", "Status", "Online", "Away", "Do not disturb", "Offline", "Quit"]);

    // The page's words.
    ok(&main, "tray_labels", json!({ "labels": { "show": "Näytä", "hide": "Piilota", "status": "Tila", "online": "Paikalla", "away": "Poissa", "dnd": "Älä häiritse", "offline": "Ei yhteyttä", "quit": "Lopeta & sulje" } }));
    labels(&["Piilota", "Tila", "Paikalla", "Poissa", "Älä häiritse", "Ei yhteyttä", "Lopeta & sulje"]);
    ok(&main, "tray_labels", json!({ "labels": { "show": "  " } }));
    labels(&["Piilota"]);

    // A status picked: the page told.
    let statuses = hear(app, "tray://status");
    click(&cx.bus, &sender, &menu, item(&items(), "Poissa"));
    assert_eq!(next(&statuses), json!({ "show": "away" }));
    // Hide, then Show: the one item, its word following the window with no
    // focus change to read it again (broadway tells none).
    let toggle = item(&items(), "Piilota");
    click(&cx.bus, &sender, &menu, toggle);
    until("hidden from the tray", || !main.is_visible().unwrap());
    labels(&["Näytä"]);
    click(&cx.bus, &sender, &menu, toggle);
    until("shown from the tray", || main.is_visible().unwrap());
    labels(&["Piilota"]);

    // The icon's own clicks (tray_sni.rs): the host's left click is the
    // item's Activate, which hides the window and shows it again; the right
    // click is the host's, the menu above (no ItemIsMenu, so a host never
    // opens the menu on a left click). The AppIndicator fallback
    // (ANOTHERIM_TRAY_APPINDICATOR) answers Activate with nothing.
    let prop = |name: &str| -> OwnedValue {
        cx.bus
            .call_method(Some(sender.as_str()), item_path.as_str(), Some("org.freedesktop.DBus.Properties"), "Get", &("org.kde.StatusNotifierItem", name))
            .unwrap()
            .body()
            .deserialize()
            .unwrap()
    };
    assert_eq!(String::try_from(prop("Id")).unwrap(), crate::tray_logic::SNI_ID, "the Id libayatana gave the icon, kept");
    let activate = || cx.bus.call_method(Some(sender.as_str()), item_path.as_str(), Some("org.kde.StatusNotifierItem"), "Activate", &(0i32, 0i32));
    if std::env::var_os(crate::tray_sni::FORCE_APPINDICATOR).is_none() {
        assert_eq!(bool::try_from(prop("ItemIsMenu")).unwrap(), false);
        activate().expect("Activate taken");
        until("hidden by a left click", || !main.is_visible().unwrap());
        labels(&["Näytä"]);
        activate().expect("Activate taken");
        until("shown by a left click", || main.is_visible().unwrap());
        labels(&["Piilota"]);
    } else {
        let _ = activate();
        std::thread::sleep(Duration::from_millis(300));
        assert!(main.is_visible().unwrap(), "the AppIndicator icon's clicks are the host's menu");
    }

    // The unread dot: drawn when it changes, not again for the same.
    ok(&main, "tray_unread", json!({ "count": 2 }));
    ok(&main, "tray_unread", json!({ "count": 3 }));
    ok(&main, "tray_unread", json!({ "count": 0 }));

    // The icon off: nothing left to bring a hidden window back, so it is shown.
    main.hide().unwrap();
    until("hidden", || !main.is_visible().unwrap());
    let s = ok(&main, "tray_set", json!({ "showIcon": false }));
    assert_eq!(s, json!({ "supported": true, "available": false, "show_icon": false, "stay_connected": true, "background": "" }));
    until("shown again with no icon", || main.is_visible().unwrap());
    assert_eq!(ok(&main, "tray_set", json!({ "showIcon": true }))["available"], json!(true));
    assert_eq!(ok(&main, "tray_set", json!({ "stayConnected": false }))["stay_connected"], json!(false));
    assert_eq!(ok(&main, "tray_set", json!({ "stayConnected": true }))["stay_connected"], json!(true));
    let kept: Value = serde_json::from_slice(&std::fs::read(app.path().app_config_dir().unwrap().join("tray.json")).unwrap()).unwrap();
    assert_eq!(kept, json!({ "show_icon": true, "stay_connected": true }));

    // The host gone and back.
    drop(watching);
    assert_eq!(next(&hosts), json!({ "supported": false }));
    assert_eq!(ok(&main, "tray_status", json!({}))["available"], json!(false));
    let registered = watcher.items.lock().unwrap().len();
    cx.keep(serve("org.kde.StatusNotifierWatcher", "/StatusNotifierWatcher", watcher.clone()));
    assert_eq!(next(&hosts), json!({ "supported": true }));
    // The item registered again with the watcher that came back, as with a
    // panel restarted (or one started after the app, as above).
    until("the tray item registered again", || watcher.items.lock().unwrap().len() > registered);
}

/// A GDK event of `kind` for `window`, its fields set by `fill`.
fn gdk_event(kind: gtk::gdk::EventType, window: &gtk::gdk::Window, fill: impl FnOnce(*mut gtk::gdk::ffi::GdkEvent)) -> gtk::gdk::Event {
    use gtk::glib::translate::ToGlibPtr;
    let ev = gtk::gdk::Event::new(kind);
    let raw = ev.as_ptr();
    // SAFETY: a fresh event of this kind; the window's reference is the
    // event's from here, released with it.
    unsafe {
        (*raw).any.window = window.to_glib_full();
    }
    fill(raw);
    ev
}

/// A finger down and up on `window`'s edge (with `edge`), then one in its
/// middle, as GTK hands them to the window: whether each was kept from the
/// page.
fn touch_edge_and_middle(app: &AppHandle, window: &WebviewWindow, edge: bool) -> (bool, bool) {
    let w = window.clone();
    on_main(app, move || {
        use gtk::prelude::*;
        let gtk_window = w.gtk_window().unwrap();
        let gdk_window = gtk_window.window().unwrap();
        let device = gdk_window.display().default_seat().and_then(|s| s.pointer()).expect("a pointer");
        let (left, top) = gdk_window.position();
        let touch = |kind, seq: usize, x: f64, y: f64| {
            gdk_event(kind, &gdk_window, |raw| unsafe {
                use gtk::glib::translate::ToGlibPtr;
                let t = raw as *mut gtk::gdk::ffi::GdkEventTouch;
                (*t).x = x;
                (*t).y = y;
                (*t).x_root = left as f64 + x;
                (*t).y_root = top as f64 + y;
                (*t).time = 42;
                (*t).sequence = seq as *mut gtk::gdk::ffi::GdkEventSequence;
                gtk::gdk::ffi::gdk_event_set_device(raw, device.to_glib_none().0);
            })
        };
        let send = |ev: gtk::gdk::Event| gtk_window.emit_by_name::<bool>("touch-event", &[&ev]);
        let edge = edge && send(touch(gtk::gdk::EventType::TouchBegin, 11, 1.0, 1.0));
        send(touch(gtk::gdk::EventType::TouchEnd, 11, 1.0, 1.0));
        let (w2, h2) = (gdk_window.width() as f64 / 2.0, gdk_window.height() as f64 / 2.0);
        let middle = send(touch(gtk::gdk::EventType::TouchBegin, 12, w2, h2));
        send(touch(gtk::gdk::EventType::TouchEnd, 12, w2, h2));
        (edge, middle)
    })
}

/// The main window's frame: the setting, the portal's desktop settings,
/// and GTK's side -- touch resizing and moving, the empty paste, the pinch.
fn frame(cx: &Ctx) {
    use gtk::prelude::*;
    let app = &cx.app;
    let main = cx.main();
    let s = ok(&main, "window_frame", json!({}));
    assert_eq!((s["available"].clone(), s["platform"].clone(), s["overlay"].clone()), (json!(true), json!("linux"), json!(false)));
    assert_eq!((s["system_title_bar"].clone(), s["caption"].clone(), s["traffic_lights_inset"].clone()), (json!(false), json!(false), Value::Null));
    assert_eq!(s["csd"], json!(true), "{s}");
    assert_eq!(main.is_decorated().unwrap(), false, "the page draws the title bar");

    let on = ok(&main, "window_frame_set", json!({ "systemTitleBar": true }));
    assert_eq!((on["system_title_bar"].clone(), on["csd"].clone(), on["next_start"].clone()), (json!(true), json!(false), json!(false)));
    until("the system's frame", || main.is_decorated().unwrap());
    let path = app.path().app_config_dir().unwrap().join("window.json");
    assert_eq!(std::fs::read_to_string(&path).unwrap(), crate::frame_logic::settings_text(true));
    let off = ok(&main, "window_frame_set", json!({ "systemTitleBar": false }));
    assert_eq!(off["csd"], json!(true));
    until("the page's frame again", || !main.is_decorated().unwrap());

    assert_eq!(ok(&main, "window_caption", json!({ "caption": "#101010", "text": "#ffffff", "border": "#202020", "background": "#000000", "dark": true })), Value::Null);

    // The desktop's title-bar settings: the defaults with no portal, then
    // the portal's (ReadOne, else the older Read).
    let d = ok(&main, "window_frame_desktop", json!({}));
    assert_eq!(d, json!({ "button_layout": crate::frame_logic::button_layout(None), "double_click": crate::frame_logic::double_click(None) }));
    let portal = Portal::default();
    cx.keep(serve("org.freedesktop.portal.Desktop", "/org/freedesktop/portal/desktop", portal.clone()));
    let d = ok(&main, "window_frame_desktop", json!({}));
    assert_eq!(
        d,
        json!({ "button_layout": crate::frame_logic::button_layout(Some("close,minimize:appmenu")), "double_click": crate::frame_logic::double_click(Some("minimize")) })
    );
    portal.odd.store(true, Ordering::SeqCst);
    assert_eq!(ok(&main, "window_frame_desktop", json!({}))["button_layout"], json!(crate::frame_logic::button_layout(None)), "a number is no layout");

    // Maximised and back, resized: the frame follows (the window's state
    // and size signals).
    main.maximize().unwrap();
    until("maximised", || main.is_maximized().unwrap());
    main.unmaximize().unwrap();
    until("unmaximised", || !main.is_maximized().unwrap());
    main.set_size(tauri::LogicalSize::new(1000.0, 700.0)).unwrap();

    // Touch: a finger down on the window's edge starts one resize and the
    // rest of that touch is held back; one in the middle goes to the page
    // and is kept for a move the page asks for.
    // A move asked with no finger down does nothing. (A move with one down
    // is not run here: broadway's move-resize emulation takes one drag until
    // the pointer is released, which nothing here can do, and the resize
    // below is that one.)
    ok(&main, "window_touch_move", json!({}));
    let st = ok(&main, "window_frame", json!({}));
    let framed = crate::frame_logic::draws_frame(true, st["transparent"] == json!(true), false, false, false);
    let w = main.clone();
    let (edge, held, ended, middle) = on_main(app, move || {
        let gtk_window = w.gtk_window().unwrap();
        let gdk_window = gtk_window.window().unwrap();
        let device = gdk_window.display().default_seat().and_then(|s| s.pointer()).expect("a pointer");
        let (left, top) = gdk_window.position();
        let touch = |kind, seq: usize, x: f64, y: f64| {
            gdk_event(kind, &gdk_window, |raw| unsafe {
                use gtk::glib::translate::ToGlibPtr;
                let t = raw as *mut gtk::gdk::ffi::GdkEventTouch;
                (*t).x = x;
                (*t).y = y;
                (*t).x_root = left as f64 + x;
                (*t).y_root = top as f64 + y;
                (*t).time = 42;
                (*t).sequence = seq as *mut gtk::gdk::ffi::GdkEventSequence;
                gtk::gdk::ffi::gdk_event_set_device(raw, device.to_glib_none().0);
            })
        };
        let send = |ev: gtk::gdk::Event| gtk_window.emit_by_name::<bool>("touch-event", &[&ev]);
        // A point the frame's logic calls an edge (inside the shadow's
        // margin when the page draws one).
        let at = (0..200)
            .map(f64::from)
            .find(|&d| crate::frame_logic::resize_edge(gdk_window.width(), gdk_window.height(), d, d, framed).is_some())
            .expect("an edge");
        let edge = send(touch(gtk::gdk::EventType::TouchBegin, 1, at, at));
        let held = send(touch(gtk::gdk::EventType::TouchUpdate, 1, at + 2.0, at + 2.0));
        let ended = send(touch(gtk::gdk::EventType::TouchEnd, 1, at + 2.0, at + 2.0));
        let (w2, h2) = (gdk_window.width() as f64 / 2.0, gdk_window.height() as f64 / 2.0);
        let middle = send(touch(gtk::gdk::EventType::TouchBegin, 2, w2, h2));
        send(touch(gtk::gdk::EventType::TouchUpdate, 2, w2 + 5.0, h2 + 5.0));
        send(touch(gtk::gdk::EventType::TouchUpdate, 3, w2, h2));
        (edge, held, ended, middle)
    });
    assert!(edge && held && ended, "a touch on the edge is the resize's: {edge} {held} {ended}");
    assert!(!middle, "a touch in the middle goes on to the page");
    let w = main.clone();
    on_main(app, move || {
        let gtk_window = w.gtk_window().unwrap();
        let gdk_window = gtk_window.window().unwrap();
        let end = gdk_event(gtk::gdk::EventType::TouchEnd, &gdk_window, |raw| unsafe {
            (*(raw as *mut gtk::gdk::ffi::GdkEventTouch)).sequence = 2 as *mut gtk::gdk::ffi::GdkEventSequence;
        });
        gtk_window.emit_by_name::<bool>("touch-event", &[&end]);
    });

    // Ctrl+V and Shift+Insert with nothing on the clipboard never reach
    // WebKit (it crashed on them); with something there, they do.
    let key = |keyval: u32, state: gtk::gdk::ModifierType| {
        let w = main.clone();
        let (tx, rx) = channel();
        w.with_webview(move |wv| {
            let view = wv.inner();
            let reached = std::rc::Rc::new(std::cell::Cell::new(false));
            let r = reached.clone();
            let id = view.connect_key_press_event(move |_, _| {
                r.set(true);
                gtk::glib::Propagation::Stop
            });
            let gdk_window = view.window().unwrap();
            let ev = gdk_event(gtk::gdk::EventType::KeyPress, &gdk_window, |raw| unsafe {
                let k = raw as *mut gtk::gdk::ffi::GdkEventKey;
                (*k).keyval = keyval;
                (*k).state = state.bits();
                (*k).hardware_keycode = 55;
            });
            view.emit_by_name::<bool>("key-press-event", &[&ev]);
            view.disconnect(id);
            let _ = tx.send(reached.get());
        })
        .unwrap();
        rx.recv_timeout(WAIT).unwrap()
    };
    use gtk::gdk::ModifierType as M;
    use gtk::gdk::keys::constants as k;
    on_main(app, || gtk::Clipboard::get(&gtk::gdk::SELECTION_CLIPBOARD).clear());
    std::thread::sleep(Duration::from_millis(300));
    assert!(!key(*k::v, M::CONTROL_MASK), "Ctrl+V on an empty clipboard is stopped");
    assert!(!key(*k::Insert, M::SHIFT_MASK), "Shift+Insert on an empty clipboard is stopped");
    // Ctrl and a key whose keysym is not V (Cyrillic em): looked up by its
    // Latin level in the keymap, which broadway's may not have.
    let _ = key(0x6cd, M::CONTROL_MASK);
    assert!(key(*k::a, M::CONTROL_MASK), "another key goes on");
    // Something copied: GTK says the clipboard changed hands (owner-change,
    // which X11 and Wayland send and broadway does not, so said here).
    let w = main.clone();
    on_main(app, move || {
        let clipboard = gtk::Clipboard::get(&gtk::gdk::SELECTION_CLIPBOARD);
        clipboard.set_text("pasted");
        let gdk_window = w.gtk_window().unwrap().window().unwrap();
        let change = gdk_event(gtk::gdk::EventType::OwnerChange, &gdk_window, |_| {});
        clipboard.emit_by_name::<()>("owner-change", &[&change]);
    });
    until("the clipboard's owner", || key(*k::v, M::CONTROL_MASK));
    assert!(key(*k::KP_Insert, M::SHIFT_MASK));

    // A touchpad pinch never reaches WebKit's zoom.
    let event = |kind: gtk::gdk::EventType| {
        let w = main.clone();
        let (tx, rx) = channel();
        w.with_webview(move |wv| {
            let view = wv.inner();
            let gdk_window = view.window().unwrap();
            let ev = gdk_event(kind, &gdk_window, |_| {});
            let _ = tx.send(view.emit_by_name::<bool>("event", &[&ev]));
        })
        .unwrap();
        rx.recv_timeout(WAIT).unwrap()
    };
    assert!(event(gtk::gdk::EventType::TouchpadPinch), "the pinch is stopped");
    let _ = event(gtk::gdk::EventType::EnterNotify);
}

/// The picture on the clipboard for a paste the webview handed over empty.
fn clipboard(cx: &Ctx) {
    let app = &cx.app;
    let main = cx.main();
    on_main(app, || {
        let pixbuf = gtk::gdk_pixbuf::Pixbuf::new(gtk::gdk_pixbuf::Colorspace::Rgb, true, 8, 3, 2).unwrap();
        pixbuf.fill(0x3366ccff);
        gtk::Clipboard::get(&gtk::gdk::SELECTION_CLIPBOARD).set_image(&pixbuf);
    });
    let png = invoke(&main, "clipboard_image", json!({})).unwrap().raw();
    assert!(png.starts_with(b"\x89PNG\r\n\x1a\n"), "{} bytes", png.len());
    // IHDR's width and height.
    assert_eq!((&png[16..20], &png[20..24]), (&[0, 0, 0, 3][..], &[0, 0, 0, 2][..]));
    on_main(app, || gtk::Clipboard::get(&gtk::gdk::SELECTION_CLIPBOARD).set_text("words only"));
    assert_eq!(invoke(&main, "clipboard_image", json!({})).unwrap().raw(), b"");
    // Linux copies through GTK now: bytes that are no picture are refused
    // with the decoder's reason, the clipboard left as it was.
    assert_eq!(
        err_with(&main, "clipboard_put_image", InvokeBody::Raw(b"\x89PNG".to_vec()), &[("x-mime", hv(b"image/png"))]),
        "The image format could not be determined"
    );
    assert_eq!(invoke(&main, "clipboard_image", json!({})).unwrap().raw(), b"");
}

/// The XML console's windows: made or brought up, attached to their
/// account's console (its events down their channel, not to the main
/// window), let go, closed.
fn consoles(cx: &Ctx) {
    use crate::console_window::{xml_console_attach, xml_console_detach};
    let app = &cx.app;
    let main = cx.main();
    let acc = "ann@example.org";
    let label = crate::console_windows::label_for(acc);
    assert_eq!(err(&main, "xml_console_window", json!({ "acc": "  ", "title": "x", "width": null, "height": null })), "no account");
    ok(&main, "xml_console_window", json!({ "acc": acc, "title": " ", "width": 10.0, "height": 1e9 }));
    until("the console window", || app.get_webview_window(&label).is_some());
    let console = app.get_webview_window(&label).unwrap();
    assert_eq!(console.title().unwrap(), format!("XML console — {acc}"));
    assert!(!console.is_decorated().unwrap(), "its own bar is the title bar, as the main window's");
    // Asked again: the same window, brought up.
    ok(&main, "xml_console_window", json!({ "acc": acc, "title": "Konsoli", "width": 900.0, "height": 600.0 }));
    assert_eq!(console.title().unwrap(), format!("XML console — {acc}"));
    // Its own, smaller capability: no backend for it.
    assert!(invoke(&console, "tacky_send", json!({ "frame": "[]" })).is_err());
    let f = ok(&console, "window_frame", json!({}));
    assert_eq!((f["csd"].clone(), f["transparent"].clone(), f["tiled"].clone()), (json!(true), json!(false), json!(false)));

    // Attached: the console turned on, its backlog handed over, its events
    // down the channel from now on.
    let (tx, rx) = channel::<String>();
    let tx = Mutex::new(tx);
    let events = tauri::ipc::Channel::new(move |body| {
        if let InvokeResponseBody::Json(text) = body {
            let _ = tx.lock().unwrap().send(text);
        }
        Ok(())
    });
    let none = tauri::ipc::Channel::new(|_| Ok(()));
    assert_eq!(tauri::async_runtime::block_on(xml_console_attach(main.clone(), none)).unwrap_err(), "not an XML console window");
    let answer = tauri::async_runtime::block_on(xml_console_attach(console.clone(), events)).unwrap();
    assert_eq!(answer, json!({ "acc": acc, "enabled": 1, "backlog": ["<presence/>"] }));
    assert!(sent().iter().any(|f| f.contains(r#""xml_console",{"acc":"ann@example.org","enabled":1}"#)));
    let frames = hear(app, "tacky://frames");
    let event = r#"["event","account","XmlConsole",{"acc":"ann@example.org","dir":"in","xml":"<iq/>"}]"#;
    ok(&main, "tacky_send", json!({ "frame": json!(["fake", "emit", { "frames": [event] }]).to_string() }));
    let got = rx.recv_timeout(WAIT).unwrap();
    assert_eq!(serde_json::from_str::<String>(&got).unwrap(), event);
    quiet(&frames);
    // Let go: the console turned off.
    let offs = || sent().iter().filter(|f| f.contains(r#""xml_console",{"acc":"ann@example.org","enabled":0}"#)).count();
    tauri::async_runtime::block_on(xml_console_detach(console.clone())).unwrap();
    until("the console off", || offs() == 1);
    tauri::async_runtime::block_on(xml_console_detach(main.clone())).unwrap();
    // Attached again, then the window closed: off again, and forgotten.
    tauri::async_runtime::block_on(xml_console_attach(console.clone(), tauri::ipc::Channel::new(|_| Ok(())))).unwrap();
    console.close().unwrap();
    until("the console closed", || app.get_webview_window(&label).is_none());
    until("the console off again", || offs() == 2);
    // Made anew, then every console closed as the app locks.
    ok(&main, "xml_console_window", json!({ "acc": acc, "title": "Konsoli", "width": null, "height": null }));
    until("the console window again", || app.get_webview_window(&label).is_some());
    assert_eq!(app.get_webview_window(&label).unwrap().title().unwrap(), "Konsoli");
    ok(&main, "xml_console_close_all", json!({}));
    until("every console closed", || app.get_webview_window(&label).is_none());
}

/// The page windows beside the main one: made on an account, their
/// replies their own, the focus told, the close rules, screen protection.
fn page_windows(cx: &Ctx) {
    let app = &cx.app;
    let main = cx.main();
    ok(&main, "screen_protect", json!({ "on": true }));
    let label = ok(&main, "window_open", json!({ "acc": " ann@example.org " }));
    let label = label.as_str().unwrap().to_owned();
    assert_eq!(label, "main-2", "page windows are numbered from 2");
    until("the page window", || app.get_webview_window(&label).is_some());
    let w1 = app.get_webview_window(&label).unwrap();
    assert_eq!(w1.title().unwrap(), "another.im");
    assert!(w1.url().unwrap().as_str().contains("ann%40example.org") || w1.url().unwrap().as_str().contains("ann@example.org"), "{}", w1.url().unwrap());
    ok(&main, "screen_protect", json!({ "on": false }));
    // Dressed as the main window is: no window manager's frame, the page's
    // own title bar, the same alpha channel, shown once its header bar is
    // off, the main window's minimum size, and the frame read as the main
    // window's.
    until("the page window shown", || w1.is_visible().unwrap());
    assert!(!w1.is_decorated().unwrap(), "the page draws its title bar, as the main window's");
    assert_eq!(w1.is_decorated().unwrap(), main.is_decorated().unwrap());
    let f = ok(&w1, "window_frame", json!({}));
    let m = ok(&main, "window_frame", json!({}));
    assert_eq!(f["csd"], json!(true), "{f}");
    assert_eq!(f, m, "the same frame as the main window's");
    let w = w1.clone();
    let mw = main.clone();
    let (alpha, main_alpha) = on_main(app, move || {
        use gtk::prelude::*;
        let visual = |w: &WebviewWindow| {
            let g = w.gtk_window().unwrap();
            let screen = gtk::prelude::GtkWindowExt::screen(&g).unwrap();
            screen.rgba_visual().is_some_and(|v| g.visual() == Some(v))
        };
        (visual(&w), visual(&mw))
    });
    assert_eq!(alpha, main_alpha, "the main window's alpha channel");
    // Asked to be smaller than it may be: held at the main window's minimum.
    let main_size = main.inner_size().unwrap();
    for w in [&w1, &main] {
        w.set_size(tauri::LogicalSize::new(100.0, 100.0)).unwrap();
    }
    let floor = |w: &WebviewWindow| {
        let s = w.inner_size().unwrap().to_logical::<f64>(w.scale_factor().unwrap());
        (s.width.round(), s.height.round())
    };
    until("held at the minimum", || floor(&w1) == floor(&main) && floor(&w1).0 > 100.0);
    main.set_size(main_size).unwrap();
    // Tiled on its own: the main window's frame is not told.
    let w = w1.clone();
    on_main(app, move || {
        use gtk::prelude::*;
        let gtk_window = w.gtk_window().unwrap();
        let gdk_window = gtk_window.window().unwrap();
        let ev = gdk_event(gtk::gdk::EventType::WindowState, &gdk_window, |raw| unsafe {
            let s = raw as *mut gtk::gdk::ffi::GdkEventWindowState;
            (*s).changed_mask = gtk::gdk::ffi::GDK_WINDOW_STATE_TILED;
            (*s).new_window_state = gtk::gdk::ffi::GDK_WINDOW_STATE_TILED;
        });
        gtk_window.emit_by_name::<bool>("window-state-event", &[&ev]);
    });
    assert_eq!(ok(&w1, "window_frame", json!({}))["tiled"], json!(true));
    assert_eq!(ok(&main, "window_frame", json!({}))["tiled"], json!(false));
    // "Use the system title bar" turns the frame on and off on every page window.
    ok(&main, "window_frame_set", json!({ "systemTitleBar": true }));
    until("the page window decorated", || w1.is_decorated().unwrap());
    ok(&main, "window_frame_set", json!({ "systemTitleBar": false }));
    until("the page window bare again", || !w1.is_decorated().unwrap());

    // A reply goes to the window whose token it carries, an event to all.
    let (t0, t1) = (channel::<String>(), channel::<String>());
    let (tx0, tx1) = (Mutex::new(t0.0), Mutex::new(t1.0));
    main.listen("tacky://frames", move |e| {
        let _ = tx0.lock().unwrap().send(e.payload().to_owned());
    });
    w1.listen("tacky://frames", move |e| {
        let _ = tx1.lock().unwrap().send(e.payload().to_owned());
    });
    let token = crate::page_windows::first_token(crate::page_windows::number_of(&label).unwrap()) + 5;
    ok(&w1, "tacky_send", json!({ "frame": format!(r#"["roster","list",{{}},{token}]"#) }));
    let reply: Value = serde_json::from_str(&t1.1.recv_timeout(WAIT).unwrap()).unwrap();
    assert_eq!(reply[0][1], json!(token));
    assert!(t0.1.recv_timeout(Duration::from_millis(400)).is_err(), "the main window never sees another window's reply");
    ok(&main, "tacky_send", json!({ "frame": r#"["fake","emit",{"frames":["[\"event\",\"all\"]"]}]"# }));
    assert!(t0.1.recv_timeout(WAIT).unwrap().contains("all"));
    assert!(t1.1.recv_timeout(WAIT).unwrap().contains("all"));

    // The focus, told to the main window's page; the window used last is
    // the one a second launch brings up.
    let focus = hear(app, "page-window://focus");
    crate::page_window::on_focus(&w1.as_ref().window(), true);
    assert_eq!(next(&focus), json!({ "label": label, "focused": true }));
    assert_eq!(crate::page_window::latest(app).unwrap().label(), label);
    crate::page_window::on_focus(&main.as_ref().window(), true);
    assert_eq!(crate::page_window::latest(app).unwrap().label(), "main");

    // The system's close (Alt+F4) with Settings open over the page: the page
    // is asked to put it away, and the window stays.
    let asked = hear(app, "page-window://put-away");
    ok(&main, "window_close", json!({ "word": "open" }));
    main.close().unwrap();
    assert_eq!(next(&asked), json!({ "label": "main" }));
    ok(&main, "window_close", json!({ "word": "put-away" }));
    std::thread::sleep(Duration::from_millis(1300));
    assert!(main.is_visible().unwrap(), "answered: still up");
    // Nothing it could put away: the window goes; no answer: within a second or so.
    main.close().unwrap();
    next(&asked);
    ok(&main, "window_close", json!({ "word": "nothing" }));
    until("closed at the page's word", || !main.is_visible().unwrap());
    main.show().unwrap();
    until("shown for the page that hangs", || main.is_visible().unwrap());
    let began = Instant::now();
    main.close().unwrap();
    next(&asked);
    until("closed with no answer", || !main.is_visible().unwrap());
    assert!(began.elapsed() < Duration::from_secs(3), "{:?}", began.elapsed());
    // Our own close button is the window's; KDE logging out asks nobody.
    main.show().unwrap();
    until("shown for its own button", || main.is_visible().unwrap());
    ok(&main, "window_close", json!({ "word": "window" }));
    until("closed by its own button", || !main.is_visible().unwrap());
    main.show().unwrap();
    until("shown for the logout", || main.is_visible().unwrap());
    let kde = serve("org.kde.ksmserver", "/KSMServer", Ksmserver);
    main.close().unwrap();
    until("closed for the logout", || !main.is_visible().unwrap());
    quiet(&asked);
    drop(kde);
    ok(&main, "window_close", json!({ "word": "clear" }));
    main.show().unwrap();
    until("shown with nothing open", || main.is_visible().unwrap());

    // The main window closed with another shown: only hidden.
    main.close().unwrap();
    until("the main window hidden", || !main.is_visible().unwrap());
    assert!(app.get_webview_window("main").is_some());
    assert_eq!(crate::page_window::latest(app).unwrap().label(), label);
    // The last one shown, beside a hidden main window: closed, the app
    // staying in the tray.
    w1.close().unwrap();
    until("the page window gone", || app.get_webview_window(&label).is_none());
    assert!(!main.is_visible().unwrap());
    assert_eq!(crate::page_window::latest(app).unwrap().label(), "main");
    // The main window, the last one shown: hidden to the tray.
    main.show().unwrap();
    until("shown", || main.is_visible().unwrap());
    main.close().unwrap();
    until("hidden to the tray", || !main.is_visible().unwrap());
    main.show().unwrap();
    until("shown again", || main.is_visible().unwrap());
    // A window beside a shown main one: simply closed.
    let l2 = ok(&main, "window_open", json!({ "acc": "" }));
    let l2 = l2.as_str().unwrap().to_owned();
    assert_eq!(l2, "main-3", "never a number twice");
    until("main-3", || app.get_webview_window(&l2).is_some());
    app.get_webview_window(&l2).unwrap().close().unwrap();
    until("main-3 gone", || app.get_webview_window(&l2).is_none());
    assert!(main.is_visible().unwrap());
}

/// The calls' own windows (call_window.rs): their
/// own, smaller capability; open, raise and close the page windows' alone,
/// their ids capped; the main window closed under a call window hidden, not
/// closed, the tray's rule waiting for the call window; and a call window
/// let go with its hang-up left to the shell ending the call as asked.
fn call_windows(cx: &Ctx) {
    let app = &cx.app;
    let main = cx.main();
    let acc = "ann@example.org";
    let open = |key: &str, sid: &str| ok(&main, "call_window_open", json!({ "key": key, "acc": acc, "sid": sid, "title": "Call with Bob", "raise": false }));
    // linux-4: the desktop kept awake from the first call window to the
    // last; with no Inhibit portal (frame's portal has Settings alone),
    // through org.freedesktop.ScreenSaver.
    let saver = Saver::default();
    cx.keep(serve("org.freedesktop.ScreenSaver", "/org/freedesktop/ScreenSaver", saver.clone()));
    let label = open("k1", "s1").as_str().unwrap().to_owned();
    until("the screensaver inhibited", || saver.inhibited.lock().unwrap().len() == 1);
    assert_eq!(saver.inhibited.lock().unwrap()[0], ("another.im".to_owned(), "A call is in progress".to_owned()));
    assert!(crate::call_windows::is_call_label(&label), "{label}");
    until("the call window", || app.get_webview_window(&label).is_some());
    let call = app.get_webview_window(&label).unwrap();
    // Low 8: the ids capped, the commands of the page windows refused from a call window.
    let long = "x".repeat(crate::call_windows::MAX_ID + 1);
    assert_eq!(err(&main, "call_window_open", json!({ "key": long, "acc": acc, "sid": "s9", "title": "", "raise": false })), "no call");
    assert_eq!(err(&main, "call_window_raise", json!({ "key": long })), "no call");
    for (cmd, args) in [
        ("call_window_open", json!({ "key": "k8", "acc": acc, "sid": "s8", "title": "", "raise": false })),
        ("call_window_raise", json!({ "key": "k1" })),
        ("call_window_close", json!({ "key": "k1" })),
        ("window_open", json!({ "acc": "" })),
        ("device_key_read", json!({})),
        ("tray_status", json!({})),
        ("xml_console_window", json!({ "acc": acc, "title": "x", "width": null, "height": null })),
    ] {
        assert!(invoke(&call, cmd, args).is_err(), "{cmd} refused from a call window");
    }
    ok(&main, "call_window_raise", json!({ "key": "k1" }));
    // What it needs is there.
    let attached = ok(&call, "call_window_attach", json!({}));
    assert_eq!((attached["key"].clone(), attached["sid"].clone()), (json!("k1"), json!("s1")));
    ok(&call, "tacky_send", json!({ "frame": "[\"fake\",\"emit\",{\"frames\":[]}]" }));

    // The call window's touches are its own, as the main
    // window's are (window_frame.rs touch_window): one in the middle goes
    // to the page; the tile, which cannot be resized, gives every touch to
    // the page, its edges' too, whose drag asks the shell to move the
    // window by it (granted to the call window: capabilities/call.json).
    // (No touch on the edge of the call window itself: broadway emulates
    // one move or resize per process, the main window's in `frame`.)
    assert!(!touch_edge_and_middle(app, &call, false).1, "a touch in the middle goes on to the page");
    ok(&call, "window_touch_move", json!({}));
    ok(&call, "call_window_mini", json!({ "on": true }));
    until("the tile", || !call.is_resizable().unwrap());
    let (edge, middle) = touch_edge_and_middle(app, &call, true);
    assert!(!edge && !middle, "every touch on the tile is the page's: {edge} {middle}");
    ok(&call, "window_touch_move", json!({}));
    ok(&call, "call_window_mini", json!({ "on": false }));
    until("the window back", || call.is_resizable().unwrap());

    // The main window, the only page window, closed under the call
    // window: hidden, the call window kept, nothing hung up.
    let hangs = || sent().iter().filter(|f| f.contains(r#""calls","hangup""#) || f.contains(r#""calls","reject""#)).cloned().collect::<Vec<_>>();
    let before = hangs().len();
    main.close().unwrap();
    until("the main window hidden", || !main.is_visible().unwrap());
    assert!(app.get_webview_window(&label).is_some(), "the call window stays");
    // The call over: its window closed by the main window's page, the
    // tray's rule (hidden to the tray here) run, nothing hung up.
    ok(&main, "call_window_close", json!({ "key": "k1" }));
    until("the call window gone", || app.get_webview_window(&label).is_none());
    until("the screensaver let go", || *saver.uninhibited.lock().unwrap() == vec![77]);
    assert!(!main.is_visible().unwrap());
    assert_eq!(hangs().len(), before);
    main.show().unwrap();
    until("shown again", || main.is_visible().unwrap());

    // The Inhibit portal there: it is asked, idle and suspend, and its
    // request closed when the call window goes; the screensaver not again.
    let (inhibitor, request) = (Inhibitor::default(), Request::default());
    let portal_owner: String = cx
        .bus
        .call_method(Some("org.freedesktop.DBus"), "/org/freedesktop/DBus", Some("org.freedesktop.DBus"), "GetNameOwner", &("org.freedesktop.portal.Desktop",))
        .ok()
        .and_then(|m| m.body().deserialize::<String>().ok())
        .unwrap_or_default();
    let held = cx.held.lock().unwrap().iter().find(|c| c.unique_name().is_some_and(|n| n.as_str() == portal_owner)).cloned();
    let portal = match held {
        Some(c) => c,
        None => {
            let c = serve("org.freedesktop.portal.Desktop", "/org/freedesktop/portal/desktop", Portal::default());
            cx.keep(c.clone());
            c
        }
    };
    assert!(portal.object_server().at("/org/freedesktop/portal/desktop", inhibitor.clone()).unwrap());
    assert!(portal.object_server().at(INHIBIT_REQUEST, request.clone()).unwrap());
    // Low 9: a decline the main window did not take, left to the shell.
    let label = open("k2", "s2").as_str().unwrap().to_owned();
    until("the second call window", || app.get_webview_window(&label).is_some());
    until("the portal asked", || inhibitor.asked.lock().unwrap().len() == 1);
    let (flags, reason, token) = inhibitor.asked.lock().unwrap()[0].clone();
    assert_eq!((flags, reason.as_str()), (crate::inhibit_logic::PORTAL_FLAGS, "A call is in progress"));
    assert!(token.starts_with("anotherim_call_"), "{token}");
    let call = app.get_webview_window(&label).unwrap();
    ok(&call, "call_window_attach", json!({}));
    ok(&call, "call_window_done", json!({ "hangUp": true, "action": "reject" }));
    until("the second call window gone", || app.get_webview_window(&label).is_none());
    until("the portal's request closed", || request.closed.load(Ordering::SeqCst) == 1);
    assert_eq!(saver.inhibited.lock().unwrap().len(), 1, "the portal, not the screensaver, the second time");
    until("the call declined by the shell", || sent().iter().any(|f| f.contains(r#""calls","reject""#) && f.contains(r#""sid":"s2""#)));
    assert!(main.is_visible().unwrap());
}

/// An incoming call's own notice: critical, resident, never
/// expiring, Answer and Decline; its buttons told to the main window as a
/// call window's are, Answer and a click raising the call's window with
/// the click's activation token, or the main window where it has none.
fn call_notices(cx: &Ctx) {
    let app = &cx.app;
    let main = cx.main();
    let signal = |member: &str, body: &(u32, &str)| {
        cx.bus.emit_signal(None::<&str>, "/org/freedesktop/Notifications", "org.freedesktop.Notifications", member, body).unwrap();
    };
    let count = || cx.notices.shown.lock().unwrap().len();
    let shown = |n: usize| {
        until("the call's notice", || count() >= n);
        cx.notices.shown.lock().unwrap()[n - 1].clone()
    };
    let before = count();
    let args = |key: &str| json!({ "key": key, "title": "Bob", "body": "Incoming <video> call", "answer": "Ответить", "decline": "", "icon": null });
    assert_eq!(ok(&main, "notify_call", args("c1")), json!(true));
    let n = shown(before + 1);
    assert_eq!((n.summary.as_str(), n.body.as_str()), ("Bob", "Incoming &lt;video&gt; call"));
    assert_eq!((n.urgency, n.quiet, n.resident, n.timeout, n.category.as_deref()), (2, true, true, 0, Some("call.incoming")));
    assert_eq!(n.actions, ["default", "", "answer", "Ответить", "decline", "Decline"]);
    // The same call again: its notice replaced, not a second one.
    ok(&main, "notify_call", args("c1"));
    assert_eq!(shown(before + 2).replaces, n.id);
    // Not from a window that does not own the calls; no key, or one too long.
    let call = ok(&main, "call_window_open", json!({ "key": "c1", "acc": "ann@example.org", "sid": "s1", "title": "Call with Bob", "raise": false })).as_str().unwrap().to_owned();
    until("the call window", || app.get_webview_window(&call).is_some());
    let window = app.get_webview_window(&call).unwrap();
    assert!(invoke(&window, "notify_call", args("c9")).is_err());
    assert_eq!(err(&main, "notify_call", args("")), "no call");
    assert_eq!(err(&main, "notify_call", args(&"x".repeat(crate::call_windows::MAX_ID + 1))), "no call");

    let actions = hear(app, "call-window://action");
    let clicks = hear(app, "notification://activated");
    // Decline: the page told, nothing brought up.
    window.hide().unwrap();
    until("the call window hidden", || !window.is_visible().unwrap());
    signal("ActionInvoked", &(n.id, "decline"));
    assert_eq!(next(&actions), json!({ "key": "c1", "action": "reject" }));
    std::thread::sleep(Duration::from_millis(200));
    assert!(!window.is_visible().unwrap(), "a decline raises nothing");
    // Answer, with the server's token: the page told, the call's window up.
    signal("ActivationToken", &(n.id, "call-token_TIME7"));
    signal("ActionInvoked", &(n.id, "answer"));
    assert_eq!(next(&actions), json!({ "key": "c1", "action": "accept" }));
    until("the call window raised", || window.is_visible().unwrap());
    // A click on the notice: the window up, the call left ringing.
    window.hide().unwrap();
    until("the call window hidden", || !window.is_visible().unwrap());
    signal("ActionInvoked", &(n.id, "default"));
    until("the call window raised by the click", || window.is_visible().unwrap());
    // An action of no call's notice, and one no button of ours sends.
    signal("ActionInvoked", &(4243, "answer"));
    signal("ActionInvoked", &(n.id, "inline-reply"));
    quiet(&actions);
    quiet(&clicks);

    // A call with no window of its own (drawn in the main window's sheet):
    // Answer takes it and brings the main window up, the sheet opened.
    ok(&main, "notify_call", args("c2"));
    let two = shown(before + 3);
    assert_ne!(two.id, n.id);
    main.hide().unwrap();
    until("the main window hidden", || !main.is_visible().unwrap());
    signal("ActionInvoked", &(two.id, "answer"));
    assert_eq!(next(&actions), json!({ "key": "c2", "action": "accept" }));
    assert_eq!(next(&actions), json!({ "key": "c2", "action": "expand" }));
    until("the main window raised", || main.is_visible().unwrap());

    // Withdrawn as the call stops ringing; a second withdraw closes nothing.
    let closed = cx.notices.closed.lock().unwrap().len();
    ok(&main, "notify_call_withdraw", json!({ "key": "c1" }));
    ok(&main, "notify_call_withdraw", json!({ "key": "c1" }));
    assert_eq!(cx.notices.closed.lock().unwrap()[closed..], [n.id]);
    assert!(invoke(&window, "notify_call_withdraw", json!({ "key": "c2" })).is_err());
    // Dismissed by the person: forgotten, its buttons no longer the call's.
    cx.bus.emit_signal(None::<&str>, "/org/freedesktop/Notifications", "org.freedesktop.Notifications", "NotificationClosed", &(two.id, 2u32)).unwrap();
    std::thread::sleep(Duration::from_millis(200));
    ok(&main, "notify_call_withdraw", json!({ "key": "c2" }));
    assert_eq!(cx.notices.closed.lock().unwrap().len(), closed + 1);
    signal("ActionInvoked", &(two.id, "answer"));
    quiet(&actions);
    // A server that refuses.
    cx.notices.refuse.store(true, Ordering::SeqCst);
    assert!(err(&main, "notify_call", args("c3")).starts_with("Notify failed"));
    cx.notices.refuse.store(false, Ordering::SeqCst);
    ok(&main, "call_window_close", json!({ "key": "c1" }));
    until("the call window gone", || app.get_webview_window(&call).is_none());
}

/// Only the notification server's own signals count (B2-H1), and a flood
/// of them while a call's `Notify` is out stops nothing (B2-M1).
fn notice_signals(cx: &Ctx) {
    const PATH: &str = "/org/freedesktop/Notifications";
    const IFACE: &str = "org.freedesktop.Notifications";
    let app = &cx.app;
    let main = cx.main();
    let actions = hear(app, "call-window://action");
    let clicks = hear(app, "notification://activated");
    let count = || cx.notices.shown.lock().unwrap().len();
    let shown = |n: usize| {
        until("the notice", || count() >= n);
        cx.notices.shown.lock().unwrap()[n - 1].clone()
    };
    let args = |key: &str| json!({ "key": key, "title": "Eve", "body": "Incoming call", "answer": "Answer", "decline": "Decline", "icon": null });
    let before = count();
    assert_eq!(ok(&main, "notify_call", args("f1")), json!(true));
    let call = shown(before + 1);
    let key = "ann@example.org\u{1f}eve@example.org";
    ok(&main, "notify_show", json!({ "key": key, "title": "Eve", "body": "hi" }));
    let chat = shown(before + 2);

    // Another peer of the bus: broadcast, unicast to the app's own
    // connection, and a flood of tokens -- none of it counts.
    let forger = zbus::blocking::Connection::session().unwrap();
    let me = crate::bus::session().unwrap().unique_name().unwrap().to_string();
    for to in [None, Some(me.as_str())] {
        forger.emit_signal(to, PATH, IFACE, "ActionInvoked", &(call.id, "answer")).unwrap();
        forger.emit_signal(to, PATH, IFACE, "ActionInvoked", &(chat.id, "default")).unwrap();
        forger.emit_signal(to, PATH, IFACE, "NotificationClosed", &(call.id, 2u32)).unwrap();
    }
    for id in 0..200u32 {
        forger.emit_signal(None::<&str>, PATH, IFACE, "ActivationToken", &(id, "forged")).unwrap();
    }
    quiet(&actions);
    quiet(&clicks);
    // The server's own still do, and the call's notice is still known.
    cx.bus.emit_signal(None::<&str>, PATH, IFACE, "ActionInvoked", &(call.id, "decline")).unwrap();
    assert_eq!(next(&actions), json!({ "key": "f1", "action": "reject" }));

    // A call's Notify the server sits on, and 100 of its signals meanwhile:
    // the session connection reads on, so the next notice is answered.
    cx.notices.hold.store(true, Ordering::SeqCst);
    let owner = main.clone();
    let ringing = std::thread::spawn(move || invoke(&owner, "notify_call", json!({ "key": "f2", "title": "Eve", "body": "Incoming call", "answer": "Answer", "decline": "Decline", "icon": null })).map(Answer::json));
    until("the call's Notify held", || cx.notices.holding.load(Ordering::SeqCst));
    for id in 0..100u32 {
        cx.bus.emit_signal(None::<&str>, PATH, IFACE, "NotificationClosed", &(50_000 + id, 1u32)).unwrap();
    }
    let began = Instant::now();
    ok(&main, "notify_show", json!({ "key": key, "title": "Eve", "body": "again" }));
    assert!(began.elapsed() < Duration::from_secs(4), "answered in {:?}", began.elapsed());
    assert_eq!(cx.notices.shown.lock().unwrap().last().unwrap().body, "again");
    // A withdraw of the call while its show is out is not held up either,
    // and the notice that show puts up is closed again.
    let closed = cx.notices.closed.lock().unwrap().len();
    let began = Instant::now();
    ok(&main, "notify_call_withdraw", json!({ "key": "f2" }));
    assert!(began.elapsed() < Duration::from_secs(4), "withdrawn in {:?}", began.elapsed());
    cx.notices.hold.store(false, Ordering::SeqCst);
    assert_eq!(ringing.join().unwrap().unwrap(), json!(true));
    until("the withdrawn call's notice closed", || cx.notices.closed.lock().unwrap().len() > closed);
    ok(&main, "notify_call_withdraw", json!({ "key": "f1" }));
    ok(&main, "notify_withdraw", json!({ "key": key }));
    quiet(&actions);
}

/// KDE's session manager, logging out.
struct Ksmserver;

#[zbus::interface(name = "org.kde.KSMServerInterface")]
impl Ksmserver {
    #[zbus(name = "isShuttingDown")]
    fn is_shutting_down(&self) -> bool {
        true
    }
}

/// The portal's connection: the one an earlier scenario serves the
/// portal's name on, else one served now (and kept).
fn portal_conn(cx: &Ctx) -> zbus::blocking::Connection {
    let owner: String = cx
        .bus
        .call_method(Some("org.freedesktop.DBus"), "/org/freedesktop/DBus", Some("org.freedesktop.DBus"), "GetNameOwner", &("org.freedesktop.portal.Desktop",))
        .ok()
        .and_then(|m| m.body().deserialize::<String>().ok())
        .unwrap_or_default();
    let held = cx.held.lock().unwrap().iter().find(|c| c.unique_name().is_some_and(|n| n.as_str() == owner)).cloned();
    held.unwrap_or_else(|| {
        let c = serve("org.freedesktop.portal.Desktop", "/org/freedesktop/portal/desktop", Portal::default());
        cx.keep(c.clone());
        c
    })
}

/// linux-6: inside the Flatpak, Save goes through the FileChooser portal
/// (the desktop's dialog over the whole home), not GTK's in-sandbox chooser.
fn portal_save(cx: &Ctx) {
    let main = cx.main();
    let portal = portal_conn(cx);
    let chooser = Chooser::default();
    *chooser.conn.lock().unwrap() = Some(portal.clone());
    assert!(portal.object_server().at("/org/freedesktop/portal/desktop", chooser.clone()).unwrap());
    crate::portal::FORCE_FLATPAK.store(true, Ordering::SeqCst);
    let home = std::path::PathBuf::from(std::env::var("HOME").unwrap());
    let docs = home.join("Documents");
    std::fs::create_dir_all(&docs).unwrap();
    let save = |name: &str| {
        invoke_raw(&main, "file_save", InvokeBody::Raw(b"anywhere".to_vec()), &[("x-name", hv(name.as_bytes())), ("x-title", hv("%D0%A1%D0%BE%D1%85%D1%80%D0%B0%D0%BD%D0%B8%D1%82%D1%8C".as_bytes()))])
    };
    // Picked in Documents, a folder the sandbox does not see: written there.
    *chooser.answer.lock().unwrap() = (0, vec![format!("file://{}/picked%20one.txt", docs.display())]);
    let saved = save("report.txt").unwrap().json();
    let picked = docs.join("picked one.txt");
    assert_eq!(saved, json!(picked));
    assert_eq!(std::fs::read(&picked).unwrap(), b"anywhere");
    let (parent, title, options) = chooser.asked.lock().unwrap()[0].clone();
    // Broadway has neither an X11 window nor an xdg-foreign handle.
    assert_eq!((parent.as_str(), title.as_str()), ("", "Сохранить"));
    assert_eq!(options.get("current_name").and_then(|v| String::try_from(v.try_clone().unwrap()).ok()).as_deref(), Some("report.txt"));
    let folder = options.get("current_folder").and_then(|v| Vec::<u8>::try_from(v.try_clone().unwrap()).ok()).unwrap();
    assert!(folder.ends_with(b"\0") && folder.len() > 1, "{folder:?}");
    assert_eq!(options.get("modal").and_then(|v| bool::try_from(v.try_clone().unwrap()).ok()), Some(true));
    // What was saved there is this process's to open.
    ok(&main, "file_open", json!({ "path": picked }));
    until("the opener", || opened().contains(&picked.to_string_lossy().into_owned()));
    // Cancelled; failed; granted with no file; without a title, "Save".
    *chooser.answer.lock().unwrap() = (1, vec![]);
    assert_eq!(save("a.txt").unwrap_err(), json!("cancelled"));
    *chooser.answer.lock().unwrap() = (2, vec![]);
    assert_eq!(save("a.txt").unwrap_err(), json!("the save dialog failed"));
    *chooser.answer.lock().unwrap() = (0, vec!["https://example.org/a".to_owned()]);
    assert_eq!(save("a.txt").unwrap_err(), json!("the save dialog gave no file"));
    *chooser.answer.lock().unwrap() = (1, vec![]);
    assert!(invoke_raw(&main, "file_save", InvokeBody::Raw(b"x".to_vec()), &[("x-name", hv(b"b.txt"))]).is_err());
    assert_eq!(chooser.asked.lock().unwrap().last().unwrap().1, "Save");
    // A quiet save stays out of the dialog, in the Flatpak too.
    let n = chooser.asked.lock().unwrap().len();
    invoke_raw(&main, "file_save", InvokeBody::Raw(b"q".to_vec()), &[("x-name", hv(b"quiet.txt")), ("x-quiet", hv(b"1"))]).unwrap();
    assert_eq!(chooser.asked.lock().unwrap().len(), n);
    // "Save all": the folder chooser through the portal (OpenFile with
    // `directory`), once; the folder picked is named to the page by id.
    *chooser.answer.lock().unwrap() = (0, vec![format!("file://{}", docs.display())]);
    let got = ok(&main, "file_pick_folder", json!({ "title": "Save all" }));
    assert_eq!(got["path"], json!(docs));
    let id = got["id"].as_str().unwrap().to_owned();
    let (_, title, options) = chooser.asked.lock().unwrap().last().unwrap().clone();
    assert_eq!(title, "Save all");
    assert_eq!(options.get("directory").and_then(|v| bool::try_from(v.try_clone().unwrap()).ok()), Some(true));
    let into = invoke_raw(&main, "file_save", InvokeBody::Raw(b"all".to_vec()), &[("x-name", hv(b"one.txt")), ("x-folder", hv(id.as_bytes()))]).unwrap().json();
    assert_eq!(into, json!(docs.join("one.txt")));
    *chooser.answer.lock().unwrap() = (1, vec![]);
    assert_eq!(err(&main, "file_pick_folder", json!({})), "cancelled");
    assert_eq!(chooser.asked.lock().unwrap().last().unwrap().1, "Save all");
    // N3-4: another peer on the bus answers first, granting a file of its
    // choosing on our request's path: not believed; the portal's own
    // answer (here: cancelled) is.
    let stranger = zbus::blocking::Connection::session().unwrap();
    let target = home.join("forged.txt");
    *chooser.forger.lock().unwrap() = Some((stranger, format!("file://{}", target.display())));
    *chooser.answer.lock().unwrap() = (1, vec![]);
    assert_eq!(save("c.txt").unwrap_err(), json!("cancelled"));
    assert!(!target.exists(), "the forged answer was written to");
    *chooser.forger.lock().unwrap() = None;
    crate::portal::FORCE_FLATPAK.store(false, Ordering::SeqCst);
    portal.object_server().remove::<Chooser, _>("/org/freedesktop/portal/desktop").unwrap();
}

/// linux-8: in the Flatpak with no tray icon, "Stay connected" and
/// autostart go through the Background portal; once it allows, closing the
/// window hides it (the desktop lists the app among its background apps).
fn background_portal(cx: &Ctx) {
    let app = &cx.app;
    let main = cx.main();
    let tray = || ok(&main, "tray_status", json!({}));
    let status = || ok(&main, "background_status", json!({}));
    let before = tray();
    ok(&main, "tray_set", json!({ "showIcon": false, "stayConnected": false }));
    ok(&main, "background_set", json!({ "autostart": false }));
    let portal = portal_conn(cx);
    let bgp = Backgrounder::default();
    *bgp.conn.lock().unwrap() = Some(portal.clone());
    assert!(portal.object_server().at("/org/freedesktop/portal/desktop", bgp.clone()).unwrap());
    let opt = |o: &HashMap<String, OwnedValue>, k: &str| -> String {
        let Some(v) = o.get(k) else { return String::new() };
        if let Ok(b) = bool::try_from(v) {
            return b.to_string();
        }
        if let Ok(list) = Vec::<String>::try_from(v.try_clone().unwrap()) {
            return list.join(" ");
        }
        String::try_from(v.try_clone().unwrap()).unwrap_or_default()
    };

    // Outside the Flatpak: nothing asked, nothing offered without the icon.
    crate::background_portal::start(app);
    assert_eq!(tray()["background"], json!(""));
    assert_eq!(status()["hide_on_close_available"], json!(false));

    crate::portal::FORCE_FLATPAK.store(true, Ordering::SeqCst);
    app.state::<crate::tray::Tray>().set_background_pending(true);
    crate::background_portal::start(app);
    until("the portal found", || tray()["background"] == json!("possible"));
    assert!(bgp.asked.lock().unwrap().is_empty(), "nothing wanted, nothing asked");
    let s = status();
    assert_eq!((s["hide_on_close_available"].clone(), s["hide_on_close_where"].clone()), (json!(true), json!("background")), "{s}");
    assert_eq!((s["autostart_available"].clone(), s["autostart"].clone()), (json!(true), json!(false)), "{s}");
    // Not allowed yet: closing still quits, so the window is not left hidden by it.
    // Turned on: asked, allowed, kept among the background apps.
    *bgp.answer.lock().unwrap() = (0, true, false);
    let t = ok(&main, "tray_set", json!({ "stayConnected": true }));
    assert_eq!((t["background"].clone(), t["stay_connected"].clone()), (json!("granted"), json!(true)), "{t}");
    let asked = bgp.asked.lock().unwrap()[0].clone();
    assert_eq!(opt(&asked, "autostart"), "false");
    assert_eq!(opt(&asked, "commandline"), "anotherim --background");
    assert!(opt(&asked, "reason").contains("Stay connected"), "{}", opt(&asked, "reason"));
    main.close().unwrap();
    until("hidden, not quit", || !main.is_visible().unwrap());
    main.show().unwrap();
    until("shown again", || main.is_visible().unwrap());
    // Autostart: the portal writes the entry, and says so.
    *bgp.answer.lock().unwrap() = (0, true, true);
    let s = ok(&main, "background_set", json!({ "autostart": true }));
    assert_eq!(s["autostart"], json!(true), "{s}");
    assert_eq!(opt(bgp.asked.lock().unwrap().last().unwrap(), "autostart"), "true");
    *bgp.answer.lock().unwrap() = (0, true, false);
    assert_eq!(ok(&main, "background_set", json!({ "autostart": false }))["autostart"], json!(false));
    assert_eq!(opt(bgp.asked.lock().unwrap().last().unwrap(), "autostart"), "false");
    // Refused: nothing offered, closing quits again, autostart unavailable.
    app.state::<crate::tray::Tray>().set_background(crate::tray_logic::Background::Possible);
    *bgp.answer.lock().unwrap() = (1, false, false);
    let t = ok(&main, "tray_set", json!({ "stayConnected": true }));
    assert_eq!(t["background"], json!(""), "{t}");
    let s = status();
    assert_eq!((s["hide_on_close_available"].clone(), s["autostart_available"].clone(), s["hide_on_close_where"].clone()), (json!(false), json!(false), json!("")), "{s}");
    assert_eq!(err(&main, "background_set", json!({ "autostart": true })), "autostart is not available on this platform");
    ok(&main, "background_set", json!({ "autostart": false }));
    // At start with "Stay connected" on: asked at once.
    app.state::<crate::tray::Tray>().set_background(crate::tray_logic::Background::None);
    *bgp.answer.lock().unwrap() = (0, true, false);
    let n = bgp.asked.lock().unwrap().len();
    crate::background_portal::start(app);
    until("asked at start", || bgp.asked.lock().unwrap().len() == n + 1);
    until("allowed at start", || tray()["background"] == json!("granted"));

    crate::portal::FORCE_FLATPAK.store(false, Ordering::SeqCst);
    app.state::<crate::tray::Tray>().set_background(crate::tray_logic::Background::None);
    portal.object_server().remove::<Backgrounder, _>("/org/freedesktop/portal/desktop").unwrap();
    ok(&main, "tray_set", json!({ "showIcon": before["show_icon"], "stayConnected": before["stay_connected"] }));
}

/// A second launch, as the single-instance plugin hands it over the bus:/// A second launch, as the single-instance plugin hands it over the bus:/// A second launch, as the single-instance plugin hands it over the bus:
/// an `xmpp:` link kept for the page, the window used last brought up.
fn second_launch(cx: &Ctx) {
    let app = &cx.app;
    let main = cx.main();
    let links = hear(app, crate::deep_link::DEEP_LINK_EVENT);
    main.hide().unwrap();
    until("hidden", || !main.is_visible().unwrap());
    let launch = |argv: Vec<&str>| {
        cx.bus
            .call_method(Some("im.another.messenger.SingleInstance"), "/im/another/messenger/SingleInstance", Some("org.SingleInstance.DBus"), "ExecuteCallback", &(argv, "/"))
            .unwrap();
    };
    launch(vec!["anotherim", "xmpp:bob@example.org?message"]);
    next(&links);
    assert_eq!(ok(&main, "deep_link_take", json!({})), json!("xmpp:bob@example.org?message"));
    until("brought up", || main.is_visible().unwrap());
    launch(vec!["anotherim"]);
    // A second launch that brought the desktop's startup token
    // (activation.rs forward_second_launch): the window up with it.
    main.hide().unwrap();
    until("hidden again", || !main.is_visible().unwrap());
    launch(vec!["anotherim", "--activation-token=dock-token_TIME7"]);
    until("brought up with a token", || main.is_visible().unwrap());
    quiet(&links);
    // What the display lets the call window do: everything off Wayland.
    assert_eq!(ok(&main, "display_caps", json!({})), json!({ "can_place": true, "wayland": false }));
}

/// What only the page itself can do: fetch the native video stream's
/// scheme, ask for the microphone, and be refused another site.
fn the_page(cx: &Ctx) {
    let main = cx.main();
    // WebKit's stand-in microphone and camera, so a request reaches the
    // app's answer rather than failing for want of a device.
    let (tx, rx) = channel();
    main.with_webview(move |wv| {
        use webkit2gtk::{SettingsExt, WebViewExt};
        if let Some(settings) = WebViewExt::settings(&wv.inner()) {
            settings.set_enable_media_stream(true);
            settings.set_enable_mock_capture_devices(true);
        }
        let _ = tx.send(());
    })
    .unwrap();
    rx.recv_timeout(WAIT).unwrap();
    main.eval(
        r#"(async () => {
            const out = [];
            try { const r = await fetch('tackyvideo://localhost/nostream'); out.push(r.status, r.headers.get('X-Frame-Seq')); } catch (e) { out.push('fetch: ' + e); }
            try { await navigator.mediaDevices.getUserMedia({ audio: true }); out.push('media'); } catch (e) { out.push(e.name); }
            try { out.push(await Notification.requestPermission()); } catch (e) { out.push(e.name); }
            window.__TAURI_INTERNALS__.invoke('tacky_send', { frame: JSON.stringify(['probe', 'page', out]) });
        })()"#,
    )
    .unwrap();
    until("the page's probe", || sent().iter().any(|f| f.starts_with(r#"["probe","page""#)));
    let probe: Value = serde_json::from_str(sent().iter().find(|f| f.starts_with(r#"["probe","page""#)).unwrap()).unwrap();
    assert_eq!(probe[2][0], json!(404), "{probe}");
    // The page reads the answer's headers across schemes: its own origin
    // is let read, not every one.
    assert_eq!(probe[2][1], json!("0"), "the frame's number readable by the app's page: {probe}");
    assert_eq!(probe[2][2], json!("media"), "the app's own page may record: {probe}");
    assert_eq!(probe[2][3], json!("denied"), "any other permission is left to WebKit, which refuses it: {probe}");

    // N-4: the video scheme answers the windows that draw a call alone; the
    // app's own page in any other webview (an XML console's label, one the
    // shell knows nothing of) is refused before a stream is looked up, so
    // not the 404 that the page window gets.
    for label in [crate::console_windows::label_for("zed@example.org"), "stranger".to_owned()] {
        let (a, l) = (cx.app.clone(), label.clone());
        on_main(&cx.app, move || tauri::WebviewWindowBuilder::new(&a, l, tauri::WebviewUrl::App("index.html".into())).build().map(|_| ()).unwrap());
        let w = cx.app.get_webview_window(&label).unwrap();
        let title = || {
            let (tx, rx) = channel();
            w.with_webview(move |wv| {
                use webkit2gtk::WebViewExt;
                let _ = tx.send(WebViewExt::title(&wv.inner()).map(|t| t.to_string()).unwrap_or_default());
            })
            .unwrap();
            rx.recv_timeout(WAIT).unwrap()
        };
        let end = Instant::now() + WAIT;
        let seen = loop {
            let t = title();
            if let Some(v) = t.strip_prefix("video:") {
                break v.to_owned();
            }
            assert!(Instant::now() < end, "{label}: no answer to the video probe");
            w.eval(
                r#"if (location.protocol === 'tauri:' && !window.__videoProbe) { window.__videoProbe = 1;
                    fetch('tackyvideo://localhost/nostream').then((r) => r.status, (e) => 'fetch: ' + e.name).then((v) => { document.title = 'video:' + v; }); }"#,
            )
            .unwrap();
            std::thread::sleep(Duration::from_millis(200));
        };
        assert_ne!(seen, "404", "{label}: the video scheme answered a window that draws no call");
        w.destroy().unwrap();
    }

    let before = main.url().unwrap();
    main.navigate("https://example.org/".parse().unwrap()).unwrap();
    std::thread::sleep(Duration::from_millis(500));
    assert_eq!(main.url().unwrap().scheme(), before.scheme(), "another site is never loaded in the app's window");
}

/// The value of the page's JavaScript `expr` (awaited), read back through
/// the backend's log as the page's own `tacky_send` frame.
fn page_value(window: &WebviewWindow, expr: &str) -> Value {
    static N: AtomicU32 = AtomicU32::new(0);
    let id = format!("value-{}", N.fetch_add(1, Ordering::SeqCst));
    window
        .eval(format!(
            "(async () => {{ let v; try {{ v = await ({expr}); }} catch (e) {{ v = 'threw: ' + e; }} \
             window.__TAURI_INTERNALS__.invoke('tacky_send', {{ frame: JSON.stringify(['probe', '{id}', v === undefined ? null : v]) }}); }})()"
        ))
        .unwrap();
    let head = format!(r#"["probe","{id}","#);
    until(&format!("the page's {expr}"), || sent().iter().any(|f| f.starts_with(&head)));
    let frame: Value = serde_json::from_str(sent().iter().find(|f| f.starts_with(&head)).unwrap()).unwrap();
    frame[2].clone()
}

/// interop#88 bug 2 as a regression case, the page in the loop: the UI on
/// its mock backend in the real window, its notices through the shell to
/// the fake notification server. A notice; then a message in the chat open
/// in the focused window (none, as libtacky raises none for a chat looked
/// at; the page plays its pop); the window iconified; a message again: its
/// notice must reach the server within 5 s. Skipped without the mock's
/// build (`make build-mock`, which `make coverage-shell-all` makes first).
fn page_notices(cx: &Ctx) {
    let app = &cx.app;
    let main = cx.main();
    if app.asset_resolver().get("ui/index.html".to_owned()).is_none() {
        eprintln!("app_tests: page_notices skipped, no mock UI beside the test page (make build-mock)");
        return;
    }
    const PAVEL: &str = "pavel@another.im";
    let looking = format!("anotherim.backend.request('chats', 'looking', {{ acc: 'ann@another.im', jid: '{PAVEL}' }})");
    let count = || cx.notices.shown.lock().unwrap().len();
    main.navigate(main.url().unwrap().join("/ui/index.html?backend=mock&quiet").unwrap()).unwrap();
    main.show().unwrap();
    main.set_focus().unwrap();
    until("the mock page up with Pavel's chat", || {
        page_value(&main, &format!("!!window.anotherim?.store?.state?.chats?.some((c) => c.jid === '{PAVEL}')")) == json!(true)
    });
    // A message with no chat open: its notice.
    let before = count();
    main.eval("anotherim.backend.notify('mock', 'incoming', {})").unwrap();
    until("the first notice", || count() > before);
    // The chat open in the focused window, a message in it: on screen, no notice.
    main.eval(&format!("anotherim.store.openChat('{PAVEL}')")).unwrap();
    until("the chat on screen", || page_value(&main, &looking) == json!(true));
    let seen = count();
    main.eval("anotherim.backend.notify('mock', 'incoming', {})").unwrap();
    std::thread::sleep(Duration::from_millis(1500));
    assert_eq!(count(), seen, "no notice for the chat looked at");
    // Iconified: the chat no longer on screen, and the next message's
    // notice reaches the server.
    main.minimize().unwrap();
    let end = Instant::now() + Duration::from_secs(3);
    while page_value(&main, &looking) == json!(true) && Instant::now() < end {
        std::thread::sleep(Duration::from_millis(100));
    }
    // Broadway keeps an iconified window's page visible and focused; the
    // window hidden is what WebKitGTK's page then sees as X11's iconify
    // (visibilityState hidden).
    if page_value(&main, &looking) == json!(true) {
        eprintln!("app_tests: page_notices: no iconify on this display, the window hidden instead");
        main.hide().unwrap();
    }
    until("the chat hidden with the window", || page_value(&main, &looking) == json!(false));
    let began = Instant::now();
    main.eval("anotherim.backend.notify('mock', 'incoming', {})").unwrap();
    while count() == seen {
        assert!(began.elapsed() < Duration::from_secs(5), "no notice within 5 s after the window was iconified (bug 2)");
        std::thread::sleep(Duration::from_millis(20));
    }
    let n = cx.notices.shown.lock().unwrap().last().unwrap().clone();
    assert!(n.summary.contains("Pavel"), "{n:?}");
    main.unminimize().unwrap();
    main.show().unwrap();
}

/// A page whose web process is killed (a crash, the system short of memory)
/// is loaded again and works, in the window it was in; one that dies again
/// and again is left alone (web_process.rs).
fn dead_page(cx: &Ctx) {
    let main = cx.main();
    main.navigate(main.url().unwrap().join("/index.html").unwrap()).unwrap();
    std::thread::sleep(Duration::from_millis(500));
    // A page that was loaded anew, and answers; none within `wait`: false.
    let fresh = |n: usize, wait: Duration| {
        let end = Instant::now() + wait;
        let head = format!(r#"["probe","fresh-{n}""#);
        while Instant::now() < end {
            main.eval(format!(
                "window.__old || window.__TAURI_INTERNALS__.invoke('tacky_send', {{ frame: JSON.stringify(['probe', 'fresh-{n}', location.pathname]) }})"
            ))
            .unwrap();
            std::thread::sleep(Duration::from_millis(100));
            if sent().iter().any(|f| f.starts_with(&head)) {
                return true;
            }
        }
        false
    };
    for n in 0..=crate::web_process::MAX {
        assert_eq!(page_value(&main, "window.__old = 1"), json!(1));
        let pids: Vec<String> = webkit_children().into_iter().filter(|(comm, _)| comm.contains("Web")).map(|(_, pid)| pid).collect();
        assert!(!pids.is_empty());
        assert!(std::process::Command::new("kill").arg("-9").args(&pids).status().unwrap().success());
        if n == crate::web_process::MAX {
            assert!(!fresh(n, Duration::from_secs(3)), "a page that keeps dying is not loaded for ever");
            break;
        }
        assert!(fresh(n, WAIT), "the page is back after its process was killed ({n})");
    }
    main.reload().unwrap();
    assert!(fresh(99, WAIT));
}

/// Every window beside the main one takes its page's process with it: the
/// view is freed, and WebKit then ends the process. A view still referenced
/// after its window is destroyed keeps the process, a hundred MB or so, until
/// the app quits (wry before 0.57.3, by its own IPC handler). Each kind on its
/// own, a few of each, so that one process WebKit may keep in hand is not taken
/// for one kept by every window.
fn pages_let_go(cx: &Ctx) {
    const N: usize = 3;
    let app = &cx.app;
    let main = cx.main();
    let acc = "ann@example.org";
    let web = || webkit_children().into_iter().filter(|(comm, _)| comm.contains("WebKitWebPro")).count();
    let others = || app.webview_windows().into_keys().filter(|l| l != "main").count();
    until("the main window alone", || others() == 0);
    let label = |v: Value| v.as_str().unwrap().to_owned();
    type Open<'a> = Box<dyn Fn(usize) -> String + 'a>;
    let instance = "c".repeat(32);
    let kinds: [(&str, Open<'_>); 4] = [
        ("call", Box::new(|n| label(ok(&main, "call_window_open", json!({ "key": format!("go{n}"), "acc": acc, "sid": format!("go{n}"), "title": "Call", "raise": false }))))),
        ("page", Box::new(|_| label(ok(&main, "window_open", json!({ "acc": acc }))))),
        ("console", Box::new(|_| {
            ok(&main, "xml_console_window", json!({ "acc": acc, "title": "Console", "width": null, "height": null }));
            crate::console_windows::label_for(acc)
        })),
        ("app", Box::new(|_| {
            apphost_seal::hand(&main, &instance, 9, "read", "C");
            apphost_seal::open(&main, &instance)
        })),
    ];
    let mut kept = Vec::new();
    for (kind, open) in &kinds {
        let before = web();
        for n in 0..N {
            let l = open(n);
            until("the window", || app.get_webview_window(&l).is_some());
            let w = app.get_webview_window(&l).unwrap();
            // Its page is there and has run.
            std::thread::sleep(Duration::from_millis(500));
            match *kind {
                "call" => drop(ok(&main, "call_window_close", json!({ "key": format!("go{n}") }))),
                "app" => drop(ok(&main, "apphost_close", json!({ "label": l }))),
                _ => w.destroy().unwrap(),
            }
            drop(w);
            until("the window gone", || app.get_webview_window(&l).is_none());
        }
        let end = Instant::now() + Duration::from_secs(10);
        while web() > before && Instant::now() < end {
            std::thread::sleep(Duration::from_millis(100));
        }
        eprintln!("app_tests: pages_let_go: {kind}: {before} web processes before, {} after {N} windows", web());
        if web() > before {
            kept.push(format!("{kind}: {} of {N}", web() - before));
        }
    }
    assert!(kept.is_empty(), "web processes outlived their windows: {}", kept.join(", "));
}

/// A request of the shell's own the backend never answers: given up on.
fn unanswered(_cx: &Ctx) {
    assert_eq!(crate::app::shell_request("fake", "quiet", "{}").unwrap_err(), "the backend did not answer fake quiet");
}

/// Quit as the page's Ctrl+Q does: the app leaves its event loop and the
/// backend is stopped, waited for.
fn quit(cx: &Ctx) {
    let told = hear(&cx.app, "app://quit");
    let _ = invoke(&cx.main(), "app_quit", json!({}));
    // The pages first, while the backend still takes their drafts.
    next(&told);
}

/// The processes this one started that run WebKit (its web and network
/// processes), by their parent and their name; each with its pid.
fn webkit_children() -> Vec<(String, String)> {
    let me = std::process::id().to_string();
    let mut found = Vec::new();
    for entry in std::fs::read_dir("/proc").into_iter().flatten().flatten() {
        let Ok(stat) = std::fs::read_to_string(entry.path().join("stat")) else { continue };
        // pid (comm) state ppid ...: the name may hold spaces, the ppid
        // follows its closing parenthesis.
        let Some(close) = stat.rfind(')') else { continue };
        let ppid = stat[close + 1..].split_whitespace().nth(1).unwrap_or("");
        let comm = stat.find('(').map(|o| stat[o + 1..close].to_owned()).unwrap_or_default();
        if ppid == me && comm.contains("WebKit") {
            found.push((comm, entry.file_name().to_string_lossy().into_owned()));
        }
    }
    found
}

/// A push as the distributor hands it to the connector, once the app has its
/// name on the bus: a bus that starts the app for a push waits for it too.
fn push_message(cx: &Ctx, bytes: Vec<u8>) {
    until("the connector on the bus", || {
        cx.bus
            .call_method(Some("org.freedesktop.DBus"), "/org/freedesktop/DBus", Some("org.freedesktop.DBus"), "NameHasOwner", &("im.another.messenger",))
            .and_then(|m| m.body().deserialize::<bool>())
            .unwrap()
    });
    let mut args: HashMap<&str, ZValue<'_>> = HashMap::new();
    args.insert("token", ZValue::from("anotherim-test"));
    args.insert("message", ZValue::from(bytes));
    args.insert("id", ZValue::from("m1"));
    cx.bus
        .call_method(Some("im.another.messenger"), "/org/unifiedpush/Connector", Some("org.unifiedpush.Connector2"), "Message", &(args,))
        .unwrap();
}

/// Whether the event loop still runs: the main thread answers.
fn loop_runs(app: &AppHandle) -> bool {
    let (tx, rx) = channel();
    app.run_on_main_thread(move || {
        let _ = tx.send(());
    })
    .is_ok()
        && rx.recv_timeout(Duration::from_secs(2)).is_ok()
}

/// Started by the distributor for a push (`--unifiedpush --background`),
/// under a profile: no window, no WebKit, no backend; the push's
/// notice up, and the app still there past the grace while it is; a click
/// on it makes the whole app, its page opening the notice's chat.
fn push_start(cx: &Ctx) {
    let app = &cx.app;
    std::thread::sleep(Duration::from_millis(500));
    assert!(app.webview_windows().is_empty(), "no window for a push");
    assert!(webkit_children().is_empty(), "no WebKit for a push: {:?}", webkit_children());
    assert!(fake_tacky::log("").is_empty(), "no backend for a push");
    assert!(!crate::app::risen());
    // The push: its notice.
    push_message(cx, push_for(&cx.keys, "T1"));
    until("the push's notice", || cx.notices.shown.lock().unwrap().len() == 1);
    let n = cx.notices.shown.lock().unwrap()[0].clone();
    assert!(n.summary.contains("Pavel") || n.body.contains("Pavel"), "{n:?}");
    // Past the grace (2 s in the tests), the notice up: still here, still
    // nothing made.
    std::thread::sleep(Duration::from_millis(3_000));
    assert!(loop_runs(app), "the push start stays while its notice is up");
    assert!(app.webview_windows().is_empty() && fake_tacky::log("").is_empty());
    // The click, with the server's token: the window, the backend, the chat.
    cx.bus.emit_signal(None::<&str>, "/org/freedesktop/Notifications", "org.freedesktop.Notifications", "ActivationToken", &(n.id, "notice-token_TIME42")).unwrap();
    cx.bus.emit_signal(None::<&str>, "/org/freedesktop/Notifications", "org.freedesktop.Notifications", "ActionInvoked", &(n.id, "default")).unwrap();
    until("the backend", || fake_tacky::log("").iter().any(|e| matches!(e, Event::Created(_))));
    let main = cx.main();
    until("the window shown", || main.is_visible().unwrap());
    assert!(crate::app::risen());
    let url = main.url().unwrap();
    let query: HashMap<String, String> = url.query_pairs().into_owned().collect();
    assert_eq!(query.get("acc").map(String::as_str), Some("ann@another.im"), "{url}");
    assert!(query.get("chat").is_some_and(|c| c.starts_with("pavel@")), "{url}");
    assert_eq!(main.title().unwrap(), "another.im \u{2014} work");
    let Some(Event::Created(args)) = fake_tacky::log("").into_iter().next() else { unreachable!() };
    let at = |flag: &str| args.iter().position(|a| a == flag).map(|i| args[i + 1].clone());
    assert!(at("-data-dir").is_some_and(|d| d.ends_with("profiles/work")), "{args:?}");
    assert!(!args.iter().any(|a| a == "--unifiedpush" || a == "--background"), "the shell's flags are not the backend's: {args:?}");
    let exe_dir = std::env::current_exe().unwrap().parent().unwrap().to_path_buf();
    assert_eq!(at("-webrtc-lib"), Some(exe_dir.join("libtackymedia_webrtc.so").to_string_lossy().into_owned()));
    // The command line's debug level wins over the environment's; the
    // environment's file is taken, the command line naming none.
    assert_eq!(args.iter().filter(|a| *a == "--debug-level").count(), 1, "{args:?}");
    let level = args.iter().position(|a| a == "--debug-level").map(|i| args[i + 1].clone());
    assert_eq!(level.as_deref(), Some("info"));
    assert_eq!(at("--debug-file"), std::env::var("ANOTHERIM_DEBUG_FILE").ok());
    assert!(at("--config-dir").is_some_and(|d| d.ends_with("by-hand")), "{args:?}");
    assert_eq!(at("-config-dir"), None, "the command line's directory, not the profile's too: {args:?}");
    // Past the grace again, the app made: it stays, made once.
    std::thread::sleep(Duration::from_millis(2_500));
    assert!(loop_runs(app));
    assert_eq!(fake_tacky::log("").iter().filter(|e| matches!(e, Event::Created(_))).count(), 1);

    // Started for an xmpp: link too: the page takes it.
    assert_eq!(ok(&main, "deep_link_take", json!({})), json!("xmpp:carol@example.org"));
    // In the Flatpak (FLATPAK_ID): said so, and no autostart.
    assert_eq!(ok(&main, "build_kind", json!({})), json!("flatpak"));
    assert_eq!(ok(&main, "background_status", json!({}))["autostart_available"], json!(false));
    assert_eq!(err(&main, "background_set", json!({ "autostart": true })), "autostart is not available on this platform");
    // The distributor named by $UNIFIEDPUSH_DISTRIBUTOR, short or whole.
    cx.keep(serve("org.unifiedpush.Distributor.aaa", "/org/unifiedpush/Distributor", Distributor::default()));
    assert_eq!(ok(&main, "unifiedpush_status", json!({}))["distributor"], json!("org.unifiedpush.Distributor.aaa"), "the named one not running: the first");
    cx.keep(serve("org.unifiedpush.Distributor.fake", "/org/unifiedpush/Distributor", Distributor::default()));
    assert_eq!(ok(&main, "unifiedpush_status", json!({}))["distributor"], json!("org.unifiedpush.Distributor.fake"));
    // A quiet save goes to the downloads folder the user's directories name.
    let saved = invoke_raw(&main, "file_save", InvokeBody::Raw(b"x".to_vec()), &[("x-name", hv(b"q.txt")), ("x-quiet", hv(b"1"))]).unwrap().json();
    let downloads = std::path::PathBuf::from(std::env::var("HOME").unwrap()).join("Dl");
    assert_eq!(std::path::Path::new(saved.as_str().unwrap()).parent(), Some(downloads.as_path()));
    // The app made from a push leaves as any other.
    let _ = invoke(&main, "app_quit", json!({}));
}

/// Started by the distributor for a push (`--unifiedpush` alone):
/// it stays while its notice is up, a second push holding it, and leaves by
/// itself, made of nothing, once the notice is dismissed.
fn push_leave(cx: &Ctx) {
    let app = &cx.app;
    push_message(cx, push_for(&cx.keys, "T1"));
    until("the push's notice", || cx.notices.shown.lock().unwrap().len() == 1);
    std::thread::sleep(Duration::from_millis(2_500));
    assert!(loop_runs(app), "the push start stays while its notice is up");
    // Dismissed: gone after the grace.
    let n = cx.notices.shown.lock().unwrap()[0].clone();
    cx.bus.emit_signal(None::<&str>, "/org/freedesktop/Notifications", "org.freedesktop.Notifications", "NotificationClosed", &(n.id, 2u32)).unwrap();
    let closed = Instant::now();
    until("the push start leaving", || PUSH_START_LEFT.load(Ordering::SeqCst));
    assert!(closed.elapsed() >= Duration::from_millis(1_500), "not before the grace: {:?}", closed.elapsed());
    assert!(app.webview_windows().is_empty() && webkit_children().is_empty());
}

/// Set as the app's event loop ends (the test's run handler).
static PUSH_START_LEFT: AtomicBool = AtomicBool::new(false);

/// Started with the session (`--background`) as an AppImage, the tray icon
/// off: the window, hidden at start, is shown, since nothing else could
/// bring it back; push keys that do not read are left alone and pushes stay
/// off; and the window's close, with no tray to hide in, quits.
fn background_start(cx: &Ctx) {
    let app = &cx.app;
    until("the backend", || fake_tacky::log("").iter().any(|e| matches!(e, Event::Created(_))));
    let main = cx.main();
    until("the window shown with no tray to bring it back", || main.is_visible().unwrap());
    assert_eq!(ok(&main, "build_kind", json!({})), json!("appimage"));
    assert_eq!(ok(&main, "tray_status", json!({})), json!({ "supported": false, "available": false, "show_icon": false, "stay_connected": false, "background": "" }));
    let e = err(&main, "unifiedpush_status", json!({}));
    assert!(e.contains("does not read as push keys") && e.contains("pushes stay off"), "{e}");
    assert_eq!(err(&main, "unifiedpush_register", json!({ "vapid": "" })), e);
    ok(&main, "unifiedpush_map", json!({ "tag": "T", "acc": "ann@example.org" }));
    assert_eq!(std::fs::read(app.path().app_config_dir().unwrap().join("unifiedpush.json")).unwrap(), b"{", "never written over");
    // The presence key from the system's CSPRNG.
    let k2 = ok(&main, "presence_key_create", json!({ "reason": "r" }));
    assert_eq!(ok(&main, "presence_key_read", json!({ "reason": "r" })), k2);
    // The autostart entry under ~/.config when $XDG_CONFIG_HOME is empty:
    // never on by default, and set by hand it starts
    // the AppImage, not its mount.
    let entry = std::path::PathBuf::from(std::env::var("HOME").unwrap()).join(".config/autostart/im.another.messenger.desktop");
    assert!(!entry.exists(), "not started at login by default");
    ok(&main, "background_set", json!({ "autostart": true }));
    let text = std::fs::read_to_string(&entry).unwrap();
    assert!(text.contains(&format!("Exec={} --background", std::env::var("APPIMAGE").unwrap())), "{text}");
    ok(&main, "background_set", json!({ "autostart": false }));
    assert!(!entry.exists());
    // A finger down in the middle, and the page's title bar asks to move
    // the window by it: once per touch.
    let w = main.clone();
    on_main(app, move || {
        use gtk::prelude::*;
        let gtk_window = w.gtk_window().unwrap();
        let gdk_window = gtk_window.window().unwrap();
        let device = gdk_window.display().default_seat().and_then(|s| s.pointer()).unwrap();
        let ev = gdk_event(gtk::gdk::EventType::TouchBegin, &gdk_window, |raw| unsafe {
            use gtk::glib::translate::ToGlibPtr;
            let t = raw as *mut gtk::gdk::ffi::GdkEventTouch;
            (*t).x_root = 300.0;
            (*t).y_root = 200.0;
            (*t).sequence = 5 as *mut gtk::gdk::ffi::GdkEventSequence;
            gtk::gdk::ffi::gdk_event_set_device(raw, device.to_glib_none().0);
        });
        assert!(!gtk_window.emit_by_name::<bool>("touch-event", &[&ev]), "the page's");
    });
    ok(&main, "window_touch_move", json!({}));
    ok(&main, "window_touch_move", json!({}));
    // Closed with no tray: the app quits.
    main.close().unwrap();
}

/// A GtkSelectionData holding `uris` as text/uri-list, as GTK hands a drop's
/// data to `drag-data-received`.
fn uri_list(uris: &[&std::path::Path]) -> gtk::SelectionData {
    use gtk::glib::translate::{FromGlibPtrFull, ToGlibPtr};
    /// GTK 3's struct (gtkselectionprivate.h), allocated as GTK frees it.
    #[repr(C)]
    struct Raw {
        selection: gtk::gdk::ffi::GdkAtom,
        target: gtk::gdk::ffi::GdkAtom,
        type_: gtk::gdk::ffi::GdkAtom,
        format: i32,
        data: *mut u8,
        length: i32,
        display: *mut gtk::gdk::ffi::GdkDisplay,
    }
    let text: String = uris.iter().map(|p| format!("file://{}\r\n", p.display())).collect();
    let atom = gtk::gdk::Atom::intern("text/uri-list");
    // SAFETY: zeroed as g_slice_new0 would (gtk_selection_data_free takes it
    // back with g_slice_free); gtk_selection_data_set copies the bytes.
    unsafe {
        let raw = gtk::glib::ffi::g_slice_alloc0(std::mem::size_of::<Raw>()) as *mut Raw;
        (*raw).target = atom.to_glib_none().0;
        // The display the list is read for: GTK's own, there for the
        // process's life (GTK takes no reference to it here either).
        (*raw).display = gtk::gdk::Display::default().unwrap().to_glib_none().0;
        gtk::ffi::gtk_selection_data_set(raw.cast(), atom.to_glib_none().0, 8, text.as_ptr(), text.len() as i32);
        gtk::SelectionData::from_glib_full(raw.cast())
    }
}

/// Files dragged into the Flatpak (a `.flatpak-info` of the test's own):
/// the host's paths WebKit gets are set aside for the document portal's,
/// asked for with the portal's key and read off the view's own handler,
/// and the drop the page is told of names those -- through wry's drop and
/// the app's window event, as a real drop goes.
fn portal_drop(cx: &Ctx) {
    use gtk::prelude::*;
    let app = &cx.app;
    let main = cx.main();
    let home = std::path::PathBuf::from(std::env::var("HOME").unwrap());
    let host = home.join("host-view.txt");
    std::fs::write(&host, b"the host's path").unwrap();
    let doc = home.join("doc");
    std::fs::create_dir_all(&doc).unwrap();
    let portal = doc.join("portal-copy.txt");
    std::fs::write(&portal, b"through the portal").unwrap();
    let second = doc.join("portal-second.txt");
    std::fs::write(&second, b"the second drag").unwrap();
    let drops = hear(app, crate::files::DROP_EVENT);
    let asks = crate::app::PORTAL_ASKS.load(std::sync::atomic::Ordering::SeqCst);
    thread_local! {
        /// The one GdkDragContext of every drag, as GTK 3 on Wayland has one
        /// per seat for the whole run.
        static DRAG: std::cell::RefCell<Option<gtk::gdk::DragContext>> = const { std::cell::RefCell::new(None) };
    }
    // One drag over the view, on the GTK thread: WebKit's URI list (info 2)
    // with the host's path, which wry takes; the portal's answers (info
    // 0x5050, None for no files), one set per entry over the view
    // (`entries`, a leave between two); the leave GTK sends before the
    // drop; the drop. Whether wry took it.
    let drag = |entries: Vec<Vec<Option<std::path::PathBuf>>>| {
        let host = host.clone();
        let (tx, rx) = channel();
        main.with_webview(move |wv| {
            let view = wv.inner();
            // WebKit's own handlers (RUN_LAST) are kept out: this is no drag
            // of the pointer, which they would go looking for.
            let mut ours = Vec::new();
            for signal in ["drag-motion", "drag-data-received", "drag-leave", "drag-drop"] {
                ours.push(view.connect_local(signal, false, move |args| {
                    let w = args[0].get::<gtk::Widget>().unwrap();
                    w.stop_signal_emission_by_name(signal);
                    if signal == "drag-motion" || signal == "drag-drop" { Some(false.to_value()) } else { None }
                }));
            }
            let ctx = DRAG.with(|d| {
                d.borrow_mut()
                    .get_or_insert_with(|| {
                        let atoms = [gtk::gdk::Atom::intern("application/vnd.portal.files"), gtk::gdk::Atom::intern("text/uri-list")];
                        gtk::gdk::DragContext::drag_begin(&view.window().unwrap(), &atoms).expect("a drag")
                    })
                    .clone()
            });
            for (i, answers) in entries.iter().enumerate() {
                if i > 0 {
                    view.emit_by_name::<()>("drag-leave", &[&ctx, &0u32]);
                }
                view.emit_by_name::<bool>("drag-motion", &[&ctx, &10i32, &10i32, &0u32]);
                view.emit_by_name::<bool>("drag-motion", &[&ctx, &12i32, &12i32, &0u32]);
                if i == 0 {
                    view.emit_by_name::<()>("drag-data-received", &[&ctx, &10i32, &10i32, &uri_list(&[&host]), &2u32, &0u32]);
                }
                for answer in answers {
                    view.emit_by_name::<()>("drag-data-received", &[&ctx, &10i32, &10i32, &uri_list(answer.as_deref().as_slice()), &0x5050u32, &0u32]);
                }
            }
            view.emit_by_name::<()>("drag-leave", &[&ctx, &0u32]);
            let taken = view.emit_by_name::<bool>("drag-drop", &[&ctx, &10i32, &10i32, &0u32]);
            for id in ours {
                view.disconnect(id);
            }
            let _ = tx.send(taken);
        })
        .unwrap();
        rx.recv_timeout(WAIT).unwrap()
    };
    // The portal's key answered with nothing, then with its file.
    assert!(drag(vec![vec![None, Some(portal.clone())]]), "wry took the drop");
    assert_eq!(next(&drops), json!({ "stage": "enter" }));
    assert_eq!(without_sizes(next(&drops)), json!({ "stage": "drop", "paths": [portal] }), "the portal's file in place of the host's path");
    // A second drag, the same GdkDragContext (the Flatpak on GNOME). It
    // leaves the view and comes back before it
    // drops: its own file, not the first's nor the host's.
    assert!(drag(vec![vec![Some(second.clone())], vec![Some(second.clone())]]), "wry took the second drop");
    assert_eq!(next(&drops), json!({ "stage": "enter" }));
    assert_eq!(without_sizes(next(&drops)), json!({ "stage": "drop", "paths": [second] }), "the second drag's own file through the portal");
    // Looked at once in the first drag, and in the second both at its
    // first motion and when it came back: not once for the run, as when
    // it went by the GdkDragContext.
    assert_eq!(crate::app::PORTAL_ASKS.load(std::sync::atomic::Ordering::SeqCst) - asks, 3, "every drag over the view looked at for the portal's key");
    assert_eq!(invoke(&main, "file_dropped", json!({ "path": portal })).unwrap().raw(), b"through the portal");
    assert_eq!(invoke(&main, "file_dropped", json!({ "path": second })).unwrap().raw(), b"the second drag");
    assert!(invoke(&main, "file_dropped", json!({ "path": host })).is_err(), "the host's path is not the page's to read");
}

/// The drop side of a drag GTK began from a widget of this process, as X11
/// and Wayland make it: its source window the drag's own (GTK's IPC
/// widget's), which gtk_drag_get_source_widget looks up. Broadway's drag
/// contexts carry none, so it is set here in GdkDragContext's private
/// struct: the field found as the one gdk_drag_context_get_source_window
/// reads (a word-aligned pointer after the GObject), the window as the
/// toplevel GDK window that tells GTK the drag is this process's.
fn own_source(ctx: &gtk::gdk::DragContext) {
    use gtk::glib::translate::ToGlibPtr;
    use gtk::prelude::*;
    let ctx_ptr: *mut gtk::gdk::ffi::GdkDragContext = ctx.to_glib_none().0;
    let base = ctx_ptr.cast::<u8>();
    let after = std::mem::size_of::<gtk::glib::gobject_ffi::GObject>();
    let word = std::mem::size_of::<usize>();
    for window in gtk::gdk::Screen::default().unwrap().toplevel_windows() {
        let ptr: *mut gtk::gdk::ffi::GdkWindow = window.to_glib_none().0;
        // SAFETY: the context is alive and at least this large (its struct
        // has a protocol, a flag and three windows after the GObject); each
        // word tried is put back unless the getter reads it. The window
        // kept takes a reference, as GDK's own setter does.
        let field = (0..6).map(|k| unsafe { base.add(after + k * word).cast::<*mut gtk::gdk::ffi::GdkWindow>() }).find(|&slot| unsafe {
            let old = *slot;
            *slot = ptr;
            let read = gtk::gdk::ffi::gdk_drag_context_get_source_window(ctx_ptr);
            *slot = old;
            read == ptr && old.is_null()
        });
        let field = field.expect("the context's source window field");
        unsafe { *field = gtk::glib::gobject_ffi::g_object_ref(ptr.cast()).cast() };
        if ctx.drag_get_source_widget().is_some() {
            return;
        }
        unsafe {
            gtk::glib::gobject_ffi::g_object_unref((*field).cast());
            *field = std::ptr::null_mut();
        }
    }
}

/// A drag the page started itself, naming a file:// it chose, is no file
/// drop: the drop the page is told of names nothing
/// and `file_dropped` reads nothing; a drag from outside still drops its
/// file, and never one under the user's `.ssh`.
fn own_drag(cx: &Ctx) {
    use gtk::prelude::*;
    let app = &cx.app;
    let main = cx.main();
    let home = std::path::PathBuf::from(std::env::var("HOME").unwrap());
    let secret = home.join("own-drag-secret.txt");
    std::fs::write(&secret, b"the page may not read this").unwrap();
    let ssh = home.join(".ssh");
    std::fs::create_dir_all(&ssh).unwrap();
    let key = ssh.join("id_ed25519");
    std::fs::write(&key, b"a key").unwrap();
    let outside = home.join("from-outside.txt");
    std::fs::write(&outside, b"dropped from a file manager").unwrap();
    let drops = hear(app, crate::files::DROP_EVENT);
    // A drag over the view and its drop, as portal_drop's: from the view
    // itself (`own`, gtk_drag_begin on it, so GTK knows its source widget)
    // or from another program (a bare GdkDragContext, no source widget).
    let drag = |own: bool, path: std::path::PathBuf| {
        let (tx, rx) = channel();
        main.with_webview(move |wv| {
            let view = wv.inner();
            let mut ours = Vec::new();
            for signal in ["drag-motion", "drag-data-received", "drag-leave", "drag-drop"] {
                ours.push(view.connect_local(signal, false, move |args| {
                    let w = args[0].get::<gtk::Widget>().unwrap();
                    w.stop_signal_emission_by_name(signal);
                    if signal == "drag-motion" || signal == "drag-drop" { Some(false.to_value()) } else { None }
                }));
            }
            let atom = gtk::gdk::Atom::intern("text/uri-list");
            let ctx = if own {
                let targets = gtk::TargetList::new(&[gtk::TargetEntry::new("text/uri-list", gtk::TargetFlags::empty(), 0)]);
                view.drag_begin_with_coordinates(&targets, gtk::gdk::DragAction::COPY, 1, None, 10, 10)
            } else {
                gtk::gdk::DragContext::drag_begin(&view.window().unwrap(), &[atom])
            };
            let Some(ctx) = ctx else {
                let _ = tx.send(None);
                return;
            };
            if own {
                own_source(&ctx);
            }
            let sourced = ctx.drag_get_source_widget().is_some();
            view.emit_by_name::<bool>("drag-motion", &[&ctx, &10i32, &10i32, &0u32]);
            view.emit_by_name::<()>("drag-data-received", &[&ctx, &10i32, &10i32, &uri_list(&[&path]), &2u32, &0u32]);
            view.emit_by_name::<bool>("drag-motion", &[&ctx, &12i32, &12i32, &0u32]);
            view.emit_by_name::<()>("drag-leave", &[&ctx, &0u32]);
            let taken = view.emit_by_name::<bool>("drag-drop", &[&ctx, &10i32, &10i32, &0u32]);
            for id in ours {
                view.disconnect(id);
            }
            if own {
                ctx.drag_cancel();
            }
            let _ = tx.send(Some((sourced, taken)));
        })
        .unwrap();
        rx.recv_timeout(WAIT).unwrap()
    };
    let Some((sourced, taken)) = drag(true, secret.clone()) else {
        panic!("GTK began no drag from the view");
    };
    assert!(sourced, "GTK knows the view as the drag's source");
    assert!(taken, "wry took the drop");
    assert_eq!(next(&drops), json!({ "stage": "enter" }));
    assert_eq!(without_sizes(next(&drops)), json!({ "stage": "drop", "paths": [] }), "the page's own drag names no file");
    assert!(invoke(&main, "file_dropped", json!({ "path": secret })).is_err(), "nor may the page read the one it named");
    // From outside: the key is refused, a file on the desktop is dropped.
    assert_eq!(drag(false, key.clone()), Some((false, true)));
    assert_eq!(next(&drops), json!({ "stage": "enter" }));
    assert_eq!(without_sizes(next(&drops)), json!({ "stage": "drop", "paths": [] }), "nothing under ~/.ssh is read");
    assert_eq!(drag(false, outside.clone()), Some((false, true)));
    assert_eq!(next(&drops), json!({ "stage": "enter" }));
    assert_eq!(without_sizes(next(&drops)), json!({ "stage": "drop", "paths": [outside] }), "a drag from outside after the page's own is a drop");
    assert_eq!(invoke(&main, "file_dropped", json!({ "path": outside })).unwrap().raw(), b"dropped from a file manager");
}

/// The sleep, the wake and the screen's lock as macOS and Windows say them
/// (device_lock.rs SleepLock), Windows Hello by the Mac's rules: the
/// screen's lock only holds the prompt; the
/// sleep closes the tier; the unlock after the wake brings the prompt and
/// calls a held close off.
fn device_lock(cx: &Ctx) {
    use crate::device_lock::{Event as MacEvent, PAGE_EVENT, PAGE_SCREEN_OFF_EVENT, PAGE_UNLOCK_EVENT};
    use crate::device_lock_watch::heard as mac_heard;
    let main = cx.main();
    let locked = hear(&cx.app, PAGE_EVENT);
    let off = hear(&cx.app, PAGE_SCREEN_OFF_EVENT);
    let unlocked = hear(&cx.app, PAGE_UNLOCK_EVENT);
    let closes = || sent().iter().filter(|f| f.starts_with(r#"["storage","close_main",{},"#)).count();
    let cancels = || sent().iter().filter(|f| f.starts_with(r#"["storage","close_main",{"cancel":true},"#)).count();
    let (closed, cancelled) = (closes(), cancels());
    // The screen saver's lock: held, nothing closed.
    mac_heard(&cx.app, MacEvent::ScreenLocked);
    assert_eq!(next(&off), Value::Null);
    assert_eq!(ok(&main, "device_screen_locked", json!({})), json!(true));
    // The gate's own prompt is refused behind the lock (Win+L as it drew); a tap is not.
    assert_eq!(err(&main, "presence_key_read", json!({ "reason": "r", "auto": true })), "screen-locked");
    assert_ne!(invoke(&main, "presence_key_read", json!({ "reason": "r" })).err(), Some(json!("screen-locked")));
    mac_heard(&cx.app, MacEvent::ScreenUnlocked);
    assert_eq!(next(&unlocked), Value::Null);
    assert_eq!(ok(&main, "device_screen_locked", json!({})), json!(false));
    quiet(&locked);
    assert_eq!((closes(), cancels()), (closed, cancelled), "the screen's lock closes nothing");
    // The sleep closes; the wake holds until the unlock.
    mac_heard(&cx.app, MacEvent::ScreenLocked);
    assert_eq!(next(&off), Value::Null);
    mac_heard(&cx.app, MacEvent::WillSleep);
    assert_eq!(next(&locked), Value::Null);
    until("the sleep's close asked of libtacky", || closes() == closed + 1);
    mac_heard(&cx.app, MacEvent::DidWake);
    assert_eq!(ok(&main, "device_screen_locked", json!({})), json!(true), "held behind the lock screen after the wake");
    // Unlocked inside the wake's wait: told once the wait is over.
    mac_heard(&cx.app, MacEvent::ScreenUnlocked);
    assert_eq!(next(&unlocked), Value::Null, "the prompt comes at the unlock");
    assert_eq!(ok(&main, "device_screen_locked", json!({})), json!(false));
    until("a held close called off", || cancels() == cancelled + 1);
    // A wake with no lock said: the prompt once the wait is over, by itself.
    mac_heard(&cx.app, MacEvent::WillSleep);
    assert_eq!(next(&locked), Value::Null);
    mac_heard(&cx.app, MacEvent::DidWake);
    assert_eq!(ok(&main, "device_screen_locked", json!({})), json!(true));
    assert_eq!(next(&unlocked), Value::Null, "told after the wake's wait");
    assert_eq!(ok(&main, "device_screen_locked", json!({})), json!(false));
    quiet(&locked);
    quiet(&off);
    quiet(&unlocked);
}

/// What GDK tells the frame that Tauri does not: the compositor come or
/// gone, and the window tiled; and a touch on the edge of a window that
/// draws no frame of its own, or cannot be resized, or is maximised.
fn frame_signals(cx: &Ctx) {
    use gtk::prelude::*;
    let app = &cx.app;
    let main = cx.main();
    let states = hear(app, "window-frame-state");
    let w = main.clone();
    on_main(app, move || {
        let gtk_window = w.gtk_window().unwrap();
        gtk::prelude::GtkWindowExt::screen(&gtk_window).unwrap().emit_by_name::<()>("composited-changed", &[]);
    });
    assert_eq!(next(&states), Value::Null, "the page reads the frame again");
    let tile = |bits: u32| {
        let w = main.clone();
        on_main(app, move || {
            let gtk_window = w.gtk_window().unwrap();
            let gdk_window = gtk_window.window().unwrap();
            let ev = gdk_event(gtk::gdk::EventType::WindowState, &gdk_window, |raw| unsafe {
                let s = raw as *mut gtk::gdk::ffi::GdkEventWindowState;
                (*s).changed_mask = gtk::gdk::ffi::GDK_WINDOW_STATE_TILED;
                (*s).new_window_state = bits;
            });
            gtk_window.emit_by_name::<bool>("window-state-event", &[&ev]);
        })
    };
    tile(gtk::gdk::ffi::GDK_WINDOW_STATE_TILED);
    assert_eq!(next(&states), Value::Null);
    assert_eq!(ok(&main, "window_frame", json!({}))["tiled"], json!(true));
    tile(gtk::gdk::ffi::GDK_WINDOW_STATE_TILED);
    tile(0);
    assert_eq!(next(&states), Value::Null, "told once per change");
    assert_eq!(ok(&main, "window_frame", json!({}))["tiled"], json!(false));

    // An edge touch that is the page's: the system's frame on, the window
    // fixed in size, maximised, or a touch with no device.
    let edge_touch = |device: bool| {
        let w = main.clone();
        on_main(app, move || {
            let gtk_window = w.gtk_window().unwrap();
            let gdk_window = gtk_window.window().unwrap();
            let pointer = gdk_window.display().default_seat().and_then(|s| s.pointer()).unwrap();
            let (left, top) = gdk_window.position();
            let ev = gdk_event(gtk::gdk::EventType::TouchBegin, &gdk_window, |raw| unsafe {
                use gtk::glib::translate::ToGlibPtr;
                let t = raw as *mut gtk::gdk::ffi::GdkEventTouch;
                (*t).x_root = left as f64 + 1.0;
                (*t).y_root = top as f64 + 1.0;
                (*t).sequence = 9 as *mut gtk::gdk::ffi::GdkEventSequence;
                if device {
                    gtk::gdk::ffi::gdk_event_set_device(raw, pointer.to_glib_none().0);
                }
            });
            let taken = gtk_window.emit_by_name::<bool>("touch-event", &[&ev]);
            let end = gdk_event(gtk::gdk::EventType::TouchEnd, &gdk_window, |raw| unsafe {
                (*(raw as *mut gtk::gdk::ffi::GdkEventTouch)).sequence = 9 as *mut gtk::gdk::ffi::GdkEventSequence;
            });
            gtk_window.emit_by_name::<bool>("touch-event", &[&end]);
            taken
        })
    };
    assert!(!edge_touch(false), "no device to resize with");
    ok(&main, "window_frame_set", json!({ "systemTitleBar": true }));
    until("decorated", || main.is_decorated().unwrap());
    assert!(!edge_touch(true), "the system's frame resizes the window");
    ok(&main, "window_frame_set", json!({ "systemTitleBar": false }));
    until("undecorated", || !main.is_decorated().unwrap());
    main.set_resizable(false).unwrap();
    until("fixed", || !main.is_resizable().unwrap());
    assert!(!edge_touch(true), "a window of a fixed size");
    main.set_resizable(true).unwrap();
    until("resizable", || main.is_resizable().unwrap());
    let w = main.clone();
    let maximised = on_main(app, move || {
        let gdk_window = w.gtk_window().unwrap().window().unwrap();
        gdk_window.maximize();
        gdk_window.state().contains(gtk::gdk::WindowState::MAXIMIZED)
    });
    if maximised {
        assert!(!edge_touch(true), "a maximised window");
    }
    main.unmaximize().unwrap();
    // A touch with no sequence is passed on and not kept.
    let w = main.clone();
    on_main(app, move || {
        let gtk_window = w.gtk_window().unwrap();
        let gdk_window = gtk_window.window().unwrap();
        let ev = gdk_event(gtk::gdk::EventType::TouchBegin, &gdk_window, |_| {});
        gtk_window.emit_by_name::<bool>("touch-event", &[&ev]);
    });
    quiet(&states);
}

/// The console windows the shell knows of whose window is gone already (a
/// close not yet heard): made anew when asked for, forgotten on a close-all.
fn consoles_gone(cx: &Ctx) {
    let app = &cx.app;
    let main = cx.main();
    let (bob, new) = crate::console_window::CONSOLES.open("bob@example.org");
    assert!(new);
    ok(&main, "xml_console_window", json!({ "acc": "bob@example.org", "title": "Bob", "width": null, "height": null }));
    until("bob's console", || app.get_webview_window(&bob).is_some());
    let (carol, _) = crate::console_window::CONSOLES.open("carol@example.org");
    ok(&main, "xml_console_close_all", json!({}));
    until("bob's console closed", || app.get_webview_window(&bob).is_none());
    assert!(!crate::console_window::CONSOLES.labels().contains(&carol), "the one with no window forgotten");
    // A window by the console's name that the shell did not make: no
    // console made, and none remembered.
    let eve = crate::console_windows::label_for("eve@example.org");
    let a = app.clone();
    let e2 = eve.clone();
    on_main(app, move || tauri::WebviewWindowBuilder::new(&a, e2, tauri::WebviewUrl::App("index.html".into())).build().map(|_| ()).unwrap());
    assert!(!err(&main, "xml_console_window", json!({ "acc": "eve@example.org", "title": "Eve", "width": null, "height": null })).is_empty());
    assert!(!crate::console_window::CONSOLES.labels().contains(&eve));
    app.get_webview_window(&eve).unwrap().destroy().unwrap();
}

/// The page's commands called without what they need: refused, saying what.
fn missing_arguments(cx: &Ctx) {
    let main = cx.main();
    for cmd in ["notify_show", "window_open", "file_dropped", "xml_console_window", "presence_key_create", "presence_key_read", "outbox_trim"] {
        let e = err(&main, cmd, json!({}));
        assert!(e.contains("missing required key"), "{cmd}: {e}");
    }
}

/// A picture offered only in another type than PNG: decoded; one offered
/// as PNG that is not one: tried again, then nothing.
fn clipboard_more(cx: &Ctx) {
    let app = &cx.app;
    let main = cx.main();
    // A 2×1 24-bit BMP.
    let mut bmp = Vec::new();
    bmp.extend_from_slice(b"BM");
    bmp.extend_from_slice(&(54u32 + 8).to_le_bytes());
    bmp.extend_from_slice(&[0, 0, 0, 0]);
    bmp.extend_from_slice(&54u32.to_le_bytes());
    bmp.extend_from_slice(&40u32.to_le_bytes());
    bmp.extend_from_slice(&2i32.to_le_bytes());
    bmp.extend_from_slice(&1i32.to_le_bytes());
    bmp.extend_from_slice(&1u16.to_le_bytes());
    bmp.extend_from_slice(&24u16.to_le_bytes());
    bmp.extend_from_slice(&[0; 24]);
    bmp.extend_from_slice(&[0, 0, 255, 0, 255, 0, 0, 0]);
    let offer = move |target: &'static str, bytes: Vec<u8>| {
        on_main(app, move || {
            let clipboard = gtk::Clipboard::get(&gtk::gdk::SELECTION_CLIPBOARD);
            let entry = gtk::TargetEntry::new(target, gtk::TargetFlags::empty(), 0);
            clipboard.set_with_data(&[entry], move |_, data, _| {
                data.set(&gtk::gdk::Atom::intern(target), 8, &bytes);
            })
        })
    };
    assert!(offer("image/bmp", bmp));
    let png = invoke(&main, "clipboard_image", json!({})).unwrap().raw();
    assert!(png.starts_with(b"\x89PNG"), "a BMP comes back as PNG");
    assert_eq!((&png[16..20], &png[20..24]), (&[0, 0, 0, 2][..], &[0, 0, 0, 1][..]));
    assert!(offer("image/png", b"not a png".to_vec()));
    assert_eq!(invoke(&main, "clipboard_image", json!({})).unwrap().raw(), b"", "after the retries, nothing");
    assert!(offer("image/bmp", b"BM not a bitmap".to_vec()));
    assert_eq!(invoke(&main, "clipboard_image", json!({})).unwrap().raw(), b"", "a picture that does not decode is none");
}

/// The autostart entry that cannot be removed, said; a notice closed that
/// this process never put up, ignored.
fn odd_ends(cx: &Ctx) {
    let main = cx.main();
    let entry = std::path::PathBuf::from(std::env::var("XDG_CONFIG_HOME").unwrap()).join("autostart").join("im.another.messenger.desktop");
    std::fs::create_dir_all(&entry).unwrap();
    assert!(err(&main, "background_set", json!({ "autostart": false })).starts_with("cannot remove"));
    std::fs::remove_dir(&entry).unwrap();
    let shown = cx.notices.shown.lock().unwrap().len();
    cx.bus.emit_signal(None::<&str>, "/org/freedesktop/Notifications", "org.freedesktop.Notifications", "NotificationClosed", &(4242u32, 1u32)).unwrap();
    std::thread::sleep(Duration::from_millis(200));
    assert_eq!(cx.notices.shown.lock().unwrap().len(), shown);
}

// -- the bus ends under the app (issue #334) -------------------------------------

/// The session bus of a run that ends it: `ANOTHERIM_TEST_BUS`, the socket
/// `DBUS_SESSION_BUS_ADDRESS` names, where the test starts a dbus-daemon of
/// its own (tools/bus-restart-test.sh). Never the bus the test was given.
fn own_bus() -> Option<std::path::PathBuf> {
    std::env::var_os("ANOTHERIM_TEST_BUS").map(Into::into)
}

static DAEMON: Mutex<Option<std::process::Child>> = Mutex::new(None);

fn start_bus() {
    let Some(at) = own_bus() else { return };
    let address = format!("unix:path={}", at.display());
    assert_eq!(std::env::var("DBUS_SESSION_BUS_ADDRESS").unwrap(), address);
    let _ = std::fs::remove_file(&at);
    let daemon = std::process::Command::new("dbus-daemon").args(["--session", "--nofork", "--nopidfile", "--address", &address]).spawn().expect("dbus-daemon");
    *DAEMON.lock().unwrap() = Some(daemon);
    until("the bus", || zbus::blocking::Connection::session().is_ok());
}

fn stop_bus() {
    let mut daemon = DAEMON.lock().unwrap().take().expect("a bus of the test's own");
    daemon.kill().unwrap();
    daemon.wait().unwrap();
}

/// Our session connection dropped by the bus, then the bus restarted: the
/// app stays, and what it had on the bus is there again.
fn bus_restart(cx: &Ctx) {
    const WATCHER: &str = "org.kde.StatusNotifierWatcher";
    const SERVER: &str = "org.freedesktop.Notifications";
    const SERVER_PATH: &str = "/org/freedesktop/Notifications";
    const SAVER: &str = "org.freedesktop.ScreenSaver";
    let app = &cx.app;
    let main = cx.main();
    let key = "ann@example.org\u{1f}bob@example.org";
    let owns = |conn: &zbus::blocking::Connection, name: &str| crate::bus::owner(conn, name);
    let clicks = hear(app, "notification://activated");
    let click = |server: &zbus::blocking::Connection, id: u32| {
        server.emit_signal(None::<&str>, SERVER_PATH, SERVER, "ActionInvoked", &(id, "default")).unwrap();
    };
    let show = |notices: &Notices, body: &str| {
        let before = notices.shown.lock().unwrap().len();
        ok(&main, "notify_show", json!({ "key": key, "title": "Bob", "body": body }));
        until("the notice", || notices.shown.lock().unwrap().len() > before);
        notices.shown.lock().unwrap().last().unwrap().clone()
    };
    let watcher = Watcher::default();
    let watching = serve(WATCHER, "/StatusNotifierWatcher", watcher.clone());
    let items = |w: &Watcher| w.items.lock().unwrap().clone();
    until("the tray item", || items(&watcher).len() == 1);
    let saver = Saver::default();
    let saving = serve(SAVER, "/org/freedesktop/ScreenSaver", saver.clone());
    crate::inhibit::calls(1);
    until("awake for the call", || saver.inhibited.lock().unwrap().len() == 1);

    // 1. The bus drops the app's shared connection alone. The server that
    //    shows its notice is still there: the click counts.
    let up = show(&cx.notices, "one");
    let was = crate::bus::session().unwrap().unique_name().unwrap().to_string();
    let _ = crate::bus::session().unwrap().close();
    until("the tray item again", || items(&watcher).len() == 2);
    let now = crate::bus::session().unwrap().unique_name().unwrap().to_string();
    assert_ne!(now, was);
    let old = items(&watcher)[0].0.clone();
    until("one tray item, not two", || owns(&cx.bus, &old).is_none());
    until("awake again", || saver.inhibited.lock().unwrap().len() == 2);
    std::thread::sleep(Duration::from_millis(300));
    click(&cx.bus, up.id);
    assert_eq!(next(&clicks)["key"], json!(key), "a notice from before");
    let again = show(&cx.notices, "two");
    assert_eq!(again.replaces, up.id, "still the chat's one notice");

    // 2. The tray's host alone restarts: the item registers with the next.
    drop(watching);
    let hosts = hear(app, "tray://host");
    let watcher = Watcher::default();
    let _watching = serve(WATCHER, "/StatusNotifierWatcher", watcher.clone());
    until("the item at the new host", || items(&watcher).len() == 1);
    until("the page told", || next(&hosts) == json!({ "supported": true }));

    // 3. The bus itself restarts, away for a while.
    stop_bus();
    std::thread::sleep(Duration::from_millis(1500));
    assert!(err(&main, "notify_show", json!({ "key": key, "title": "Bob", "body": "to nobody" })).contains("no session bus"));
    start_bus();
    let notices = Notices::default();
    let server = serve(SERVER, SERVER_PATH, notices.clone());
    let watcher = Watcher::default();
    let _watching = serve(WATCHER, "/StatusNotifierWatcher", watcher.clone());
    until("the item on the new bus", || !items(&watcher).is_empty());
    until("a second launch finds it", || owns(&server, "im.another.messenger.SingleInstance").is_some());
    until("pushes find it", || owns(&server, "im.another.messenger").is_some());
    std::thread::sleep(Duration::from_millis(300));
    assert_eq!(items(&watcher).len(), 1, "registered once");
    // The old notice went with its server: its id is anyone's now.
    let fresh = show(&notices, "three");
    assert_eq!(fresh.replaces, 0);
    quiet(&clicks);
    click(&server, fresh.id);
    assert_eq!(next(&clicks)["key"], json!(key), "a notice of the new server");
    // The menu's Quit and the rest answer on the new item.
    let (sender, _) = items(&watcher)[0].clone();
    let title = server
        .call_method(Some(sender.as_str()), "/StatusNotifierItem", Some("org.freedesktop.DBus.Properties"), "Get", &("org.kde.StatusNotifierItem", "Title"))
        .unwrap();
    assert_eq!(String::try_from(title.body().deserialize::<OwnedValue>().unwrap()).unwrap(), "another.im");
    // A second launch, handed over on the new bus.
    main.hide().unwrap();
    until("hidden", || !main.is_visible().unwrap());
    server
        .call_method(Some("im.another.messenger.SingleInstance"), "/im/another/messenger/SingleInstance", Some("org.SingleInstance.DBus"), "ExecuteCallback", &(vec!["anotherim"], "/"))
        .unwrap();
    until("brought up", || main.is_visible().unwrap());
    // A portal asked on the new connection.
    let portal = serve(crate::portal::DEST, crate::portal::PATH, Portal::default());
    assert_eq!(ok(&main, "window_frame_desktop", json!({}))["button_layout"], json!(crate::frame_logic::button_layout(Some("close,minimize:appmenu"))), "the settings portal answers");
    drop(portal);
    crate::inhibit::calls(0);
    drop(saving);
}

/// The bus gone for good and the display still there: the page works, a
/// window hidden in the tray comes back (nothing else could bring it), and
/// SIGTERM, a logout's or `systemctl stop`'s, quits as ever.
fn bus_gone(cx: &Ctx) {
    let main = cx.main();
    let _watching = serve("org.kde.StatusNotifierWatcher", "/StatusNotifierWatcher", Watcher::default());
    until("a tray host", || ok(&main, "tray_status", json!({}))["supported"] == json!(true));
    main.hide().unwrap();
    until("hidden", || !main.is_visible().unwrap());
    stop_bus();
    // Not for a restart's moment, which bus.rs waits out.
    std::thread::sleep(Duration::from_secs(3));
    assert!(!main.is_visible().unwrap(), "shown for a bus that may be back");
    until("shown again", || main.is_visible().unwrap());
    ok(&main, "tacky_send", json!({ "frame": r#"["roster","list",{},7]"# }));
    let told = hear(&cx.app, "app://quit");
    // SAFETY: the app catches it (quit_signal.rs).
    assert_eq!(unsafe { libc::raise(libc::SIGTERM) }, 0);
    next(&told);
}

/// `ANOTHERIM_TEST_BUS_END` names a file: the bus gone, written once the app
/// is as it is with a window, a call and an app open; the script then takes
/// the display away, and the process with its helpers must be gone. Here
/// only what did not happen is said.
fn session_end(cx: &Ctx) {
    let main = cx.main();
    ok(&main, "call_window_open", json!({ "key": "c1", "acc": "ann@example.org", "sid": "s1", "title": "Call with Bob", "raise": false }));
    let html = base64::Engine::encode(&base64::engine::general_purpose::STANDARD, "<p>app</p>");
    let instance = "a".repeat(32);
    ok(&main, "apphost_files", json!({ "instance": instance, "files": [{ "name": "index.html", "mime": "", "data": html }] }));
    ok(&main, "apphost_open", json!({ "instance": instance, "kind": "xdc", "title": "App" }));
    until("WebKit's processes", || webkit_children().len() >= 3);
    stop_bus();
    std::fs::write(std::env::var_os("ANOTHERIM_TEST_BUS_END").unwrap(), webkit_children().iter().map(|(_, pid)| format!("{pid}\n")).collect::<String>()).unwrap();
    std::thread::sleep(WAIT);
    panic!("still here without a display");
}

// -- the test --------------------------------------------------------------------

/// The app host's seal (apphost.rs), a hostile app in a real app window.
#[path = "apphost_tests.rs"]
mod apphost_seal;

fn display() -> bool {
    ["BROADWAY_DISPLAY", "DISPLAY", "WAYLAND_DISPLAY"].iter().any(|v| std::env::var_os(v).is_some())
}

#[test]
fn the_app_on_a_real_display() {
    if !display() {
        eprintln!("the_app_on_a_real_display: skipped, no display (make coverage-shell-all gives it one)");
        return;
    }
    store::install();
    start_bus();
    let seeded = seed_config();
    let push = crate::app::started_for_a_push();
    // The push start clicked carries a link too; the one left alone none.
    let linked = std::env::args().any(|a| a.starts_with("xmpp:"));
    let hidden = crate::background::started_in_background() && !push;
    // The background start finds the connector's bus name taken (another
    // instance's): it serves no pushes, and says so.
    let _taken = hidden.then(|| zbus::blocking::connection::Builder::session().unwrap().name("im.another.messenger").unwrap().build().unwrap());
    let server = Notices::default();
    let notifying = serve("org.freedesktop.Notifications", "/org/freedesktop/Notifications", server.clone());
    // Broadway tells no resolution, and WebKit takes the -1 for one: every
    // size in a page would come out negative.
    gtk::init().unwrap();
    if let Some(screen) = gtk::gdk::Screen::default().filter(|s| s.resolution() <= 0.0) {
        screen.set_resolution(96.0);
    }
    let app = crate::app::builder().any_thread().build(crate::app::context()).expect("the app built");
    let cx = Arc::new(Ctx { app: app.handle().clone(), keys: seeded, notices: server, bus: notifying, held: Mutex::new(Vec::new()) });
    let failed: Arc<Mutex<Option<Box<dyn std::any::Any + Send>>>> = Arc::default();
    let (failure, scx) = (failed.clone(), cx.clone());
    let scenarios = std::thread::spawn(move || {
        let steps: &[(&str, fn(&Ctx))] = if own_bus().is_some() {
            if std::env::var_os("ANOTHERIM_TEST_BUS_END").is_some() { &[("session_end", session_end)] } else { &[("bus_restart", bus_restart), ("bus_gone", bus_gone)] }
        } else if push && linked {
            &[("push_start", push_start)]
        } else if push {
            &[("push_leave", push_leave)]
        } else if hidden {
            &[("background_start", background_start)]
        } else {
            &[
                ("backend_and_frames", backend_and_frames),
                ("small_commands", small_commands),
                ("telegram_links", telegram_links),
                ("files", files),
                ("portal_drop", portal_drop),
                ("own_drag", own_drag),
                ("sso_and_links", sso_and_links),
                ("keys", keys),
                ("background", background),
                ("notices", notices),
                ("pushes", pushes),
                ("badge", badge),
                ("tray", tray),
                ("frame_signals", frame_signals),
                ("frame", frame),
                ("clipboard", clipboard),
                ("clipboard_more", clipboard_more),
                ("consoles", consoles),
                ("consoles_gone", consoles_gone),
                ("device_lock", device_lock),
                ("missing_arguments", missing_arguments),
                ("odd_ends", odd_ends),
                ("page_windows", page_windows),
                ("call_windows", call_windows),
                ("call_notices", call_notices),
                ("notice_signals", notice_signals),
                ("portal_save", portal_save),
                ("background_portal", background_portal),
                ("second_launch", second_launch),
                ("the_page", the_page),
                ("page_notices", page_notices),
                ("dead_page", dead_page),
                ("pages_let_go", pages_let_go),
                ("apphost_seal", apphost_seal::apphost_seal),
                ("apphost_real", apphost_seal::apphost_real),
                ("apphost_page", apphost_seal::apphost_page),
                ("unanswered", unanswered),
                ("quit", quit),
            ]
        };
        // ANOTHERIM_TEST_STEPS=a,b,quit: those steps alone (tools/apphost-seal.sh).
        let only = std::env::var("ANOTHERIM_TEST_STEPS").ok();
        let wanted = |name: &str| only.as_deref().is_none_or(|o| o.split(',').any(|s| s == name));
        for (name, step) in steps.iter().filter(|(n, _)| wanted(n)) {
            eprintln!("app_tests: {name}");
            if let Err(e) = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| step(&scx))) {
                *failure.lock().unwrap() = Some(e);
                scx.app.exit(1);
                return;
            }
        }
    });
    let code = app.run_return(|app, event| {
        if matches!(event, tauri::RunEvent::Exit) {
            PUSH_START_LEFT.store(true, Ordering::SeqCst);
        }
        crate::app::on_run_event(app, event)
    });
    scenarios.join().unwrap();
    if let Some(e) = failed.lock().unwrap().take() {
        std::panic::resume_unwind(e);
    }
    assert_eq!(code, 0);
    if push && !linked {
        assert!(fake_tacky::log("").is_empty(), "a push start left alone made no backend");
        return;
    }
    let bound = if own_bus().is_some() { crate::app::SIGNAL_WAIT_MS } else { 10_000 };
    assert_eq!(fake_tacky::log("").last(), Some(&Event::DestroyedWaiting(bound)), "the backend was stopped on the way out, waited for");
    // With the backend gone, the shell's requests are refused at once.
    assert_eq!(crate::app::shell_request("roster", "get", "{}").unwrap_err(), "backend is not running");
}
