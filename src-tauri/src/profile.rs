//! `--profile NAME`: a second store beside the default one, so several
//! instances of the desktop app can run at once (the user, 2026-10-25: "we
//! need a way to redefine config directory to launch multiple instances").
//!
//! The name comes from `--profile NAME` (or `--profile=NAME`) on the command
//! line, else from `ANOTHER_IM_PROFILE` in the environment; the flag wins. It
//! is `[A-Za-z0-9._-]{1,64}`, and neither `.` nor `..`, since it becomes a
//! directory's name; anything else is refused at start (`app.rs`, exit 2).
//! Android ignores both: the system runs one activity on one store.
//!
//! With a profile:
//!
//! - the backend gets `-config-dir`, `-data-dir` and `-cache-dir` under the
//!   directories taco would use itself (libtacky's `appdirs`), each with
//!   `profiles/NAME` after it: `~/.config/libtacky/another-im-js/profiles/NAME`
//!   and its XDG siblings on Linux, `~/Library/Application Support/...` and
//!   `~/Library/Caches/...` on macOS (where taco keeps config and data in one
//!   directory), `%APPDATA%\libtacky\another-im-js\profiles\NAME` and
//!   `%LOCALAPPDATA%\libtacky\another-im-js\{data,cache}\profiles\NAME` on
//!   Windows. A directory flag given by hand still wins over the profile's.
//! - the single-instance plugin is not registered (`app.rs`), so the
//!   instance starts beside any other; one started with a directory flag by
//!   hand is treated the same way.
//! - the shell's secrets and files kept outside the store are the
//!   profile's own: the credential store entries ([`scoped`]) and the
//!   UnifiedPush keys, the push mute lists and the outbox ([`subdir`]).
//! - the windows' titles say it: "another.im — NAME" ([`title`]).
//!
//! The default profile, none named, is what it always was: no directory
//! flags, the same entry names and files, so an existing install keeps its
//! keys. Plain `std`, so `make test-shell` compiles this file alone.

use std::path::{Path, PathBuf};
use std::sync::OnceLock;

/// The command line's flag.
pub const FLAG: &str = "--profile";
/// The environment's stand-in for it.
pub const ENV: &str = "ANOTHER_IM_PROFILE";

/// The backend's three directory flags, as taco names them.
pub const DIR_FLAGS: [&str; 3] = ["-config-dir", "-data-dir", "-cache-dir"];

/// Whether `name` may name a profile.
pub fn valid(name: &str) -> bool {
    (1..=64).contains(&name.len())
        && name.bytes().all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
        && name != "."
        && name != ".."
}

/// The profile `args` (the command line after the program) or `env` (the
/// variable's value) name: None for the default one. An empty variable
/// names none; the flag without a name, or a name [`valid`] refuses, is an
/// error that says why.
pub fn parse(args: &[String], env: Option<&str>) -> Result<Option<String>, String> {
    let mut named: Option<String> = None;
    let mut it = args.iter();
    while let Some(a) = it.next() {
        if a == FLAG {
            match it.next() {
                Some(v) => named = Some(v.clone()),
                None => return Err(format!("{FLAG} needs a name")),
            }
        } else if let Some(v) = a.strip_prefix(FLAG).and_then(|r| r.strip_prefix('=')) {
            named = Some(v.to_owned());
        }
    }
    let (name, from) = match named {
        Some(n) => (n, FLAG),
        None => match env.filter(|v| !v.is_empty()) {
            Some(v) => (v.to_owned(), ENV),
            None => return Ok(None),
        },
    };
    if valid(&name) {
        Ok(Some(name))
    } else {
        Err(format!(
            "{from}: {name:?} is not a profile name: use 1 to 64 letters, digits, '.', '_' or '-' (not '.' or '..')"
        ))
    }
}

/// `args` without the profile's flag and its name, for the backend, which
/// knows no such option.
pub fn strip(args: &[String]) -> Vec<String> {
    let mut out = Vec::with_capacity(args.len());
    let mut it = args.iter();
    while let Some(a) = it.next() {
        if a == FLAG {
            it.next();
        } else if !a.strip_prefix(FLAG).is_some_and(|r| r.starts_with('=')) {
            out.push(a.clone());
        }
    }
    out
}

