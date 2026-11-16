//! Windows' autostart (background.rs's `autostart` setting): a value under
//! `HKCU\Software\Microsoft\Windows\CurrentVersion\Run` that starts the app
//! hidden at login, as Telegram Desktop and Signal Desktop do. Windows has
//! no push path of its own here (no UnifiedPush, no WNS), so without it the
//! app is offline after every restart until it is started by hand.
//!
//! - The value is named after the app's identifier, and after the profile
//!   under `--profile NAME` (`im.another.messenger.profile-NAME`), so each
//!   profile has its own entry and a profile's toggle never starts the
//!   default store; its data is the exe's path, quoted, `--background`, and
//!   the profile's flag when there is one.
//! - The setting reads back from the registry: on when the value is there,
//!   names this very exe (a portable copy moved elsewhere reads as off, its
//!   entry stale) and Task Manager's Startup tab has not turned it off.
//!   That tab keeps its word in `...\Explorer\StartupApproved\Run` under the
//!   same name: a REG_BINARY whose first byte is even while the entry runs
//!   (02, 06) and odd once it is turned off there (03, 07). Turning the
//!   setting on here removes that word, so Windows takes the entry as on;
//!   turning it off removes both.
//!
//! Plain `std`, tested under `make test-shell`; the registry calls are in
//! background.rs's Windows arm over win_registry.rs.

/// The key the entry goes under, below HKEY_CURRENT_USER.
pub const RUN_KEY: &str = r"Software\Microsoft\Windows\CurrentVersion\Run";

/// Where Task Manager's Startup tab keeps an entry turned off.
pub const APPROVED_KEY: &str = r"Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run";

/// The flag that starts the app hidden (background.rs `BACKGROUND_FLAG`,
/// said again so this file builds alone).
pub const BACKGROUND_FLAG: &str = "--background";

/// The entry's value name: the app's identifier, the profile's after it.
pub fn value_name(id: &str, profile: Option<&str>) -> String {
    match profile {
        Some(name) => format!("{id}.profile-{name}"),
        None => id.to_owned(),
    }
}

/// The entry's command line: the exe quoted (a path under "Program Files"
/// or a user name with a space would split otherwise), started hidden, in
/// its profile. A profile's name is letters, digits, '.', '_' and '-'
/// (profile.rs `valid`), so it needs no quoting.
pub fn command(exe: &str, profile: Option<&str>) -> String {
    let mut line = format!("\"{exe}\" {BACKGROUND_FLAG}");
    if let Some(name) = profile {
        line.push_str(" --profile ");
        line.push_str(name);
    }
    line
}

/// The program a command line starts: the quoted first word, or the first
/// word up to a space when it is not quoted.
pub fn program(line: &str) -> Option<&str> {
    let line = line.trim_start();
    if let Some(rest) = line.strip_prefix('"') {
        return rest.find('"').map(|end| &rest[..end]);
    }
    let end = line.find(' ').unwrap_or(line.len());
    (end > 0).then(|| &line[..end])
}

