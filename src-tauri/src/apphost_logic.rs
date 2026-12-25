//! The app host's plain-std half (`apphost.rs` is the Tauri front): which
//! windows are app windows, what each one holds, what its webview may load
//! and what the `webxdc` scheme answers.
//!
//! An app window (label `app-N`) shows our own chrome page
//! (`apphost.html`), which holds the untrusted app in one iframe: a webxdc
//! app (kind `xdc`) served from memory under an origin of its own,
//! `webxdc://<instance>.localhost/` (`http://webxdc.<instance>.localhost/`
//! on Windows, wry's form for a custom scheme there), or a gateway's web
//! app (kind `web`, an https page). The instance is the lowercase hex id
//! the page makes (32 characters); one window per instance.
//!
//! The files of an xdc instance are handed over by the page
//! (`apphost_files`), kept here in memory, bounded, and dropped when the
//! instance's window goes. Nothing is written to disk.
//!
//! Plain `std`, tested alone under `make test-shell`.

use std::collections::HashMap;
use std::sync::{Arc, Mutex, MutexGuard};

/// The app windows' labels: `app-1`, `app-2`, ...
pub const LABEL_PREFIX: &str = "app-";

/// The scheme an xdc instance's files are served under.
pub const SCHEME: &str = "webxdc";

/// The chrome page, relative to the app's root.
pub const CHROME_PAGE: &str = "apphost.html";

/// What one instance's files may weigh together.
pub const MAX_INSTANCE_BYTES: usize = 64 << 20;

/// What the files of every instance may weigh together: four full ones.
pub const MAX_TOTAL_BYTES: usize = 4 * MAX_INSTANCE_BYTES;

/// The largest message the chrome may post to its opener.
pub const MAX_POST_BYTES: usize = 512 << 10;

/// The largest message the opener may send to a chrome (the same bound:
/// an update the libtacky side caps at 128 KiB, a file the app imports).
pub const MAX_SEND_BYTES: usize = 512 << 10;

/// The policy every file of an xdc instance is served with: the de-facto
/// webxdc one (Delta Chat, Cheogram, Monocles Chat), DESIGN §3. Nothing
/// from anywhere but the instance itself, `data:` and `blob:`; `webrtc
/// 'block'` where an engine reads it (Chromium's WebView2 does not yet:
/// the app window's own seal covers it there, `apphost.rs`).
pub const XDC_CSP: &str = "default-src 'self'; \
style-src 'self' 'unsafe-inline' blob:; \
font-src 'self' data: blob:; \
script-src 'self' 'unsafe-inline' 'unsafe-eval' blob:; \
connect-src 'self' data: blob:; \
img-src 'self' data: blob:; \
media-src 'self' data: blob:; \
base-uri 'self'; \
form-action 'self'; \
webrtc 'block'";

/// The name of an instance's webview data directory at `generation`: the
/// instance alone at first, `<instance>.<n>` after its n-th forgetting. A
/// forgotten app's next window gets a directory no engine has seen: WebKit
/// keeps a data directory's storage in memory for the process's life, so
/// emptying the directory alone would not do (`apphost.rs`).
pub fn data_dir_name(instance: &str, generation: u64) -> String {
    if generation == 0 { instance.to_owned() } else { format!("{instance}.{generation}") }
}

/// What an entry of the apps' data root is: `(instance, Some(generation))`
/// for a data directory, `(instance, None)` for the instance's generation
/// file (`<instance>.gen`); None for anything else.
pub fn data_entry(name: &str) -> Option<(String, Option<u64>)> {
    let (instance, rest) = match name.split_once('.') {
        Some((i, r)) => (i, Some(r)),
        None => (name, None),
    };
    if !valid_instance(instance) {
        return None;
    }
    match rest {
        None => Some((instance.to_owned(), Some(0))),
        Some("gen") => Some((instance.to_owned(), None)),
        Some(n) if !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit()) && !n.starts_with('0') => n.parse().ok().map(|g| (instance.to_owned(), Some(g))),
        Some(_) => None,
    }
}

/// The kind of app a window holds.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kind {
    /// A webxdc app (XEP-0491), sealed off from the network.
    Xdc,
    /// A gateway's web app: an https page of its own (phase 2).
    Web,
}

impl Kind {
    pub fn parse(s: &str) -> Option<Kind> {
        match s {
            "xdc" => Some(Kind::Xdc),
            "web" => Some(Kind::Web),
            _ => None,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Kind::Xdc => "xdc",
            Kind::Web => "web",
        }
    }
}

/// The label of app window `n`.
pub fn label_for(n: u64) -> String {
    format!("{LABEL_PREFIX}{n}")
}

/// Whether `label` is an app window's: `app-` and a number as
/// [`label_for`] writes it.
pub fn is_app_label(label: &str) -> bool {
    label.strip_prefix(LABEL_PREFIX).and_then(|n| n.parse::<u64>().ok()).is_some_and(|n| label_for(n) == label)
}

