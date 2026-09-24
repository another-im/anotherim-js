//! HTTP for the page, done here: `http_request` and `http_cancel`, behind
//! ui/src/protocol/http.ts when it runs in this window.
//!
//! The page does XEP-0363 itself (a PUT to the slot, a GET of an attachment),
//! and in a browser that is right. In this window it is a cross-origin
//! request from `tauri://localhost`, which only works where the upload server
//! sends CORS headers for an origin no server has heard of -- WKWebView on
//! macOS enforces that most strictly, and that is where files did not work.
//! From this process there is no origin and no CORS: the request is an HTTP
//! client's, like the Qt client's through libcurl.
//!
//! The body travels as raw IPC bytes, the rest as IPC headers (`x-method`,
//! `x-url`, `x-id`, `x-headers` as JSON, and optionally `x-max-bytes` and
//! `x-timeout-ms`). Progress goes out as `http://progress` events keyed by
//! the id; the response body comes back as raw bytes.
//!
//! This is not a general HTTP client for the page, and refuses to be one:
//! only GET and PUT, only `https://`, only the request headers XEP-0363 lets
//! a slot demand, no redirect off https, and a response is read into memory
//! only up to a limit the page names. The remote end of every request here
//! is a host that a *message* chose, so what it declares about itself --
//! a Content-Length above all -- is a claim, not a size to allocate.

use std::collections::HashMap;
use std::sync::Mutex;
use std::time::Duration;

use futures_util::StreamExt;
use tauri::ipc::{InvokeBody, Request, Response};
use tauri::{AppHandle, Emitter, State};
use tokio::sync::oneshot;

const PROGRESS_EVENT: &str = "http://progress";
/// A progress event per this many bytes at most; enough for a bar.
const PROGRESS_STEP: u64 = 64 * 1024;
/// How much of a response is buffered when the page names no limit. The
/// body is held whole, here and then again in the page, so this is a
/// memory budget rather than a file-size policy; the page's own cap for
/// automatic fetches is far below it.
const DEFAULT_MAX_BYTES: u64 = 256 * 1024 * 1024;
/// The most a page may ask for. Above this the buffering design itself is
/// the wrong tool, whatever the reader tapped.
const HARD_MAX_BYTES: u64 = 1024 * 1024 * 1024;
/// A request's whole life -- connect, headers, body -- when the page names
/// no timeout. The page cancels on its own timer; this is the backstop for
/// the case where that message never arrives.
const DEFAULT_TIMEOUT: Duration = Duration::from_secs(120);
const HARD_TIMEOUT: Duration = Duration::from_secs(30 * 60);
/// The request headers a XEP-0363 slot may name for its PUT, plus the type
/// of what goes up. `Host`, `Content-Length` and the rest stay ours.
const ALLOWED_HEADERS: [&str; 4] = ["authorization", "cookie", "expires", "content-type"];

#[derive(Default)]
pub struct Transfers {
    cancel: Mutex<HashMap<String, oneshot::Sender<()>>>,
}

pub(crate) fn client() -> Result<reqwest::Client, String> {
    static CLIENT: std::sync::OnceLock<Result<reqwest::Client, String>> = std::sync::OnceLock::new();
    CLIENT
        .get_or_init(|| {
            let builder = reqwest::Client::builder();
            // reqwest's root store is the platform's through
            // rustls-platform-verifier, which on Android wants a JNI hand-off
            // of the application context that this shell has no place to
            // make; Mozilla's roots, compiled in, stand in for it there. The
            // session's own TLS is the backend's affair and untouched by this.
            #[cfg(target_os = "android")]
            let builder = {
                let mut roots = rustls::RootCertStore::empty();
                roots.extend(webpki_roots::TLS_SERVER_ROOTS.iter().cloned());
                let config = rustls::ClientConfig::builder().with_root_certificates(roots).with_no_client_auth();
                builder.use_preconfigured_tls(config)
            };
            builder
                .connect_timeout(Duration::from_secs(20))
                .user_agent(concat!("another.im/", env!("CARGO_PKG_VERSION")))
                // A slot or an attachment may move, but not off TLS: a
                // redirect to `http://` would send the upload's Authorization
                // or the attachment's bytes in the clear, and from this
                // process no browser mixed-content rule stands in the way.
                .redirect(reqwest::redirect::Policy::custom(|attempt| {
                    if attempt.previous().len() >= 10 {
                        attempt.error("too many redirects")
                    } else if attempt.url().scheme() != "https" {
                        attempt.error("redirected off https")
                    } else {
                        attempt.follow()
                    }
                }))
                .build()
                .map_err(|e| format!("no HTTP client: {e}"))
        })
        .clone()
}

