//! `--profile NAME`: a second store beside the default one, so several
//! instances of the desktop app can run at once.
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
//!   profile's own: the credential store entries ([`store_scoped`]) and the
//!   UnifiedPush keys, the push mute lists and the outbox ([`subdir`]). An
//!   instance with directories given by hand and no profile keeps those
//!   files under `stores/TAG`, its store's.
//! - the windows' titles say it: "another.im — NAME" ([`title`]).
//! - on Windows its webviews keep their data (WebView2's user data folder:
//!   localStorage, the browser process) beside its store ([`webview_dir`]),
//!   as one with directories given by hand does too.
//!
//! The default profile, none named, is what it always was: no directory
//! flags, the same files.
//!
//! The store's keys in the credential store are named by the store
//! itself: `<entry>.store.TAG`, TAG a hash
//! of the data directory the backend keeps the store in ([`store_scoped`]).
//! Before, the name was the profile's alone, so a second install with a
//! store of its own (the Flatpak beside the AppImage: another data
//! directory, one Secret Service) took the first one's entry, made its own
//! key there, and left the first store with a key nothing kept. The hash
//! is over the directory [`normalise`]d
//! (`/x/a/` and `/x/a` are one store) and takes in a config directory given
//! by hand ([`config_dir_by_hand`]: K1's tier lives there). The names from
//! before are still read when the store's own keep nothing, in this order:
//! the one 0.7.5-rc1 gave ([`rc1_scoped`]: the directory as spelled), then
//! the one from before the scoping ([`legacy_scoped`]: the entry itself, or
//! `.profile.NAME`); a store keyed under them opens as it did, and they are
//! never written or removed again.
//! Plain `std`, so `make test-shell` compiles this file alone.

use std::path::{Path, PathBuf};
use std::sync::OnceLock;

/// The command line's flag.
pub const FLAG: &str = "--profile";
/// The environment's stand-in for it.
pub const ENV: &str = "ANOTHER_IM_PROFILE";

/// The product's `-app-name`, args.rs's APP_NAME (this file builds alone
/// under `make test-shell`, so it is said again here).
pub const APP_NAME: &str = "another-im-js";

/// The backend's three directory flags, as taco names them.
pub const DIR_FLAGS: [&str; 3] = ["-config-dir", "-data-dir", "-cache-dir"];

/// Whether `name` may name a profile.
pub fn valid(name: &str) -> bool {
    (1..=64).contains(&name.len())
        && name.bytes().all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
        && name != "."
        && name != ".."
        && !(cfg!(windows) && is_device(name))
}

