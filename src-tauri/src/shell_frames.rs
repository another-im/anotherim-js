//! Requests the shell sends the backend itself, past the page.
//!
//! Every other frame the backend sees comes from the page, and every reply
//! goes back to it (`app.rs`). The Android call controls are the exception
//! (docs/android-calls.md): Answer and Decline on the incoming-call
//! notification, Hang up on the ongoing one, must reach `calls accept`,
//! `reject` and `hangup` while the page may be asleep -- the WebView is
//! paused in the background and runs no script until the activity resumes
//! -- so the shell writes those frames and takes their replies before the
//! emit callback would hand them on.
//!
//! The backend answers a token the way it came (tackywire's `token_json`): a
//! string token comes back quoted. The page's tokens are numbers, so a reply
//! whose token is a string beginning [`TOKEN_PREFIX`] is the shell's, and
//! [`Pending::deliver`] keeps it from the page whether or not anyone is still
//! waiting for it.
//!
//! Plain `std`, so `make test-shell` runs its tests without a webview.

use std::collections::BTreeMap;
use std::sync::Mutex;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::{Receiver, Sender, channel};
use std::time::Duration;

/// The start of every token the shell sends.
pub const TOKEN_PREFIX: &str = "shell-";

/// The methods the backend never answers (the schema's kind `notify`) that
/// the shell sends of its own: Android's network watch and the call
/// surface's poke. taco runs them and returns, and tackywire replies only
/// through a method's `-command`, which these never call -- so a token on
/// one waited the whole timeout for nothing. On the one thread NetworkWatch
/// sends from, that queued each word behind 30 s of waiting: a `set_online
/// 0` heard while the app was in the background reached the backend after
/// it was back in front, which then showed "No network" and held the
/// session, and an `online` said in front arrived once Android had blocked
/// the app again (the user, 2026-10-04: "Android version says 'No
/// network'"). These go without a token and are not waited for.
pub const NOT_ANSWERED: &[(&str, &str)] = &[
    ("conn", "network_changed"),
    ("conn", "pull"),
    ("conn", "resume"),
    ("conn", "set_active"),
    ("conn", "set_online"),
    ("conn", "suspend"),
];

/// Whether `module method` is one the backend never answers.
pub fn not_answered(module: &str, method: &str) -> bool {
    NOT_ANSWERED.iter().any(|&(m, n)| m == module && n == method)
}

/// How long the shell waits for the backend's answer to a request of its
/// own. A call control (`calls accept`) is answered as soon as the backend
/// has queued the stanza; the wait is for a backend that is busy booting.
pub const SHELL_TIMEOUT: Duration = Duration::from_secs(30);

/// The wait for libtacky's storage migrations, which answer when the
/// migration ends: `storage decrypt`, `encrypt` and `split` write every store
/// file out again (a staged SQLCipher export, crash-safe meanwhile), which on
/// a phone with a few hundred MB of history is well past half a minute.
/// Under the 30 s every other request has, the Android shell gave up on a
/// decrypt still running, kept both keys of a store that went plaintext
/// anyway, and the page put the person's choice back (the audit of
/// 2026-11-02, P1). An hour: no store takes that long, and a backend that
/// never answers still ends.
pub const MIGRATION_TIMEOUT: Duration = Duration::from_secs(3600);

/// The storage methods bounded by [`MIGRATION_TIMEOUT`] rather than [`SHELL_TIMEOUT`].
pub const MIGRATIONS: &[(&str, &str)] = &[
    ("storage", "decrypt"),
    ("storage", "encrypt"),
    ("storage", "split"),
    ("storage", "set_device_key"),
];

/// The wait for the answer to `module method` sent by the shell.
pub fn reply_wait(module: &str, method: &str) -> Duration {
    if MIGRATIONS.iter().any(|&(m, n)| m == module && n == method) {
        MIGRATION_TIMEOUT
    } else {
        SHELL_TIMEOUT
    }
}

/// The token of a `["result"|"error", "shell-N", ...]` frame, or None for
/// anything else: an event, a reply to the page (a number token), a frame
/// that is not one. Whitespace between the parts is allowed; the backend
/// writes none.
pub fn reply_token(frame: &str) -> Option<&str> {
    let rest = frame.trim_start().strip_prefix('[')?.trim_start();
    let rest = rest.strip_prefix("\"result\"").or_else(|| rest.strip_prefix("\"error\""))?;
    let rest = rest.trim_start().strip_prefix(',')?.trim_start();
    let rest = rest.strip_prefix('"')?;
    let end = rest.find('"')?;
    let token = &rest[..end];
    token.starts_with(TOKEN_PREFIX).then_some(token)
}

/// Whether a page frame might name a token beginning [`TOKEN_PREFIX`], so is
/// worth parsing to find out: the prefix as written, or any JSON escape,
/// which can spell it another way (`"\u0073hell-1"` is `"shell-1"` to the
/// backend). A frame with neither cannot.
pub fn may_name_a_shell_token(frame: &str) -> bool {
    frame.contains(TOKEN_PREFIX) || frame.contains('\\')
}

/// The shell's requests in flight: a token for each, and the channel its
/// reply frame goes to.
pub struct Pending {
    next: AtomicU64,
    waiting: Mutex<BTreeMap<String, Sender<String>>>,
}

