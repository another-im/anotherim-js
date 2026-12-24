//! The transfer folder of one running instance (files.rs `xfer_dir`, the
//! native audit C3-1). Plain `std`, so `make test-shell` compiles it alone.
//!
//! Every instance once used one `xfer/` and numbered its scratch paths
//! from 1 (open.rs `scratch_path`, which hands out a path without making
//! the file): two instances at once -- the default and `--profile NAME`,
//! or a second launch of an instance with a store of its own, which has no
//! single-instance hand-over and runs until its backend finds the store
//! taken -- were both handed `download-1`, and one's `file_take` removed
//! the other's file. Now each process works in a folder of its own,
//! `xfer/run-<pid>-<n>`, made new (never one that is there) and held by a
//! lock on its `.lock` file for as long as the process lives. At start
//! ([`sweep`]) a run folder whose lock can be taken is a dead process's and
//! goes, what it held with it (a plain backup being restored, a decrypted
//! download a killed run left); one whose lock is held is a live
//! instance's and stays.

use std::fs::File;
use std::io;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

/// A run folder's name starts so.
pub const RUN_PREFIX: &str = "run-";

/// The lock file in a run folder.
pub const LOCK: &str = ".lock";

/// A run folder still being made (no lock file yet) is let be this long.
pub const MAKING: Duration = Duration::from_secs(60);

/// This process's run folder, and the lock that says it is in use.
pub struct Run {
    pub dir: PathBuf,
    _lock: File,
}

/// This process's run folder, kept while it is there.
#[derive(Default)]
pub struct Current(std::sync::Mutex<Option<Run>>);

impl Current {
    pub const fn new() -> Self {
        Current(std::sync::Mutex::new(None))
    }

    /// The folder, made by `start` at the first use, after a failure, and
    /// once more when it was removed under a running app (Android's Clear
    /// cache, a cleaner of `~/.cache`), which otherwise broke every transfer
    /// until a restart.
    pub fn dir(&self, start: impl FnOnce() -> io::Result<Run>) -> io::Result<PathBuf> {
        let mut run = self.0.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(r) = run.as_ref().filter(|r| r.dir.is_dir()) {
            return Ok(r.dir.clone());
        }
        let made = start()?;
        let dir = made.dir.clone();
        *run = Some(made);
        Ok(dir)
    }
}

/// Make a new run folder under `xfer` (made first if need be, by `mkdir`,
/// which the caller makes private) and take its lock.
pub fn start(xfer: &Path, mkdir: impl Fn(&Path) -> io::Result<()>, new_dir: impl Fn(&Path) -> io::Result<()>) -> io::Result<Run> {
    mkdir(xfer)?;
    let pid = std::process::id();
    for n in 1..10_000u32 {
        let dir = xfer.join(format!("{RUN_PREFIX}{pid}-{n}"));
        match new_dir(&dir) {
            Ok(()) => {
                let lock = std::fs::OpenOptions::new().write(true).create_new(true).open(dir.join(LOCK))?;
                lock.try_lock().map_err(|e| match e {
                    std::fs::TryLockError::Error(e) => e,
                    std::fs::TryLockError::WouldBlock => io::Error::new(io::ErrorKind::WouldBlock, "the run folder's lock is taken"),
                })?;
                return Ok(Run { dir, _lock: lock });
            }
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(e),
        }
    }
    Err(io::Error::other("no free run folder"))
}

/// What [`sweep`] did: run folders removed, files removed.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct Swept {
    pub runs: usize,
    pub files: usize,
}

