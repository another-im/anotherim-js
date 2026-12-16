//! The XDG desktop portal's requests, the plain half: where a request's answer comes, how a window is named to
//! the portal, and what its answers mean. The glue is portal.rs (the save
//! dialog, file_save) and background_portal.rs (staying in the background
//! and autostart); this is plain `std`, so `make test-shell` compiles it
//! alone.
//!
//! A portal method that asks the person (FileChooser.SaveFile,
//! Background.RequestBackground) answers at once with a Request object and
//! later with that object's `Response(u response, a{sv} results)` signal.
//! The object's path is known before the call -- the caller's unique bus
//! name and the `handle_token` it passes -- so the signal is listened for
//! first and cannot be missed.

use std::path::PathBuf;

/// The portal's Request objects live under this path.
const REQUEST_ROOT: &str = "/org/freedesktop/portal/desktop/request";

/// Where the Request for `token` asked by the connection `unique_name`
/// (":1.42") answers: `<root>/1_42/<token>`, the name without its colon and
/// with every `.` an `_`.
pub fn request_path(unique_name: &str, token: &str) -> String {
    let sender = unique_name.trim_start_matches(':').replace('.', "_");
    format!("{REQUEST_ROOT}/{sender}/{token}")
}

/// A `handle_token`: `anotherim_<what>_<n>`, letters, digits and `_` only,
/// as the portal requires.
pub fn handle_token(what: &str, n: u64) -> String {
    let what: String = what.chars().filter(|c| c.is_ascii_alphanumeric() || *c == '_').collect();
    format!("anotherim_{what}_{n}")
}

/// What a request's `response` says.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Answer {
    /// 0: done as asked; the results say what.
    Granted,
    /// 1: the person cancelled (or refused).
    Cancelled,
    /// 2 (or anything else): it ended some other way.
    Failed,
}

impl Answer {
    pub fn from_code(code: u32) -> Answer {
        match code {
            0 => Answer::Granted,
            1 => Answer::Cancelled,
            _ => Answer::Failed,
        }
    }
}

/// The window that asks, as the portal names a parent: `x11:<XID in hex>`,
/// `wayland:<xdg-foreign handle>`, or "" when neither is known (the dialog
/// then comes up on its own, not over the window).
pub fn parent_x11(xid: u64) -> String {
    if xid == 0 { String::new() } else { format!("x11:{xid:x}") }
}

pub fn parent_wayland(handle: &str) -> String {
    if handle.is_empty() { String::new() } else { format!("wayland:{handle}") }
}

/// A folder as FileChooser's `current_folder` takes it: the path's bytes
/// with a closing NUL (`ay`).
pub fn nul_path(path: &std::path::Path) -> Vec<u8> {
    use std::os::unix::ffi::OsStrExt;
    let mut bytes = path.as_os_str().as_bytes().to_vec();
    bytes.push(0);
    bytes
}

/// The local path a `file://` URI names, its `%XX` escapes undone; None for
/// any other URI, a non-local host, or a broken escape.
pub fn file_uri_path(uri: &str) -> Option<PathBuf> {
    use std::os::unix::ffi::OsStringExt;
    let rest = uri.strip_prefix("file://")?;
    // `file:///p` or `file://localhost/p`.
    let path = if rest.starts_with('/') { rest } else { rest.strip_prefix("localhost")? };
    if !path.starts_with('/') {
        return None;
    }
    let bytes = path.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' {
            let hex = std::str::from_utf8(bytes.get(i + 1..i + 3)?).ok()?;
            out.push(u8::from_str_radix(hex, 16).ok()?);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    if out.contains(&0) {
        return None;
    }
    Some(PathBuf::from(std::ffi::OsString::from_vec(out)))
}

/// The first of SaveFile's `uris` that names a local file.
pub fn saved_path(uris: &[String]) -> Option<PathBuf> {
    uris.iter().find_map(|u| file_uri_path(u))
}

/// What the Background portal's autostart entry starts: the
/// Flatpak's command, hidden, in the profile when one is named
/// (autostart_entry.rs's arguments).
pub fn background_commandline(profile: Option<&str>) -> Vec<String> {
    let mut cmd = vec!["anotherim".to_owned(), "--background".to_owned()];
    if let Some(p) = profile {
        cmd.push("--profile".to_owned());
        cmd.push(p.to_owned());
    }
    cmd
}

/// What RequestBackground's answer comes to: whether the app may run in the
/// background (and is listed among the desktop's background apps), and
/// whether its autostart entry is there. Anything but an answer that says
/// so is a no; a missing result is a no.
pub fn background_outcome(answer: Answer, background: Option<bool>, autostart: Option<bool>) -> (bool, bool) {
    match answer {
        Answer::Granted => (background.unwrap_or(false), autostart.unwrap_or(false)),
        Answer::Cancelled | Answer::Failed => (false, false),
    }
}

