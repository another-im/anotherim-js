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
//! Inside the Flatpak the paths of a drop are not the ones the sandbox can
//! open (the user, 2026-10-21, Fedora 44, GNOME on Wayland: "drag&drop ...
//! does not work"). A file manager outside it offers the files twice: as
//! `text/uri-list`, with the host's paths (`/home/ann/Desktop/toenx.pdf`,
//! not in the sandbox), and as the document portal's
//! `application/vnd.portal.files`, a key the sandbox trades for the same
//! files under `/run/user/<uid>/doc`. WebKitGTK asks only for the first
//! (DropTargetGtk3.cpp's fixed target list, 2.54), wry hands Tauri what
//! WebKit asked for, and so every path dropped was left out here as not a
//! file. `app.rs`'s `portal_drops` asks for the portal's key itself and
//! notes the files it gives (`portal_offered`); a drop on that window then
//! takes those in place of the host's (`through_portal`).
//!
//! A drag that starts in the page itself is no file drop (review
//! 2026-11-08 N1): GTK hands the view's drag destination every drag over
//! it, its own included, and WebKit offers as `text/uri-list` whatever the
//! page put in its `dataTransfer`, so a page with script in it could drag
//! `file:///home/ann/.ssh/id_ed25519` over itself and read the file back
//! as one dropped. `app.rs`'s `own_drags` tells a drag whose source is a
//! widget of this process (`own_drag`); a drop of it notes nothing
//! (`own_drag_ends`). And whatever the drag, nothing under the user's
//! `.ssh` or `.gnupg`, the app's own directories or the backend's store
//! is noted (`refuse_under`).
//!
//! A drop that adds files brings its window forward (forge #132: "the
//! file is added, but the app stays in the background"): the page asks,
//! once the files are in the chat's draft (`files.rs`'s
//! `window_drop_raise`), and is answered only for a window a file drop
//! landed on just before, as the shell saw it (`raise_for_drop`), once per
//! drop. Where the page takes drops itself (macOS, Windows) the shell sees
//! none, and a window is raised at most once per `RAISE_EVERY` instead.
//!
//! Plain `std`, tested alone under `make test-shell`.

use std::cell::Cell;
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, Instant};

/// How long a dropped file stays readable by its window's page: the page
/// asks at once, so this only bounds a path never asked for.
pub const KEEP: Duration = Duration::from_secs(60);

/// How long after a file drop its window may be brought forward for it:
/// the page asks once the files are read, a large one copied first.
pub const RAISE_WITHIN: Duration = Duration::from_secs(10);

/// Where the shell sees no drop (macOS, Windows), how often a window may
/// be brought forward for one the page took.
pub const RAISE_EVERY: Duration = Duration::from_secs(2);

/// A file drop on a window, which may bring that window forward once: the
/// time its drag last moved over the window (GDK's, for
/// `gtk_window_present_with_time` on X11), and when it dropped.
struct Landed {
    window: String,
    time: u32,
    at: Instant,
}

struct Entry {
    window: String,
    path: PathBuf,
    at: Instant,
}

/// The document portal's files for a drag over a window: the transfer key
/// they were traded for, which tells a drag that comes back over the window
/// from a new one, and when.
struct Offer {
    window: String,
    key: Vec<u8>,
    paths: Vec<PathBuf>,
    at: Instant,
}

/// The files dropped and not yet read, with the window each was dropped on;
/// and the files the document portal gave for the drag now over a window.
#[derive(Default)]
pub struct Dropped {
    noted: Mutex<Vec<Entry>>,
    portal: Mutex<Vec<Offer>>,
    /// The windows whose drag now over them started in this process.
    own: Mutex<HashSet<String>>,
    /// Directories no drop is read from, as given and as resolved.
    refused: Mutex<Vec<PathBuf>>,
    /// The time each window's drag last moved over it (`drag_moved`).
    moved: Mutex<HashMap<String, u32>>,
    /// The file drops not yet answered with a raise (`raise_for_drop`).
    landed: Mutex<Vec<Landed>>,
    /// When each window was last raised for a drop the shell did not see.
    raised: Mutex<HashMap<String, Instant>>,
}