/// A path as Windows compares paths: no `\\?\` prefix, backslashes, case folded.
fn folded(path: &str) -> String {
    let path = path.strip_prefix(r"\\?\").unwrap_or(path);
    path.replace('/', "\\").to_lowercase()
}

/// Whether two spellings name the same exe.
pub fn same_exe(a: &str, b: &str) -> bool {
    folded(a) == folded(b)
}

/// Whether Task Manager lets the entry run: no word there, or an even first byte.
pub fn approved(word: Option<&[u8]>) -> bool {
    match word.and_then(|w| w.first()) {
        Some(first) => first & 1 == 0,
        None => true,
    }
}

/// Whether the setting is on, from what the registry holds: the `Run`
/// value's command line, if any, this exe, and the Startup tab's word.
pub fn enabled(run_value: Option<&str>, exe: &str, word: Option<&[u8]>) -> bool {
    run_value.and_then(program).is_some_and(|p| same_exe(p, exe)) && approved(word)
}

/// Where the installer leaves the person's "Start with Windows" unticked on
/// its finish page (src-tauri/windows/hooks.nsh): `OFF_MARK`, a DWORD 1,
/// under the app's key below HKEY_CURRENT_USER, which the app takes as the
/// setting turned off and removes.
pub const CHOICE_KEY: &str = r"Software\im.another.messenger";
pub const OFF_MARK: &str = "AutostartOff";

/// Whether a start writes the `Run` value (background.rs): one naming
/// another exe that is gone (a portable copy moved) is taken over by this
/// one; none at all is written when that is the default (`by_default`) and
/// the setting was never set (`recorded`) -- neither here, nor in Task
/// Manager's Startup tab (its word without a value), nor by the
/// installer's box. A value turned off in Task Manager, one naming this
/// exe, or one naming another copy that is there is left alone.
pub fn write_at_start(by_default: bool, recorded: Option<bool>, run_value: Option<&str>, exe: &str, word: Option<&[u8]>, exists: impl Fn(&str) -> bool) -> bool {
    let Some(line) = run_value else {
        return by_default && recorded.is_none() && word.is_none();
    };
    if !approved(word) {
        return false;
    }
    match program(line) {
        Some(p) => !same_exe(p, exe) && !exists(p),
        None => true,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const EXE: &str = r"C:\Users\Ann Lee\AppData\Local\another.im\anotherim.exe";

    #[test]
    fn each_profile_has_its_own_entry() {
        assert_eq!(value_name("im.another.messenger", None), "im.another.messenger");
        assert_eq!(value_name("im.another.messenger", Some("work")), "im.another.messenger.profile-work");
    }

    #[test]
    fn the_command_quotes_the_exe_and_carries_the_profile() {
        assert_eq!(command(EXE, None), format!("\"{EXE}\" --background"));
        assert_eq!(command(EXE, Some("work")), format!("\"{EXE}\" --background --profile work"));
        assert_eq!(program(&command(EXE, Some("work"))), Some(EXE));
    }

    #[test]
    fn the_program_is_the_first_word_quoted_or_not() {
        assert_eq!(program(r#""C:\a b\x.exe" --background"#), Some(r"C:\a b\x.exe"));
        assert_eq!(program(r"C:\ab\x.exe --background"), Some(r"C:\ab\x.exe"));
        assert_eq!(program(r"C:\ab\x.exe"), Some(r"C:\ab\x.exe"));
        assert_eq!(program(r#""C:\unterminated"#), None);
        assert_eq!(program(""), None);
        assert_eq!(program("   "), None);
    }

    #[test]
    fn the_same_exe_is_found_whatever_its_spelling() {
        assert!(same_exe(EXE, &EXE.to_uppercase()));
        assert!(same_exe(EXE, &format!(r"\\?\{EXE}")));
        assert!(same_exe(EXE, &EXE.replace('\\', "/")));
        assert!(!same_exe(EXE, r"D:\portable\anotherim.exe"));
    }

    #[test]
    fn the_setting_is_on_only_for_this_exe_and_while_the_startup_tab_allows_it() {
        let line = command(EXE, None);
        assert!(enabled(Some(&line), EXE, None));
        assert!(enabled(Some(&line), EXE, Some(&[2, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0])));
        assert!(enabled(Some(&line), EXE, Some(&[6, 0, 0, 0])));
        // Turned off in Task Manager's Startup tab.
        assert!(!enabled(Some(&line), EXE, Some(&[3, 0, 0, 0, 1, 2, 3, 4, 5, 6, 7, 8])));
        assert!(!enabled(Some(&line), EXE, Some(&[7])));
        // A portable copy moved elsewhere: its entry is stale, the setting off.
        assert!(!enabled(Some(&line), r"E:\another.im\anotherim.exe", None));
        // No entry.
        assert!(!enabled(None, EXE, None));
        // An empty word is no word.
        assert!(enabled(Some(&line), EXE, Some(&[])));
    }

    #[test]
    fn a_start_writes_the_value_by_default_once_and_takes_over_a_moved_copys() {
        let none = |_: &str| false;
        let line = command(EXE, None);
        // Never set anywhere: written.
        assert!(write_at_start(true, None, None, EXE, None, none));
        assert!(!write_at_start(false, None, None, EXE, None, none), "not the default here");
        assert!(!write_at_start(true, Some(false), None, EXE, None, none), "turned off in the app or the installer");
        assert!(!write_at_start(true, None, None, EXE, Some(&[3, 0, 0, 0]), none), "Task Manager's word left behind");
        // This exe's: left alone, on or turned off in Task Manager.
        assert!(!write_at_start(true, None, Some(&line), EXE, None, none));
        assert!(!write_at_start(true, Some(true), Some(&line), EXE, Some(&[3]), none));
        // A portable copy moved: the old path gone, this one takes it over.
        let moved = command(r"E:\old\anotherim.exe", None);
        assert!(write_at_start(true, Some(true), Some(&moved), EXE, None, none));
        assert!(write_at_start(false, Some(false), Some(&moved), EXE, None, none), "the value is the setting");
        // ... unless it was turned off in Task Manager, or that copy is still there.
        assert!(!write_at_start(true, Some(true), Some(&moved), EXE, Some(&[3]), none));
        assert!(!write_at_start(true, Some(true), Some(&moved), EXE, None, |p| p == r"E:\old\anotherim.exe"));
        // A value with no program: written afresh.
        assert!(write_at_start(true, Some(true), Some(""), EXE, None, none));
    }

    #[test]
    fn the_flag_is_the_one_background_rs_reads() {
        // background.rs reads autostart_entry.rs's flag.
        assert!(include_str!("background.rs").contains("pub use crate::autostart_entry::BACKGROUND_FLAG;"));
        let src = include_str!("autostart_entry.rs");
        assert!(src.contains(&format!("pub const BACKGROUND_FLAG: &str = \"{BACKGROUND_FLAG}\";")));
    }

    #[test]
    fn the_installer_leaves_the_mark_this_file_reads() {
        let hooks = include_str!("../windows/hooks.nsh");
        assert!(hooks.contains(&format!(r#"!define ANOTHERIM_KEY "{CHOICE_KEY}""#)), "hooks.nsh names another key");
        assert!(hooks.contains(&format!(r#"WriteRegDWORD HKCU "${{ANOTHERIM_KEY}}" "{OFF_MARK}" 1"#)));
        assert!(hooks.contains(&format!(r#"DeleteRegValue HKCU "${{ANOTHERIM_KEY}}" "{OFF_MARK}""#)));
        // The app's settings file as background.rs pretty-prints it.
        assert!(hooks.contains(r#"'  "autostart": false'"#));
    }
}
