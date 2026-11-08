//! Which addresses a page window may load: the app's own page and nothing
//! else (`app.rs` refuses every other navigation of every webview, and
//! says so on stderr).
//!
//! The page never navigates away from itself on purpose: a link goes to
//! the system's browser (`links.rs`), a file the page saves goes through
//! the shell (`files.rs`). But a webview's own default actions do: a link
//! or a file dropped on a part of the page that does not take it is
//! loaded in the window, which is what a PDF dragged from the GNOME desktop
//! did (the user, 2026-10-16: "the another.im window disappears and there
//! is a 'Error opening file /home/ann/Desktop/toenx.pdf: No such file or
//! directory'"): WebKitGTK loaded `file:///home/ann/Desktop/toenx.pdf`,
//! which inside the Flatpak is not there, and WebKit's error page took the
//! app's place in the window. The page guards against that itself
//! (`ui/src/state/file-drop.ts`); this is the shell's half, for anything
//! the page did not foresee.
//!
//! The app's own origins are `media_permission.rs`'s three, compared the
//! same way, by origin: Tauri's custom protocol on Linux and macOS and its
//! `http(s)://tauri.localhost` form on Windows and Android. Beside them an
//! object URL the page made (`blob:` over its own origin) and an empty
//! frame (`about:blank`, `about:srcdoc`), which load nothing from outside.
//!
//! Plain `std`, tested alone under `make test-shell`.

/// The origins the app's own page is served from (`media_permission.rs`).
const OWN_ORIGINS: [&str; 3] = ["tauri://localhost", "http://tauri.localhost", "https://tauri.localhost"];

/// Whether a page window may load `uri`.
pub fn may_load(uri: &str) -> bool {
    if uri.eq_ignore_ascii_case("about:blank") || uri.eq_ignore_ascii_case("about:srcdoc") {
        return true;
    }
    let inner = match uri.get(..5) {
        Some(p) if p.eq_ignore_ascii_case("blob:") => &uri[5..],
        _ => uri,
    };
    match origin(inner) {
        Some(o) => OWN_ORIGINS.iter().any(|own| o.eq_ignore_ascii_case(own)),
        None => false,
    }
}

/// The `Access-Control-Allow-Origin` the shell's own schemes answer a
/// request with (`app.rs`'s `tackyvideo`): the request's `Origin` when it
/// is one of the app's own, so the page (`tauri://localhost`, another
/// scheme than `tackyvideo://localhost`, or `http://tauri.localhost` beside
/// `http://tackyvideo.localhost`) may read the answer and its headers;
/// nothing for any other origin, and nothing for a request without one,
/// which no browser makes across origins (review 2026-11-08 N3, in place
/// of `*`).
pub fn cors_origin(origin: Option<&str>) -> Option<&str> {
    let origin = origin?;
    OWN_ORIGINS.iter().any(|own| origin.eq_ignore_ascii_case(own)).then_some(origin)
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
    fn only_the_apps_own_origin_may_read_the_shells_schemes() {
        assert_eq!(cors_origin(Some("tauri://localhost")), Some("tauri://localhost"));
        assert_eq!(cors_origin(Some("http://tauri.localhost")), Some("http://tauri.localhost"));
        assert_eq!(cors_origin(Some("https://tauri.localhost")), Some("https://tauri.localhost"));
        for other in ["null", "", "https://example.org", "tauri://localhost.example.org", "http://tauri.localhost:8080", "tackyvideo://localhost", "file://"] {
            assert_eq!(cors_origin(Some(other)), None, "{other}");
        }
        assert_eq!(cors_origin(None), None);
    }

    #[test]
    fn the_apps_own_pages_load() {
        assert!(may_load("tauri://localhost"));
        assert!(may_load("tauri://localhost/"));
        assert!(may_load("tauri://localhost/index.html?window=2&acc=a%40b#chat"));
        assert!(may_load("tauri://localhost/console.html?acc=a%40b"));
        assert!(may_load("http://tauri.localhost/"));
        assert!(may_load("https://tauri.localhost/index.html"));
        assert!(may_load("TAURI://LOCALHOST/"));
        assert!(may_load("blob:tauri://localhost/0b6e8a6c-1f7e-4a8e-9a39-3c3f0f5b8e12"));
        assert!(may_load("about:blank"));
    }

    #[test]
    fn a_dropped_file_or_anything_elsewhere_does_not() {
        assert!(!may_load("file:///home/ann/Desktop/toenx.pdf"));
        assert!(!may_load("file:///run/user/1000/doc/abc/toenx.pdf"));
        assert!(!may_load("https://example.org/"));
        assert!(!may_load("tauri://localhost.example.org/"));
        assert!(!may_load("tauri://localhost@example.org/"));
        assert!(!may_load("blob:https://example.org/0b6e8a6c"));
        assert!(!may_load("data:text/html,<script>1</script>"));
        assert!(!may_load("javascript:alert(1)"));
        assert!(!may_load("about:config"));
        assert!(!may_load(""));
    }
}
