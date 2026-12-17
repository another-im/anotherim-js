//! Opening a file the shell saved, for the page's "Open" on an attachment
//! (`files.rs` `file_open` is the command; this is its check and its opener,
//! with nothing of Tauri in it so `make test-shell` compiles this file alone,
//! as it does loopback.rs and args.rs).
//!
//! A webview gives the page no tab of its own: WebKitGTK answers
//! `window.open` with null unless the embedder handles the `create` signal,
//! and the shell does not. So the page saves the bytes into the downloads
//! folder without asking (`file_save` with `x-quiet`) and asks for that path
//! to be opened with the platform's own opener (`opener.rs`: Windows'
//! ShellExecuteExW there), the one `sso.rs` uses for a web address.
//!
//! The allow-list is two things, and nothing else. A path is opened only
//! when it names an existing regular file **directly** in the downloads
//! folder `file_save` writes to without asking -- not a subfolder, not a
//! `..` that walks out, not a relative name -- or when it resolves
//! (`canonicalize`: symbolic links followed, `..` gone) to exactly one of
//! the files this shell process wrote itself (`Saved`), which is where a
//! "Save…" lands: the platform's save dialog lets the reader put the file
//! anywhere, and "Open" on it afterwards must still find it. That set is
//! filled by `file_save` alone, from the path it has just written, and is
//! gone with the process; the page can name a path but cannot add one. And
//! never an address -- `https://` and `http://` are `sso_open`'s and stay
//! there, so the two doors keep their separate, narrow checks.
//!
//! And one list of kinds: the bytes are a remote
//! sender's, and the platform's opener runs what it is given -- an `.hta`,
//! `.bat` or `.js` on Windows, a `.command` or `.app` on macOS, a
//! `.desktop` file's `Exec=` on Linux. So "Open" takes any kind of file but
//! the ones that run (`NEVER_OPENED`: programs, scripts, installers,
//! shortcuts, Office files that carry macros, web pages and SVG, judged by
//! the last extension, so `invoice.pdf.hta` is an `.hta`; for a saved file
//! judged on the name asked for and on the name it resolves to, so a link
//! called `.pdf` to a saved `.hta` is still an `.hta`), and none without an
//! extension, whose kind the opener would guess; such a file stays
//! saved and the page says where. The rest goes to the app the system has
//! for it: the page asks the reader to open or to save a file it cannot
//! show. Every file `file_save` writes is also
//! marked as downloaded where the platform has a mark (`mark_downloaded`:
//! `com.apple.quarantine` on macOS, the `Zone.Identifier` stream on
//! Windows), so Gatekeeper and SmartScreen treat a file opened later from
//! the file manager as the download it is.

use std::collections::HashSet;
use std::path::{Component, Path, PathBuf};
use std::sync::Mutex;

/// The error `saved_file` gives for a file of a kind "Open" does not take;
/// the page tells it from the others by this prefix and says the file was
/// saved rather than that it could not be opened.
pub const NOT_OPENED: &str = "not opened";

/// The extensions "Open" never hands to the opener, in lower case: what
/// the platform would run rather than show. Windows' programs, scripts,
/// installers, shortcuts and help files; macOS' applications, installers
/// and scripts; Linux's launchers, scripts and packages; archives of
/// Java and Python; the Office formats that carry macros, or reach out
/// (with the old binary formats, RTF, Office XML, web queries and
/// OneNote); certificates, which install as trusted; web pages, web
/// archives and SVG, which run script in a
/// browser tab; disk images, which mount and may autorun; scripts of the
/// interpreters a user may have installed (Tcl, Lua, AutoHotkey, AutoIt)
/// and Windows provisioning packages.
const NEVER_OPENED: &[&str] = &[
    // Windows
    "exe", "com", "scr", "pif", "msi", "msp", "mst", "msix", "msixbundle", "appx", "appxbundle", "appinstaller",
    "application", "bat", "cmd", "hta", "js", "jse", "vb", "vbs", "vbe", "wsf", "wsh", "wsc", "ws", "ps1", "ps1xml",
    "ps2", "psc1", "psd1", "psm1", "msh", "msh1", "msh2", "mshxml", "lnk", "url", "scf", "reg", "inf", "cpl", "msc",
    "gadget", "hlp", "chm", "sct", "shb", "shs", "xbap", "website", "settingcontent-ms", "library-ms", "search-ms",
    "diagcab", "mde", "mda", "mdb", "accde", "ade", "adp", "ins", "isp", "its", "iso", "img", "vhd", "vhdx",
    // ClickOnce, update and cabinet installers, Office add-ins, remote
    // desktop files, Windows Sandbox, themes and search connectors that
    // reach a network share
    "appref-ms", "msu", "cab", "vsto", "rdp", "wsb", "theme", "themepack", "deskthemepack", "searchconnector-ms",
    // Certificates (opening one offers to install it as trusted), Access
    // shortcuts and runtime databases, printer exports (installed drivers),
    // Visual Studio macros, Exchange shortcuts, Outlook profiles, and the
    // network-location shortcuts Explorer follows
    "cer", "crt", "der", "p7b", "p7c", "pfx", "p12", "accdr", "mam", "maq", "mas", "mat", "maw", "printerexport",
    "vsmacros", "xnk", "prf", "afploc", "ftploc", "smbloc",
    // Libraries and drivers: opened they do nothing, but one saved beside
    // an installer in the downloads folder is loaded by it (side-loading),
    // so a quiet save puts them aside (`quiet_dir`)
    "dll", "ocx", "sys", "drv", "dylib",
    // Office with macros, and the old binary formats
    "doc", "dot", "docm", "dotm", "xls", "xlt", "xlsm", "xltm", "xlsb", "xlam", "xll", "ppt", "pot", "pptm", "potm",
    "ppsm", "ppam", "sldm", "xla", "xlw", "pps", "ppa", "iqy", "slk", "rtf", "xml", "one",
    // Office's data queries and connections (they reach out), its legacy
    // backups, wizards, add-ins and macro sheets, Publisher, and Windows'
    // troubleshooting packages
    "dqy", "oqy", "rqy", "odc", "wbk", "wiz", "wll", "pub", "xlm", "diagpkg",
    // macOS
    "app", "command", "tool", "pkg", "mpkg", "dmg", "terminal", "workflow", "action", "scpt", "scptd", "applescript",
    "osax", "prefpane", "kext", "plugin", "webloc", "inetloc", "fileloc", "mobileconfig", "sparseimage",
    // Linux and Unix
    "desktop", "sh", "bash", "zsh", "csh", "ksh", "fish", "run", "bin", "out", "elf", "so", "ko", "appimage", "deb",
    "rpm", "snap", "flatpak", "flatpakref", "flatpakrepo",
    // anywhere
    "jar", "jnlp", "py", "pyc", "pyo", "pyw", "pyz", "pyzw", "pl", "rb", "php", "apk", "xapk", "aab", "html", "htm", "xhtml", "xht",
    "shtml", "mht", "mhtml", "webarchive", "svg", "svgz",
    // The interpreters a Windows or Mac user may have installed, which run
    // a script opened (Tcl/Tk, Lua, AutoHotkey, AutoIt), and Windows
    // provisioning packages, applied with one consent
    "tcl", "tk", "lua", "ahk", "au3", "ppkg",
];

