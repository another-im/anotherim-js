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

/// Whether `own` names `--flag` (or `-flag`).
pub fn names(own: &[String], flag: &str) -> bool {
    own.iter().any(|a| a.trim_start_matches('-') == flag)
}

/// `ANOTHERIM_DEBUG_LEVEL` and `ANOTHERIM_DEBUG_FILE` as `--debug-level` and
/// `--debug-file`, each only where `own` (the shell's own command line)
/// names neither spelling of it; an empty or blank value is none.
pub fn env_debug_args(own: &[String], env: impl Fn(&str) -> Option<String>) -> Vec<String> {
    let mut args = Vec::new();
    for (var, flag) in [("ANOTHERIM_DEBUG_LEVEL", "debug-level"), ("ANOTHERIM_DEBUG_FILE", "debug-file")] {
        if names(own, flag) {
            continue;
        }
        if let Some(v) = env(var) {
            let v = v.trim().to_owned();
            if !v.is_empty() {
                args.push(format!("--{flag}"));
                args.push(v);
            }
        }
    }
    args
}

/// Whether the backend starts with a log level and with a log file of the
/// start's (the command line's or the environment's): (level, file). The
/// page then leaves its stored `log_level` / `log_to_file` unpushed for
/// the run (interop #40).
pub fn debug_given(own: &[String], env: impl Fn(&str) -> Option<String>) -> (bool, bool) {
    let mut all = own.to_vec();
    all.extend(env_debug_args(own, env));
    (names(&all, "debug-level"), names(&all, "debug-file"))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn v(a: &[&str]) -> Vec<String> {
        a.iter().map(|s| (*s).to_owned()).collect()
    }

    #[test]
    fn the_environment_stands_in_only_for_a_debug_flag_the_command_line_does_not_name() {
        let env = |k: &str| match k {
            "ANOTHERIM_DEBUG_LEVEL" => Some(" verbose ".to_owned()),
            "ANOTHERIM_DEBUG_FILE" => Some("/tmp/x.log".to_owned()),
            _ => None,
        };
        assert_eq!(env_debug_args(&[], env), v(&["--debug-level", "verbose", "--debug-file", "/tmp/x.log"]));
        assert_eq!(env_debug_args(&v(&["-debug-level", "3"]), env), v(&["--debug-file", "/tmp/x.log"]));
        assert_eq!(env_debug_args(&[], |_| Some("  ".to_owned())), Vec::<String>::new());
    }

    #[test]
    fn the_page_is_told_which_debug_switch_the_start_gave() {
        let none = |_: &str| None;
        assert_eq!(debug_given(&[], none), (false, false));
        assert_eq!(debug_given(&v(&["--debug-file", "/x"]), none), (false, true));
        let level = |k: &str| (k == "ANOTHERIM_DEBUG_LEVEL").then(|| "debug".to_owned());
        assert_eq!(debug_given(&[], level), (true, false));
        assert_eq!(debug_given(&[], |_| Some(String::new())), (false, false));
    }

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
