//! The XDG autostart entry's rules (background.rs writes and reads the file):
//! what it starts, under which name, and whether what it starts is still
//! there. Plain `std`, so `make test-shell` compiles this file alone.
//!
//! What it starts is the thing that will still be there at the next login
//! and that starts the app the way the user does:
//!
//! - in an AppImage, `$APPIMAGE`, the image itself. The running binary is
//!   inside `/tmp/.mount_*`, a mount gone when the app exits, and starting
//!   it would skip AppRun's hooks anyway;
//! - else the first of the programs `$ANOTHERIM_LAUNCHER` lists (separated
//!   as `PATH` is) that is there: a package whose launcher is a wrapper
//!   script and not a link to the binary says so (Nix's, nix/package.nix:
//!   the binary sits in a store path that a system update replaces, and
//!   started bare it misses the wrapper's environment). A bare name is
//!   looked up on `PATH` now, the first there that resolves to one of the
//!   absolute ones listed (or to the binary) taken, and written unresolved
//!   (`/run/current-system/sw/bin/anotherim`, which an update keeps), so
//!   the entry does not depend on the `PATH` of whatever starts it at login;
//!   an absolute one is written as it is. An entry naming this binary while
//!   such a launcher exists is rewritten at the next start (`superseded`);
//! - else the launcher on `PATH` with the binary's name that resolves to
//!   the binary (a package's `/usr/bin/anotherim` linked to
//!   `/usr/lib/<pkg>/anotherim`), so the entry reads as the desktop file does;
//! - else the running binary.
//!
//! A profile (`--profile NAME`, profile.rs) is carried in the command and
//! in the file's name, `<id>.profile-NAME.desktop`, so each profile's
//! toggle is its own. An entry whose program is gone (the AppImage moved or
//! deleted, the package removed) is "stale": the page says so and turning
//! the setting off and on writes it afresh. An entry the setting says is
//! on but that is not there at all (moved between builds, removed by hand
//! or by another build's toggle) is "missing", and a start writes it again
//! as it does a stale one, when the person turned it on.

use std::ffi::OsStr;
use std::path::{Path, PathBuf};

/// The flag that starts the app with its window hidden (background.rs).
pub const BACKGROUND_FLAG: &str = "--background";

/// The entry's file name for the app `id` and the profile, if any.
pub fn file_name(id: &str, profile: Option<&str>) -> String {
    match profile {
        Some(name) => format!("{id}.profile-{name}.desktop"),
        None => format!("{id}.desktop"),
    }
}

/// What the entry starts: our own `$APPIMAGE` (build_info.rs `own_appimage`), else the first
/// of `named` (`$ANOTHERIM_LAUNCHER`, a list) that `resolve` finds -- a bare
/// name as the file on `path_var` that holds it and resolves to one of the
/// listed absolute paths or to `exe`, an absolute path as it is -- else the first file on `path_var` named as `exe` that `resolve`
/// (canonicalize) takes to the same file as `exe`, else `exe`.
pub fn launcher(
    appimage: Option<&OsStr>,
    named: Option<&OsStr>,
    exe: &Path,
    path_var: Option<&OsStr>,
    resolve: impl Fn(&Path) -> Option<PathBuf>,
) -> PathBuf {
    if let Some(image) = appimage.map(Path::new).filter(|p| p.is_absolute()) {
        return image.to_path_buf();
    }
    let named: Vec<PathBuf> = named.map(|v| std::env::split_paths(v).collect()).unwrap_or_default();
    // What a bare name's hit on PATH must be: one of the listed absolute
    // launchers, or this binary, so that someone else's program of the
    // name earlier on PATH is never what the entry starts.
    let ours: Vec<PathBuf> = named.iter().filter(|p| p.is_absolute()).map(PathBuf::as_path).chain([exe]).filter_map(&resolve).collect();
    for wanted in &named {
        if wanted.is_absolute() {
            if resolve(wanted).is_some() {
                return wanted.clone();
            }
        } else if wanted.components().count() == 1 {
            let on_path = path_var.and_then(|v| {
                std::env::split_paths(v)
                    .filter(|d| d.is_absolute())
                    .map(|d| d.join(wanted))
                    .find(|p| resolve(p).is_some_and(|r| ours.contains(&r)))
            });
            if let Some(found) = on_path {
                return found;
            }
        }
    }
    let (Some(name), Some(path_var)) = (exe.file_name(), path_var) else {
        return exe.to_path_buf();
    };
    let own = resolve(exe).unwrap_or_else(|| exe.to_path_buf());
    for dir in std::env::split_paths(path_var).filter(|d| d.is_absolute()) {
        let candidate = dir.join(name);
        if candidate != exe && resolve(&candidate).as_deref() == Some(own.as_path()) {
            return candidate;
        }
    }
    exe.to_path_buf()
}

