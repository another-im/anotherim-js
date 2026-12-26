//! A day's log file in the desktop and Android apps: the page names
//! `anotherim-YYYY-MM-DD.log` beside the backend's own log and switches to
//! the next at midnight (ui/src/state/log-days.ts); here the days past the
//! kept ones are removed, the day's file is moved aside in pieces as it
//! grows, and the file is checked before the system's handler opens it.
//! Only files named as a day's log are ever touched: the page names the
//! folder by today's file, and nothing else in it goes.
//!
//! The pieces (forge #283): libtacky appends each record to the file it is
//! given, opening it for that record alone, and past 4 MiB renames it to
//! `<file>.1` over whatever `.1` held, so a day at the Debug level kept
//! its last 8 MiB, minutes of a catch-up. The keeper here moves the file
//! aside first, at [PIECE_BYTES], to the next free number (`.2`, `.3`, …,
//! in the order they were written; a `.1` libtacky made is moved on the
//! same way), and drops the oldest pieces once all the days hold more than
//! [TOTAL_BYTES]. A record being written as the file moves lands in the
//! piece; the next one makes the file again.
//!
//! On Android the page's choice (on, and the level) is kept beside the
//! logs ([CHOICE_FILE]), so a backend a push starts with no page
//! (headless.rs) writes to the same day's file at the same level
//! ([start_args]) as the app's own does before its page comes up.
//!
//! Plain `std`, tested under `make test-shell`; the commands are files.rs's.

use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::Duration;

/// How many days of logs are kept, today's among them (log-days.ts's LOG_KEEP_DAYS).
pub const KEEP_DAYS: usize = 7;

/// A day's file past this moves aside; well under libtacky's own 4 MiB.
pub const PIECE_BYTES: u64 = 2 * 1024 * 1024;

/// All the days' files together past this lose their oldest pieces (the settings' "64 MB at most").
pub const TOTAL_BYTES: u64 = 64 * 1024 * 1024;

/// The page's choice beside the logs: the level, one line; absent when the log is off.
pub const CHOICE_FILE: &str = "anotherim-log.choice";

/// The levels a choice may name (libtacky's jlog LEVELS but `none`).
pub const LEVELS: [&str; 6] = ["verbose", "debug", "info", "warning", "error", "fatal"];

/// How often the keeper looks at the folder.
pub const SWEEP_EVERY: Duration = Duration::from_secs(2);

/// The day of `name` (`2026-12-14`) when it is a day's log or a piece moved
/// aside from one (`anotherim-2026-12-14.log.1`).
pub fn day_of(name: &str) -> Option<&str> {
    place_of(name).map(|(day, _)| day)
}

/// A day's file's day and its place in that day, the oldest first: a
/// piece's number (2 up), then libtacky's `.1`, then the file itself.
fn place_of(name: &str) -> Option<(&str, u64)> {
    let rest = name.strip_prefix("anotherim-")?;
    let (day, tail) = rest.split_at_checked(10)?;
    parse_day(day)?;
    if tail == ".log" {
        return Some((day, u64::MAX));
    }
    let n = tail.strip_prefix(".log.").filter(|n| !n.is_empty() && n.bytes().all(|c| c.is_ascii_digit()))?;
    let n: u64 = n.parse().ok()?;
    match n {
        0 => None,
        1 => Some((day, u64::MAX - 1)),
        n => Some((day, n)),
    }
}

/// `YYYY-MM-DD` as days since 1970-01-01, None when it is not such a day.
fn parse_day(day: &str) -> Option<i64> {
    let b = day.as_bytes();
    if b.len() != 10 || b[4] != b'-' || b[7] != b'-' {
        return None;
    }
    let num = |r: std::ops::Range<usize>| -> Option<i64> {
        if b[r.clone()].iter().all(u8::is_ascii_digit) { day[r].parse().ok() } else { None }
    };
    let (y, m, d) = (num(0..4)?, num(5..7)?, num(8..10)?);
    if !(1..=12).contains(&m) || !(1..=31).contains(&d) {
        return None;
    }
    Some(days_from_civil(y, m, d))
}

