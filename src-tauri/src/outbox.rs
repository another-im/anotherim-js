//! The bound on the files kept in `outbox/` (`src/files.rs`'s `file_keep`):
//! plain `std`, tested alone under `make test-shell` like `open.rs`.
//!
//! Every file sent from this device is copied into the outbox first, so the
//! backend uploads from a path and a failed upload can be retried from the
//! same bytes after a restart (`message retry_upload`). Nothing else ever
//! removed a copy, so the folder grew by every file ever sent. The user's
//! call (2026-10-01): keep the copies as the local copy of what was sent,
//! bounded by a size cap -- the oldest go first, and a copy whose upload
//! has not succeeded is never removed, since it is all a Retry has.
//!
//! Which copies are still wanted is the backend's to say (`message
//! pending_uploads`: the rows still `uploading` or `failed`, with their
//! paths); the page hands that list in as `keep`. A sent file whose copy is
//! gone is still whole on the server, and its row shows it from its url.
//!
//! A copy is on no such list for a moment after it is written: the page
//! keeps the file, makes its thumbnail, then hands the path to `send_file`,
//! and only then is there a row (an album waits for all its files). A trim
//! in that moment -- another upload finishing, the cap changed, another
//! window's run -- removed the copy just kept, and the send named a missing
//! file (the audit of 2026-10-26, finding 6). So a copy younger than
//! [`GRACE`] is never removed, whatever the cap; the page also names the
//! paths it holds in flight (ui/src/state/outbox.ts).

use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

/// How long a copy is left alone after it was written, list or none.
pub const GRACE: Duration = Duration::from_secs(10 * 60);

/// What one run of `trim` did and left.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct Trim {
    /// Files removed.
    pub removed: u64,
    /// Their bytes.
    pub freed: u64,
    /// The bytes still in the folder afterwards, kept-for-retry ones included.
    pub left: u64,
    /// The bytes of the files `keep` named, which stay whatever the cap.
    pub pending: u64,
}

/// One copy in the folder, as `trim` orders them.
struct Copy {
    path: PathBuf,
    size: u64,
    modified: SystemTime,
}

/// The regular files directly in `dir`, oldest first. A folder that is not
/// there holds nothing; anything that is not a plain file (a stray folder)
/// is left alone and not counted.
fn copies(dir: &Path) -> Result<Vec<Copy>, String> {
    let entries = match std::fs::read_dir(dir) {
        Ok(e) => e,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(e) => return Err(format!("{}: {e}", dir.display())),
    };
    let mut out = Vec::new();
    for entry in entries {
        let entry = entry.map_err(|e| format!("{}: {e}", dir.display()))?;
        let meta = match entry.metadata() {
            Ok(m) => m,
            Err(_) => continue,
        };
        if !meta.is_file() {
            continue;
        }
        out.push(Copy {
            path: entry.path(),
            size: meta.len(),
            modified: meta.modified().unwrap_or(SystemTime::UNIX_EPOCH),
        });
    }
    // Oldest first; two written in the same instant by name, so the order
    // is the same on every run.
    out.sort_by(|a, b| a.modified.cmp(&b.modified).then_with(|| a.path.cmp(&b.path)));
    Ok(out)
}

/// The bytes the folder holds.
pub fn usage(dir: &Path) -> Result<u64, String> {
    Ok(copies(dir)?.iter().map(|c| c.size).sum())
}

/// Bring the folder under `cap` bytes by removing its oldest files, never
/// one named in `keep` (a path as the backend has it on a row) and never one
/// written less than `grace` ago ([`GRACE`]: it may be on its way to a row).
/// Files `keep` names count toward the total but are never removed, so a
/// folder of nothing but pending uploads stays over the cap. A cap of 0
/// clears every copy that is not pending and not that young.
pub fn trim(dir: &Path, cap: u64, keep: &HashSet<PathBuf>, grace: Duration) -> Result<Trim, String> {
    let all = copies(dir)?;
    let young_since = SystemTime::now().checked_sub(grace).unwrap_or(SystemTime::UNIX_EPOCH);
    let mut report = Trim { left: all.iter().map(|c| c.size).sum(), ..Trim::default() };
    for c in &all {
        if keep.contains(&c.path) {
            report.pending += c.size;
        }
    }
    for c in &all {
        if report.left <= cap {
            break;
        }
        // A clock set back makes a copy look younger, never older: kept.
        if keep.contains(&c.path) || (!grace.is_zero() && c.modified > young_since) {
            continue;
        }
        match std::fs::remove_file(&c.path) {
            Ok(()) => {}
            // Taken away under us: not ours to count, and not in the way.
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(e) => return Err(format!("{}: {e}", c.path.display())),
        }
        report.removed += 1;
        report.freed += c.size;
        report.left -= c.size;
    }
    Ok(report)
}

