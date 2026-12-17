//! A hosted app's console and network for the app's log (webapp_log.rs
//! has the rules and the format): the app webview's own hooks, since the
//! app's page is cross-origin to our chrome and cannot be scripted from it.
//! Watched only when the page asked at `apphost_open` (Settings › Advanced
//! › Enable logging on); each line goes to the opener as `apphost://log`
//! `{label, level, line}`, which the page writes into the day's log.
//!
//! - **Windows** (WebView2): `NavigationStarting`/`NavigationCompleted`
//!   and their frame twins (address, `WebErrorStatus`, HTTP status);
//!   `WebResourceResponseReceived` (a document's status and the headers
//!   that forbid framing, any failed response); a web app's console through
//!   the DevTools protocol without DevTools open (`Runtime.consoleAPICalled`,
//!   `Runtime.exceptionThrown`, `Log.entryAdded`, the app's own frame
//!   reached by `Target.setAutoAttach` and its session).
//! - **Linux** (WebKitGTK): `load-changed`/`load-failed` (the chrome's
//!   own load), every resource's `finished` with its status (a frame's
//!   document and its framing headers, any failure) and `failed`. WebKitGTK
//!   4.1 has no console signal any more: a web app's console is not seen
//!   (the page's script is another origin's, not ours to hook); an xdc
//!   app's comes from webxdc.js.
//! - **macOS**: nothing here. wry is the WKWebView's navigation delegate,
//!   and its delegate calls (`didFailProvisionalNavigation`) are the top
//!   frame's, the chrome's, never the app's frame; the chrome's own lines
//!   (the frame's load, no ready in time) are what macOS logs.

#![cfg_attr(mobile, allow(dead_code))]

use std::collections::BTreeMap;
use std::sync::Mutex;

use tauri::{AppHandle, Emitter};

#[cfg(desktop)]
use crate::apphost_logic::Kind;
use crate::webapp_log as wl;

/// Told to the opener: one line for the log, `{label, level, line}`.
pub(crate) const LOG_EVENT: &str = "apphost://log";

struct Watch {
    name: String,
    opener: String,
    budget: wl::Budget,
}

/// The app windows watched, by label.
static WATCHED: Mutex<BTreeMap<String, Watch>> = Mutex::new(BTreeMap::new());

fn watched() -> std::sync::MutexGuard<'static, BTreeMap<String, Watch>> {
    WATCHED.lock().unwrap_or_else(|p| p.into_inner())
}

/// `label` is watched from now on, its lines to `opener` under `name`.
pub(crate) fn start(label: &str, opener: &str, name: &str) {
    watched().insert(label.to_owned(), Watch { name: name.to_owned(), opener: opener.to_owned(), budget: wl::Budget::new() });
}

/// Whether `label` is watched.
pub(crate) fn watching(label: &str) -> bool {
    watched().contains_key(label)
}

/// The name `label` is watched under.
pub(crate) fn name_of(label: &str) -> Option<String> {
    watched().get(label).map(|w| w.name.clone())
}

/// One event of `label`'s, a line to its opener while its budget lasts.
pub(crate) fn say(app: &AppHandle, label: &str, level: &str, event: &str, url: &str, status: u32, message: &str) {
    let (opener, line) = {
        let mut w = watched();
        let Some(watch) = w.get_mut(label) else { return };
        if !watch.budget.take() {
            return;
        }
        (watch.opener.clone(), wl::line(&watch.name, level, event, url, status, message))
    };
    let _ = app.emit_to(tauri::EventTarget::webview_window(opener), LOG_EVENT, serde_json::json!({ "label": label, "level": level, "line": line }));
}

/// `label` is gone: no longer watched, and what it lost said once.
pub(crate) fn end(app: &AppHandle, label: &str) {
    let Some(watch) = watched().remove(label) else { return };
    if let Some(line) = watch.budget.end_line(&watch.name) {
        let _ = app.emit_to(tauri::EventTarget::webview_window(watch.opener), LOG_EVENT, serde_json::json!({ "label": label, "level": "warning", "line": line }));
    }
}