/// The directories no dropped file is read from: the user's `.ssh` and
/// `.gnupg` under `home`, and `own` (the app's and the backend's).
pub fn sensitive_dirs(home: Option<&Path>, own: impl IntoIterator<Item = PathBuf>) -> Vec<PathBuf> {
    let mut dirs: Vec<PathBuf> = home.into_iter().flat_map(|h| [h.join(".ssh"), h.join(".gnupg")]).collect();
    dirs.extend(own);
    dirs
}

impl Dropped {
    /// What a motion or drop of a drag over `window` tells: whether its
    /// source is a widget of this process, the page's own drag.
    pub fn own_drag(&self, window: &str, own: bool) {
        let mut set = self.own.lock().unwrap_or_else(|e| e.into_inner());
        if own {
            set.insert(window.to_owned());
        } else {
            set.remove(window);
        }
    }

    /// A drop on `window`: whether its drag was the page's own, which then
    /// notes nothing; forgotten either way.
    pub fn own_drag_ends(&self, window: &str) -> bool {
        self.own.lock().unwrap_or_else(|e| e.into_inner()).remove(window)
    }

    /// No file under any of `dirs` is noted from now on (a link to one
    /// neither): each kept as given and as the file system resolves it.
    pub fn refuse_under(&self, dirs: Vec<PathBuf>) {
        let mut refused = self.refused.lock().unwrap_or_else(|e| e.into_inner());
        for dir in dirs {
            if let Ok(real) = dir.canonicalize() {
                refused.push(real);
            }
            refused.push(dir);
        }
    }

    /// Whether `path` is under a refused directory, as named or resolved.
    fn refused(&self, path: &Path) -> bool {
        let refused = self.refused.lock().unwrap_or_else(|e| e.into_inner());
        let real = path.canonicalize().ok();
        refused.iter().any(|d| path.starts_with(d) || real.as_ref().is_some_and(|r| r.starts_with(d)))
    }

    /// Whether the files of the transfer `key` are held for `window` (given
    /// within `KEEP`): the same drag back over the window after it left,
    /// whose key the portal would not trade a second time, since it stops a
    /// transfer at its first retrieval.
    pub fn portal_holds(&self, window: &str, key: &[u8], now: Instant) -> bool {
        let offers = self.portal.lock().unwrap_or_else(|e| e.into_inner());
        offers.iter().any(|o| o.window == window && o.key == key && now.duration_since(o.at) < KEEP)
    }

    /// The document portal's files for the drag now over `window`, traded
    /// for the transfer `key`, in the drag's order: what a drop of it on
    /// that window takes (`through_portal`) in place of the paths wry read.
    /// They replace whatever the window held.
    pub fn portal_offered(&self, window: &str, key: Vec<u8>, paths: Vec<PathBuf>, now: Instant) {
        let mut offers = self.portal.lock().unwrap_or_else(|e| e.into_inner());
        offers.retain(|o| o.window != window && now.duration_since(o.at) < KEEP);
        offers.push(Offer { window: window.to_owned(), key, paths, at: now });
    }

    /// A drag over `window` that offers no portal key: whatever the portal
    /// gave for an earlier one is not this drag's.
    pub fn portal_forget(&self, window: &str) {
        self.portal.lock().unwrap_or_else(|e| e.into_inner()).retain(|o| o.window != window);
    }

    /// The paths of a drop on `window`: the portal's files for this drag
    /// when it gave any within `KEEP`, else `paths` as wry read them.
    /// Either way the portal's are forgotten.
    pub fn through_portal(&self, window: &str, paths: &[PathBuf], now: Instant) -> Vec<PathBuf> {
        let mut offers = self.portal.lock().unwrap_or_else(|e| e.into_inner());
        let mine: Vec<PathBuf> = offers.iter().filter(|o| o.window == window && now.duration_since(o.at) < KEEP).flat_map(|o| o.paths.clone()).collect();
        offers.retain(|o| o.window != window && now.duration_since(o.at) < KEEP);
        if mine.is_empty() {
            paths.to_vec()
        } else {
            mine
        }
    }