/// `path` when it is a file another app shared, as the Android shell
/// copied it in (ShareInbox.kt: `<cache>/incoming/<share id>/<index>`):
/// directly in a share's folder directly under `incoming`, a plain file
/// and no link, its folder no link either. The only files `adopt` moves:
/// the page names them, and it is not to hand the backend the disk (the
/// shell audit of 2026-11-02, android-8).
pub fn adoptable(incoming: &Path, path: &Path) -> Result<PathBuf, String> {
    use std::path::Component;
    let refuse = || Err("not a shared file".to_string());
    if !path.is_absolute() || path.components().any(|c| !matches!(c, Component::RootDir | Component::Normal(_) | Component::Prefix(_))) {
        return refuse();
    }
    let Some(share) = path.parent() else { return refuse() };
    if share.parent() != Some(incoming) || path.file_name().is_none() {
        return refuse();
    }
    match (share.symlink_metadata(), path.symlink_metadata()) {
        (Ok(d), Ok(f)) if d.is_dir() && f.file_type().is_file() => Ok(path.to_path_buf()),
        _ => refuse(),
    }
}

/// Move `src` into the outbox at the first of `names` nothing occupies,
/// with no copy where the two are on one filesystem (they are: the app's
/// cache and its data); the path. The name is taken first (O_EXCL) and the
/// file renamed over it, so a file another send took meanwhile is never
/// replaced; across filesystems the bytes are copied in and `src` removed.
/// Stamped now, so the trim's grace ([`GRACE`]) counts from the send, not
/// from when it was shared.
pub fn adopt(src: &Path, names: impl IntoIterator<Item = PathBuf>) -> Result<PathBuf, String> {
    let mut claimed = None;
    for dst in names {
        match std::fs::OpenOptions::new().write(true).create_new(true).open(&dst) {
            Ok(_) => {
                claimed = Some(dst);
                break;
            }
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(format!("{}: {e}", dst.display())),
        }
    }
    let dst = claimed.ok_or_else(|| "no free name in the outbox".to_string())?;
    if std::fs::rename(src, &dst).is_err() {
        let copied = std::fs::File::open(src).and_then(|mut from| {
            let mut to = std::fs::File::options().write(true).truncate(true).open(&dst)?;
            std::io::copy(&mut from, &mut to)
        });
        if let Err(e) = copied {
            let _ = std::fs::remove_file(&dst);
            return Err(format!("{}: {e}", src.display()));
        }
        let _ = std::fs::remove_file(src);
    }
    if let Ok(f) = std::fs::File::options().write(true).open(&dst) {
        let _ = f.set_modified(SystemTime::now());
    }
    Ok(dst)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    #[test]
    fn copies_of_the_same_age_go_in_the_order_of_their_names() {
        let dir = outbox("same-age");
        let a = copy(&dir, "a.jpg", 10, 100);
        let b = copy(&dir, "b.jpg", 10, 100);
        let t = std::fs::metadata(&a).unwrap().modified().unwrap();
        std::fs::File::options().write(true).open(&b).unwrap().set_modified(t).unwrap();
        let r = trim(&dir, 10, &HashSet::new(), Duration::ZERO).unwrap();
        assert_eq!(r.removed, 1);
        assert!(!a.exists() && b.exists(), "the first by name went first");
    }

    #[test]
    fn a_folder_that_cannot_be_read_or_emptied_says_so() {
        let file = outbox("a-file");
        let _ = std::fs::remove_dir_all(&file);
        std::fs::write(&file, b"not a folder").unwrap();
        assert!(usage(&file).is_err(), "a file where the folder should be");
        let dir = outbox("read-only");
        copy(&dir, "old.jpg", 10, 100);
        std::fs::set_permissions(&dir, std::os::unix::fs::PermissionsExt::from_mode(0o555)).unwrap();
        // As root a read-only folder is not, and the copy goes.
        let as_root = std::fs::File::create(dir.join(".probe")).is_ok();
        let trimmed = trim(&dir, 0, &HashSet::new(), Duration::ZERO);
        assert!(if as_root { trimmed.is_ok() } else { trimmed.is_err_and(|e| e.contains("old.jpg")) });
        std::fs::set_permissions(&dir, std::os::unix::fs::PermissionsExt::from_mode(0o755)).unwrap();
        let _ = std::fs::remove_file(&file);
    }

    /// An outbox of the test's own, empty.
    fn outbox(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("anotherim-outbox-test-{}-{name}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    /// A copy of `size` bytes whose age is `age` seconds, by its mtime.
    fn copy(dir: &Path, name: &str, size: usize, age: u64) -> PathBuf {
        let path = dir.join(name);
        std::fs::write(&path, vec![b'x'; size]).unwrap();
        let when = SystemTime::now() - Duration::from_secs(age);
        std::fs::File::options().write(true).open(&path).unwrap().set_modified(when).unwrap();
        path
    }

    fn names(dir: &Path) -> Vec<String> {
        let mut v: Vec<String> =
            std::fs::read_dir(dir).unwrap().map(|e| e.unwrap().file_name().to_string_lossy().into_owned()).collect();
        v.sort();
        v
    }

    #[test]
    fn the_oldest_copies_go_first_until_the_folder_is_under_the_cap() {
        let dir = outbox("oldest");
        copy(&dir, "newest.jpg", 100, 10);
        copy(&dir, "oldest.jpg", 100, 300);
        copy(&dir, "middle.jpg", 100, 200);
        let r = trim(&dir, 250, &HashSet::new(), Duration::ZERO).unwrap();
        assert_eq!(r, Trim { removed: 1, freed: 100, left: 200, pending: 0 });
        assert_eq!(names(&dir), ["middle.jpg", "newest.jpg"]);
        let r = trim(&dir, 100, &HashSet::new(), Duration::ZERO).unwrap();
        assert_eq!(r, Trim { removed: 1, freed: 100, left: 100, pending: 0 });
        assert_eq!(names(&dir), ["newest.jpg"]);
    }

    #[test]
    fn a_folder_under_the_cap_is_left_as_it_is() {
        let dir = outbox("under");
        copy(&dir, "a.jpg", 100, 30);
        copy(&dir, "b.jpg", 100, 20);
        assert_eq!(usage(&dir).unwrap(), 200);
        let r = trim(&dir, 200, &HashSet::new(), Duration::ZERO).unwrap();
        assert_eq!(r, Trim { removed: 0, freed: 0, left: 200, pending: 0 });
        assert_eq!(names(&dir), ["a.jpg", "b.jpg"]);
    }

    #[test]
    fn a_copy_whose_upload_has_not_succeeded_is_never_removed() {
        let dir = outbox("pending");
        let failed = copy(&dir, "failed.pdf", 100, 400);
        copy(&dir, "sent-old.jpg", 100, 300);
        let uploading = copy(&dir, "uploading.mp4", 100, 200);
        copy(&dir, "sent-new.jpg", 100, 100);
        let keep: HashSet<PathBuf> = [failed.clone(), uploading.clone()].into_iter().collect();
        // Over the cap by two files: the two sent ones go, oldest first,
        // past the older pending ones.
        let r = trim(&dir, 200, &keep, Duration::ZERO).unwrap();
        assert_eq!(r, Trim { removed: 2, freed: 200, left: 200, pending: 200 });
        assert_eq!(names(&dir), ["failed.pdf", "uploading.mp4"]);
        // Nothing but pending files, still over a smaller cap: all stay.
        let r = trim(&dir, 50, &keep, Duration::ZERO).unwrap();
        assert_eq!(r, Trim { removed: 0, freed: 0, left: 200, pending: 200 });
        assert_eq!(names(&dir), ["failed.pdf", "uploading.mp4"]);
    }

    #[test]
    fn a_cap_of_zero_clears_every_copy_that_is_not_pending() {
        let dir = outbox("clear");
        let failed = copy(&dir, "failed.pdf", 10, 50);
        copy(&dir, "a.jpg", 10, 40);
        copy(&dir, "b.jpg", 10, 30);
        let keep: HashSet<PathBuf> = [failed].into_iter().collect();
        let r = trim(&dir, 0, &keep, Duration::ZERO).unwrap();
        assert_eq!(r, Trim { removed: 2, freed: 20, left: 10, pending: 10 });
        assert_eq!(names(&dir), ["failed.pdf"]);
    }

    #[test]
    fn only_plain_files_directly_in_the_folder_are_counted_or_removed() {
        let dir = outbox("plain");
        copy(&dir, "a.jpg", 100, 40);
        std::fs::create_dir_all(dir.join("sub")).unwrap();
        copy(&dir.join("sub"), "deeper.jpg", 100, 500);
        assert_eq!(usage(&dir).unwrap(), 100);
        let r = trim(&dir, 0, &HashSet::new(), Duration::ZERO).unwrap();
        assert_eq!(r, Trim { removed: 1, freed: 100, left: 0, pending: 0 });
        assert!(dir.join("sub").join("deeper.jpg").is_file());
    }

    #[test]
    fn a_copy_just_kept_for_sending_is_never_removed() {
        // The audit of 2026-10-26, finding 6: a 600 MB video kept while a
        // photo finishes; the photo's trim must not take the video's copy,
        // on no list yet, even though it alone puts the folder over the cap.
        let dir = outbox("young");
        let sent = copy(&dir, "photo.jpg", 100, 3600);
        let video = copy(&dir, "video.mp4", 600, 5);
        let r = trim(&dir, 128, &HashSet::new(), GRACE).unwrap();
        assert_eq!(r, Trim { removed: 1, freed: 100, left: 600, pending: 0 });
        assert!(!sent.exists() && video.exists());
        // "Clear sent-file copies now" leaves it too.
        assert_eq!(trim(&dir, 0, &HashSet::new(), GRACE).unwrap().removed, 0);
        // Once older than the grace, it is an ordinary copy again.
        let old = SystemTime::now() - GRACE - Duration::from_secs(1);
        std::fs::File::options().write(true).open(&video).unwrap().set_modified(old).unwrap();
        assert_eq!(trim(&dir, 0, &HashSet::new(), GRACE).unwrap().removed, 1);
        // A copy dated in the future (a clock set back) is young, not old.
        let future = copy(&dir, "later.jpg", 10, 0);
        std::fs::File::options().write(true).open(&future).unwrap().set_modified(SystemTime::now() + Duration::from_secs(3600)).unwrap();
        assert_eq!(trim(&dir, 0, &HashSet::new(), GRACE).unwrap().removed, 0);
    }

    #[test]
    fn a_folder_that_is_not_there_holds_nothing() {
        let dir = std::env::temp_dir().join(format!("anotherim-outbox-test-{}-missing", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        assert_eq!(usage(&dir).unwrap(), 0);
        assert_eq!(trim(&dir, 0, &HashSet::new(), Duration::ZERO).unwrap(), Trim::default());
    }

    #[test]
    fn only_a_shared_file_in_its_share_folder_is_adoptable() {
        let root = outbox("adoptable");
        let incoming = root.join("incoming");
        let share = incoming.join("1234-abcd");
        std::fs::create_dir_all(&share).unwrap();
        let file = share.join("0");
        std::fs::write(&file, b"video").unwrap();
        assert_eq!(adoptable(&incoming, &file).unwrap(), file);
        // Not directly in a share's folder, not there, a folder, relative, climbing out.
        std::fs::write(incoming.join("loose"), b"x").unwrap();
        assert!(adoptable(&incoming, &incoming.join("loose")).is_err());
        assert!(adoptable(&incoming, &share.join("1")).is_err());
        std::fs::create_dir_all(share.join("sub")).unwrap();
        assert!(adoptable(&incoming, &share.join("sub")).is_err());
        assert!(adoptable(&incoming, Path::new("incoming/1234-abcd/0")).is_err());
        assert!(adoptable(&incoming, &share.join("..").join("1234-abcd").join("0")).is_err());
        let secret = root.join("store.db");
        std::fs::write(&secret, b"keys").unwrap();
        assert!(adoptable(&incoming, &secret).is_err());
        assert!(adoptable(&incoming, Path::new("/etc/passwd")).is_err());
        #[cfg(unix)]
        {
            // A link, as a file or as the share's folder, names something else.
            std::os::unix::fs::symlink(&secret, share.join("2")).unwrap();
            assert!(adoptable(&incoming, &share.join("2")).is_err());
            std::os::unix::fs::symlink(&root, incoming.join("evil")).unwrap();
            assert!(adoptable(&incoming, &incoming.join("evil").join("store.db")).is_err());
        }
    }

    #[test]
    fn adopt_moves_the_file_under_a_free_name_and_stamps_it_now() {
        let root = outbox("adopt");
        let out = root.join("outbox");
        std::fs::create_dir_all(&out).unwrap();
        let src = root.join("0");
        std::fs::write(&src, b"bytes").unwrap();
        let old = SystemTime::now() - Duration::from_secs(3600);
        std::fs::File::options().write(true).open(&src).unwrap().set_modified(old).unwrap();
        std::fs::write(out.join("clip.mp4"), b"another send's").unwrap();
        let got = adopt(&src, [out.join("clip.mp4"), out.join("clip-2.mp4")]).unwrap();
        assert_eq!(got, out.join("clip-2.mp4"));
        assert!(!src.exists(), "moved, not copied");
        assert_eq!(std::fs::read(&got).unwrap(), b"bytes");
        assert_eq!(std::fs::read(out.join("clip.mp4")).unwrap(), b"another send's", "the taken name is left alone");
        assert!(std::fs::metadata(&got).unwrap().modified().unwrap() > old + Duration::from_secs(60));
        // Nothing to move: the claimed name is given back.
        assert!(adopt(&src, [out.join("gone.mp4")]).is_err());
        assert!(!out.join("gone.mp4").exists());
        assert!(adopt(&root.join("none"), Vec::<PathBuf>::new()).is_err());
    }
}
