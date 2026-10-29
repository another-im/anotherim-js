//! The lock's own log (the user on 0.7.11, 2026-10-29: "in a minute app
//! locks again ... what it was?"): one line per thing that opens or closes
//! the messages -- what the device said (device_lock_watch.rs), each
//! `close_main` the shell sent and what libtacky answered, each
//! `storage <Locked>` libtacky emitted and its reason, each presence key
//! command and how it ended, each read and write of a keychain entry that
//! went to the credential store (kept_cache.rs) -- in `lock.log` beside the
//! store (on a Mac `~/Library/Application Support/libtacky/another-im-js/
//! lock.log`), so the next report can say which it was. Never a key: the
//! lines name entries, events and outcomes only. The file is cut to its
//! newer half past [MAX_BYTES]. Under `ANOTHERIM_TRACE` each line goes to
//! stderr too.
//!
//! Plain `std`, tested alone under `make test-shell`.

use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};

/// The log's size past which it is cut to its newer half.
pub const MAX_BYTES: u64 = 256 * 1024;

static FILE: OnceLock<PathBuf> = OnceLock::new();
static WRITING: Mutex<()> = Mutex::new(());

/// Where the lines go from now on (the app's setup: beside the store).
pub fn set_file(path: PathBuf) {
    if let Some(dir) = path.parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    let _ = FILE.set(path);
}

/// The log's file, once set.
pub fn file() -> Option<&'static Path> {
    FILE.get().map(|p| p.as_path())
}

/// `secs` since the epoch as `YYYY-MM-DDTHH:MM:SSZ` (UTC; Howard Hinnant's
/// days-to-civil).
pub fn stamp(secs: u64) -> String {
    let days = (secs / 86_400) as i64;
    let rest = secs % 86_400;
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + i64::from(m <= 2);
    format!("{y:04}-{m:02}-{d:02}T{:02}:{:02}:{:02}Z", rest / 3600, rest % 3600 / 60, rest % 60)
}

fn now() -> String {
    let secs = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
    stamp(secs)
}

/// One line, at the end of `path`, the file cut to its newer half first
/// when it is past `max`.
pub fn append(path: &Path, line: &str, max: u64) -> std::io::Result<()> {
    let _held = WRITING.lock().unwrap_or_else(|e| e.into_inner());
    if std::fs::metadata(path).map(|m| m.len() > max).unwrap_or(false) {
        let old = std::fs::read(path)?;
        let half = old.len() / 2;
        let cut = old[half..].iter().position(|&b| b == b'\n').map_or(old.len(), |i| half + i + 1);
        std::fs::write(path, &old[cut..])?;
    }
    let mut f = std::fs::OpenOptions::new().create(true).append(true).open(path)?;
    f.write_all(line.as_bytes())?;
    f.write_all(b"\n")
}

/// Note what happened, with the time and this process's id.
pub fn note(what: &str) {
    let line = format!("{} [{}] {what}", now(), std::process::id());
    if std::env::var_os("ANOTHERIM_TRACE").is_some() {
        eprintln!("anotherim lock: {line}");
    }
    if let Some(path) = file() {
        let _ = append(path, &line, MAX_BYTES);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_time_is_utc_civil() {
        assert_eq!(stamp(0), "1970-01-01T00:00:00Z");
        assert_eq!(stamp(951_782_400), "2000-02-29T00:00:00Z");
        assert_eq!(stamp(1_793_272_455), "2026-10-29T11:14:15Z");
    }

    #[test]
    fn the_log_appends_and_keeps_its_newer_half() {
        let dir = std::env::temp_dir().join(format!("lock-log-test-{}", std::process::id()));
        let _ = std::fs::create_dir_all(&dir);
        let path = dir.join("lock.log");
        let _ = std::fs::remove_file(&path);
        for i in 0..100 {
            append(&path, &format!("line {i:03}"), 400).unwrap();
        }
        let text = std::fs::read_to_string(&path).unwrap();
        assert!(text.ends_with("line 099\n"));
        assert!(!text.contains("line 000"));
        assert!(text.len() < 450, "{}", text.len());
        // Whole lines only.
        assert!(text.lines().all(|l| l.starts_with("line ")));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn no_file_set_is_no_error() {
        note("nothing to write to");
    }
}
