//! The launcher entry the unread count is put on (`badge.rs`): which desktop
//! file IDs this copy of the app is known by, and the properties of the
//! `com.canonical.Unity.LauncherEntry.Update` signal that carries the count.
//!
//! The signal is what Telegram Desktop sends and what Ubuntu Dock, Dash to
//! Dock, Dash to Panel, Plank and KDE's task manager listen for: a broadcast
//! on the session bus naming the app as `application://<desktop id>`, with
//! `count` and `count-visible`. A dock shows it on the launcher whose
//! desktop file has that ID, so the ID must be the one the desktop knows the
//! installed copy by -- which depends on how it was installed:
//!
//! - **Flatpak**: `$FLATPAK_ID.desktop` (`im.another.messenger.desktop`).
//! - **.deb** (`cargo tauri bundle`): the bundler names the file after the
//!   product, `another.im.desktop`.
//! - **AppImage**: inside it `im.another.messenger.desktop` (docker/appimage.sh),
//!   but an AppImage run straight from a download has no installed desktop
//!   file at all, and the integrators install theirs under names of their
//!   own: AppImageLauncher and appimaged as `appimagekit_<md5>-<name>.desktop`,
//!   Gear Lever as `gearlever_<name>_<hash>.desktop`, all in
//!   `~/.local/share/applications`. What every one of them has in common is
//!   an `Exec=` naming the AppImage's own path, which the runtime hands the
//!   app as `$APPIMAGE`; so those files are found by that.
//!
//! Outside a Flatpak every candidate is sent: a dock ignores an ID it has no
//! launcher for, and a copy installed one way and run another (a .deb beside
//! a downloaded AppImage) still lights the launcher that is pinned.
//!
//! Plain `std`, tested under `make test-shell`.

use std::path::{Path, PathBuf};

/// The ID the Flatpak and the AppImage's own desktop file use.
pub const APP_ID: &str = "im.another.messenger";
/// The .deb's desktop file: tauri-bundler names it `<productName>.desktop`.
pub const DEB_DESKTOP: &str = "another.im.desktop";
/// Any object path will do for a broadcast; libunity uses this prefix.
pub const OBJECT_PATH: &str = "/com/canonical/unity/launcherentry/anotherim";
pub const INTERFACE: &str = "com.canonical.Unity.LauncherEntry";
pub const SIGNAL: &str = "Update";

/// The desktop file IDs to send the count for, in the order tried.
///
/// `flatpak_id` is `$FLATPAK_ID`, `appimage` `$APPIMAGE`, `data_dirs` the
/// XDG data directories (`data_dirs`), whose `applications/` are searched
/// for an integrated AppImage's entry.
pub fn desktop_ids(flatpak_id: Option<&str>, appimage: Option<&Path>, data_dirs: &[PathBuf]) -> Vec<String> {
    if let Some(id) = flatpak_id.filter(|s| !s.is_empty()) {
        return vec![format!("{id}.desktop")];
    }
    let mut ids = vec![format!("{APP_ID}.desktop"), DEB_DESKTOP.to_string()];
    if let Some(image) = appimage.filter(|p| !p.as_os_str().is_empty()) {
        for dir in data_dirs {
            for id in integrated(&dir.join("applications"), image) {
                if !ids.contains(&id) {
                    ids.push(id);
                }
            }
        }
    }
    ids
}

/// The desktop files in `dir` whose `Exec=` runs `image`, by file name (the
/// desktop file ID of a file directly in `applications/`), sorted.
pub fn integrated(dir: &Path, image: &Path) -> Vec<String> {
    let Some(image) = image.to_str() else { return Vec::new() };
    let Ok(entries) = std::fs::read_dir(dir) else { return Vec::new() };
    let mut found: Vec<String> = entries
        .flatten()
        .filter_map(|e| {
            let name = e.file_name().into_string().ok()?;
            if !name.ends_with(".desktop") {
                return None;
            }
            let text = std::fs::read_to_string(e.path()).ok()?;
            runs(&text, image).then_some(name)
        })
        .collect();
    found.sort();
    found
}

/// Whether a desktop file's `Exec=` (or `TryExec=`) names `image`.
pub fn runs(desktop: &str, image: &str) -> bool {
    desktop.lines().any(|line| {
        let line = line.trim_start();
        let value = line.strip_prefix("Exec=").or_else(|| line.strip_prefix("TryExec="));
        value.is_some_and(|v| v.contains(image))
    })
}