/// Whether "Open" takes a file called `name`: it has an extension, and its
/// last one, in any case, is not on `NEVER_OPENED`.
pub fn openable(name: &str) -> bool {
    match name.rsplit_once('.') {
        Some((stem, ext)) if !stem.is_empty() && !ext.is_empty() => !NEVER_OPENED.contains(&ext.to_ascii_lowercase().as_str()),
        _ => false,
    }
}

/// Names Windows keeps for devices, whatever the extension (`nul.txt` is
/// `NUL`).
const RESERVED: &[&str] = &[
    "con", "prn", "aux", "nul", "com1", "com2", "com3", "com4", "com5", "com6", "com7", "com8", "com9",
    "lpt1", "lpt2", "lpt3", "lpt4", "lpt5", "lpt6", "lpt7", "lpt8", "lpt9",
];

/// The longest name `clean` returns, in bytes of UTF-8: under the 255 of
/// every file system the shell writes to, with room for the `-2` `files.rs`
/// adds on a clash.
const NAME_MAX: usize = 200;

/// Characters `clean` drops: what Windows refuses in a name (separators
/// are cut off before), and bidi controls, which in a label hide the real
/// extension ("photo\u{202e}gnp.exe").
fn dropped(c: char) -> bool {
    c.is_control()
        || matches!(c, ':' | '*' | '?' | '"' | '<' | '>' | '|')
        || matches!(c, '\u{200e}' | '\u{200f}' | '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}')
}

/// A file name a sender chose, made safe to join and to show, its letters
/// kept in any script (a Cyrillic name never becomes one `_` a letter):
/// the last path segment, without control and bidi
/// characters or `: * ? " < > |`, no leading dot, no trailing dot or space,
/// no Windows device name, and not longer than `NAME_MAX` bytes, cut on a
/// character from the stem so the extension -- what `openable` and the
/// opener go by -- survives. "file" when nothing is left.
pub fn clean(name: &str) -> String {
    let last = name.rsplit(['/', '\\']).next().unwrap_or("");
    let kept: String = last.chars().filter(|&c| !dropped(c)).collect();
    let trimmed = kept.trim().trim_start_matches('.').trim_end_matches(['.', ' ']).trim();
    let mut out = if trimmed.is_empty() { "file".to_owned() } else { trimmed.to_owned() };
    let device = out.split('.').next().unwrap_or("").trim_end().to_lowercase();
    if RESERVED.contains(&device.as_str()) {
        out.insert(0, '_');
    }
    if out.len() > NAME_MAX {
        let ext = match out.rfind('.') {
            Some(i) if i > 0 && out.len() - i <= 16 => out[i..].to_owned(),
            _ => String::new(),
        };
        let mut cut = NAME_MAX - ext.len();
        while !out.is_char_boundary(cut) {
            cut -= 1;
        }
        out.truncate(cut);
        out = format!("{}{ext}", out.trim_end_matches(['.', ' ']));
    }
    out
}

/// Scratch paths handed out so far in this process (`scratch_path`).
static SCRATCH_SEQ: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