    /// Note the files of a drop on `window` at `now`; the paths noted, in
    /// the drop's order, as the page is to name them. A folder, a link to
    /// nothing, a relative path, one that is not UTF-8 or one under a
    /// refused directory (`refuse_under`) is left out.
    pub fn note(&self, window: &str, paths: &[PathBuf], now: Instant) -> Vec<String> {
        let mut entries = self.noted.lock().unwrap_or_else(|e| e.into_inner());
        entries.retain(|e| now.duration_since(e.at) < KEEP);
        let mut noted = Vec::new();
        for path in paths {
            let Some(text) = path.to_str() else { continue };
            if !path.is_absolute() || !path.is_file() || noted.iter().any(|n| n == text) || self.refused(path) {
                continue;
            }
            entries.retain(|e| !(e.window == window && e.path == *path));
            entries.push(Entry { window: window.to_owned(), path: path.clone(), at: now });
            noted.push(text.to_owned());
        }
        noted
    }

    /// A motion of a drag over `window` at GDK's `time`: the time a drop of
    /// it brings the window forward with (`landed`).
    pub fn drag_moved(&self, window: &str, time: u32) {
        self.moved.lock().unwrap_or_else(|e| e.into_inner()).insert(window.to_owned(), time);
    }

    /// A drop on `window` at `now` that gave its page files to read: the
    /// window may be brought forward for it once (`raise_for_drop`).
    pub fn landed(&self, window: &str, now: Instant) {
        let time = self.moved.lock().unwrap_or_else(|e| e.into_inner()).get(window).copied().unwrap_or(0);
        let mut landed = self.landed.lock().unwrap_or_else(|e| e.into_inner());
        landed.retain(|l| l.window != window && now.duration_since(l.at) < RAISE_WITHIN);
        landed.push(Landed { window: window.to_owned(), time, at: now });
    }

    /// Whether the page of `window` may bring it forward at `now` for the
    /// files just dropped, and with which GDK time (0 for none). Where the
    /// shell takes drops (`sees_drops`), only for a file drop on that window
    /// within `RAISE_WITHIN`, once; elsewhere at most once per `RAISE_EVERY`.
    pub fn raise_for_drop(&self, window: &str, sees_drops: bool, now: Instant) -> Option<u32> {
        if sees_drops {
            let mut landed = self.landed.lock().unwrap_or_else(|e| e.into_inner());
            landed.retain(|l| now.duration_since(l.at) < RAISE_WITHIN);
            let at = landed.iter().position(|l| l.window == window)?;
            return Some(landed.remove(at).time);
        }
        let mut raised = self.raised.lock().unwrap_or_else(|e| e.into_inner());
        if raised.get(window).is_some_and(|&then| now.duration_since(then) < RAISE_EVERY) {
            return None;
        }
        raised.insert(window.to_owned(), now);
        Some(0)
    }

    /// `path` as the page of `window` named it, when the shell noted it from
    /// a drop on that window within `KEEP` and it is still a regular file;
    /// forgotten either way once asked for.
    pub fn take(&self, window: &str, path: &str, now: Instant) -> Result<PathBuf, String> {
        let mut entries = self.noted.lock().unwrap_or_else(|e| e.into_inner());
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

/// Whether a drag now over a window is to be asked for the document
/// portal's key: at its first motion over the window, and again at the
/// first after each leave (a drop comes after one too). Not by the drag's
/// GdkDragContext, as it was: GTK 3 on Wayland has one per seat for the
/// whole run (gdkdevice-wayland.c, `seat->drop_context`), the same object
/// for every drag, so only the first drag of a run was asked and every
/// later one dropped the host's paths, which the sandbox cannot open (the
/// user, 2026-11-02, the Flatpak on GNOME: "it shows drop area but nothing
/// happens"). X11 makes one per drag, where both ways agree.
#[derive(Default)]
pub struct PortalAsk {
    asked: Cell<bool>,
}

impl PortalAsk {
    /// A motion of a drag over the window: whether to ask now.
    pub fn motion(&self) -> bool {
        !self.asked.replace(true)
    }

    /// The drag left the window, or is about to drop on it.
    pub fn leave(&self) {
        self.asked.set(false);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// `m` poisoned, as a panic while it is held leaves it.
    fn poison<T>(m: &std::sync::Mutex<T>) {
        let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            let _held = m.lock();
            panic!("poisoned on purpose");
        }));
        assert!(m.is_poisoned());
    }