/// One argument of an `Exec=` line, quoted as the Desktop Entry spec wants
/// when it holds a space or a reserved character (backslash, double quote,
/// backtick and dollar escaped inside double quotes), its `%` doubled.
fn quote(arg: &str) -> String {
    // A `%` starts a field code (`%f`, `%u`, ...) wherever it stands, quoted
    // or not; a literal one is written `%%`.
    let arg = &arg.replace('%', "%%");
    let reserved = |c: char| c.is_whitespace() || "\"'\\`$<>~|&;*?#()".contains(c);
    if !arg.chars().any(reserved) {
        return arg.to_owned();
    }
    let mut out = String::from("\"");
    for c in arg.chars() {
        if matches!(c, '"' | '`' | '$' | '\\') {
            out.push('\\');
        }
        out.push(c);
    }
    out.push('"');
    // The value is itself a string, whose own escape is a backslash: each
    // backslash of the quoting is written twice (the spec's "\\\\").
    out.replace('\\', "\\\\")
}

/// The entry's text: `exec` started hidden, in the profile when one is named.
pub fn entry(exec: &Path, profile: Option<&str>) -> String {
    let mut command = format!("{} {BACKGROUND_FLAG}", quote(&exec.to_string_lossy()));
    let mut name = String::from("another.im");
    if let Some(p) = profile {
        command.push_str(&format!(" --profile {}", quote(p)));
        name.push_str(&format!(" ({p})"));
    }
    format!(
        "[Desktop Entry]\n\
         Type=Application\n\
         Name={name}\n\
         Comment=Started with the session so messages arrive while the window is closed\n\
         Exec={command}\n\
         Icon=im.another.messenger\n\
         Terminal=false\n\
         X-GNOME-Autostart-enabled=true\n"
    )
}

/// The name of the desktop file that offers this app for `tg:` links.
pub const TELEGRAM_FILE: &str = "im.another.messenger.tg.desktop";

/// The scheme's type, as the desktop's associations name it.
pub const TELEGRAM_TYPE: &str = "x-scheme-handler/tg";

/// The text of that file (telegram_links.rs), in no menu of its own; gone
/// from the choosers with its program (`TryExec`), a deleted AppImage say.
/// `--url` before the link, after which nothing is a flag (args.rs).
pub fn telegram_entry(exec: &Path) -> String {
    let program = exec.to_string_lossy();
    // TryExec is a plain string: only the value's own escape, the backslash.
    let tried = program.replace('\\', "\\\\");
    format!(
        "[Desktop Entry]\n\
         Type=Application\n\
         Name=another.im\n\
         Comment=Opens Telegram links\n\
         Exec={} --url %u\n\
         TryExec={tried}\n\
         Icon=im.another.messenger\n\
         Terminal=false\n\
         NoDisplay=true\n\
         MimeType={TELEGRAM_TYPE};\n",
        quote(&program)
    )
}

/// The handler to name the default again: `before`, where our file being
/// there made us it (`after`). A Telegram installed for the whole machine
/// and never made the default by name gives way to a file in the user's own
/// folder, which this app must not bring about. Only a plain file name.
pub fn handler_to_keep<'a>(before: &'a str, after: &str) -> Option<&'a str> {
    let plain = before.ends_with(".desktop") && !before.starts_with('-') && !before.contains(|c: char| c == '/' || c == ';' || c.is_whitespace() || c.is_control());
    (plain && before != TELEGRAM_FILE && after == TELEGRAM_FILE).then_some(before)
}