/// Whether Windows takes `name` for a device (`con`, `nul.x`, `com1`), which
/// no folder can be called.
fn is_device(name: &str) -> bool {
    let stem = name.split('.').next().unwrap_or("").to_ascii_lowercase();
    let numbered = |p: &str| stem.strip_prefix(p).is_some_and(|n| n.len() == 1 && n != "0" && n.as_bytes()[0].is_ascii_digit());
    matches!(stem.as_str(), "con" | "prn" | "aux" | "nul") || numbered("com") || numbered("lpt")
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
/// (libtacky's `appdirs.tcl`), from the environment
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

/// The last value `args` give the backend's directory flag `flag` (its
/// name without dashes: `data-dir`; `--` or `-`, `=` or apart). None when
/// it is not given, or given empty.
fn flag_value(args: &[String], flag: &str) -> Option<String> {
    let mut named: Option<String> = None;
    let mut it = args.iter();
    while let Some(a) = it.next() {
        if !a.starts_with('-') {
            continue;
        }
        let bare = a.trim_start_matches('-');
        if bare == flag {
            named = it.next().cloned().or(named);
        } else if let Some(v) = bare.strip_prefix(flag).and_then(|r| r.strip_prefix('=')) {
            named = Some(v.to_owned());
        }
    }
    named.filter(|v| !v.is_empty())
}

/// The directory `which` of a backend started with `args`: the one the
/// command line names, else profile `profile`'s ([`dir_args`]), else taco's
/// own. A relative directory is taken from the working directory, as the
/// backend takes it. None when the environment names no home at all.
fn dir_for(which: Which, args: &[String], profile: Option<&str>, os: Os, app: &str, var: impl Fn(&str) -> Option<String>) -> Option<PathBuf> {
    let flag = match which {
        Which::Config => "config-dir",
        Which::Data => "data-dir",
        Which::Cache => "cache-dir",
    };
    let dir = match flag_value(args, flag) {
        Some(d) => PathBuf::from(d),
        None => {
            let base = taco_dir(which, os, app, var)?;
            match profile {
                Some(name) => under(&base, name),
                None => base,
            }
        }
    };
    Some(std::path::absolute(&dir).unwrap_or(dir))
}

/// The data directory a backend started with `args` keeps its store in: a
/// `-data-dir` (`--data-dir`, `=` or apart; the last one given) the
/// command line names, else profile `profile`'s ([`dir_args`]), else taco's
/// own. A relative directory is taken from the working directory, as the
/// backend takes it. None when the environment names no home at all.
pub fn data_dir_for(args: &[String], profile: Option<&str>, os: Os, app: &str, var: impl Fn(&str) -> Option<String>) -> Option<PathBuf> {
    dir_for(Which::Data, args, profile, os, app, var)
}

/// The config directory `args` name by hand when it is not the one the
/// backend would take without it (profile `profile`'s, else taco's): the
/// store's K1 tier (accounts.db) lives there, so such an instance is a
/// store of its own even with the default data directory. None when no `-config-dir` is given, or it names the
/// usual one in another spelling.
pub fn config_dir_by_hand(args: &[String], profile: Option<&str>, os: Os, app: &str, var: impl Fn(&str) -> Option<String>) -> Option<PathBuf> {
    flag_value(args, "config-dir")?;
    let given = dir_for(Which::Config, args, profile, os, app, &var)?;
    match dir_for(Which::Config, &[], profile, os, app, &var) {
        Some(usual) if normalise(&usual, os) == normalise(&given, os) => None,
        _ => Some(given),
    }
}

/// `dir` as one spelling of the directory it names: made absolute, `.`
/// dropped and `..` taken back, no trailing separator; then the longest part
/// of it that exists as the file system resolves it (links; on Windows the
/// `\\?\` prefix canonicalising adds taken off again), the rest after it as
/// spelled; and on Windows in ASCII lower case, since its paths match
/// whatever the case, so `/x/a/` and `/x/a` are one store's name.
pub fn normalise(dir: &Path, os: Os) -> PathBuf {
    use std::path::Component;
    let abs = std::path::absolute(dir).unwrap_or_else(|_| dir.to_owned());
    // Lexically first, so a `..` past a part not made yet is taken back the
    // same way before and after it is made.
    let mut lexical = PathBuf::new();
    for c in abs.components() {
        match c {
            Component::CurDir => {}
            Component::ParentDir => {
                lexical.pop();
            }
            other => lexical.push(other),
        }
    }
    let mut head = lexical.clone();
    let mut tail: Vec<std::ffi::OsString> = Vec::new();
    let resolved = loop {
        if let Ok(real) = std::fs::canonicalize(&head) {
            break Some(real);
        }
        match head.file_name().map(|n| n.to_owned()) {
            Some(name) if head.pop() => tail.push(name),
            _ => break None,
        }
    };
    let mut out = match resolved {
        Some(real) => {
            let mut p = strip_verbatim(real);
            for name in tail.iter().rev() {
                p.push(name);
            }
            p
        }
        None => lexical,
    };
    if os == Os::Windows {
        out = PathBuf::from(out.to_string_lossy().to_ascii_lowercase());
    }
    out
}

/// A Windows canonical path without its `\\?\` (or `\\?\UNC\`) prefix, as
/// the same path is spelled without it; any other path as it is.
fn strip_verbatim(p: PathBuf) -> PathBuf {
    let s = p.to_string_lossy();
    if let Some(rest) = s.strip_prefix(r"\\?\UNC\") {
        PathBuf::from(format!(r"\\{rest}"))
    } else if let Some(rest) = s.strip_prefix(r"\\?\") {
        PathBuf::from(rest)
    } else {
        p
    }
}

/// 16 hex digits of FNV-1a 64 over `bytes`.
fn fnv1a(bytes: &[u8]) -> String {
    let mut h: u64 = 0xcbf2_9ce4_8422_2325;
    for b in bytes {
        h ^= u64::from(*b);
        h = h.wrapping_mul(0x0100_0000_01b3);
    }
    format!("{h:016x}")
}

/// A store's tag: FNV-1a 64 ([`fnv1a`]) over its data directory,
/// [`normalise`]d, and the config directory given by hand when there is one
/// ([`config_dir_by_hand`]), normalised too. Not a secret and not a check,
/// only a name that differs between two stores on one computer and is the
/// same for one store however its directories are spelled.
pub fn store_tag_on(dir: &Path, config: Option<&Path>, os: Os) -> String {
    let mut text = normalise(dir, os).to_string_lossy().into_owned();
    if let Some(c) = config {
        // NUL is in no path, so no data directory alone spells this.
        text.push_str("\0config\0");
        text.push_str(&normalise(c, os).to_string_lossy());
    }
    fnv1a(text.as_bytes())
}

/// [`store_tag_on`] this platform, for a data directory alone.
pub fn store_tag(dir: &Path) -> String {
    store_tag_on(dir, None, Os::this())
}

/// The tag 0.7.5-rc1 gave the store in `dir`: FNV-1a over the directory's
/// spelling (`std::path::absolute`, nothing resolved). Read only, as a
/// fallback, so a store keyed by rc1 still opens.
pub fn rc1_tag(dir: &Path) -> String {
    fnv1a(dir.to_string_lossy().as_bytes())
}

/// Where a store is, for its keys' names: its data directory and the
/// config directory given by hand, if any.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Store {
    pub data: PathBuf,
    pub config: Option<PathBuf>,
}