    #[test]
    fn a_lock_poisoned_by_a_panic_elsewhere_does_not_stop_the_drops() {
        let d = Dropped::default();
        poison(&d.noted);
        poison(&d.portal);
        let file = std::env::temp_dir().join(format!("anotherim-dropped-poison-{}.txt", std::process::id()));
        std::fs::write(&file, b"x").unwrap();
        let now = Instant::now();
        d.portal_offered("main", b"k".to_vec(), vec![file.clone()], now);
        assert_eq!(d.through_portal("main", &["/host/x".into()], now), vec![file.clone()]);
        d.portal_forget("main");
        let noted = d.note("main", std::slice::from_ref(&file), now);
        assert_eq!(noted.len(), 1);
        // A second drop keeps the first's files while they are fresh.
        assert_eq!(d.note("main", std::slice::from_ref(&file), now).len(), 1);
        assert_eq!(d.take("main", &noted[0], now).unwrap(), file);
        let _ = std::fs::remove_file(&file);
    }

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
    fn a_window_is_raised_once_for_a_file_drop_the_shell_saw_on_it() {
        let d = Dropped::default();
        let now = Instant::now();
        // Not before a drop: the page cannot raise its window at will.
        assert_eq!(d.raise_for_drop("main", true, now), None);
        d.drag_moved("main", 4242);
        d.landed("main", now);
        // Not another window, and that window's own drop left alone.
        assert_eq!(d.raise_for_drop("main-2", true, now), None);
        assert_eq!(d.raise_for_drop("main", true, now + Duration::from_secs(1)), Some(4242));
        // Once per drop.
        assert_eq!(d.raise_for_drop("main", true, now + Duration::from_secs(1)), None);
        // Not long after it.
        d.landed("main", now);
        assert_eq!(d.raise_for_drop("main", true, now + RAISE_WITHIN), None);
        // A drop with no motion seen is raised with no time.
        let fresh = Dropped::default();
        fresh.landed("main", now);
        assert_eq!(fresh.raise_for_drop("main", true, now), Some(0));
    }