/// The program an entry's `Exec=` starts: its first argument, unquoted.
pub fn program(text: &str) -> Option<String> {
    let line = text.lines().find_map(|l| l.strip_prefix("Exec="))?.trim_start();
    // The string level first: `\\` is one backslash, `\s` a space.
    let mut value = String::new();
    let mut chars = line.chars();
    while let Some(c) = chars.next() {
        if c == '\\' {
            match chars.next() {
                Some('s') => value.push(' '),
                Some('\\') => value.push('\\'),
                Some(other) => {
                    value.push('\\');
                    value.push(other);
                }
                None => value.push('\\'),
            }
        } else {
            value.push(c);
        }
    }
    let mut chars = value.chars();
    let mut arg = String::new();
    match chars.next()? {
        '"' => loop {
            match chars.next()? {
                '"' => break,
                '\\' => arg.push(chars.next()?),
                c => arg.push(c),
            }
        },
        first => {
            arg.push(first);
            arg.extend(chars.take_while(|c| !c.is_whitespace()));
        }
    }
    // `%%` is a `%`; any other `%` a field code no program path has (an
    // entry an older build wrote with a bare `%`, which starts nothing):
    // read as naming no program, so a start writes it again.
    let mut out = String::with_capacity(arg.len());
    let mut chars = arg.chars();
    while let Some(c) = chars.next() {
        if c == '%' && chars.next() != Some('%') {
            return None;
        }
        out.push(c);
    }
    (!out.is_empty()).then_some(out)
}

/// The setting as the file says it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum State {
    /// No entry.
    Off,
    /// An entry whose program is there.
    On,
    /// An entry whose program is gone, or that names none.
    Stale,
}

/// The state of an entry read as `text` (None: no file); `present` says
/// whether a program exists, `path_var` finds a bare name.
pub fn state(text: Option<&str>, path_var: Option<&OsStr>, present: impl Fn(&Path) -> bool) -> State {
    let Some(text) = text else { return State::Off };
    let Some(program) = program(text) else { return State::Stale };
    let program = Path::new(&program);
    let found = if program.is_absolute() {
        present(program)
    } else {
        path_var.is_some_and(|v| std::env::split_paths(v).any(|d| present(&d.join(program))))
    };
    if found { State::On } else { State::Stale }
}

/// Whether an entry (`text`) starts this binary (`exe`) itself while
/// `launcher` names something else to start: one a build without a wrapper
/// launcher wrote, which the next start points at the launcher.
pub fn superseded(text: Option<&str>, exe: &Path, launcher: &Path) -> bool {
    launcher != exe && text.and_then(program).is_some_and(|p| Path::new(&p) == exe)
}

/// Whether a start writes the entry: only one whose program is gone (an
/// AppImage moved or deleted, the 0.7 AppImage's mount) is pointed here
/// again, the person having wanted the app started. None is ever written
/// by default: starting with the session is the person's choice alone.
/// One that starts a program that is there is left as
/// it is, as is none.
pub fn write_at_start(entry: State) -> bool {
    entry == State::Stale
}