/// Whether `args` name any of the backend's directories outright
/// (`--config-dir` or `-config-dir`, with its value apart or after `=`).
pub fn names_a_dir(args: &[String]) -> bool {
    args.iter().any(|a| {
        let bare = a.trim_start_matches('-');
        let bare = bare.split_once('=').map_or(bare, |(k, _)| k);
        a.starts_with('-') && DIR_FLAGS.iter().any(|f| f.trim_start_matches('-') == bare)
    })
}

/// Which of taco's directories.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Which {
    Config,
    Data,
    Cache,
}

/// The platform, as libtacky's `appdirs` tells them apart.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Os {
    Linux,
    Mac,
    Windows,
}

impl Os {
    pub const fn this() -> Self {
        if cfg!(target_os = "macos") {
            Os::Mac
        } else if cfg!(windows) {
            Os::Windows
        } else {
            Os::Linux
        }
    }
}

/// The directory taco itself uses for `which` with `-app-name app`
/// (libtacky's `tacky/xmpp/modules/appdirs.tcl`), from the environment
/// `var` reads. None when the variable it starts from is not there.
pub fn taco_dir(which: Which, os: Os, app: &str, var: impl Fn(&str) -> Option<String>) -> Option<PathBuf> {
    let var = |k: &str| var(k).filter(|v| !v.is_empty()).map(PathBuf::from);
    let base = match os {
        Os::Linux => {
            let (xdg, fallback): (&str, &[&str]) = match which {
                Which::Config => ("XDG_CONFIG_HOME", &[".config"]),
                Which::Data => ("XDG_DATA_HOME", &[".local", "share"]),
                Which::Cache => ("XDG_CACHE_HOME", &[".cache"]),
            };
            var(xdg).or_else(|| var("HOME").map(|h| fallback.iter().fold(h, |p, s| p.join(s))))?
        }
        Os::Mac => {
            let home = var("HOME")?.join("Library");
            match which {
                Which::Config | Which::Data => home.join("Application Support"),
                Which::Cache => home.join("Caches"),
            }
        }
        Os::Windows => {
            return Some(match which {
                Which::Config => var("APPDATA")?.join("libtacky").join(app),
                Which::Data => var("LOCALAPPDATA")?.join("libtacky").join(app).join("data"),
                Which::Cache => var("LOCALAPPDATA")?.join("libtacky").join(app).join("cache"),
            });
        }
    };
    Some(base.join("libtacky").join(app))
}

/// `base/profiles/NAME`: where profile `name` keeps what `base` holds for
/// the default one.
pub fn under(base: &Path, name: &str) -> PathBuf {
    base.join("profiles").join(name)
}

/// The backend's directory flags for profile `name`: each of taco's own
/// directories with `profiles/NAME` after it. A directory whose variable is
/// missing is left to taco (which then fails as it would have anyway).
pub fn dir_args(name: &str, os: Os, app: &str, var: impl Fn(&str) -> Option<String>) -> Vec<(&'static str, PathBuf)> {
    [(DIR_FLAGS[0], Which::Config), (DIR_FLAGS[1], Which::Data), (DIR_FLAGS[2], Which::Cache)]
        .into_iter()
        .filter_map(|(flag, which)| taco_dir(which, os, app, &var).map(|d| (flag, under(&d, name))))
        .collect()
}

/// A credential store entry's (or a platform key's) name for `profile`:
/// `base` itself for the default one, so an existing install keeps its
/// keys, else `base.profile.NAME`. Dots rather than slashes, since every
/// platform's store takes them (Windows Hello's credential names too).
pub fn scoped_for(base: &str, profile: Option<&str>) -> String {
    match profile {
        Some(name) => format!("{base}.profile.{name}"),
        None => base.to_owned(),
    }
}

/// The directory for the shell's own files of `profile`: `base` for the
/// default one, else `base/profiles/NAME`.
pub fn subdir_for(base: &Path, profile: Option<&str>) -> PathBuf {
    match profile {
        Some(name) => under(base, name),
        None => base.to_owned(),
    }
}

/// A window's title for `profile`: "another.im — NAME", or `base` alone.
pub fn title_for(base: &str, profile: Option<&str>) -> String {
    match profile {
        Some(name) => format!("{base} \u{2014} {name}"),
        None => base.to_owned(),
    }
}

