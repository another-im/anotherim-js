//! Which pages the desktop shell lets have the microphone and the camera.
//!
//! The page records voice messages and video messages itself, with
//! `getUserMedia` and `MediaRecorder` (ui/src/state/voice-recorder.ts). On
//! Linux the webview is WebKitGTK, and WebKitGTK asks its embedder about
//! every capture with a `permission-request`; wry answers none, and one left
//! unanswered is denied -- so the record button said "Microphone access is
//! off for another.im." with no way to turn it on. `app.rs` answers it:
//! granted for the app's own page, the bundle Tauri serves from its own
//! origin, and refused for anything else the window might be navigated to.
//! There is no prompt of our own, as the Qt client has none: the app is the
//! one that asks for the microphone, and the press on the record button is
//! the person asking. (Android's WebView asks through wry's chrome client,
//! which requests RECORD_AUDIO and CAMERA at run time; macOS and Windows
//! ask in their own way.)
//!
//! Plain `std`, tested under `make test-shell` without a webview.

/// The origins the app's own page is served from: Tauri's custom protocol
/// on Linux and macOS, and its `http(s)://tauri.localhost` form elsewhere.
pub const OWN_ORIGINS: [&str; 3] = ["tauri://localhost", "http://tauri.localhost", "https://tauri.localhost"];

/// Whether a page at `uri` may open the microphone and the camera: only
/// the app's own, compared by origin, so neither a look-alike host
/// (`tauri://localhost.example`) nor a user part (`tauri://localhost@x`)
/// passes for it.
pub fn may_capture(uri: &str) -> bool {
    match origin(uri) {
        Some(o) => OWN_ORIGINS.iter().any(|own| o.eq_ignore_ascii_case(own)),
        None => false,
    }
}

/// `scheme://authority` of a URI, without the path, query or fragment.
fn origin(uri: &str) -> Option<&str> {
    let at = uri.find("://")?;
    let rest = &uri[at + 3..];
    let end = rest.find(['/', '?', '#']).unwrap_or(rest.len());
    Some(&uri[..at + 3 + end])
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_apps_own_page_may_capture() {
        assert!(may_capture("tauri://localhost"));
        assert!(may_capture("tauri://localhost/"));
        assert!(may_capture("tauri://localhost/index.html?backend=x#chat"));
        assert!(may_capture("http://tauri.localhost/index.html"));
        assert!(may_capture("https://tauri.localhost/"));
        assert!(may_capture("TAURI://LOCALHOST/"));
    }

    #[test]
    fn any_other_page_may_not() {
        assert!(!may_capture("https://example.org/"));
        assert!(!may_capture("tauri://localhost.example.org/"));
        assert!(!may_capture("tauri://localhost@example.org/"));
        assert!(!may_capture("tauri://localhost:8080/"));
        assert!(!may_capture("http://localhost/"));
        assert!(!may_capture("http://tauri.localhost.example/"));
        assert!(!may_capture("about:blank"));
        assert!(!may_capture(""));
        assert!(!may_capture("file:///home/me/page.html"));
    }
}