/// An instance id as the page makes it: 32 lowercase hex characters (a
/// sha256 of account, chat and app cut to 128 bits), which is also a host
/// label and a directory name.
pub fn valid_instance(id: &str) -> bool {
    id.len() == 32 && id.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

/// The instance's 16 bytes, for macOS's data store identifier.
pub fn instance_bytes(id: &str) -> Option<[u8; 16]> {
    if !valid_instance(id) {
        return None;
    }
    let mut out = [0u8; 16];
    for (i, b) in out.iter_mut().enumerate() {
        *b = u8::from_str_radix(&id[2 * i..2 * i + 2], 16).ok()?;
    }
    Some(out)
}

/// The origin an xdc instance's frame loads from. `windows_form`: wry's
/// form of a custom scheme on Windows (and Android's WebView), whose
/// requests wry turns back into `webxdc://` before the handler sees them.
pub fn frame_origin(instance: &str, windows_form: bool) -> String {
    if windows_form { format!("http://{SCHEME}.{instance}.localhost") } else { format!("{SCHEME}://{instance}.localhost") }
}

/// The address the chrome loads into its frame for an xdc instance.
pub fn frame_url(instance: &str, windows_form: bool) -> String {
    format!("{}/index.html", frame_origin(instance, windows_form))
}

/// Whether `url` may be a web app's frame: `https://`, then an authority
/// that is a host and an optional port and nothing else -- no user part,
/// no percent-escape, no backslash anywhere (WHATWG reads one as a slash
/// in an https URL, so a URL that reads two ways is refused) -- the host a
/// dotted name of ASCII letters, digits and hyphens (an IDN in its
/// `xn--` form; the engine does the rest) or a bracketed IPv6 address, the
/// port 1 to 65535.
pub fn web_url_ok(url: &str) -> bool {
    let Some(rest) = url.get(..8).filter(|p| p.eq_ignore_ascii_case("https://")).map(|_| &url[8..]) else {
        return false;
    };
    if url.chars().any(|c| c.is_control() || c.is_whitespace() || c == '\\') {
        return false;
    }
    let end = rest.find(['/', '?', '#']).unwrap_or(rest.len());
    let authority = &rest[..end];
    let (host, port) = if let Some(v6) = authority.strip_prefix('[') {
        let Some((addr, after)) = v6.split_once(']') else { return false };
        if addr.is_empty() || !addr.contains(':') || !addr.chars().all(|c| c.is_ascii_hexdigit() || c == ':' || c == '.') {
            return false;
        }
        match after {
            "" => (addr, None),
            p => match p.strip_prefix(':') {
                Some(p) => (addr, Some(p)),
                None => return false,
            },
        }
    } else {
        match authority.split_once(':') {
            Some((h, p)) => (h, Some(p)),
            None => (authority, None),
        }
    };
    let host_ok = authority.starts_with('[')
        || (!host.is_empty() && host.split('.').all(|l| !l.is_empty() && l.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')));
    let port_ok = port.is_none_or(|p| !p.is_empty() && p.len() <= 5 && p.chars().all(|c| c.is_ascii_digit()) && p.parse::<u32>().is_ok_and(|n| (1..=65535).contains(&n)));
    host_ok && port_ok
}

/// A window's token (`apphost_attach`, `apphost_post`): 32 lowercase hex
/// characters, 128 random bits the shell mints per window.
pub fn valid_token(t: &str) -> bool {
    valid_instance(t)
}

/// Whether two tokens are the same, in a time that does not depend on
/// where they differ.
pub fn same_token(a: &str, b: &str) -> bool {
    let (a, b) = (a.as_bytes(), b.as_bytes());
    if a.len() != b.len() {
        return false;
    }
    a.iter().zip(b).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

/// Whether `given` is the secret `kept`, compared as [`same_token`]; an
/// empty secret is none, and matches nothing (the UnifiedPush connector's
/// token, unifiedpush.rs).
pub fn same_secret(kept: &str, given: &str) -> bool {
    !kept.is_empty() && same_token(kept, given)
}

/// The chrome page's path with its query: `kind`, `label`, the frame's
/// address, which the chrome loads into its iframe, and the window's
/// `token`, which its two commands take (the frame cannot read the
/// chrome's address: another origin, and no referrer).
pub fn chrome_path(kind: Kind, label: &str, frame: &str, token: &str) -> String {
    format!(
        "{CHROME_PAGE}?kind={}&label={}&frame={}&token={}",
        kind.as_str(),
        percent_encode(label),
        percent_encode(frame),
        percent_encode(token)
    )
}

/// `encodeURIComponent`.
pub fn percent_encode(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for b in s.bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'!' | b'~' | b'*' | b'\'' | b'(' | b')' => out.push(b as char),
            _ => out.push_str(&format!("%{b:02X}")),
        }
    }
    out
}

/// A file name as the archive spells it, made relative, or None for one
/// that would leave the app or that no URL path can name.
pub fn clean_name(name: &str) -> Option<String> {
    if name.is_empty() || name.len() > 1024 || name.contains(['\\', '\0', '?', '#']) || name.chars().any(char::is_control) {
        return None;
    }
    let mut out = Vec::new();
    for p in name.split('/') {
        match p {
            "" | "." => {}
            ".." => return None,
            p => out.push(p),
        }
    }
    if out.is_empty() { None } else { Some(out.join("/")) }
}

/// `%XX` decoded, for a request's path; None for a broken escape or bytes
/// that are not UTF-8.
pub fn percent_decode(s: &str) -> Option<String> {
    let bytes = s.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' {
            let hex = s.get(i + 1..i + 3)?;
            out.push(u8::from_str_radix(hex, 16).ok()?);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8(out).ok()
}

/// The instance and the file a `webxdc` request names: the host
/// `<instance>.localhost` (wry hands Windows' `webxdc.<instance>.localhost`
/// over in that form too), the path the file, `index.html` for none.
pub fn request_target(host: &str, path: &str) -> Option<(String, String)> {
    let host = host.to_ascii_lowercase();
    let instance = host.strip_suffix(".localhost")?;
    if !valid_instance(instance) {
        return None;
    }
    let path = percent_decode(path)?;
    let rel = path.trim_start_matches('/');
    let file = if rel.is_empty() { "index.html".to_owned() } else { clean_name(rel)? };
    Some((instance.to_owned(), file))
}

/// The content type a file is served with: the one the page handed over
/// when it is a plain media type, else the extension's, else bytes.
pub fn mime_for(name: &str, handed: &str) -> String {
    let handed = handed.trim();
    let sane = !handed.is_empty()
        && handed.len() <= 200
        && handed.contains('/')
        && handed.bytes().all(|b| b.is_ascii_graphic() || b == b' ')
        && !handed.contains(['\r', '\n']);
    if sane {
        return handed.to_owned();
    }
    mime_of(name).to_owned()
}

/// A file's type by its extension.
pub fn mime_of(name: &str) -> &'static str {
    let ext = name.rsplit_once('.').map(|(_, e)| e.to_ascii_lowercase());
    match ext.as_deref() {
        Some("html" | "htm") => "text/html; charset=utf-8",
        Some("js" | "mjs") => "text/javascript; charset=utf-8",
        Some("css") => "text/css; charset=utf-8",
        Some("json" | "map") => "application/json",
        Some("wasm") => "application/wasm",
        Some("svg") => "image/svg+xml",
        Some("png") => "image/png",
        Some("jpg" | "jpeg") => "image/jpeg",
        Some("gif") => "image/gif",
        Some("webp") => "image/webp",
        Some("avif") => "image/avif",
        Some("ico") => "image/x-icon",
        Some("mp3") => "audio/mpeg",
        Some("ogg" | "oga" | "opus") => "audio/ogg",
        Some("wav") => "audio/wav",
        Some("mp4") => "video/mp4",
        Some("webm") => "video/webm",
        Some("woff") => "font/woff",
        Some("woff2") => "font/woff2",
        Some("ttf") => "font/ttf",
        Some("otf") => "font/otf",
        Some("txt" | "md") => "text/plain; charset=utf-8",
        Some("xml") => "application/xml",
        _ => "application/octet-stream",
    }
}

/// The headers of every answer of the scheme, beside its type.
pub fn xdc_headers() -> [(&'static str, &'static str); 5] {
    [
        ("Content-Security-Policy", XDC_CSP),
        ("X-Content-Type-Options", "nosniff"),
        ("X-DNS-Prefetch-Control", "off"),
        ("Cache-Control", "no-store"),
        ("Referrer-Policy", "no-referrer"),
    ]
}

/// The chrome page's own policy in an app window: the app's (`base`, what
/// Tauri serves every page with) with `frame-src` set to the one origin
/// the chrome's frame may load -- the instance's (xdc) or any https page
/// (web) -- and `child-src` likewise, so no worker or nested frame
/// borrows another. Every other directive is kept as it is.
pub fn chrome_csp(base: &str, frames: &str) -> String {
    let mut out: Vec<String> = base
        .split(';')
        .map(str::trim)
        .filter(|d| !d.is_empty())
        .filter(|d| {
            let name = d.split_whitespace().next().unwrap_or("").to_ascii_lowercase();
            name != "frame-src" && name != "child-src"
        })
        .map(str::to_owned)
        .collect();
    out.push(format!("frame-src {frames}"));
    out.push(format!("child-src {frames}"));
    out.join("; ")
}

/// The `frame-src` source list of an app window.
pub fn frame_sources(kind: Kind, instance: &str, windows_form: bool) -> String {
    match kind {
        Kind::Xdc => frame_origin(instance, windows_form),
        Kind::Web => "https:".to_owned(),
    }
}

/// The app's own origins (navigation.rs, media_permission.rs).
const OWN_ORIGINS: [&str; 3] = ["tauri://localhost", "http://tauri.localhost", "https://tauri.localhost"];

/// `scheme://authority` of a URI, without the path, query or fragment.
fn origin(uri: &str) -> Option<&str> {
    let at = uri.find("://")?;
    let rest = &uri[at + 3..];
    let end = rest.find(['/', '?', '#']).unwrap_or(rest.len());
    Some(&uri[..at + 3 + end])
}

/// Whether `uri` is the chrome page on the app's own origin.
pub fn is_chrome(uri: &str) -> bool {
    let Some(o) = origin(uri) else { return false };
    if !OWN_ORIGINS.iter().any(|own| o.eq_ignore_ascii_case(own)) {
        return false;
    }
    let rest = &uri[o.len()..];
    let path = &rest[..rest.find(['?', '#']).unwrap_or(rest.len())];
    path == format!("/{CHROME_PAGE}")
}

/// Whether an app window's webview may load `uri`, in its top frame or in
/// the chrome's iframe (the engines' navigation hooks do not say which):
/// the chrome page; an empty frame; for an xdc window, its own instance's
/// origin under either form, an object URL of it included; for a web
/// window, an https page. The top frame is held to the chrome alone
/// separately (`apphost.rs`, on its load).
pub fn may_load(uri: &str, kind: Kind, instance: &str) -> bool {
    if uri.eq_ignore_ascii_case("about:blank") || uri.eq_ignore_ascii_case("about:srcdoc") {
        return true;
    }
    if is_chrome(uri) {
        return true;
    }
    match kind {
        Kind::Xdc => {
            let inner = match uri.get(..5) {
                Some(p) if p.eq_ignore_ascii_case("blob:") => &uri[5..],
                _ => uri,
            };
            let Some(o) = origin(inner) else { return false };
            o.eq_ignore_ascii_case(&frame_origin(instance, false)) || o.eq_ignore_ascii_case(&frame_origin(instance, true))
        }
        Kind::Web => web_url_ok(uri),
    }
}

/// WebView2's browser arguments for an xdc window, in place of wry's
/// defaults (which it drops, its proxy with them, once any are given):
/// wry's own three features off as before, every request through the
/// blackhole `proxy`, no host name resolved at all (Delta Chat's rule), and
/// WebRTC kept to the proxy, which carries nothing.
pub fn webview2_args(proxy: &str) -> String {
    format!(
        "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection --proxy-server={proxy} \
--host-resolver-rules=\"MAP * ^NOTFOUND\" --force-webrtc-ip-handling-policy=disable_non_proxied_udp \
--webrtc-ip-handling-policy=disable_non_proxied_udp"
    )
}

/// Run first in every frame of an xdc window, before the page's own
/// script: WebRTC's constructors and the capture devices gone, so a peer
/// connection (which CSP does not stop on every engine) cannot be made.
/// WebKitGTK's own switch is off besides (`apphost.rs`); this holds on the
/// engines that have none.
pub const NO_RTC_SCRIPT: &str = r#"(function () {
  var names = ["RTCPeerConnection", "webkitRTCPeerConnection", "RTCDataChannel", "RTCSessionDescription",
    "RTCIceCandidate", "RTCRtpSender", "RTCRtpReceiver", "RTCRtpTransceiver", "RTCDtlsTransport",
    "RTCIceTransport", "RTCSctpTransport", "RTCCertificate", "RTCDTMFSender", "RTCPeerConnectionIceEvent",
    "RTCTrackEvent", "RTCDataChannelEvent", "RTCError", "RTCErrorEvent"];
  for (var i = 0; i < names.length; i++) {
    try { Object.defineProperty(window, names[i], { value: undefined, writable: false, configurable: false }); }
    catch (e) { try { delete window[names[i]]; } catch (e2) {} }
  }
  try { Object.defineProperty(Navigator.prototype, "mediaDevices", { get: function () { return undefined; }, configurable: false }); } catch (e) {}
})();"#;