/// Days since 1970-01-01 of a proleptic Gregorian date (Howard Hinnant's algorithm).
pub fn days_from_civil(y: i64, m: i64, d: i64) -> i64 {
    let y = if m <= 2 { y - 1 } else { y };
    let era = y.div_euclid(400);
    let yoe = y - era * 400;
    let mp = (m + 9) % 12;
    let doy = (153 * mp + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe - 719_468
}

/// The day's file name (log-days.ts's dailyLogName).
pub fn day_name(y: i32, m: u32, d: u32) -> String {
    format!("anotherim-{y:04}-{m:02}-{d:02}.log")
}

/// `path` when it is a day's log file (not one moved aside), else an error.
pub fn checked(path: &str) -> Result<PathBuf, String> {
    let p = Path::new(path);
    let name = p.file_name().and_then(|n| n.to_str()).ok_or("not a log file")?;
    if place_of(name).is_none_or(|(_, at)| at != u64::MAX) || !p.is_absolute() {
        return Err("not a log file".into());
    }
    Ok(p.to_owned())
}

/// Of the names given, the day's logs (and their pieces) of a day before
/// the `keep` days that end with `today`. Today's are never among them.
pub fn stale<'a>(names: &[&'a str], today: &str, keep: usize) -> Vec<&'a str> {
    let Some(today) = parse_day(today) else { return Vec::new() };
    let first = today - keep.max(1) as i64 + 1;
    names.iter().copied().filter(|n| day_of(n).and_then(parse_day).is_some_and(|d| d < first)).collect()
}

/// The day's files among `names`, the oldest first: by day, and within a day pieces, `.1`, the file.
pub fn in_order<'a>(names: &[&'a str]) -> Vec<&'a str> {
    let mut days: Vec<(&str, u64, &str)> = names.iter().filter_map(|n| place_of(n).map(|(d, at)| (d, at, *n))).collect();
    days.sort_unstable();
    days.into_iter().map(|(_, _, n)| n).collect()
}

fn names_in(dir: &Path) -> Vec<String> {
    let Ok(read) = std::fs::read_dir(dir) else { return Vec::new() };
    read.filter_map(|e| e.ok())
        .filter(|e| e.file_type().is_ok_and(|t| t.is_file()))
        .filter_map(|e| e.file_name().into_string().ok())
        .collect()
}

/// The day's files beside `path` (today's file), the newest first: what the
/// anonymous report reads (ui/src/state/log-days.ts).
pub fn files_beside(path: &str) -> Result<Vec<String>, String> {
    let file = checked(path)?;
    let names = names_in(file.parent().ok_or("no folder")?);
    let refs: Vec<&str> = names.iter().map(String::as_str).collect();
    Ok(in_order(&refs).into_iter().rev().map(str::to_owned).collect())
}

/// The most of one file [read_beside] gives, its end: a file moves aside long before.
pub const READ_BYTES: u64 = 8 * 1024 * 1024;

/// One of those files as text, only a day's log beside `path` by its bare name.
pub fn read_beside(path: &str, name: &str) -> Result<String, String> {
    use std::io::{Read, Seek, SeekFrom};
    let file = checked(path)?;
    if place_of(name).is_none() {
        return Err("not a log file".into());
    }
    let mut f = std::fs::File::open(file.with_file_name(name)).map_err(|e| e.to_string())?;
    let size = f.metadata().map_err(|e| e.to_string())?.len();
    f.seek(SeekFrom::Start(size.saturating_sub(READ_BYTES))).map_err(|e| e.to_string())?;
    let mut bytes = Vec::new();
    f.take(READ_BYTES).read_to_end(&mut bytes).map_err(|e| e.to_string())?;
    Ok(String::from_utf8_lossy(&bytes).into_owned())
}

/// Remove the days before the `keep` that end with today's file `path`, in its folder.
pub fn prune(path: &str, keep: usize) -> Result<(), String> {
    let file = checked(path)?;
    let dir = file.parent().ok_or("no folder")?;
    let today = file.file_name().and_then(|n| n.to_str()).and_then(day_of).ok_or("not a log file")?;
    let names = names_in(dir);
    let refs: Vec<&str> = names.iter().map(String::as_str).collect();
    for name in stale(&refs, today, keep) {
        let _ = std::fs::remove_file(dir.join(name));
    }
    Ok(())
}