/// At start, under `xfer`: every run folder no live process holds goes
/// (its lock taken here, then let go), and a loose file an older build
/// left directly in `xfer` (before run folders) once it is older than
/// `loose_age` -- a running older build of another store is not cut short.
/// A run folder without a lock file is one being made, let be for
/// [`MAKING`]. Never follows a link.
pub fn sweep(xfer: &Path, loose_age: Duration, now: SystemTime) -> Swept {
    let mut out = Swept::default();
    let Ok(entries) = std::fs::read_dir(xfer) else { return out };
    for e in entries.flatten() {
        let Ok(t) = e.file_type() else { continue };
        let p = e.path();
        let age = |p: &Path| std::fs::symlink_metadata(p).and_then(|m| m.modified()).ok().and_then(|m| now.duration_since(m).ok()).unwrap_or_default();
        if t.is_dir() {
            if !e.file_name().to_string_lossy().starts_with(RUN_PREFIX) {
                continue;
            }
            let dead = match std::fs::OpenOptions::new().write(true).open(p.join(LOCK)) {
                Ok(f) => f.try_lock().is_ok(),
                Err(err) if err.kind() == io::ErrorKind::NotFound => age(&p) > MAKING,
                Err(_) => false,
            };
            if dead && std::fs::remove_dir_all(&p).is_ok() {
                out.runs += 1;
            }
        } else if age(&p) > loose_age && std::fs::remove_file(&p).is_ok() {
            out.files += 1;
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scratch(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("xfer-runs-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        d
    }

    fn mk(p: &Path) -> io::Result<()> {
        std::fs::create_dir_all(p)
    }

    fn new(p: &Path) -> io::Result<()> {
        std::fs::create_dir(p)
    }

    #[test]
    fn two_runs_never_share_a_folder() {
        let x = scratch("two");
        let a = start(&x, mk, new).unwrap();
        let b = start(&x, mk, new).unwrap();
        assert_ne!(a.dir, b.dir);
        assert!(a.dir.starts_with(&x) && b.dir.starts_with(&x));
        // the same scratch name in each is two files
        std::fs::write(a.dir.join("download-1"), b"a").unwrap();
        std::fs::write(b.dir.join("download-1"), b"b").unwrap();
        assert_eq!(std::fs::read(a.dir.join("download-1")).unwrap(), b"a");
        drop((a, b));
        std::fs::remove_dir_all(&x).unwrap();
    }

    #[test]
    fn a_folder_removed_under_the_app_is_made_again() {
        let x = scratch("again");
        let current = Current::new();
        // A first try that fails (a full disk) is not the last.
        assert!(current.dir(|| Err(io::Error::other("full"))).is_err());
        let a = current.dir(|| start(&x, mk, new)).unwrap();
        assert_eq!(current.dir(|| panic!("made once")).unwrap(), a);
        std::fs::remove_dir_all(&x).unwrap();
        let b = current.dir(|| start(&x, mk, new)).unwrap();
        std::fs::write(b.join("download-1"), b"x").unwrap();
        // Held by its lock as the first was.
        assert_eq!(sweep(&x, Duration::ZERO, SystemTime::now()), Swept::default());
        std::fs::remove_dir_all(&x).unwrap();
    }

    #[test]
    fn a_live_runs_folder_stays_and_a_dead_ones_goes() {
        let x = scratch("sweep");
        let live = start(&x, mk, new).unwrap();
        std::fs::write(live.dir.join("download-1"), b"in flight").unwrap();
        // a killed run: its folder, its lock file, nobody holding it
        let dead = x.join("run-999999-1");
        std::fs::create_dir(&dead).unwrap();
        std::fs::write(dead.join(LOCK), b"").unwrap();
        std::fs::write(dead.join("backup.tar"), b"plain").unwrap();
        // one being made just now (no lock yet): let be
        let making = x.join("run-999999-2");
        std::fs::create_dir(&making).unwrap();
        // something else's folder: not ours to judge
        std::fs::create_dir(x.join("other")).unwrap();
        // an older build's loose file: gone once old, kept while new
        std::fs::write(x.join("download-3"), b"old build").unwrap();
        let now = SystemTime::now();
        assert_eq!(sweep(&x, Duration::from_secs(3600), now), Swept { runs: 1, files: 0 });
        assert!(!dead.exists());
        assert!(live.dir.join("download-1").exists());
        assert!(making.exists() && x.join("other").exists() && x.join("download-3").exists());
        let later = now + Duration::from_secs(2 * 3600);
        assert_eq!(sweep(&x, Duration::from_secs(3600), later), Swept { runs: 1, files: 1 });
        assert!(!making.exists() && !x.join("download-3").exists());
        assert!(live.dir.join("download-1").exists());
        drop(live);
        // the process gone (its lock let go): its folder goes too
        assert_eq!(sweep(&x, Duration::from_secs(3600), now).runs, 1);
        assert_eq!(std::fs::read_dir(&x).unwrap().filter_map(Result::ok).filter(|e| e.file_name().to_string_lossy().starts_with(RUN_PREFIX)).count(), 0);
        std::fs::remove_dir_all(&x).unwrap();
    }

    #[test]
    fn nothing_there_is_nothing_swept() {
        assert_eq!(sweep(&scratch("none"), Duration::ZERO, SystemTime::now()), Swept::default());
    }
}
