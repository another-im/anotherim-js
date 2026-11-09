//! A link the page asks the shell to open: an address in a message, or one
//! of the page's own (ui/src/state/links.ts). The `link_open` command is in
//! `sso.rs`, beside `sso_open`; this is its check and its opener, with
//! nothing of Tauri in it, so `make test-shell` compiles this file alone.
//!
//! The webview cannot open one itself: WebKitGTK answers `window.open` and
//! a `target="_blank"` link with nothing unless the embedder handles the
//! `create` signal, and `app.rs` does not; a link without a target would
//! load the address into the app's own window. So the page takes every
//! click and asks for this, and the address goes to the platform's opener
//! (`opener.rs`: the portal or `xdg-open`, `open`, Windows' ShellExecuteExW),
//! as `sso_open`'s and `file_open`'s do.
//!
//! The check is narrow on purpose: the address is a remote sender's, and
//! the opener runs what it is given. Only `http://`, `https://`,
//! `mailto:` and a `tel:` of digits alone (a profile card's phone) -- never `file:`, a `.desktop` file's `Exec=`, a custom scheme
//! some installed program claims, or anything starting with `-` that an
//! opener could read as an option. No whitespace or control characters
//! either, which a URL never carries raw and an argument should not, and a
//! bound on the length. The Android app does not come here: its links go
//! through `AndroidShell.openLink` (MainActivity.kt), an ACTION_VIEW intent
//! with the same check.

use std::borrow::Cow;

/// Longer than any address a person pastes; anything past it is not one.
pub const MAX_URL: usize = 8192;

/// `url` when it is one the shell opens, or why not. A `tel:` comes back with
/// its scheme in lower case: some openers match schemes case-sensitively
/// (the audit of 2026-10-27 final, #21).
pub fn openable(url: &str) -> Result<Cow<'_, str>, String> {
    if url.is_empty() || url.len() > MAX_URL {
        return Err("not a link".into());
    }
    if url.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return Err("not a link".into());
    }
    let lower = url.get(..8).unwrap_or(url).to_ascii_lowercase();
    let web = lower.starts_with("https://") || lower.starts_with("http://");
    let mail = lower.starts_with("mailto:");
    if lower.starts_with("tel:") {
        // Digits, a + in front at most: nothing an opener could read otherwise.
        let number = url["tel:".len()..].strip_prefix('+').unwrap_or(&url["tel:".len()..]);
        if number.is_empty() || number.len() > 32 || !number.bytes().all(|b| b.is_ascii_digit()) {
            return Err("a tel link is digits alone".into());
        }
        if url.starts_with("tel:") {
            return Ok(Cow::Borrowed(url));
        }
        return Ok(Cow::Owned(format!("tel:{}", &url["tel:".len()..])));
    }
    if !(web || mail) {
        return Err("only http, https, mailto and tel links are opened".into());
    }
    if web {
        // A host, not `https:///etc/passwd` or `http://` alone.
        let rest = &url[url.find("://").map(|i| i + 3).unwrap_or(url.len())..];
        let host = rest.split(['/', '?', '#']).next().unwrap_or("");
        if host.is_empty() {
            return Err("a link with no host".into());
        }
    } else if url.len() <= "mailto:".len() {
        return Err("a mailto link with no address".into());
    }
    Ok(Cow::Borrowed(url))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn web_and_mail_addresses_are_opened() {
        for url in [
            "https://another.im/",
            "http://example.com/a?b=c&d=e#f",
            "HTTPS://EXAMPLE.COM/",
            "https://xn--e1afmkfd.xn--p1ai/",
            "https://[::1]:8080/",
            "mailto:ann@example.com",
            "mailto:ann@example.com?subject=hi",
            "tel:+37255550101",
            "tel:112",
        ] {
            assert_eq!(openable(url).as_deref(), Ok(url), "{url}");
        }
    }

    #[test]
    fn the_address_a_message_link_hands_over_is_opened_as_given() {
        // The page hands over the URL parser's href: a Cyrillic path or host
        // percent-encoded or in punycode, never a raw space (linkify.ts).
        for url in [
            "https://ru.wikipedia.org/wiki/%D0%9C%D0%BE%D1%81%D0%BA%D0%B2%D0%B0",
            "https://example.com/item/18417745",
            "https://example.com/item/18417745?q=%D1%91%D0%B6&lang=ru",
        ] {
            assert_eq!(openable(url).as_deref(), Ok(url), "{url}");
        }
        assert!(openable("https://example.com/item/18417745 \u{43d}\u{443}").is_err());
        assert!(openable("https://example.com/item/18417745\u{a0}\u{43d}\u{443}").is_err());
    }

    #[test]
    fn a_tel_scheme_in_upper_case_is_handed_on_in_lower_case() {
        assert_eq!(openable("TEL:+15550100").as_deref(), Ok("tel:+15550100"));
        assert_eq!(openable("Tel:112").as_deref(), Ok("tel:112"));
        assert!(openable("TEL:+1 555").is_err());
    }

    #[test]
    fn a_tel_link_is_digits_alone() {
        for url in ["tel:", "tel:+", "tel:+372 5555", "tel:+372-5555", "tel:*123#", "tel:1;phone-context=x", "tel:++1", "tel:123456789012345678901234567890123"] {
            assert!(openable(url).is_err(), "{url}");
        }
    }

    #[test]
    fn every_other_scheme_is_refused() {
        for url in [
            "javascript:alert(1)",
            "file:///etc/passwd",
            "data:text/html,<script>",
            "xmpp:ann@example.com",
            "ftp://example.com/",
            "steam://run/1",
            "-https://example.com",
            "--help",
            "/usr/bin/xterm",
            "example.com",
        ] {
            assert!(openable(url).is_err(), "{url}");
        }
    }

    #[test]
    fn an_address_with_no_host_or_no_mailbox_is_refused() {
        for url in ["https://", "http:///etc/passwd", "https://?q", "mailto:"] {
            assert!(openable(url).is_err(), "{url}");
        }
    }

    #[test]
    fn whitespace_controls_and_great_lengths_are_refused() {
        for url in ["https://example.com/a b", "https://example.com/\n", "https://example.com/\u{0}", "https://example.com/\t", ""] {
            assert!(openable(url).is_err(), "{url:?}");
        }
        let long = format!("https://example.com/{}", "a".repeat(MAX_URL));
        assert!(openable(&long).is_err());
    }
}
