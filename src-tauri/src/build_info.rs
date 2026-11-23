//! What the settings' version foot says of this build (the user,
//! 2026-11-23): the package the app came in, and the system and CPU the
//! binary runs on. Plain std, so `make test-shell` tests it without
//! libtacky.

use std::path::Path;

/// The package a packager names at build time (`ANOTHERIM_PACKAGE=rpm`,
/// `nix`, `aur`, `deb`, ...), ahead of anything the running system says.
const PACKAGE_AT_BUILD: Option<&str> = option_env!("ANOTHERIM_PACKAGE");

/// Which package of the desktop app this is: the build's own word when the
/// packager gave one, else what the system says. Windows: `windows-setup`
/// beside the installer's `uninstall.exe`, `windows-portable` from the zip;
/// macOS `macos`; on Linux the Flatpak (`$FLATPAK_ID`), an AppImage
/// (`$APPIMAGE`), then by where the binary lies (`linux_package`). The
/// Android app's build is its shell's to say (`buildKind`).
pub fn package_kind() -> String {
    if let Some(word) = PACKAGE_AT_BUILD.map(str::trim).filter(|w| !w.is_empty()) {
        return word.to_owned();
    }
    let exe = std::env::current_exe().unwrap_or_default();
    if cfg!(windows) {
        return windows_package(&exe).to_owned();
    }
    if cfg!(target_os = "macos") {
        return "macos".to_owned();
    }
    if std::env::var_os("FLATPAK_ID").is_some() {
        return "flatpak".to_owned();
    }
    if std::env::var_os("APPIMAGE").is_some() {
        return "appimage".to_owned();
    }
    linux_package(&exe, Path::new("/")).to_owned()
}

/// The Windows installer leaves `uninstall.exe` beside the program (Tauri's
/// NSIS); the portable zip has none.
pub fn windows_package(exe: &Path) -> &'static str {
    match exe.parent() {
        Some(dir) if dir.join("uninstall.exe").is_file() => "windows-setup",
        _ => "windows-portable",
    }
}

/// A Linux binary by where it lies, the system's root at `root`: in the Nix
/// store `nix`; under /usr or /opt the package database that holds it
/// (pacman's `another-im*` package: `aur`, dpkg's `another*` list naming the
/// binary: `deb`, an rpm database: `rpm`); anything else (`make app`, a
/// build in a home) `linux`.
pub fn linux_package(exe: &Path, root: &Path) -> &'static str {
    if exe.starts_with("/nix/store") {
        return "nix";
    }
    if !(exe.starts_with("/usr") || exe.starts_with("/opt")) {
        return "linux";
    }
    let names = |dir: &str| -> Vec<String> {
        std::fs::read_dir(root.join(dir))
            .map(|d| d.flatten().map(|e| e.file_name().to_string_lossy().into_owned()).collect())
            .unwrap_or_default()
    };
    if names("var/lib/pacman/local").iter().any(|n| n.starts_with("another-im")) {
        return "aur";
    }
    let exe_line = exe.to_string_lossy();
    let in_dpkg = names("var/lib/dpkg/info").iter().filter(|n| n.starts_with("another") && n.ends_with(".list")).any(|n| {
        std::fs::read_to_string(root.join("var/lib/dpkg/info").join(n)).is_ok_and(|list| list.lines().any(|l| l == exe_line))
    });
    if in_dpkg {
        return "deb";
    }
    if root.join("var/lib/rpm").is_dir() || root.join("usr/lib/sysimage/rpm").is_dir() {
        return "rpm";
    }
    "linux"
}

/// The system and CPU this binary was built for, as Rust names them
/// (`std::env::consts`): `["linux", "x86_64"]`, `["android", "aarch64"]`,
/// `["macos", "aarch64"]`. The page words them (preferences.ts `targetWords`).
pub fn target() -> [&'static str; 2] {
    [std::env::consts::OS, std::env::consts::ARCH]
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    fn root(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("build-info-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn nix_store_and_a_home_build() {
        let r = root("plain");
        assert_eq!(linux_package(Path::new("/nix/store/abc-another-im/libexec/anotherim/anotherim"), &r), "nix");
        assert_eq!(linux_package(Path::new("/home/ann/src/anotherim-js/src-tauri/target/release/anotherim"), &r), "linux");
        // Under /usr with no database that holds it.
        assert_eq!(linux_package(Path::new("/usr/bin/anotherim"), &r), "linux");
    }

    #[test]
    fn the_package_database_that_holds_it() {
        let r = root("aur");
        std::fs::create_dir_all(r.join("var/lib/pacman/local/another-im-tauri-0.9.0-1")).unwrap();
        assert_eq!(linux_package(Path::new("/usr/lib/another-im-tauri/anotherim"), &r), "aur");

        let r = root("deb");
        std::fs::create_dir_all(r.join("var/lib/dpkg/info")).unwrap();
        std::fs::write(r.join("var/lib/dpkg/info/another.im.list"), "/.\n/usr\n/usr/bin\n/usr/bin/anotherim\n").unwrap();
        assert_eq!(linux_package(Path::new("/usr/bin/anotherim"), &r), "deb");
        // A list that does not name this binary is someone else's.
        assert_eq!(linux_package(Path::new("/usr/local/bin/anotherim"), &r), "linux");

        let r = root("rpm");
        std::fs::create_dir_all(r.join("var/lib/rpm")).unwrap();
        assert_eq!(linux_package(Path::new("/usr/bin/anotherim"), &r), "rpm");
        let r = root("sysimage");
        std::fs::create_dir_all(r.join("usr/lib/sysimage/rpm")).unwrap();
        assert_eq!(linux_package(Path::new("/opt/another.im/anotherim"), &r), "rpm");
    }

    #[test]
    fn windows_installer_or_zip() {
        let dir = root("win");
        let exe = dir.join("anotherim.exe");
        assert_eq!(windows_package(&exe), "windows-portable");
        std::fs::write(dir.join("uninstall.exe"), b"").unwrap();
        assert_eq!(windows_package(&exe), "windows-setup");
    }

    #[test]
    fn target_is_rusts_own_words() {
        assert_eq!(target(), [std::env::consts::OS, std::env::consts::ARCH]);
        assert!(!target()[1].is_empty());
    }
}