/// One look at the folder: each day's `.1` (libtacky's) and each file past
/// `piece` bytes moved aside to the day's next number, then the oldest
/// pieces removed while all of them hold more than `total`; the newest
/// day's file itself stays whatever its size.
pub fn sweep(dir: &Path, piece: u64, total: u64) {
    let names = names_in(dir);
    let refs: Vec<&str> = names.iter().map(String::as_str).collect();
    let mut days: Vec<&str> = refs.iter().filter_map(|n| day_of(n)).collect();
    days.sort_unstable();
    days.dedup();
    for day in days {
        let file = format!("anotherim-{day}.log");
        let mut next = refs.iter().filter_map(|n| place_of(n)).filter(|&(d, at)| d == day && at < u64::MAX - 1).map(|(_, at)| at).max().unwrap_or(1) + 1;
        let one = format!("{file}.1");
        if dir.join(&one).is_file() && std::fs::rename(dir.join(&one), dir.join(format!("{file}.{next}"))).is_ok() {
            next += 1;
        }
        if std::fs::metadata(dir.join(&file)).is_ok_and(|m| m.len() >= piece) {
            let _ = std::fs::rename(dir.join(&file), dir.join(format!("{file}.{next}")));
        }
    }
    let names = names_in(dir);
    let refs: Vec<&str> = names.iter().map(String::as_str).collect();
    let ordered = in_order(&refs);
    let sizes: Vec<u64> = ordered.iter().map(|n| std::fs::metadata(dir.join(n)).map(|m| m.len()).unwrap_or(0)).collect();
    let mut held: u64 = sizes.iter().sum();
    for (name, size) in ordered.iter().zip(&sizes).take(ordered.len().saturating_sub(1)) {
        if held <= total {
            break;
        }
        if std::fs::remove_file(dir.join(name)).is_ok() {
            held -= size;
        }
    }
}

/// The level the page chose for the logs in `dir`, None when it is off (or never said).
pub fn choice_read(dir: &Path) -> Option<String> {
    let text = std::fs::read_to_string(dir.join(CHOICE_FILE)).ok()?;
    let level = text.trim();
    LEVELS.contains(&level).then(|| level.to_owned())
}

/// Keep the page's choice in `dir`: the level when on, nothing when off.
pub fn choice_write(dir: &Path, level: Option<&str>) -> std::io::Result<()> {
    match level {
        Some(level) if LEVELS.contains(&level) => {
            std::fs::create_dir_all(dir)?;
            std::fs::write(dir.join(CHOICE_FILE), format!("{level}\n"))
        }
        Some(level) => Err(std::io::Error::other(format!("unknown log level {level:?}"))),
        None => match std::fs::remove_file(dir.join(CHOICE_FILE)) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e),
            _ => Ok(()),
        },
    }
}

/// The backend's start arguments for the day's file `name` in `dir` at
/// `level`: what every start of the day on Android (the app's, a push's)
/// is given, so each appends to the one file.
pub fn start_args(dir: &Path, level: &str, name: &str) -> Vec<String> {
    vec!["--debug-level".to_owned(), level.to_owned(), "--debug-file".to_owned(), dir.join(name).to_string_lossy().into_owned()]
}

/// What looks after the day's files: the folder, the last one named, and
/// whether its thread runs.
struct Keeper {
    kept: Option<(PathBuf, fn(&Path))>,
    runs: bool,
}

static KEEPER: Mutex<Keeper> = Mutex::new(Keeper { kept: None, runs: false });

fn keeper() -> std::sync::MutexGuard<'static, Keeper> {
    KEEPER.lock().unwrap_or_else(|e| e.into_inner())
}

