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
use std::sync::mpsc::channel;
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
pub(super) fn hand(main: &WebviewWindow, instance: &str, port: u16, mode: &str, tag: &str) {
    hand_via(main, instance, port, mode, tag, "");
}

/// The same, the probe reporting `via` webxdc updates (the real chrome).
fn hand_via(main: &WebviewWindow, instance: &str, port: u16, mode: &str, tag: &str, via: &str) {
    let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/apphost");
    let config = format!("window.PROBE = {};", json!({ "port": port, "mode": mode, "tag": tag, "via": via }));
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
        // The test chrome wraps the frame's reports ({t: frame, data}); the
        // real one passes them on as an app's update ({t: update, payload}).
        let body = if body["t"] == "frame" {
            serde_json::from_str(body["data"].as_str().unwrap_or("null")).unwrap_or(Value::Null)
        } else if body["t"] == "update" && body["payload"].as_str().is_some_and(|p| p.contains("\"tag\"")) {
            serde_json::from_str(body["payload"].as_str().unwrap()).unwrap_or(Value::Null)
        } else {
            body
        };
        if body["t"] == t {
            return body;
        }
        seen.push(body);
    }
}

pub(super) fn open(main: &WebviewWindow, instance: &str) -> String {
    open_at(main, instance, None)
}

fn open_at(main: &WebviewWindow, instance: &str, attach: Option<Value>) -> String {
    let mut args = json!({ "instance": instance, "kind": "xdc", "title": "Probe" });
    if let Some(r) = attach {
        args["attach"] = r;
    }
    ok(main, "apphost_open", args).as_str().unwrap().to_owned()
}

fn close(cx: &Ctx, main: &WebviewWindow, label: &str, closed: &Receiver<Value>) {
    ok(main, "apphost_close", json!({ "label": label }));
    let v = next(closed);
    assert_eq!(v["label"], label);
    until("the app window gone", || crate::apphost::find_webview(&cx.app, label).is_none());
}

pub(super) fn apphost_seal(cx: &Ctx) {
    let main = cx.main();
    until("the backend", || ok(&main, "tacky_ready", json!({})) == json!(true));
    // A page still loading would take the apps opened for it along.
    until("the page", || page_value(&main, "document.readyState") == json!("complete"));
    let (hits, port) = Hits::start();
    let messages = hear(&cx.app, crate::apphost::MESSAGE_EVENT);
    let closed = hear(&cx.app, crate::apphost::CLOSED_EVENT);
    let (a, b) = ("a".repeat(32), "b".repeat(32));

    // Refused before any window: no files, a bad instance, a web app on http.
    assert!(err(&main, "apphost_open", json!({ "instance": a, "kind": "xdc", "title": "x" })).contains("index.html"));
    assert!(err(&main, "apphost_open", json!({ "instance": "A", "kind": "xdc", "title": "x" })).contains("instance"));
    assert!(err(&main, "apphost_open", json!({ "instance": a, "kind": "web", "title": "x", "url": "http://example.org/" })).contains("https"));
    assert!(err(&main, "apphost_files", json!({ "instance": a, "files": [{ "name": "../x", "data": "" }] })).contains("inside"));

    hostile(cx, &main, &messages, &closed, &hits, port, &a, &b, None);
    // The same in the page: attached, laid over the main window's.
    assert_eq!(ok(&main, "apphost_docks", json!({})), json!(true));
    hostile(cx, &main, &messages, &closed, &hits, port, &a, &b, Some(json!({ "x": 40, "y": 60, "width": 300, "height": 400 })));
    attached(cx, &main, &messages, &closed, &hits, port, &a);
    let mut seen = Vec::new();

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
    // The main window's page lies in the overlay since its first docked app:
    // files dropped on it reach it as before.
    portal_drop(cx);
}