/// Make `dir` and its parents, the directory readable by the user alone
/// (0700 on Unix), as taco makes its own (`appdirs_mkprivate`).
pub fn make_dir(dir: &Path) -> std::io::Result<()> {
    let mut b = std::fs::DirBuilder::new();
    b.recursive(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        b.mode(0o700);
    }
    b.create(dir)
}

static CURRENT: OnceLock<Result<Option<String>, String>> = OnceLock::new();

/// This process's profile, from its own command line and environment, or
/// why the name given cannot be one. Always none on Android.
pub fn from_process() -> Result<Option<String>, String> {
    CURRENT
        .get_or_init(|| {
            if cfg!(target_os = "android") {
                return Ok(None);
            }
            let args: Vec<String> = std::env::args().skip(1).collect();
            parse(&args, std::env::var(ENV).ok().as_deref())
        })
        .clone()
}

/// This process's profile; none when it is the default one (or the name
/// was refused, which `app.rs` has ended the process for already).
pub fn current() -> Option<String> {
    from_process().ok().flatten()
}

/// [`scoped_for`] this process's profile.
pub fn scoped(base: &str) -> String {
    scoped_for(base, current().as_deref())
}

/// [`subdir_for`] this process's profile.
pub fn subdir(base: &Path) -> PathBuf {
    subdir_for(base, current().as_deref())
}

/// [`title_for`] this process's profile.
pub fn title(base: &str) -> String {
    title_for(base, current().as_deref())
}

