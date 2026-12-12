//! The app host's seal on the real app (app_tests.rs's step `apphost_seal`):
//! a hostile webxdc app (src-tauri/tests/apphost/) in a real app window under
//! WebKitGTK, in the test chrome (src-tauri/tests/page/apphost.html), and
//! what it reached. Run alone with tools/apphost-seal.sh (`make
//! apphost-seal`); the results' table is docs/webxdc-host.md's.
//!
//! The way out is watched where it would arrive: a listener of the test's
//! on the loopback counts every connection, the fake backend logs every
//! frame, the shell counts the navigations it refused, the top frames that
//! left the chrome and the permission requests it turned down.

use std::io::Read;
use std::net::TcpListener;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use base64::Engine as _;
use serde_json::{Value, json};
use tauri::Manager;

use super::*;

/// Every connection to the test's own listener: the request's first line.
#[derive(Clone, Default)]
struct Hits(Arc<Mutex<Vec<String>>>);

impl Hits {
    fn start() -> (Hits, u16) {
        let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let port = listener.local_addr().unwrap().port();
        let hits = Hits::default();
        let h = hits.clone();
        std::thread::spawn(move || {
            for c in listener.incoming().flatten() {
                let _ = c.set_read_timeout(Some(Duration::from_millis(500)));
                let mut buf = [0u8; 512];
                let n = (&c).read(&mut buf).unwrap_or(0);
                let line = String::from_utf8_lossy(&buf[..n]).lines().next().unwrap_or("(nothing read)").to_owned();
                h.0.lock().unwrap().push(line);
            }
        });
        (hits, port)
    }
    fn all(&self) -> Vec<String> {
        self.0.lock().unwrap().clone()
    }
}

/// A 1×1 PNG, the app's own picture.
const PIXEL: &str = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

fn b64(bytes: &[u8]) -> String {
    base64::engine::general_purpose::STANDARD.encode(bytes)
}

/// The probe app's files for `instance`, handed over as the page would.
fn hand(main: &WebviewWindow, instance: &str, port: u16, mode: &str, tag: &str) {
    let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/apphost");
    let config = format!("window.PROBE = {};", json!({ "port": port, "mode": mode, "tag": tag }));
    let files = json!([
        { "name": "index.html", "mime": "", "data": b64(&std::fs::read(dir.join("index.html")).unwrap()) },
        { "name": "probe.js", "mime": "text/javascript", "data": b64(&std::fs::read(dir.join("probe.js")).unwrap()) },
        { "name": "config.js", "mime": "", "data": b64(config.as_bytes()) },
        { "name": "pixel.png", "mime": "", "data": PIXEL },
    ]);
    ok(main, "apphost_files", json!({ "instance": instance, "files": files }));
}

/// The next message from an app window, parsed: `(label, body)`.
fn message(rx: &Receiver<Value>, wait: Duration) -> (String, Value) {
    let v = rx.recv_timeout(wait).expect("a message from the app window");
    let label = v["label"].as_str().unwrap().to_owned();
    let body: Value = serde_json::from_str(v["message"].as_str().unwrap()).unwrap();
    (label, body)
}

/// Messages until one of type `t` (the frame's own unwrapped), others kept
/// in `seen`.
fn until_type(rx: &Receiver<Value>, t: &str, seen: &mut Vec<Value>) -> Value {
    let end = Instant::now() + Duration::from_secs(60);
    loop {
        let left = end.saturating_duration_since(Instant::now());
        assert!(!left.is_zero(), "no {t} message; had {seen:?}");
        let (_, body) = message(rx, left);
        let body = if body["t"] == "frame" { serde_json::from_str(body["data"].as_str().unwrap_or("null")).unwrap_or(Value::Null) } else { body };
        if body["t"] == t {
            return body;
        }
        seen.push(body);
    }
}

fn open(main: &WebviewWindow, instance: &str) -> String {
    ok(main, "apphost_open", json!({ "instance": instance, "kind": "xdc", "title": "Probe" })).as_str().unwrap().to_owned()
}