impl Pending {
    pub const fn new() -> Self {
        Self { next: AtomicU64::new(1), waiting: Mutex::new(BTreeMap::new()) }
    }

    /// A fresh token and the channel its reply will arrive on.
    pub fn begin(&self) -> (String, Receiver<String>) {
        let token = format!("{TOKEN_PREFIX}{}", self.next.fetch_add(1, Ordering::Relaxed));
        let (tx, rx) = channel();
        self.waiting.lock().unwrap_or_else(|e| e.into_inner()).insert(token.clone(), tx);
        (token, rx)
    }

    /// Give up on a token (a timeout, a send that failed).
    pub fn cancel(&self, token: &str) {
        self.waiting.lock().unwrap_or_else(|e| e.into_inner()).remove(token);
    }

    /// Take a frame if it is a reply to the shell: true means it is, and
    /// must not go to the page.
    pub fn deliver(&self, frame: &str) -> bool {
        let Some(token) = reply_token(frame) else { return false };
        let tx = self.waiting.lock().unwrap_or_else(|e| e.into_inner()).remove(token);
        if let Some(tx) = tx {
            let _ = tx.send(frame.to_owned());
        }
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// `m` poisoned, as a panic while it is held leaves it.
    fn poison<T>(m: &std::sync::Mutex<T>) {
        let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            let _held = m.lock();
            panic!("poisoned on purpose");
        }));
        assert!(m.is_poisoned());
    }

    #[test]
    fn requests_survive_a_poisoned_lock() {
        let p = Pending::new();
        poison(&p.waiting);
        let (token, rx) = p.begin();
        assert!(p.deliver(&format!(r#"["result","{token}",1]"#)));
        assert_eq!(rx.recv().unwrap(), format!(r#"["result","{token}",1]"#));
        let (other, _) = p.begin();
        p.cancel(&other);
        assert!(p.waiting.lock().unwrap_or_else(|e| e.into_inner()).is_empty());
    }

    #[test]
    fn a_storage_migration_is_waited_for_longer_than_any_other_request() {
        for m in ["decrypt", "encrypt", "split", "set_device_key"] {
            assert_eq!(reply_wait("storage", m), MIGRATION_TIMEOUT, "storage {m}");
        }
        assert!(MIGRATION_TIMEOUT >= Duration::from_secs(600));
        assert_eq!(reply_wait("storage", "status"), SHELL_TIMEOUT);
        assert_eq!(reply_wait("storage", "info"), SHELL_TIMEOUT);
        assert_eq!(reply_wait("calls", "accept"), SHELL_TIMEOUT);
        assert_eq!(reply_wait("console", "decrypt"), SHELL_TIMEOUT);
    }

    #[test]
    fn the_network_words_are_not_waited_for_and_a_call_control_is() {
        assert!(not_answered("conn", "set_online"));
        assert!(not_answered("conn", "set_active"));
        assert!(not_answered("conn", "network_changed"));
        assert!(!not_answered("calls", "accept"));
        assert!(!not_answered("conn", "status"));
        assert!(!not_answered("console", "set_online"));
    }

    #[test]
    fn only_a_string_token_of_ours_is_the_shells() {
        assert_eq!(reply_token(r#"["result","shell-7",null]"#), Some("shell-7"));
        assert_eq!(reply_token(r#"[ "error" , "shell-12" , "no such call"]"#), Some("shell-12"));
        assert_eq!(reply_token(r#"["result",7,null]"#), None);
        assert_eq!(reply_token(r#"["result","t1",null]"#), None);
        assert_eq!(reply_token(r#"["event","calls","Incoming",{}]"#), None);
        assert_eq!(reply_token(r#"["event","shell-1","x",{}]"#), None);
        assert_eq!(reply_token("not a frame"), None);
        assert_eq!(reply_token(r#"["result","shell-"#), None);
    }

    #[test]
    fn an_escaped_prefix_is_still_looked_at() {
        assert!(may_name_a_shell_token(r#"["roster","get",{},"shell-1"]"#));
        assert!(may_name_a_shell_token(r#"["roster","get",{},"\u0073hell-1"]"#));
        assert!(may_name_a_shell_token(r#"["roster","get",{},"s\u0068ell-1"]"#));
        assert!(!may_name_a_shell_token(r#"["roster","get",{},7]"#));
    }

    #[test]
    fn a_reply_reaches_its_waiter_and_never_the_page() {
        let p = Pending::new();
        let (a, ra) = p.begin();
        let (b, rb) = p.begin();
        assert_ne!(a, b);
        assert!(!p.deliver(r#"["result",3,"for the page"]"#));
        assert!(p.deliver(&format!(r#"["error","{b}","no such call"]"#)));
        assert!(p.deliver(&format!(r#"["result","{a}",null]"#)));
        assert_eq!(ra.recv().unwrap(), format!(r#"["result","{a}",null]"#));
        assert_eq!(rb.recv().unwrap(), format!(r#"["error","{b}","no such call"]"#));
        // A late reply to a request given up on is still kept from the page.
        let (c, _rc) = p.begin();
        p.cancel(&c);
        assert!(p.deliver(&format!(r#"["result","{c}",null]"#)));
    }
}