/// The messages waiting for a chrome that has not attached yet, at most.
pub const MAX_QUEUED: usize = 256;

/// Each chrome's way down (its page's channel, `apphost_attach`) and what
/// the opener sent before it attached.
pub struct Inbox<C>(Mutex<HashMap<String, (Option<C>, Vec<String>)>>);

impl<C: Clone> Default for Inbox<C> {
    fn default() -> Self {
        Self::new()
    }
}

/// Where a message to a chrome goes.
#[derive(Debug, PartialEq, Eq)]
pub enum Delivery<C> {
    /// Down this channel, now.
    Now(C),
    /// Kept until the chrome attaches.
    Queued,
    /// Dropped: too many waiting.
    Full,
}

impl<C: Clone> Inbox<C> {
    pub fn new() -> Self {
        Self(Mutex::new(HashMap::new()))
    }

    fn lock(&self) -> MutexGuard<'_, HashMap<String, (Option<C>, Vec<String>)>> {
        self.0.lock().unwrap_or_else(|p| p.into_inner())
    }

    /// The chrome of `label` attached `channel` (again, after a reload):
    /// what waited for it, oldest first.
    pub fn attach(&self, label: &str, channel: C) -> Vec<String> {
        let mut m = self.lock();
        let e = m.entry(label.to_owned()).or_insert((None, Vec::new()));
        e.0 = Some(channel);
        std::mem::take(&mut e.1)
    }

    /// A message for `label`'s chrome.
    pub fn send(&self, label: &str, message: String) -> Delivery<C> {
        let mut m = self.lock();
        let e = m.entry(label.to_owned()).or_insert((None, Vec::new()));
        match &e.0 {
            Some(c) => Delivery::Now(c.clone()),
            None if e.1.len() >= MAX_QUEUED => Delivery::Full,
            None => {
                e.1.push(message);
                Delivery::Queued
            }
        }
    }

    /// The window is gone.
    pub fn forget(&self, label: &str) {
        self.lock().remove(label);
    }
}

