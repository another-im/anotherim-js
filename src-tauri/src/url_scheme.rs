//! The `xmpp:` scheme on Windows: what routes a link clicked in a browser or
//! another program to `anotherim.exe "xmpp:..."`, which deep_link.rs and the
//! single-instance plugin already take (`app.rs`). Without it Windows
//! offers to "get an app" for every room invite, contact link and the
//! server's web onboarding.
//!
//! Two writers, the same values:
//!
//! - the installer: Tauri's NSIS template writes `Software\Classes\xmpp`
//!   for the schemes `plugins.deep-link.desktop.schemes` names (given by
//!   docker/tauri-windows.sh) and removes them at uninstall when they still
//!   point at its exe; its hooks (src-tauri/windows/hooks.nsh) add and
//!   remove the Default apps registration below.
//! - the app at start, for the portable copy and for an installed one whose
//!   keys went missing: the scheme's keys, written only where they differ,
//!   and only while the scheme is unclaimed, already ours, or claimed by a
//!   program that no longer exists -- never taken from another XMPP client
//!   the person installed. Not under `--profile` or directories given by
//!   hand (`profile::own_store`), since a link should reach the default
//!   instance (app.rs says why).
//!
//! Beside the scheme, the app registers itself for Windows' Default apps
//! (Settings > Apps > Default apps, "Choose defaults by link type"):
//! `Software\RegisteredApplications` names `Software\im.another.messenger\
//! Capabilities`, whose `URLAssociations` maps `xmpp` to the ProgID
//! `im.another.messenger.xmpp`. These are ours alone, so they are kept up
//! to date for this exe whoever holds the scheme. A choice the person made
//! there (`UrlAssociations\xmpp\UserChoice`) wins over all of it, as it
//! should.
//!
//! Plain `std`, tested under `make test-shell`; the registry calls are
//! url_scheme_windows.rs (called from app.rs) over win_registry.rs.

/// The scheme.
pub const SCHEME: &str = "xmpp";

/// The scheme's key under HKEY_CURRENT_USER.
pub const CLASS_KEY: &str = r"Software\Classes\xmpp";

/// The ProgID Default apps hands the scheme to.
pub const PROG_ID: &str = "im.another.messenger.xmpp";

/// Where the app's capabilities are kept, below HKEY_CURRENT_USER.
pub const CAPABILITIES_KEY: &str = r"Software\im.another.messenger\Capabilities";

/// The list of applications Default apps offers.
pub const REGISTERED_KEY: &str = r"Software\RegisteredApplications";

/// The app's name in that list.
pub const REGISTERED_NAME: &str = "another.im";