/// Whether this instance keeps a store of its own -- a profile, or a
/// directory named by hand -- and so runs beside the others rather than
/// handing its launch to the one already running.
pub fn own_store() -> bool {
    let args: Vec<String> = std::env::args().skip(1).collect();
    current().is_some() || names_a_dir(&args)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn v(args: &[&str]) -> Vec<String> {
        args.iter().map(|s| (*s).to_owned()).collect()
    }

    #[test]
    fn names_are_short_plain_and_never_a_way_up() {
        for ok in ["work", "a", "Test_2", "x.y-z", &"a".repeat(64), "...", ".hidden"] {
            assert!(valid(ok), "{ok}");
        }
        for bad in ["", ".", "..", "a/b", "a\\b", "with space", "ü", &"a".repeat(65), "a:b", "~"] {
            assert!(!valid(bad), "{bad}");
        }
    }

    #[test]
    fn the_flag_wins_over_the_environment() {
        assert_eq!(parse(&v(&[]), None), Ok(None));
        assert_eq!(parse(&v(&[]), Some("")), Ok(None));
        assert_eq!(parse(&v(&[]), Some("home")), Ok(Some("home".into())));
        assert_eq!(parse(&v(&["--profile", "work"]), Some("home")), Ok(Some("work".into())));
        assert_eq!(parse(&v(&["--debug-level", "verbose", "--profile=work"]), None), Ok(Some("work".into())));
        // The last one given, as with any repeated option.
        assert_eq!(parse(&v(&["--profile", "a", "--profile", "b"]), None), Ok(Some("b".into())));
        // Not a prefix of something else.
        assert_eq!(parse(&v(&["--profiles", "x"]), None), Ok(None));
    }

    #[test]
    fn a_bad_name_is_refused_with_where_it_came_from() {
        let e = parse(&v(&["--profile", "../x"]), None).unwrap_err();
        assert!(e.starts_with("--profile: \"../x\""), "{e}");
        let e = parse(&v(&[]), Some("a b")).unwrap_err();
        assert!(e.starts_with("ANOTHER_IM_PROFILE: \"a b\""), "{e}");
        assert!(parse(&v(&["--profile"]), None).unwrap_err().contains("needs a name"));
        assert!(parse(&v(&["--profile="]), None).is_err());
        assert!(parse(&v(&["--profile", ".."]), None).is_err());
    }

    #[test]
    fn the_backend_never_sees_the_flag() {
        assert_eq!(strip(&v(&["--profile", "w", "--debug-level", "verbose"])), v(&["--debug-level", "verbose"]));
        assert_eq!(strip(&v(&["--profile=w", "xmpp:a@b"])), v(&["xmpp:a@b"]));
        assert_eq!(strip(&v(&["--profiles", "x"])), v(&["--profiles", "x"]));
        assert_eq!(strip(&v(&["--profile"])), v(&[]));
    }

    #[test]
    fn a_directory_given_by_hand_is_seen_in_any_spelling() {
        assert!(names_a_dir(&v(&["--config-dir", "/x"])));
        assert!(names_a_dir(&v(&["-data-dir", "/x"])));
        assert!(names_a_dir(&v(&["--cache-dir=/x"])));
        assert!(!names_a_dir(&v(&["--debug-file", "/x/config-dir"])));
        assert!(!names_a_dir(&v(&["config-dir"])));
        assert!(!names_a_dir(&v(&[])));
    }

    fn env<'a>(pairs: &'a [(&'a str, &'a str)]) -> impl Fn(&str) -> Option<String> + 'a {
        move |k| pairs.iter().find(|(n, _)| *n == k).map(|(_, v)| (*v).to_owned())
    }

    #[test]
    fn the_directories_are_tacos_own_with_the_profile_after_them() {
        let home = [("HOME", "/home/ann")];
        let got = dir_args("work", Os::Linux, "another-im-js", env(&home));
        assert_eq!(
            got,
            vec![
                ("-config-dir", PathBuf::from("/home/ann/.config/libtacky/another-im-js/profiles/work")),
                ("-data-dir", PathBuf::from("/home/ann/.local/share/libtacky/another-im-js/profiles/work")),
                ("-cache-dir", PathBuf::from("/home/ann/.cache/libtacky/another-im-js/profiles/work")),
            ]
        );
        let xdg = [("HOME", "/home/ann"), ("XDG_CONFIG_HOME", "/c"), ("XDG_DATA_HOME", "/d"), ("XDG_CACHE_HOME", "")];
        let got = dir_args("w", Os::Linux, "another-im-js", env(&xdg));
        assert_eq!(got[0].1, PathBuf::from("/c/libtacky/another-im-js/profiles/w"));
        assert_eq!(got[1].1, PathBuf::from("/d/libtacky/another-im-js/profiles/w"));
        // An empty variable is no variable.
        assert_eq!(got[2].1, PathBuf::from("/home/ann/.cache/libtacky/another-im-js/profiles/w"));

        let got = dir_args("w", Os::Mac, "another-im-js", env(&[("HOME", "/Users/ann")]));
        let support = PathBuf::from("/Users/ann/Library/Application Support/libtacky/another-im-js/profiles/w");
        assert_eq!(got[0].1, support);
        assert_eq!(got[1].1, support);
        assert_eq!(got[2].1, PathBuf::from("/Users/ann/Library/Caches/libtacky/another-im-js/profiles/w"));

        let win = [("APPDATA", "R"), ("LOCALAPPDATA", "L")];
        let got = dir_args("w", Os::Windows, "another-im-js", env(&win));
        assert_eq!(got[0].1, Path::new("R").join("libtacky").join("another-im-js").join("profiles").join("w"));
        assert_eq!(got[1].1, Path::new("L").join("libtacky").join("another-im-js").join("data").join("profiles").join("w"));
        assert_eq!(got[2].1, Path::new("L").join("libtacky").join("another-im-js").join("cache").join("profiles").join("w"));

        // No home: left to taco.
        assert!(dir_args("w", Os::Linux, "another-im-js", env(&[])).is_empty());
    }

    #[test]
    fn a_profiles_directory_is_made_private() {
        let root = std::env::temp_dir().join(format!("profile-test-{}", std::process::id()));
        let dir = under(&root, "work");
        make_dir(&dir).unwrap();
        make_dir(&dir).unwrap();
        assert!(dir.is_dir());
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(std::fs::metadata(&dir).unwrap().permissions().mode() & 0o777, 0o700);
        }
        std::fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn the_default_profile_keeps_every_name_it_had() {
        assert_eq!(scoped_for("message-store-device-key", None), "message-store-device-key");
        assert_eq!(scoped_for("message-store-device-key", Some("work")), "message-store-device-key.profile.work");
        assert_eq!(scoped_for("im.another.desktop.presence", Some("a-b")), "im.another.desktop.presence.profile.a-b");
        assert_eq!(subdir_for(Path::new("/cfg"), None), PathBuf::from("/cfg"));
        assert_eq!(subdir_for(Path::new("/cfg"), Some("work")), PathBuf::from("/cfg/profiles/work"));
        assert_eq!(title_for("another.im", None), "another.im");
        assert_eq!(title_for("another.im", Some("work")), "another.im \u{2014} work");
    }
}
