//! The shell's own scratch and copies kept from other users of the machine
//! (the native audit N3-3): the transfer folder (`xfer/`: a backup being
//! restored, the backend's export, every decrypted download on its way to
//! the page), the outbox (sent files' plain copies), the held drops
//! (`incoming/`) and the notices' pictures. Folders 0700, files 0600 on
//! Unix, as taco keeps its own (`profile::make_dir`); folders an older
//! build made 0755 are tightened at start (what a killed run left in the
//! transfer folder goes then too: xfer_runs.rs). Plain `std`, so `make
//! test-shell` compiles it alone.

use std::fs::{File, OpenOptions};
use std::io;
use std::path::Path;

/// Make `dir` (and its parents), and make it the user's alone: 0700 on
/// Unix, also when it was there already with a wider mode.
pub fn dir(dir: &Path) -> io::Result<()> {
    let mut b = std::fs::DirBuilder::new();
    b.recursive(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        b.mode(0o700);
    }
    b.create(dir)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let meta = std::fs::symlink_metadata(dir)?;
        if meta.is_dir() && meta.permissions().mode() & 0o777 != 0o700 {
            std::fs::set_permissions(dir, std::fs::Permissions::from_mode(0o700))?;
        }
    }
    Ok(())
}

/// One new directory, `dir` itself (not its parents), 0700; fails when
/// anything is at `dir` already.
pub fn new_dir(dir: &Path) -> io::Result<()> {
    let mut b = std::fs::DirBuilder::new();
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        b.mode(0o700);
    }
    b.create(dir)
}

/// A file made new at `path` (O_EXCL: never through whatever is there, a
/// link included), 0600 on Unix.
pub fn create_new(path: &Path) -> io::Result<File> {
    let mut o = OpenOptions::new();
    o.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        o.mode(0o600);
    }
    o.open(path)
}

/// `bytes` written to a new file at `path` ([`create_new`]), 0600.
pub fn write_new(path: &Path, bytes: &[u8]) -> io::Result<()> {
    use std::io::Write;
    create_new(path)?.write_all(bytes)
}

/// `dir` made the user's alone ([`dir`]) and every file in it, its
/// subfolders' too, 0600 (folders 0700): what an older build left
/// readable to others. Links are left as they are, never followed.
/// Nothing when `dir` is not there.
pub fn tighten(dir: &Path) {
    let Ok(meta) = std::fs::symlink_metadata(dir) else { return };
    if !meta.is_dir() {
        return;
    }
    let _ = self::dir(dir);
    let Ok(entries) = std::fs::read_dir(dir) else { return };
    for e in entries.flatten() {
        let Ok(t) = e.file_type() else { continue };
        let p = e.path();
        if t.is_dir() {
            tighten(&p);
        } else if t.is_file() {
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                if let Ok(m) = e.metadata() {
                    if m.permissions().mode() & 0o077 != 0 {
                        let _ = std::fs::set_permissions(&p, std::fs::Permissions::from_mode(0o600));
                    }
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    fn scratch(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("private-files-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        d
    }

    #[cfg(unix)]
    fn mode(p: &Path) -> u32 {
        use std::os::unix::fs::PermissionsExt;
        std::fs::symlink_metadata(p).unwrap().permissions().mode() & 0o777
    }

    #[cfg(unix)]
    #[test]
    fn folders_and_files_are_the_users_alone() {
        let base = scratch("modes");
        let d = base.join("a/xfer");
        dir(&d).unwrap();
        assert_eq!(mode(&d), 0o700);
        let f = d.join("backup.tar");
        write_new(&f, b"passwords").unwrap();
        assert_eq!(mode(&f), 0o600);
        // never through what is there
        assert_eq!(write_new(&f, b"x").unwrap_err().kind(), io::ErrorKind::AlreadyExists);
        let n = d.join("drop-1");
        new_dir(&n).unwrap();
        assert_eq!(mode(&n), 0o700);
        assert!(new_dir(&n).is_err());
        std::fs::remove_dir_all(&base).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn what_an_older_build_left_open_is_tightened() {
        use std::os::unix::fs::PermissionsExt;
        let base = scratch("tighten");
        let d = base.join("outbox");
        std::fs::create_dir_all(d.join("sub")).unwrap();
        std::fs::set_permissions(&d, std::fs::Permissions::from_mode(0o755)).unwrap();
        std::fs::set_permissions(d.join("sub"), std::fs::Permissions::from_mode(0o755)).unwrap();
        std::fs::write(d.join("a.jpg"), b"a").unwrap();
        std::fs::set_permissions(d.join("a.jpg"), std::fs::Permissions::from_mode(0o644)).unwrap();
        std::fs::write(d.join("sub/b"), b"b").unwrap();
        std::fs::set_permissions(d.join("sub/b"), std::fs::Permissions::from_mode(0o664)).unwrap();
        // a link to a file outside is left as it is, the file it names untouched
        let outside = base.join("outside");
        std::fs::write(&outside, b"o").unwrap();
        std::fs::set_permissions(&outside, std::fs::Permissions::from_mode(0o644)).unwrap();
        std::os::unix::fs::symlink(&outside, d.join("link")).unwrap();
        tighten(&d);
        assert_eq!(mode(&d), 0o700);
        assert_eq!(mode(&d.join("sub")), 0o700);
        assert_eq!(mode(&d.join("a.jpg")), 0o600);
        assert_eq!(mode(&d.join("sub/b")), 0o600);
        assert_eq!(mode(&outside), 0o644);
        // nothing there: nothing done
        tighten(&base.join("none"));
        assert!(!base.join("none").exists());
        std::fs::remove_dir_all(&base).unwrap();
    }
}