    #[test]
    fn where_the_page_takes_drops_a_window_is_raised_at_most_once_in_a_while() {
        let d = Dropped::default();
        let now = Instant::now();
        assert_eq!(d.raise_for_drop("main", false, now), Some(0));
        assert_eq!(d.raise_for_drop("main", false, now + Duration::from_millis(500)), None);
        assert_eq!(d.raise_for_drop("main-2", false, now), Some(0));
        assert_eq!(d.raise_for_drop("main", false, now + RAISE_EVERY), Some(0));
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
    fn a_drop_takes_the_portals_files_for_the_host_paths_it_cannot_open() {
        let (dir, file, other) = desktop("portal");
        let set = Dropped::default();
        let now = Instant::now();
        // wry's paths: the host's, not in the sandbox.
        let host = [PathBuf::from("/home/ann/Desktop/toenx.pdf"), PathBuf::from("/home/ann/Desktop/other.pdf")];
        // No portal key asked for (the AppImage, or a source with none):
        // wry's paths as they were.
        assert_eq!(set.through_portal("main", &host, now), host.to_vec());
        set.portal_offered("main", b"k1".to_vec(), vec![file.clone(), other.clone()], now);
        // Another window's drop is not this drag's.
        assert_eq!(set.through_portal("main-2", &host, now), host.to_vec());
        let paths = set.through_portal("main", &host, now);
        assert_eq!(paths, vec![file.clone(), other.clone()]);
        assert_eq!(set.note("main", &paths, now), vec![file.to_str().unwrap().to_owned(), other.to_str().unwrap().to_owned()]);
        assert_eq!(set.take("main", file.to_str().unwrap(), now).unwrap(), file);
        // Taken once: the next drop is wry's again.
        assert_eq!(set.through_portal("main", &host, now), host.to_vec());
        let _ = dir;
    }

    #[test]
    fn the_portals_files_of_an_earlier_drag_are_not_a_new_ones() {
        let (_, file, other) = desktop("portal-new");
        let set = Dropped::default();
        let now = Instant::now();
        let host = [PathBuf::from("/home/ann/Desktop/new.pdf")];
        set.portal_offered("main", b"k1".to_vec(), vec![file.clone()], now);
        // A new drag over the window that offers no portal key.
        set.portal_forget("main");
        assert_eq!(set.through_portal("main", &host, now), host.to_vec());
        // A second offer for the same window replaces the first.
        set.portal_offered("main", b"k1".to_vec(), vec![file.clone()], now);
        set.portal_offered("main", b"k2".to_vec(), vec![other.clone()], now);
        assert!(!set.portal_holds("main", b"k1", now));
        assert_eq!(set.through_portal("main", &host, now), vec![other.clone()]);
        // Nor one given longer ago than KEEP.
        set.portal_offered("main", b"k3".to_vec(), vec![file.clone()], now);
        assert!(!set.portal_holds("main", b"k3", now + KEEP));
        assert_eq!(set.through_portal("main", &host, now + KEEP), host.to_vec());
    }

    #[test]
    fn a_drag_back_over_the_window_keeps_the_files_its_key_was_traded_for() {
        let (_, file, _) = desktop("portal-back");
        let set = Dropped::default();
        let now = Instant::now();
        set.portal_offered("main", b"k1".to_vec(), vec![file.clone()], now);
        // The same transfer, asked again after the drag left and came back:
        // held, so not traded again (the portal would give nothing).
        assert!(set.portal_holds("main", b"k1", now));
        assert!(!set.portal_holds("main-2", b"k1", now));
        assert!(!set.portal_holds("main", b"k2", now));
        assert_eq!(set.through_portal("main", &[PathBuf::from("/host/x")], now), vec![file.clone()]);
        // Dropped: gone, so the next drag's key is traded.
        assert!(!set.portal_holds("main", b"k1", now));
    }

    #[test]
    fn every_drag_over_a_window_is_asked_for_the_portals_key_once_per_entry() {
        // One PortalAsk per view; on Wayland every drag is the same
        // GdkDragContext, so only the leaves tell one drag's motions from
        // the next's.
        let ask = PortalAsk::default();
        assert!(ask.motion(), "the first drag's first motion asks");
        assert!(!ask.motion(), "its later motions do not");
        ask.leave(); // GTK leaves before it drops
        assert!(ask.motion(), "the second drag asks again");
        assert!(!ask.motion());
        ask.leave();
        ask.leave();
        assert!(ask.motion(), "and so does the third");
    }

    #[test]
    fn a_drag_the_page_started_itself_notes_nothing() {
        let set = Dropped::default();
        // A motion of the page's own drag over the window, then its drop.
        set.own_drag("main", true);
        assert!(!set.own_drag_ends("main-2"), "another window's drop is not this drag's");
        assert!(set.own_drag_ends("main"));
        // Forgotten once dropped: the next drop, from outside, is a drop.
        assert!(!set.own_drag_ends("main"));
        // An outside drag's motion after an own one that left without a drop.
        set.own_drag("main", true);
        set.own_drag("main", false);
        assert!(!set.own_drag_ends("main"));
        let poisoned = Dropped::default();
        poison(&poisoned.own);
        poisoned.own_drag("main", true);
        assert!(poisoned.own_drag_ends("main"));
    }

    #[cfg(unix)]
    #[test]
    fn nothing_under_the_keys_or_the_apps_own_directories_is_noted() {
        let (dir, file, _) = desktop("refused");
        let home = dir.join("home");
        let ssh = home.join(".ssh");
        let gpg = home.join(".gnupg");
        let store = dir.join("store");
        for d in [&ssh, &gpg, &store] {
            std::fs::create_dir_all(d).unwrap();
        }
        let key = ssh.join("id_ed25519");
        let ring = gpg.join("secring.gpg");
        let db = store.join("accounts.db");
        for f in [&key, &ring, &db] {
            std::fs::write(f, b"secret").unwrap();
        }
        // A link from the desktop to the key, and a walk into the store.
        let link = dir.join("innocent.pdf");
        let _ = std::fs::remove_file(&link);
        std::os::unix::fs::symlink(&key, &link).unwrap();
        let walk = dir.join("sub").join("..").join("store").join("accounts.db");
        let dirs = sensitive_dirs(Some(&home), [store.clone()]);
        assert_eq!(dirs, vec![ssh.clone(), gpg.clone(), store.clone()]);
        let set = Dropped::default();
        set.refuse_under(dirs);
        let now = Instant::now();
        let noted = set.note("main", &[key.clone(), ring.clone(), db.clone(), link.clone(), walk, file.clone()], now);
        assert_eq!(noted, vec![file.to_str().unwrap().to_owned()], "only the file on the desktop");
        assert!(set.take("main", key.to_str().unwrap(), now).is_err());
        // Without the refusal the same key would have been noted.
        assert_eq!(Dropped::default().note("main", std::slice::from_ref(&key), now).len(), 1);
        assert!(sensitive_dirs(None, []).is_empty());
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
