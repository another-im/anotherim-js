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
/// the shell sends of its own: Android's network watch, the call surface's
/// poke, a setting written, a push target withdrawn. taco runs them and returns, and tackywire replies only
/// through a method's `-command`, which these never call -- so a token on
/// one waited the whole timeout for nothing. On the one thread NetworkWatch
/// sends from, that queued each word behind 30 s of waiting: a `set_online
/// 0` heard while the app was in the background reached the backend after
/// it was back in front, which then showed "No network" and held the
/// session, and an `online` said in front arrived once Android had blocked
/// the app again. These go without a token and are not waited for. A test
/// holds the list to the schema and to what the shell's sources name.
pub const NOT_ANSWERED: &[(&str, &str)] = &[
    ("conn", "network_changed"),
    ("conn", "pull"),
    ("conn", "resume"),
    ("conn", "set_active"),
    ("conn", "set_online"),
    ("conn", "suspend"),
    ("push", "remove_target"),
    ("setting", "set"),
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
/// anyway, and the page put the person's choice back. An hour: no store takes that long, and a backend that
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

/// The names whose values `redacted` hides, compared without case: keys,
/// passphrases, passwords, secrets and tokens, and what a person wrote
/// (bodies, texts, captions, subjects, raw XML).
const REDACTED: &[&str] = &[
    "key", "keys", "mainkey", "devicekey", "maindevicekey", "sharedkey", "recovery_key", "master_key", "passphrase", "password",
    "passwords", "old_password", "secret", "oauth_client_secret", "oauth_token", "oauth_refresh_token", "token", "pin", "code",
    "codes", "body", "reply_body", "text", "texts", "me_text", "plaintext", "caption", "subject", "xml", "xhtml", "html",
    "last_message", "fast_token", "credential", "preauth", "creation_token", "value", "values", "query", "fulltext", "sdp",
    "candidate", "payload", "document", "summary", "data", "smp_question", "question", "draft", "link",
];

/// `frame` as `ANOTHERIM_TRACE` writes it (B3-L1): the value of every
/// member named in `REDACTED` -- a string, a number, or a whole array or
/// object -- replaced by `"…"`, at any depth. The trace goes to the shell's
/// log, which on Windows and macOS is a file people attach to a report:
/// it shows a store's unlock and every decrypted message otherwise. Text
/// that is not JSON is scanned the same way, as far as it reads.
pub fn redacted(frame: &str) -> String {
    let b = frame.as_bytes();
    let mut out = String::with_capacity(frame.len());
    let mut i = 0;
    let mut copied = 0;
    while i < b.len() {
        if b[i] != b'"' {
            i += 1;
            continue;
        }
        let end = string_end(b, i);
        // An unclosed string at the end names nothing (and may end inside
        // a character, so it is not sliced).
        let name = if end > i + 1 && b[end - 1] == b'"' { frame.get(i + 1..end - 1).unwrap_or("") } else { "" };
        let mut j = end;
        while j < b.len() && b[j].is_ascii_whitespace() {
            j += 1;
        }
        if j < b.len() && b[j] == b':' && REDACTED.iter().any(|r| r.eq_ignore_ascii_case(name)) {
            j += 1;
            while j < b.len() && b[j].is_ascii_whitespace() {
                j += 1;
            }
            let value_end = value_end(b, j);
            out.push_str(&frame[copied..j]);
            out.push_str("\"\u{2026}\"");
            copied = value_end;
            i = value_end;
        } else {
            i = end;
        }
    }
    out.push_str(&frame[copied..]);
    out
}

/// The index past the JSON string starting at `b[start]` (a `"`), escapes
/// honoured; the text's end when it is not closed.
fn string_end(b: &[u8], start: usize) -> usize {
    let mut i = start + 1;
    while i < b.len() {
        match b[i] {
            b'\\' => i += 2,
            b'"' => return i + 1,
            _ => i += 1,
        }
    }
    b.len()
}

/// The index past the JSON value starting at `b[start]`: a string, an array
/// or object (brackets balanced, strings skipped), or a bare word.
fn value_end(b: &[u8], start: usize) -> usize {
    match b.get(start) {
        None => start,
        Some(b'"') => string_end(b, start),
        Some(b'[' | b'{') => {
            let mut depth = 0usize;
            let mut i = start;
            while i < b.len() {
                match b[i] {
                    b'"' => {
                        i = string_end(b, i);
                        continue;
                    }
                    b'[' | b'{' => depth += 1,
                    b']' | b'}' => {
                        depth -= 1;
                        if depth == 0 {
                            return i + 1;
                        }
                    }
                    _ => {}
                }
                i += 1;
            }
            b.len()
        }
        Some(_) => {
            let mut i = start;
            while i < b.len() && !matches!(b[i], b',' | b'}' | b']') && !b[i].is_ascii_whitespace() {
                i += 1;
            }
            i
        }
    }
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

    /// The repository's root, for cargo and for a bare rustc run from it.
    fn root() -> std::path::PathBuf {
        option_env!("CARGO_MANIFEST_DIR").map_or_else(|| ".".into(), |d| std::path::Path::new(d).join(".."))
    }

    /// `module method` of every method of the schema, and whether it is of the
    /// kind `notify`; read by the file's two-space indentation (`modules`, a
    /// module, `methods`, a method, its `kind`), as libtacky writes it.
    fn schema() -> BTreeMap<(String, String), bool> {
        let text = std::fs::read_to_string(root().join("libtacky/schema/tacky.schema.json")).unwrap();
        let (mut out, mut path) = (BTreeMap::new(), Vec::<String>::new());
        for line in text.lines() {
            let depth = (line.len() - line.trim_start().len()) / 2;
            let Some((key, rest)) = line.trim_start().strip_prefix('"').and_then(|l| l.split_once('"')) else { continue };
            path.truncate(depth.saturating_sub(1));
            path.push(key.to_owned());
            if let [modules, module, methods, method, kind] = &path[..] {
                if modules == "modules" && methods == "methods" && kind == "kind" {
                    out.insert((module.clone(), method.clone()), rest.contains("\"notify\""));
                }
            }
        }
        out
    }

    /// Every `"word", "word"` of a source without its tests.
    fn pairs(source: &str) -> Vec<(String, String)> {
        let parts: Vec<&str> = source.split("#[cfg(test)]").next().unwrap().split('"').collect();
        parts.windows(3).filter(|w| w[1].trim() == ",").map(|w| (w[0].to_owned(), w[2].to_owned())).collect()
    }

    fn sources(dir: &std::path::Path, out: &mut Vec<std::path::PathBuf>) {
        for e in std::fs::read_dir(dir).unwrap() {
            let p = e.unwrap().path();
            let name = p.file_name().unwrap().to_string_lossy().into_owned();
            if p.is_dir() {
                sources(&p, out);
            } else if (name.ends_with(".rs") && !name.ends_with("_tests.rs")) || name.ends_with(".kt") {
                out.push(p);
            }
        }
    }

    #[test]
    fn whatever_the_shell_sends_that_is_never_answered_is_in_the_list() {
        let schema = schema();
        assert!(schema.len() > 600 && schema.values().filter(|n| **n).count() > 60, "the schema was not read: {} methods", schema.len());
        for (m, n) in NOT_ANSWERED {
            assert_eq!(schema.get(&(m.to_string(), n.to_string())), Some(&true), "{m} {n} is answered");
        }
        let mut files = Vec::new();
        sources(&root().join("src-tauri/src"), &mut files);
        sources(&root().join("src-tauri/gen/android/app/src/main/java/im"), &mut files);
        let mut sent = 0;
        for f in &files {
            for (m, n) in pairs(&std::fs::read_to_string(f).unwrap()) {
                let Some(unanswered) = schema.get(&(m.clone(), n.clone())) else { continue };
                sent += 1;
                assert_eq!(not_answered(&m, &n), *unanswered, "{m} {n} in {}", f.display());
            }
        }
        assert!(sent > 40, "only {sent} requests found in {} files", files.len());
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

    #[test]
    fn a_trace_shows_no_key_passphrase_or_message_text() {
        let unlock = r#"["storage","unlock",{"key":"c2VjcmV0a2V5","mainKey":"bWFpbg==","passphrase":"hunter2","keep":true},"shell-1"]"#;
        let r = redacted(unlock);
        for secret in ["c2VjcmV0a2V5", "bWFpbg==", "hunter2"] {
            assert!(!r.contains(secret), "{r}");
        }
        assert!(r.contains(r#""keep":true"#) && r.contains(r#""storage","unlock""#) && r.contains("shell-1"), "{r}");
        // A message event: the body and its quoted text go, the rest stays.
        let msg = r#"["event","message",{"acc":"a@b","chat":"c@d","body":"meet at \"9\", ok?","reply":{"text":"earlier"},"id":"x1"}]"#;
        let r = redacted(msg);
        assert!(!r.contains("meet at") && !r.contains("earlier"), "{r}");
        assert!(r.contains(r#""chat":"c@d""#) && r.contains(r#""id":"x1""#), "{r}");
        // Bytes as an array, a nested object, a number, any case, spaces.
        let r = redacted(r#"{"Key" : [1,2,[3]], "keys":{"a":"b"}, "pin": 1234, "n": 5}"#);
        assert_eq!(r, r#"{"Key" : "…", "keys":"…", "pin": "…", "n": 5}"#);
        // A name only as a value is no member; text that is not JSON stays readable.
        assert_eq!(redacted(r#"["key","body"]"#), r#"["key","body"]"#);
        assert_eq!(redacted("not json"), "not json");
        assert_eq!(redacted(r#"{"body":"unterminated"#), r#"{"body":"…""#);
        assert_eq!(redacted(r#"{"body":"#), r#"{"body":"…""#);
        assert_eq!(redacted("{\"é"), "{\"é");
        assert_eq!(redacted("\"body\\"), "\"body\\");
    }

    #[test]
    fn a_trace_shows_no_login_token_form_value_search_sdp_or_app_payload() {
        let cases = [
            r#"["account","set",{"acc":"a@b","fast_token":"FASTSECRET"}]"#,
            r#"["calls","ice",{"servers":[{"urls":"turn:t","username":"u","credential":"TURNSECRET"}]}]"#,
            r#"["account","register",{"server":"b","preauth":"PRESECRET","creation_token":"CREATESECRET"}]"#,
            r#"["commands","submit",{"fields":[{"var":"password","value":"FORMSECRET"},{"var":"x","values":["MULTISECRET"]}]}]"#,
            r#"["history","search",{"acc":"a@b","query":"SEARCHSECRET","fulltext":"FULLSECRET"}]"#,
            r#"["calls","answer",{"sid":"s1","sdp":"v=0 SDPSECRET","candidate":"candidate:CANDSECRET"}]"#,
            r#"["webxdc","update",{"payload":{"x":"APPSECRET"},"document":"DOCSECRET","summary":"SUMSECRET","data":"DATASECRET"}]"#,
            r#"["otr","smp_start",{"question":"QSECRET","secret":"S"},{"smp_question":"QQSECRET"}]"#,
            r#"["chats","draft",{"chat":"c@d","draft":"DRAFTSECRET"}]"#,
        ];
        for frame in cases {
            let r = redacted(frame);
            assert!(!r.contains("SECRET"), "{r}");
        }
        assert!(redacted(cases[0]).contains(r#""acc":"a@b""#));
        assert!(redacted(cases[5]).contains(r#""sid":"s1""#));
    }
}
