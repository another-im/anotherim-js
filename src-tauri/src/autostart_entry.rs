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
//! - else the program `$ANOTHERIM_LAUNCHER` names, when it is there: a
//!   package whose launcher is a wrapper script and not a link to the
//!   binary says so (Nix's, nix/package.nix: the binary in a store path
//!   that a system update replaces, started without the wrapper's
//!   environment). A bare name is written as it is and found on `PATH` at
//!   login;
//! - else the launcher on `PATH` with the binary's name that resolves to
//!   the binary (a package's `/usr/bin/anotherim` linked to
//!   `/usr/lib/<pkg>/anotherim`), so the entry reads as the desktop file does;
//! - else the running binary.
//!
//! A profile (`--profile NAME`, profile.rs) is carried in the command and
//! in the file's name, `<id>.profile-NAME.desktop`, so each profile's
//! toggle is its own. An entry whose program is gone (the AppImage moved or
//! deleted, the package removed) is "stale": the page says so and turning
//! the setting off and on writes it afresh.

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

/// What the entry starts: `$APPIMAGE` when set (absolute), else `named`
/// (`$ANOTHERIM_LAUNCHER`) when `resolve` finds it, absolute or on
/// `path_var`, else the first file on `path_var` named as `exe` that
/// `resolve` (canonicalize) takes to the same file as `exe`, else `exe`.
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
    if let Some(named) = named.map(Path::new).filter(|p| !p.as_os_str().is_empty()) {
        let found = if named.is_absolute() {
            resolve(named).is_some()
        } else {
            named.components().count() == 1
                && path_var.is_some_and(|v| std::env::split_paths(v).filter(|d| d.is_absolute()).any(|d| resolve(&d.join(named)).is_some()))
        };
        if found {
            return named.to_path_buf();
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
/// backtick and dollar escaped inside double quotes).
fn quote(arg: &str) -> String {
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
    (!arg.is_empty()).then_some(arg)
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

/// Whether the app starts with the session by default here: Windows and
/// Linux, where the tray is what keeps it connected (the user, 2026-11-16);
/// not macOS. `os` is `std::env::consts::OS`.
pub fn on_by_default(os: &str) -> bool {
    matches!(os, "windows" | "linux")
}

/// Whether a start writes the entry: one whose program is gone (an
/// AppImage moved or deleted, the 0.7 AppImage's mount) is pointed here
/// again, the person having wanted the app started; none at all is written
/// when that is the default (`by_default`) and the setting was never set
/// (`recorded`, background.json's). One that starts a program that is
/// there is left as it is, as is none the person turned off.
pub fn write_at_start(by_default: bool, recorded: Option<bool>, entry: State) -> bool {
    match entry {
        State::Stale => true,
        State::Off => by_default && recorded.is_none(),
        State::On => false,
    }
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
    fn a_wrapper_named_launcher_is_started_by_name() {
        // Nix: the binary in libexec of a store path, the wrapper on PATH
        // resolving to a different file of another store path.
        let exe = Path::new("/nix/store/aaa-anotherim/libexec/anotherim/anotherim");
        let path = std::env::join_paths(["/run/wrappers/bin", "/run/current-system/sw/bin"]).unwrap();
        let links = resolver(&[
            ("/nix/store/aaa-anotherim/libexec/anotherim/anotherim", "/nix/store/aaa-anotherim/libexec/anotherim/anotherim"),
            ("/run/current-system/sw/bin/anotherim", "/nix/store/aaa-anotherim/bin/anotherim"),
        ]);
        let named = Some(OsStr::new("anotherim"));
        assert_eq!(launcher(None, named, exe, Some(&path), &links), Path::new("anotherim"));
        // An entry naming it is on while it is on PATH.
        let text = entry(&launcher(None, named, exe, Some(&path), &links), None);
        assert!(text.contains("Exec=anotherim --background\n"), "{text}");
        assert_eq!(state(Some(&text), Some(&path), |p| p == Path::new("/run/current-system/sw/bin/anotherim")), State::On);
        // Not on PATH, a path, or empty: the usual rules.
        assert_eq!(launcher(None, Some(OsStr::new("anotherim")), exe, Some(OsStr::new("/usr/bin")), &links), exe);
        assert_eq!(launcher(None, Some(OsStr::new("bin/anotherim")), exe, Some(&path), &links), exe);
        assert_eq!(launcher(None, Some(OsStr::new("")), exe, Some(&path), &links), exe);
        // An absolute one is taken when it is there; an AppImage still wins.
        let abs = Some(OsStr::new("/run/current-system/sw/bin/anotherim"));
        assert_eq!(launcher(None, abs, exe, None, &links), Path::new("/run/current-system/sw/bin/anotherim"));
        assert_eq!(launcher(Some(OsStr::new("/a.AppImage")), named, exe, Some(&path), &links), Path::new("/a.AppImage"));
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
        for p in ["/home/ann/Apps/another im/a.AppImage", "/opt/a$b/x", "/opt/q\"uote/x", "/opt/back\\slash/x", "/usr/bin/anotherim"] {
            let text = entry(Path::new(p), Some("work"));
            assert_eq!(program(&text).as_deref(), Some(p), "{text}");
        }
    }

    #[test]
    fn a_start_writes_the_entry_by_default_once_and_points_a_stale_one_here() {
        assert!(on_by_default("linux") && on_by_default("windows") && !on_by_default("macos"));
        // Never set: on by default, written.
        assert!(write_at_start(true, None, State::Off));
        assert!(!write_at_start(false, None, State::Off), "macOS: as before");
        // Set: kept, off as on.
        assert!(!write_at_start(true, Some(false), State::Off), "turned off by the person");
        assert!(!write_at_start(true, Some(true), State::On));
        assert!(!write_at_start(true, None, State::On), "an entry there already");
        // The copy it started moved: pointed here, whatever the default.
        assert!(write_at_start(true, Some(true), State::Stale));
        assert!(write_at_start(false, None, State::Stale));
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
