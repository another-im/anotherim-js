//! One instance per store, for the stores the single-instance plug-in does
//! not look after: a profile's, and directories given by hand (app.rs
//! `builder`). Two on one store connect as the same device, knock each
//! other off the server and both write one database.
//!
//! The lock is the system's own on an open file (flock, LockFileEx): it
//! goes with the process however that ends, so a crash never keeps anybody
//! out, and the file left behind means nothing. Where it cannot be asked for
//! (a file system without locks) the app starts as it did.
//!
//! Plain `std`, tested alone under `make test-shell`.

use std::fs::{File, OpenOptions, TryLockError};
use std::path::Path;
use std::time::{Duration, Instant};

/// What came of asking.
#[derive(Debug)]
pub enum Taken {
    /// Ours while the file is held.
    Held(File),
    /// Another running process has it.
    Busy,
    /// It could not be asked for, and why.
    Unknown(String),
}

/// The lock on `path`, made if it is not there. One held is asked for again
/// for `wait`: an instance quitting lets go within seconds.
pub fn take(path: &Path, wait: Duration) -> Taken {
    if let Some(dir) = path.parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    let file = match OpenOptions::new().create(true).truncate(false).write(true).open(path) {
        Ok(f) => f,
        Err(e) => return Taken::Unknown(format!("{}: {e}", path.display())),
    };
    let until = Instant::now() + wait;
    loop {
        match file.try_lock() {
            Ok(()) => return Taken::Held(file),
            Err(TryLockError::WouldBlock) if Instant::now() < until => std::thread::sleep(Duration::from_millis(100)),
            Err(TryLockError::WouldBlock) => return Taken::Busy,
            Err(TryLockError::Error(e)) => return Taken::Unknown(format!("{}: {e}", path.display())),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn path(name: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("store-lock-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        dir.join("store-1.lock")
    }

    #[test]
    fn the_second_of_a_store_is_refused_while_the_first_runs() {
        let p = path("two");
        let Taken::Held(first) = take(&p, Duration::ZERO) else { panic!("the first has it") };
        assert!(matches!(take(&p, Duration::ZERO), Taken::Busy));
        assert!(matches!(take(&p.with_file_name("store-2.lock"), Duration::ZERO), Taken::Held(_)), "another store's is its own");
        // Quitting: the second waits for it.
        let quits = std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(250));
            drop(first);
        });
        assert!(matches!(take(&p, Duration::from_secs(10)), Taken::Held(_)));
        quits.join().unwrap();
        std::fs::remove_dir_all(p.parent().unwrap()).unwrap();
    }

    /// The lock of a process that was killed is free at once, its file still there.
    #[cfg(unix)]
    #[test]
    fn a_crash_keeps_nobody_out() {
        const CHILD: &str = "STORE_LOCK_TEST_PATH";
        if let Some(p) = std::env::var_os(CHILD) {
            let _held = take(Path::new(&p), Duration::ZERO);
            println!("held");
            std::thread::sleep(Duration::from_secs(60));
            return;
        }
        use std::io::{BufRead, BufReader};
        let p = path("crash");
        let mut child = std::process::Command::new(std::env::current_exe().unwrap())
            .args(["--nocapture", "--exact", &format!("{}::a_crash_keeps_nobody_out", module_path!().split_once("::").unwrap().1)])
            .env(CHILD, &p)
            .stdout(std::process::Stdio::piped())
            .spawn()
            .unwrap();
        let mut out = BufReader::new(child.stdout.take().unwrap()).lines();
        assert!(out.any(|l| l.unwrap().contains("held")));
        assert!(matches!(take(&p, Duration::ZERO), Taken::Busy));
        child.kill().unwrap();
        child.wait().unwrap();
        assert!(p.exists());
        assert!(matches!(take(&p, Duration::ZERO), Taken::Held(_)));
        std::fs::remove_dir_all(p.parent().unwrap()).unwrap();
    }

    #[test]
    fn a_lock_that_cannot_be_asked_for_stops_nobody() {
        let p = path("file");
        std::fs::create_dir_all(p.parent().unwrap()).unwrap();
        std::fs::write(&p, b"").unwrap();
        assert!(matches!(take(&p.join("below-a-file"), Duration::ZERO), Taken::Unknown(_)));
    }
}