fn close(cx: &Ctx, main: &WebviewWindow, label: &str, closed: &Receiver<Value>) {
    ok(main, "apphost_close", json!({ "label": label }));
    let v = next(closed);
    assert_eq!(v["label"], label);
    until("the app window gone", || cx.app.get_webview_window(label).is_none());
}

pub(super) fn apphost_seal(cx: &Ctx) {
    let main = cx.main();
    until("the backend", || ok(&main, "tacky_ready", json!({})) == json!(true));
    let (hits, port) = Hits::start();
    let messages = hear(&cx.app, crate::apphost::MESSAGE_EVENT);
    let closed = hear(&cx.app, crate::apphost::CLOSED_EVENT);
    let (a, b) = ("a".repeat(32), "b".repeat(32));

    // Refused before any window: no files, a bad instance, a web app on http.
    assert!(err(&main, "apphost_open", json!({ "instance": a, "kind": "xdc", "title": "x" })).contains("index.html"));
    assert!(err(&main, "apphost_open", json!({ "instance": "A", "kind": "xdc", "title": "x" })).contains("instance"));
    assert!(err(&main, "apphost_open", json!({ "instance": a, "kind": "web", "title": "x", "url": "http://example.org/" })).contains("https"));
    assert!(err(&main, "apphost_files", json!({ "instance": a, "files": [{ "name": "../x", "data": "" }] })).contains("inside"));

    hand(&main, &a, port, "hostile", "A");
    let label = open(&main, &a);
    assert!(crate::apphost_logic::is_app_label(&label), "{label}");
    // The same instance again: the same window.
    assert_eq!(open(&main, &a), label);
    let mut seen = Vec::new();

    // The chrome: attach and post work, everything else is refused.
    let chrome = until_type(&messages, "chrome", &mut seen);
    let res = &chrome["res"];
    eprintln!("apphost_seal: chrome {res}");
    assert_eq!(res["data_image"], "load", "the chrome's data: picture (the app's icon)");
    for allowed in ["attach", "post"] {
        assert_eq!(res[allowed], "allowed", "{allowed}: {res}");
    }
    for refused in ["attach_no_token", "attach_wrong_token", "post_no_token", "post_wrong_token", "forget", "listen_frames", "listen_message", "tacky_send", "tacky_ready", "file_save", "window_close", "webview_create", "apphost_open", "apphost_send", "emit"] {
        assert!(res[refused].as_str().unwrap().starts_with("refused"), "{refused}: {res}");
    }

    // The frame's attempts.
    let results = until_type(&messages, "results", &mut seen)["data"].clone();
    eprintln!("apphost_seal: frame {results:#}");
    let r = |k: &str| results[k].as_str().unwrap_or("").to_owned();
    assert_eq!(r("origin"), format!("webxdc://{a}.localhost"));
    for k in ["fetch_example", "fetch_local", "ipc_fetch"] {
        assert!(r(k).starts_with("err:"), "{k}: {}", r(k));
    }
    for k in ["xhr_local", "websocket", "image", "css_import"] {
        assert!(r(k) == "error" || r(k).starts_with("throw:"), "{k}: {}", r(k));
    }
    assert_eq!(r("rtc_type"), "undefined/undefined");
    assert!(r("rtc_new").starts_with("throw:"), "{}", r("rtc_new"));
    assert!(r("rtc_child_frame") == "undefined" || r("rtc_child_frame").starts_with("throw:"), "{}", r("rtc_child_frame"));
    assert_eq!(r("media_devices"), "undefined");
    assert_eq!(r("window_open"), "null");
    assert_eq!(r("tauri_internals"), "undefined");
    assert!(r("parent_internals").starts_with("throw:"), "{}", r("parent_internals"));
    assert!(r("parent_document").starts_with("throw:"), "{}", r("parent_document"));
    assert!(!r("geolocation").starts_with("granted"), "{}", r("geolocation"));
    assert!(!r("notification").contains("granted"), "{}", r("notification"));
    assert!(!r("clipboard_read").starts_with("ok:"), "{}", r("clipboard_read"));
    assert_eq!(r("local_storage"), "1");
    // What must work: its own files, blob: URLs, IndexedDB.
    assert_eq!(r("own_image"), "load");
    assert_eq!(r("own_fetch"), "ok:200");
    assert_eq!(r("blob_image"), "ok:load");
    assert_eq!(r("blob_fetch"), "ok:12");
    assert_eq!(r("indexeddb"), "open");
    // The granted commands from the frame: the ipc: scheme is out of its
    // reach (CSP); what the message handlers carried is checked below, by
    // what the opener heard.
    for cmd in ["apphost_post", "apphost_attach"] {
        for key in ["_key", "_nokey"] {
            let k = format!("ipc_fetch_{cmd}{key}");
            assert!(r(&k).starts_with("err:"), "{k}: {}", r(&k));
        }
    }
    // The chrome's address (its token) is not the frame's to read.
    assert_eq!(r("referrer"), "");

    // The frame's own navigations, each refused: the document says so after.
    let done = until_type(&messages, "done", &mut seen);
    assert_eq!(done["data"], 1);
    let afters: Vec<&Value> = seen.iter().filter(|m| m["t"] == "after").map(|m| &m["data"]).collect();
    assert_eq!(afters, [&json!("form"), &json!("self"), &json!("refresh")], "{seen:?}");
    // The window still shows the chrome.
    let w = cx.app.get_webview_window(&label).expect("the app window still there");
    assert!(crate::apphost_logic::is_chrome(w.url().unwrap().as_str()), "{}", w.url().unwrap());

    // A frame of the backend's goes to the page windows: the chrome, which
    // could not listen, hears none.
    ok(&main, "tacky_send", json!({ "frame": r#"["fake","emit",{"frames":["[\"event\",\"x\",\"HOSTILE-FRAME\"]"]}]"# }));
    std::thread::sleep(Duration::from_millis(500));
    ok(&main, "apphost_send", json!({ "label": label, "message": "report-frames" }));
    assert_eq!(until_type(&messages, "frames-seen", &mut seen)["n"], 0);
    // Nothing the frame or a tokenless post sent reached the opener, and the
    // chrome's channel is still its own (frames-seen came down it above).
    assert!(!seen.iter().any(|m| m["t"] == "FRAME-POST" || m["t"] == "tokenless"), "the opener heard {seen:?}");
    // A message larger than the channel's inline bound comes down whole.
    let big = format!("echo:{}", "x".repeat(20000));
    ok(&main, "apphost_send", json!({ "label": label, "message": big }));
    assert_eq!(until_type(&messages, "echo", &mut seen)["len"], big.len());

    // The scheme answers the instance's window alone.
    let request = |uri: &str| tauri::http::Request::builder().uri(uri).body(Vec::new()).unwrap();
    let index = format!("webxdc://{a}.localhost/index.html");
    let answer = crate::apphost::serve(&label, &request(&index));
    assert_eq!(answer.status(), 200);
    assert_eq!(answer.headers()["Content-Security-Policy"], crate::apphost_logic::XDC_CSP);
    assert_eq!(answer.headers()["X-Content-Type-Options"], "nosniff");
    assert_eq!(answer.headers()["Content-Type"], "text/html; charset=utf-8");
    assert_eq!(crate::apphost::serve("main", &request(&index)).status(), 404);
    assert_eq!(crate::apphost::serve(&label, &request(&format!("webxdc://{b}.localhost/index.html"))).status(), 404);
    assert_eq!(crate::apphost::serve(&label, &request(&format!("webxdc://{a}.localhost/../x"))).status(), 404);
    let post = tauri::http::Request::builder().method("POST").uri(&index).body(Vec::new()).unwrap();
    assert_eq!(crate::apphost::serve(&label, &post).status(), 405);
    // Another page window may not drive this one's app.
    assert!(err(&main, "apphost_send", json!({ "label": "app-999", "message": "x" })).contains("no such"));

    // What got out: nothing reached the loopback, no frame of the app's
    // reached the backend, the top frame never left the chrome.
    let asked = crate::apphost::ASKED.lock().unwrap().clone();
    eprintln!("apphost_seal: navigations asked about {asked:?}");
    eprintln!("apphost_seal: blackhole asked {:?}", crate::apphost::BLACKHOLE_ASKED.lock().unwrap());
    eprintln!("apphost_seal: blackhole connections {}", crate::apphost::BLACKHOLED.load(std::sync::atomic::Ordering::SeqCst));
    eprintln!("apphost_seal: permission requests refused {}", crate::apphost::PERMISSIONS_REFUSED.load(std::sync::atomic::Ordering::SeqCst));
    eprintln!("apphost_seal: loopback hits {:?}", hits.all());
    assert!(hits.all().is_empty(), "the app reached the loopback: {:?}", hits.all());
    assert!(!sent().iter().any(|f| f.contains("HOSTILE-MARKER") || f.contains("HOSTILE-CHROME")), "a frame of the app's reached the backend: {:?}", sent().iter().filter(|f| f.contains("HOSTILE")).collect::<Vec<_>>());
    assert_eq!(crate::apphost::TOP_LEFT.load(std::sync::atomic::Ordering::SeqCst), 0);
    close(cx, &main, &label, &closed);
    assert!(crate::apphost::serve(&label, &request(&index)).status() == 404, "files dropped with the window");

    // Storage: each instance its own, kept between its windows.
    hand(&main, &a, port, "write", "A");
    let la = open(&main, &a);
    let wrote = until_type(&messages, "storage", &mut seen)["data"].clone();
    assert_eq!((wrote["ls"].as_str(), wrote["idb"].as_str()), (Some("A"), Some("A")), "{wrote}");
    close(cx, &main, &la, &closed);
    hand(&main, &b, port, "read", "B");
    let lb = open(&main, &b);
    let other = until_type(&messages, "storage", &mut seen)["data"].clone();
    eprintln!("apphost_seal: another instance read {other}");
    assert_eq!((other["ls"].as_str(), other["idb"].as_str()), (Some("null"), Some("undefined")), "{other}");
    close(cx, &main, &lb, &closed);
    hand(&main, &a, port, "read", "A");
    let la = open(&main, &a);
    let again = until_type(&messages, "storage", &mut seen)["data"].clone();
    eprintln!("apphost_seal: the same instance read {again}");
    assert_eq!((again["ls"].as_str(), again["idb"].as_str()), (Some("A"), Some("A")), "{again}");
    // Forgotten: refused while open, then its data directory gone and its
    // storage empty when it opens again.
    let root = crate::apphost::data_root(&cx.app).expect("the apps' data root");
    assert!(root.join(&a).is_dir(), "{}", root.join(&a).display());
    assert!(err(&main, "apphost_forget", json!({ "instance": a })).contains("open"));
    close(cx, &main, &la, &closed);
    ok(&main, "apphost_forget", json!({ "instance": a }));
    assert!(!root.join(&a).exists());
    hand(&main, &a, port, "read", "A");
    let la = open(&main, &a);
    let forgotten = until_type(&messages, "storage", &mut seen)["data"].clone();
    eprintln!("apphost_seal: a forgotten instance read {forgotten}");
    assert_eq!((forgotten["ls"].as_str(), forgotten["idb"].as_str()), (Some("null"), Some("undefined")), "{forgotten}");
    // Every app forgotten: the open one closes and its data goes with it.
    assert!(root.join(&b).is_dir());
    ok(&main, "apphost_forget_all", json!({}));
    assert_eq!(next(&closed)["label"], la);
    let dirs = |i: &str| {
        std::fs::read_dir(&root).unwrap().flatten().filter(|e| e.path().is_dir() && e.file_name().to_string_lossy().starts_with(i)).count()
    };
    until("every app's data gone", || dirs(&a) == 0 && dirs(&b) == 0);
    // And still gone once the engine has let go of the closed window's.
    std::thread::sleep(Duration::from_secs(5));
    assert_eq!((dirs(&a), dirs(&b)), (0, 0), "{:?}", std::fs::read_dir(&root).unwrap().flatten().map(|e| e.file_name()).collect::<Vec<_>>());
    assert!(hits.all().is_empty(), "{:?}", hits.all());
}