/// A path under `dir` for a file called `name` (cleaned) that the backend
/// is to write and `file_take` to collect: `name-N.ext`, N this process's
/// count of scratch paths, so **no two calls are ever answered with the
/// same path**, and past any file a crashed run left behind.
///
/// The file is not created -- a backup export (`storage export`) refuses a
/// path that exists -- which is why the count is needed. `file_scratch`
/// used to answer with the plain name whenever no file had it yet, and
/// every attachment download asks for one called `download`: a chat opened
/// with several pictures in it asked several times before the backend had
/// written any of them, got one path each time, and two downloads then
/// wrote into one file (each opens it truncating, at its own offset). What
/// came back was neither file, and an encrypted one failed its GCM tag
/// check -- WebKit's "The operation failed for an operation-specific
/// reason".
pub fn scratch_path(dir: &Path, name: &str) -> PathBuf {
    use std::sync::atomic::Ordering;
    let name = clean(name);
    let (stem, ext) = split_ext(&name);
    loop {
        let n = SCRATCH_SEQ.fetch_add(1, Ordering::Relaxed) + 1;
        let path = dir.join(format!("{stem}-{n}{ext}"));
        if !path.exists() {
            return path;
        }
    }
}

/// `name` as its stem and its last extension with the dot (`"a.tar.gz"` is
/// `("a.tar", ".gz")`); a leading dot starts no extension.
pub fn split_ext(name: &str) -> (&str, &str) {
    match name.rfind('.') {
        Some(i) if i > 0 => (&name[..i], &name[i..]),
        _ => (name, ""),
    }
}

/// Mark `file` as downloaded from elsewhere, where the platform has such a
/// mark; best effort, since the mark only adds a warning the file would
/// otherwise lack (a FAT stick has no alternate streams, for one).
#[cfg(target_os = "macos")]
pub fn mark_downloaded(file: &Path) {
    use std::ffi::{CString, c_char, c_int, c_void};
    use std::os::unix::ffi::OsStrExt;
    unsafe extern "C" {
        fn setxattr(path: *const c_char, name: *const c_char, value: *const c_void, size: usize, position: u32, options: c_int) -> c_int;
    }
    let Ok(path) = CString::new(file.as_os_str().as_bytes()) else { return };
    let secs = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
    // flags;time;agent; -- 0081 is "downloaded, not yet approved".
    let value = format!("0081;{secs:08x};another.im;");
    // SAFETY: both strings are NUL-terminated and outlive the call; value/size describe one live buffer.
    unsafe {
        setxattr(path.as_ptr(), c"com.apple.quarantine".as_ptr(), value.as_ptr().cast(), value.len(), 0, 0);
    }
}

