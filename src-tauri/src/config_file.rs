//! The shell's own small files in the app's config directory: `tray.json`,
//! `background.json`, `window.json`, and the push keys.
//!
//! A file is written beside itself and renamed over, so a crash or a full
//! disk in the middle leaves the old one whole rather than an empty or half
//! file (which would read back as the defaults, or for the push keys as a
//! new key the push server does not know). The rest is plain `std`, so
//! `make test-shell` compiles this file alone.

use std::io;
use std::path::{Path, PathBuf};

/// `name` in the app's config directory; when there is none (no home), in
/// this process's own private directory (`session_dir`), where a setting
/// at least lasts the session. Never the shared temporary directory
/// itself, where another account could have left a file for us to read
/// (AUD-N3 N3-5).
#[cfg(feature = "desktop")]
pub fn path(app: &tauri::AppHandle, name: &str) -> PathBuf {
    use tauri::Manager;
    app.path().app_config_dir().unwrap_or_else(|_| session_dir()).join(name)
}

/// A directory of this process alone under the system's temporary one:
/// made fresh, 0700 on Unix, never one that was there before. Once per
/// process; if none can be made, a name in it that does not exist.
pub fn session_dir() -> PathBuf {
    static DIR: std::sync::OnceLock<PathBuf> = std::sync::OnceLock::new();
    DIR.get_or_init(|| {
        let base = std::env::temp_dir();
        fresh_private_dir(&base).unwrap_or_else(|_| base.join(format!("anotherim-{}-none", std::process::id())).join("none"))
    })
    .clone()
}

fn fresh_private_dir(base: &Path) -> io::Result<PathBuf> {
    let mut builder = std::fs::DirBuilder::new();
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        builder.mode(0o700);
    }
    let nanos = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.subsec_nanos());
    let mut last = io::Error::other("no attempt");
    for n in 0..16u32 {
        let dir = base.join(format!("anotherim-{}-{nanos:08x}-{n}", std::process::id()));
        // `create`, not `create_all`: a name someone made first is refused.
        match builder.create(&dir) {
            Ok(()) => return Ok(dir),
            Err(e) => last = e,
        }
    }
    Err(last)
}

/// Write `bytes` to `path` whole or not at all, creating its directory.
/// `private`: readable by the user alone (0600 on Unix), whatever mode an
/// older file had, since the file is a new one each time.
pub fn save(path: &Path, bytes: &[u8], private: bool) -> io::Result<()> {
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    let tmp = temp_beside(path);
    // A leftover from a crash keeps its mode through a truncating open.
    let _ = std::fs::remove_file(&tmp);
    let written = write_new(&tmp, bytes, private).and_then(|()| std::fs::rename(&tmp, path));
    if written.is_err() {
        let _ = std::fs::remove_file(&tmp);
    }
    written
}

fn temp_beside(path: &Path) -> PathBuf {
    let mut name = path.file_name().unwrap_or_default().to_os_string();
    name.push(".new");
    path.with_file_name(name)
}

fn write_new(path: &Path, bytes: &[u8], private: bool) -> io::Result<()> {
    use std::io::Write;
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(if private { 0o600 } else { 0o666 });
    }
    #[cfg(not(unix))]
    let _ = private;
    let mut f = options.open(path)?;
    f.write_all(bytes)?;
    f.sync_all()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn dir(tag: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("anotherim-config-file-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        d
    }

    #[test]
    fn a_file_is_replaced_whole_and_its_directory_made() {
        let d = dir("replace");
        let p = d.join("sub").join("tray.json");
        save(&p, b"{\"close_to_tray\":true}", false).unwrap();
        save(&p, b"{}", false).unwrap();
        assert_eq!(std::fs::read(&p).unwrap(), b"{}");
        assert!(!temp_beside(&p).exists());
        std::fs::remove_dir_all(&d).unwrap();
    }

    #[test]
    fn a_failed_write_leaves_the_old_file() {
        let d = dir("failed");
        let p = d.join("keys.json");
        save(&p, b"old", true).unwrap();
        // A directory where the file would be renamed to: the rename fails.
        let blocked = d.join("blocked");
        std::fs::create_dir_all(blocked.join("inside")).unwrap();
        assert!(save(&blocked, b"new", true).is_err());
        assert!(!temp_beside(&blocked).exists());
        assert_eq!(std::fs::read(&p).unwrap(), b"old");
        std::fs::remove_dir_all(&d).unwrap();
    }

    #[test]
    fn without_a_config_directory_the_files_are_the_process_own() {
        let d = dir("session");
        std::fs::create_dir_all(&d).unwrap();
        let a = fresh_private_dir(&d).unwrap();
        let b = fresh_private_dir(&d).unwrap();
        assert!(a != b && a.starts_with(&d) && a.is_dir());
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(std::fs::metadata(&a).unwrap().permissions().mode() & 0o777, 0o700);
        }
        let s = session_dir();
        assert_eq!(s, session_dir());
        assert!(s != std::env::temp_dir() && s.starts_with(std::env::temp_dir()) && s.is_dir());
        std::fs::remove_dir_all(&d).unwrap();
        let _ = std::fs::remove_dir(&s);
    }

    #[cfg(unix)]
    #[test]
    fn a_private_file_is_the_users_alone_even_over_an_open_one() {
        use std::os::unix::fs::PermissionsExt;
        let d = dir("private");
        let p = d.join("unifiedpush.json");
        std::fs::create_dir_all(&d).unwrap();
        std::fs::write(&p, b"old").unwrap();
        std::fs::set_permissions(&p, std::fs::Permissions::from_mode(0o644)).unwrap();
        std::fs::write(temp_beside(&p), b"leftover").unwrap();
        std::fs::set_permissions(temp_beside(&p), std::fs::Permissions::from_mode(0o644)).unwrap();
        save(&p, b"secret", true).unwrap();
        assert_eq!(std::fs::metadata(&p).unwrap().permissions().mode() & 0o777, 0o600);
        assert_eq!(std::fs::read(&p).unwrap(), b"secret");
        std::fs::remove_dir_all(&d).unwrap();
    }
}
