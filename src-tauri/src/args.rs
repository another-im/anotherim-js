//! The arguments every start of the backend gets, with nothing of Tauri in
//! them so `make test-shell` compiles this file alone, as it does loopback.rs.
//!
//! `-app-name another-im-js` names the product: since 0.14 every client keeps
//! its profile under `<base>/libtacky/<product>` (the user's ruling, relayed
//! 2026-09-25; no migration, the person logs in again), so on a desktop taco
//! computes `~/.config/libtacky/another-im-js`, `~/.local/share/libtacky/another-im-js`
//! and `~/.cache/libtacky/another-im-js` from it, and the Qt client is no longer
//! sharing a store with this shell. On Android, where the directories are
//! named outright (`app.rs`, `android_dirs`), the same segment is added by
//! hand, `PRODUCT_SEGMENT`.

/// The product's name on the backend, and the segment under `libtacky/`.
pub const APP_NAME: &str = "another-im-js";
pub const PRODUCT_SEGMENT: &str = "libtacky/another-im-js";

/// **`-transient 0` is the important one.** `taco_type`'s `-transient` option
/// defaults to **1**, which puts every store in a temporary directory that
/// vanishes with the process. Then the product, then what this client is on
/// the wire: the XMPP resource "another.im (Js)" and the disco identity type
/// (another-libtacky/README.md), a phone on Android, a pc elsewhere; the browser
/// build says `web` (worker/web/tacky-worker.js).
///
/// `-transfer builtin`: Tacky moves the bytes of every HTTP transfer itself,
/// over rustls with the account's certificate answers -- its own downloads
/// and uploads, and the page's (`http upload` / `http download`, which
/// ui/src/protocol/http.ts routes to the backend in this shell). It is the
/// taco's default; named so nothing here depends on that. The shell has no
/// HTTP client of its own.
pub fn fixed_backend_args(client_form: &str) -> Vec<String> {
    [
        "-transient",
        "0",
        "-app-name",
        APP_NAME,
        "-client-name",
        "another.im (Js)",
        "-client-form",
        client_form,
        "-transfer",
        "builtin",
    ]
    .map(str::to_owned)
    .to_vec()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_store_is_kept_and_the_product_is_named_before_the_identity() {
        let args = fixed_backend_args("pc");
        assert_eq!(
            args,
            [
                "-transient",
                "0",
                "-app-name",
                "another-im-js",
                "-client-name",
                "another.im (Js)",
                "-client-form",
                "pc",
                "-transfer",
                "builtin"
            ]
        );
        assert_eq!(fixed_backend_args("phone")[7], "phone");
        assert_eq!(PRODUCT_SEGMENT, format!("libtacky/{APP_NAME}"));
    }
}
