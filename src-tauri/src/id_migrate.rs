//! The move from the app's old ID to its new one, on the desktop.
//!
//! Up to 0.4.5 the app was `im.another.desktop`; it is `im.another.messenger`
//! now, on every platform (the ID Android's Firebase project is registered
//! for). Tauri names the app's own directories after the ID, so without a
//! move a desktop install would start empty: the window's size, the tray and
//! background settings, the UnifiedPush keys, the outbox of unsent files and
//! the webview's storage are all under the old name. In the Flatpak the
//! whole sandbox's home is (`~/.var/app/<id>`), the message store with it,
//! since libtacky keeps that under the XDG directories the sandbox gets.
//! (Outside the Flatpak the store is `libtacky/another-im-js`, which names
//! no app ID, and stays where it is.)
//!
//! So the first start under the new ID, before Tauri makes a window or
//! libtacky opens the store (`app::run`), moves each old directory to its
//! new name: a rename where both are on one file system, else a copy and
//! then the old one removed. A move is made only into nothing or an empty
//! directory: where the new name already holds something, the new one is
//! kept and the old left alone, so running an old build after a new one
//! never has its files taken twice. Android has no move: there the new ID
//! is a new app beside the old one.
//!
//! Plain `std`, tested under `make test-shell`.

use std::path::{Path, PathBuf};

pub const OLD_ID: &str = "im.another.desktop";
pub const NEW_ID: &str = "im.another.messenger";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Os {
    Linux,
    Windows,
    MacOs,
}

/// One directory or file to move.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Move {
    pub from: PathBuf,
    pub to: PathBuf,
    /// A small text file whose text names the old ID (the autostart entry's
    /// `Icon=`): written again with the new one rather than renamed.
    pub rewrite: bool,
}

fn mv(from: PathBuf, to: PathBuf) -> Move {
    Move { from, to, rewrite: false }
}

/// What moves on `os`, from the environment `env` reads. `list` names the
/// entries of a directory (none when it is not there): the old Flatpak
/// sandbox is moved entry by entry, since its directories are the XDG ones
/// themselves and the new sandbox's exist already.
pub fn moves(os: Os, env: &dyn Fn(&str) -> Option<String>, list: &dyn Fn(&Path) -> Vec<String>) -> Vec<Move> {
    let var = |k: &str| env(k).filter(|v| !v.is_empty()).map(PathBuf::from);
    let mut out = Vec::new();
    match os {
        Os::Linux => {
            let Some(home) = var("HOME") else { return out };
            let data = var("XDG_DATA_HOME").unwrap_or_else(|| home.join(".local/share"));
            let config = var("XDG_CONFIG_HOME").unwrap_or_else(|| home.join(".config"));
            let cache = var("XDG_CACHE_HOME").unwrap_or_else(|| home.join(".cache"));
            if var("FLATPAK_ID").is_some() {
                // The old sandbox (the manifest's --filesystem for it), every
                // entry into the same place in this one; the ID in a name
                // follows, so data/im.another.desktop lands as
                // data/im.another.messenger.
                let old = home.join(".var/app").join(OLD_ID);
                for (kind, base) in [("data", &data), ("config", &config), ("cache", &cache)] {
                    for name in list(&old.join(kind)) {
                        out.push(mv(old.join(kind).join(&name), base.join(name.replace(OLD_ID, NEW_ID))));
                    }
                }
            }
            for base in [&data, &config, &cache] {
                out.push(mv(base.join(OLD_ID), base.join(NEW_ID)));
            }
            // The autostart entry (background.rs), outside a Flatpak, which offers none.
            if var("FLATPAK_ID").is_none() {
                let dir = config.join("autostart");
                out.push(Move { from: dir.join(format!("{OLD_ID}.desktop")), to: dir.join(format!("{NEW_ID}.desktop")), rewrite: true });
            }
        }
        Os::Windows => {
            for k in ["APPDATA", "LOCALAPPDATA"] {
                if let Some(base) = var(k) {
                    out.push(mv(base.join(OLD_ID), base.join(NEW_ID)));
                }
            }
        }
        Os::MacOs => {
            if let Some(home) = var("HOME") {
                // Tauri's data and config, its cache, and WKWebView's storage.
                for dir in ["Library/Application Support", "Library/Caches", "Library/WebKit"] {
                    let base = home.join(dir);
                    out.push(mv(base.join(OLD_ID), base.join(NEW_ID)));
                }
            }
        }
    }
    out
}

