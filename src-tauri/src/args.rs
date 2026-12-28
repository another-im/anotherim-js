//! The arguments every start of the backend gets, with nothing of Tauri in
//! them so `make test-shell` compiles this file alone, as it does loopback.rs.
//!
//! `-app-name another-im-js` names the product: every client keeps
//! its profile under `<base>/libtacky/<product>` (no migration from the
//! older shared one: the person logs in again), so on a desktop taco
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
///
/// `-error-detail 1`: a refused call brings its code as a fourth element
/// (ui/src/protocol/frames.ts). libtacky before 1.5.0-rc1 knows no such
/// option and does not start with it.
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
        "-error-detail",
        "1",
    ]
    .map(str::to_owned)
    .to_vec()
}

/// Whether `own` names `--flag` (or `-flag`), its value apart or after `=`.
pub fn names(own: &[String], flag: &str) -> bool {
    own.iter().any(|a| a.trim_start_matches('-').split('=').next() == Some(flag))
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
/// the run.
pub fn debug_given(own: &[String], env: impl Fn(&str) -> Option<String>) -> (bool, bool) {
    let mut all = own.to_vec();
    all.extend(env_debug_args(own, env));
    (names(&all, "debug-level"), names(&all, "debug-file"))
}

/// What comes before a link the system hands the app: Windows' `xmpp:`
/// handler is `"anotherim.exe" --url "%1"` (url_scheme.rs `open_command`),
/// so nothing a link carries is ever read as a flag.
pub const URL_FLAG: &str = "--url";

/// A link's scheme (deep_link.rs `has_link_scheme`, which this file cannot name).
fn is_link(arg: &str) -> bool {
    ["xmpp:", "tg:"].iter().any(|scheme| arg.get(..scheme.len()).is_some_and(|s| s.eq_ignore_ascii_case(scheme)))
}

/// Of a command line (the program left out), the part that may hold flags:
/// everything before `--url` and before the first `xmpp:` or `tg:` URI. A link
/// clicked in a program that hands Windows a raw quote
/// (`xmpp:a@b" --webrtc-lib \\host\x.dll "`, the handler once being
/// `"exe" "%1"`) splits into more arguments, all after the URI: none of
/// them is a flag, for the shell or for the backend.
pub fn flags_part<S: AsRef<str>>(args: &[S]) -> &[S] {
    let end = args.iter().position(|a| a.as_ref() == URL_FLAG || is_link(a.as_ref())).unwrap_or(args.len());
    &args[..end]
}

/// This process's command line as `flags_part` has it: what every flag the
/// shell reads is looked for in.
pub fn shell_flags() -> Vec<String> {
    let all: Vec<String> = std::env::args_os().skip(1).map(|a| a.to_string_lossy().into_owned()).collect();
    flags_part(&all).to_vec()
}

/// The backend's flags the command line may give, each with its value:
/// the directories, the log and a transient store (docs/building.md).
const BACKEND_FLAGS: &[&str] = &["config-dir", "data-dir", "cache-dir", "debug-level", "debug-file", "transient"];

/// Those only a debug build takes from the command line: another media
/// library is a DLL or a shared object loaded into the process.
const DEBUG_BACKEND_FLAGS: &[&str] = &["webrtc-lib", "media-backend"];

/// Of `own` (the shell's flags, its own taken out), what the backend is
/// given: each flag of `BACKEND_FLAGS` (either spelling, `-x` or `--x`)
/// with the value after it, and of `DEBUG_BACKEND_FLAGS` in a debug build
/// (`debug_build`); anything else is left out, and said on stderr.
pub fn backend_flags(own: &[String], debug_build: bool) -> Vec<String> {
    let mut out = Vec::new();
    let mut i = 0;
    while i < own.len() {
        let a = &own[i];
        let (name, inline) = match a.trim_start_matches('-').split_once('=') {
            Some((name, _)) => (name, true),
            None => (a.trim_start_matches('-'), false),
        };
        let allowed = a.starts_with('-') && (BACKEND_FLAGS.contains(&name) || (debug_build && DEBUG_BACKEND_FLAGS.contains(&name)));
        // `--flag=value`, one argument.
        if allowed && inline {
            out.push(a.clone());
            i += 1;
            continue;
        }
        if allowed && i + 1 < own.len() {
            out.push(a.clone());
            out.push(own[i + 1].clone());
            i += 2;
            continue;
        }
        eprintln!("anotherim: ignoring the argument {a:?}: not one the backend takes from the command line");
        i += 1;
        // A flag left out takes its value with it.
        if a.starts_with('-') && !inline && own.get(i).is_some_and(|v| !v.starts_with('-')) {
            i += 1;
        }
    }
    out
}

/// Whether a phone is to show a peer's camera and shared screen at once
/// (app.rs `two_videos`): eight cores and more than 3 GB, by the kernel's words for them ("0-7" and
/// `MemTotal`, which a 4 GB phone gives as some 3.7 million kB). The cores
/// there are, not those this process may run on now: started by a push it
/// has only a few. Unread, it is a small one.
pub fn phone_shows_two(cpus: &str, meminfo: &str) -> bool {
    let last = cpus.trim().rsplit(['-', ',']).next().and_then(|n| n.parse::<u32>().ok());
    let kb = meminfo.lines().find_map(|l| l.strip_prefix("MemTotal:")).and_then(|v| v.split_whitespace().next()?.parse::<u64>().ok());
    last.is_some_and(|n| n >= 7) && kb.is_some_and(|kb| kb >= 3_200_000)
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
        // The one-argument spelling, which the backend takes too.
        assert_eq!(debug_given(&v(&["--debug-level=info", "-debug-file=/x"]), none), (true, true));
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
                "builtin",
                "-error-detail",
                "1"
            ]
        );
        assert_eq!(fixed_backend_args("phone")[7], "phone");
        assert_eq!(PRODUCT_SEGMENT, format!("libtacky/{APP_NAME}"));
    }

    #[test]
    fn nothing_after_a_link_is_a_flag() {
        // B1-M1: the old handler `"exe" "%1"` with a link holding a raw quote.
        let injected = v(&["xmpp:a@b", "--webrtc-lib", r"\\host\s\x.dll", ""]);
        assert!(flags_part(&injected).is_empty());
        let new = v(&["--url", "xmpp:a@b", "--webrtc-lib", "x.dll"]);
        assert!(flags_part(&new).is_empty());
        let tg = v(&["--debug-level", "info", "tg://resolve?domain=a", "--config-dir", "/x"]);
        assert_eq!(flags_part(&tg), &tg[..2]);
        let upper = v(&["--debug-level", "info", "XMPP:a@b", "--config-dir", "/x"]);
        assert_eq!(flags_part(&upper), &v(&["--debug-level", "info"])[..]);
        let plain = v(&["--profile", "work", "--background"]);
        assert_eq!(flags_part(&plain), &plain[..]);
    }

    #[test]
    fn the_backend_gets_only_the_flags_it_may_take_from_the_command_line() {
        let own = v(&["--debug-level", "info", "-config-dir", "/c", "--webrtc-lib", "/x.dll", "--transient", "1", "--weird", "v", "--data-dir", "/d", "lone"]);
        assert_eq!(backend_flags(&own, false), v(&["--debug-level", "info", "-config-dir", "/c", "--transient", "1", "--data-dir", "/d"]));
        assert_eq!(
            backend_flags(&own, true),
            v(&["--debug-level", "info", "-config-dir", "/c", "--webrtc-lib", "/x.dll", "--transient", "1", "--data-dir", "/d"])
        );
        // The one-argument spelling too.
        assert_eq!(backend_flags(&v(&["--debug-level=info", "--webrtc-lib=/x.dll"]), false), v(&["--debug-level=info"]));
        // A flag with no value after it is not passed half.
        assert!(backend_flags(&v(&["--debug-file"]), false).is_empty());
        assert!(backend_flags(&v(&["-media-backend", "webrtc"]), false).is_empty());
    }

    #[test]
    fn a_small_phone_shows_one_video() {
        let mem = |kb: u64| format!("MemTotal:        {kb} kB\nMemFree:          212340 kB\n");
        assert!(phone_shows_two("0-7\n", &mem(3_731_244)), "4 GB, eight cores");
        assert!(phone_shows_two("0-3,4-8", &mem(7_600_000)));
        assert!(!phone_shows_two("0-7\n", &mem(2_870_000)), "3 GB");
        assert!(!phone_shows_two("0-3\n", &mem(3_731_244)), "four cores");
        // What cannot be read is a small phone.
        assert!(!phone_shows_two("", &mem(7_600_000)));
        assert!(!phone_shows_two("0-7\n", ""));
        assert!(!phone_shows_two("0", "MemTotal: lots"));
    }
}
