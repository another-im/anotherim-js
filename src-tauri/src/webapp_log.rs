//! What a hosted app (a gateway's web app, a webxdc app) did, for the
//! app's log: its console and its network, as the host webview's own
//! hooks see them (apphost_log.rs on the desktop, AppHostActivity.kt on
//! Android, the chrome and webxdc.js everywhere), so a tester can send the
//! day's log file rather than open DevTools.
//!
//! One line an event, `[webapp <name>] <level> <event> <url> <status>:
//! <message>`, the parts there are. Nothing secret goes in: an address
//! loses its query and fragment (tokens and Telegram's initData travel
//! there), a `key=value` of a known secret's name is masked, no body, no
//! cookie, no header but the two that forbid framing. About [MAX_LINES] a
//! session, then one "suppressed N" line when it ends. The page writes
//! them only while Settings › Advanced › Enable logging is on, and the
//! shells watch only then.
//!
//! The same rules are ui/src/state/webapp-log.ts's and WebAppLog.kt's.
//! Plain `std`, tested under `make test-shell`.

/// Lines a session writes before it only counts.
pub const MAX_LINES: usize = 200;

/// A message's length at most, in characters.
pub const MAX_MESSAGE: usize = 500;

/// An address's length at most, in characters.
pub const MAX_URL: usize = 300;

/// Names whose `name=value` is masked wherever it is met.
pub const SECRET_KEYS: &[&str] = &[
    "tgwebappdata",
    "initdata",
    "query_id",
    "user",
    "auth_date",
    "hash",
    "signature",
    "token",
    "access_token",
    "id_token",
    "refresh_token",
    "session",
    "sid",
    "code",
    "password",
    "secret",
    "key",
    "api_key",
    "apikey",
];

/// What a masked value reads.
pub const MASK: &str = "…";

/// An address with its query and fragment cut, `data:` to its type alone,
/// no control characters, bounded.
pub fn bare_url(url: &str) -> String {
    let url = url.trim();
    let lower = url.get(..5).map(str::to_ascii_lowercase).unwrap_or_default();
    let cut = if lower == "data:" {
        let end = url.find([',', ';']).unwrap_or(url.len());
        return clip(&clean(&format!("{}{}", &url[..end], if end < url.len() { ",…" } else { "" })), MAX_URL);
    } else {
        url.find(['?', '#']).map(|i| &url[..i]).unwrap_or(url)
    };
    clip(&clean(cut), MAX_URL)
}

/// Free text (a console message, an error's words) made safe for the log:
/// every address in it bare ([bare_url]), every secret's `name=value`
/// masked, one line, bounded.
pub fn redact(text: &str) -> String {
    let flat = clean(text);
    let mut out = String::with_capacity(flat.len());
    let mut rest = flat.as_str();
    while let Some(at) = url_start(rest) {
        out.push_str(&rest[..at]);
        let tail = &rest[at..];
        let end = tail.find(|c: char| c.is_whitespace() || matches!(c, '"' | '\'' | '<' | '>' | '`' | ')' | ']' | '}')).unwrap_or(tail.len());
        out.push_str(&bare_url(&tail[..end]));
        rest = &tail[end..];
    }
    out.push_str(rest);
    clip(&mask_secrets(&out), MAX_MESSAGE)
}

/// Where the next address in `text` starts: a scheme before `://`, or `data:`.
fn url_start(text: &str) -> Option<usize> {
    let lower = text.to_ascii_lowercase();
    let mut best: Option<usize> = None;
    if let Some(i) = find_word(&lower, "data:") {
        best = Some(i);
    }
    let mut from = 0;
    while let Some(i) = lower[from..].find("://").map(|i| i + from) {
        let start = lower[..i].char_indices().rev().take_while(|(_, c)| c.is_ascii_alphanumeric() || matches!(c, '+' | '-' | '.')).last().map(|(j, _)| j);
        if let Some(s) = start {
            if lower[s..].starts_with(|c: char| c.is_ascii_alphabetic()) {
                return Some(best.map_or(s, |b| b.min(s)));
            }
        }
        from = i + 3;
    }
    best
}

