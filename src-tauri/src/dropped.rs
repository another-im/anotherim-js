//! The files just dropped on a page window, as the shell itself saw them,
//! for `files.rs`'s `file_dropped` to read back to that window's page
//! (the user, 2026-10-16, a PDF dragged from the GNOME desktop onto the
//! window: "the another.im window disappears and there is a 'Error opening
//! file /home/ann/Desktop/toenx.pdf: No such file or directory'").
//!
//! WebKitGTK no longer hands a page the contents of a file dragged onto it
//! (2.50.3, the workaround for CVE-2025-13947): the page gets the file's
//! address as a link, never a `File`, so the chat's drop handler saw
//! nothing it could take and WebKit did what it does with a dropped link,
//! loading it in the window. So on Linux the shell takes file drops itself
//! (Tauri's drag-and-drop handler, `files.rs`'s `NATIVE_DROPS`), notes the
//! paths here and tells the page; the page asks for each file's bytes by
//! its path.
//!
//! The page may read a path only when the shell noted it from a drop on
//! that same window, within `KEEP`, and only once: a page can name a path
//! but cannot add one, and nothing else on the disk is readable this way.
//! Only an absolute path to a regular file, in UTF-8 (the page names it
//! back as a string), is noted at all. In memory only.
//!
//! Plain `std`, tested alone under `make test-shell`.

use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, Instant};

/// How long a dropped file stays readable by its window's page: the page
/// asks at once, so this only bounds a path never asked for.
pub const KEEP: Duration = Duration::from_secs(60);

struct Entry {
    window: String,
    path: PathBuf,
    at: Instant,
}

/// The files dropped and not yet read, with the window each was dropped on.
#[derive(Default)]
pub struct Dropped(Mutex<Vec<Entry>>);

impl Dropped {
    /// Note the files of a drop on `window` at `now`; the paths noted, in
    /// the drop's order, as the page is to name them. A folder, a link to
    /// nothing, a relative path or one that is not UTF-8 is left out.
    pub fn note(&self, window: &str, paths: &[PathBuf], now: Instant) -> Vec<String> {
        let mut entries = self.0.lock().unwrap_or_else(|e| e.into_inner());
        entries.retain(|e| now.duration_since(e.at) < KEEP);
        let mut noted = Vec::new();
        for path in paths {
            let Some(text) = path.to_str() else { continue };
            if !path.is_absolute() || !path.is_file() || noted.iter().any(|n| n == text) {
                continue;
            }
            entries.retain(|e| !(e.window == window && e.path == *path));
            entries.push(Entry { window: window.to_owned(), path: path.clone(), at: now });
            noted.push(text.to_owned());
        }
        noted
    }

    /// `path` as the page of `window` named it, when the shell noted it from
    /// a drop on that window within `KEEP` and it is still a regular file;
    /// forgotten either way once asked for.
    pub fn take(&self, window: &str, path: &str, now: Instant) -> Result<PathBuf, String> {
        let mut entries = self.0.lock().unwrap_or_else(|e| e.into_inner());
        entries.retain(|e| now.duration_since(e.at) < KEEP);
        let at = entries
            .iter()
            .position(|e| e.window == window && e.path.as_path() == Path::new(path))
            .ok_or_else(|| "not a file dropped on this window".to_string())?;
        let entry = entries.remove(at);
        if !entry.path.is_file() {
            return Err(format!("{}: no longer a file", entry.path.display()));
        }
        Ok(entry.path)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A folder of the test's own, with a dropped file and one beside it.
    fn desktop(name: &str) -> (PathBuf, PathBuf, PathBuf) {
        let dir = std::env::temp_dir().join(format!("anotherim-dropped-{name}-{}", std::process::id()));
        std::fs::create_dir_all(dir.join("sub")).unwrap();
        let file = dir.join("toenx.pdf");
        std::fs::write(&file, b"%PDF").unwrap();
        let other = dir.join("other.pdf");
        std::fs::write(&other, b"%PDF").unwrap();
        (dir, file, other)
    }

    #[test]
    fn a_dropped_file_is_readable_once_by_the_window_it_was_dropped_on() {
        let (_, file, _) = desktop("once");
        let set = Dropped::default();
        let now = Instant::now();
        let name = file.to_str().unwrap();
        // Not before the drop.
        assert!(set.take("main", name, now).is_err());
        assert_eq!(set.note("main", &[file.clone()], now), vec![name.to_owned()]);
        // Another window's page may not read it.
        assert!(set.take("main-2", name, now).is_err());
        assert_eq!(set.take("main", name, now).unwrap(), file);
        // Once.
        assert!(set.take("main", name, now).is_err());
    }

    #[test]
    fn nothing_but_the_files_dropped_is() {
        let (dir, file, other) = desktop("only");
        let set = Dropped::default();
        let now = Instant::now();
        set.note("main", &[file.clone()], now);
        // A file beside it, the folder, a walk to the same file, a relative
        // name, an address, an empty string.
        assert!(set.take("main", other.to_str().unwrap(), now).is_err());
        assert!(set.take("main", dir.to_str().unwrap(), now).is_err());
        assert!(set.take("main", dir.join("sub").join("..").join("toenx.pdf").to_str().unwrap(), now).is_err());
        assert!(set.take("main", "toenx.pdf", now).is_err());
        assert!(set.take("main", &format!("file://{}", file.display()), now).is_err());
        assert!(set.take("main", "", now).is_err());
        assert!(set.take("main", "/etc/passwd", now).is_err());
        // The dropped file itself still is.
        assert!(set.take("main", file.to_str().unwrap(), now).is_ok());
    }

    #[test]
    fn a_folder_a_missing_file_or_a_relative_path_is_not_noted() {
        let (dir, file, _) = desktop("noted");
        let set = Dropped::default();
        let now = Instant::now();
        let dropped = [dir.clone(), dir.join("gone.pdf"), PathBuf::from("toenx.pdf"), PathBuf::from("https:/example.org/x"), file.clone(), file.clone()];
        assert_eq!(set.note("main", &dropped, now), vec![file.to_str().unwrap().to_owned()]);
        assert!(set.take("main", dir.to_str().unwrap(), now).is_err());
        assert!(set.take("main", "toenx.pdf", now).is_err());
    }

    #[test]
    fn a_drop_not_read_in_time_is_forgotten() {
        let (_, file, _) = desktop("late");
        let set = Dropped::default();
        let then = Instant::now();
        set.note("main", &[file.clone()], then);
        assert!(set.take("main", file.to_str().unwrap(), then + KEEP).is_err());
    }

    #[test]
    fn a_file_removed_since_the_drop_is_not_read() {
        let (dir, _, _) = desktop("removed");
        let gone = dir.join("gone-later.pdf");
        std::fs::write(&gone, b"x").unwrap();
        let set = Dropped::default();
        let now = Instant::now();
        set.note("main", &[gone.clone()], now);
        std::fs::remove_file(&gone).unwrap();
        assert!(set.take("main", gone.to_str().unwrap(), now).is_err());
    }
}
