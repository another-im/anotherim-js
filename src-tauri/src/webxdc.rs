//! WebXDC apps (XEP-0491, WEBXDC.md §4) in this window: the `webxdc:` scheme
//! their frames load from.
//!
//! The page unpacks the `.xdc` (it has the bytes; `ui/src/protocol/webxdc.ts`)
//! and hands the files over with `webxdc_mount`; the frame then loads
//! `webxdc://localhost/<id>/index.html`, an origin of its own beside
//! `tauri://localhost`, so the app can reach neither this page's storage nor
//! its IPC. Every response carries the policy that keeps the app inside:
//! everything from 'self', connections to nothing, no frames, no forms. The
//! API the app talks to its host with (`webxdc.js`, over postMessage) is one
//! of the files the page hands over, so the two halves are one source.
//!
//! The browser build has no scheme to register and bundles the app into one
//! document instead; this is the desktop's fuller answer, files as they are.
//!
//! Unverified against a running window when written: the container builds
//! the crate, and the browser path is what the WebKit smoke exercises.

use std::borrow::Cow;
use std::collections::HashMap;
use std::sync::Mutex;

use tauri::http::{Request as HttpRequest, Response as HttpResponse, header};
use tauri::ipc::{InvokeBody, Request};
use tauri::{AppHandle, Manager, State};

/// The apps up right now: id -> (file name -> bytes).
#[derive(Default)]
pub struct Apps(pub Mutex<HashMap<String, HashMap<String, Vec<u8>>>>);

const CSP: &str = "default-src 'self'; \
    script-src 'self' 'unsafe-inline' 'unsafe-eval' 'wasm-unsafe-eval'; \
    style-src 'self' 'unsafe-inline'; \
    img-src 'self' data: blob:; media-src 'self' data: blob:; \
    font-src 'self' data:; connect-src 'none'; \
    frame-src 'none'; object-src 'none'; form-action 'none'; base-uri 'none'";

fn header<'a>(req: &'a Request<'_>, name: &str) -> Result<&'a str, String> {
    req.headers()
        .get(name)
        .ok_or_else(|| format!("{name} missing"))?
        .to_str()
        .map_err(|_| format!("{name} is not text"))
}

/// `encodeURIComponent`'s inverse, enough for the JSON list of names.
fn percent_decode(s: &str) -> String {
    let bytes = s.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let Ok(v) = u8::from_str_radix(&s[i + 1..i + 3], 16) {
                out.push(v);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// A file name as the archive spells it, or None for one that would leave it.
fn clean(name: &str) -> Option<String> {
    let mut out = Vec::new();
    let unified = name.replace('\\', "/");
    for p in unified.split('/') {
        match p {
            "" | "." => {}
            ".." => return None,
            p => out.push(p),
        }
    }
    if out.is_empty() { None } else { Some(out.join("/")) }
}

/// Where the frame loads the app from. The scheme's host form is the
/// platform's: `webxdc://localhost/…` where WebKit and WKWebView register
/// schemes, `http://webxdc.localhost/…` on Windows and Android.
fn url_for(id: &str) -> String {
    #[cfg(any(windows, target_os = "android"))]
    {
        format!("http://webxdc.localhost/{id}/index.html")
    }
    #[cfg(not(any(windows, target_os = "android")))]
    {
        format!("webxdc://localhost/{id}/index.html")
    }
}

/// Put an app up: `x-id` names it, `x-names` (percent-encoded JSON) and
/// `x-sizes` (JSON) describe the files laid end to end in the body. The url
/// the frame loads.
#[tauri::command]
pub fn webxdc_mount(request: Request<'_>, apps: State<'_, Apps>) -> Result<String, String> {
    let id = header(&request, "x-id")?.to_owned();
    if id.is_empty() || !id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-') {
        return Err("bad app id".into());
    }
    let names: Vec<String> =
        serde_json::from_str(&percent_decode(header(&request, "x-names")?)).map_err(|e| format!("x-names: {e}"))?;
    let sizes: Vec<usize> = serde_json::from_str(header(&request, "x-sizes")?).map_err(|e| format!("x-sizes: {e}"))?;
    if names.len() != sizes.len() {
        return Err("x-names and x-sizes disagree".into());
    }
    let body = match request.body() {
        InvokeBody::Raw(bytes) => bytes.as_slice(),
        InvokeBody::Json(_) => return Err("the files travel as raw bytes".into()),
    };
    if sizes.iter().sum::<usize>() != body.len() {
        return Err("x-sizes do not add up to the body".into());
    }
    let mut files = HashMap::new();
    let mut at = 0;
    for (name, size) in names.iter().zip(sizes) {
        let Some(name) = clean(name) else {
            return Err(format!("{name}: leaves the app"));
        };
        files.insert(name, body[at..at + size].to_vec());
        at += size;
    }
    if !files.contains_key("index.html") {
        return Err("the app has no index.html".into());
    }
    apps.0.lock().map_err(|_| "apps lock poisoned".to_owned())?.insert(id.clone(), files);
    Ok(url_for(&id))
}

#[tauri::command]
pub fn webxdc_unmount(id: String, apps: State<'_, Apps>) -> Result<(), String> {
    apps.0.lock().map_err(|_| "apps lock poisoned".to_owned())?.remove(&id);
    Ok(())
}

fn mime_of(name: &str) -> &'static str {
    match name.rsplit('.').next().map(|e| e.to_ascii_lowercase()).as_deref() {
        Some("html") | Some("htm") => "text/html; charset=utf-8",
        Some("js") | Some("mjs") => "text/javascript; charset=utf-8",
        Some("css") => "text/css; charset=utf-8",
        Some("json") | Some("map") => "application/json",
        Some("wasm") => "application/wasm",
        Some("svg") => "image/svg+xml",
        Some("png") => "image/png",
        Some("jpg") | Some("jpeg") => "image/jpeg",
        Some("gif") => "image/gif",
        Some("webp") => "image/webp",
        Some("ico") => "image/x-icon",
        Some("mp3") => "audio/mpeg",
        Some("ogg") | Some("oga") | Some("opus") => "audio/ogg",
        Some("wav") => "audio/wav",
        Some("mp4") => "video/mp4",
        Some("webm") => "video/webm",
        Some("woff") => "font/woff",
        Some("woff2") => "font/woff2",
        Some("ttf") => "font/ttf",
        Some("otf") => "font/otf",
        Some("txt") => "text/plain; charset=utf-8",
        Some("xml") => "application/xml",
        _ => "application/octet-stream",
    }
}