/// `word` in `text` where it starts a word.
fn find_word(text: &str, word: &str) -> Option<usize> {
    let mut from = 0;
    while let Some(i) = text[from..].find(word).map(|i| i + from) {
        if i == 0 || !text[..i].ends_with(|c: char| c.is_ascii_alphanumeric() || c == '_') {
            return Some(i);
        }
        from = i + word.len();
    }
    None
}

/// Every `name=value` (or `name: value` in a header-like line) of a
/// [SECRET_KEYS] name masked, its value up to `&`, a space, a quote, `,`
/// or `;`.
pub fn mask_secrets(text: &str) -> String {
    let lower = text.to_ascii_lowercase();
    let bytes = text.as_bytes();
    let mut out = String::with_capacity(text.len());
    let mut i = 0;
    let mut copied = 0;
    while i < bytes.len() {
        let boundary = i == 0 || !(bytes[i - 1].is_ascii_alphanumeric() || bytes[i - 1] == b'_');
        let hit = boundary.then(|| SECRET_KEYS.iter().find(|k| lower.as_bytes()[i..].starts_with(k.as_bytes()) && bytes.get(i + k.len()) == Some(&b'='))).flatten();
        match hit {
            Some(k) => {
                let value = i + k.len() + 1;
                let end = text[value..].find(|c: char| c.is_whitespace() || matches!(c, '&' | '"' | '\'' | ',' | ';')).map_or(text.len(), |e| e + value);
                out.push_str(&text[copied..value]);
                if end > value {
                    out.push_str(MASK);
                }
                copied = end;
                i = end.max(i + 1);
            }
            None => i += 1,
        }
    }
    out.push_str(&text[copied..]);
    out
}

/// Control characters (line breaks among them) to spaces, runs of space to one.
fn clean(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut space = false;
    for c in text.chars() {
        let c = if c.is_control() { ' ' } else { c };
        if c == ' ' {
            if !space && !out.is_empty() {
                out.push(' ');
            }
            space = true;
        } else {
            out.push(c);
            space = false;
        }
    }
    out.trim_end().to_owned()
}

/// At most `max` characters, `…` at the end when cut.
fn clip(text: &str, max: usize) -> String {
    if text.chars().count() <= max {
        return text.to_owned();
    }
    let mut out: String = text.chars().take(max.saturating_sub(1)).collect();
    out.push('…');
    out
}

/// The app's name as the line's prefix has it: one line, no `]`, bounded.
pub fn app_name(name: &str) -> String {
    let n = clip(&clean(&name.replace([']', '['], "")), 60);
    if n.is_empty() { "app".to_owned() } else { n }
}

/// One line: `[webapp <name>] <level> <event> <url> <status>: <message>`,
/// the address bare, the message redacted, a part left out when empty
/// (status 0 is none).
pub fn line(name: &str, level: &str, event: &str, url: &str, status: u32, message: &str) -> String {
    let mut out = format!("[webapp {}] {} {}", app_name(name), level, event);
    let url = bare_url(url);
    if !url.is_empty() {
        out.push(' ');
        out.push_str(&url);
    }
    if status != 0 {
        out.push(' ');
        out.push_str(&status.to_string());
    }
    let message = redact(message);
    if !message.is_empty() {
        out.push_str(": ");
        out.push_str(&message);
    }
    out
}

/// A session's allowance: [MAX_LINES] lines, the rest counted.
#[derive(Debug, Default, Clone)]
pub struct Budget {
    written: usize,
    suppressed: usize,
}

impl Budget {
    pub fn new() -> Self {
        Self::default()
    }

    /// Whether one more line may be written; counted either way.
    pub fn take(&mut self) -> bool {
        if self.written < MAX_LINES {
            self.written += 1;
            true
        } else {
            self.suppressed += 1;
            false
        }
    }

    /// Lines not written so far.
    pub fn suppressed(&self) -> usize {
        self.suppressed
    }

