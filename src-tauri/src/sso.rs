//! The shell's half of a state sign-in (the Estonian edition), behind
//! `loopbackHost` in ui/src/state/sso.ts. The page does the protocol -- PKCE,
//! `state`, the authorize URL, reading the broker's answer -- and asks this
//! process for the three things a page cannot do:
//!
//! - `sso_listen {state}` binds 127.0.0.1 on a port of the system's choosing
//!   and answers its `redirect_uri`; `sso_wait` resolves with the URL the
//!   browser came back to, and `sso_cancel` gives the port back. The broker
//!   takes `http://127.0.0.1:<port>/callback` exactly, any port (RFC 8252
//!   §7.3, another-xmpp-server `util::redirect_uri_allowed`), which is what
//!   another-im-desktop's `SsoLogin::openLoopback` registers too;
//! - `sso_open {url}` opens the system browser, since the sign-in page is
//!   GovSSO's and belongs in a real browser, not in this window;
//! - `sso_token {url, body}` does the `POST /v1/token`. From the page it would
//!   be a cross-origin request from `tauri://localhost`, and the broker sends
//!   no CORS headers (it has no reason to: its app clients are native). Only
//!   to `<broker>/v1/token` of the broker `sso_listen` was told of, once per
//!   listen, and only over https or to this machine (`loopback::token_url`;
//!   review 2026-09-29, L8), so it is not a general POST without CORS.
//!   Answered as `{status, text}` either way, so the page reads the broker's
//!   `error_description` itself rather than this saying "HTTP 400".

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use crate::loopback::Loopback;
use tauri::State;
use tokio::sync::oneshot;

/// The broker keeps a sign-in's session for 600 s (another-xmpp-server `App::session_lifetime_secs`);
/// a port held longer than that is waiting for a redirect that cannot come.
const WAIT: Duration = Duration::from_secs(600);

/// `SsoLogin::exchange` gives the broker 30 s.
const TOKEN_TIMEOUT: Duration = Duration::from_secs(30);

struct Pending {
    cancel: Arc<AtomicBool>,
    back: Option<oneshot::Receiver<Option<String>>>,
}

/// The one sign-in this window may have in flight, and the token address of
/// its broker: kept apart, since the page gives the port back
/// (`sso_cancel`) before it trades the code.
#[derive(Default)]
pub struct Sso(Mutex<Option<Pending>>, Mutex<Option<String>>);

impl Sso {
    fn stop(&self) {
        if let Some(p) = self.0.lock().ok().and_then(|mut g| g.take()) {
            p.cancel.store(true, Ordering::Relaxed);
        }
    }
}

#[tauri::command]
pub fn sso_listen(state: String, broker: String, sso: State<'_, Sso>) -> Result<String, String> {
    sso.stop();
    let token = crate::loopback::token_url(&broker).ok_or("the broker is not an https address")?;
    *sso.1.lock().map_err(|_| "lock poisoned")? = Some(token);
    let lb = Loopback::bind().map_err(|e| format!("no local port: {e}"))?;
    let uri = lb.redirect_uri();
    let cancel = Arc::new(AtomicBool::new(false));
    let (tx, rx) = oneshot::channel();
    let flag = cancel.clone();
    std::thread::Builder::new()
        .name("sso-loopback".into())
        .spawn(move || {
            let _ = tx.send(lb.serve(&state, &flag, Instant::now() + WAIT));
        })
        .map_err(|e| format!("no thread for the loopback: {e}"))?;
    *sso.0.lock().map_err(|_| "lock poisoned")? = Some(Pending { cancel, back: Some(rx) });
    Ok(uri)
}

#[tauri::command]
pub async fn sso_wait(sso: State<'_, Sso>) -> Result<String, String> {
    let rx = sso
        .0
        .lock()
        .map_err(|_| "lock poisoned")?
        .as_mut()
        .and_then(|p| p.back.take())
        .ok_or("no sign-in is waiting")?;
    match rx.await {
        Ok(Some(url)) => Ok(url),
        Ok(None) => Err("The sign-in took too long, or was cancelled. Start it again.".into()),
        Err(_) => Err("cancelled".into()),
    }
}

#[tauri::command]
pub fn sso_cancel(sso: State<'_, Sso>) {
    sso.stop();
}

/// Open `url` in the system browser, with the platform's own opener: no
/// crate, no plugin and no permission for the page to open anything else.
#[tauri::command]
pub fn sso_open(url: String) -> Result<(), String> {
    if !(url.starts_with("https://") || url.starts_with("http://")) {
        return Err("only http and https".into());
    }
    let mut cmd = opener(&url);
    let mut child = cmd.spawn().map_err(|e| format!("could not open the browser: {e}"))?;
    // Reaped on a thread of its own: xdg-open may wait for the browser.
    std::thread::spawn(move || {
        let _ = child.wait();
    });
    Ok(())
}

#[cfg(target_os = "macos")]
fn opener(url: &str) -> std::process::Command {
    let mut c = std::process::Command::new("open");
    c.arg(url);
    c
}

#[cfg(target_os = "windows")]
fn opener(url: &str) -> std::process::Command {
    // Not `cmd /c start`, which reads `&` in a query as a command separator.
    let mut c = std::process::Command::new("rundll32");
    c.args(["url.dll,FileProtocolHandler", url]);
    c
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
fn opener(url: &str) -> std::process::Command {
    let mut c = std::process::Command::new("xdg-open");
    c.arg(url);
    c
}

#[tauri::command]
pub async fn sso_token(url: String, body: String, sso: State<'_, Sso>) -> Result<serde_json::Value, String> {
    let token = sso.1.lock().map_err(|_| "lock poisoned")?.take();
    if token.as_deref() != Some(url.as_str()) {
        return Err("not the token address of the sign-in under way".into());
    }
    let resp = crate::http::client()?
        .post(&url)
        .header(reqwest::header::CONTENT_TYPE, "application/json")
        .timeout(TOKEN_TIMEOUT)
        .body(body)
        .send()
        .await
        .map_err(|e| crate::http::describe(&e))?;
    let status = resp.status().as_u16();
    let text = resp.text().await.map_err(|e| crate::http::describe(&e))?;
    Ok(serde_json::json!({ "status": status, "text": text }))
}
