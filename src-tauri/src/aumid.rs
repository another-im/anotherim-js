//! The app's AppUserModelID on Windows, and what registers it.
//!
//! A Windows toast goes out as an AppUserModelID, and Windows heads it with
//! the name and icon registered for that ID. notify-rust sends as Windows
//! PowerShell's ID unless told another, so up to 0.6.9 every message
//! notice was titled "Windows PowerShell" with PowerShell's icon (issue
//! #28). Ours is the bundle's identifier, `im.another.messenger`, which is
//! what Tauri's NSIS installer already sets on the Start Menu and desktop
//! shortcuts it makes (its `SetLnkAppUserModelId`), so an installed copy is
//! registered by its shortcut, with the exe's own icon.
//!
//! The portable zip makes no shortcut, so there the app registers the ID
//! itself at start: `HKCU\Software\Classes\AppUserModelId\<id>`, with
//! `DisplayName` "another.im" and `IconUri` the `anotherim.ico` the zip
//! carries beside the exe -- written only when the values there differ (a
//! first start, or the folder moved), and only when no `uninstall.exe`
//! beside the exe says the installer put it there.
//!
//! Plain `std`, tested under `make test-shell`; the Windows calls are in
//! aumid_windows.rs.

use std::path::{Path, PathBuf};

/// The ID every toast goes out as and the process says it is: the bundle's
/// identifier (tauri.conf.json), which the installer's shortcuts carry.
pub const AUMID: &str = "im.another.messenger";

/// What Windows heads a toast with.
pub const DISPLAY_NAME: &str = "another.im";

/// The icon the portable zip carries beside `anotherim.exe`
/// (docker/windows-portable.sh).
pub const ICON_FILE: &str = "anotherim.ico";

/// What Tauri's NSIS installer leaves beside the exe, and the zip does not.
pub const UNINSTALLER: &str = "uninstall.exe";

/// The key under HKEY_CURRENT_USER that registers `aumid`.
pub fn key_path(aumid: &str) -> String {
    format!(r"Software\Classes\AppUserModelId\{aumid}")
}

/// The string values that key holds: the name, and the icon by its path.
pub fn values(icon: &Path) -> [(&'static str, String); 2] {
    [("DisplayName", DISPLAY_NAME.to_owned()), ("IconUri", icon.to_string_lossy().into_owned())]
}

/// The icon to register when the exe in `exe_dir` registers the ID itself:
/// a portable copy (no uninstaller beside it) that has its icon. None for
/// an installed copy, whose shortcut registers it, and for a folder without
/// the icon, where a key would point at nothing.
pub fn icon_to_register(exe_dir: &Path, exists: impl Fn(&Path) -> bool) -> Option<PathBuf> {
    if exists(&exe_dir.join(UNINSTALLER)) {
        return None;
    }
    let icon = exe_dir.join(ICON_FILE);
    exists(&icon).then_some(icon)
}

/// Of `wanted`, the values to write: those the registry does not already
/// hold as they are (`have` reads one by name), so a second start writes
/// nothing.
pub fn to_write<'a>(wanted: &'a [(&'static str, String)], have: impl Fn(&str) -> Option<String>) -> Vec<&'a (&'static str, String)> {
    wanted.iter().filter(|(name, value)| have(name).as_deref() != Some(value.as_str())).collect()
}

/// `s` as a NUL-terminated UTF-16 string, the registry's REG_SZ bytes.
pub fn wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(std::iter::once(0)).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::{HashMap, HashSet};

    #[test]
    fn the_id_is_the_bundle_identifier() {
        let conf = include_str!("../tauri.conf.json");
        assert!(conf.contains(&format!("\"identifier\": \"{AUMID}\"")), "tauri.conf.json's identifier is not {AUMID}");
        assert_eq!(AUMID, "im.another.messenger");
    }

    #[test]
    fn key_and_values_have_the_registry_shape() {
        assert_eq!(key_path(AUMID), r"Software\Classes\AppUserModelId\im.another.messenger");
        let icon = Path::new(r"C:\Apps\another.im-0.7.0").join(ICON_FILE);
        let v = values(&icon);
        assert_eq!(v[0], ("DisplayName", "another.im".to_owned()));
        assert_eq!(v[1].0, "IconUri");
        assert!(v[1].1.ends_with("anotherim.ico"));
    }

    #[test]
    fn only_a_portable_copy_with_its_icon_registers() {
        let dir = Path::new("/apps/another.im");
        // One lookup for the three folders, each the set of the files there.
        let exists = |files: HashSet<PathBuf>| move |p: &Path| files.contains(p);
        let portable: HashSet<PathBuf> = [dir.join(ICON_FILE), dir.join("anotherim.exe")].into();
        assert_eq!(icon_to_register(dir, exists(portable)), Some(dir.join(ICON_FILE)));
        let installed: HashSet<PathBuf> = [dir.join(ICON_FILE), dir.join(UNINSTALLER)].into();
        assert_eq!(icon_to_register(dir, exists(installed)), None);
        let no_icon: HashSet<PathBuf> = [dir.join("anotherim.exe")].into();
        assert_eq!(icon_to_register(dir, exists(no_icon)), None);
    }

    #[test]
    fn a_second_start_writes_nothing() {
        let wanted = values(Path::new(r"C:\a\anotherim.ico"));
        let empty: HashMap<&str, String> = HashMap::new();
        assert_eq!(to_write(&wanted, |n| empty.get(n).cloned()).len(), 2);
        let same: HashMap<&str, String> = wanted.iter().cloned().collect();
        assert!(to_write(&wanted, |n| same.get(n).cloned()).is_empty());
        // The folder moved: the icon's path alone is written again.
        let moved: HashMap<&str, String> =
            [("DisplayName", "another.im".to_owned()), ("IconUri", r"C:\old\anotherim.ico".to_owned())].into();
        let w = to_write(&wanted, |n| moved.get(n).cloned());
        assert_eq!(w.len(), 1);
        assert_eq!(w[0].0, "IconUri");
    }

    #[test]
    fn wide_strings_end_in_nul() {
        assert_eq!(wide("ab"), vec![0x61, 0x62, 0]);
        assert_eq!(wide(""), vec![0]);
    }
}
