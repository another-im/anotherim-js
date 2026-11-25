//! An `xmpp:` URI the system handed the app: a link clicked in a browser or
//! another program, which the desktop entry's `MimeType=x-scheme-handler/xmpp`
//! sends here as `anotherim xmpp:...` (`flatpak/im.another.messenger.desktop`)
//! and Windows' `Software\Classes\xmpp` as `anotherim.exe "xmpp:..."`
//! (url_scheme.rs).
//!
//! macOS hands it over differently: the bundle declares the scheme
//! (Info.plist's CFBundleURLTypes) and the link comes as an Apple Event,
//! `RunEvent::Opened` (`app.rs`), never among the arguments.
//!
//! The first instance finds it among its own arguments; a second launch
//! finds the first one running, and the single-instance plugin hands that
//! one the second's arguments (`app.rs`). Either way the URI is kept here
//! until the page takes it (`deep_link_take`), since the page may not be up
//! yet, and the page is told one is waiting (`DEEP_LINK_EVENT`) when it is.
//! What it means is the page's to decide (ui/src/state/deep-link.ts), and
//! anything that acts for the user is asked about there first.
//!
//! Plain `std`, so `make test-shell` compiles it alone.

use std::sync::Mutex;

/// The event that says a URI is waiting; its payload is nothing.
pub const DEEP_LINK_EVENT: &str = "deep-link";

/// Longer than any link a person follows; anything past it is not one.
pub const MAX_URI: usize = 8192;

static PENDING: Mutex<Option<String>> = Mutex::new(None);

/// Whether `arg` is an `xmpp:` URI the page may be handed: the scheme, in
/// any case, and no whitespace or control character, which a URI never
/// carries raw.
pub fn is_xmpp_uri(arg: &str) -> bool {
    arg.len() > 5 && arg.len() <= MAX_URI && has_xmpp_scheme(arg) && !arg.chars().any(|c| c.is_whitespace() || c.is_control())
}

/// Whether `arg` starts with the `xmpp:` scheme, in any case: a link for the
/// page or none at all, but never an argument for the backend, even one too
/// long or too odd to hand the page.
pub fn has_xmpp_scheme(arg: &str) -> bool {
    arg.get(..5).is_some_and(|s| s.eq_ignore_ascii_case("xmpp:"))
}

/// The first `xmpp:` URI among `args`.
pub fn xmpp_uri_in<I, S>(args: I) -> Option<String>
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    args.into_iter().find(|a| is_xmpp_uri(a.as_ref())).map(|a| a.as_ref().to_owned())
}

/// Keep `uri` for the page; a newer one replaces an older one not yet taken.
pub fn put(uri: String) {
    if let Ok(mut p) = PENDING.lock() {
        *p = Some(uri);
    }
}

/// The URI waiting for the page, once.
pub fn take() -> Option<String> {
    PENDING.lock().ok().and_then(|mut p| p.take())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_the_uri_among_the_arguments() {
        let args = ["--background", "XMPP:room@conference.example.org?join", "xmpp:b@example.org"];
        assert_eq!(xmpp_uri_in(args).as_deref(), Some("XMPP:room@conference.example.org?join"));
        assert_eq!(xmpp_uri_in(["--debug-level", "debug"]), None);
    }

    #[test]
    fn refuses_what_is_not_one() {
        assert!(!is_xmpp_uri("xmpp:"));
        assert!(!is_xmpp_uri("https://example.org"));
        assert!(!is_xmpp_uri("xmpp:a@b.org?message;body=hi there"));
        assert!(!is_xmpp_uri("xmpp:a@b.org\n--evil"));
        assert!(!is_xmpp_uri(&format!("xmpp:{}", "a".repeat(MAX_URI))));
        assert!(is_xmpp_uri("xmpp:a@b.org?message;body=hi%20there"));
    }

    #[test]
    fn a_link_too_long_for_the_page_is_still_no_backend_argument() {
        let long = format!("xmpp:{}", "a".repeat(MAX_URI));
        assert!(!is_xmpp_uri(&long));
        assert!(has_xmpp_scheme(&long));
        assert!(has_xmpp_scheme("XMPP:a@b.org?message;body=hi there"));
        assert!(!has_xmpp_scheme("--debug-level"));
        assert!(!has_xmpp_scheme("xmpp"));
    }

    #[test]
    fn the_mac_bundle_declares_the_scheme() {
        let plist = include_str!("../Info.plist");
        let types = plist.split("<key>CFBundleURLTypes</key>").nth(1).expect("CFBundleURLTypes in Info.plist");
        let schemes = types.split("<key>CFBundleURLSchemes</key>").nth(1).expect("CFBundleURLSchemes");
        let array = &schemes[..schemes.find("</array>").expect("the schemes' array")];
        assert!(array.contains("<string>xmpp</string>"), "{array}");
    }

    #[test]
    fn special_jids_pass_percent_encoded_and_never_raw_with_spaces() {
        // XEP-0106 escapes, Cyrillic and an occupant with a space, as RFC 5122 encodes them.
        assert!(is_xmpp_uri("xmpp:john%5C20doe@example.com"));
        assert!(is_xmpp_uri("xmpp:%D0%B8%D0%B2%D0%B0%D0%BD@%D0%BF%D1%80%D0%B8%D0%BC%D0%B5%D1%80.%D1%80%D1%84"));
        assert!(is_xmpp_uri("xmpp:\u{438}\u{432}\u{430}\u{43d}@example.com?message"));
        assert!(is_xmpp_uri("xmpp:room@muc.example/Ann%20B"));
        // The report's trailing space, a raw inner space, NUL and NEL are
        // refused; a zero-width space is neither whitespace nor a control
        // to Rust and passes (the page's parser judges the JID).
        assert!(!is_xmpp_uri("xmpp:username@jabber.fr "));
        assert!(!is_xmpp_uri("xmpp:room@muc.example/Ann B"));
        assert!(!is_xmpp_uri("xmpp:a\u{0}b@example.com"));
        assert!(!is_xmpp_uri("xmpp:a@example.com\u{85}"));
        assert!(is_xmpp_uri("xmpp:a\u{200b}b@example.com"));
        assert_eq!(xmpp_uri_in(["xmpp:username@jabber.fr ", "xmpp:o%5C27brien@example.com"]).as_deref(), Some("xmpp:o%5C27brien@example.com"));
    }

    #[test]
    fn hands_the_uri_over_once() {
        put("xmpp:a@b.org".into());
        put("xmpp:c@d.org".into());
        assert_eq!(take().as_deref(), Some("xmpp:c@d.org"));
        assert_eq!(take(), None);
    }
}