/// Whether a start writes back an entry the setting says is on but that is
/// not there: `recorded` (background.json's) on, `chosen` (the
/// person turned it on, not a build's default), no file. Without it the
/// setting read on in background.json, the switch off, and the app never
/// started at login again. Turned off (`Some(false)`), never set (`None`)
/// or on without the person's choice (0.8 wrote it on by itself) it is not
/// this rule's to write.
pub fn missing(recorded: Option<bool>, chosen: bool, entry: State) -> bool {
    recorded == Some(true) && chosen && entry == State::Off
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;

    fn resolver(links: &[(&str, &str)]) -> impl Fn(&Path) -> Option<PathBuf> {
        let map: HashMap<PathBuf, PathBuf> = links.iter().map(|(a, b)| (PathBuf::from(a), PathBuf::from(b))).collect();
        move |p: &Path| map.get(p).cloned()
    }

    #[test]
    fn the_telegram_entry_is_offered_and_not_shown() {
        let text = telegram_entry(Path::new("/home/ann/My Apps/another.im.AppImage"));
        assert!(text.contains("Exec=\"/home/ann/My Apps/another.im.AppImage\" --url %u\n"), "{text}");
        assert!(text.contains("TryExec=/home/ann/My Apps/another.im.AppImage\n"), "{text}");
        assert!(text.contains("MimeType=x-scheme-handler/tg;\n") && text.contains("NoDisplay=true\n"), "{text}");
        assert_eq!(program(&text).as_deref(), Some("/home/ann/My Apps/another.im.AppImage"));
    }

    #[test]
    fn a_telegram_installed_before_stays_the_handler() {
        let tg = "org.telegram.desktop.desktop";
        assert_eq!(handler_to_keep(tg, TELEGRAM_FILE), Some(tg));
        // It is the default already, there was none, or it was us.
        assert_eq!(handler_to_keep(tg, tg), None);
        assert_eq!(handler_to_keep("", TELEGRAM_FILE), None);
        assert_eq!(handler_to_keep(TELEGRAM_FILE, TELEGRAM_FILE), None);
        for odd in ["--help.desktop", "../x.desktop", "a b.desktop", "a;b.desktop", "telegram"] {
            assert_eq!(handler_to_keep(odd, TELEGRAM_FILE), None, "{odd}");
        }
    }

    #[test]
    fn an_appimage_starts_the_image_not_its_mount() {
        let exe = Path::new("/tmp/.mount_anotheAbC123/usr/bin/anotherim");
        let got = launcher(Some(OsStr::new("/home/ann/Apps/another.im.AppImage")), None, exe, Some(OsStr::new("/usr/bin")), resolver(&[]));
        assert_eq!(got, Path::new("/home/ann/Apps/another.im.AppImage"));
        // A relative or empty APPIMAGE is no image.
        assert_eq!(launcher(Some(OsStr::new("")), None, exe, None, resolver(&[])), exe);
        assert_eq!(launcher(Some(OsStr::new("x.AppImage")), None, exe, None, resolver(&[])), exe);
    }

    #[test]
    fn a_package_starts_the_launcher_on_path_that_resolves_to_us() {
        let exe = Path::new("/usr/lib/another-im-tauri/anotherim");
        let links = resolver(&[
            ("/usr/lib/another-im-tauri/anotherim", "/usr/lib/another-im-tauri/anotherim"),
            ("/usr/bin/anotherim", "/usr/lib/another-im-tauri/anotherim"),
            ("/home/ann/bin/anotherim", "/home/ann/src/anotherim"),
        ]);
        let path = std::env::join_paths(["/home/ann/bin", "/usr/local/bin", "/usr/bin"]).unwrap();
        assert_eq!(launcher(None, None, exe, Some(&path), &links), Path::new("/usr/bin/anotherim"), "someone else's anotherim earlier on PATH is skipped");
        assert_eq!(launcher(None, None, exe, Some(OsStr::new("/home/ann/bin")), &links), exe, "none resolves to us: the binary itself");
        assert_eq!(launcher(None, None, exe, None, &links), exe);
        // A binary installed on PATH directly is itself.
        let direct = Path::new("/usr/bin/anotherim");
        assert_eq!(launcher(None, None, direct, Some(&path), resolver(&[("/usr/bin/anotherim", "/usr/bin/anotherim")])), direct);
    }

    #[test]
    fn a_wrapper_named_launcher_is_started_through_path() {
        // Nix: the binary in libexec of a store path, the wrapper on PATH
        // resolving to a different file of another store path.
        let exe = Path::new("/nix/store/aaa-anotherim/libexec/anotherim/anotherim");
        let path = std::env::join_paths(["/run/wrappers/bin", "/run/current-system/sw/bin"]).unwrap();
        let links = resolver(&[
            ("/nix/store/aaa-anotherim/libexec/anotherim/anotherim", "/nix/store/aaa-anotherim/libexec/anotherim/anotherim"),
            ("/run/current-system/sw/bin/anotherim", "/nix/store/aaa-anotherim/bin/anotherim"),
            ("/nix/store/aaa-anotherim/bin/anotherim", "/nix/store/aaa-anotherim/bin/anotherim"),
        ]);
        let named = Some(OsStr::new("anotherim:/nix/store/aaa-anotherim/bin/anotherim"));
        // The PATH hit, unresolved: a path an update keeps.
        let sw = Path::new("/run/current-system/sw/bin/anotherim");
        assert_eq!(launcher(None, named, exe, Some(&path), &links), sw);
        let text = entry(&launcher(None, named, exe, Some(&path), &links), None);
        assert!(text.contains("Exec=/run/current-system/sw/bin/anotherim --background\n"), "{text}");
        // Not on PATH (`nix run`, ./result): the wrapper's own path.
        let wrapper = Path::new("/nix/store/aaa-anotherim/bin/anotherim");
        assert_eq!(launcher(None, named, exe, Some(OsStr::new("/usr/bin")), &links), wrapper);
        assert_eq!(launcher(None, named, exe, None, &links), wrapper);
        // Someone else's anotherim earlier on PATH is skipped for ours.
        let theirs = std::env::join_paths(["/home/ann/.local/bin", "/run/current-system/sw/bin"]).unwrap();
        let links_too = resolver(&[
            ("/home/ann/.local/bin/anotherim", "/home/ann/Apps/another.im.AppImage"),
            ("/run/current-system/sw/bin/anotherim", "/nix/store/aaa-anotherim/bin/anotherim"),
            ("/nix/store/aaa-anotherim/bin/anotherim", "/nix/store/aaa-anotherim/bin/anotherim"),
            ("/nix/store/aaa-anotherim/libexec/anotherim/anotherim", "/nix/store/aaa-anotherim/libexec/anotherim/anotherim"),
        ]);
        assert_eq!(launcher(None, named, exe, Some(&theirs), &links_too), sw);
        let only_theirs = OsStr::new("/home/ann/.local/bin");
        assert_eq!(launcher(None, named, exe, Some(only_theirs), &links_too), wrapper);
        // A bare name alone is taken only when it resolves to this binary.
        assert_eq!(launcher(None, Some(OsStr::new("anotherim")), exe, Some(only_theirs), &links_too), exe);
        // Nothing listed is there, a relative path, or none listed: the usual rules.
        assert_eq!(launcher(None, Some(OsStr::new("anotherim")), exe, Some(OsStr::new("/usr/bin")), &links), exe);
        assert_eq!(launcher(None, Some(OsStr::new("bin/anotherim")), exe, Some(&path), &links), exe);
        assert_eq!(launcher(None, Some(OsStr::new("")), exe, Some(&path), &links), exe);
        // An AppImage still wins.
        assert_eq!(launcher(Some(OsStr::new("/a.AppImage")), named, exe, Some(&path), &links), Path::new("/a.AppImage"));
    }

    #[test]
    fn an_entry_starting_the_binary_is_superseded_by_a_launcher() {
        let exe = Path::new("/nix/store/aaa-anotherim/libexec/anotherim/anotherim");
        let sw = Path::new("/run/current-system/sw/bin/anotherim");
        let old = entry(exe, None);
        assert!(superseded(Some(&old), exe, sw));
        // Already the launcher, no launcher but the binary, someone else's, none.
        assert!(!superseded(Some(&entry(sw, None)), exe, sw));
        assert!(!superseded(Some(&old), exe, exe));
        assert!(!superseded(Some(&entry(Path::new("/usr/bin/other"), None)), exe, sw));
        assert!(!superseded(None, exe, sw));
    }

    #[test]
    fn each_profile_has_its_own_file_and_command() {
        assert_eq!(file_name("im.another.messenger", None), "im.another.messenger.desktop");
        assert_eq!(file_name("im.another.messenger", Some("work")), "im.another.messenger.profile-work.desktop");
        let plain = entry(Path::new("/usr/bin/anotherim"), None);
        assert!(plain.starts_with("[Desktop Entry]\nType=Application\n"), "{plain}");
        assert!(plain.contains("\nName=another.im\n"), "{plain}");
        assert!(plain.contains("\nExec=/usr/bin/anotherim --background\n"), "{plain}");
        assert!(plain.contains("\nTerminal=false\n"));
        let work = entry(Path::new("/usr/bin/anotherim"), Some("work"));
        assert!(work.contains("\nExec=/usr/bin/anotherim --background --profile work\n"), "{work}");
        assert!(work.contains("\nName=another.im (work)\n"), "{work}");
    }

    #[test]
    fn a_path_with_spaces_or_reserved_characters_is_quoted_and_reads_back() {
        let spaced = entry(Path::new("/home/ann/Apps/another im/anotherim.AppImage"), None);
        assert!(spaced.contains("\nExec=\"/home/ann/Apps/another im/anotherim.AppImage\" --background\n"), "{spaced}");
        // A `%` is doubled, quoted or not: `%u` would be a field code.
        let percent = entry(Path::new("/home/ann/100%/anotherim.AppImage"), None);
        assert!(percent.contains("\nExec=/home/ann/100%%/anotherim.AppImage --background\n"), "{percent}");
        for p in ["/home/ann/Apps/another im/a.AppImage", "/opt/a$b/x", "/opt/q\"uote/x", "/opt/back\\slash/x", "/usr/bin/anotherim", "/opt/100%/x", "/opt/a %u b/x", "/opt/%%/x"] {
            let text = entry(Path::new(p), Some("work"));
            assert_eq!(program(&text).as_deref(), Some(p), "{text}");
        }
        // An entry written with a bare `%` starts nothing: stale, written again.
        assert_eq!(program("Exec=/opt/100%/x --background"), None);
    }

    #[test]
    fn a_start_never_writes_the_entry_by_default_and_points_a_stale_one_here() {
        // None there, or one that starts a program that is there: left.
        assert!(!write_at_start(State::Off), "never on by default");
        assert!(!write_at_start(State::On));
        // The copy it started moved: pointed here.
        assert!(write_at_start(State::Stale));
    }

    #[test]
    fn a_recorded_autostart_without_its_entry_is_written_again() {
        // background.json says on, ~/.config/autostart has no entry.
        assert!(missing(Some(true), true, State::Off));
        // Turned off, never set (the default's own rule), or there already.
        assert!(!missing(Some(false), true, State::Off));
        assert!(!missing(None, false, State::Off));
        assert!(!missing(Some(true), true, State::On));
        assert!(!missing(Some(true), true, State::Stale), "stale: write_at_start's");
        // The Flatpak's entry (the Background portal's, `flatpak run`, the
        // same file name) reads on from a host build: never rewritten.
        let portal = "[Desktop Entry]\nType=Application\nExec=flatpak run --command=anotherim im.another.messenger --background\nX-Flatpak=im.another.messenger\n";
        let have = |p: &Path| p == Path::new("/usr/bin/flatpak");
        let entry = state(Some(portal), Some(OsStr::new("/usr/bin")), have);
        assert_eq!(entry, State::On);
        assert!(!missing(Some(true), true, entry) && !write_at_start(entry));
    }

    #[test]
    fn an_autostart_the_person_did_not_choose_is_not_written_again() {
        // 0.8 recorded on by default, without the person's choice; its entry
        // since removed: not written back.
        assert!(!missing(Some(true), false, State::Off));
        // Its entry still there is left as it is.
        assert!(!missing(Some(true), false, State::On));
    }

    #[test]
    fn a_missing_program_makes_the_entry_stale() {
        let have = |p: &Path| p == Path::new("/usr/bin/anotherim");
        assert_eq!(state(None, None, have), State::Off);
        assert_eq!(state(Some(&entry(Path::new("/usr/bin/anotherim"), None)), None, have), State::On);
        let gone = entry(Path::new("/tmp/.mount_anotheAbC123/usr/bin/anotherim"), None);
        assert_eq!(state(Some(&gone), None, have), State::Stale, "the 0.7 AppImage's entry");
        assert_eq!(state(Some("[Desktop Entry]\nType=Application\n"), None, have), State::Stale, "no Exec");
        let bare = "[Desktop Entry]\nExec=anotherim --background\n";
        assert_eq!(state(Some(bare), Some(OsStr::new("/usr/local/bin:/usr/bin")), have), State::On, "a bare name found on PATH");
        assert_eq!(state(Some(bare), Some(OsStr::new("/usr/local/bin")), have), State::Stale);
    }
}
