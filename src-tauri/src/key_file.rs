//! A small private file that holds keys (`unifiedpush.json`, the desktop's
//! and the Android app's): written whole or not at all, and read so that a
//! file that is missing is told apart from one that is there and does not
//! read, which must never be taken as "make new keys" -- a rotated key
//! silently breaks every push registered with the old one. Plain `std`,
//! tested alone under `make test-shell`.

use std::io::Write;
use std::path::{Path, PathBuf};

/// The file's bytes; `None` when there is no file. Any other error is the
/// caller's to report, not to paper over.
pub fn read(path: &Path) -> std::io::Result<Option<Vec<u8>>> {
    match std::fs::read(path) {
        Ok(b) => Ok(Some(b)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e),
    }
}

/// Write `bytes` to `path`, owner-only, atomically: into a temporary file
/// beside it, synced, then renamed over it, so a crash or a second writer
/// leaves the old file or the new one, never half of either. The directory
/// is made when missing.
pub fn write_private(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    let tmp = temp_path(path);
    let written = (|| {
        let mut f = create_private(&tmp)?;
        f.write_all(bytes)?;
        f.sync_all()
    })();
    let done = written.and_then(|()| std::fs::rename(&tmp, path));
    if done.is_err() {
        let _ = std::fs::remove_file(&tmp);
    }
    done
}

/// `.<name>.<pid>.tmp` beside `path`: one per process, so two never share one.
fn temp_path(path: &Path) -> PathBuf {
    let name = path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    path.with_file_name(format!(".{name}.{}.tmp", std::process::id()))
}

#[cfg(unix)]
fn create_private(path: &Path) -> std::io::Result<std::fs::File> {
    use std::os::unix::fs::OpenOptionsExt;
    std::fs::OpenOptions::new().write(true).create(true).truncate(true).mode(0o600).open(path)
}

#[cfg(not(unix))]
fn create_private(path: &Path) -> std::io::Result<std::fs::File> {
    std::fs::OpenOptions::new().write(true).create(true).truncate(true).open(path)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn dir(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("anotherim-key-file-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        d
    }

    #[test]
    fn a_missing_file_is_none_and_another_error_is_an_error() {
        let d = dir("missing");
        assert!(read(&d.join("keys.json")).unwrap().is_none());
        std::fs::create_dir_all(d.join("a-dir")).unwrap();
        // A directory where the file should be: there, and not readable as one.
        assert!(read(&d.join("a-dir")).is_err());
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn the_file_is_written_whole_into_a_new_directory_and_replaced_whole() {
        let d = dir("write");
        let p = d.join("sub").join("keys.json");
        write_private(&p, b"{\"first\":1}").unwrap();
        assert_eq!(read(&p).unwrap().unwrap(), b"{\"first\":1}");
        write_private(&p, b"{}").unwrap();
        assert_eq!(read(&p).unwrap().unwrap(), b"{}");
        // No temporary file is left beside it.
        let names: Vec<_> = std::fs::read_dir(p.parent().unwrap()).unwrap().map(|e| e.unwrap().file_name()).collect();
        assert_eq!(names, vec![std::ffi::OsString::from("keys.json")]);
        let _ = std::fs::remove_dir_all(&d);
    }

    #[cfg(unix)]
    #[test]
    fn the_file_is_the_owners_alone() {
        use std::os::unix::fs::PermissionsExt;
        let d = dir("mode");
        let p = d.join("keys.json");
        std::fs::create_dir_all(&d).unwrap();
        std::fs::write(&p, b"old").unwrap();
        std::fs::set_permissions(&p, std::fs::Permissions::from_mode(0o644)).unwrap();
        write_private(&p, b"new").unwrap();
        assert_eq!(std::fs::metadata(&p).unwrap().permissions().mode() & 0o777, 0o600);
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn a_failed_write_leaves_the_old_file() {
        let d = dir("fail");
        let p = d.join("keys.json");
        write_private(&p, b"old").unwrap();
        // The rename cannot replace a directory: the write fails, the old
        // file's directory entry is untouched and no temporary file stays.
        let blocked = d.join("blocked");
        std::fs::create_dir_all(blocked.join("inside")).unwrap();
        assert!(write_private(&blocked, b"new").is_err());
        assert_eq!(read(&p).unwrap().unwrap(), b"old");
        assert!(!temp_path(&blocked).exists());
        let _ = std::fs::remove_dir_all(&d);
    }
}
