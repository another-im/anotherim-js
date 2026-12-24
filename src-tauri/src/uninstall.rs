//! `anotherim.exe --uninstall-data`: the messages and keys of this Windows
//! user deleted, which the uninstaller runs before the app's files go when
//! its box "Delete messages and keys too" is ticked, and nothing else runs
//! (src-tauri/windows/hooks.nsh; an update never does).
//!
//! What goes: the store (libtacky's folders of this product, every
//! profile's under them), the app's own settings, outbox, caches and
//! webview data, and the logs ([`FOLDERS`]); and in the Credential Manager
//! and Windows Hello the entries that open the stores in those folders
//! (uninstall_windows.rs). What stays: whatever the person saved elsewhere,
//! other clients' folders under `libtacky`, and a store in a directory
//! given by hand, with its keys.
//!
//! Never through a link: a folder that is a link or a junction itself, or
//! is reached through one of ours that is, is left and said ([`remove`]);
//! one inside a folder goes as the link it is, what it names untouched
//! (`std::fs::remove_dir_all`).
//!
//! Plain `std`, tested under `make test-shell`.

use std::path::{Path, PathBuf};

pub const FLAG: &str = "--uninstall-data";

/// Whether the command line (the program left out) is the flag and nothing
/// else: a link or a file handed to the app never is.
pub fn asked(args: &[String]) -> bool {
    args.len() == 1 && args[0] == FLAG
}

/// The app's folders, each under the variable that names its base.
pub const FOLDERS: [(&str, &[&str]); 5] = [
    ("APPDATA", &["libtacky", "another-im-js"]),
    ("LOCALAPPDATA", &["libtacky", "another-im-js"]),
    ("APPDATA", &["im.another.messenger"]),
    ("LOCALAPPDATA", &["im.another.messenger"]),
    // The logs alone: the folder above them is where the app is installed.
    ("LOCALAPPDATA", &["another.im", "logs"]),
];

/// The profiles that have a store: the names under `<APPDATA>\libtacky\another-im-js\profiles`.
pub fn profiles(var: impl Fn(&str) -> Option<String>) -> Vec<String> {
    let Some(base) = var("APPDATA").filter(|v| !v.is_empty()) else { return Vec::new() };
    let dir = PathBuf::from(base).join("libtacky").join("another-im-js").join("profiles");
    let Ok(entries) = std::fs::read_dir(dir) else { return Vec::new() };
    entries.flatten().filter_map(|e| e.file_name().into_string().ok()).collect()
}

/// `base/rel…` and all in it removed; one not there is fine. An error says
/// what is left.
fn remove(base: &Path, rel: &[&str]) -> Result<(), String> {
    let mut path = base.to_path_buf();
    for part in rel {
        path.push(part);
        match path.symlink_metadata() {
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(()),
            Err(e) => return Err(format!("{}: {e}", path.display())),
            Ok(m) if m.file_type().is_symlink() => return Err(format!("{}: a link", path.display())),
            Ok(_) => {}
        }
    }
    match std::fs::remove_dir_all(&path) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(format!("{}: {e}", path.display())),
        _ => Ok(()),
    }
}

