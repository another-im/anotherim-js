//! The shell's half of a state sign-in (the Estonian edition), behind
//! `loopbackHost` in ui/src/state/sso.ts. The page does the protocol -- PKCE,
//! `state`, the authorize URL, reading the broker's answer -- and asks this
//! process for the two things a page cannot do:
//!
//! - `sso_listen {state}` binds 127.0.0.1 on a port of the system's choosing
//!   and answers its `redirect_uri`; `sso_wait` resolves with the URL the
//!   browser came back to, and `sso_cancel` gives the port back. The broker
//!   takes `http://127.0.0.1:<port>/callback` exactly, any port (RFC 8252
//!   §7.3, another-xmpp-server `util::redirect_uri_allowed`), which is what
//!   anotherim-desktop's `SsoLogin::openLoopback` registers too;
//! - `sso_open {url}` opens the system browser, since the sign-in page is
//!   GovSSO's and belongs in a real browser, not in this window.
//! - `sso_expect {state}` names the state after the port is bound: an OAuth
//!   sign-in (ui/src/state/oauth-signin.ts) listens with an empty one, since
//!   libtacky's `account oauth_begin` makes the state and wants the
//!   `redirect_uri` before it answers; until it is named nothing is ours.
//!
//! The `POST /v1/token` that follows is not the shell's: the page makes it
//! through the backend (`http request`, Tacky's client over rustls with the
//! installation's certificate answers, https or this machine only), as every
//! host does; the shell has no HTTP client of its own.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use crate::loopback::Loopback;
use tauri::State;
use tokio::sync::oneshot;

/// The broker keeps a sign-in's session for 600 s (another-xmpp-server `App::session_lifetime_secs`);
/// a port held longer than that is waiting for a redirect that cannot come.
const WAIT: Duration = Duration::from_secs(600);

struct Pending {
    cancel: Arc<AtomicBool>,
    state: Arc<Mutex<String>>,
    back: Option<oneshot::Receiver<Option<String>>>,
}

/// The one sign-in this window may have in flight.
#[derive(Default)]
pub struct Sso(Mutex<Option<Pending>>);

impl Sso {
    fn stop(&self) {
        if let Some(p) = self.0.lock().ok().and_then(|mut g| g.take()) {
            p.cancel.store(true, Ordering::Relaxed);
        }
    }
}

#[tauri::command]
pub fn sso_listen(state: String, sso: State<'_, Sso>) -> Result<String, String> {
    sso.stop();
    let lb = Loopback::bind().map_err(|e| format!("no local port: {e}"))?;
    let uri = lb.redirect_uri();
    let cancel = Arc::new(AtomicBool::new(false));
    let state = Arc::new(Mutex::new(state));
    let (tx, rx) = oneshot::channel();
    let flag = cancel.clone();
    let awaited = state.clone();
    std::thread::Builder::new()
        .name("sso-loopback".into())
        .spawn(move || {
            let _ = tx.send(lb.serve_expecting(&awaited, &flag, Instant::now() + WAIT));
        })
        .map_err(|e| format!("no thread for the loopback: {e}"))?;
    *sso.0.lock().map_err(|_| "lock poisoned")? = Some(Pending { cancel, state, back: Some(rx) });
    Ok(uri)
}

#[tauri::command]
pub fn sso_expect(state: String, sso: State<'_, Sso>) -> Result<(), String> {
    let guard = sso.0.lock().map_err(|_| "lock poisoned")?;
    let pending = guard.as_ref().ok_or("no sign-in is listening")?;
    *pending.state.lock().map_err(|_| "lock poisoned")? = state;
    Ok(())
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

/// Open a link the page was asked to follow (an address in a message, one
/// of the page's own) in the system browser or mail app. The check --
/// http, https or mailto, no whitespace, a host -- is `links.rs`'s, tested
/// alone; the webview itself never navigates (ui/src/state/links.ts).
#[tauri::command]
pub fn link_open(url: String) -> Result<(), String> {
    crate::links::open_link(&url)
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
