//! The arguments every start of the backend gets, with nothing of Tauri in
//! them so `make test-shell` compiles this file alone, as it does loopback.rs.
//!
//! `-app-name another-im-js` names the product: since 0.14 every client keeps
//! its profile under `<base>/tacky/<product>` (the user's ruling, relayed
//! 2026-09-25; no migration, the person logs in again), so on a desktop taco
//! computes `~/.config/tacky/another-im-js`, `~/.local/share/tacky/another-im-js`
//! and `~/.cache/tacky/another-im-js` from it, and the Qt client is no longer
//! sharing a store with this shell. On Android, where the directories are
//! named outright (`app.rs`, `android_dirs`), the same segment is added by
//! hand, `PRODUCT_SEGMENT`.

/// The product's name on the backend, and the segment under `tacky/`.
pub const APP_NAME: &str = "another-im-js";
pub const PRODUCT_SEGMENT: &str = "tacky/another-im-js";

/// Whether this build carries the wallet module (`--features wallet`, which
/// the Makefile adds when MODULES is `all` or names the wallet): only then
/// does `app.rs` name the wallet engine to the backend.
pub const WALLET_MODULE: bool = cfg!(feature = "wallet");

/// **`-transient 0` is the important one.** `taco_type`'s `-transient` option
/// defaults to **1**, which puts every store in a temporary directory that
/// vanishes with the process. Then the product, then what this client is on
/// the wire: the XMPP resource "another.im (Js)" and the disco identity type
/// (another-tacky/README.md), a phone on Android, a pc elsewhere; the browser
/// build says `web` (worker/web/tacky-worker.js).
pub fn fixed_backend_args(client_form: &str) -> Vec<String> {
    ["-transient", "0", "-app-name", APP_NAME, "-client-name", "another.im (Js)", "-client-form", client_form]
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
            ["-transient", "0", "-app-name", "another-im-js", "-client-name", "another.im (Js)", "-client-form", "pc"]
        );
        assert_eq!(fixed_backend_args("phone")[7], "phone");
        assert_eq!(PRODUCT_SEGMENT, format!("tacky/{APP_NAME}"));
    }

    #[test]
    fn a_build_without_the_wallet_module_names_no_engine() {
        // This file is compiled alone by `make test-shell`, with no feature: the stable build's case.
        assert!(!WALLET_MODULE);
        assert!(!fixed_backend_args("pc").iter().any(|a| a == "-wallet-daemon"));
    }
}