/// Whether a `Response` signal is the portal's answer to our request
/// (N3-4): sent by `owner`, the unique name that answered the request's
/// method call (the portal's), on the request's own `handle` path. Any
/// other peer the bus lets signal us (a name the sandbox may talk to,
/// which any session peer can own) is not believed, nor a signal on
/// another path. A sender or owner not known is never a match.
pub fn from_portal(sender: Option<&str>, path: Option<&str>, owner: &str, handle: &str) -> bool {
    !owner.is_empty() && sender == Some(owner) && path == Some(handle)
}

#[cfg(test)]
mod tests {
    #[test]
    fn only_the_portals_own_answer_on_our_path_is_believed() {
        use super::from_portal;
        let path = "/org/freedesktop/portal/desktop/request/1_42/anotherim_save_1";
        assert!(from_portal(Some(":1.7"), Some(path), ":1.7", path));
        // another peer on the bus, the same path (a talk-name owner forging it)
        assert!(!from_portal(Some(":1.99"), Some(path), ":1.7", path));
        // the well-known name is not a sender a signal carries; nor is none
        assert!(!from_portal(Some("org.freedesktop.portal.Desktop"), Some(path), ":1.7", path));
        assert!(!from_portal(None, Some(path), ":1.7", path));
        // the portal's, on another request's path
        assert!(!from_portal(Some(":1.7"), Some("/org/freedesktop/portal/desktop/request/1_42/anotherim_save_2"), ":1.7", path));
        assert!(!from_portal(Some(":1.7"), None, ":1.7", path));
        // no owner known: nothing believed
        assert!(!from_portal(Some(""), Some(path), "", path));
    }

    use super::*;

    #[test]
    fn the_answer_comes_on_a_path_known_before_the_call() {
        assert_eq!(request_path(":1.42", "anotherim_save_3"), "/org/freedesktop/portal/desktop/request/1_42/anotherim_save_3");
        assert_eq!(request_path("1.7.9", "t"), "/org/freedesktop/portal/desktop/request/1_7_9/t");
        assert_eq!(handle_token("save", 3), "anotherim_save_3");
        assert_eq!(handle_token("bg-ok!", 1), "anotherim_bgok_1");
    }

    #[test]
    fn answers() {
        assert_eq!(Answer::from_code(0), Answer::Granted);
        assert_eq!(Answer::from_code(1), Answer::Cancelled);
        assert_eq!(Answer::from_code(2), Answer::Failed);
        assert_eq!(Answer::from_code(9), Answer::Failed);
    }

    #[test]
    fn a_parent_is_named_by_its_display() {
        assert_eq!(parent_x11(0x4a0000b), "x11:4a0000b");
        assert_eq!(parent_x11(0), "");
        assert_eq!(parent_wayland("6d0c7f3a-1"), "wayland:6d0c7f3a-1");
        assert_eq!(parent_wayland(""), "");
    }

    #[test]
    fn the_background_entry_starts_the_flatpaks_command_hidden_in_its_profile() {
        assert_eq!(background_commandline(None), ["anotherim", "--background"]);
        assert_eq!(background_commandline(Some("work")), ["anotherim", "--background", "--profile", "work"]);
    }

    #[test]
    fn only_a_granted_answer_that_says_so_allows_the_background() {
        assert_eq!(background_outcome(Answer::Granted, Some(true), Some(true)), (true, true));
        assert_eq!(background_outcome(Answer::Granted, Some(true), Some(false)), (true, false));
        assert_eq!(background_outcome(Answer::Granted, Some(false), None), (false, false));
        assert_eq!(background_outcome(Answer::Granted, None, None), (false, false));
        assert_eq!(background_outcome(Answer::Cancelled, Some(true), Some(true)), (false, false));
        assert_eq!(background_outcome(Answer::Failed, Some(true), Some(true)), (false, false));
    }

    #[test]
    fn a_folder_goes_with_a_closing_nul() {
        assert_eq!(nul_path(std::path::Path::new("/home/ann/Downloads")), b"/home/ann/Downloads\0");
    }

    #[test]
    fn a_file_uri_is_read_back_to_its_path() {
        assert_eq!(file_uri_path("file:///run/user/1000/doc/ab12/tea%20cake.pdf"), Some(PathBuf::from("/run/user/1000/doc/ab12/tea cake.pdf")));
        assert_eq!(file_uri_path("file://localhost/home/ann/%D0%B0.txt"), Some(PathBuf::from("/home/ann/а.txt")));
        assert_eq!(file_uri_path("file:///a%2"), None);
        assert_eq!(file_uri_path("file:///a%zz"), None);
        assert_eq!(file_uri_path("file:///a%00b"), None);
        assert_eq!(file_uri_path("file://host/a"), None);
        assert_eq!(file_uri_path("file://localhostx"), None);
        assert_eq!(file_uri_path("https://example.org/a"), None);
        assert_eq!(saved_path(&["https://x/".into(), "file:///tmp/b".into()]), Some(PathBuf::from("/tmp/b")));
        assert_eq!(saved_path(&[]), None);
    }
}