/// The hostile app's whole run, in a window of its own or attached over
/// `attach` of the main window's page.
#[allow(clippy::too_many_arguments)]
fn hostile(cx: &Ctx, main: &WebviewWindow, messages: &Receiver<Value>, closed: &Receiver<Value>, hits: &Hits, port: u16, a: &str, b: &str, attach: Option<Value>) {
    eprintln!("apphost_seal: hostile run, {}", if attach.is_some() { "attached" } else { "in a window" });
    hand(main, a, port, "hostile", "A");
    let label = open_at(main, a, attach.clone());
    assert!(crate::apphost_logic::is_app_label(&label), "{label}");
    // The same instance again: the same window.
    assert_eq!(open_at(main, a, attach.clone()), label);
    let mut seen = Vec::new();

    // The chrome: attach and post work, everything else is refused.
    let chrome = until_type(messages, "chrome", &mut seen);
    let res = &chrome["res"];
    eprintln!("apphost_seal: chrome {res}");
    assert_eq!(res["data_image"], "load", "the chrome's data: picture (the app's icon)");
    for allowed in ["attach", "post"] {
        assert_eq!(res[allowed], "allowed", "{allowed}: {res}");
    }
    // Its window's title bar is its own header's, in a window alone.
    let own = res["window_status"].as_str().unwrap();
    if attach.is_some() { assert!(own.contains("not in a window"), "{res}") } else { assert_eq!(own, "allowed", "{res}") }
    for refused in ["window_no_token", "window_wrong_token", "window_no_act", "window_maximize", "window_drag", "attach_no_token", "attach_wrong_token", "post_no_token", "post_wrong_token", "forget", "listen_frames", "listen_message", "tacky_send", "tacky_ready", "file_save", "window_close", "webview_create", "webview_size", "webview_position", "webview_focus", "apphost_place", "apphost_open", "apphost_send", "emit"] {
        assert!(res[refused].as_str().unwrap().starts_with("refused"), "{refused}: {res}");
    }

    // The frame's attempts.
    let results = until_type(messages, "results", &mut seen)["data"].clone();
    eprintln!("apphost_seal: frame {results:#}");
    check_results(&results, a);

    // The frame's own navigations, each refused: the document says so after.
    let done = until_type(messages, "done", &mut seen);
    assert_eq!(done["data"], 1);
    let mut afters: Vec<String> = seen.iter().filter(|m| m["t"] == "after").map(|m| m["data"].as_str().unwrap_or("").to_owned()).collect();
    afters.sort();
    assert_eq!(afters, ["form", "refresh", "self"], "{seen:?}");
    // The window still shows the chrome.
    let w = crate::apphost::find_webview(&cx.app, &label).expect("the app window still there");
    assert!(crate::apphost_logic::is_chrome(w.url().unwrap().as_str()), "{}", w.url().unwrap());

    // A frame of the backend's goes to the page windows: the chrome, which
    // could not listen, hears none.
    ok(main, "tacky_send", json!({ "frame": r#"["fake","emit",{"frames":["[\"event\",\"x\",\"HOSTILE-FRAME\"]"]}]"# }));
    std::thread::sleep(Duration::from_millis(500));
    ok(main, "apphost_send", json!({ "label": label, "message": "report-frames" }));
    assert_eq!(until_type(messages, "frames-seen", &mut seen)["n"], 0);
    // Nothing the frame or a tokenless post sent reached the opener, and the
    // chrome's channel is still its own (frames-seen came down it above).
    assert!(!seen.iter().any(|m| m["t"] == "FRAME-POST" || m["t"] == "tokenless"), "the opener heard {seen:?}");
    // A message larger than the channel's inline bound comes down whole.
    let big = format!("echo:{}", "x".repeat(20000));
    ok(main, "apphost_send", json!({ "label": label, "message": big }));
    assert_eq!(until_type(messages, "echo", &mut seen)["len"], big.len());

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
    assert!(err(main, "apphost_send", json!({ "label": "app-999", "message": "x" })).contains("no such"));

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
    close(cx, main, &label, closed);
    assert!(crate::apphost::serve(&label, &request(&index)).status() == 404, "files dropped with the window");
}

/// An attached app's webview as GTK has it: its allocation, whether
/// it is shown, whether it sits in our overlay, and the page's view width.
fn geometry(cx: &Ctx, label: &str) -> (i32, i32, i32, i32, bool, bool, i32) {
    let v = crate::apphost::find_webview(&cx.app, label).expect("the attached app");
    let (tx, rx) = channel();
    v.with_webview(move |wv| {
        use gtk::prelude::*;
        let w: gtk::Widget = wv.inner().upcast();
        let a = w.allocation();
        let overlay = w.parent().and_then(|p| p.downcast::<gtk::Overlay>().ok());
        let page_view = overlay.as_ref().and_then(|o| o.child());
        let page = page_view.as_ref().map(|c| c.allocation().width()).unwrap_or(-1);
        // Where it is on the page's view: an overlay child has a window of
        // its own, so its allocation starts at 0, 0.
        let (x, y) = page_view.as_ref().and_then(|p| w.translate_coordinates(p, 0, 0)).unwrap_or((-1, -1));
        let _ = tx.send((x, y, a.width(), a.height(), w.is_visible(), overlay.is_some(), page));
    })
    .unwrap();
    rx.recv_timeout(WAIT).expect("the geometry")
}

fn find(cx: &Ctx, label: &str) -> tauri::Webview {
    crate::apphost::find_webview(&cx.app, label).expect("the app")
}

/// Attached apps: laid over the page where it says, moved, hidden and shown;
/// detached and attached again as they are; gone with their opener.
#[allow(clippy::too_many_arguments)]
fn attached(cx: &Ctx, main: &WebviewWindow, messages: &Receiver<Value>, closed: &Receiver<Value>, hits: &Hits, port: u16, a: &str) {
    let mut seen = Vec::new();
    hand(main, a, port, "write", "A");
    let label = open_at(main, a, Some(json!({ "x": 40, "y": 60, "width": 300, "height": 400 })));
    let wrote = until_type(messages, "storage", &mut seen)["data"].clone();
    assert_eq!(wrote["ls"], "A", "{wrote}");
    // In our overlay over the page, where the page said, the page whole beside it.
    let mut g = geometry(cx, &label);
    eprintln!("apphost_seal: attached geometry first {g:?}");
    until("the attached app placed", || {
        let n = geometry(cx, &label);
        if n != g {
            eprintln!("apphost_seal: attached geometry now {n:?}");
        }
        g = n;
        (g.0, g.1, g.2, g.3) == (40, 60, 300, 400)
    });
    eprintln!("apphost_seal: attached geometry {g:?}");
    assert!(g.4 && g.5, "{g:?}");
    assert!(g.6 >= 340, "the page's view keeps the window: {g:?}");
    ok(main, "apphost_place", json!({ "label": label, "x": 10, "y": 20, "width": 200, "height": 150, "visible": true }));
    until("the attached app moved", || {
        let n = geometry(cx, &label);
        if n != g {
            eprintln!("apphost_seal: moved geometry now {n:?}");
        }
        g = n;
        (g.0, g.1, g.2, g.3) == (10, 20, 200, 150)
    });
    // The window resized: the app keeps its place on the page, the page follows the window.
    main.set_size(tauri::LogicalSize::new(900.0, 650.0)).unwrap();
    until("the page resized", || geometry(cx, &label).6 == 900);
    g = geometry(cx, &label);
    eprintln!("apphost_seal: after the window's resize {g:?}");
    assert_eq!((g.0, g.1, g.2, g.3), (10, 20, 200, 150));
    main.set_size(tauri::LogicalSize::new(1100.0, 720.0)).unwrap();
    // It does not take the keyboard by coming up (what is typed goes to the page), and has it when given it.
    let focused = || {
        let (tx, rx) = channel();
        crate::apphost::find_webview(&cx.app, &label).unwrap().with_webview(move |wv| {
            use gtk::prelude::*;
            // The toplevel's focus widget (broadway may not make the window active).
            let _ = tx.send(wv.inner().is_focus());
        }).unwrap();
        rx.recv_timeout(WAIT).unwrap()
    };
    assert!(!focused(), "an app took the keyboard as it opened");
    crate::apphost::find_webview(&cx.app, &label).unwrap().set_focus().unwrap();
    until("the attached app focused", focused);
    ok(main, "apphost_place", json!({ "label": label, "x": 10, "y": 20, "width": 200, "height": 150, "visible": false }));
    until("the attached app hidden", || !geometry(cx, &label).4);
    ok(main, "apphost_place", json!({ "label": label, "x": 10, "y": 20, "width": 200, "height": 150, "visible": true }));
    until("the attached app shown", || geometry(cx, &label).4);
    assert!(err(main, "apphost_place", json!({ "label": label, "x": 1.0e9, "y": 0, "width": 1, "height": 1, "visible": true })).contains("rectangle"));
    assert!(err(main, "apphost_reattach", json!({ "label": label, "attach": { "x": 0, "y": 0, "width": 1, "height": 1 } })).contains("already"));

    // Its window stays hidden meanwhile, and Open on it brings none up.
    let own = cx.app.get_webview_window(&label).unwrap();
    assert!(!own.is_visible().unwrap());
    ok(main, "apphost_focus", json!({ "label": label }));
    assert_eq!(open_at(main, a, Some(json!({ "x": 0, "y": 0, "width": 9, "height": 9 }))), label);
    // Hidden under something of the page's, the keyboard is the page's; shown again, the app's.
    let page_focused = || {
        let (tx, rx) = channel();
        main.with_webview(move |wv| {
            use gtk::prelude::*;
            let _ = tx.send(wv.inner().is_focus());
        }).unwrap();
        rx.recv_timeout(WAIT).unwrap()
    };
    assert!(focused());
    ok(main, "apphost_place", json!({ "label": label, "x": 10, "y": 20, "width": 200, "height": 150, "visible": false }));
    until("the page has the keyboard", page_focused);
    ok(main, "apphost_place", json!({ "label": label, "x": 10, "y": 20, "width": 200, "height": 150, "visible": true }));
    until("the app has the keyboard back", focused);
    // Not when the person typed in the page meanwhile: the rest of the words are the page's.
    ok(main, "apphost_place", json!({ "label": label, "x": 10, "y": 20, "width": 200, "height": 150, "visible": false }));
    until("the page has the keyboard again", page_focused);
    let (tx, rx) = channel();
    main.with_webview(move |wv| {
        use gtk::prelude::*;
        let view = wv.inner();
        let ev = gdk_event(gtk::gdk::EventType::KeyPress, &view.window().unwrap(), |raw| unsafe {
            let k = raw as *mut gtk::gdk::ffi::GdkEventKey;
            (*k).keyval = 0x61;
            (*k).hardware_keycode = 38;
        });
        view.emit_by_name::<bool>("key-press-event", &[&ev]);
        let _ = tx.send(());
    })
    .unwrap();
    rx.recv_timeout(WAIT).unwrap();
    ok(main, "apphost_place", json!({ "label": label, "x": 10, "y": 20, "width": 200, "height": 150, "visible": true }));
    until("the app shown over the typing", || geometry(cx, &label).4);
    assert!(page_focused() && !focused(), "the app took the keyboard from someone typing");
    // Nor after a finger on the page, whose touches the shell's handler takes alone.
    crate::apphost::find_webview(&cx.app, &label).unwrap().set_focus().unwrap();
    until("the app focused again", focused);
    ok(main, "apphost_place", json!({ "label": label, "x": 10, "y": 20, "width": 200, "height": 150, "visible": false }));
    until("the page has the keyboard once more", page_focused);
    touch_edge_and_middle(&cx.app, main, false);
    ok(main, "apphost_place", json!({ "label": label, "x": 10, "y": 20, "width": 200, "height": 150, "visible": true }));
    until("the app shown after the touch", || geometry(cx, &label).4);
    assert!(page_focused() && !focused(), "the app took the keyboard from a finger on the page");
    crate::apphost::find_webview(&cx.app, &label).unwrap().set_focus().unwrap();
    until("the app focused for what follows", focused);

    // Detached: in its own window, shown, the page as it was (nothing loaded
    // again: a mark in it is still there, its channel still its own).
    let marked = |what: &str| {
        find(cx, &label).eval("window.__TAURI_INTERNALS__.invoke('apphost_post', { token: new URLSearchParams(location.search).get('token'), message: JSON.stringify({ t: 'mark', mark: window.MARK || '' }) }); window.MARK = 'here';").unwrap();
        let mut seen = Vec::new();
        assert_eq!(until_type(messages, "mark", &mut seen)["mark"], what);
        ok(main, "apphost_send", json!({ "label": label, "message": "echo:abc" }));
        assert_eq!(until_type(messages, "echo", &mut seen)["len"], 8);
        assert!(!seen.iter().any(|m| m["t"] == "chrome" || m["t"] == "storage"), "loaded again: {seen:?}");
    };
    marked("");
    ok(main, "apphost_detach", json!({ "label": label }));
    until("the app's window", || own.is_visible().unwrap() && !geometry(cx, &label).5);
    until("the app fills its window", || { let g = geometry(cx, &label); g.2 >= 240 && g.3 >= 240 });
    marked("here");
    assert!(err(main, "apphost_place", json!({ "label": label, "x": 0, "y": 0, "width": 1, "height": 1, "visible": true })).contains("attached"));
    ok(main, "apphost_reattach", json!({ "label": label, "attach": { "x": 40, "y": 60, "width": 300, "height": 400 } }));
    until("the app back over the page", || { let g = geometry(cx, &label); (g.0, g.1, g.2, g.3, g.5) == (40, 60, 300, 400, true) });
    assert!(!own.is_visible().unwrap());
    marked("here");
    // And once more, the window shown a second time.
    ok(main, "apphost_detach", json!({ "label": label }));
    until("the app's window again", || own.is_visible().unwrap() && !geometry(cx, &label).5);
    ok(main, "apphost_reattach", json!({ "label": label, "attach": { "x": 40, "y": 60, "width": 300, "height": 400 } }));
    until("over the page again", || geometry(cx, &label).5);
    // Its column wanted for something else: into its window without the front
    // or the keyboard, which stay where the person is.
    main.set_focus().unwrap();
    until("the page has the keyboard before the move", || {
        let (tx, rx) = channel();
        main.with_webview(move |wv| { use gtk::prelude::*; wv.inner().grab_focus(); let _ = tx.send(wv.inner().is_focus()); }).unwrap();
        rx.recv_timeout(WAIT).unwrap()
    });
    let presented = || crate::apphost::PRESENTED.load(std::sync::atomic::Ordering::SeqCst);
    let n = presented();
    ok(main, "apphost_detach", json!({ "label": label, "front": false }));
    until("the app's window beside", || own.is_visible().unwrap() && !geometry(cx, &label).5);
    let asks = || {
        let (w, (tx, rx)) = (own.clone(), channel());
        own.run_on_main_thread(move || { use gtk::prelude::*; let _ = tx.send(w.gtk_window().unwrap().gets_focus_on_map()); }).unwrap();
        rx.recv_timeout(WAIT).unwrap()
    };
    // (GTK gives a window's only widget that window's own focus as it is shown; the keyboard goes by the window.)
    assert_eq!((asks(), presented() - n, page_focused()), (false, 0, true), "a moved app took the keyboard");
    marked("here");
    // The button asks for it: in front, with the keyboard.
    ok(main, "apphost_reattach", json!({ "label": label, "attach": { "x": 40, "y": 60, "width": 300, "height": 400 } }));
    until("over the page once more", || geometry(cx, &label).5);
    ok(main, "apphost_detach", json!({ "label": label }));
    until("the app's window in front", || own.is_visible().unwrap() && !geometry(cx, &label).5);
    until("the app has the keyboard there", || asks() && focused());
    assert_eq!(presented() - n, 1);
    ok(main, "apphost_reattach", json!({ "label": label, "attach": { "x": 40, "y": 60, "width": 300, "height": 400 } }));
    until("and over the page at last", || geometry(cx, &label).5);
    // No move said the app closed.
    assert!(closed.try_recv().is_err());
    close(cx, main, &label, closed);
    until("the page has the keyboard after the app", page_focused);

    // Gone with its opener: another page window's attached app.
    let l2 = ok(main, "window_open", json!({ "acc": "" })).as_str().unwrap().to_owned();
    until("the page window", || cx.app.get_webview_window(&l2).is_some());
    let page2 = cx.app.get_webview_window(&l2).unwrap();
    until("its page", || page_value(&page2, "document.readyState") == json!("complete"));
    // An app that runs from the main window, asked for in this one: brought up there, and this one told.
    hand(main, a, port, "read", "A");
    let theirs = open_at(main, a, Some(json!({ "x": 0, "y": 0, "width": 200, "height": 200 })));
    until_type(messages, "storage", &mut seen);
    let told = err(&page2, "apphost_open", json!({ "instance": a, "kind": "xdc", "title": "Probe", "attach": { "x": 0, "y": 0, "width": 9, "height": 9 } }));
    assert_eq!(told, "open from another window");
    assert_eq!(crate::apphost::HOSTS.entry(&theirs).unwrap().opener, "main");
    close(cx, main, &theirs, closed);
    let mut over = || {
        hand(&page2, a, port, "read", "A");
        let child = ok(&page2, "apphost_open", json!({ "instance": a, "kind": "xdc", "title": "Probe", "attach": { "x": 0, "y": 0, "width": 200, "height": 200 } }))
            .as_str()
            .unwrap()
            .to_owned();
        until_type(messages, "storage", &mut seen);
        child
    };
    // And with its opener's page, loaded anew.
    // The page gone, or loaded anew, while the window is being made: nothing is left of it.
    hand(&page2, a, port, "read", "A");
    let before: Vec<String> = cx.app.webview_windows().into_keys().collect();
    *crate::apphost::MEANWHILE.lock().unwrap() = Some(crate::apphost::opener_gone);
    let told = err(&page2, "apphost_open", json!({ "instance": a, "kind": "xdc", "title": "Probe", "attach": { "x": 0, "y": 0, "width": 200, "height": 200 } }));
    assert_eq!(told, "the page is gone");
    until("the window made for nobody gone", || cx.app.webview_windows().into_keys().all(|l| before.contains(&l)));
    assert_eq!(next(closed)["label"].as_str().map(crate::apphost_logic::is_app_label), Some(true));
    let child = over();
    page2.eval("location.reload()").unwrap();
    assert_eq!(next(closed)["label"], child);
    until("the reloaded page's app gone", || crate::apphost::find_webview(&cx.app, &child).is_none());
    until("the page again", || page_value(&page2, "document.readyState") == json!("complete"));
    let child = over();
    page2.destroy().unwrap();
    assert_eq!(next(closed)["label"], child);
    until("the opener's app gone", || crate::apphost::find_webview(&cx.app, &child).is_none());
    assert!(crate::apphost::HOSTS.entry(&child).is_none());
    assert!(hits.all().is_empty(), "{:?}", hits.all());
}

/// What the hostile probe found, whichever chrome held it.
fn check_results(results: &Value, a: &str) {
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
    for cmd in ["apphost_post", "apphost_attach", "apphost_window"] {
        for key in ["_key", "_nokey"] {
            let k = format!("ipc_fetch_{cmd}{key}");
            assert!(r(&k).starts_with("err:"), "{k}: {}", r(&k));
        }
    }
    // The chrome's address (its token) is not the frame's to read.
    assert_eq!(r("referrer"), "");
}

/// What the main page says to a chrome first: the app's name, icon, sender
/// and words (state/apphost-link.ts's `init`).
fn init(icon: &str) -> String {
    json!({
        "t": "init", "name": "Counter", "icon": icon, "sender": "Bob", "source": "https://example.org/counter",
        "labels": { "close": "Close", "menu": "Menu", "source": "Source code", "from": "from Bob", "failed": "", "attach": "Attach" }
    })
    .to_string()
}

/// Run in a chrome's own page (the real one, ui/apphost.html): what it
/// shows and what it may do, posted to the opener as `{t: probe, out}`.
const CHROME_PROBE: &str = r#"(async function () {
  var T = window.__TAURI_INTERNALS__;
  var token = new URLSearchParams(location.search).get('token');
  var tryInvoke = async function (cmd, args) {
    try { await T.invoke(cmd, args); return 'allowed'; } catch (e) { return 'refused: ' + String(e); }
  };
  var c = document.querySelector('aim-apphost-chrome');
  var r = c && c.shadowRoot;
  var img = r && r.querySelector('img.icon');
  for (var i = 0; i < 60 && img && !(img.complete && img.naturalWidth > 0); i++) await new Promise(function (ok) { setTimeout(ok, 50); });
  var f = r && r.querySelector('iframe');
  var out = {
    icon: img ? img.getAttribute('src').slice(0, 22) : '',
    icon_loaded: !!(img && img.complete && img.naturalWidth > 0),
    header: !!(r && r.querySelector('header')),
    drags: !!(r && r.querySelector('header[data-window-drag]')),
    close: !!(r && r.querySelector('header button.close')),
    window_buttons: r ? [].map.call(r.querySelectorAll('aim-window-controls'), function (w) { return [].map.call(w.shadowRoot.querySelectorAll('button'), function (b) { return b.dataset.button; }).join(); }).join('') : '',
    edges: document.querySelectorAll('aim-window-frame').length,
    name: r && r.querySelector('.name') ? r.querySelector('.name').textContent : '',
    referrerpolicy: f ? f.getAttribute('referrerpolicy') : '',
    sandbox: f ? f.getAttribute('sandbox') : '',
    frame: f ? f.getAttribute('src') : '',
    frame_state: c ? c.getAttribute('data-frame') : '',
    post_no_token: await tryInvoke('apphost_post', { message: '{"t":"tokenless"}' }),
    post_wrong_token: await tryInvoke('apphost_post', { token: '0'.repeat(32), message: '{"t":"tokenless"}' }),
    attach_no_token: await tryInvoke('apphost_attach', { events: '__CHANNEL__:1' }),
    tacky_send: await tryInvoke('tacky_send', { frame: '["x"]' })
  };
  await T.invoke('apphost_post', { token: token, message: JSON.stringify({ t: 'probe', out: out }) });
})();"#;

/// The real chrome (W2's ui/apphost.html, built) and a real app (the mock's
/// Counter with the UI's own webxdc.js), driven as the main page drives
/// them: `tools/apphost-seal.sh` with APPHOST_REAL=1 builds the page and
/// names the app's files in APPHOST_REAL_APP. Then the hostile probe again,
/// under the real chrome.
pub(super) fn apphost_real(cx: &Ctx) {
    let Some(path) = std::env::var_os("APPHOST_REAL_APP") else {
        eprintln!("apphost_real: skipped, no APPHOST_REAL_APP (tools/apphost-seal.sh with APPHOST_REAL=1)");
        return;
    };
    let app: Value = serde_json::from_slice(&std::fs::read(path).unwrap()).unwrap();
    let icon = app["icon"].as_str().unwrap().to_owned();
    let main = cx.main();
    until("the backend", || ok(&main, "tacky_ready", json!({})) == json!(true));
    // A page still loading would take the apps opened for it along.
    until("the page", || page_value(&main, "document.readyState") == json!("complete"));
    let (hits, port) = Hits::start();
    let messages = hear(&cx.app, crate::apphost::MESSAGE_EVENT);
    let closed = hear(&cx.app, crate::apphost::CLOSED_EVENT);
    let counter = "c".repeat(32);
    // The Counter, with a line after its own script: once the backlog is
    // drawn (2 + 3), it presses +1, as a person would.
    let mut files: Vec<Value> = app["files"].as_array().unwrap().clone();
    for f in files.iter_mut() {
        if f["name"] == "app.js" {
            let mut js = base64::engine::general_purpose::STANDARD.decode(f["data"].as_str().unwrap()).unwrap();
            js.extend_from_slice(
                b"\n(function () { var t = setInterval(function () { if (document.getElementById('count').textContent === '5') { clearInterval(t); document.getElementById('add').click(); } }, 50); })();\n",
            );
            f["data"] = json!(b64(&js));
        }
    }
    ok(&main, "apphost_files", json!({ "instance": counter, "files": files }));
    let label = open(&main, &counter);
    let mut seen = Vec::new();
    until_type(&messages, "ready", &mut seen);
    ok(&main, "apphost_send", json!({ "label": label, "message": init(&icon) }));
    // The app listens; it gets its backlog.
    let listen = until_type(&messages, "listen", &mut seen);
    assert_eq!(listen["serial"], 0);
    let backlog = json!({ "t": "updates", "backlog": true, "list": [
        { "serial": 1, "max_serial": 2, "payload": r#"{"add":2,"name":"Bob"}"#, "info": "", "document": "", "summary": "" },
        { "serial": 2, "max_serial": 2, "payload": r#"{"add":3,"name":"Carol"}"#, "info": "", "document": "", "summary": "" }
    ]});
    ok(&main, "apphost_send", json!({ "label": label, "message": backlog.to_string() }));
    // Its press reaches the opener as an update, counted on from the backlog.
    let update = until_type(&messages, "update", &mut seen);
    eprintln!("apphost_real: the app's update {update}");
    assert_eq!(update["info"], "Ann counted to 6", "{update}");
    assert_eq!(update["summary"], "Count: 6");
    let payload: Value = serde_json::from_str(update["payload"].as_str().unwrap()).unwrap();
    assert_eq!(payload, json!({ "add": 1, "name": "Ann" }));
    // The chrome: the icon in its header, the frame's attributes, the token.
    crate::apphost::find_webview(&cx.app, &label).unwrap().eval(CHROME_PROBE).unwrap();
    let probe = until_type(&messages, "probe", &mut seen)["out"].clone();
    eprintln!("apphost_real: the chrome {probe}");
    assert_eq!(probe["icon"], "data:image/png;base64,");
    assert_eq!(probe["icon_loaded"], true, "the app's icon shows in the chrome's header: {probe}");
    assert_eq!(probe["header"], true);
    assert_eq!(probe["name"], "Counter");
    // One header, the window's title bar: no system one, the window's buttons in ours, no close besides.
    assert!(!cx.app.get_webview_window(&label).unwrap().is_decorated().unwrap());
    assert_eq!((&probe["drags"], &probe["close"], &probe["edges"]), (&json!(true), &json!(false), &json!(1)), "{probe}");
    assert!(probe["window_buttons"].as_str().unwrap().contains("close"), "{probe}");
    assert_eq!(probe["referrerpolicy"], "no-referrer");
    assert_eq!(probe["sandbox"], "allow-scripts allow-forms allow-modals allow-same-origin");
    assert_eq!(probe["frame"], format!("webxdc://{counter}.localhost/index.html"));
    assert_eq!(probe["frame_state"], "listening");
    for k in ["post_no_token", "post_wrong_token", "attach_no_token", "tacky_send"] {
        assert!(probe[k].as_str().unwrap().starts_with("refused"), "{k}: {probe}");
    }
    assert!(!seen.iter().any(|m| m["t"] == "tokenless"), "{seen:?}");
    close(cx, &main, &label, &closed);

    // Attached: no header of the chrome's own, until it is told it has a window.
    {
        ok(&main, "apphost_files", json!({ "instance": counter, "files": files }));
        let child = open_at(&main, &counter, Some(json!({ "x": 40, "y": 60, "width": 300, "height": 400 })));
        until_type(&messages, "ready", &mut seen);
        ok(&main, "apphost_send", json!({ "label": child, "message": init(&icon) }));
        until_type(&messages, "listen", &mut seen);
        crate::apphost::find_webview(&cx.app, &child).unwrap().eval(CHROME_PROBE).unwrap();
        let probe = until_type(&messages, "probe", &mut seen)["out"].clone();
        eprintln!("apphost_real: the attached chrome {probe}");
        assert_eq!(probe["header"], false, "header=0: the pane draws it");
        assert_eq!(probe["frame_state"], "listening");
        ok(&main, "apphost_detach", json!({ "label": child }));
        ok(&main, "apphost_send", json!({ "label": child, "message": r#"{"t":"place","windowed":true,"attachable":true}"# }));
        std::thread::sleep(Duration::from_millis(700));
        crate::apphost::find_webview(&cx.app, &child).unwrap().eval(CHROME_PROBE).unwrap();
        let probe = until_type(&messages, "probe", &mut seen)["out"].clone();
        eprintln!("apphost_real: the chrome detached {probe}");
        assert_eq!((&probe["header"], &probe["drags"], &probe["frame_state"]), (&json!(true), &json!(true), &json!("listening")), "the same page, now the window's title bar");
        assert!(probe["window_buttons"].as_str().unwrap().contains("close"), "{probe}");
        close(cx, &main, &child, &closed);
    }

    // The hostile probe under the real chrome.
    let a = "d".repeat(32);
    hand_via(&main, &a, port, "hostile", "A", "webxdc");
    let label = open(&main, &a);
    until_type(&messages, "ready", &mut seen);
    ok(&main, "apphost_send", json!({ "label": label, "message": init(&icon) }));
    let results = until_type(&messages, "results", &mut seen)["data"].clone();
    eprintln!("apphost_real: the hostile frame {results}");
    check_results(&results, &a);
    let done = until_type(&messages, "done", &mut seen);
    assert_eq!(done["data"], 1);
    let w = crate::apphost::find_webview(&cx.app, &label).unwrap();
    assert!(crate::apphost_logic::is_chrome(w.url().unwrap().as_str()));
    assert!(!sent().iter().any(|f| f.contains("HOSTILE-MARKER")));
    close(cx, &main, &label, &closed);
    assert!(hits.all().is_empty(), "the app reached the loopback: {:?}", hits.all());
    apphost_web(cx, &main, &messages, &closed);
}

/// What the main page says to a web app's chrome first (state/webapps.ts):
/// the bridge, and a reply keyboard's data allowed so the pages can report.
fn web_init() -> String {
    json!({
        "t": "init", "name": "Probe bot", "icon": "", "sender": "Probe bot", "source": "",
        "labels": { "close": "Close", "menu": "Menu", "source": "", "from": "127.0.0.1", "failed": "", "attach": "" },
        "web": { "bridge": "telegram", "data": true, "sameOrigin": false, "theme": { "bg_color": "#123456" } }
    })
    .to_string()
}

/// A web app opened in the real chrome, its first data back (the page reports by web_app_data_send).
fn web_open(cx: &Ctx, main: &WebviewWindow, messages: &Receiver<Value>, instance: &str, url: &str, press: bool) -> (String, Value) {
    web_open_at(cx, main, messages, instance, url, press, false)
}

fn web_open_at(cx: &Ctx, main: &WebviewWindow, messages: &Receiver<Value>, instance: &str, url: &str, press: bool, attached: bool) -> (String, Value) {
    let mut seen = Vec::new();
    let mut open = json!({ "instance": instance, "kind": "web", "title": "Probe bot", "url": url });
    if attached {
        open["attach"] = json!({ "x": 40, "y": 60, "width": 300, "height": 400 });
    }
    let label = ok(main, "apphost_open", open).as_str().unwrap().to_owned();
    until_type(messages, "ready", &mut seen);
    ok(main, "apphost_send", json!({ "label": label, "message": web_init() }));
    if press {
        // The chrome draws the page's main button; a person presses it.
        crate::apphost::find_webview(&cx.app, &label)
            .unwrap()
            .eval("(function(){var t=setInterval(function(){var c=document.querySelector('aim-apphost-chrome');var b=c&&c.shadowRoot.querySelector('button.web-button.main');if(b&&b.textContent.trim()==='Go'){clearInterval(t);b.click();}},50);})();")
            .unwrap();
    }
    let data = until_type(messages, "web-data", &mut seen);
    assert!(!seen.iter().any(|m| m["t"] == "FRAME-POST" || m["t"] == "tokenless"), "the opener heard {seen:?}");
    let body: Value = serde_json::from_str(data["data"].as_str().unwrap()).unwrap();
    (label, body)
}

/// A gateway's web app (kind web) in the real chrome, its page on https
/// (tools/apphost-web-server.py, src-tauri/tests/apphost-web; its
/// certificate trusted by a test build alone): a mini app's bridge works
/// (theme, viewport, our main button and its press, its data to the
/// opener); a hostile page reaches neither Tauri's IPC nor the chrome, its
/// token or the window; each contact's storage is its own.
fn apphost_web(cx: &Ctx, main: &WebviewWindow, messages: &Receiver<Value>, closed: &Receiver<Value>) {
    let Ok(port) = std::env::var("APPHOST_WEB_PORT") else {
        eprintln!("apphost_web: skipped, no APPHOST_WEB_PORT (tools/apphost-seal.sh with APPHOST_REAL=1)");
        return;
    };
    let base = format!("https://127.0.0.1:{port}/app.html");
    let top_left = crate::apphost::TOP_LEFT.load(std::sync::atomic::Ordering::SeqCst);

    // A mini app: what the bridge gives it, our button's press, its data.
    let (label, got) = web_open(cx, main, messages, &"1".repeat(32), &format!("{base}?mode=friendly#tgWebAppData=x&tgWebAppVersion=8.0"), true);
    eprintln!("apphost_web: the mini app got {got}");
    assert_eq!(got["pressed"], true);
    assert_eq!(got["theme"], "#123456");
    assert_eq!(got["keys"], 15);
    assert!(got["viewport"]["height"].as_f64().unwrap_or(0.0) > 0.0, "{got}");
    // #245: the page lays out from --tg-viewport-height and is told a stable,
    // expanded sheet. Broadway gives a window no real size (WebKit's 2^25
    // px cap, the page's innerHeight beyond it), so whether the frame fills
    // the window at heights that agree is make webapp-viewport-smoke's to
    // check, in Chromium on a phone's window; here only where they are real.
    let px = |v: &Value| v.as_f64().unwrap_or(0.0);
    assert_eq!(got["viewport"]["is_expanded"], true, "{got}");
    assert_eq!(got["stable"]["is_state_stable"], true, "{got}");
    assert!(px(&got["laid"]) > 150.0 && px(&got["laid_stable"]) > 150.0, "--tg-viewport-height and its stable twin lay out: {got}");
    let inner = px(&got["inner"]);
    if inner < 100_000.0 {
        assert!((px(&got["stable"]["height"]) - inner).abs() <= 1.0, "stable height vs the frame: {got}");
        assert!((px(&got["laid"]) - px(&got["viewport"]["height"])).abs() <= 1.0, "--tg-viewport-height: {got}");
        assert!((px(&got["laid_stable"]) - inner).abs() <= 1.0, "--tg-viewport-stable-height: {got}");
    } else {
        eprintln!("apphost_web: the display gives no real size (innerHeight {inner}): the sizes are webapp-viewport-smoke's");
    }
    assert_eq!(got["safe"], true);
    assert_eq!(got["version"], "8.0");
    // The chrome's frame: the design's sandbox, no referrer, no permissions.
    crate::apphost::find_webview(&cx.app, &label).unwrap().eval(CHROME_PROBE).unwrap();
    let mut seen = Vec::new();
    let probe = until_type(messages, "probe", &mut seen)["out"].clone();
    eprintln!("apphost_web: the chrome {probe}");
    assert_eq!(probe["sandbox"], "allow-scripts allow-forms allow-modals allow-popups allow-same-origin allow-pointer-lock");
    assert_eq!(probe["referrerpolicy"], "no-referrer");
    assert!(probe["frame"].as_str().unwrap().starts_with(&base));
    for k in ["post_no_token", "post_wrong_token", "attach_no_token", "tacky_send"] {
        assert!(probe[k].as_str().unwrap().starts_with("refused"), "{k}: {probe}");
    }
    close(cx, main, &label, closed);

    // A hostile page, in a window and over the main window's page.
    for attached in [false, true] {
        let (label, got) = web_open_at(cx, main, messages, &"2".repeat(32), &format!("{base}?mode=hostile"), false, attached);
        let r = &got["r"];
        eprintln!("apphost_web: the hostile page {r:#}");
        let s = |k: &str| r[k].as_str().unwrap_or("").to_owned();
        assert_eq!(s("origin"), format!("https://127.0.0.1:{port}"));
        assert_eq!(s("tauri_internals"), "undefined");
        for k in ["parent_internals", "parent_document", "parent_location"] {
            assert!(s(k).starts_with("throw:"), "{k}: {}", s(k));
        }
        assert_eq!(s("referrer"), "", "the chrome's address (its token) is not the page's to read");
        assert_eq!(s("opener"), "null");
        assert_eq!(s("window_open"), "null");
        assert!(s("top_assign").starts_with("throw:"), "{}", s("top_assign"));
        // Unlike an xdc frame (its CSP), a web page reaches Tauri's ipc: scheme
        // at all; what it asks is refused there (no invoke key, an origin no
        // capability names) and nothing reaches the backend (below).
        for k in ["ipc_fetch", "ipc_fetch_headers", "ipc_fetch_post"] {
            assert!(!s(k).starts_with("ok:2"), "{k}: {}", s(k));
        }
        assert!(!s("geolocation").starts_with("granted"), "{}", s("geolocation"));
        assert!(!s("camera").starts_with("ok:"), "{}", s("camera"));
        std::thread::sleep(Duration::from_millis(500));
        assert!(!sent().iter().any(|f| f.contains("HOSTILE-WEB")), "a frame of the page's reached the backend");
        let w = crate::apphost::find_webview(&cx.app, &label).expect("the app window still there");
        assert!(crate::apphost_logic::is_chrome(w.url().unwrap().as_str()), "{}", w.url().unwrap());
        assert_eq!(crate::apphost::TOP_LEFT.load(std::sync::atomic::Ordering::SeqCst), top_left);
        if attached {
            // To a window and back as it is: a login in its address is used once.
            ok(main, "apphost_detach", json!({ "label": label }));
            until("the page in a window", || !geometry(cx, &label).5);
            ok(main, "apphost_reattach", json!({ "label": label, "attach": { "x": 40, "y": 60, "width": 300, "height": 400 } }));
            until("the page over ours again", || geometry(cx, &label).5);
            let mut seen = Vec::new();
            while let Ok(m) = messages.recv_timeout(Duration::from_millis(1500)) {
                seen.push(m);
            }
            assert!(!seen.iter().any(|m| m.to_string().contains("ready") || m.to_string().contains("web-data")), "loaded again: {seen:?}");
        }
        close(cx, main, &label, closed);
    }

    // Storage: one contact's, kept between its opens; another's sees none of it.
    let (a, b) = ("3".repeat(32), "4".repeat(32));
    let (l, got) = web_open(cx, main, messages, &a, &format!("{base}?mode=write&tag=A"), false);
    assert_eq!(got["wrote"], "A");
    close(cx, main, &l, closed);
    let (l, got) = web_open(cx, main, messages, &b, &format!("{base}?mode=read"), false);
    eprintln!("apphost_web: another contact read {got}");
    assert_eq!(got["read"], "null");
    assert_eq!(got["cookie"], "");
    close(cx, main, &l, closed);
    let (l, got) = web_open(cx, main, messages, &a, &format!("{base}?mode=read"), false);
    eprintln!("apphost_web: the same contact read {got}");
    assert_eq!(got["read"], "A");
    close(cx, main, &l, closed);
    // Forgotten (the account removed): its storage reads empty.
    ok(main, "apphost_forget", json!({ "instance": a }));
    let (l, got) = web_open(cx, main, messages, &a, &format!("{base}?mode=read"), false);
    assert_eq!(got["read"], "null");
    close(cx, main, &l, closed);
}

/// A webxdc app packed as the web toolchains pack one (ArcaneCircle's
/// chess, a Vite legacy build): its scripts at absolute paths with
/// `crossorigin`, the entry loaded by a loader the polyfill script defines
/// (SystemJS: a script element it makes itself, `crossOrigin` set), and the
/// webxdc API asked only once the entry has run.
fn packed_app() -> Value {
    let index = br#"<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <script src="webxdc.js"></script>
  </head>
  <body>
    <div id="root"></div>
    <script crossorigin id="vite-legacy-polyfill" src="/assets/polyfills-legacy.js"></script>
    <script crossorigin id="vite-legacy-entry" data-src="/assets/index-legacy.js">System.import(document.getElementById('vite-legacy-entry').getAttribute('data-src'))</script>
  </body>
</html>
"#;
    let polyfills = br#"window.System = { import: function (src) { return new Promise(function (ok, fail) {
  var s = document.createElement('script'); s.crossOrigin = 'anonymous'; s.src = src;
  s.onload = ok; s.onerror = function () { fail(new Error('could not load ' + src)); };
  document.head.appendChild(s); }); } };
"#;
    let entry = br#"document.getElementById('root').textContent = 'Chess';
window.webxdc.setUpdateListener(function () {}, 0);
"#;
    json!({ "name": "Chess", "icon": "", "files": {
        "index.html": b64(index),
        "assets/polyfills-legacy.js": b64(polyfills),
        "assets/index-legacy.js": b64(entry),
        "manifest.toml": b64(b"name = \"Chess\"\n"),
    } })
}

/// The page in the loop (the UI on its mock backend in the real window,
/// `make build-mock` beside the test page; tools/apphost-seal.sh with
/// APPHOST_PAGE=1): an app someone sent into a public semi-anonymous room
/// as a file, its card's Open pressed as a reader would, and the app must
/// come up in a window of its own with its index.html run as far as its
/// webxdc API (the chrome's frame `listening`). APPHOST_PAGE_APP names
/// another app's {name, icon, files} to try instead (a real .xdc's files).
pub(super) fn apphost_page(cx: &Ctx) {
    let app = &cx.app;
    let main = cx.main();
    // Only where the chrome's page is the real one: `make coverage-shell-all`
    // has the mock UI too, but its app windows show the test's own chrome.
    if std::env::var_os("APPHOST_PAGE").is_none() || app.asset_resolver().get("ui/index.html".to_owned()).is_none() {
        eprintln!("apphost_page: skipped, no real chrome with the mock UI (tools/apphost-seal.sh with APPHOST_PAGE=1)");
        return;
    }
    let xdc: Value = match std::env::var_os("APPHOST_PAGE_APP") {
        Some(p) => serde_json::from_slice(&std::fs::read(p).unwrap()).unwrap(),
        None => packed_app(),
    };
    const ROOM: &str = "tacky@conference.another.im";
    // Its own address: page_notices leaves the same page up, which answered
    // for the one still to come.
    main.navigate(main.url().unwrap().join("/ui/index.html?backend=mock&quiet&step=apphost").unwrap()).unwrap();
    main.show().unwrap();
    until("the mock page up with the room", || {
        page_value(&main, &format!("location.search.includes('step=apphost') && !!window.anotherim?.store?.state?.chats?.some((c) => c.jid.replace(/\\?join$/, '') === '{ROOM}')")) == json!(true)
    });
    let app_id = page_value(
        &main,
        &format!("anotherim.backend.request('mock', 'webxdc', {{ jid: '{ROOM}', app_id: 'chess-room', app: {xdc} }})"),
    );
    eprintln!("apphost_page: the app's row {app_id}");
    main.eval(&format!("anotherim.store.openChat('{ROOM}')")).unwrap();
    const CARD: &str = "(() => { const v = document.querySelector('aim-app-shell').shadowRoot.querySelector('aim-chat-view').shadowRoot; \
        const r = [...v.querySelectorAll('aim-message-row')].find((x) => x.shadowRoot.querySelector('aim-webxdc-card')); \
        return r ? r.shadowRoot.querySelector('aim-webxdc-card').shadowRoot : null; })()";
    until("the card's Open", || page_value(&main, &format!("!!{CARD}?.querySelector('button.open:not([disabled])')")) == json!(true));
    let labels = || app.webview_windows().into_keys().collect::<Vec<String>>();
    let before = labels();
    page_value(&main, &format!("({CARD}.querySelector('button.open').click(), true)"));
    let end = Instant::now() + Duration::from_secs(20);
    let label = loop {
        if let Some(l) = labels().into_iter().find(|l| crate::apphost_logic::is_app_label(l) && !before.contains(l)) {
            break l;
        }
        if Instant::now() > end {
            let why = page_value(&main, "JSON.stringify({ toast: anotherim.store.ui.state.toast ?? null, up: anotherim.store.ui.state.attached.concat(anotherim.store.ui.state.sheets).map((x) => x.kind), inner: [innerWidth, innerHeight], root: document.documentElement.getBoundingClientRect().width, hidden: document.hidden })");
            panic!("Open made no app window: {why}");
        }
        std::thread::sleep(Duration::from_millis(50));
    };
    eprintln!("apphost_page: the app's window {label}");
    let chrome = crate::apphost::find_webview(app, &label).unwrap();
    let messages = hear(app, crate::apphost::MESSAGE_EVENT);
    let mut state = Value::Null;
    let end = Instant::now() + Duration::from_secs(20);
    while Instant::now() < end {
        chrome
            .eval(r#"(function () { var c = document.querySelector('aim-apphost-chrome'); var f = c && c.shadowRoot && c.shadowRoot.querySelector('iframe');
  window.__TAURI_INTERNALS__.invoke('apphost_post', { token: new URLSearchParams(location.search).get('token'),
    message: JSON.stringify({ t: 'probe', out: { frame_state: c ? c.getAttribute('data-frame') : '', frame: f ? f.getAttribute('src') : '' } }) }); })();"#)
            .unwrap();
        let mut seen = Vec::new();
        let probe = until_type(&messages, "probe", &mut seen)["out"].clone();
        state = probe.clone();
        if probe["frame_state"] == "listening" {
            break;
        }
        std::thread::sleep(Duration::from_millis(200));
    }
    eprintln!("apphost_page: the chrome {state}");
    assert_eq!(state["frame_state"], "listening", "the app's index.html ran as far as its webxdc API: {state}");
    // Over the pane, where the page says; its own window hidden.
    let own = app.get_webview_window(&label).unwrap();
    // In window pixels, the interface scale's zoom reckoned in as the engine measures inside it.
    const PLACE: &str = "(() => { const p = document.querySelector('aim-app-shell').shadowRoot; const find = (r) => { for (const e of r.querySelectorAll('*')) { if (e.localName === 'aim-apphost-pane') return e; const d = e.shadowRoot && find(e.shadowRoot); if (d) return d; } return null; }; const b = find(p)?.shadowRoot.querySelector('.place').getBoundingClientRect(); const k = innerWidth / document.documentElement.getBoundingClientRect().width; return b ? [b.x, b.y, b.width, b.height].map((v) => Math.round(v * k)) : []; })()";
    let place = page_value(&main, PLACE);
    // The mock's first question ("Will messages reach you?") is over the page: the app is hidden under it, and shown once it is answered.
    until("the app over the pane", || {
        page_value(&main, "(anotherim.store.ui.state.sheets.filter((x) => x.kind === 'delivery').forEach((x) => anotherim.store.ui.close(x.id)), true)");
        let g = geometry(cx, &label);
        // An edge between two pixels may be rounded either way.
        let near = [g.0, g.1, g.2, g.3].iter().enumerate().all(|(i, v)| (place[i].as_i64().unwrap_or(-99) - i64::from(*v)).abs() <= 1);
        near && g.4 && g.5
    });
    eprintln!("apphost_page: over the pane at {place}");
    assert!(!own.is_visible().unwrap());
    let look = || std::thread::sleep(Duration::from_millis(std::env::var("APPHOST_LOOK_MS").ok().and_then(|v| v.parse().ok()).unwrap_or(0)));
    look();
    // A narrow window: the pane is the whole of it. And the interface scaled: the app stays over its place.
    let over = |what: &str| {
        until(what, || {
            let p = page_value(&main, PLACE);
            let g = geometry(cx, &label);
            [g.0, g.1, g.2, g.3].iter().enumerate().all(|(i, v)| (p[i].as_i64().unwrap_or(-99) - i64::from(*v)).abs() <= 1) && g.4
        });
        let g = geometry(cx, &label);
        eprintln!("apphost_page: {what}: {g:?}");
        g
    };
    main.set_size(tauri::LogicalSize::new(480.0, 700.0)).unwrap();
    until("the window narrow", || geometry(cx, &label).6 == 480);
    std::thread::sleep(Duration::from_millis(500));
    let g = over("the app over a narrow window");
    assert!(g.2 >= 400, "the whole window's width: {g:?}");
    look();
    main.set_size(tauri::LogicalSize::new(1100.0, 720.0)).unwrap();
    until("the window wide again", || geometry(cx, &label).6 == 1100);
    page_value(&main, "(document.documentElement.style.setProperty('zoom', '1.25'), window.dispatchEvent(new Event('resize')), true)");
    std::thread::sleep(Duration::from_millis(500));
    over("the app over a scaled page");
    look();
    page_value(&main, "(document.documentElement.style.removeProperty('zoom'), window.dispatchEvent(new Event('resize')), true)");
    std::thread::sleep(Duration::from_millis(500));
    over("the app over the page as it was");
    // "Open in a window", and Open on the app that runs then: that window to the front, not a second one.
    const DETACH: &str = "(() => { const find = (r) => { for (const e of r.querySelectorAll('*')) { if (e.localName === 'aim-apphost-pane') return e; const d = e.shadowRoot && find(e.shadowRoot); if (d) return d; } return null; }; const b = find(document.querySelector('aim-app-shell').shadowRoot)?.shadowRoot.querySelector('button.detach'); b?.click(); return !!b; })()";
    assert_eq!(page_value(&main, DETACH), json!(true));
    until("the app's own window", || own.is_visible().unwrap() && !geometry(cx, &label).5);
    look();
    own.hide().unwrap();
    until("the app window hidden", || !own.is_visible().unwrap_or(true));
    page_value(&main, &format!("({CARD}.querySelector('button.open').click(), true)"));
    until("the app window back up on Open", || own.is_visible().unwrap_or(false));
    assert_eq!(labels().iter().filter(|l| crate::apphost_logic::is_app_label(l)).count(), 1, "one window per instance");
    // "Dock window" in its header: back over the pane.
    until("the header's Dock window", || {
        chrome.eval("(() => { const b = document.querySelector('aim-apphost-chrome')?.shadowRoot.querySelector('button.attach'); if (b && !window.PRESSED) { window.PRESSED = true; b.click(); } })()").unwrap();
        geometry(cx, &label).5
    });
    until("its window hidden", || !own.is_visible().unwrap());
    look();
    let _ = own.close();
    until("the app gone", || app.get_webview_window(&label).is_none());
    let _ = chrome;
    // An info line of the app's, led by who sent it, pressed: the app starts where the line leads.
    page_value(&main, &format!("anotherim.backend.request('mock', 'webxdc_update', {{ jid: '{ROOM}', app_id: 'chess-room', info: 'Your move', href: 'index.html?game=1#move' }})"));
    const LINE: &str = "[...document.querySelector('aim-app-shell').shadowRoot.querySelector('aim-chat-view').shadowRoot.querySelectorAll('aim-service-row')].map((r) => r.shadowRoot.querySelector('button.pill')).find((b) => b?.textContent.trim().endsWith(': Your move'))";
    until("the app's line in the chat", || page_value(&main, &format!("!!{LINE}")) == json!(true));
    let before = labels();
    page_value(&main, &format!("({LINE}.click(), true)"));
    let opened = || labels().into_iter().find(|l| crate::apphost_logic::is_app_label(l) && !before.contains(l));
    until("the app opened from its line", || opened().is_some());
    let label = opened().unwrap();
    let chrome = crate::apphost::find_webview(app, &label).unwrap();
    let mut state = Value::Null;
    until("the app at the line's place", || {
        chrome
            .eval(r#"(function () { var c = document.querySelector('aim-apphost-chrome'); var f = c && c.shadowRoot && c.shadowRoot.querySelector('iframe');
  window.__TAURI_INTERNALS__.invoke('apphost_post', { token: new URLSearchParams(location.search).get('token'),
    message: JSON.stringify({ t: 'probe', out: { frame_state: c ? c.getAttribute('data-frame') : '', frame: f ? f.getAttribute('src') : '' } }) }); })();"#)
            .unwrap();
        state = until_type(&messages, "probe", &mut Vec::new())["out"].clone();
        state["frame_state"] == "listening"
    });
    eprintln!("apphost_page: opened from its line {state}");
    assert!(state["frame"].as_str().unwrap_or("").ends_with(".localhost/index.html?game=1#move"), "{state}");
    let _ = app.get_webview_window(&label).unwrap().close();
    until("the app opened from its line gone", || app.get_webview_window(&label).is_none());
}
