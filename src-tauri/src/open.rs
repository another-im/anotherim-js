//! Opening a file the shell saved, for the page's "Open" on an attachment
//! (`files.rs` `file_open` is the command; this is its check and its opener,
//! with nothing of Tauri in it so `make test-shell` compiles this file alone,
//! as it does loopback.rs and args.rs).
//!
//! A webview gives the page no tab of its own: WebKitGTK answers
//! `window.open` with null unless the embedder handles the `create` signal,
//! and the shell does not. So the page saves the bytes where "Save…" puts
//! them and asks for that path to be opened with the platform's own opener
//! (`xdg-open`, `open`, `rundll32`), the same programs `sso.rs` uses for a
//! web address.
//!
//! The allow-list is one folder: a path is opened only when it names an
//! existing regular file **directly** in the downloads folder `file_save`
//! writes to. Not a subfolder, not a `..` that walks out, not a relative
//! name, and never an address -- `https://` and `http://` are `sso_open`'s
//! and stay there, so the two doors keep their separate, narrow checks.

use std::ffi::OsStr;
use std::path::{Component, Path, PathBuf};
use std::process::Command;

/// `path` as a file the shell may open: an absolute path whose parent is
/// `downloads` exactly, whose last component is a plain file name, and which
/// is a regular file on disk.
pub fn saved_file(path: &str, downloads: &Path) -> Result<PathBuf, String> {
    let p = Path::new(path);
    if !p.is_absolute() {
        return Err("not an absolute path".into());
    }
    // `Path::parent` of "…/downloads/.." is "…/downloads", so the last
    // component is checked on its own: it must be a name, not a walk.
    match p.components().next_back() {
        Some(Component::Normal(_)) => {}
        _ => return Err("not a file name".into()),
    }
    if p.parent() != Some(downloads) {
        return Err("not a file the shell saved".into());
    }
    let meta = std::fs::metadata(p).map_err(|e| format!("{}: {e}", p.display()))?;
    if !meta.is_file() {
        return Err("not a regular file".into());
    }
    Ok(p.to_path_buf())
}

/// Hand `file` to the platform's opener; the child is reaped on a thread
/// of its own, since `xdg-open` may wait for the application it started.
pub fn open_file(file: &Path) -> Result<(), String> {
    let mut child = opener(file.as_os_str()).spawn().map_err(|e| format!("could not open the file: {e}"))?;
    std::thread::spawn(move || {
        let _ = child.wait();
    });
    Ok(())
}

#[cfg(target_os = "macos")]
fn opener(target: &OsStr) -> Command {
    let mut c = Command::new("open");
    c.arg(target);
    c
}

#[cfg(target_os = "windows")]
fn opener(target: &OsStr) -> Command {
    let mut c = Command::new("rundll32");
    c.arg("url.dll,FileProtocolHandler").arg(target);
    c
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
fn opener(target: &OsStr) -> Command {
    let mut c = Command::new("xdg-open");
    c.arg(target);
    c
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A downloads folder of the test's own, with one saved file in it.
    fn downloads() -> (PathBuf, PathBuf) {
        let dir = std::env::temp_dir().join(format!("anotherim-open-test-{}", std::process::id()));
        std::fs::create_dir_all(dir.join("sub")).unwrap();
        let file = dir.join("notes.pdf");
        std::fs::write(&file, b"%PDF").unwrap();
        std::fs::write(dir.join("sub").join("deeper.pdf"), b"%PDF").unwrap();
        (dir, file)
    }

    #[test]
    fn a_file_the_shell_saved_is_openable() {
        let (dir, file) = downloads();
        assert_eq!(saved_file(file.to_str().unwrap(), &dir).unwrap(), file);
    }

    #[test]
    fn nothing_outside_the_downloads_folder_is() {
        let (dir, file) = downloads();
        // A sibling folder, a file one level down, the folder itself.
        let elsewhere = std::env::temp_dir().join("elsewhere.pdf");
        std::fs::write(&elsewhere, b"x").unwrap();
        assert!(saved_file(elsewhere.to_str().unwrap(), &dir).is_err());
        assert!(saved_file(dir.join("sub").join("deeper.pdf").to_str().unwrap(), &dir).is_err());
        assert!(saved_file(dir.to_str().unwrap(), &dir).is_err());
        // A walk that ends in the folder, or out of it.
        assert!(saved_file(dir.join("..").to_str().unwrap(), &dir).is_err());
        assert!(saved_file(dir.join("sub").join("..").join("notes.pdf").to_str().unwrap(), &dir).is_err());
        assert!(saved_file(dir.join("notes.pdf").join("..").to_str().unwrap(), &dir).is_err());
        // A relative name, an address, an empty string, a file that is not there.
        assert!(saved_file("notes.pdf", &dir).is_err());
        assert!(saved_file("https://example.org/notes.pdf", &dir).is_err());
        assert!(saved_file("file:///etc/passwd", &dir).is_err());
        assert!(saved_file("", &dir).is_err());
        assert!(saved_file(dir.join("gone.pdf").to_str().unwrap(), &dir).is_err());
        let _ = file;
    }

    #[test]
    fn the_opener_is_the_platforms_own_and_takes_the_path_as_one_argument() {
        let cmd = opener(OsStr::new("/tmp/a b&c.pdf"));
        let args: Vec<_> = cmd.get_args().collect();
        assert_eq!(args.last().unwrap(), &OsStr::new("/tmp/a b&c.pdf"));
        let program = cmd.get_program().to_string_lossy().into_owned();
        assert!(["xdg-open", "open", "rundll32"].contains(&program.as_str()), "{program}");
    }
}
