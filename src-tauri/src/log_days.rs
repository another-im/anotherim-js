//! A day's log file in the desktop and Android apps: the page names
//! `anotherim-YYYY-MM-DD.log` beside the backend's own log and switches to
//! the next at midnight (ui/src/state/log-days.ts); here the days past the
//! kept ones are removed and the file is checked before the system's
//! handler opens it. Only files named as a day's log are ever touched:
//! the page names the folder by today's file, and nothing else in it goes.
//!
//! Plain `std`, tested under `make test-shell`; the commands are files.rs's.

use std::path::{Path, PathBuf};

/// The day of `name` (`2026-12-14`) when it is a day's log or what libtacky
/// moved aside from one past its size (`anotherim-2026-12-14.log.1`).
pub fn day_of(name: &str) -> Option<&str> {
    let rest = name.strip_prefix("anotherim-")?;
    let (day, tail) = rest.split_at_checked(10)?;
    let b = day.as_bytes();
    let digits = |r: std::ops::Range<usize>| b[r].iter().all(u8::is_ascii_digit);
    if !(digits(0..4) && b[4] == b'-' && digits(5..7) && b[7] == b'-' && digits(8..10)) {
        return None;
    }
    let aside = tail.strip_prefix(".log.").is_some_and(|n| !n.is_empty() && n.bytes().all(|c| c.is_ascii_digit()));
    (tail == ".log" || aside).then_some(day)
}

/// `path` when it is a day's log file (not one moved aside), else an error.
pub fn checked(path: &str) -> Result<PathBuf, String> {
    let p = Path::new(path);
    let name = p.file_name().and_then(|n| n.to_str()).ok_or("not a log file")?;
    if day_of(name).is_none() || !name.ends_with(".log") || !p.is_absolute() {
        return Err("not a log file".into());
    }
    Ok(p.to_owned())
}

/// Of the names given, the day's logs (and their moved-aside parts) older
/// than the newest `keep` days.
pub fn stale<'a>(names: &[&'a str], keep: usize) -> Vec<&'a str> {
    let mut days: Vec<&str> = names.iter().filter_map(|n| day_of(n)).collect();
    days.sort_unstable();
    days.dedup();
    let cut = days.len().saturating_sub(keep.max(1));
    let old = &days[..cut];
    names.iter().copied().filter(|n| day_of(n).is_some_and(|d| old.contains(&d))).collect()
}

/// Remove the days past the newest `keep` in the folder of today's file `path`.
pub fn prune(path: &str, keep: usize) -> Result<(), String> {
    let file = checked(path)?;
    let dir = file.parent().ok_or("no folder")?;
    let names: Vec<String> = std::fs::read_dir(dir)
        .map_err(|e| e.to_string())?
        .filter_map(|e| e.ok())
        .filter(|e| e.file_type().is_ok_and(|t| t.is_file()))
        .filter_map(|e| e.file_name().into_string().ok())
        .collect();
    let refs: Vec<&str> = names.iter().map(String::as_str).collect();
    for name in stale(&refs, keep) {
        let _ = std::fs::remove_file(dir.join(name));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_days_name() {
        assert_eq!(day_of("anotherim-2026-12-14.log"), Some("2026-12-14"));
        assert_eq!(day_of("anotherim-2026-12-14.log.1"), Some("2026-12-14"));
        assert_eq!(day_of("anotherim.log"), None);
        assert_eq!(day_of("anotherim-2026-12-1x.log"), None);
        assert_eq!(day_of("anotherim-2026-12-14.txt"), None);
        assert_eq!(day_of("anotherim-2026-12-14.log.x"), None);
        assert_eq!(day_of("tacky.log"), None);
    }

    #[test]
    fn only_a_days_file_by_its_whole_path() {
        assert!(checked("/c/anotherim-2026-12-14.log").is_ok());
        assert!(checked("anotherim-2026-12-14.log").is_err());
        assert!(checked("/c/anotherim-2026-12-14.log.1").is_err());
        assert!(checked("/c/notes.txt").is_err());
        assert!(checked("/c/anotherim-2026-12-14.log/..").is_err());
    }

    #[test]
    fn the_newest_days_stay() {
        let names = [
            "anotherim-2026-12-01.log",
            "anotherim-2026-12-01.log.1",
            "anotherim-2026-12-02.log",
            "anotherim-2026-12-03.log",
            "tacky.log",
            "other.log",
        ];
        assert_eq!(stale(&names, 2), vec!["anotherim-2026-12-01.log", "anotherim-2026-12-01.log.1"]);
        assert!(stale(&names, 7).is_empty());
        // Today's is never removed.
        assert_eq!(stale(&names, 0).len(), 3);
    }

    #[test]
    fn prune_removes_old_days_only() {
        let dir = std::env::temp_dir().join(format!("log-days-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        for n in ["anotherim-2026-12-01.log", "anotherim-2026-12-02.log", "anotherim-2026-12-03.log", "keep.txt"] {
            std::fs::write(dir.join(n), "x").unwrap();
        }
        prune(dir.join("anotherim-2026-12-03.log").to_str().unwrap(), 2).unwrap();
        let mut left: Vec<String> = std::fs::read_dir(&dir).unwrap().map(|e| e.unwrap().file_name().into_string().unwrap()).collect();
        left.sort();
        assert_eq!(left, vec!["anotherim-2026-12-02.log", "anotherim-2026-12-03.log", "keep.txt"]);
        assert!(prune(dir.join("keep.txt").to_str().unwrap(), 2).is_err());
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