    /// The session's last line, when it lost any.
    pub fn end_line(&self, name: &str) -> Option<String> {
        (self.suppressed > 0).then(|| format!("[webapp {}] warning log suppressed {} more lines", app_name(name), self.suppressed))
    }
}

/// The level of a console call by its name (DevTools' `Runtime.consoleAPICalled` type, a `Log.entryAdded` level).
pub fn console_level(kind: &str) -> &'static str {
    match kind {
        "error" | "assert" => "error",
        "warning" | "warn" => "warning",
        "debug" | "verbose" | "trace" => "debug",
        "info" => "info",
        _ => "log",
    }
}

/// The page's log level for a line's level: `error` stays, the rest are
/// written at `warning`, the level the default log keeps.
pub fn backend_level(level: &str) -> &'static str {
    if level == "error" { "error" } else { "warning" }
}

/// WebView2's `COREWEBVIEW2_WEB_ERROR_STATUS` by name.
pub fn web_error_name(code: i32) -> &'static str {
    match code {
        0 => "unknown",
        1 => "certificate common name is incorrect",
        2 => "certificate expired",
        3 => "client certificate contains errors",
        4 => "certificate revoked",
        5 => "certificate is invalid",
        6 => "server unreachable",
        7 => "timeout",
        8 => "invalid server response",
        9 => "connection aborted",
        10 => "connection reset",
        11 => "disconnected",
        12 => "cannot connect",
        13 => "host name not resolved",
        14 => "operation canceled",
        15 => "redirect failed",
        16 => "unexpected error",
        17 => "authentication required",
        18 => "proxy authentication required",
        _ => "error",
    }
}

/// A response's headers that keep it out of a frame, as one message:
/// `X-Frame-Options` and the policy's `frame-ancestors` directive; empty
/// when it sets neither.
pub fn frame_blockers(x_frame_options: Option<&str>, csp: Option<&str>) -> String {
    let mut parts = Vec::new();
    if let Some(x) = x_frame_options.map(str::trim).filter(|x| !x.is_empty()) {
        parts.push(format!("X-Frame-Options: {}", clip(&clean(x), 100)));
    }
    if let Some(fa) = csp.and_then(frame_ancestors) {
        parts.push(format!("CSP {}", clip(&clean(&fa), 200)));
    }
    parts.join("; ")
}

/// The `frame-ancestors` directive of a policy, if it has one.
pub fn frame_ancestors(csp: &str) -> Option<String> {
    csp.split([';', ',']).map(str::trim).find(|d| d.to_ascii_lowercase().starts_with("frame-ancestors")).map(str::to_owned)
}

/// Whether a response's type is a document's (a page or a frame's).
pub fn is_document(mime: &str) -> bool {
    let m = mime.split(';').next().unwrap_or("").trim().to_ascii_lowercase();
    m == "text/html" || m == "application/xhtml+xml"
}

/// Whether a response is worth a line: every document, every failure (an
/// HTTP error, no status at all); a fetched script or picture that loaded
/// is not.
pub fn worth_a_line(status: u32, document: bool) -> bool {
    document || status == 0 || status >= 400
}