/// Make one move; whether it was made, or why it failed (the old one is
/// then where it was).
pub fn apply(m: &Move) -> Result<bool, String> {
    let Ok(from_meta) = std::fs::symlink_metadata(&m.from) else { return Ok(false) };
    if let Ok(meta) = std::fs::symlink_metadata(&m.to) {
        // Only an empty directory gives way; anything else is the new ID's own.
        let empty = meta.is_dir() && std::fs::read_dir(&m.to).map(|mut d| d.next().is_none()).unwrap_or(false);
        if !empty || !from_meta.is_dir() {
            return Ok(false);
        }
        std::fs::remove_dir(&m.to).map_err(|e| format!("{}: {e}", m.to.display()))?;
    }
    if let Some(parent) = m.to.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("{}: {e}", parent.display()))?;
    }
    if m.rewrite {
        let text = std::fs::read_to_string(&m.from).map_err(|e| format!("{}: {e}", m.from.display()))?;
        std::fs::write(&m.to, text.replace(OLD_ID, NEW_ID)).map_err(|e| format!("{}: {e}", m.to.display()))?;
        let _ = std::fs::remove_file(&m.from);
        return Ok(true);
    }
    if std::fs::rename(&m.from, &m.to).is_ok() {
        return Ok(true);
    }
    // Another file system (the old sandbox mounted from elsewhere, a home
    // split across disks): a copy, and the old one only once it is whole.
    // Made beside its place and renamed there: a copy cut by a kill is never
    // taken for the new ID's own.
    let mut part = m.to.clone().into_os_string();
    part.push(".part");
    let part = PathBuf::from(part);
    let clear = || if part.is_dir() { std::fs::remove_dir_all(&part) } else { std::fs::remove_file(&part) };
    let _ = clear();
    if let Err(e) = copy(&m.from, &part).and_then(|()| std::fs::rename(&part, &m.to)) {
        let _ = clear();
        return Err(format!("{} -> {}: {e}", m.from.display(), m.to.display()));
    }
    let _ = if from_meta.is_dir() { std::fs::remove_dir_all(&m.from) } else { std::fs::remove_file(&m.from) };
    Ok(true)
}

fn copy(from: &Path, to: &Path) -> std::io::Result<()> {
    let meta = std::fs::symlink_metadata(from)?;
    if meta.file_type().is_symlink() {
        #[cfg(unix)]
        return std::os::unix::fs::symlink(std::fs::read_link(from)?, to);
        #[cfg(not(unix))]
        return std::fs::copy(from, to).map(|_| ());
    }
    if meta.is_dir() {
        std::fs::create_dir(to)?;
        std::fs::set_permissions(to, meta.permissions())?;
        for entry in std::fs::read_dir(from)? {
            let entry = entry?;
            copy(&entry.path(), &to.join(entry.file_name()))?;
        }
        return Ok(());
    }
    std::fs::copy(from, to).map(|_| ())
}