/// The engine's hooks on an app's webview, when it is watched.
#[cfg(desktop)]
pub(crate) fn watch(app: &AppHandle, webview: &tauri::Webview, kind: Kind) {
    if !watching(webview.label()) {
        return;
    }
    #[cfg(all(unix, not(target_os = "macos"), not(target_os = "android")))]
    webkit::watch(app, webview, kind);
    #[cfg(windows)]
    webview2::watch(app, webview, kind);
    #[cfg(target_os = "macos")]
    let _ = (app, kind);
}

/// A console call's words from the DevTools protocol's `Runtime.consoleAPICalled`
/// parameters: `(level, url, text)`.
#[cfg_attr(not(windows), allow(dead_code))]
pub(crate) fn console_call(params: &serde_json::Value) -> (&'static str, String, String) {
    let level = wl::console_level(params["type"].as_str().unwrap_or("log"));
    let text = params["args"]
        .as_array()
        .map(|args| args.iter().map(remote_object).collect::<Vec<_>>().join(" "))
        .unwrap_or_default();
    let url = params["stackTrace"]["callFrames"][0]["url"].as_str().unwrap_or("").to_owned();
    (level, url, text)
}

/// A `Runtime.RemoteObject` as words: a string's or a number's value, else its description, else its type.
fn remote_object(o: &serde_json::Value) -> String {
    match &o["value"] {
        serde_json::Value::String(s) => s.clone(),
        serde_json::Value::Null => o["unserializableValue"]
            .as_str()
            .or_else(|| o["description"].as_str())
            .map(str::to_owned)
            .unwrap_or_else(|| o["type"].as_str().unwrap_or("?").to_owned()),
        v => v.to_string(),
    }
}

/// `Runtime.exceptionThrown`'s parameters: `(url, text)`.
#[cfg_attr(not(windows), allow(dead_code))]
pub(crate) fn exception(params: &serde_json::Value) -> (String, String) {
    let d = &params["exceptionDetails"];
    let text = d["exception"]["description"].as_str().or_else(|| d["text"].as_str()).unwrap_or("exception").to_owned();
    (d["url"].as_str().unwrap_or("").to_owned(), text)
}

/// `Log.entryAdded`'s parameters: `(level, url, text)`; a network
/// entry's level is never below a warning (a refused frame is one).
#[cfg_attr(not(windows), allow(dead_code))]
pub(crate) fn log_entry(params: &serde_json::Value) -> (&'static str, String, String) {
    let e = &params["entry"];
    let level = wl::console_level(e["level"].as_str().unwrap_or("info"));
    let source = e["source"].as_str().unwrap_or("other");
    let text = format!("{source}: {}", e["text"].as_str().unwrap_or(""));
    (level, e["url"].as_str().unwrap_or("").to_owned(), text)
}

#[cfg(all(unix, not(target_os = "macos"), not(target_os = "android")))]
mod webkit {
    use std::rc::Rc;

    use tauri::AppHandle;

    use crate::apphost_logic::Kind;
    use crate::webapp_log as wl;

    type Say = Rc<dyn Fn(&str, &str, &str, u32, &str)>;

    pub(super) fn watch(app: &AppHandle, webview: &tauri::Webview, _kind: Kind) {
        let (app, label) = (app.clone(), webview.label().to_owned());
        let done = webview.with_webview(move |wv| {
            use webkit2gtk::{LoadEvent, URIResponseExt, WebResourceExt, WebViewExt};
            let say: Say = Rc::new(move |level, event, url, status, message| super::say(&app, &label, level, event, url, status, message));
            let view = wv.inner();
            let s = say.clone();
            view.connect_load_changed(move |v, ev| {
                let what = match ev {
                    LoadEvent::Started => "started",
                    LoadEvent::Finished => "finished",
                    _ => return,
                };
                s("info", "nav", v.uri().as_deref().unwrap_or(""), 0, what);
            });
            let s = say.clone();
            view.connect_load_failed(move |_, _, uri, err| {
                s("error", "nav", uri, 0, err.message());
                false
            });
            let s = say.clone();
            view.connect_load_failed_with_tls_errors(move |_, uri, _, flags| {
                s("error", "tls", uri, 0, &format!("{flags:?}"));
                false
            });
            view.connect_resource_load_started(move |_, resource, _| {
                let s = say.clone();
                resource.connect_finished(move |r| {
                    let Some(resp) = r.response() else { return };
                    let status = resp.status_code();
                    // A failure (no status) was said by `failed`, which comes first.
                    if status == 0 {
                        return;
                    }
                    let document = wl::is_document(resp.mime_type().as_deref().unwrap_or(""));
                    if !wl::worth_a_line(status, document) {
                        return;
                    }
                    let headers = resp.http_headers();
                    let one = |name: &str| headers.as_ref().and_then(|h| h.one(name)).map(|v| v.to_string());
                    let blockers = if document { wl::frame_blockers(one("X-Frame-Options").as_deref(), one("Content-Security-Policy").as_deref()) } else { String::new() };
                    let url = r.uri().map(|u| u.to_string()).unwrap_or_default();
                    s(wl::response_level(status, &blockers), if document { "document" } else { "http" }, &url, status, &blockers);
                });
                let s = say.clone();
                resource.connect_failed(move |r, err| s("error", "net", r.uri().as_deref().unwrap_or(""), 0, err.message()));
                let s = say.clone();
                resource.connect_failed_with_tls_errors(move |r, _, flags| s("error", "tls", r.uri().as_deref().unwrap_or(""), 0, &format!("{flags:?}")));
            });
        });
        if let Err(err) = done {
            eprintln!("anotherim: an app's log is not watched, the webview was not reached: {err}");
        }
    }
}