#[cfg(target_os = "windows")]
pub fn mark_downloaded(file: &Path) {
    let mut stream = file.as_os_str().to_owned();
    stream.push(":Zone.Identifier");
    // Zone 3 is the Internet zone: SmartScreen and Office's Protected View.
    let _ = std::fs::write(PathBuf::from(stream), b"[ZoneTransfer]\r\nZoneId=3\r\n");
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
pub fn mark_downloaded(_file: &Path) {}

/// The files this shell process wrote through `file_save`, each by its
/// canonical path (`remember`), for `file_open` to take wherever the save
/// dialog put them. Kept in Tauri's managed state; in memory only, so a
/// restart forgets them and nothing the page or a file on disk says can add
/// one.
#[derive(Default)]
pub struct Saved(Mutex<HashSet<PathBuf>>);

impl Saved {
    /// Note `file`, just written, as one the shell saved. A path that does
    /// not resolve (gone already) is not noted.
    pub fn remember(&self, file: &Path) {
        if let Ok(real) = std::fs::canonicalize(file) {
            self.0.lock().unwrap_or_else(|e| e.into_inner()).insert(real);
        }
    }

    /// `saved_file` against what this process saved so far.
    pub fn check(&self, path: &str, downloads: &Path) -> Result<PathBuf, String> {
        saved_file(path, downloads, &self.0.lock().unwrap_or_else(|e| e.into_inner()))
    }
}

/// Whether `name`, the last component of a path the page asks to open, is
/// one Windows would read as another: a trailing dot or space (Win32 drops
/// them, so `evil.hta ` opens `evil.hta`, whose kind the check would not
/// see), a `:` (an alternate stream, `notes.pdf:x.hta`) or, on Windows, a
/// `~` (an 8.3 short name, `INVOIC~1.HTA`, whose extension is cut to three
/// letters). `windows`: whether the `~` rule applies, so the test of it
/// runs on every host.
pub fn odd_name(name: &str, windows: bool) -> bool {
    name.ends_with(['.', ' ']) || name.contains(':') || (windows && name.contains('~'))
}

/// `path` as a file the shell may open: an absolute path whose last
/// component is a plain file name (`odd_name` refused) of a kind not on
/// `NEVER_OPENED`, which resolves (`canonicalize`: links followed, `..`
/// gone, on Windows the name Win32 really opens) to a regular file that is
/// either directly in `downloads` -- both sides resolved, the path asked
/// for naming the folder as its parent too -- or one of `saved` (canonical
/// paths of the files the shell wrote; `Saved`). The name resolved to must
/// be openable too, and the file is answered with that resolved path only,
/// never the spelling the page sent.
pub fn saved_file(path: &str, downloads: &Path, saved: &HashSet<PathBuf>) -> Result<PathBuf, String> {
    let p = Path::new(path);
    if !p.is_absolute() {
        return Err("not an absolute path".into());
    }
    // `Path::parent` of "…/downloads/.." is "…/downloads", so the last
    // component is checked on its own: it must be a name, not a walk.
    let name = match p.components().next_back() {
        Some(Component::Normal(name)) => name.to_string_lossy().into_owned(),
        _ => return Err("not a file name".into()),
    };
    if odd_name(&name, cfg!(windows)) {
        return Err(format!("{NOT_OPENED}: {name} is not a plain file name"));
    }
    let real = std::fs::canonicalize(p).map_err(|e| format!("{}: {e}", p.display()))?;
    let in_downloads = p.parent() == Some(downloads)
        && std::fs::canonicalize(downloads).is_ok_and(|d| real.parent() == Some(d.as_path()));
    if !in_downloads && !saved.contains(&real) {
        return Err("not a file the shell saved".into());
    }
    if !openable(&name) {
        return Err(format!("{NOT_OPENED}: {name} is not a kind of file the shell opens"));
    }
    let real_name = real.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    if odd_name(&real_name, cfg!(windows)) || !openable(&real_name) {
        return Err(format!("{NOT_OPENED}: {real_name} is not a kind of file the shell opens"));
    }
    let meta = std::fs::metadata(&real).map_err(|e| format!("{}: {e}", real.display()))?;
    if !meta.is_file() {
        return Err("not a regular file".into());
    }
    Ok(real)
}

/// The folder a quiet save (`file_save` with `x-quiet`, "Open") of a file
/// called `name` writes to: `downloads` itself for a kind "Open" takes, and
/// `downloads/another.im` for one it never opens (`NEVER_OPENED`, or no
/// extension), so a sender's `version.dll` or `setup.exe` never lands
/// beside the installers in the downloads folder, where one run from there
/// would load it. The file is still saved; the page says where.
pub fn quiet_dir(downloads: &Path, name: &str) -> PathBuf {
    if openable(&clean(name)) { downloads.to_path_buf() } else { downloads.join("another.im") }
}

/// `path` without Windows' verbatim prefix (`\\?\C:\…`, `\\?\UNC\…`), which
/// `canonicalize` adds and some programs a file is handed to misread, where
/// the plain spelling means the same: a drive or a share, and short enough
/// (under MAX_PATH) to need no prefix. Anything else is kept as it is.
pub fn plain(path: &str) -> std::borrow::Cow<'_, str> {
    const MAX_PATH: usize = 260;
    let stripped = if let Some(rest) = path.strip_prefix(r"\\?\UNC\") {
        format!(r"\\{rest}")
    } else if let Some(rest) = path.strip_prefix(r"\\?\") {
        let b = rest.as_bytes();
        if b.len() < 3 || !b[0].is_ascii_alphabetic() || b[1] != b':' || b[2] != b'\\' {
            return std::borrow::Cow::Borrowed(path);
        }
        rest.to_owned()
    } else {
        return std::borrow::Cow::Borrowed(path);
    };
    // A component Windows would read otherwise without the prefix stays
    // verbatim: `.` and `..`, and a name ending in a dot or a space.
    let odd = stripped.split('\\').skip(1).any(|c| c == "." || c == ".." || c.ends_with('.') || c.ends_with(' '));
    if stripped.len() >= MAX_PATH || odd { std::borrow::Cow::Borrowed(path) } else { std::borrow::Cow::Owned(stripped) }
}

