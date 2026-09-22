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
//! `x-url`, `x-id`, `x-headers` as JSON). Progress goes out as
//! `http://progress` events keyed by the id; the response body comes back as
//! raw bytes.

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

#[derive(Default)]
pub struct Transfers {
    cancel: Mutex<HashMap<String, oneshot::Sender<()>>>,
}

pub(crate) fn client() -> Result<reqwest::Client, String> {
    static CLIENT: std::sync::OnceLock<Result<reqwest::Client, String>> = std::sync::OnceLock::new();
    CLIENT
        .get_or_init(|| {
            reqwest::Client::builder()
                .connect_timeout(Duration::from_secs(20))
                .user_agent(concat!("another.im/", env!("CARGO_PKG_VERSION")))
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
    if !(url.starts_with("https://") || url.starts_with("http://")) {
        return Err("only http and https".into());
    }

    let (cancel_tx, cancel_rx) = oneshot::channel();
    transfers.cancel.lock().map_err(|_| "lock poisoned")?.insert(id.clone(), cancel_tx);
    let work = run(app, method, url, id.clone(), headers, body);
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
    method: String,
    url: String,
    id: String,
    headers: HashMap<String, String>,
    body: Vec<u8>,
) -> Result<Vec<u8>, String> {
    let client = client()?;
    let method = reqwest::Method::from_bytes(method.as_bytes()).map_err(|_| "bad method")?;
    let mut req = client.request(method.clone(), &url);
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
    let total = resp.content_length().unwrap_or(0);
    let progress = Progress::new(app, id, total);
    let mut out = Vec::with_capacity(total as usize);
    let mut stream = resp.bytes_stream();
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|e| describe(&e))?;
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