#[cfg(windows)]
mod webview2 {
    use std::cell::RefCell;
    use std::collections::HashMap;
    use std::rc::Rc;

    use tauri::AppHandle;
    use webview2_com::Microsoft::Web::WebView2::Win32::*;
    use webview2_com::{
        CallDevToolsProtocolMethodCompletedHandler, DevToolsProtocolEventReceivedEventHandler, NavigationCompletedEventHandler, NavigationStartingEventHandler,
        WebResourceResponseReceivedEventHandler, take_pwstr,
    };
    use windows::core::{HSTRING, Interface, PWSTR};

    use crate::apphost_logic::Kind;
    use crate::webapp_log as wl;

    type Say = Rc<dyn Fn(&str, &str, &str, u32, &str)>;

    pub(super) fn watch(app: &AppHandle, webview: &tauri::Webview, kind: Kind) {
        let (app, label) = (app.clone(), webview.label().to_owned());
        let done = webview.with_webview(move |wv| {
            let say: Say = {
                let label = label.clone();
                Rc::new(move |level, event, url, status, message| super::say(&app, &label, level, event, url, status, message))
            };
            // SAFETY: wry's own controller for this webview, on the thread
            // that made it, where with_webview runs the closure.
            let core = match unsafe { wv.controller().CoreWebView2() } {
                Ok(c) => c,
                Err(err) => {
                    eprintln!("anotherim: {label}: an app's log is not watched: {err}");
                    return;
                }
            };
            if let Err(err) = navigation(&core, &say) {
                eprintln!("anotherim: {label}: an app's navigations are not watched: {err}");
            }
            if let Err(err) = responses(&core, &say) {
                eprintln!("anotherim: {label}: an app's responses are not watched: {err}");
            }
            // An xdc app's console is webxdc.js's (it is ours to script).
            if kind == Kind::Web {
                if let Err(err) = console(&core, &say) {
                    eprintln!("anotherim: {label}: an app's console is not watched: {err}");
                }
            }
        });
        if let Err(err) = done {
            eprintln!("anotherim: an app's log is not watched, the webview was not reached: {err}");
        }
    }