/// Look after the day's files in `dir` ([sweep]) now and every
/// [SWEEP_EVERY] until [rest]: one thread, however often it is asked. After
/// each look, on that thread, `then`, the last one given (log_mask.rs's:
/// `follow` at a start on Android, the page's `sweep` later).
pub fn keep(dir: PathBuf, then: fn(&Path)) {
    sweep(&dir, PIECE_BYTES, TOTAL_BYTES);
    let mut k = keeper();
    k.kept = Some((dir, then));
    if k.runs {
        return;
    }
    let spawned = std::thread::Builder::new().name("anotherim-log-keeper".to_owned()).spawn(|| {
        loop {
            let (dir, then) = {
                let mut k = keeper();
                let Some(kept) = k.kept.clone() else {
                    k.runs = false;
                    return;
                };
                kept
            };
            sweep(&dir, PIECE_BYTES, TOTAL_BYTES);
            then(&dir);
            std::thread::sleep(SWEEP_EVERY);
        }
    });
    k.runs = spawned.is_ok();
}

/// Logging was switched off: nothing grows any more, and the thread ends at its next look.
pub fn rest() {
    keeper().kept = None;
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    fn scratch(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("log-days-{}-{name}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn the_keeper_ends_as_logging_goes_off_and_begins_again_with_it() {
        static LOOKS: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
        let looks = || LOOKS.load(std::sync::atomic::Ordering::SeqCst);
        let until = |what: &str, ok: &dyn Fn() -> bool| {
            let end = std::time::Instant::now() + SWEEP_EVERY * 5;
            while !ok() {
                assert!(std::time::Instant::now() < end, "{what}");
                std::thread::sleep(Duration::from_millis(20));
            }
        };
        let look: fn(&Path) = |_| {
            LOOKS.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        };
        let dir = scratch("keeper");
        keep(dir.clone(), look);
        until("the first look", &|| looks() == 1);
        assert!(keeper().runs);
        rest();
        until("the thread's end", &|| !keeper().runs);
        assert_eq!(looks(), 1);
        keep(dir, look);
        until("a look again", &|| looks() == 2);
        rest();
    }

    fn left(dir: &Path) -> Vec<String> {
        let mut names = names_in(dir);
        names.sort();
        names
    }

    /// A record as libtacky's fileWriter writes it: the file opened for appending, one line, closed.
    fn record(path: &Path, line: &str) {
        let mut f = std::fs::OpenOptions::new().create(true).append(true).open(path).unwrap();
        writeln!(f, "{line}").unwrap();
    }

    /// Every day's file in `dir`, oldest first, as one text (what the export hands out).
    fn whole(dir: &Path) -> String {
        let names = names_in(dir);
        let refs: Vec<&str> = names.iter().map(String::as_str).collect();
        in_order(&refs).iter().map(|n| std::fs::read_to_string(dir.join(n)).unwrap()).collect()
    }

    #[test]
    fn a_days_name() {
        assert_eq!(day_of("anotherim-2026-12-14.log"), Some("2026-12-14"));
        assert_eq!(day_of("anotherim-2026-12-14.log.1"), Some("2026-12-14"));
        assert_eq!(day_of("anotherim-2026-12-14.log.12"), Some("2026-12-14"));
        assert_eq!(day_of("anotherim-2026-12-14.log.0"), None);
        assert_eq!(day_of("anotherim.log"), None);
        assert_eq!(day_of("anotherim-2026-12-1x.log"), None);
        assert_eq!(day_of("anotherim-2026-13-14.log"), None);
        assert_eq!(day_of("anotherim-2026-12-14.txt"), None);
        assert_eq!(day_of("anotherim-2026-12-14.log.x"), None);
        assert_eq!(day_of("tacky.log"), None);
        assert_eq!(day_of(CHOICE_FILE), None);
        assert_eq!(day_name(2026, 12, 4), "anotherim-2026-12-04.log");
    }

    #[test]
    fn days_are_counted_across_months_and_years() {
        assert_eq!(days_from_civil(1970, 1, 1), 0);
        assert_eq!(days_from_civil(2026, 12, 23) - days_from_civil(2026, 12, 17), 6);
        assert_eq!(days_from_civil(2027, 1, 2) - days_from_civil(2026, 12, 27), 6);
        assert_eq!(days_from_civil(2028, 3, 1) - days_from_civil(2028, 2, 28), 2, "a leap year");
    }

    #[test]
    fn only_a_days_file_by_its_whole_path() {
        assert!(checked("/c/anotherim-2026-12-14.log").is_ok());
        assert!(checked("anotherim-2026-12-14.log").is_err());
        assert!(checked("/c/anotherim-2026-12-14.log.1").is_err());
        assert!(checked("/c/anotherim-2026-12-14.log.3").is_err());
        assert!(checked("/c/notes.txt").is_err());
        assert!(checked("/c/anotherim-2026-12-14.log/..").is_err());
    }

    // Forge #283: "older than a week" by the date, not the newest seven days that have a file.
    #[test]
    fn a_week_by_the_date() {
        let names = [
            "anotherim-2026-11-01.log",
            "anotherim-2026-12-16.log",
            "anotherim-2026-12-16.log.2",
            "anotherim-2026-12-17.log",
            "anotherim-2026-12-17.log.1",
            "anotherim-2026-12-23.log",
            "tacky.log",
            "other.log",
        ];
        assert_eq!(stale(&names, "2026-12-23", 7), vec!["anotherim-2026-11-01.log", "anotherim-2026-12-16.log", "anotherim-2026-12-16.log.2"]);
        // Today's is never removed.
        assert_eq!(stale(&names, "2026-12-23", 0).len(), 5);
        assert!(stale(&names, "2026-12-x", 7).is_empty());
    }

    #[test]
    fn prune_removes_old_days_only() {
        let dir = scratch("prune");
        for n in ["anotherim-2026-12-01.log", "anotherim-2026-12-02.log", "anotherim-2026-12-02.log.2", "anotherim-2026-12-03.log", "keep.txt"] {
            std::fs::write(dir.join(n), "x").unwrap();
        }
        prune(dir.join("anotherim-2026-12-08.log").to_str().unwrap(), 7).unwrap();
        assert_eq!(left(&dir), vec!["anotherim-2026-12-02.log", "anotherim-2026-12-02.log.2", "anotherim-2026-12-03.log", "keep.txt"]);
        assert!(prune(dir.join("keep.txt").to_str().unwrap(), 7).is_err());
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn the_days_files_are_read_newest_first_and_nothing_else() {
        let dir = scratch("beside");
        for n in ["anotherim-2026-12-22.log", "anotherim-2026-12-23.log", "anotherim-2026-12-23.log.2", "anotherim-2026-12-23.log.10", "notes.txt"] {
            std::fs::write(dir.join(n), format!("{n}\n")).unwrap();
        }
        let today = dir.join("anotherim-2026-12-23.log");
        let today = today.to_str().unwrap();
        assert_eq!(
            files_beside(today).unwrap(),
            vec!["anotherim-2026-12-23.log", "anotherim-2026-12-23.log.10", "anotherim-2026-12-23.log.2", "anotherim-2026-12-22.log"]
        );
        assert_eq!(read_beside(today, "anotherim-2026-12-23.log.2").unwrap(), "anotherim-2026-12-23.log.2\n");
        for no in ["notes.txt", "../anotherim-2026-12-23.log", "/etc/passwd", "", CHOICE_FILE] {
            assert!(read_beside(today, no).is_err(), "{no}");
        }
        assert!(read_beside(dir.join("notes.txt").to_str().unwrap(), "anotherim-2026-12-23.log").is_err());
        assert!(files_beside(dir.join("notes.txt").to_str().unwrap()).is_err());
        std::fs::write(today, b"caf\xc3 half\n").unwrap();
        assert!(read_beside(today, "anotherim-2026-12-23.log").unwrap().ends_with(" half\n"), "bytes that are no text do not fail the read");
        std::fs::remove_dir_all(&dir).unwrap();
    }

    // Forge #283: past its size the day's file moves aside to the next number, never over an earlier piece.
    #[test]
    fn rotation_keeps_the_earlier_pieces() {
        let dir = scratch("pieces");
        let day = dir.join("anotherim-2026-12-23.log");
        for i in 0..5 {
            record(&day, &format!("line {i} is long"));
            sweep(&dir, 10, 1 << 20);
        }
        record(&day, "now");
        assert_eq!(
            left(&dir),
            vec!["anotherim-2026-12-23.log", "anotherim-2026-12-23.log.2", "anotherim-2026-12-23.log.3", "anotherim-2026-12-23.log.4", "anotherim-2026-12-23.log.5", "anotherim-2026-12-23.log.6"]
        );
        assert_eq!(whole(&dir), "line 0 is long\nline 1 is long\nline 2 is long\nline 3 is long\nline 4 is long\nnow\n");
        // libtacky's own move aside (past 4 MiB, over any .1) is taken on as the next piece.
        std::fs::rename(&day, dir.join("anotherim-2026-12-23.log.1")).unwrap();
        record(&day, "after libtacky's");
        sweep(&dir, 1 << 20, 1 << 20);
        assert!(!dir.join("anotherim-2026-12-23.log.1").exists());
        assert_eq!(std::fs::read_to_string(dir.join("anotherim-2026-12-23.log.7")).unwrap(), "now\n");
        assert!(whole(&dir).ends_with("line 4 is long\nnow\nafter libtacky's\n"));
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn past_the_total_the_oldest_pieces_go_first_never_todays_file() {
        let dir = scratch("total");
        for (n, text) in [
            ("anotherim-2026-12-21.log", "aaaaaaaaa\n"),
            ("anotherim-2026-12-22.log.2", "bbbbbbbbb\n"),
            ("anotherim-2026-12-22.log", "ccccccccc\n"),
            ("anotherim-2026-12-23.log.2", "ddddddddd\n"),
            ("anotherim-2026-12-23.log", "eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee\n"),
            ("other.log", "not ours, never counted nor removed\n"),
        ] {
            std::fs::write(dir.join(n), text).unwrap();
        }
        sweep(&dir, 1 << 20, 61);
        assert_eq!(left(&dir), vec!["anotherim-2026-12-22.log", "anotherim-2026-12-23.log", "anotherim-2026-12-23.log.2", "other.log"]);
        sweep(&dir, 1 << 20, 1);
        assert_eq!(left(&dir), vec!["anotherim-2026-12-23.log", "other.log"]);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn the_choice_is_kept_beside_the_logs() {
        let dir = scratch("choice");
        assert_eq!(choice_read(&dir), None);
        choice_write(&dir, Some("debug")).unwrap();
        assert_eq!(choice_read(&dir).as_deref(), Some("debug"));
        assert!(choice_write(&dir, Some("loud")).is_err());
        assert_eq!(choice_read(&dir).as_deref(), Some("debug"));
        choice_write(&dir, None).unwrap();
        assert_eq!(choice_read(&dir), None);
        choice_write(&dir, None).unwrap();
        std::fs::write(dir.join(CHOICE_FILE), "none\n").unwrap();
        assert_eq!(choice_read(&dir), None, "only a level that writes");
        std::fs::remove_dir_all(&dir).unwrap();
    }

    // Forge #283: the app's start, a push's headless run and a second start on the same day write one file, appended.
    #[test]
    fn two_starts_and_a_headless_run_append_to_one_file() {
        let dir = scratch("starts");
        choice_write(&dir, Some("debug")).unwrap();
        let name = day_name(2026, 12, 23);
        let args = |dir: &Path| choice_read(dir).map(|level| start_args(dir, &level, &name)).unwrap_or_default();
        let app = args(&dir);
        let headless = args(&dir);
        let again = args(&dir);
        assert_eq!(app, vec!["--debug-level".to_owned(), "debug".to_owned(), "--debug-file".to_owned(), dir.join(&name).to_string_lossy().into_owned()]);
        assert_eq!(app, headless);
        assert_eq!(app, again);
        let file = PathBuf::from(&app[3]);
        record(&file, "the app at 09:00");
        sweep(&dir, 30, 1 << 20);
        record(&file, "a push at 12:00, no page");
        sweep(&dir, 30, 1 << 20);
        record(&file, "the app again at 12:01");
        assert_eq!(whole(&dir), "the app at 09:00\na push at 12:00, no page\nthe app again at 12:01\n");
        // Off: no start is given a file.
        choice_write(&dir, None).unwrap();
        assert!(args(&dir).is_empty());
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