/// What the page is told when Windows would not open a file: `win32`, the
/// error ShellExecuteExW left. No program for the kind is said as
/// [`NOT_OPENED`], so the page says the file was saved, as for a kind the
/// shell does not open.
pub fn windows_error(win32: u32, name: &str) -> String {
    match win32 {
        // ERROR_NO_ASSOCIATION, SE_ERR_NOASSOC
        1155 | 31 => format!("{NOT_OPENED}: no program on this computer opens {name}"),
        // ERROR_FILE_NOT_FOUND, ERROR_PATH_NOT_FOUND
        2 | 3 => format!("could not open the file: {name} is gone"),
        // ERROR_ACCESS_DENIED
        5 => format!("could not open the file: access to {name} was denied"),
        // ERROR_CANCELLED: a prompt on the way (SmartScreen, an elevation) was declined.
        1223 => "could not open the file: cancelled".to_owned(),
        other => format!("could not open the file: Windows error {other}"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn windows_verbatim_paths_are_handed_over_plain_where_that_means_the_same() {
        assert_eq!(plain(r"\\?\C:\Users\Ann\Downloads\notes.pdf"), r"C:\Users\Ann\Downloads\notes.pdf");
        assert_eq!(plain(r"\\?\UNC\server\share\notes.pdf"), r"\\server\share\notes.pdf");
        // Already plain, or not a drive: as it is.
        assert_eq!(plain(r"C:\x\notes.pdf"), r"C:\x\notes.pdf");
        assert_eq!(plain("/home/ann/notes.pdf"), "/home/ann/notes.pdf");
        assert_eq!(plain(r"\\?\Volume{0b1c}\notes.pdf"), r"\\?\Volume{0b1c}\notes.pdf");
        assert_eq!(plain(r"\\?\GLOBALROOT\Device\x"), r"\\?\GLOBALROOT\Device\x");
        // Too long for MAX_PATH, or a name Windows would trim without the prefix: kept.
        let long = format!(r"\\?\C:\{}\notes.pdf", "d".repeat(260));
        assert_eq!(plain(&long), long);
        assert_eq!(plain(r"\\?\C:\x\notes.pdf."), r"\\?\C:\x\notes.pdf.");
        assert_eq!(plain(r"\\?\C:\x \notes.pdf"), r"\\?\C:\x \notes.pdf");
        assert_eq!(plain(r"\\?\C:\x\..\notes.pdf"), r"\\?\C:\x\..\notes.pdf");
    }

    #[test]
    fn a_kind_with_no_program_is_said_as_not_opened() {
        assert!(windows_error(1155, "a.xyz").starts_with(NOT_OPENED));
        assert!(windows_error(31, "a.xyz").starts_with(NOT_OPENED));
        assert!(windows_error(1155, "a.xyz").contains("a.xyz"));
        for other in [2u32, 3, 5, 1223, 999] {
            let e = windows_error(other, "a.pdf");
            assert!(!e.starts_with(NOT_OPENED) && e.starts_with("could not open the file"), "{other}: {e}");
        }
    }

    /// `m` poisoned, as a panic while it is held leaves it.
    fn poison<T>(m: &std::sync::Mutex<T>) {
        let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            let _held = m.lock();
            panic!("poisoned on purpose");
        }));
        assert!(m.is_poisoned());
    }

    #[test]
    fn what_was_saved_survives_a_poisoned_lock() {
        let (dir, file) = downloads();
        let s = Saved::default();
        poison(&s.0);
        s.remember(&file);
        assert!(s.check(file.to_str().unwrap(), &dir).is_ok());
    }

    #[test]
    fn a_folder_named_like_a_document_is_not_opened() {
        let (dir, _) = downloads();
        let folder = dir.join("album.pdf");
        std::fs::create_dir_all(&folder).unwrap();
        assert_eq!(saved_file(folder.to_str().unwrap(), &dir, &HashSet::new()), Err("not a regular file".into()));
    }

    /// A downloads folder of the test's own, with one saved file in it.
    fn downloads() -> (PathBuf, PathBuf) {
        let dir = std::env::temp_dir().join(format!("anotherim-open-test-{}", std::process::id()));
        std::fs::create_dir_all(dir.join("sub")).unwrap();
        let file = dir.join("notes.pdf");
        std::fs::write(&file, b"%PDF").unwrap();
        std::fs::write(dir.join("sub").join("deeper.pdf"), b"%PDF").unwrap();
        (dir, file)
    }

    /// No file saved through the dialog: the downloads folder alone.
    fn none() -> HashSet<PathBuf> {
        HashSet::new()
    }

    #[test]
    fn a_file_the_shell_saved_is_openable() {
        let (dir, file) = downloads();
        assert_eq!(saved_file(file.to_str().unwrap(), &dir, &none()).unwrap(), std::fs::canonicalize(&file).unwrap());
    }

    #[test]
    fn a_name_windows_would_read_as_another_is_never_opened() {
        // B1-H1: "evil.hta " and "setup.exe. ." are an .hta and an .exe to
        // Win32, which drops trailing dots and spaces; the check must not
        // read their extensions as "hta " and " ".
        let (dir, _) = downloads();
        for name in ["evil.hta ", "setup.exe. .", "notes.pdf.", "notes.pdf ", "notes.pdf:x.hta"] {
            let file = dir.join(name);
            let _ = std::fs::write(&file, b"x");
            assert!(saved_file(file.to_str().unwrap(), &dir, &none()).is_err(), "{name:?}");
            let mut set = HashSet::new();
            if let Ok(real) = std::fs::canonicalize(&file) {
                set.insert(real);
            }
            assert!(saved_file(file.to_str().unwrap(), &dir, &set).is_err(), "{name:?} saved");
        }
        assert!(odd_name("evil.hta ", false) && odd_name("setup.exe. .", false) && odd_name("a.pdf:b", false));
        assert!(odd_name("INVOIC~1.HTA", true) && !odd_name("INVOIC~1.PDF", false));
        assert!(!odd_name("notes.pdf", true) && !odd_name("Фото отпуска.png", true));
    }

    #[cfg(unix)]
    #[test]
    fn a_link_in_the_downloads_folder_is_judged_and_opened_by_what_it_resolves_to() {
        let (dir, _) = downloads();
        let (chosen_dir, _, other) = chosen();
        let program = chosen_dir.join("planted.hta");
        std::fs::write(&program, b"x").unwrap();
        let link = |name: &str, to: &Path| {
            let l = dir.join(name);
            let _ = std::fs::remove_file(&l);
            std::os::unix::fs::symlink(to, &l).unwrap();
            l
        };
        // A link called .pdf to an .hta outside: not in the folder once resolved.
        let disguised = link("disguised-dl.pdf", &program);
        assert!(saved_file(disguised.to_str().unwrap(), &dir, &none()).is_err());
        // A link to a document outside the folder: not the folder's either.
        let out = link("outside-dl.pdf", &other);
        assert!(saved_file(out.to_str().unwrap(), &dir, &none()).is_err());
        // A link in the folder to an .hta in the folder: judged as the .hta.
        let inside = dir.join("inside.hta");
        std::fs::write(&inside, b"x").unwrap();
        let l = link("inside-dl.pdf", &inside);
        assert!(saved_file(l.to_str().unwrap(), &dir, &none()).unwrap_err().starts_with(NOT_OPENED));
    }

    #[test]
    fn a_quiet_save_of_a_kind_never_opened_goes_into_a_folder_of_its_own() {
        let d = Path::new("/home/ann/Downloads");
        assert_eq!(quiet_dir(d, "photo.jpg"), d);
        assert_eq!(quiet_dir(d, "../report.pdf"), d);
        for name in ["version.dll", "version.dll.exe", "version.exe", "setup.msi", "x.hta ", "noextension", "a.bat."] {
            assert_eq!(quiet_dir(d, name), d.join("another.im"), "{name}");
        }
    }

    #[test]
    fn nothing_outside_the_downloads_folder_is() {
        let (dir, file) = downloads();
        // A sibling folder, a file one level down, the folder itself.
        let elsewhere = std::env::temp_dir().join("elsewhere.pdf");
        std::fs::write(&elsewhere, b"x").unwrap();
        assert!(saved_file(elsewhere.to_str().unwrap(), &dir, &none()).is_err());
        assert!(saved_file(dir.join("sub").join("deeper.pdf").to_str().unwrap(), &dir, &none()).is_err());
        assert!(saved_file(dir.to_str().unwrap(), &dir, &none()).is_err());
        // A walk that ends in the folder, or out of it.
        assert!(saved_file(dir.join("..").to_str().unwrap(), &dir, &none()).is_err());
        assert!(saved_file(dir.join("sub").join("..").join("notes.pdf").to_str().unwrap(), &dir, &none()).is_err());
        assert!(saved_file(dir.join("notes.pdf").join("..").to_str().unwrap(), &dir, &none()).is_err());
        // A relative name, an address, an empty string, a file that is not there.
        assert!(saved_file("notes.pdf", &dir, &none()).is_err());
        assert!(saved_file("https://example.org/notes.pdf", &dir, &none()).is_err());
        assert!(saved_file("file:///etc/passwd", &dir, &none()).is_err());
        assert!(saved_file("", &dir, &none()).is_err());
        assert!(saved_file(dir.join("gone.pdf").to_str().unwrap(), &dir, &none()).is_err());
        let _ = file;
    }

    /// A folder the reader chose in the save dialog, outside the downloads
    /// folder, with one file the shell saved there and one it did not.
    fn chosen() -> (PathBuf, PathBuf, PathBuf) {
        let dir = std::env::temp_dir().join(format!("anotherim-open-chosen-{}", std::process::id()));
        std::fs::create_dir_all(dir.join("sub")).unwrap();
        let saved = dir.join("report.pdf");
        std::fs::write(&saved, b"%PDF").unwrap();
        let other = dir.join("other.pdf");
        std::fs::write(&other, b"%PDF").unwrap();
        (dir, saved, other)
    }

    #[test]
    fn a_file_saved_anywhere_through_the_dialog_is_openable_and_nothing_beside_it() {
        let (downloads, _) = downloads();
        let (dir, file, other) = chosen();
        let set = Saved::default();
        // Not before it is saved.
        assert!(set.check(file.to_str().unwrap(), &downloads).is_err());
        set.remember(&file);
        let real = std::fs::canonicalize(&file).unwrap();
        assert_eq!(set.check(file.to_str().unwrap(), &downloads).unwrap(), real);
        // The same file by a walk through a subfolder is the same file.
        assert_eq!(set.check(dir.join("sub").join("..").join("report.pdf").to_str().unwrap(), &downloads).unwrap(), real);
        // A file beside it, the folder itself, a walk that ends in a folder: no.
        assert!(set.check(other.to_str().unwrap(), &downloads).is_err());
        assert!(set.check(dir.to_str().unwrap(), &downloads).is_err());
        assert!(set.check(file.join("..").to_str().unwrap(), &downloads).is_err());
        // Relative, an address, empty.
        assert!(set.check("report.pdf", &downloads).is_err());
        assert!(set.check(&format!("file://{}", file.display()), &downloads).is_err());
        assert!(set.check("", &downloads).is_err());
        // The downloads folder's own rule still holds beside the set.
        assert!(set.check(downloads.join("notes.pdf").to_str().unwrap(), &downloads).is_ok());
        // Removed since: not there, so not opened.
        let gone = dir.join("gone.pdf");
        std::fs::write(&gone, b"x").unwrap();
        set.remember(&gone);
        std::fs::remove_file(&gone).unwrap();
        assert!(set.check(gone.to_str().unwrap(), &downloads).is_err());
        // A path never written is not noted at all.
        set.remember(&dir.join("never.pdf"));
        assert!(set.check(dir.join("never.pdf").to_str().unwrap(), &downloads).is_err());
    }

    #[test]
    fn a_saved_file_of_a_kind_the_shell_does_not_open_stays_unopened() {
        let (downloads, _) = downloads();
        let (dir, _, _) = chosen();
        let mut set = HashSet::new();
        for name in ["invoice.pdf.hta", "run.bat", "a.desktop", "noextension"] {
            let file = dir.join(name);
            std::fs::write(&file, b"x").unwrap();
            set.insert(std::fs::canonicalize(&file).unwrap());
            let err = saved_file(file.to_str().unwrap(), &downloads, &set).unwrap_err();
            assert!(err.starts_with(NOT_OPENED), "{name}: {err}");
        }
    }

    #[cfg(unix)]
    #[test]
    fn a_link_is_judged_by_the_file_it_resolves_to() {
        let (downloads, _) = downloads();
        let (dir, file, other) = chosen();
        let mut set = HashSet::new();
        set.insert(std::fs::canonicalize(&file).unwrap());
        let program = dir.join("saved.hta");
        std::fs::write(&program, b"x").unwrap();
        set.insert(std::fs::canonicalize(&program).unwrap());
        let link = |name: &str, to: &Path| {
            let l = dir.join(name);
            let _ = std::fs::remove_file(&l);
            std::os::unix::fs::symlink(to, &l).unwrap();
            l
        };
        // A link to a saved file opens that file, by its own path.
        let to_saved = link("to-saved.pdf", &file);
        assert_eq!(saved_file(to_saved.to_str().unwrap(), &downloads, &set).unwrap(), std::fs::canonicalize(&file).unwrap());
        // A link to a file the shell did not save is not one it saved.
        let to_other = link("to-other.pdf", &other);
        assert!(saved_file(to_other.to_str().unwrap(), &downloads, &set).is_err());
        // A link called .pdf to a saved .hta is an .hta.
        let disguised = link("disguised.pdf", &program);
        assert!(saved_file(disguised.to_str().unwrap(), &downloads, &set).unwrap_err().starts_with(NOT_OPENED));
    }

    #[test]
    fn a_program_a_sender_named_is_never_handed_to_the_opener() {
        let (dir, _) = downloads();
        for name in ["invoice.pdf.hta", "run.bat", "x.js", "x.command", "setup.EXE", "a.desktop", "page.html", "p.svg", "m.docm", "noextension", ".pdf",
            // Installers, add-ins, remote desktop and the like.
            "invoice.appref-ms", "tool.pyz", "update.msu", "addin.vsto", "old.XLA", "query.iqy", "letter.rtf", "notes.one", "work.rdp", "a.theme", "x.searchconnector-ms", "p.mobileconfig",
            // Certificates, Access shortcuts,
            // printer exports, VS macros, IE and FTP/SMB locations, old Python
            // bytecode, Outlook profiles, Safari archives.
            "root.cer", "ca.CRT", "a.der", "chain.p7b", "chain.p7c", "id.pfx", "id.p12", "db.accdr", "f.mam", "q.maq",
            "s.mas", "t.mat", "v.maw", "printers.printerexport", "m.vsmacros", "x.xnk", "outlook.prf", "old.pyo",
            "share.afploc", "share.ftploc", "share.smbloc", "page.webarchive",
            // Scripts of interpreters a user
            // may have installed, and provisioning packages.
            "notes.tcl", "ui.TK", "x.lua", "macro.ahk", "x.au3", "setup.ppkg",
            // Office queries and connections, legacy Office files, Publisher,
            // troubleshooting packages and sparse disk images.
            "q.dqy", "q.oqy", "q.rqy", "c.odc", "backup.wbk", "w.wiz", "a.wll", "flyer.pub", "m.xlm", "t.diagpkg", "d.sparseimage"] {
            let file = dir.join(name);
            std::fs::write(&file, b"x").unwrap();
            let err = saved_file(file.to_str().unwrap(), &dir, &none()).unwrap_err();
            assert!(err.starts_with(NOT_OPENED), "{name}: {err}");
        }
        for name in ["photo.JPG", "voice.opus", "clip.mp4", "report.pdf", "notes.txt"] {
            let file = dir.join(name);
            std::fs::write(&file, b"x").unwrap();
            assert!(saved_file(file.to_str().unwrap(), &dir, &none()).is_ok(), "{name}");
        }
    }

    #[test]
    fn a_kind_the_page_cannot_show_goes_to_the_systems_app_unless_it_runs() {
        // Open hands the file to the system's app -- archives, tables,
        // notes, contacts, ebooks.
        let (dir, _) = downloads();
        for name in ["data.csv", "archive.zip", "notes.md", "contacts.vcf", "book.fb2", "drawing.dwg", "track.gpx", "a.tar.gz"] {
            let file = dir.join(name);
            std::fs::write(&file, b"x").unwrap();
            assert!(saved_file(file.to_str().unwrap(), &dir, &none()).is_ok(), "{name}");
        }
        for name in ["tool.AppImage", "setup.msi", "x.ps1", "mac.dmg", "pkg.deb", "s.sh", "trailingdot.", "slides.pptm", "old.doc", "p.py"] {
            let file = dir.join(name);
            std::fs::write(&file, b"x").unwrap();
            let err = saved_file(file.to_str().unwrap(), &dir, &none()).unwrap_err();
            assert!(err.starts_with(NOT_OPENED), "{name}: {err}");
        }
    }

    #[test]
    fn the_last_extension_is_split_off_and_a_dot_file_has_none() {
        assert_eq!(split_ext("photo.jpg"), ("photo", ".jpg"));
        assert_eq!(split_ext("a.tar.gz"), ("a.tar", ".gz"));
        assert_eq!(split_ext("download"), ("download", ""));
        assert_eq!(split_ext(".profile"), (".profile", ""));
    }

    #[test]
    fn no_two_scratch_paths_are_the_same() {
        let dir = std::env::temp_dir().join(format!("anotherim-scratch-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        // Three downloads asking before any of them has written a byte: three
        // paths, not one path three times (the shared scratch file).
        let a = scratch_path(&dir, "download");
        let b = scratch_path(&dir, "download");
        let c = scratch_path(&dir, "download");
        assert!(a != b && b != c && a != c, "{a:?} {b:?} {c:?}");
        for p in [&a, &b, &c] {
            assert_eq!(p.parent(), Some(dir.as_path()));
            assert!(p.file_name().unwrap().to_str().unwrap().starts_with("download-"));
            // Not created: `storage export` refuses a path that exists.
            assert!(!p.exists());
        }
        // The extension stays last, and the name is cleaned first.
        let png = scratch_path(&dir, "../pic.png");
        let png = png.file_name().unwrap().to_str().unwrap();
        assert!(png.starts_with("pic-") && png.ends_with(".png"), "{png}");
        // A file already there (a crashed run's) is stepped past.
        let next = dir.join(format!("left-{}", SCRATCH_SEQ.load(std::sync::atomic::Ordering::Relaxed) + 1));
        std::fs::write(&next, b"x").unwrap();
        assert_ne!(scratch_path(&dir, "left"), next);
        // From threads at once, every answer is its own.
        let handles: Vec<_> = (0..16)
            .map(|_| {
                let dir = dir.clone();
                std::thread::spawn(move || scratch_path(&dir, "race"))
            })
            .collect();
        let mut got: Vec<_> = handles.into_iter().map(|h| h.join().unwrap()).collect();
        got.sort();
        got.dedup();
        assert_eq!(got.len(), 16);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_senders_file_name_is_cleaned_to_a_plain_short_name() {
        assert_eq!(clean("../../etc/passwd"), "passwd");
        assert_eq!(clean("..."), "file");
        assert_eq!(clean("a b\\c.pdf"), "c.pdf");
        assert_eq!(clean("C:\\x\\evil.exe"), "evil.exe");
        assert_eq!(clean("report.pdf."), "report.pdf");
        assert_eq!(clean("report .pdf . . "), "report .pdf");
        assert_eq!(clean("NUL.txt"), "_NUL.txt");
        assert_eq!(clean("com1"), "_com1");
        assert_eq!(clean("console.txt"), "console.txt");
        assert_eq!(clean("a\u{0}<b>|c?.txt"), "abc.txt");
        assert_eq!(clean("photo\u{202e}gnp.exe"), "photognp.exe");
        let long = clean(&format!("{}.pdf", "x".repeat(500)));
        assert_eq!(long.len(), NAME_MAX);
        assert!(long.ends_with("x.pdf"), "{long}");
        assert!(clean(&"y".repeat(500)).len() <= NAME_MAX);
    }

    #[test]
    fn a_name_in_any_script_keeps_its_letters() {
        assert_eq!(clean("Фото отпуска.png"), "Фото отпуска.png");
        assert_eq!(clean("報告書 2026.pdf"), "報告書 2026.pdf");
        assert_eq!(clean("😀.jpg"), "😀.jpg");
    }

    #[test]
    fn a_long_name_not_in_ascii_is_cut_on_a_character() {
        // Cut at a byte count inside a letter, this panicked (truncate off
        // a char boundary) when names were not all ASCII.
        let long = clean(&format!("{}.jpeg", "Ж".repeat(300)));
        assert!(long.len() <= NAME_MAX, "{}", long.len());
        assert!(long.ends_with("Ж.jpeg"), "{long}");
        let emoji = clean(&format!("a{}.png", "😀".repeat(100)));
        assert!(emoji.len() <= NAME_MAX && emoji.ends_with(".png"), "{emoji}");
        let odd = clean(&format!("{}x.pdf", "Ж".repeat(150)));
        assert!(odd.len() <= NAME_MAX && odd.ends_with(".pdf"), "{odd}");
    }

    #[test]
    fn marking_a_file_as_downloaded_leaves_its_bytes_alone() {
        let (dir, _) = downloads();
        // A file of its own: the other tests rewrite notes.pdf meanwhile.
        let file = dir.join("marked.pdf");
        std::fs::write(&file, b"%PDF-1.7").unwrap();
        mark_downloaded(&file);
        mark_downloaded(Path::new("/nonexistent/anotherim-open-test"));
        assert_eq!(std::fs::read(&file).unwrap(), b"%PDF-1.7");
    }
}