    /// The top frame's (the chrome's) and every frame's navigations: started
    /// with their address, completed with success or WebView2's error and
    /// the HTTP status.
    fn navigation(core: &ICoreWebView2, say: &Say) -> windows::core::Result<()> {
        let uris: Rc<RefCell<HashMap<u64, String>>> = Rc::default();
        let mut token = 0i64;
        for frame in [false, true] {
            let event = if frame { "frame-nav" } else { "nav" };
            let (s, u) = (say.clone(), uris.clone());
            let starting = NavigationStartingEventHandler::create(Box::new(move |_, args| {
                let Some(a) = args else { return Ok(()) };
                let mut uri = PWSTR::null();
                let mut id = 0u64;
                // SAFETY: the event's own arguments, during the event.
                unsafe {
                    a.Uri(&mut uri)?;
                    a.NavigationId(&mut id)?;
                }
                let uri = take_pwstr(uri);
                s("info", event, &uri, 0, "started");
                let mut map = u.borrow_mut();
                if map.len() > 64 {
                    map.clear();
                }
                map.insert(id, uri);
                Ok(())
            }));
            let (s, u) = (say.clone(), uris.clone());
            let completed = NavigationCompletedEventHandler::create(Box::new(move |_, args| {
                let Some(a) = args else { return Ok(()) };
                let (mut ok, mut status, mut id, mut http) = (windows::core::BOOL(0), COREWEBVIEW2_WEB_ERROR_STATUS(0), 0u64, 0i32);
                // SAFETY: as above; HttpStatusCode is WebView2 1.0.1418's (Args2), asked for.
                unsafe {
                    a.IsSuccess(&mut ok)?;
                    a.WebErrorStatus(&mut status)?;
                    a.NavigationId(&mut id)?;
                    if let Ok(a2) = a.cast::<ICoreWebView2NavigationCompletedEventArgs2>() {
                        let _ = a2.HttpStatusCode(&mut http);
                    }
                }
                let uri = u.borrow_mut().remove(&id).unwrap_or_default();
                let http = u32::try_from(http).unwrap_or(0);
                if ok.as_bool() {
                    s("info", event, &uri, http, "completed");
                } else {
                    s("error", event, &uri, http, &format!("failed: {}", wl::web_error_name(status.0)));
                }
                Ok(())
            }));
            // SAFETY: handlers of ours, registered on the webview's thread.
            unsafe {
                if frame {
                    core.add_FrameNavigationStarting(&starting, &mut token)?;
                    core.add_FrameNavigationCompleted(&completed, &mut token)?;
                } else {
                    core.add_NavigationStarting(&starting, &mut token)?;
                    core.add_NavigationCompleted(&completed, &mut token)?;
                }
            }
        }
        Ok(())
    }

    /// A response header's value, None when it has none.
    unsafe fn header(headers: &ICoreWebView2HttpResponseHeaders, name: &str) -> Option<String> {
        let mut v = PWSTR::null();
        // SAFETY: the caller's live headers; a missing header is an error here.
        unsafe { headers.GetHeader(&HSTRING::from(name), &mut v).ok()? };
        Some(take_pwstr(v))
    }

    /// Every response: a document's status and its framing headers, any failure.
    fn responses(core: &ICoreWebView2, say: &Say) -> windows::core::Result<()> {
        let core2 = core.cast::<ICoreWebView2_2>()?;
        let s = say.clone();
        let handler = WebResourceResponseReceivedEventHandler::create(Box::new(move |_, args| {
            let Some(a) = args else { return Ok(()) };
            let mut uri = PWSTR::null();
            let mut status = 0i32;
            // SAFETY: the event's own arguments, during the event.
            let (uri, headers) = unsafe {
                a.Request()?.Uri(&mut uri)?;
                let response = a.Response()?;
                response.StatusCode(&mut status)?;
                (take_pwstr(uri), response.Headers()?)
            };
            let status = u32::try_from(status).unwrap_or(0);
            // SAFETY: the headers just read.
            let (mime, xfo, csp) = unsafe { (header(&headers, "Content-Type"), header(&headers, "X-Frame-Options"), header(&headers, "Content-Security-Policy")) };
            let document = wl::is_document(mime.as_deref().unwrap_or(""));
            if !wl::worth_a_line(status, document) {
                return Ok(());
            }
            let blockers = if document { wl::frame_blockers(xfo.as_deref(), csp.as_deref()) } else { String::new() };
            s(wl::response_level(status, &blockers), if document { "document" } else { "http" }, &uri, status, &blockers);
            Ok(())
        }));
        let mut token = 0i64;
        // SAFETY: a handler of ours, registered on the webview's thread.
        unsafe { core2.add_WebResourceResponseReceived(&handler, &mut token) }
    }

    /// A DevTools protocol method called, its answer ignored (`session` "" for the top page).
    fn call(core: &ICoreWebView2, session: &str, method: &str, params: &str) {
        let done = CallDevToolsProtocolMethodCompletedHandler::create(Box::new(|_, _| Ok(())));
        // SAFETY: the webview's own core, on its thread; ForSession is WebView2 1.0.1072's (_11), asked for.
        let r = unsafe {
            if session.is_empty() {
                core.CallDevToolsProtocolMethod(&HSTRING::from(method), &HSTRING::from(params), &done)
            } else {
                core.cast::<ICoreWebView2_11>().and_then(|c| c.CallDevToolsProtocolMethodForSession(&HSTRING::from(session), &HSTRING::from(method), &HSTRING::from(params), &done))
            }
        };
        if let Err(err) = r {
            eprintln!("anotherim: an app's console: {method} refused: {err}");
        }
    }

