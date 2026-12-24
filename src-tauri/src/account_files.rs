//! What a logged-out account leaves readable in the shell's own folders,
//! deleted (ui/src/state/account-files.ts, `files.rs account_files_forget`):
//! its notices' pictures, a folder of its own (notify_icon.rs), and of the
//! folders every account shares -- the outbox's copies of sent files, the
//! backend's downloads -- the files the page names, which knows whose they
//! are; every one of them once no account is left.
//!
//! Only a plain file directly in one of those two folders ever goes, never
//! through a link; whatever else is named is the person's own and is left
//! alone. Plain `std`, tested under `make test-shell`.

use std::io::ErrorKind;
use std::path::{Path, PathBuf};

fn gone(r: std::io::Result<()>) -> bool {
    r.is_ok() || r.is_err_and(|e| e.kind() == ErrorKind::NotFound)
}

/// Remove `paths` where they are files directly in one of `folders`; with
/// `all`, every file directly in them. Those that could not go (held open,
/// on Windows), for another try.
pub fn forget(folders: &[PathBuf], paths: &[String], all: bool) -> Vec<String> {
    let mut want: Vec<PathBuf> = paths.iter().map(PathBuf::from).filter(|p| p.is_absolute() && p.file_name().is_some() && folders.iter().any(|d| p.parent() == Some(d))).collect();
    if all {
        want.extend(folders.iter().filter_map(|d| std::fs::read_dir(d).ok()).flat_map(|d| d.flatten().map(|e| e.path())));
        want.sort();
        want.dedup();
    }
    want.into_iter()
        .filter(|p| p.symlink_metadata().is_ok_and(|m| m.is_file()) && !gone(std::fs::remove_file(p)))
        .map(|p| p.to_string_lossy().into_owned())
        .collect()
}

/// Remove the notices' pictures of the account whose folder is `own` under
/// `root`, and those that name no account (a call's, an older build's),
/// each made again by the next notice that needs it; with `all`, every
/// account's. Whether all went.
pub fn forget_pictures(root: &Path, own: &str, all: bool) -> bool {
    if root.symlink_metadata().is_ok_and(|m| !m.is_dir()) {
        return true;
    }
    if all {
        return gone(std::fs::remove_dir_all(root));
    }
    let mut ok = own.is_empty() || gone(std::fs::remove_dir_all(root.join(own)));
    for e in std::fs::read_dir(root).into_iter().flatten().flatten() {
        if e.file_type().is_ok_and(|t| t.is_file()) {
            ok &= gone(std::fs::remove_file(e.path()));
        }
    }
    ok
}

#[cfg(test)]
mod tests {
    use super::*;

    fn dir(tag: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("anotherim-account-files-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        for s in ["outbox/sub", "attachments", "Downloads"] {
            std::fs::create_dir_all(d.join(s)).unwrap();
        }
        d
    }

    fn put(p: PathBuf) -> String {
        std::fs::create_dir_all(p.parent().unwrap()).unwrap();
        std::fs::write(&p, b"x").unwrap();
        p.to_string_lossy().into_owned()
    }

    #[test]
    fn the_files_named_go_and_no_other_nor_one_elsewhere() {
        let d = dir("named");
        let folders = [d.join("outbox"), d.join("attachments")];
        let mine = put(d.join("outbox/photo.jpg"));
        let got = put(d.join("attachments/ab12.pdf"));
        let theirs = put(d.join("attachments/cd34.pdf"));
        let saved = put(d.join("Downloads/photo.jpg"));
        let deeper = put(d.join("outbox/sub/x"));
        let around = d.join("outbox/../Downloads/photo.jpg").to_string_lossy().into_owned();
        let missing = d.join("outbox/gone.jpg").to_string_lossy().into_owned();
        assert_eq!(forget(&folders, &[mine.clone(), got.clone(), saved.clone(), deeper.clone(), around, missing, "photo.jpg".into()], false), Vec::<String>::new());
        assert!(!Path::new(&mine).exists() && !Path::new(&got).exists());
        for kept in [theirs, saved, deeper] {
            assert!(Path::new(&kept).exists(), "{kept}");
        }
        std::fs::remove_dir_all(&d).unwrap();
    }

    #[test]
    fn with_no_account_left_all_in_the_two_folders_goes() {
        let d = dir("all");
        let folders = [d.join("outbox"), d.join("attachments"), d.join("never-made")];
        put(d.join("outbox/a"));
        put(d.join("attachments/b"));
        let saved = put(d.join("Downloads/c"));
        assert_eq!(forget(&folders, &[], true), Vec::<String>::new());
        assert!(!d.join("outbox/a").exists() && !d.join("attachments/b").exists());
        assert!(Path::new(&saved).exists());
        std::fs::remove_dir_all(&d).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn a_link_is_left_and_one_that_cannot_go_is_said() {
        use std::os::unix::fs::{PermissionsExt, symlink};
        let d = dir("links");
        let folders = [d.join("outbox")];
        let saved = put(d.join("Downloads/c"));
        let link = d.join("outbox/link");
        symlink(&saved, &link).unwrap();
        assert_eq!(forget(&folders, &[link.to_string_lossy().into_owned()], true), Vec::<String>::new());
        assert!(Path::new(&saved).exists() && link.symlink_metadata().is_ok());
        let held = put(d.join("outbox/held"));
        std::fs::set_permissions(&folders[0], std::fs::Permissions::from_mode(0o555)).unwrap();
        // As root a read-only folder is not one.
        if std::fs::File::create(folders[0].join(".probe")).is_err() {
            assert_eq!(forget(&folders, &[held.clone()], false), [held]);
        }
        std::fs::set_permissions(&folders[0], std::fs::Permissions::from_mode(0o755)).unwrap();
        std::fs::remove_dir_all(&d).unwrap();
    }

    #[test]
    fn an_accounts_pictures_go_with_those_of_nobody_and_anothers_stay() {
        let d = dir("pictures");
        let root = d.join("notify-icons");
        put(root.join("aa/1.png"));
        let theirs = put(root.join("bb/1.png"));
        put(root.join("call.png"));
        assert!(forget_pictures(&root, "aa", false));
        assert!(!root.join("aa").exists() && !root.join("call.png").exists());
        assert!(Path::new(&theirs).exists());
        assert!(forget_pictures(&root, "", true) && !root.exists());
        assert!(forget_pictures(&root, "aa", false), "nothing there is nothing left");
        std::fs::remove_dir_all(&d).unwrap();
    }
}