/// One REG_SZ value: the key below HKEY_CURRENT_USER, the value's name
/// ("" for the key's default value) and its data.
pub type Value = (String, &'static str, String);

fn value(key: &str, name: &'static str, data: String) -> Value {
    (key.to_owned(), name, data)
}

/// The command a link opens: the exe, `--url`, the link. Not `"exe" "%1"`
/// (B1-M1): a program that hands Windows a link with a raw quote in it
/// (`xmpp:a@b" --webrtc-lib \\host\x.dll "`; browsers encode it, others
/// may not) splits it into more arguments, and those were read as flags.
/// After `--url` nothing is (args.rs `flags_part`).
pub fn open_command(exe: &str) -> String {
    format!("\"{exe}\" --url \"%1\"")
}

/// The command Tauri's NSIS template writes for the scheme, and every
/// version before `open_command` had `--url`: the installer's hooks and the
/// app at start rewrite it (`scheme_values` differs from it, so `to_write`
/// names it).
pub fn old_open_command(exe: &str) -> String {
    format!("\"{exe}\" \"%1\"")
}

/// The scheme's keys for `exe`, as the NSIS template writes them, so an
/// installed copy finds nothing to write at start.
pub fn scheme_values(exe: &str) -> Vec<Value> {
    vec![
        value(CLASS_KEY, "", "URL:im.another.messenger protocol".to_owned()),
        value(CLASS_KEY, "URL Protocol", String::new()),
        value(&format!(r"{CLASS_KEY}\DefaultIcon"), "", format!("\"{exe}\",0")),
        value(&format!(r"{CLASS_KEY}\shell\open\command"), "", open_command(exe)),
    ]
}

/// The Default apps registration for `exe`: the ProgID, the capabilities
/// and the entry naming them.
pub fn default_apps_values(exe: &str) -> Vec<Value> {
    let prog = format!(r"Software\Classes\{PROG_ID}");
    vec![
        value(&prog, "", "XMPP link".to_owned()),
        value(&format!(r"{prog}\DefaultIcon"), "", format!("\"{exe}\",0")),
        value(&format!(r"{prog}\shell\open\command"), "", open_command(exe)),
        value(CAPABILITIES_KEY, "ApplicationName", "another.im".to_owned()),
        value(CAPABILITIES_KEY, "ApplicationDescription", "Messages and calls over XMPP".to_owned()),
        value(&format!(r"{CAPABILITIES_KEY}\URLAssociations"), SCHEME, PROG_ID.to_owned()),
        value(REGISTERED_KEY, REGISTERED_NAME, CAPABILITIES_KEY.to_owned()),
    ]
}

/// Telegram's scheme, which this app is only ever offered for.
pub const TELEGRAM_SCHEME: &str = "tg";

/// The ProgID Default apps hands a `tg:` link to, where the user picks us.
pub const TELEGRAM_PROG_ID: &str = "im.another.messenger.tg";

/// That ProgID's key, below HKEY_CURRENT_USER.
pub fn telegram_class_key() -> String {
    format!(r"Software\Classes\{TELEGRAM_PROG_ID}")
}

/// The key that names which ProgID takes which scheme.
pub fn associations_key() -> String {
    format!(r"{CAPABILITIES_KEY}\URLAssociations")
}

/// This app among those Default apps offers for `tg:` links, written while
/// an account is linked to Telegram and removed when none is
/// (telegram_links.rs). Never `Software\Classes\tg`: that is the handler in
/// effect, Telegram's own, and a key made there with no command in it would
/// hide a machine-wide one.
pub fn telegram_values(exe: &str) -> Vec<Value> {
    let prog = telegram_class_key();
    vec![
        value(&prog, "", "Telegram link".to_owned()),
        value(&prog, "URL Protocol", String::new()),
        value(&format!(r"{prog}\DefaultIcon"), "", format!("\"{exe}\",0")),
        value(&format!(r"{prog}\shell\open\command"), "", open_command(exe)),
        value(&associations_key(), TELEGRAM_SCHEME, TELEGRAM_PROG_ID.to_owned()),
    ]
}

/// The program a command line starts, as CreateProcess reads it: the
/// quoted first word; for an unquoted line the shortest space-separated
/// prefix that names a file (`exists`), `C:\Program Files\X\x.exe "%1"`
/// being `C:\Program Files\X\x.exe` and not `C:\Program`, else the
/// first word.
fn program<'a>(line: &'a str, exists: &impl Fn(&str) -> bool) -> Option<&'a str> {
    let line = line.trim_start();
    if let Some(rest) = line.strip_prefix('"') {
        return rest.find('"').map(|end| &rest[..end]);
    }
    let first = line.find(' ').unwrap_or(line.len());
    if first == 0 {
        return None;
    }
    let found = line.match_indices(' ').map(|(at, _)| at).chain(std::iter::once(line.len())).map(|end| &line[..end]).find(|p| exists(p));
    Some(found.unwrap_or(&line[..first]))
}