/// Every one of [`FOLDERS`] removed; what is left, a line each. One held
/// open for a moment yet (the webview's processes end after the app's) is
/// tried again up to `tries` times, `wait` between.
pub fn run(var: impl Fn(&str) -> Option<String>, tries: u32, wait: std::time::Duration) -> Vec<String> {
    let mut left = Vec::new();
    for (name, rel) in FOLDERS {
        let Some(base) = var(name).filter(|v| !v.is_empty()).map(PathBuf::from).filter(|b| b.is_absolute()) else {
            left.push(format!("%{name}%"));
            continue;
        };
        let mut done = remove(&base, rel);
        for _ in 1..tries {
            if done.is_ok() {
                break;
            }
            std::thread::sleep(wait);
            done = remove(&base, rel);
        }
        if let Err(e) = done {
            left.push(e);
        }
    }
    // The folder libtacky's clients share goes only once it is empty.
    for name in ["APPDATA", "LOCALAPPDATA"] {
        if let Some(base) = var(name).filter(|v| !v.is_empty()) {
            let _ = std::fs::remove_dir(Path::new(&base).join("libtacky"));
        }
    }
    left
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    /// A user's two folders with every one of ours filled, and what must stay.
    fn user(tag: &str) -> PathBuf {
        let root = std::env::temp_dir().join(format!("anotherim-uninstall-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let put = |p: &str| {
            let p = root.join(p);
            std::fs::create_dir_all(p.parent().unwrap()).unwrap();
            std::fs::write(p, b"x").unwrap();
        };
        for ours in [
            "Roaming/libtacky/another-im-js/accounts.db",
            "Roaming/libtacky/another-im-js/profiles/work/accounts.db",
            "Local/libtacky/another-im-js/data/ann@x.aps",
            "Local/libtacky/another-im-js/cache/frames/1",
            "Roaming/im.another.messenger/outbox/photo.jpg",
            "Local/im.another.messenger/EBWebView/Default/x",
            "Local/another.im/logs/anotherim.log",
        ] {
            put(ours);
        }
        for other in ["Roaming/libtacky/another-qt/accounts.db", "Local/another.im/anotherim.exe", "Downloads/photo.jpg", "Roaming/im.another.messengers/x"] {
            put(other);
        }
        root
    }

    fn vars(root: &Path) -> impl Fn(&str) -> Option<String> {
        let root = root.to_path_buf();
        move |k| match k {
            "APPDATA" => Some(root.join("Roaming").to_string_lossy().into_owned()),
            "LOCALAPPDATA" => Some(root.join("Local").to_string_lossy().into_owned()),
            _ => None,
        }
    }

    #[test]
    fn only_the_flag_alone_asks_for_it() {
        let v = |a: &[&str]| a.iter().map(|s| s.to_string()).collect::<Vec<_>>();
        assert!(asked(&v(&[FLAG])));
        assert!(!asked(&v(&[])));
        assert!(!asked(&v(&["--url", FLAG])));
        assert!(!asked(&v(&[FLAG, "--profile", "x"])));
    }

    #[test]
    fn the_apps_folders_go_and_nothing_beside_them() {
        let root = user("all");
        assert_eq!(profiles(vars(&root)), ["work"]);
        assert_eq!(run(vars(&root), 1, Duration::ZERO), Vec::<String>::new());
        for gone in ["Roaming/libtacky/another-im-js", "Local/libtacky", "Roaming/im.another.messenger", "Local/im.another.messenger", "Local/another.im/logs"] {
            assert!(!root.join(gone).exists(), "{gone}");
        }
        for kept in ["Roaming/libtacky/another-qt/accounts.db", "Local/another.im/anotherim.exe", "Downloads/photo.jpg", "Roaming/im.another.messengers/x"] {
            assert!(root.join(kept).exists(), "{kept}");
        }
        assert_eq!(run(vars(&root), 1, Duration::ZERO), Vec::<String>::new(), "nothing there is nothing left");
        std::fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn with_no_folder_named_nothing_is_touched_and_it_is_said() {
        let root = user("none");
        assert_eq!(run(|_| None, 1, Duration::ZERO).len(), FOLDERS.len());
        assert_eq!(run(|_| Some("relative".into()), 1, Duration::ZERO).len(), FOLDERS.len());
        assert!(root.join("Roaming/libtacky/another-im-js/accounts.db").exists());
        std::fs::remove_dir_all(&root).unwrap();
    }

    /// A link to the folder `to`: on Windows a junction, which needs no right.
    fn link(to: &Path, at: PathBuf) {
        #[cfg(unix)]
        std::os::unix::fs::symlink(to, at).unwrap();
        #[cfg(windows)]
        {
            // cmd takes a slash for a switch.
            let cmd = |p: &Path| p.to_string_lossy().replace('/', "\\");
            assert!(std::process::Command::new("cmd").args(["/c", "mklink", "/J", &cmd(&at), &cmd(to)]).status().unwrap().success());
            assert!(at.symlink_metadata().unwrap().file_type().is_symlink());
        }
    }

    #[test]
    fn a_link_is_never_followed() {
        let root = user("links");
        let elsewhere = root.join("elsewhere");
        std::fs::create_dir_all(&elsewhere).unwrap();
        std::fs::write(elsewhere.join("mine.txt"), b"x").unwrap();
        // One inside a folder of ours goes as a link.
        link(&elsewhere, root.join("Local/im.another.messenger/junction"));
        // A folder of ours that is one, and one above a folder of ours, are left and said.
        std::fs::remove_dir_all(root.join("Roaming/im.another.messenger")).unwrap();
        link(&elsewhere, root.join("Roaming/im.another.messenger"));
        std::fs::rename(root.join("Local/libtacky"), root.join("moved")).unwrap();
        link(&root.join("moved"), root.join("Local/libtacky"));
        let left = run(vars(&root), 2, Duration::ZERO);
        assert_eq!(left.len(), 2, "{left:?}");
        assert!(left[0].contains("libtacky") && left[1].contains("im.another.messenger"), "{left:?}");
        assert!(elsewhere.join("mine.txt").exists());
        assert!(root.join("moved/another-im-js/data/ann@x.aps").exists());
        assert!(!root.join("Local/im.another.messenger").exists());
        std::fs::remove_dir_all(&root).unwrap();
    }
}