impl Store {
    /// The store a backend started with `args` keeps; None when the
    /// environment names no home at all.
    pub fn for_args(args: &[String], profile: Option<&str>, os: Os, app: &str, var: impl Fn(&str) -> Option<String>) -> Option<Store> {
        let data = data_dir_for(args, profile, os, app, &var)?;
        Some(Store { data, config: config_dir_by_hand(args, profile, os, app, &var) })
    }

    /// Its tag ([`store_tag_on`]).
    pub fn tag(&self, os: Os) -> String {
        store_tag_on(&self.data, self.config.as_deref(), os)
    }
}

/// A credential store entry's (or a platform key's) name for `store`:
/// `base.store.TAG` ([`Store::tag`]), so two installs with stores of their
/// own -- the Flatpak beside the AppImage, a directory given by hand --
/// never share an entry, though they share the Secret Service, the
/// Keychain or the Credential Manager. With no store known, the name
/// before the scoping ([`scoped_for`]).
pub fn store_scoped_for(base: &str, store: Option<&Store>, profile: Option<&str>, os: Os) -> String {
    match store {
        Some(s) => format!("{base}.store.{}", s.tag(os)),
        None => scoped_for(base, profile),
    }
}

/// The name 0.7.5-rc1 gave `base` for the store in data directory `dir`
/// ([`rc1_tag`]), read only; with no directory known, the name before the
/// scoping, as rc1 had it.
pub fn rc1_scoped_for(base: &str, dir: Option<&Path>, profile: Option<&str>) -> String {
    match dir {
        Some(d) => format!("{base}.store.{}", rc1_tag(d)),
        None => scoped_for(base, profile),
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

/// The directory for the shell's own files beside store `own` (the
/// outbox, the UnifiedPush keys, the push mute lists): a profile's
/// ([`subdir_for`]) under `--profile`; with no profile but directories
/// given by hand that make another store than the default one (`default`),
/// `base/stores/TAG` ([`Store::tag`]), as its keys are that store's own (so
/// such an instance never trims the default store's pending-upload copies,
/// which it knows nothing of); else `base`, the
/// default install's as it always was.
pub fn store_subdir_for(base: &Path, profile: Option<&str>, own: Option<&Store>, default: Option<&Store>, os: Os) -> PathBuf {
    if profile.is_some() {
        return subdir_for(base, profile);
    }
    match (own, default) {
        (Some(o), Some(d)) if o.tag(os) != d.tag(os) => base.join("stores").join(o.tag(os)),
        (Some(o), None) => base.join("stores").join(o.tag(os)),
        _ => base.to_owned(),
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
            let args: Vec<String> = own_flags();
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

/// This process's store ([`Store::for_args`]); none on Android, where the
/// keys are the Kotlin side's. The directories as given are kept; their
/// [`normalise`]d form is taken at each use, so a directory made after the
/// first look resolves as it will at the next start.
pub fn store() -> Option<Store> {
    static STORE: OnceLock<Option<Store>> = OnceLock::new();
    STORE
        .get_or_init(|| {
            if cfg!(target_os = "android") {
                return None;
            }
            let args: Vec<String> = own_flags();
            Store::for_args(&args, current().as_deref(), Os::this(), APP_NAME, |k| std::env::var(k).ok())
        })
        .clone()
}

/// This process's store's data directory ([`data_dir_for`]).
pub fn data_dir() -> Option<PathBuf> {
    store().map(|s| s.data)
}

/// This process's backend's cache directory, as [`data_dir`] its data
/// directory: the command line's `-cache-dir`, else the profile's, else
/// taco's own; none on Android, whose is `app.rs`'s `store_dirs`.
pub fn cache_dir() -> Option<PathBuf> {
    if cfg!(target_os = "android") {
        return None;
    }
    let args: Vec<String> = own_flags();
    dir_for(Which::Cache, &args, current().as_deref(), Os::this(), APP_NAME, |k| std::env::var(k).ok())
}

/// This process's backend's config and data directories, and taco's own
/// for the product (every profile's are under them): where the store and
/// its keys are, which no file dropped on a window is read from
/// (dropped.rs). None on Android.
pub fn backend_dirs() -> Vec<PathBuf> {
    if cfg!(target_os = "android") {
        return Vec::new();
    }
    let args: Vec<String> = own_flags();
    let var = |k: &str| std::env::var(k).ok();
    let mut dirs = Vec::new();
    for which in [Which::Config, Which::Data] {
        dirs.extend(dir_for(which, &args, current().as_deref(), Os::this(), APP_NAME, var));
        dirs.extend(taco_dir(which, Os::this(), APP_NAME, var));
    }
    dirs
}

/// [`store_scoped_for`] this process's store: the name its keys are kept under.
pub fn store_scoped(base: &str) -> String {
    store_scoped_for(base, store().as_ref(), current().as_deref(), Os::this())
}

/// The name 0.7.5-rc1 kept this process's keys under ([`rc1_scoped_for`]):
/// read, never written or removed, so a store keyed by rc1 still opens.
pub fn rc1_scoped(base: &str) -> String {
    rc1_scoped_for(base, data_dir().as_deref(), current().as_deref())
}

/// The name this process's keys had before the scoping by store
/// ([`scoped`]): read, never written or removed, so a store keyed under it
/// still opens and a second install that read it is never the one to break it.
pub fn legacy_scoped(base: &str) -> String {
    scoped(base)
}

/// [`store_subdir_for`] this process: its profile's, else its store's when
/// that is not the default one, else `base`.
pub fn subdir(base: &Path) -> PathBuf {
    let default = if cfg!(target_os = "android") {
        None
    } else {
        Store::for_args(&[], None, Os::this(), APP_NAME, |k| std::env::var(k).ok())
    };
    store_subdir_for(base, current().as_deref(), store().as_ref(), default.as_ref(), Os::this())
}

/// [`title_for`] this process's profile.
pub fn title(base: &str) -> String {
    title_for(base, current().as_deref())
}

/// Whether this instance keeps a store of its own -- a profile, or a
/// directory named by hand -- and so runs beside the others rather than
/// handing its launch to the one already running.
pub fn own_store() -> bool {
    let args: Vec<String> = own_flags();
    current().is_some() || names_a_dir(&args)
}

/// The webview's own data folder for an instance with a store of its own
/// (`own`: a profile, or directories given by hand), beside its store
/// (`data`): `<data>/webview`. None for the default instance, whose
/// webview keeps the app's (on Windows WebView2's `EBWebView` under
/// `%LOCALAPPDATA%\im.another.messenger`). Without it every instance
/// shared one user data folder and so one browser process -- a crash of
/// one took the other's page down -- and one localStorage, where the front
/// account, the room mirror and the scale leaked from one store's page to
/// the other's.
pub fn webview_dir_for(own: bool, data: Option<&Path>) -> Option<PathBuf> {
    if !own {
        return None;
    }
    data.map(|d| d.join("webview"))
}

/// [`webview_dir_for`] this process.
pub fn webview_dir() -> Option<PathBuf> {
    webview_dir_for(own_store(), data_dir().as_deref())
}

/// This process's command line up to `--url` and the first `xmpp:` or `tg:` URI,
/// where flags end (args.rs `flags_part`, which this file cannot name:
/// `make test-shell` compiles it alone): a link's text is never a
/// `--profile` or a directory.
fn own_flags() -> Vec<String> {
    let all: Vec<String> = std::env::args_os().skip(1).map(|a| a.to_string_lossy().into_owned()).collect();
    let end = all.iter().position(|a| a == "--url" || ["xmpp:", "tg:"].iter().any(|scheme| a.get(..scheme.len()).is_some_and(|s| s.eq_ignore_ascii_case(scheme)))).unwrap_or(all.len());
    all[..end].to_vec()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_instance_with_its_own_store_has_its_own_webview_data() {
        let data = Path::new(r"C:\Users\Ann\AppData\Local\libtacky\another-im-js\data\profiles\work");
        assert_eq!(webview_dir_for(true, Some(data)), Some(data.join("webview")));
        assert_eq!(webview_dir_for(false, Some(data)), None, "the default instance keeps the app's");
        assert_eq!(webview_dir_for(true, None), None);
    }

    fn v(args: &[&str]) -> Vec<String> {
        args.iter().map(|s| (*s).to_owned()).collect()
    }

    #[test]
    fn a_windows_device_is_no_profile() {
        for bad in ["con", "NUL", "aux.work", "com1", "LPT9"] {
            assert!(is_device(bad), "{bad}");
            assert_eq!(valid(bad), !cfg!(windows), "{bad}");
        }
        for ok in ["work", "console", "com", "com0", "com10", "null"] {
            assert!(!is_device(ok) && valid(ok), "{ok}");
        }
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
    fn a_store_is_found_where_the_backend_keeps_it() {
        let home = [("HOME", "/home/ann")];
        let d = |args: &[&str], p: Option<&str>| data_dir_for(&v(args), p, Os::Linux, APP_NAME, env(&home));
        assert_eq!(d(&[], None), Some(PathBuf::from("/home/ann/.local/share/libtacky/another-im-js")));
        assert_eq!(d(&[], Some("work")), Some(PathBuf::from("/home/ann/.local/share/libtacky/another-im-js/profiles/work")));
        // A directory given by hand wins over the profile's, in every spelling; the last one given.
        assert_eq!(d(&["--data-dir", "/x"], Some("work")), Some(PathBuf::from("/x")));
        assert_eq!(d(&["-data-dir", "/x", "--data-dir=/y"], None), Some(PathBuf::from("/y")));
        assert_eq!(d(&["--debug-file", "/data-dir"], None), d(&[], None));
        // Relative: from the working directory, as the backend takes it.
        assert_eq!(d(&["--data-dir", "rel"], None), Some(std::env::current_dir().unwrap().join("rel")));
        // The Flatpak's sandbox has its own XDG_DATA_HOME, and so its own store.
        let flatpak = [("HOME", "/home/ann"), ("XDG_DATA_HOME", "/home/ann/.var/app/im.another.messenger/data")];
        assert_eq!(
            data_dir_for(&v(&[]), None, Os::Linux, APP_NAME, env(&flatpak)),
            Some(PathBuf::from("/home/ann/.var/app/im.another.messenger/data/libtacky/another-im-js"))
        );
        assert_eq!(data_dir_for(&v(&[]), None, Os::Linux, APP_NAME, env(&[])), None);
    }

    fn at(data: &str) -> Store {
        Store { data: PathBuf::from(data), config: None }
    }

    #[test]
    fn two_stores_never_share_a_key_name() {
        let appimage = at("/home/ann/.local/share/libtacky/another-im-js");
        let flatpak = at("/home/ann/.var/app/im.another.messenger/data/libtacky/another-im-js");
        let a = store_scoped_for("message-store-device-key", Some(&appimage), None, Os::Linux);
        let b = store_scoped_for("message-store-device-key", Some(&flatpak), None, Os::Linux);
        assert_ne!(a, b);
        assert!(a.starts_with("message-store-device-key.store.") && a.len() == "message-store-device-key.store.".len() + 16, "{a}");
        // The same directory, the same name, every start.
        assert_eq!(a, store_scoped_for("message-store-device-key", Some(&appimage), Some("ignored"), Os::Linux));
        // FNV-1a 64's own vectors: the empty input is the offset basis.
        assert_eq!(fnv1a(b""), "cbf29ce484222325");
        assert_eq!(fnv1a(b"a"), "af63dc4c8601ec8c");
        assert_eq!(rc1_tag(Path::new("a")), "af63dc4c8601ec8c");
        // No directory known: the name from before.
        assert_eq!(store_scoped_for("k", None, None, Os::Linux), "k");
        assert_eq!(store_scoped_for("k", None, Some("w"), Os::Linux), "k.profile.w");
    }

    /// A tree of the test's own: `real/store` made, `link` a link to `real`.
    fn tree(name: &str) -> PathBuf {
        let root = std::env::temp_dir().join(format!("profile-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(root.join("real").join("store")).unwrap();
        #[cfg(unix)]
        std::os::unix::fs::symlink(root.join("real"), root.join("link")).unwrap();
        std::fs::canonicalize(&root).unwrap()
    }

    #[test]
    fn one_directory_in_any_spelling_is_one_tag() {
        // rc1 hashed the spelling.
        for os in [Os::Linux, Os::Mac, Os::Windows] {
            let t = |d: &str| store_tag_on(Path::new(d), None, os);
            assert_eq!(t("/x/a/"), t("/x/a"));
            assert_eq!(t("/x/a//"), t("/x/a"));
            assert_eq!(t("/x/./a"), t("/x/a"));
            assert_eq!(t("/x/b/../a"), t("/x/a"));
            assert_ne!(t("/x/a"), t("/x/b"));
        }
        assert_ne!(rc1_tag(Path::new("/x/a/")), rc1_tag(Path::new("/x/a")), "rc1's own tag stays what it was");
        // Windows: whatever the case.
        assert_eq!(store_tag_on(Path::new("/Users/Ann/Data"), None, Os::Windows), store_tag_on(Path::new("/users/ann/data"), None, Os::Windows));
        assert_ne!(store_tag_on(Path::new("/Users/Ann/Data"), None, Os::Linux), store_tag_on(Path::new("/users/ann/data"), None, Os::Linux));
        // A directory that is there: as the file system resolves it, links too;
        // one not made yet resolves the same way once it is.
        let root = tree("spelling");
        let real = root.join("real").join("store");
        assert_eq!(normalise(&root.join("real").join("x").join("..").join("store"), Os::Linux), real);
        #[cfg(unix)]
        {
            assert_eq!(normalise(&root.join("link").join("store"), Os::Linux), real);
            assert_eq!(normalise(&root.join("link").join("later"), Os::Linux), root.join("real").join("later"));
        }
        let before = store_tag_on(&root.join("link").join("later").join("deeper"), None, Os::Linux);
        std::fs::create_dir_all(root.join("real").join("later").join("deeper")).unwrap();
        assert_eq!(store_tag_on(&root.join("link").join("later").join("deeper"), None, Os::Linux), before);
        assert_eq!(store_tag_on(&root.join("real").join("later").join("deeper/"), None, Os::Linux), before);
        // Relative: from the working directory.
        assert_eq!(normalise(Path::new("rel/./x/"), Os::Linux), normalise(&std::env::current_dir().unwrap().join("rel").join("x"), Os::Linux));
        std::fs::remove_dir_all(&root).unwrap();
        // Windows' verbatim prefix is no part of the name.
        assert_eq!(strip_verbatim(PathBuf::from(r"\\?\C:\x")), PathBuf::from(r"C:\x"));
        assert_eq!(strip_verbatim(PathBuf::from(r"\\?\UNC\srv\share\x")), PathBuf::from(r"\\srv\share\x"));
        assert_eq!(strip_verbatim(PathBuf::from("/x")), PathBuf::from("/x"));
    }

    #[test]
    fn a_config_directory_given_by_hand_is_a_store_of_its_own() {
        let home = [("HOME", "/home/ann")];
        let st = |args: &[&str], p: Option<&str>| Store::for_args(&v(args), p, Os::Linux, APP_NAME, env(&home)).unwrap();
        let default = st(&[], None);
        assert_eq!(default.config, None);
        // --config-dir alone: the default data directory, but K1's tier elsewhere.
        let own = st(&["--config-dir", "/elsewhere"], None);
        assert_eq!(own.data, default.data);
        assert_eq!(own.config, Some(PathBuf::from("/elsewhere")));
        assert_ne!(own.tag(Os::Linux), default.tag(Os::Linux));
        assert_ne!(
            store_scoped_for("message-store-device-key", Some(&own), None, Os::Linux),
            store_scoped_for("message-store-device-key", Some(&default), None, Os::Linux)
        );
        // In any spelling, and = or apart.
        assert_eq!(st(&["-config-dir=/elsewhere/"], None).tag(Os::Linux), own.tag(Os::Linux));
        // The usual directory given by hand is no other store.
        assert_eq!(st(&["--config-dir", "/home/ann/.config/libtacky/another-im-js/"], None), default);
        let work = st(&[], Some("work"));
        assert_eq!(st(&["--config-dir", "/home/ann/.config/libtacky/another-im-js/profiles/work"], Some("work")), work);
        assert_ne!(st(&["--config-dir", "/home/ann/.config/libtacky/another-im-js"], Some("work")), work);
        // A data directory alone keeps the tag it has.
        assert_eq!(st(&["--data-dir", "/d/"], None).tag(Os::Linux), store_tag_on(Path::new("/d"), None, Os::Linux));
        assert_eq!(st(&["--cache-dir", "/c"], None), default);
        // rc1's name: the data directory's spelling alone.
        assert_eq!(
            rc1_scoped_for("k", Some(&own.data), None),
            format!("k.store.{}", rc1_tag(Path::new("/home/ann/.local/share/libtacky/another-im-js")))
        );
        assert_eq!(rc1_scoped_for("k", None, Some("w")), "k.profile.w");
    }

    #[test]
    fn the_shells_own_files_follow_the_store() {
        // An instance with directories given by
        // hand and no profile must not keep its outbox, push keys and mute lists in the
        // default install's directory, nor trim copies it does not know.
        let home = [("HOME", "/home/ann")];
        let st = |args: &[&str], p: Option<&str>| Store::for_args(&v(args), p, Os::Linux, APP_NAME, env(&home));
        let default = st(&[], None);
        let base = Path::new("/home/ann/.local/share/im.another.messenger");
        let sub = |args: &[&str], p: Option<&str>| store_subdir_for(base, p, st(args, p).as_ref(), default.as_ref(), Os::Linux);
        // The default install, and a profile: as they always were.
        assert_eq!(sub(&[], None), base);
        assert_eq!(sub(&["--cache-dir", "/c"], None), base, "the default store's own, whatever its cache");
        assert_eq!(sub(&["--config-dir", "/home/ann/.config/libtacky/another-im-js"], None), base);
        assert_eq!(sub(&[], Some("work")), base.join("profiles").join("work"));
        assert_eq!(sub(&["--data-dir", "/x"], Some("work")), base.join("profiles").join("work"));
        // A store of its own by hand: its own directory, by its tag.
        let x = sub(&["--data-dir", "/x"], None);
        assert_eq!(x, base.join("stores").join(store_tag_on(Path::new("/x"), None, Os::Linux)));
        assert_eq!(sub(&["-data-dir=/x/"], None), x, "one store, one directory, in any spelling");
        let y = sub(&["--data-dir", "/y"], None);
        let c = sub(&["--config-dir", "/elsewhere"], None);
        // Two instances' outboxes are two folders, neither inside the other,
        // so a trim in one (outbox.rs lists its own folder alone, and keeps
        // only paths whose parent it is) never names the other's copies.
        let dirs = [base.join("outbox"), x.join("outbox"), y.join("outbox"), c.join("outbox")];
        for (i, a) in dirs.iter().enumerate() {
            for b in &dirs[i + 1..] {
                assert!(a != b && !a.starts_with(b) && !b.starts_with(a), "{a:?} {b:?}");
            }
        }
        // No home known: a directory given by hand is still its own store.
        let bare = Store { data: PathBuf::from("/x"), config: None };
        assert_eq!(store_subdir_for(base, None, Some(&bare), None, Os::Linux), x);
        assert_eq!(store_subdir_for(base, None, None, None, Os::Linux), base);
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