/// `line` with each `%NAME%` that `lookup` knows replaced by its value, as
/// ExpandEnvironmentStrings does for a REG_EXPAND_SZ (names it does not
/// know, and a lone `%`, stay as written).
pub fn expand(line: &str, lookup: impl Fn(&str) -> Option<String>) -> String {
    let mut out = String::with_capacity(line.len());
    let mut rest = line;
    while let Some(start) = rest.find('%') {
        out.push_str(&rest[..start]);
        let after = &rest[start + 1..];
        match after.find('%') {
            Some(end) if end > 0 => match lookup(&after[..end]) {
                Some(value) => {
                    out.push_str(&value);
                    rest = &after[end + 1..];
                }
                None => {
                    // Unknown: the first `%` stays, the second may open a name.
                    out.push('%');
                    out.push_str(&after[..end]);
                    rest = &after[end..];
                }
            },
            _ => {
                out.push('%');
                rest = after;
            }
        }
    }
    out.push_str(rest);
    out
}

fn same_path(a: &str, b: &str) -> bool {
    let fold = |p: &str| p.strip_prefix(r"\\?\").unwrap_or(p).replace('/', "\\").to_lowercase();
    fold(a) == fold(b)
}

/// Whether the app at start may write the scheme's keys for `exe`, given
/// the command the scheme opens now: none, this exe's, or a program that
/// is gone (`exists` says whether a path is a file). Another client's
/// stays.
pub fn may_claim(current: Option<&str>, exe: &str, exists: impl Fn(&str) -> bool) -> bool {
    match current.map(str::trim).filter(|c| !c.is_empty()) {
        None => true,
        Some(line) => match program(line, &exists) {
            Some(p) => same_path(p, exe) || !exists(p),
            None => true,
        },
    }
}

/// Of `wanted`, the values to write: those the registry does not already
/// hold as they are (`have` reads one by key and name).
pub fn to_write(wanted: Vec<Value>, have: impl Fn(&str, &str) -> Option<String>) -> Vec<Value> {
    wanted.into_iter().filter(|(key, name, data)| have(key, name).as_deref() != Some(data.as_str())).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;

    const EXE: &str = r"C:\Users\Ann\AppData\Local\another.im\anotherim.exe";

    #[test]
    fn the_scheme_opens_this_exe_with_the_link_as_its_argument() {
        let values = scheme_values(EXE);
        assert!(values.contains(&(CLASS_KEY.to_owned(), "URL Protocol", String::new())), "{values:?}");
        assert!(values.contains(&(format!(r"{CLASS_KEY}\shell\open\command"), "", format!("\"{EXE}\" --url \"%1\""))));
        assert!(values.contains(&(format!(r"{CLASS_KEY}\DefaultIcon"), "", format!("\"{EXE}\",0"))));
    }

    #[test]
    fn the_values_are_the_installers_so_an_installed_copy_writes_nothing() {
        // What Tauri's NSIS template writes for a deep-link scheme (tauri-cli 2.12's installer.nsi).
        let nsis: HashMap<(String, &str), String> = [
            ((CLASS_KEY.to_owned(), "URL Protocol"), String::new()),
            ((CLASS_KEY.to_owned(), ""), "URL:im.another.messenger protocol".to_owned()),
            ((format!(r"{CLASS_KEY}\DefaultIcon"), ""), format!("\"{EXE}\",0")),
            ((format!(r"{CLASS_KEY}\shell\open\command"), ""), open_command(EXE)),
        ]
        .into_iter()
        .collect();
        assert!(to_write(scheme_values(EXE), |k, n| nsis.get(&(k.to_owned(), n)).cloned()).is_empty());
        // The template's own command (and every older version's) is
        // rewritten to the one with --url, and nothing else.
        let mut old = nsis.clone();
        old.insert((format!(r"{CLASS_KEY}\shell\open\command"), ""), old_open_command(EXE));
        let rewrite = to_write(scheme_values(EXE), |k, n| old.get(&(k.to_owned(), n)).cloned());
        assert_eq!(rewrite, vec![(format!(r"{CLASS_KEY}\shell\open\command"), "", open_command(EXE))]);
        // Ours in the old form is still ours to rewrite.
        assert!(may_claim(Some(&old_open_command(EXE)), EXE, |_: &str| true));
        // A copy moved elsewhere rewrites the two that name the exe.
        let moved = to_write(scheme_values(r"D:\another.im\anotherim.exe"), |k, n| nsis.get(&(k.to_owned(), n)).cloned());
        assert_eq!(moved.len(), 2, "{moved:?}");
    }

    #[test]
    fn default_apps_finds_the_app_by_its_capabilities() {
        let values = default_apps_values(EXE);
        assert!(values.contains(&(REGISTERED_KEY.to_owned(), "another.im", CAPABILITIES_KEY.to_owned())));
        assert!(values.contains(&(format!(r"{CAPABILITIES_KEY}\URLAssociations"), "xmpp", PROG_ID.to_owned())));
        assert!(values.contains(&(format!(r"Software\Classes\{PROG_ID}\shell\open\command"), "", open_command(EXE))));
        assert!(values.iter().any(|(k, n, _)| k == CAPABILITIES_KEY && *n == "ApplicationName"));
    }

    #[test]
    fn telegram_links_are_offered_and_never_taken() {
        let values = telegram_values(EXE);
        assert!(values.contains(&(format!(r"{CAPABILITIES_KEY}\URLAssociations"), "tg", TELEGRAM_PROG_ID.to_owned())));
        assert!(values.contains(&(format!(r"Software\Classes\{TELEGRAM_PROG_ID}\shell\open\command"), "", open_command(EXE))));
        assert!(values.iter().all(|(key, _, _)| !key.to_lowercase().starts_with(r"software\classes\tg")), "{values:?}");
        // Nothing of it at an install, nor by the start's own writes; all of it gone at an uninstall.
        assert!(default_apps_values(EXE).iter().chain(&scheme_values(EXE)).all(|(k, n, d)| !k.contains(TELEGRAM_PROG_ID) && *n != "tg" && d != TELEGRAM_PROG_ID));
        let hooks = include_str!("../windows/hooks.nsh");
        let (install, uninstall) = hooks.split_once("!macro NSIS_HOOK_POSTUNINSTALL").expect("the uninstall hook");
        let install = install.split_once("!macro NSIS_HOOK_POSTINSTALL").expect("the install hook").1;
        assert!(!install.contains("ANOTHERIM_TG_PROGID") && uninstall.contains(r#"DeleteRegKey HKCU "${ANOTHERIM_TG_PROGID}""#));
        assert!(hooks.contains(&format!(r#"!define ANOTHERIM_TG_PROGID "{}""#, telegram_class_key())));
    }

    #[test]
    fn the_scheme_is_never_taken_from_another_client() {
        let all = |_: &str| true;
        let none = |_: &str| false;
        assert!(may_claim(None, EXE, all), "unclaimed");
        assert!(may_claim(Some(""), EXE, all), "an empty command is none");
        assert!(may_claim(Some(&open_command(EXE)), EXE, all), "ours");
        assert!(may_claim(Some(&open_command(&EXE.to_uppercase())), EXE, all), "ours, spelled otherwise");
        let gajim = r#""C:\Program Files\Gajim\bin\Gajim.exe" "%1""#;
        assert!(!may_claim(Some(gajim), EXE, all), "another client's stays");
        assert!(may_claim(Some(gajim), EXE, none), "a program that is gone is no claim");
        // Another copy of ours that still exists keeps it: the installed one
        // over a portable copy started later, say.
        let other = open_command(r"D:\portable\anotherim.exe");
        assert!(!may_claim(Some(&other), EXE, all));
        assert!(may_claim(Some("bare"), EXE, none));
    }

    #[test]
    fn an_expandable_command_is_expanded_as_windows_does() {
        let env = |n: &str| (n.eq_ignore_ascii_case("ProgramFiles")).then(|| r"C:\Program Files".to_owned());
        assert_eq!(expand(r#""%ProgramFiles%\Gajim\Gajim.exe" "%1""#, env), r#""C:\Program Files\Gajim\Gajim.exe" "%1""#);
        assert_eq!(expand("%Unknown%\\x.exe %1", env), "%Unknown%\\x.exe %1");
        assert_eq!(expand("100% %ProgramFiles%", env), r"100% C:\Program Files");
        assert_eq!(expand("%%", env), "%%");
        assert_eq!(expand("plain", env), "plain");
        // Gajim's handler read through it is a claim, not "nobody".
        let gajim = expand(r#""%ProgramFiles%\Gajim\Gajim.exe" "%1""#, env);
        assert!(!may_claim(Some(&gajim), EXE, |p: &str| p == r"C:\Program Files\Gajim\Gajim.exe"));
    }

    #[test]
    fn an_unquoted_command_is_read_as_createprocess_reads_it() {
        let psi = r"C:\Program Files\Psi\psi.exe";
        let only_psi = |p: &str| p == psi;
        assert_eq!(program(r#"C:\Program Files\Psi\psi.exe "%1""#, &only_psi), Some(psi));
        assert_eq!(program(r"C:\Program Files\Psi\psi.exe %1", &only_psi), Some(psi));
        assert_eq!(program(psi, &only_psi), Some(psi));
        // Nothing there: the first word, which is gone.
        assert_eq!(program(r#"C:\Program Files\Psi\psi.exe "%1""#, &|_: &str| false), Some(r"C:\Program"));
        assert_eq!(program(r#""C:\a b\x.exe" "%1""#, &|_: &str| false), Some(r"C:\a b\x.exe"));
        assert_eq!(program(" ", &|_: &str| true), None);
        assert!(!may_claim(Some(r#"C:\Program Files\Psi\psi.exe "%1""#), EXE, only_psi), "an unquoted handler is still a claim");
        assert!(may_claim(Some(r#"C:\Program Files\Psi\psi.exe "%1""#), EXE, |_: &str| false), "and gone when nothing is there");
        assert!(may_claim(Some(&format!("{EXE} %1")), EXE, |p: &str| p == EXE), "an unquoted command of ours is ours");
    }

    #[test]
    fn the_installer_is_told_the_scheme() {
        let script = include_str!("../../docker/tauri-windows.sh");
        assert!(script.contains(r#""deep-link":{"desktop":{"schemes":["xmpp"]}}"#), "docker/tauri-windows.sh passes no xmpp scheme");
        assert!(script.contains("installerHooks"), "docker/tauri-windows.sh passes no installer hooks");
        // The hooks write what default_apps_values says, by the same names.
        let hooks = include_str!("../windows/hooks.nsh");
        for name in [CAPABILITIES_KEY, REGISTERED_KEY, REGISTERED_NAME, PROG_ID, "ApplicationName", "ApplicationDescription", "Messages and calls over XMPP", "XMPP link"] {
            assert!(hooks.contains(name), "hooks.nsh does not name {name}");
        }
        // An installer's in-place uninstall before it installs again (a
        // newer setup.exe run by hand) keeps the Default apps entry and the
        // Run values, as an update does.
        let after = hooks.split("!macro NSIS_HOOK_POSTUNINSTALL").nth(1).expect("hooks.nsh has no NSIS_HOOK_POSTUNINSTALL");
        let first_if = after.lines().find(|l| l.trim_start().starts_with("${If}")).unwrap_or_default();
        let next = after.lines().skip_while(|l| !l.trim_start().starts_with("${If}")).nth(1).unwrap_or_default();
        assert!(first_if.contains("$UpdateMode <> 1"), "the uninstall hook no longer spares an update");
        assert!(next.trim() == "${AndIf} $EXEDIR != $INSTDIR", "the uninstall hook no longer spares an in-place uninstall");
        // The hooks write the commands open_command and old_open_command
        // say, in NSIS' spelling: the scheme rewritten at install from the
        // template's, both removed at uninstall in either form.
        let nsis = |line: String| line.replace(EXE, r"$INSTDIR\${MAINBINARYNAME}.exe").replace('"', "$\\\"");
        for cmd in [open_command(EXE), old_open_command(EXE)] {
            assert!(hooks.contains(&nsis(cmd.clone())), "hooks.nsh does not name {cmd}");
        }
        assert!(hooks.contains(r"Software\Classes\xmpp\shell\open\command"), "hooks.nsh does not rewrite the scheme's command");
    }
}
