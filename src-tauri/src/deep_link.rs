//! An `xmpp:` or a `tg:` URI the system handed the app: a link clicked in a
//! browser or another program. A `tg:` one comes only where the user chose
//! this app for Telegram links (telegram_links.rs); an `xmpp:` one is what the desktop entry's `MimeType=x-scheme-handler/xmpp`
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

/// Whether `arg` is a URI the page may be handed: one of the schemes, in
/// any case, something after it, and no whitespace or control character, which a URI never
/// carries raw.
pub fn is_link(arg: &str) -> bool {
    arg.len() <= MAX_URI && has_link_scheme(arg) && !arg.ends_with(':') && !arg.chars().any(|c| c.is_whitespace() || c.is_control())
}

/// Whether `arg` starts with the `xmpp:` or the `tg:` scheme, in any case: a link for the
/// page or none at all, but never an argument for the backend, even one too
/// long or too odd to hand the page.
pub fn has_link_scheme(arg: &str) -> bool {
    ["xmpp:", "tg:"].iter().any(|scheme| arg.get(..scheme.len()).is_some_and(|s| s.eq_ignore_ascii_case(scheme)))
}

/// The first such URI among `args`.
pub fn link_in<I, S>(args: I) -> Option<String>
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    args.into_iter().find(|a| is_link(a.as_ref())).map(|a| a.as_ref().to_owned())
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
        assert_eq!(link_in(args).as_deref(), Some("XMPP:room@conference.example.org?join"));
        assert_eq!(link_in(["--debug-level", "debug"]), None);
    }

    #[test]
    fn a_telegram_link_is_one_too() {
        assert_eq!(link_in(["--url", "tg://resolve?domain=durov"]).as_deref(), Some("tg://resolve?domain=durov"));
        assert!(is_link("TG:resolve?domain=durov"));
        assert!(!is_link("tg:"));
        assert!(!is_link("tg://resolve?domain=durov --evil"));
        assert!(!is_link(&format!("tg://{}", "a".repeat(MAX_URI))));
        assert!(!is_link("tgx://resolve"));
        assert!(!is_link("https://t.me/durov"));
    }

    #[test]
    fn refuses_what_is_not_one() {
        assert!(!is_link("xmpp:"));
        assert!(!is_link("https://example.org"));
        assert!(!is_link("xmpp:a@b.org?message;body=hi there"));
        assert!(!is_link("xmpp:a@b.org\n--evil"));
        assert!(!is_link(&format!("xmpp:{}", "a".repeat(MAX_URI))));
        assert!(is_link("xmpp:a@b.org?message;body=hi%20there"));
    }

    #[test]
    fn a_link_too_long_for_the_page_is_still_no_backend_argument() {
        let long = format!("xmpp:{}", "a".repeat(MAX_URI));
        assert!(!is_link(&long));
        assert!(has_link_scheme(&long));
        assert!(has_link_scheme("XMPP:a@b.org?message;body=hi there"));
        assert!(!has_link_scheme("--debug-level"));
        assert!(!has_link_scheme("xmpp"));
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
        assert!(is_link("xmpp:john%5C20doe@example.com"));
        assert!(is_link("xmpp:%D0%B8%D0%B2%D0%B0%D0%BD@%D0%BF%D1%80%D0%B8%D0%BC%D0%B5%D1%80.%D1%80%D1%84"));
        assert!(is_link("xmpp:\u{438}\u{432}\u{430}\u{43d}@example.com?message"));
        assert!(is_link("xmpp:room@muc.example/Ann%20B"));
        // The report's trailing space, a raw inner space, NUL and NEL are
        // refused; a zero-width space is neither whitespace nor a control
        // to Rust and passes (the page's parser judges the JID).
        assert!(!is_link("xmpp:username@jabber.fr "));
        assert!(!is_link("xmpp:room@muc.example/Ann B"));
        assert!(!is_link("xmpp:a\u{0}b@example.com"));
        assert!(!is_link("xmpp:a@example.com\u{85}"));
        assert!(is_link("xmpp:a\u{200b}b@example.com"));
        assert_eq!(link_in(["xmpp:username@jabber.fr ", "xmpp:o%5C27brien@example.com"]).as_deref(), Some("xmpp:o%5C27brien@example.com"));
    }

    #[test]
    fn hands_the_uri_over_once() {
        put("xmpp:a@b.org".into());
        put("xmpp:c@d.org".into());
        assert_eq!(take().as_deref(), Some("xmpp:c@d.org"));
        assert_eq!(take(), None);
    }
}