/// `$XDG_DATA_HOME` (or `~/.local/share`), then `$XDG_DATA_DIRS` (or
/// `/usr/local/share:/usr/share`), as the base directory spec has them.
pub fn data_dirs(data_home: Option<&str>, home: Option<&str>, data_dirs: Option<&str>) -> Vec<PathBuf> {
    let mut dirs = Vec::new();
    match (data_home.filter(|s| !s.is_empty()), home.filter(|s| !s.is_empty())) {
        (Some(d), _) => dirs.push(PathBuf::from(d)),
        (None, Some(h)) => dirs.push(Path::new(h).join(".local/share")),
        (None, None) => {}
    }
    let system = data_dirs.filter(|s| !s.is_empty()).unwrap_or("/usr/local/share:/usr/share");
    dirs.extend(system.split(':').filter(|s| !s.is_empty()).map(PathBuf::from));
    dirs
}

/// `application://<id>`, the signal's first argument.
pub fn app_uri(id: &str) -> String {
    format!("application://{id}")
}

/// The signal's properties for `count` unread: the count, shown when not 0.
pub fn count_props(count: i64) -> (i64, bool) {
    let count = count.max(0);
    (count, count > 0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn with_no_home_only_the_system_directories_are_looked_in() {
        assert_eq!(data_dirs(None, None, None), vec![PathBuf::from("/usr/local/share"), PathBuf::from("/usr/share")]);
        assert_eq!(data_dirs(Some(""), Some(""), Some("")), vec![PathBuf::from("/usr/local/share"), PathBuf::from("/usr/share")]);
    }

    fn scratch(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("anotherim-launcher-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("applications")).unwrap();
        dir
    }

    #[test]
    fn a_flatpak_is_its_app_id_alone() {
        let ids = desktop_ids(Some("im.another.messenger"), Some(Path::new("/x.AppImage")), &[]);
        assert_eq!(ids, vec!["im.another.messenger.desktop"]);
    }

    #[test]
    fn otherwise_the_appimage_and_deb_ids() {
        let ids = desktop_ids(None, None, &[]);
        assert_eq!(ids, vec!["im.another.messenger.desktop", "another.im.desktop"]);
        assert_eq!(desktop_ids(Some(""), None, &[]), ids);
    }

    #[test]
    fn an_integrated_appimage_is_found_by_its_exec() {
        let home = scratch("int");
        let apps = home.join("applications");
        let image = "/home/ann/Applications/another-im-tauri-0.2.2-x86_64_abc123.AppImage";
        std::fs::write(
            apps.join("appimagekit_0a1b2c-another.im.desktop"),
            format!("[Desktop Entry]\nName=another.im\nExec={image} %U\nTryExec={image}\n"),
        )
        .unwrap();
        std::fs::write(
            apps.join("gearlever_another.im_9f8e7d.desktop"),
            format!("[Desktop Entry]\nName=another.im\nExec=\"{image}\"\n"),
        )
        .unwrap();
        std::fs::write(apps.join("other.desktop"), "[Desktop Entry]\nExec=/usr/bin/other\n").unwrap();
        std::fs::write(apps.join("notes.txt"), format!("Exec={image}\n")).unwrap();
        let ids = desktop_ids(None, Some(Path::new(image)), &[home.clone(), PathBuf::from("/nonexistent")]);
        assert_eq!(
            ids,
            vec![
                "im.another.messenger.desktop",
                "another.im.desktop",
                "appimagekit_0a1b2c-another.im.desktop",
                "gearlever_another.im_9f8e7d.desktop",
            ]
        );
        let _ = std::fs::remove_dir_all(&home);
    }

    #[test]
    fn exec_must_name_the_image() {
        assert!(runs("[Desktop Entry]\nExec=/a/b.AppImage --x\n", "/a/b.AppImage"));
        assert!(!runs("[Desktop Entry]\nName=/a/b.AppImage\n", "/a/b.AppImage"));
        assert!(!runs("[Desktop Entry]\nExec=/a/c.AppImage\n", "/a/b.AppImage"));
    }

    #[test]
    fn data_dirs_follow_the_base_directory_spec() {
        assert_eq!(
            data_dirs(None, Some("/home/ann"), None),
            vec![PathBuf::from("/home/ann/.local/share"), PathBuf::from("/usr/local/share"), PathBuf::from("/usr/share")]
        );
        assert_eq!(data_dirs(Some("/d"), Some("/home/ann"), Some("/s1::/s2")), vec![PathBuf::from("/d"), PathBuf::from("/s1"), PathBuf::from("/s2")]);
    }

    #[test]
    fn the_count_is_hidden_at_zero() {
        assert_eq!(count_props(7), (7, true));
        assert_eq!(count_props(0), (0, false));
        assert_eq!(count_props(-3), (0, false));
        assert_eq!(app_uri("im.another.messenger.desktop"), "application://im.another.messenger.desktop");
    }
}
