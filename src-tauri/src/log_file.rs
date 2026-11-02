//! The app's own log on Windows (the shell audit of 2026-11-02, windows-8):
//! a release build runs under the GUI subsystem, where stderr goes nowhere,
//! so a missing WebView2, a panic or a failed hook ended with nothing a
//! remote tester could send. The shell's stderr -- its own `eprintln!`s, the
//! backend's Tcl and C, a panic's message -- now goes through a pipe into
//! `%LOCALAPPDATA%\another.im\logs\anotherim.log` (`anotherim-NAME.log`
//! under `--profile NAME`, so two instances never share a file), each line
//! stamped, and on to the console as well where there is one. Past
//! [MAX_BYTES] the file moves to `anotherim.1.log` (the older ones up to
//! [KEEP]), so the logs never take more than a few megabytes. A panic is
//! written straight to the file by the panic hook, since the process may
//! not live to drain the pipe.
//!
//! Plain `std`, tested under `make test-shell`; the pipe and the hook are
//! log_windows.rs.

use std::fs::{File, OpenOptions};
use std::io::{self, Write};
use std::path::{Path, PathBuf};

/// A log's size past which it moves aside.
pub const MAX_BYTES: u64 = 1024 * 1024;

/// How many moved-aside logs are kept beside the current one.
pub const KEEP: usize = 3;

/// The log's file name: the app's, or the profile's own.
pub fn file_name(profile: Option<&str>) -> String {
    match profile {
        Some(name) => format!("anotherim-{name}.log"),
        None => "anotherim.log".to_owned(),
    }
}

/// The `n`th moved-aside log of `name` (`anotherim.log` → `anotherim.1.log`).
pub fn aside(name: &str, n: usize) -> String {
    match name.strip_suffix(".log") {
        Some(stem) => format!("{stem}.{n}.log"),
        None => format!("{name}.{n}"),
    }
}

/// The logs' folder under `%LOCALAPPDATA%`.
pub fn dir_under(local_app_data: &Path) -> PathBuf {
    local_app_data.join("another.im").join("logs")
}

/// Move `dir/name` aside: the oldest kept dropped, each other one up a
/// number, the current one to `.1`.
pub fn rotate(dir: &Path, name: &str, keep: usize) {
    if keep == 0 {
        let _ = std::fs::remove_file(dir.join(name));
        return;
    }
    let _ = std::fs::remove_file(dir.join(aside(name, keep)));
    for n in (1..keep).rev() {
        let _ = std::fs::rename(dir.join(aside(name, n)), dir.join(aside(name, n + 1)));
    }
    let _ = std::fs::rename(dir.join(name), dir.join(aside(name, 1)));
}

/// A log file that moves aside as it grows, each line stamped as it starts.
pub struct Rotating {
    dir: PathBuf,
    name: String,
    max: u64,
    keep: usize,
    file: Option<File>,
    size: u64,
    at_line_start: bool,
}

impl Rotating {
    /// The log `dir/name`, appended to; the folder made if missing.
    pub fn open(dir: &Path, name: &str, max: u64, keep: usize) -> io::Result<Self> {
        std::fs::create_dir_all(dir)?;
        let mut log = Self { dir: dir.to_owned(), name: name.to_owned(), max, keep, file: None, size: 0, at_line_start: true };
        log.reopen()?;
        Ok(log)
    }

    /// The current file's path.
    pub fn path(&self) -> PathBuf {
        self.dir.join(&self.name)
    }

    fn reopen(&mut self) -> io::Result<()> {
        let file = OpenOptions::new().create(true).append(true).open(self.path())?;
        self.size = file.metadata().map(|m| m.len()).unwrap_or(0);
        self.file = Some(file);
        Ok(())
    }

    /// Write `bytes` as they came, each line that starts here headed
    /// `stamp` and a space; the file moved aside first when it is full.
    pub fn write(&mut self, bytes: &[u8], stamp: &str) -> io::Result<()> {
        if self.size >= self.max {
            self.file = None;
            rotate(&self.dir, &self.name, self.keep);
            self.reopen()?;
        }
        let mut out = Vec::with_capacity(bytes.len() + 32);
        for piece in bytes.split_inclusive(|&b| b == b'\n') {
            if self.at_line_start {
                out.extend_from_slice(stamp.as_bytes());
                out.push(b' ');
            }
            out.extend_from_slice(piece);
            self.at_line_start = piece.ends_with(b"\n");
        }
        let file = self.file.as_mut().ok_or_else(|| io::Error::other("the log is not open"))?;
        file.write_all(&out)?;
        self.size += out.len() as u64;
        Ok(())
    }
}