/// Install rustls' ring provider, once, before the first request: reqwest
/// was built without one (`rustls-no-provider`).
pub fn init() {
    let _ = rustls::crypto::ring::default_provider().install_default();
}

fn header<'a>(req: &'a Request<'_>, name: &str) -> Result<&'a str, String> {
    req.headers()
        .get(name)
        .ok_or_else(|| format!("{name} missing"))?
        .to_str()
        .map_err(|_| format!("{name} is not text"))
}

/// An optional numeric header; absent, empty or `0` means "the default".
fn number(req: &Request<'_>, name: &str) -> Result<Option<u64>, String> {
    match req.headers().get(name) {
        None => Ok(None),
        Some(v) => {
            let text = v.to_str().map_err(|_| format!("{name} is not text"))?.trim();
            if text.is_empty() {
                return Ok(None);
            }
            let n: u64 = text.parse().map_err(|_| format!("{name} is not a number"))?;
            Ok((n > 0).then_some(n))
        }
    }
}

/// What the page asked for, checked against what the shell will do.
struct Limits {
    max_bytes: u64,
    timeout: Duration,
}

impl Limits {
    fn read(req: &Request<'_>) -> Result<Self, String> {
        Ok(Self {
            max_bytes: number(req, "x-max-bytes")?.unwrap_or(DEFAULT_MAX_BYTES).min(HARD_MAX_BYTES),
            timeout: number(req, "x-timeout-ms")?.map_or(DEFAULT_TIMEOUT, Duration::from_millis).min(HARD_TIMEOUT),
        })
    }
}

/// The one message the page maps to "too large"; keep its first word.
fn too_large(limit: u64) -> String {
    format!("too large: more than {limit} bytes")
}

#[tauri::command]
pub async fn http_request(app: AppHandle, request: Request<'_>, transfers: State<'_, Transfers>) -> Result<Response, String> {
    let method = header(&request, "x-method")?.to_owned();
    let url = header(&request, "x-url")?.to_owned();
    let id = header(&request, "x-id")?.to_owned();
    let headers: HashMap<String, String> = match request.headers().get("x-headers") {
        Some(v) => serde_json::from_str(v.to_str().unwrap_or("{}")).map_err(|e| format!("x-headers: {e}"))?,
        None => HashMap::new(),
    };
    let body = match request.body() {
        InvokeBody::Raw(bytes) => bytes.clone(),
        InvokeBody::Json(_) => Vec::new(),
    };
    let limits = Limits::read(&request)?;
    // XEP-0363 names https for both of a slot's urls, and an attachment url
    // is only ever one of those. Plain http from here would carry the bytes
    // -- and the reader's address -- in the clear with nothing to say so.
    if !url.starts_with("https://") {
        return Err("only https".into());
    }
    let method = match method.as_str() {
        "GET" => reqwest::Method::GET,
        "PUT" => reqwest::Method::PUT,
        _ => return Err("only GET and PUT".into()),
    };
    if let Some(name) = headers.keys().find(|k| !ALLOWED_HEADERS.contains(&k.to_ascii_lowercase().as_str())) {
        return Err(format!("header {name} not allowed"));
    }

    let (cancel_tx, cancel_rx) = oneshot::channel();
    transfers.cancel.lock().map_err(|_| "lock poisoned")?.insert(id.clone(), cancel_tx);
    let work = run(app, method, url, id.clone(), headers, body, limits);
    let out = tokio::select! {
        r = work => r,
        _ = cancel_rx => Err("cancelled".to_owned()),
    };
    if let Ok(mut map) = transfers.cancel.lock() {
        map.remove(&id);
    }
    out.map(Response::new)
}

#[tauri::command]
pub fn http_cancel(id: String, transfers: State<'_, Transfers>) {
    if let Some(tx) = transfers.cancel.lock().ok().and_then(|mut m| m.remove(&id)) {
        let _ = tx.send(());
    }
}

