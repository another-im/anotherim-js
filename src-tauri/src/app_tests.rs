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

/// Every payload of `event`, to any target, from now on.
fn hear(app: &AppHandle, event: &str) -> Receiver<Value> {
    let (tx, rx) = channel();
    let tx = Mutex::new(tx);
    app.listen_any(event.to_owned(), move |e| {
        let _ = tx.lock().unwrap().send(serde_json::from_str(e.payload()).unwrap_or(Value::Null));
    });
    rx
}

fn next(rx: &Receiver<Value>) -> Value {
    rx.recv_timeout(WAIT).expect("the event came")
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

// -- the scenarios --------------------------------------------------------------

/// The backend is made in setup with the app's arguments, and the page's
/// frames go to it and its replies come back to the page's window.
fn backend_and_frames(app: &AppHandle) {
    let main = main_window(app);
    until("the backend", || ok(&main, "tacky_ready", json!({})) == json!(true));
    let created = fake_tacky::log("");
    let Some(Event::Created(args)) = created.first() else { panic!("no backend made: {created:?}") };
    let at = |flag: &str| args.iter().position(|a| a == flag).map(|i| args[i + 1].clone());
    assert_eq!(at("-media-backend").as_deref(), Some("webrtc"), "{args:?}");
    assert!(at("-webrtc-lib").is_some_and(|p| p.ends_with("libtackymedia_webrtc.so")), "{args:?}");
    assert_eq!(at("-transient").as_deref(), Some("0"), "{args:?}");

    let frames = hear(app, "tacky://frames");
    // A reply to the main window's request (token 7: window 0) comes back to it.
    ok(&main, "tacky_send", json!({ "frame": r#"["roster","list",{},7]"# }));
    let run = next(&frames);
    assert_eq!(run, json!([["result", 7, { "module": "roster", "method": "list", "args": {} }]]));
    assert!(sent().contains(&r#"["roster","list",{},7]"#.to_owned()));
    // An event goes to every page window.
    ok(&main, "tacky_send", json!({ "frame": r#"["fake","emit",{"frames":["[\"event\",\"presence\",\"a@b\"]"]}]"# }));
    assert_eq!(next(&frames), json!([["event", "presence", "a@b"]]));

    // The page may not use the shell's tokens, spelt plainly or escaped.
    assert_eq!(err(&main, "tacky_send", json!({ "frame": r#"["conn","x",{},"shell-1"]"# })), "tokens beginning \"shell-\" are the shell's own");
    assert_eq!(err(&main, "tacky_send", json!({ "frame": r#"["conn","x",{},"\u0073hell-1"]"# })), "tokens beginning \"shell-\" are the shell's own");
    // A frame naming no shell token gets through, a JSON escape or not.
    ok(&main, "tacky_send", json!({ "frame": r#"["fake","emit",{"frames":["[\"event\",\"x\",\"\\u00e9\"]"]}]"# }));
    assert_eq!(next(&frames), json!([["event", "x", "é"]]));
    // ... and one that is not JSON at all reaches the backend as it is.
    ok(&main, "tacky_send", json!({ "frame": r#"not json \ shell-"# }));
    assert!(sent().contains(&r#"not json \ shell-"#.to_owned()));
    assert_eq!(err(&main, "tacky_send", json!({ "frame": "[\"a\u{0}\"]" })), "frame holds a NUL byte");

    // The shell's own requests: answered, refused, and the unanswered kind.
    assert_eq!(crate::app::shell_request("roster", "get", "{}").unwrap(), json!({ "module": "roster", "method": "get", "args": {} }));
    assert_eq!(crate::app::shell_request("roster", "get", r#"{"fail":"no such account"}"#).unwrap_err(), "no such account");
    assert_eq!(crate::app::shell_request("roster", "get", r#"{"fail":{}}"#).unwrap_err(), "the backend refused");
    assert_eq!(crate::app::shell_request("conn", "set_online", r#"{"online":1}"#).unwrap(), Value::Null);
    assert!(sent().contains(&r#"["conn","set_online",{"online":1}]"#.to_owned()));
}

/// `build_kind` and `deep_link_take`.
fn small_commands(app: &AppHandle) {
    let main = main_window(app);
    assert_eq!(ok(&main, "build_kind", json!({})), json!("linux"));
    assert_eq!(ok(&main, "deep_link_take", json!({})), Value::Null);
    crate::deep_link::put("xmpp:ann@example.org?message".into());
    assert_eq!(ok(&main, "deep_link_take", json!({})), json!("xmpp:ann@example.org?message"));
    assert_eq!(ok(&main, "deep_link_take", json!({})), Value::Null);
}

/// Quit as the page's Ctrl+Q does: the app leaves its event loop and the
/// backend is stopped, waited for.
fn quit(app: &AppHandle) {
    let main = main_window(app);
    let _ = invoke(&main, "app_quit", json!({}));
}

// -- the test --------------------------------------------------------------------

fn display() -> bool {
    ["BROADWAY_DISPLAY", "DISPLAY", "WAYLAND_DISPLAY"].iter().any(|v| std::env::var_os(v).is_some())
}

#[test]
fn the_app_on_a_real_display() {
    if !display() {
        eprintln!("the_app_on_a_real_display: skipped, no display (make coverage-shell-all gives it one)");
        return;
    }
    let app = crate::app::builder().any_thread().build(crate::app::context()).expect("the app built");
    let handle = app.handle().clone();
    let failed: Arc<Mutex<Option<Box<dyn std::any::Any + Send>>>> = Arc::default();
    let failure = failed.clone();
    let scenarios = std::thread::spawn(move || {
        let steps: &[(&str, fn(&AppHandle))] = &[("backend_and_frames", backend_and_frames), ("small_commands", small_commands)];
        for (name, step) in steps {
            eprintln!("app_tests: {name}");
            if let Err(e) = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| step(&handle))) {
                *failure.lock().unwrap() = Some(e);
                handle.exit(1);
                return;
            }
        }
        quit(&handle);
    });
    let code = app.run_return(|app, event| crate::app::on_run_event(app, event));
    scenarios.join().unwrap();
    if let Some(e) = failed.lock().unwrap().take() {
        std::panic::resume_unwind(e);
    }
    assert_eq!(code, 0);
    assert_eq!(fake_tacky::log("").last(), Some(&Event::DestroyedWaiting(10_000)), "the backend was stopped on the way out, waited for");
}