/// Every move for this machine, at start; what was moved or failed, for stderr.
pub fn at_start() -> Vec<String> {
    let os = if cfg!(windows) {
        Os::Windows
    } else if cfg!(target_os = "macos") {
        Os::MacOs
    } else {
        Os::Linux
    };
    let list = |dir: &Path| -> Vec<String> {
        std::fs::read_dir(dir)
            .map(|d| d.filter_map(|e| e.ok()).map(|e| e.file_name().to_string_lossy().into_owned()).collect())
            .unwrap_or_default()
    };
    let mut said = Vec::new();
    for m in moves(os, &|k| std::env::var(k).ok(), &list) {
        match apply(&m) {
            Ok(true) => said.push(format!("moved {} to {}", m.from.display(), m.to.display())),
            Ok(false) => {}
            Err(e) => said.push(format!("could not move {e}")),
        }
    }
    said
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;

    /// Onto another file system, over what a copy cut by a kill left.
    #[cfg(target_os = "linux")]
    #[test]
    fn a_copy_to_another_disk_is_whole_or_not_there() {
        use std::os::unix::fs::MetadataExt;
        let shm = Path::new("/dev/shm");
        let from = std::env::temp_dir().join(format!("id-migrate-{}", std::process::id()));
        let to = shm.join(format!("id-migrate-to-{}", std::process::id()));
        let part = shm.join(format!("id-migrate-to-{}.part", std::process::id()));
        std::fs::create_dir_all(from.join("data")).unwrap();
        std::fs::write(from.join("data/store.db"), b"whole").unwrap();
        if std::fs::metadata(shm).map(|m| m.dev()).ok() != std::fs::metadata(&from).map(|m| m.dev()).ok() && std::fs::create_dir(&part).is_ok() {
            std::fs::write(part.join("half"), b"ha").unwrap();
            assert_eq!(apply(&Move { from: from.clone(), to: to.clone(), rewrite: false }), Ok(true));
            assert_eq!(std::fs::read(to.join("data/store.db")).unwrap(), b"whole");
            assert!(!part.exists() && !from.exists() && !to.join("half").exists());
            std::fs::remove_dir_all(&to).unwrap();
        }
        let _ = std::fs::remove_dir_all(&from);
    }

    #[test]
    fn a_rewrite_of_a_folder_or_a_target_that_cannot_give_way_fails_and_leaves_the_old_one() {
        let dir = scratch("fail");
        // An autostart "entry" that is a folder: it cannot be read as text.
        let from = dir.join("entry.desktop");
        std::fs::create_dir_all(&from).unwrap();
        let e = apply(&Move { from: from.clone(), to: dir.join("new.desktop"), rewrite: true }).unwrap_err();
        assert!(e.contains("entry.desktop"), "{e}");
        assert!(from.exists());
        // An empty folder in the way, in a folder that cannot be written: it
        // cannot be removed, and the move is refused (as root it can).
        let from = dir.join("old");
        std::fs::create_dir_all(&from).unwrap();
        let locked = dir.join("locked");
        std::fs::create_dir_all(locked.join("new")).unwrap();
        std::fs::set_permissions(&locked, std::os::unix::fs::PermissionsExt::from_mode(0o555)).unwrap();
        let moved = apply(&Move { from: from.clone(), to: locked.join("new"), rewrite: false });
        let as_root = std::fs::File::create(locked.join(".probe")).is_ok();
        assert!(if as_root { moved.is_ok() } else { moved.is_err_and(|e| e.contains("new")) && from.exists() });
        std::fs::set_permissions(&locked, std::os::unix::fs::PermissionsExt::from_mode(0o755)).unwrap();
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn nothing_to_move_without_a_home_and_nothing_from_an_empty_old_sandbox() {
        assert!(moves(Os::Linux, &env(&[]), &none).is_empty());
        // In the Flatpak with nothing in the old sandbox: the three
        // directories alone, and no autostart entry (the Flatpak has none).
        let ms = moves(Os::Linux, &env(&[("HOME", "/home/ann"), ("FLATPAK_ID", "im.another.messenger")]), &none);
        assert_eq!(ms.len(), 3);
        assert!(ms.iter().all(|m| !m.rewrite));
    }

    /// A scratch directory on another file system than the temporary
    /// directory's, where there is one (/dev/shm, a tmpfs), so a rename
    /// between the two fails and the move copies.
    fn elsewhere(tag: &str) -> Option<PathBuf> {
        use std::os::unix::fs::MetadataExt;
        let shm = Path::new("/dev/shm");
        let dev = |p: &Path| std::fs::metadata(p).ok().map(|m| m.dev());
        (dev(shm).is_some() && dev(shm) != dev(&std::env::temp_dir())).then_some(())?;
        let dir = shm.join(format!("anotherim-idmove-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).ok()?;
        Some(dir)
    }

    #[test]
    fn a_move_across_file_systems_copies_the_tree_and_removes_the_old_one_once_whole() {
        // No second file system here: the copy is not tried.
        let Some(far) = elsewhere("copy") else { return };
        let near = scratch("copy-to");
        let from = far.join(OLD_ID);
        std::fs::create_dir_all(from.join("sub")).unwrap();
        std::fs::write(from.join("sub").join("store.db"), b"rows").unwrap();
        std::os::unix::fs::symlink("sub/store.db", from.join("link")).unwrap();
        let to = near.join(NEW_ID);
        assert_eq!(apply(&Move { from: from.clone(), to: to.clone(), rewrite: false }), Ok(true));
        assert_eq!(std::fs::read(to.join("sub").join("store.db")).unwrap(), b"rows");
        assert_eq!(std::fs::read_link(to.join("link")).unwrap(), Path::new("sub/store.db"));
        assert!(!from.exists());
        // A file that cannot be read: the copy is undone and the old one stays.
        let from = far.join("locked");
        std::fs::create_dir_all(&from).unwrap();
        std::fs::write(from.join("secret"), b"x").unwrap();
        std::fs::set_permissions(from.join("secret"), std::os::unix::fs::PermissionsExt::from_mode(0o000)).unwrap();
        let to = near.join("locked-to");
        // As root an unreadable file is not, and the copy goes through.
        let as_root = std::fs::read(from.join("secret")).is_ok();
        let moved = apply(&Move { from: from.clone(), to: to.clone(), rewrite: false });
        assert_eq!(moved.is_ok(), as_root, "{moved:?}");
        assert!(moved.as_ref().is_ok_and(|m| *m) || moved.is_err_and(|e| e.contains("locked") && from.join("secret").exists() && !to.exists()));
        std::fs::set_permissions(from.join("secret"), std::os::unix::fs::PermissionsExt::from_mode(0o600)).unwrap();
        let _ = std::fs::remove_dir_all(&far);
        let _ = std::fs::remove_dir_all(&near);
    }

    fn env(pairs: &[(&str, &str)]) -> impl Fn(&str) -> Option<String> {
        let map: HashMap<String, String> = pairs.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect();
        move |k| map.get(k).cloned()
    }

    fn none(_: &Path) -> Vec<String> {
        Vec::new()
    }

    fn scratch(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("anotherim-idmove-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn pairs(ms: &[Move]) -> Vec<(String, String)> {
        ms.iter().map(|m| (m.from.to_string_lossy().into_owned(), m.to.to_string_lossy().into_owned())).collect()
    }

    #[test]
    fn linux_moves_the_three_xdg_directories_and_the_autostart_entry() {
        let ms = moves(Os::Linux, &env(&[("HOME", "/home/ann")]), &none);
        assert_eq!(
            pairs(&ms),
            vec![
                ("/home/ann/.local/share/im.another.desktop".into(), "/home/ann/.local/share/im.another.messenger".into()),
                ("/home/ann/.config/im.another.desktop".into(), "/home/ann/.config/im.another.messenger".into()),
                ("/home/ann/.cache/im.another.desktop".into(), "/home/ann/.cache/im.another.messenger".into()),
                ("/home/ann/.config/autostart/im.another.desktop.desktop".into(), "/home/ann/.config/autostart/im.another.messenger.desktop".into()),
            ]
        );
        assert!(ms[3].rewrite && !ms[0].rewrite);
        let xdg = moves(Os::Linux, &env(&[("HOME", "/h"), ("XDG_DATA_HOME", "/d"), ("XDG_CONFIG_HOME", "/c"), ("XDG_CACHE_HOME", "")]), &none);
        assert_eq!(xdg[0].from, PathBuf::from("/d/im.another.desktop"));
        assert_eq!(xdg[1].to, PathBuf::from("/c/im.another.messenger"));
        assert_eq!(xdg[2].from, PathBuf::from("/h/.cache/im.another.desktop"));
        assert!(moves(Os::Linux, &env(&[]), &none).is_empty());
    }

    #[test]
    fn a_flatpak_takes_the_old_sandbox_entry_by_entry() {
        let e = env(&[
            ("HOME", "/home/ann"),
            ("FLATPAK_ID", "im.another.messenger"),
            ("XDG_DATA_HOME", "/home/ann/.var/app/im.another.messenger/data"),
            ("XDG_CONFIG_HOME", "/home/ann/.var/app/im.another.messenger/config"),
            ("XDG_CACHE_HOME", "/home/ann/.var/app/im.another.messenger/cache"),
        ]);
        let list = |dir: &Path| -> Vec<String> {
            match dir.to_str().unwrap() {
                "/home/ann/.var/app/im.another.desktop/config" => vec!["libtacky".into(), "im.another.desktop".into()],
                "/home/ann/.var/app/im.another.desktop/data" => vec!["im.another.desktop".into()],
                _ => vec![],
            }
        };
        let ms = moves(Os::Linux, &e, &list);
        let old = "/home/ann/.var/app/im.another.desktop";
        let new = "/home/ann/.var/app/im.another.messenger";
        assert_eq!(
            pairs(&ms)[..3].to_vec(),
            vec![
                (format!("{old}/data/im.another.desktop"), format!("{new}/data/im.another.messenger")),
                (format!("{old}/config/libtacky"), format!("{new}/config/libtacky")),
                (format!("{old}/config/im.another.desktop"), format!("{new}/config/im.another.messenger")),
            ]
        );
        // Then the sandbox's own old-named directories, and no autostart entry.
        assert_eq!(ms.len(), 6);
        assert_eq!(ms[3].from, PathBuf::from(format!("{new}/data/im.another.desktop")));
        assert!(ms.iter().all(|m| !m.rewrite));
    }

    #[test]
    fn windows_and_macos_move_their_app_directories() {
        let w = moves(Os::Windows, &env(&[("APPDATA", r"C:\Users\ann\AppData\Roaming"), ("LOCALAPPDATA", r"C:\Users\ann\AppData\Local")]), &none);
        assert_eq!(w.len(), 2);
        assert!(w[0].from.ends_with(OLD_ID) && w[0].to.ends_with(NEW_ID));
        assert!(w[1].from.starts_with(r"C:\Users\ann\AppData\Local"));
        let m = moves(Os::MacOs, &env(&[("HOME", "/Users/ann")]), &none);
        assert_eq!(
            m.iter().map(|m| m.to.clone()).collect::<Vec<_>>(),
            vec![
                PathBuf::from("/Users/ann/Library/Application Support/im.another.messenger"),
                PathBuf::from("/Users/ann/Library/Caches/im.another.messenger"),
                PathBuf::from("/Users/ann/Library/WebKit/im.another.messenger"),
            ]
        );
    }

    #[test]
    fn a_directory_moves_whole_into_nothing_or_an_empty_one() {
        let root = scratch("move");
        let (old, new) = (root.join("old"), root.join("deep/new"));
        std::fs::create_dir_all(old.join("sub")).unwrap();
        std::fs::write(old.join("sub/window.json"), "{}").unwrap();
        assert_eq!(apply(&mv(old.clone(), new.clone())), Ok(true));
        assert!(!old.exists());
        assert_eq!(std::fs::read_to_string(new.join("sub/window.json")).unwrap(), "{}");
        // Into an empty directory (a new build that ran once and wrote nothing).
        let (old2, new2) = (root.join("old2"), root.join("new2"));
        std::fs::create_dir_all(&old2).unwrap();
        std::fs::write(old2.join("a"), "1").unwrap();
        std::fs::create_dir_all(&new2).unwrap();
        assert_eq!(apply(&mv(old2.clone(), new2.clone())), Ok(true));
        assert_eq!(std::fs::read_to_string(new2.join("a")).unwrap(), "1");
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn nothing_moves_over_what_the_new_id_has_or_from_nothing() {
        let root = scratch("keep");
        let (old, new) = (root.join("old"), root.join("new"));
        std::fs::create_dir_all(&old).unwrap();
        std::fs::write(old.join("a"), "old").unwrap();
        std::fs::create_dir_all(&new).unwrap();
        std::fs::write(new.join("a"), "new").unwrap();
        assert_eq!(apply(&mv(old.clone(), new.clone())), Ok(false));
        assert_eq!(std::fs::read_to_string(old.join("a")).unwrap(), "old");
        assert_eq!(std::fs::read_to_string(new.join("a")).unwrap(), "new");
        assert_eq!(apply(&mv(root.join("absent"), root.join("other"))), Ok(false));
        assert!(!root.join("other").exists());
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn the_autostart_entry_is_written_again_under_the_new_id() {
        let root = scratch("autostart");
        let from = root.join("im.another.desktop.desktop");
        let to = root.join("im.another.messenger.desktop");
        std::fs::write(&from, "[Desktop Entry]\nExec=/a.AppImage --background\nIcon=im.another.desktop\n").unwrap();
        assert_eq!(apply(&Move { from: from.clone(), to: to.clone(), rewrite: true }), Ok(true));
        assert!(!from.exists());
        assert_eq!(std::fs::read_to_string(&to).unwrap(), "[Desktop Entry]\nExec=/a.AppImage --background\nIcon=im.another.messenger\n");
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn a_copy_keeps_files_links_and_modes() {
        let root = scratch("copy");
        let from = root.join("from");
        std::fs::create_dir_all(from.join("d")).unwrap();
        std::fs::write(from.join("d/f"), "x").unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(from.join("d"), std::fs::Permissions::from_mode(0o700)).unwrap();
            std::os::unix::fs::symlink("d/f", from.join("l")).unwrap();
        }
        copy(&from, &root.join("to")).unwrap();
        assert_eq!(std::fs::read_to_string(root.join("to/d/f")).unwrap(), "x");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(std::fs::metadata(root.join("to/d")).unwrap().permissions().mode() & 0o777, 0o700);
            assert_eq!(std::fs::read_link(root.join("to/l")).unwrap(), PathBuf::from("d/f"));
        }
        let _ = std::fs::remove_dir_all(&root);
    }
}