/// A response's level: an HTTP error or a framing refusal is an error.
pub fn response_level(status: u32, blockers: &str) -> &'static str {
    if status >= 400 || status == 0 || !blockers.is_empty() { "error" } else { "info" }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_address_loses_its_query_and_fragment() {
        assert_eq!(bare_url("https://bot.example/app?tgWebAppStartParam=x#tgWebAppData=query_id%3D1"), "https://bot.example/app");
        assert_eq!(bare_url("https://bot.example/app#frag"), "https://bot.example/app");
        assert_eq!(bare_url("https://bot.example/a/b"), "https://bot.example/a/b");
        assert_eq!(bare_url("  webxdc://0123.localhost/index.html?x=1 "), "webxdc://0123.localhost/index.html");
        assert_eq!(bare_url("data:text/html;base64,PGh0bWw+"), "data:text/html,…");
        assert_eq!(bare_url("https://a.example/\nb"), "https://a.example/ b");
        assert_eq!(bare_url(&format!("https://a.example/{}", "x".repeat(400))).chars().count(), MAX_URL);
    }

    #[test]
    fn addresses_in_words_are_bare_and_secrets_masked() {
        assert_eq!(
            redact("GET https://api.example/v1?token=abc#x failed (see https://e.example/q?a=1)"),
            "GET https://api.example/v1 failed (see https://e.example/q)"
        );
        assert_eq!(redact("initData=query_id%3DAA&user=%7B%22id%22%3A1%7D&hash=ff"), "initData=…&user=…&hash=…");
        assert_eq!(redact("tgWebAppData=abc token=zzz, ok"), "tgWebAppData=… token=…, ok");
        // Only whole names: `monkey=1` is not a key.
        assert_eq!(redact("monkey=1 key=2"), "monkey=1 key=…");
        assert_eq!(redact("line one\nline two\t end"), "line one line two end");
        assert_eq!(redact("img data:image/png;base64,AAAA done"), "img data:image/png,… done");
        assert_eq!(redact(&"y".repeat(900)).chars().count(), MAX_MESSAGE);
        assert_eq!(redact("no address here"), "no address here");
    }

    #[test]
    fn a_line_has_the_parts_there_are() {
        assert_eq!(
            line("Wallet", "error", "http", "https://w.example/app?startapp=1", 403, "X-Frame-Options: DENY"),
            "[webapp Wallet] error http https://w.example/app 403: X-Frame-Options: DENY"
        );
        assert_eq!(line("Wallet", "log", "console", "", 0, "hello"), "[webapp Wallet] log console: hello");
        assert_eq!(line("", "info", "load", "https://w.example/", 0, ""), "[webapp app] info load https://w.example/");
        assert_eq!(line("A]\nB", "info", "load", "", 0, ""), "[webapp A B] info load");
    }

    #[test]
    fn a_session_writes_so_many_lines_then_counts() {
        let mut b = Budget::new();
        let written = (0..MAX_LINES + 25).filter(|_| b.take()).count();
        assert_eq!(written, MAX_LINES);
        assert_eq!(b.suppressed(), 25);
        assert_eq!(b.end_line("Bot").as_deref(), Some("[webapp Bot] warning log suppressed 25 more lines"));
        assert_eq!(Budget::new().end_line("Bot"), None);
    }

    #[test]
    fn levels_and_errors_have_names() {
        assert_eq!(console_level("warning"), "warning");
        assert_eq!(console_level("assert"), "error");
        assert_eq!(console_level("log"), "log");
        assert_eq!(console_level("dir"), "log");
        assert_eq!(console_level("verbose"), "debug");
        assert_eq!(backend_level("error"), "error");
        assert_eq!(backend_level("log"), "warning");
        assert_eq!(web_error_name(12), "cannot connect");
        assert_eq!(web_error_name(13), "host name not resolved");
        assert_eq!(web_error_name(99), "error");
    }

    #[test]
    fn the_headers_that_forbid_framing_are_named() {
        assert_eq!(frame_blockers(Some("DENY"), None), "X-Frame-Options: DENY");
        assert_eq!(
            frame_blockers(Some("sameorigin"), Some("default-src 'self'; frame-ancestors 'self' https://web.telegram.org; script-src 'self'")),
            "X-Frame-Options: sameorigin; CSP frame-ancestors 'self' https://web.telegram.org"
        );
        assert_eq!(frame_blockers(None, Some("default-src 'self'")), "");
        assert_eq!(frame_blockers(Some(" "), None), "");
        assert!(is_document("text/html; charset=utf-8"));
        assert!(!is_document("text/javascript"));
        assert!(worth_a_line(200, true));
        assert!(worth_a_line(404, false));
        assert!(worth_a_line(0, false));
        assert!(!worth_a_line(200, false));
        assert_eq!(response_level(200, ""), "info");
        assert_eq!(response_level(200, "X-Frame-Options: DENY"), "error");
        assert_eq!(response_level(502, ""), "error");
    }
}