async fn run(
    app: AppHandle,
    method: reqwest::Method,
    url: String,
    id: String,
    headers: HashMap<String, String>,
    body: Vec<u8>,
    limits: Limits,
) -> Result<Vec<u8>, String> {
    let client = client()?;
    // The whole exchange, body included: a server that trickles bytes for
    // ever is otherwise a connection this process keeps open for ever.
    let mut req = client.request(method.clone(), &url).timeout(limits.timeout);
    for (k, v) in &headers {
        req = req.header(k, v);
    }
    if !body.is_empty() || method == reqwest::Method::PUT {
        // The upload's progress: the body goes out in pieces, each one
        // counted as the connection takes it.
        let total = body.len() as u64;
        let progress = Progress::new(app.clone(), id.clone(), total);
        let chunks: Vec<Vec<u8>> = body.chunks(PROGRESS_STEP as usize).map(<[u8]>::to_vec).collect();
        let stream = futures_util::stream::iter(chunks).map(move |c| {
            progress.add(c.len() as u64);
            Ok::<_, std::io::Error>(c)
        });
        req = req
            .header(reqwest::header::CONTENT_LENGTH, total)
            .body(reqwest::Body::wrap_stream(stream));
    }
    let resp = req.send().await.map_err(|e| describe(&e))?;
    let status = resp.status();
    if !status.is_success() {
        return Err(format!("HTTP {} {}", status.as_u16(), status.canonical_reason().unwrap_or("")).trim().to_owned());
    }
    let limit = limits.max_bytes;
    let total = resp.content_length().unwrap_or(0);
    // The header is the server's word. Refused when it is over the limit,
    // and never the size of an allocation beyond it: a `Content-Length` of
    // a few exabytes is otherwise an abort in the allocator before a single
    // byte has arrived, and the page's own cap only sees progress events.
    if total > limit {
        return Err(too_large(limit));
    }
    let progress = Progress::new(app, id, total);
    let mut out = Vec::with_capacity(total.min(limit) as usize);
    let mut stream = resp.bytes_stream();
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|e| describe(&e))?;
        // A body that outgrows its header, or a chunked one with no header
        // at all, stops here rather than at the end of memory.
        if out.len() as u64 + chunk.len() as u64 > limit {
            return Err(too_large(limit));
        }
        out.extend_from_slice(&chunk);
        progress.add(chunk.len() as u64);
    }
    progress.finish();
    Ok(out)
}

pub(crate) fn describe(e: &reqwest::Error) -> String {
    if e.is_timeout() {
        "no answer in time".into()
    } else if e.is_connect() {
        format!("could not connect: {e}")
    } else {
        e.to_string()
    }
}

/// Throttled `http://progress` events: `{id, loaded, total}`.
struct Progress {
    app: AppHandle,
    id: String,
    total: u64,
    loaded: std::sync::atomic::AtomicU64,
    last: std::sync::atomic::AtomicU64,
}

impl Progress {
    fn new(app: AppHandle, id: String, total: u64) -> std::sync::Arc<Self> {
        std::sync::Arc::new(Self {
            app,
            id,
            total,
            loaded: 0.into(),
            last: 0.into(),
        })
    }
}

trait ProgressExt {
    fn add(&self, n: u64);
    fn finish(&self);
}

impl ProgressExt for std::sync::Arc<Progress> {
    fn add(&self, n: u64) {
        use std::sync::atomic::Ordering::Relaxed;
        let loaded = self.loaded.fetch_add(n, Relaxed) + n;
        if loaded - self.last.load(Relaxed) >= PROGRESS_STEP || (self.total > 0 && loaded >= self.total) {
            self.last.store(loaded, Relaxed);
            let _ = self
                .app
                .emit(PROGRESS_EVENT, serde_json::json!({ "id": self.id, "loaded": loaded, "total": self.total }));
        }
    }

    fn finish(&self) {
        use std::sync::atomic::Ordering::Relaxed;
        let loaded = self.loaded.load(Relaxed);
        let _ = self
            .app
            .emit(PROGRESS_EVENT, serde_json::json!({ "id": self.id, "loaded": loaded, "total": self.total.max(loaded) }));
    }
}