fn reply(status: u16, mime: &str, body: Vec<u8>) -> HttpResponse<Cow<'static, [u8]>> {
    HttpResponse::builder()
        .status(status)
        .header(header::CONTENT_TYPE, mime)
        .header(header::CACHE_CONTROL, "no-store")
        .header(header::X_CONTENT_TYPE_OPTIONS, "nosniff")
        .header(header::CONTENT_SECURITY_POLICY, CSP)
        .body(Cow::Owned(body))
        .expect("a well-formed response")
}

/// The scheme handler: `/<id>/<file>` out of the app's files.
pub fn serve(app: &AppHandle, request: HttpRequest<Vec<u8>>) -> HttpResponse<Cow<'static, [u8]>> {
    let path = request.uri().path().trim_start_matches('/');
    let (id, rel) = match path.split_once('/') {
        Some((id, rest)) => (id, rest),
        None => (path, ""),
    };
    let rel = if rel.is_empty() { "index.html".to_owned() } else {
        match clean(rel) {
            Some(r) => r,
            None => return reply(404, "text/plain", b"not found".to_vec()),
        }
    };
    let apps = app.state::<Apps>();
    let guard = match apps.0.lock() {
        Ok(g) => g,
        Err(_) => return reply(500, "text/plain", b"apps lock poisoned".to_vec()),
    };
    match guard.get(id).and_then(|files| files.get(&rel)) {
        Some(bytes) => reply(200, mime_of(&rel), bytes.clone()),
        None => reply(404, "text/plain", b"not found".to_vec()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_stay_inside_the_app() {
        assert_eq!(clean("a/./b.js"), Some("a/b.js".into()));
        assert_eq!(clean("/index.html"), Some("index.html".into()));
        assert_eq!(clean("../x"), None);
        assert_eq!(clean(""), None);
    }

    #[test]
    fn percent_decoding_reads_what_the_page_encodes() {
        assert_eq!(percent_decode("%5B%22a%2Fb.js%22%5D"), "[\"a/b.js\"]");
        assert_eq!(percent_decode("plain"), "plain");
    }

    #[test]
    fn types_follow_the_extension() {
        assert_eq!(mime_of("index.html"), "text/html; charset=utf-8");
        assert_eq!(mime_of("app.mjs"), "text/javascript; charset=utf-8");
        assert_eq!(mime_of("x.bin"), "application/octet-stream");
    }
}