    /// An event of the DevTools protocol heard, its parameters parsed.
    fn on(core: &ICoreWebView2, event: &str, mut f: impl FnMut(serde_json::Value, String) + 'static) -> windows::core::Result<()> {
        // SAFETY: the webview's own core, on its thread.
        let receiver = unsafe { core.GetDevToolsProtocolEventReceiver(&HSTRING::from(event))? };
        let handler = DevToolsProtocolEventReceivedEventHandler::create(Box::new(move |_, args| {
            let Some(a) = args else { return Ok(()) };
            let mut json = PWSTR::null();
            // SAFETY: the event's own arguments, during the event; SessionId is Args2's, asked for.
            let session = unsafe {
                a.ParameterObjectAsJson(&mut json)?;
                a.cast::<ICoreWebView2DevToolsProtocolEventReceivedEventArgs2>().ok().and_then(|a2| {
                    let mut s = PWSTR::null();
                    a2.SessionId(&mut s).ok()?;
                    Some(take_pwstr(s))
                })
            };
            if let Ok(v) = serde_json::from_str(&take_pwstr(json)) {
                f(v, session.unwrap_or_default());
            }
            Ok(())
        }));
        let mut token = 0i64;
        // SAFETY: a handler of ours, registered on the webview's thread.
        unsafe { receiver.add_DevToolsProtocolEventReceived(&handler, &mut token) }
    }

    /// The console of the chrome and of the app's frame (a target of its
    /// own, attached to by `Target.setAutoAttach` and enabled in its
    /// session), DevTools never opened.
    fn console(core: &ICoreWebView2, say: &Say) -> windows::core::Result<()> {
        let s = say.clone();
        on(core, "Runtime.consoleAPICalled", move |p, _| {
            let (level, url, text) = super::console_call(&p);
            s(level, "console", &url, 0, &text);
        })?;
        let s = say.clone();
        on(core, "Runtime.exceptionThrown", move |p, _| {
            let (url, text) = super::exception(&p);
            s("error", "exception", &url, 0, &text);
        })?;
        let s = say.clone();
        on(core, "Log.entryAdded", move |p, _| {
            let (level, url, text) = super::log_entry(&p);
            s(level, "log", &url, 0, &text);
        })?;
        let c = core.clone();
        on(core, "Target.attachedToTarget", move |p, _| {
            if let Some(session) = p["sessionId"].as_str() {
                call(&c, session, "Runtime.enable", "{}");
                call(&c, session, "Log.enable", "{}");
                call(&c, session, "Runtime.runIfWaitingForDebugger", "{}");
            }
        })?;
        call(core, "", "Runtime.enable", "{}");
        call(core, "", "Log.enable", "{}");
        call(core, "", "Target.setAutoAttach", r#"{"autoAttach":true,"waitForDebuggerOnStart":false,"flatten":true}"#);
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn devtools_events_read_as_words() {
        let p = serde_json::json!({
            "type": "warning",
            "args": [{"type": "string", "value": "failed"}, {"type": "number", "value": 3}, {"type": "object", "description": "Error: x"}, {"type": "undefined"}],
            "stackTrace": {"callFrames": [{"url": "https://w.example/app.js?v=1"}]}
        });
        assert_eq!(console_call(&p), ("warning", "https://w.example/app.js?v=1".to_owned(), "failed 3 Error: x undefined".to_owned()));
        let e = serde_json::json!({"exceptionDetails": {"text": "Uncaught", "url": "https://w.example/a.js", "exception": {"description": "TypeError: y"}}});
        assert_eq!(exception(&e), ("https://w.example/a.js".to_owned(), "TypeError: y".to_owned()));
        let l = serde_json::json!({"entry": {"source": "network", "level": "error", "text": "Refused to display in a frame", "url": "https://w.example/"}});
        assert_eq!(log_entry(&l), ("error", "https://w.example/".to_owned(), "network: Refused to display in a frame".to_owned()));
    }
}