/// What the panic hook writes: when, which thread, the message and where.
pub fn panic_record(stamp: &str, thread: Option<&str>, message: &str, location: Option<&str>) -> String {
    let thread = thread.unwrap_or("<unnamed>");
    match location {
        Some(at) => format!("{stamp} PANIC in thread '{thread}' at {at}: {message}\n"),
        None => format!("{stamp} PANIC in thread '{thread}': {message}\n"),
    }
}

/// A panic's payload as text: the `&str` or `String` it was made with.
pub fn panic_message(payload: &(dyn std::any::Any + Send)) -> String {
    if let Some(s) = payload.downcast_ref::<&str>() {
        (*s).to_owned()
    } else if let Some(s) = payload.downcast_ref::<String>() {
        s.clone()
    } else {
        "(a payload that is not text)".to_owned()
    }
}

/// Append `text` to `path` (the panic hook's own write, which does not wait for the pipe).
pub fn append(path: &Path, text: &str) -> io::Result<()> {
    OpenOptions::new().create(true).append(true).open(path)?.write_all(text.as_bytes())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scratch(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("anotherim-log-test-{}-{name}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        dir
    }

    #[test]
    fn each_profile_logs_to_a_file_of_its_own() {
        assert_eq!(file_name(None), "anotherim.log");
        assert_eq!(file_name(Some("work")), "anotherim-work.log");
        assert_eq!(aside("anotherim.log", 1), "anotherim.1.log");
        assert_eq!(aside("anotherim-work.log", 3), "anotherim-work.3.log");
        assert_eq!(dir_under(Path::new(r"C:\Users\Ann\AppData\Local")), Path::new(r"C:\Users\Ann\AppData\Local").join("another.im").join("logs"));
    }

    #[test]
    fn every_line_is_stamped_however_the_writes_split_it() {
        let dir = scratch("stamp");
        let mut log = Rotating::open(&dir, "anotherim.log", MAX_BYTES, KEEP).unwrap();
        log.write(b"one\ntw", "T1").unwrap();
        log.write(b"o\nthree\n", "T2").unwrap();
        log.write(b"", "T3").unwrap();
        log.write(b"four", "T4").unwrap();
        let text = std::fs::read_to_string(log.path()).unwrap();
        assert_eq!(text, "T1 one\nT1 two\nT2 three\nT4 four");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_full_log_moves_aside_and_only_so_many_are_kept() {
        let dir = scratch("rotate");
        let mut log = Rotating::open(&dir, "anotherim.log", 10, 2).unwrap();
        for i in 0..5 {
            log.write(format!("line {i} is long\n").as_bytes(), "T").unwrap();
        }
        let read = |n: &str| std::fs::read_to_string(dir.join(n)).unwrap_or_default();
        assert_eq!(read("anotherim.log"), "T line 4 is long\n");
        assert_eq!(read("anotherim.1.log"), "T line 3 is long\n");
        assert_eq!(read("anotherim.2.log"), "T line 2 is long\n");
        assert!(!dir.join("anotherim.3.log").exists(), "only two kept");
        // A new start appends to the current one and counts what is there.
        drop(log);
        let mut log = Rotating::open(&dir, "anotherim.log", 10, 2).unwrap();
        log.write(b"again\n", "U").unwrap();
        assert_eq!(read("anotherim.log"), "U again\n", "the full one moved aside first");
        assert_eq!(read("anotherim.1.log"), "T line 4 is long\n");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_panic_is_written_with_its_thread_and_place() {
        assert_eq!(
            panic_record("2026-11-02T10:00:00Z", Some("main"), "boom", Some("src/app.rs:12:5")),
            "2026-11-02T10:00:00Z PANIC in thread 'main' at src/app.rs:12:5: boom\n"
        );
        assert_eq!(panic_record("S", None, "boom", None), "S PANIC in thread '<unnamed>': boom\n");
        let s: Box<dyn std::any::Any + Send> = Box::new("static");
        assert_eq!(panic_message(s.as_ref()), "static");
        let s: Box<dyn std::any::Any + Send> = Box::new(String::from("owned"));
        assert_eq!(panic_message(s.as_ref()), "owned");
        let s: Box<dyn std::any::Any + Send> = Box::new(7u8);
        assert_eq!(panic_message(s.as_ref()), "(a payload that is not text)");
        let dir = scratch("append");
        std::fs::create_dir_all(&dir).unwrap();
        append(&dir.join("p.log"), "a\n").unwrap();
        append(&dir.join("p.log"), "b\n").unwrap();
        assert_eq!(std::fs::read_to_string(dir.join("p.log")).unwrap(), "a\nb\n");
        let _ = std::fs::remove_dir_all(&dir);
    }
}