/// What one app window is.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Entry {
    pub instance: String,
    pub kind: Kind,
    /// The page window that opened it, which hears its messages.
    pub opener: String,
    /// The chrome's token ([`valid_token`]).
    pub token: String,
    /// A child webview of the opener's window (attached), or a window of its own.
    pub attached: bool,
    /// The app's name: its window's title.
    pub title: String,
}

/// One file of an instance.
#[derive(Clone, Debug)]
pub struct File {
    pub mime: String,
    pub bytes: Arc<[u8]>,
}

#[derive(Default)]
struct State {
    next: u64,
    windows: HashMap<String, Entry>,
    files: HashMap<String, HashMap<String, File>>,
}

/// The app windows there are and the files of their instances.
pub struct Hosts(Mutex<State>);

impl Default for Hosts {
    fn default() -> Self {
        Self::new()
    }
}

/// What `open` did.
#[derive(Debug, PartialEq, Eq)]
pub enum Opened {
    /// A new window to make, under this label.
    New(String),
    /// The instance's window is open already: brought up.
    Existing(String),
}

impl Hosts {
    pub fn new() -> Self {
        Self(Mutex::new(State { next: 1, windows: HashMap::new(), files: HashMap::new() }))
    }

    fn lock(&self) -> MutexGuard<'_, State> {
        self.0.lock().unwrap_or_else(|p| p.into_inner())
    }

    /// The files of `instance`, from the page: added to those it handed
    /// over already (a large app comes in several calls), a name handed
    /// again replaced. Refused whole, nothing kept of this call, when a
    /// name leaves the app or the instance or all instances together would
    /// weigh more than their bounds.
    pub fn put_files(&self, instance: &str, files: Vec<(String, String, Vec<u8>)>) -> Result<(), String> {
        if !valid_instance(instance) {
            return Err("bad instance".to_owned());
        }
        let mut cleaned = Vec::with_capacity(files.len());
        for (name, mime, bytes) in files {
            let clean = clean_name(&name).ok_or_else(|| format!("{name}: not a name inside the app"))?;
            let mime = mime_for(&clean, &mime);
            cleaned.push((clean, mime, bytes));
        }
        let mut st = self.lock();
        let weigh = |m: &HashMap<String, File>| m.values().map(|f| f.bytes.len()).sum::<usize>();
        let total_before: usize = st.files.values().map(weigh).sum();
        let current = st.files.get(instance);
        let replaced: usize = cleaned.iter().filter_map(|(n, _, _)| current.and_then(|c| c.get(n))).map(|f| f.bytes.len()).sum();
        let mine = current.map(weigh).unwrap_or(0) - replaced;
        let added: usize = cleaned.iter().map(|(_, _, b)| b.len()).sum();
        if mine + added > MAX_INSTANCE_BYTES {
            return Err("the app's files are too large".to_owned());
        }
        if total_before - replaced + added > MAX_TOTAL_BYTES {
            return Err("too many apps' files held".to_owned());
        }
        let entry = st.files.entry(instance.to_owned()).or_default();
        for (name, mime, bytes) in cleaned {
            entry.insert(name, File { mime, bytes: bytes.into() });
        }
        Ok(())
    }

    /// One file of an instance.
    pub fn file(&self, instance: &str, name: &str) -> Option<File> {
        self.lock().files.get(instance)?.get(name).cloned()
    }

    /// Whether the page handed over any files for `instance`.
    pub fn has_files(&self, instance: &str) -> bool {
        self.lock().files.get(instance).is_some_and(|f| !f.is_empty())
    }

    /// A window for `instance`: the one open already, or a new label.
    /// Not entered until [`Hosts::made`] says the window was made.
    pub fn open(&self, instance: &str) -> Opened {
        let mut st = self.lock();
        if let Some((label, _)) = st.windows.iter().find(|(_, e)| e.instance == instance) {
            return Opened::Existing(label.clone());
        }
        let n = st.next;
        st.next += 1;
        Opened::New(label_for(n))
    }

    /// The window `label` was made.
    pub fn made(&self, label: &str, entry: Entry) {
        self.lock().windows.insert(label.to_owned(), entry);
    }

    /// Whether `token` is window `label`'s: an app window's, compared in
    /// constant time; a window that is gone has none.
    pub fn token_ok(&self, label: &str, token: &str) -> bool {
        is_app_label(label) && valid_token(token) && self.lock().windows.get(label).is_some_and(|e| same_token(&e.token, token))
    }

    /// Whether an instance's window is open.
    pub fn is_open(&self, instance: &str) -> bool {
        self.lock().windows.values().any(|e| e.instance == instance)
    }

    /// Window `label` made anew under another label (attached to a window
    /// or back): the same instance, kind and opener, its files kept, a new
    /// token. None when `label` is not there.
    pub fn replace(&self, label: &str, token: String, attached: bool) -> Option<String> {
        let mut st = self.lock();
        let mut entry = st.windows.remove(label)?;
        entry.token = token;
        entry.attached = attached;
        let n = st.next;
        st.next += 1;
        let new = label_for(n);
        st.windows.insert(new.clone(), entry);
        Some(new)
    }

    /// What window `label` is.
    pub fn entry(&self, label: &str) -> Option<Entry> {
        self.lock().windows.get(label).cloned()
    }

    /// Whether page window `caller` may close app window `label`: the one
    /// that opened it (as for send, focus and place); a label no window
    /// holds any more is nobody's, and closing it is a no-op.
    pub fn may_close(&self, label: &str, caller: &str) -> bool {
        is_app_label(label) && self.lock().windows.get(label).is_none_or(|e| e.opener == caller)
    }

    /// The window is gone: forgotten, and its instance's files dropped.
    pub fn remove(&self, label: &str) -> Option<Entry> {
        let mut st = self.lock();
        let entry = st.windows.remove(label)?;
        if !st.windows.values().any(|e| e.instance == entry.instance) {
            st.files.remove(&entry.instance);
        }
        Some(entry)
    }

    /// Files handed over for an instance whose window was never made
    /// (its open failed): dropped.
    pub fn drop_files(&self, instance: &str) {
        let mut st = self.lock();
        if !st.windows.values().any(|e| e.instance == instance) {
            st.files.remove(instance);
        }
    }

    /// The app windows `opener` opened.
    pub fn opened_by(&self, opener: &str) -> Vec<String> {
        let mut v: Vec<String> = self.lock().windows.iter().filter(|(_, e)| e.opener == opener).map(|(l, _)| l.clone()).collect();
        v.sort();
        v
    }

    /// Every app window.
    pub fn labels(&self) -> Vec<String> {
        let mut v: Vec<String> = self.lock().windows.keys().cloned().collect();
        v.sort();
        v
    }

    /// Whether the scheme answers `caller` (the webview that asked) for
    /// `instance`: only an app window holding that instance, as an xdc app.
    pub fn may_serve(&self, caller: &str, instance: &str) -> bool {
        is_app_label(caller) && self.lock().windows.get(caller).is_some_and(|e| e.kind == Kind::Xdc && e.instance == instance)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const I1: &str = "0123456789abcdef0123456789abcdef";
    const I2: &str = "fedcba9876543210fedcba9876543210";

    #[test]
    fn labels_are_app_and_a_number() {
        assert_eq!(label_for(3), "app-3");
        assert!(is_app_label("app-1"));
        assert!(is_app_label("app-12"));
        for no in ["app-", "app-01", "app-x", "app-1-2", "main", "main-2", "call-1", "xml-console-1", "app", "apps-1", "App-1"] {
            assert!(!is_app_label(no), "{no}");
        }
    }

    #[test]
    fn instances_are_32_lowercase_hex() {
        assert!(valid_instance(I1));
        assert!(!valid_instance(&I1.to_uppercase()));
        assert!(!valid_instance(&I1[..31]));
        assert!(!valid_instance(&format!("{I1}0")));
        assert!(!valid_instance("0123456789abcdef0123456789abcdeg"));
        assert!(!valid_instance("0123456789abcdef.123456789abcdef"));
        assert_eq!(instance_bytes(I1).unwrap()[..3], [0x01, 0x23, 0x45]);
        assert_eq!(instance_bytes("x"), None);
    }

    #[test]
    fn every_instance_has_an_origin_of_its_own() {
        assert_eq!(frame_url(I1, false), format!("webxdc://{I1}.localhost/index.html"));
        assert_eq!(frame_url(I1, true), format!("http://webxdc.{I1}.localhost/index.html"));
        assert_ne!(frame_origin(I1, false), frame_origin(I2, false));
    }

    #[test]
    fn the_chrome_is_told_its_kind_label_and_frame() {
        let p = chrome_path(Kind::Xdc, "app-2", &frame_url(I1, false), I2);
        assert_eq!(p, format!("apphost.html?kind=xdc&label=app-2&frame=webxdc%3A%2F%2F{I1}.localhost%2Findex.html&token={I2}"));
    }

    #[test]
    fn names_stay_inside_the_app() {
        assert_eq!(clean_name("a/./b.js"), Some("a/b.js".into()));
        assert_eq!(clean_name("/index.html"), Some("index.html".into()));
        assert_eq!(clean_name("a//b"), Some("a/b".into()));
        for bad in ["../x", "a/../../x", "", "/", "a\\b", "a\0b", "a?b", "a#b", "a\nb"] {
            assert_eq!(clean_name(bad), None, "{bad:?}");
        }
    }

    #[test]
    fn requests_name_an_instance_and_a_file() {
        let t = |h: &str, p: &str| request_target(h, p);
        assert_eq!(t(&format!("{I1}.localhost"), "/index.html"), Some((I1.into(), "index.html".into())));
        assert_eq!(t(&format!("{I1}.localhost"), "/"), Some((I1.into(), "index.html".into())));
        assert_eq!(t(&format!("{I1}.localhost"), ""), Some((I1.into(), "index.html".into())));
        assert_eq!(t(&format!("{I1}.localhost"), "/img/a%20b.png"), Some((I1.into(), "img/a b.png".into())));
        assert_eq!(t(&format!("{}.LOCALHOST", I1.to_uppercase()), "/x.js"), Some((I1.into(), "x.js".into())));
        assert_eq!(t(&format!("{I1}.localhost"), "/../x"), None);
        assert_eq!(t(&format!("{I1}.localhost"), "/%2e%2e/x"), None);
        assert_eq!(t(&format!("{I1}.localhost"), "/a%5cb"), None);
        assert_eq!(t(&format!("{I1}.localhost"), "/%zz"), None);
        assert_eq!(t("localhost", "/index.html"), None);
        assert_eq!(t("example.org", "/index.html"), None);
        assert_eq!(t(&format!("x.{I1}.localhost"), "/"), None);
    }

    #[test]
    fn types_come_from_the_page_or_the_extension() {
        assert_eq!(mime_for("index.html", ""), "text/html; charset=utf-8");
        assert_eq!(mime_for("a.mjs", ""), "text/javascript; charset=utf-8");
        assert_eq!(mime_for("x.bin", ""), "application/octet-stream");
        assert_eq!(mime_for("x", ""), "application/octet-stream");
        assert_eq!(mime_for("a.png", "image/png"), "image/png");
        assert_eq!(mime_for("a.png", "text/html\r\nX-Evil: 1"), "image/png");
        assert_eq!(mime_for("a.png", "nonsense"), "image/png");
        assert_eq!(mime_for("A.PNG", ""), "image/png");
    }

    #[test]
    fn every_answer_carries_the_policy() {
        let h = xdc_headers();
        assert!(h.contains(&("Content-Security-Policy", XDC_CSP)));
        assert!(h.contains(&("X-Content-Type-Options", "nosniff")));
        assert!(h.contains(&("X-DNS-Prefetch-Control", "off")));
        assert!(XDC_CSP.starts_with("default-src 'self';"));
        assert!(XDC_CSP.contains("connect-src 'self' data: blob:;"));
        assert!(XDC_CSP.ends_with("webrtc 'block'"));
        assert!(!XDC_CSP.contains("http"));
        assert!(XDC_CSP.contains("base-uri 'self';") && XDC_CSP.contains("form-action 'self';"));
    }

    /// The policy Tauri serves every page of ours with (tauri.conf.json):
    /// no page of ours may be framed (a web app's page framing our own,
    /// AUD-N N-5; `frame-ancestors` counts only in a header, not in the
    /// pages' meta), no `<base>`, no form posted elsewhere, no plugin. An
    /// app window's chrome keeps all four through its narrowing.
    #[test]
    fn no_page_of_ours_can_be_framed() {
        let conf = include_str!("../tauri.conf.json");
        let key = "\"csp\": \"";
        let start = conf.find(key).expect("tauri.conf.json has a csp") + key.len();
        let base = &conf[start..start + conf[start..].find('"').unwrap()];
        let chrome = chrome_csp(base, &frame_sources(Kind::Web, I1, false));
        for d in ["frame-ancestors 'none'", "base-uri 'none'", "form-action 'self'", "object-src 'none'"] {
            assert!(base.split(';').any(|x| x.trim() == d), "{base}");
            assert!(chrome.split(';').any(|x| x.trim() == d), "{chrome}");
        }
    }

    #[test]
    fn the_chrome_may_frame_its_instance_alone() {
        let base = "default-src 'self'; style-src 'self' 'unsafe-inline'; frame-src *; child-src *; connect-src 'self' ipc:";
        let csp = chrome_csp(base, &frame_sources(Kind::Xdc, I1, false));
        assert_eq!(
            csp,
            format!("default-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self' ipc:; frame-src webxdc://{I1}.localhost; child-src webxdc://{I1}.localhost")
        );
        assert!(chrome_csp("default-src 'self'", &frame_sources(Kind::Web, I1, true)).ends_with("frame-src https:; child-src https:"));
        assert_eq!(frame_sources(Kind::Xdc, I1, true), format!("http://webxdc.{I1}.localhost"));
    }

    #[test]
    fn web_apps_are_https_pages() {
        assert!(web_url_ok("https://bot.example.org/app?x=1#tgWebAppData=a%3Db"));
        assert!(web_url_ok("https://example.org"));
        assert!(web_url_ok("https://[::1]:8443/"));
        assert!(web_url_ok("https://[::1]/"));
        assert!(web_url_ok("https://example.org:8443/a%20b"));
        assert!(web_url_ok("https://xn--d1acufc.xn--p1ai/"));
        for bad in [
            "http://example.org/",
            "javascript:alert(1)",
            "https://",
            "https:///x",
            "https://user@example.org/",
            "https://a\\@b",
            "https://a%2f@b",
            "https://a%2fb/",
            "https://example.org\\@evil.org/",
            "https://example.org/x\\y",
            "https://a b/",
            "data:text/html,x",
            "https://ex\nample.org/",
            "HTTPS:/x",
            "https://example.org:/",
            "https://example.org:0/",
            "https://example.org:65536/",
            "https://example.org:80:80/",
            "https://a..b/",
            "https://[]/",
            "https://[::1/",
            "https://[::1]x/",
            "https://пример.рф/",
        ] {
            assert!(!web_url_ok(bad), "{bad}");
        }
    }

    #[test]
    fn an_app_window_loads_the_chrome_and_its_own_instance() {
        let x = |u: &str| may_load(u, Kind::Xdc, I1);
        assert!(x("tauri://localhost/apphost.html?kind=xdc&label=app-1"));
        assert!(x("http://tauri.localhost/apphost.html"));
        assert!(x(&format!("webxdc://{I1}.localhost/index.html")));
        assert!(x(&format!("http://webxdc.{I1}.localhost/sub/page.html?a#b")));
        assert!(x(&format!("blob:webxdc://{I1}.localhost/0b6e8a6c")));
        assert!(x("about:blank"));
        assert!(x("about:srcdoc"));
        for no in [
            "tauri://localhost/",
            "tauri://localhost/index.html",
            "tauri://localhost/apphost.html.evil",
            "tauri://localhost.example.org/apphost.html",
            &format!("webxdc://{I2}.localhost/index.html"),
            &format!("webxdc://{I1}.localhost.example.org/"),
            "https://example.org/",
            "http://127.0.0.1:8000/",
            "data:text/html,x",
            "javascript:alert(1)",
            "file:///etc/passwd",
            "blob:https://example.org/1",
        ] {
            assert!(!x(no), "{no}");
        }
        let w = |u: &str| may_load(u, Kind::Web, I1);
        assert!(w("https://example.org/app"));
        assert!(w("tauri://localhost/apphost.html"));
        assert!(!w("http://example.org/"));
        assert!(!w(&format!("webxdc://{I1}.localhost/index.html")));
        assert!(is_chrome("tauri://localhost/apphost.html#x"));
        assert!(!is_chrome("tauri://localhost/apphost.htm"));
    }

    #[test]
    fn one_window_per_instance_and_files_go_with_it() {
        let h = Hosts::new();
        let Opened::New(a) = h.open(I1) else { panic!() };
        assert_eq!(a, "app-1");
        // Not made yet: a second ask gets another number.
        h.made(&a, Entry { instance: I1.into(), kind: Kind::Xdc, opener: "main".into(), token: I2.into(), attached: false, title: "App".into() });
        assert_eq!(h.open(I1), Opened::Existing(a.clone()));
        let Opened::New(b) = h.open(I2) else { panic!() };
        assert_eq!(b, "app-2");
        h.made(&b, Entry { instance: I2.into(), kind: Kind::Web, opener: "main-2".into(), token: I1.into(), attached: true, title: "App".into() });
        h.put_files(I1, vec![("index.html".into(), "".into(), b"<p>".to_vec())]).unwrap();
        assert!(h.has_files(I1));
        assert_eq!(h.file(I1, "index.html").unwrap().mime, "text/html; charset=utf-8");
        assert_eq!(&*h.file(I1, "index.html").unwrap().bytes, b"<p>");
        assert!(h.file(I2, "index.html").is_none());
        assert_eq!(h.opened_by("main"), vec![a.clone()]);
        assert_eq!(h.labels(), vec![a.clone(), b.clone()]);
        // Served only to the window holding the instance, as an xdc app.
        assert!(h.may_serve(&a, I1));
        assert!(!h.may_serve(&a, I2));
        assert!(!h.may_serve(&b, I2));
        assert!(!h.may_serve("main", I1));
        assert!(!h.may_serve("app-9", I1));
        // Each window's own token, and nothing else, opens its two commands.
        assert!(h.token_ok(&a, I2));
        assert!(!h.token_ok(&a, I1));
        assert!(!h.token_ok(&a, ""));
        assert!(!h.token_ok(&a, &I2.to_uppercase()));
        assert!(!h.token_ok(&a, &format!("{I2}0")));
        assert!(!h.token_ok("main", I2));
        assert!(!h.token_ok("app-9", I2));
        assert!(h.is_open(I1));
        assert_eq!(h.remove(&a).unwrap().instance, I1);
        assert!(!h.has_files(I1));
        assert!(h.remove(&a).is_none());
        assert!(!h.may_serve(&a, I1));
        assert!(!h.token_ok(&a, I2), "a window gone has no token");
        // Moved (attached ⇄ window): a new label and token, the files kept.
        h.put_files(I2, vec![("index.html".into(), "".into(), b"x".to_vec())]).unwrap();
        let moved = h.replace(&b, I1.to_uppercase(), false).unwrap();
        assert_ne!(moved, b);
        assert!(h.entry(&b).is_none());
        let e = h.entry(&moved).unwrap();
        assert_eq!((e.instance.as_str(), e.opener.as_str(), e.attached), (I2, "main-2", false));
        assert!(h.has_files(I2));
        assert!(h.replace("app-99", I1.into(), true).is_none());
        assert!(!h.is_open(I1));
        // Labels are never handed out twice.
        let Opened::New(c) = h.open(I1) else { panic!() };
        assert_eq!(c, "app-4", "app-3 went to the move");
    }

    #[test]
    fn an_app_window_is_closed_by_its_opener_alone() {
        let h = Hosts::new();
        let Opened::New(a) = h.open(I1) else { panic!() };
        h.made(&a, Entry { instance: I1.into(), kind: Kind::Xdc, opener: "main".into(), token: I2.into(), attached: false, title: "App".into() });
        assert!(h.may_close(&a, "main"));
        assert!(!h.may_close(&a, "main-2"));
        assert!(!h.may_close("main", "main"));
        h.remove(&a);
        assert!(h.may_close(&a, "main-2"), "a window that is gone is nobody's");
    }

    #[test]
    fn files_are_bounded_and_refused_whole() {
        let h = Hosts::new();
        assert!(h.put_files("nope", vec![]).is_err());
        let err = h.put_files(I1, vec![("a.js".into(), "".into(), vec![1]), ("../b".into(), "".into(), vec![2])]);
        assert!(err.is_err());
        assert!(!h.has_files(I1));
        let big = vec![0u8; MAX_INSTANCE_BYTES / 2];
        h.put_files(I1, vec![("a".into(), "".into(), big.clone())]).unwrap();
        // The same name again replaces it, within the bound.
        h.put_files(I1, vec![("a".into(), "".into(), big.clone())]).unwrap();
        h.put_files(I1, vec![("b".into(), "".into(), big.clone())]).unwrap();
        assert!(h.put_files(I1, vec![("c".into(), "".into(), vec![0])]).is_err());
        assert!(h.file(I1, "c").is_none());
        // Every instance together.
        let full = vec![0u8; MAX_INSTANCE_BYTES];
        for i in 1..4 {
            let id = format!("{i:032x}");
            h.put_files(&id, vec![("a".into(), "".into(), full.clone())]).unwrap();
        }
        assert!(h.put_files(I2, vec![("a".into(), "".into(), vec![0])]).is_err());
        h.drop_files(I1);
        h.put_files(I2, vec![("a".into(), "".into(), vec![0])]).unwrap();
    }

    #[test]
    fn the_registry_survives_a_poisoned_lock() {
        let h = std::sync::Arc::new(Hosts::new());
        let h2 = h.clone();
        let _ = std::thread::spawn(move || {
            let _g = h2.0.lock().unwrap();
            panic!("poison");
        })
        .join();
        assert!(matches!(h.open(I1), Opened::New(_)));
    }

    #[test]
    fn a_chrome_gets_what_was_sent_before_it_attached() {
        let inbox: Inbox<u32> = Inbox::new();
        assert_eq!(inbox.send("app-1", "a".into()), Delivery::Queued);
        assert_eq!(inbox.send("app-1", "b".into()), Delivery::Queued);
        assert_eq!(inbox.attach("app-1", 7), vec!["a".to_owned(), "b".to_owned()]);
        assert_eq!(inbox.send("app-1", "c".into()), Delivery::Now(7));
        assert_eq!(inbox.attach("app-1", 8), Vec::<String>::new());
        assert_eq!(inbox.send("app-1", "d".into()), Delivery::Now(8));
        inbox.forget("app-1");
        for i in 0..MAX_QUEUED {
            assert_eq!(inbox.send("app-1", i.to_string()), Delivery::Queued);
        }
        assert_eq!(inbox.send("app-1", "x".into()), Delivery::Full);
    }

    #[test]
    fn webview2_goes_through_the_blackhole_and_resolves_nothing() {
        let a = webview2_args("http://127.0.0.1:4711");
        assert!(a.contains("--proxy-server=http://127.0.0.1:4711"));
        assert!(a.contains("--host-resolver-rules=\"MAP * ^NOTFOUND\""));
        assert!(a.contains("--force-webrtc-ip-handling-policy=disable_non_proxied_udp"));
        assert!(a.starts_with("--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection "));
        assert!(NO_RTC_SCRIPT.contains("\"RTCPeerConnection\""));
    }

    // The capability files, read as the shell's build reads them: a small
    // JSON reader, since `make test-shell` compiles this file alone.
    #[derive(Debug, Clone, PartialEq)]
    enum J {
        Null,
        Bool(bool),
        Num(f64),
        Str(String),
        Arr(Vec<J>),
        Obj(Vec<(String, J)>),
    }

    fn parse_json(s: &str) -> J {
        fn ws(b: &[u8], i: &mut usize) {
            while *i < b.len() && b[*i].is_ascii_whitespace() {
                *i += 1;
            }
        }
        fn string(b: &[u8], i: &mut usize) -> String {
            assert_eq!(b[*i], b'"');
            *i += 1;
            let mut out = String::new();
            loop {
                let c = b[*i];
                *i += 1;
                match c {
                    b'"' => return out,
                    b'\\' => {
                        let e = b[*i];
                        *i += 1;
                        match e {
                            b'n' => out.push('\n'),
                            b't' => out.push('\t'),
                            b'u' => {
                                let h = std::str::from_utf8(&b[*i..*i + 4]).unwrap();
                                out.push(char::from_u32(u32::from_str_radix(h, 16).unwrap()).unwrap_or('?'));
                                *i += 4;
                            }
                            other => out.push(other as char),
                        }
                    }
                    _ => {
                        // UTF-8 continuation bytes pass through whole.
                        let start = *i - 1;
                        let mut end = *i;
                        while end < b.len() && (b[end] & 0xC0) == 0x80 {
                            end += 1;
                        }
                        out.push_str(std::str::from_utf8(&b[start..end]).unwrap());
                        *i = end;
                    }
                }
            }
        }
        fn value(b: &[u8], i: &mut usize) -> J {
            ws(b, i);
            match b[*i] {
                b'{' => {
                    *i += 1;
                    let mut v = Vec::new();
                    loop {
                        ws(b, i);
                        if b[*i] == b'}' {
                            *i += 1;
                            return J::Obj(v);
                        }
                        let k = string(b, i);
                        ws(b, i);
                        assert_eq!(b[*i], b':');
                        *i += 1;
                        v.push((k, value(b, i)));
                        ws(b, i);
                        if b[*i] == b',' {
                            *i += 1;
                        }
                    }
                }
                b'[' => {
                    *i += 1;
                    let mut v = Vec::new();
                    loop {
                        ws(b, i);
                        if b[*i] == b']' {
                            *i += 1;
                            return J::Arr(v);
                        }
                        v.push(value(b, i));
                        ws(b, i);
                        if b[*i] == b',' {
                            *i += 1;
                        }
                    }
                }
                b'"' => J::Str(string(b, i)),
                b't' => {
                    *i += 4;
                    J::Bool(true)
                }
                b'f' => {
                    *i += 5;
                    J::Bool(false)
                }
                b'n' => {
                    *i += 4;
                    J::Null
                }
                _ => {
                    let start = *i;
                    while *i < b.len() && (b[*i].is_ascii_digit() || matches!(b[*i], b'-' | b'+' | b'.' | b'e' | b'E')) {
                        *i += 1;
                    }
                    J::Num(std::str::from_utf8(&b[start..*i]).unwrap().parse().unwrap())
                }
            }
        }
        let mut i = 0;
        value(s.as_bytes(), &mut i)
    }

    fn get<'a>(j: &'a J, key: &str) -> Option<&'a J> {
        match j {
            J::Obj(v) => v.iter().find(|(k, _)| k == key).map(|(_, v)| v),
            _ => None,
        }
    }

    fn strings(j: Option<&J>) -> Vec<String> {
        match j {
            Some(J::Arr(v)) => v
                .iter()
                .map(|x| match x {
                    J::Str(s) => s.clone(),
                    // A permission with a scope names its identifier.
                    o => match get(o, "identifier") {
                        Some(J::Str(s)) => s.clone(),
                        _ => panic!("unexpected entry {o:?}"),
                    },
                })
                .collect(),
            None => Vec::new(),
            Some(o) => panic!("not a list: {o:?}"),
        }
    }

    /// Tauri's window glob: `*` any run of characters.
    fn glob(pattern: &str, text: &str) -> bool {
        match pattern.split_once('*') {
            None => pattern == text,
            Some((head, tail)) => {
                text.starts_with(head) && (0..=text.len() - head.len()).any(|k| text.is_char_boundary(head.len() + k) && glob(tail, &text[head.len() + k..]))
            }
        }
    }

    fn capabilities() -> Vec<(String, J)> {
        // cargo's crate directory where cargo built this; else the path rustc
        // was given (`make test-shell`, from the checkout's root).
        let dir = match option_env!("CARGO_MANIFEST_DIR") {
            Some(crate_dir) => std::path::Path::new(crate_dir).join("capabilities"),
            None => std::path::Path::new(file!()).parent().unwrap().join("../capabilities"),
        };
        let mut out = Vec::new();
        for e in std::fs::read_dir(&dir).unwrap_or_else(|e| panic!("{}: {e}", dir.display())) {
            let path = e.unwrap().path();
            if path.extension().is_some_and(|x| x == "json") {
                let text = std::fs::read_to_string(&path).unwrap();
                out.push((path.file_name().unwrap().to_string_lossy().into_owned(), parse_json(&text)));
            }
        }
        assert!(out.len() >= 4, "the capability files were not found");
        out
    }

    #[test]
    fn an_app_window_is_granted_its_three_tokened_commands_and_nothing_else() {
        let caps = capabilities();
        let (_, app) = caps.iter().find(|(n, _)| n == "apphost.json").expect("capabilities/apphost.json");
        assert_eq!(strings(get(app, "webviews")), vec!["app-*".to_owned()]);
        let mut perms = strings(get(app, "permissions"));
        perms.sort();
        assert_eq!(perms, vec!["allow-apphost-attach".to_owned(), "allow-apphost-post".to_owned(), "allow-apphost-window".to_owned()]);
        assert!(get(app, "windows").is_none(), "no window globs");
        assert!(get(app, "remote").is_none(), "no remote origins");
        // No other capability reaches an app window, by window or webview glob.
        for (name, cap) in &caps {
            if name == "apphost.json" {
                continue;
            }
            for g in strings(get(cap, "windows")).iter().chain(strings(get(cap, "webviews")).iter()) {
                for label in ["app-1", "app-42", "app-"] {
                    assert!(!glob(g, label), "{name}: {g} matches the app window {label}");
                }
            }
            assert!(!strings(get(cap, "permissions")).iter().any(|p| p == "allow-apphost-post" || p == "allow-apphost-attach" || p == "allow-apphost-window"), "{name}");
            // Every capability by webview label: a window label reaches any
            // child webview made in that window (an attached app in a page
            // window would get the page's capability).
            assert!(get(cap, "windows").is_none(), "{name}: granted by window label; use webviews");
            assert!(!strings(get(cap, "webviews")).is_empty(), "{name}: names no webview");
        }
        // The page windows open, feed, talk to and close them.
        let (_, default) = caps.iter().find(|(n, _)| n == "default.json").unwrap();
        let perms = strings(get(default, "permissions"));
        for p in ["allow-apphost-files", "allow-apphost-open", "allow-apphost-send", "allow-apphost-close", "allow-apphost-forget", "allow-apphost-forget-all"] {
            assert!(perms.iter().any(|x| x == p), "default.json lacks {p}");
        }
        assert!(glob("main-*", "main-2") && !glob("main-*", "app-2") && glob("*", "app-2") && glob("a*-*", "app-2"));
    }

    #[test]
    fn a_forgotten_app_gets_a_fresh_directory() {
        assert_eq!(data_dir_name(I1, 0), I1);
        assert_eq!(data_dir_name(I1, 3), format!("{I1}.3"));
        assert_eq!(data_entry(I1), Some((I1.to_owned(), Some(0))));
        assert_eq!(data_entry(&format!("{I1}.3")), Some((I1.to_owned(), Some(3))));
        assert_eq!(data_entry(&format!("{I1}.gen")), Some((I1.to_owned(), None)));
        for no in ["x", "x.gen", &format!("{I1}.03"), &format!("{I1}."), &format!("{I1}.a"), &format!("{I1}.1.2")] {
            assert_eq!(data_entry(no), None, "{no}");
        }
    }

    #[test]
    fn tokens_compare_whole() {
        assert!(same_token(I1, I1));
        assert!(!same_token(I1, I2));
        assert!(!same_token(I1, &I1[..31]));
        assert!(!same_token("", I1));
        assert!(same_token("", ""));
        assert!(same_secret(I1, I1) && !same_secret(I1, I2) && !same_secret(I1, ""));
        assert!(!same_secret("", ""), "an empty secret matches nothing");
        assert!(valid_token(I1) && !valid_token("") && !valid_token(&I1.to_uppercase()));
    }

    #[test]
    fn percent_coding_round_trips() {
        assert_eq!(percent_encode("a b/c?d"), "a%20b%2Fc%3Fd");
        assert_eq!(percent_decode("a%20b%2Fc").as_deref(), Some("a b/c"));
        assert_eq!(percent_decode("%e2%82%ac").as_deref(), Some("€"));
        assert_eq!(percent_decode("%ff"), None);
        assert_eq!(percent_decode("%2"), None);
    }
}
