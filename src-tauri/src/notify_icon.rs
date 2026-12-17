//! The picture beside a desktop notice, as Gajim and Dino put the chat's
//! avatar there: the page hands `notify_show` the avatar it already holds as
//! a `data:` URL (`ui/src/state/avatars.ts`), and the notification servers
//! want a file -- freedesktop's `image-path` hint, the toasts' image on
//! Windows, the notice's attachment on macOS; a WebP is re-encoded to PNG,
//! which every one of them takes (`stored_ext`). Plain `std`, tested alone
//! under `make test-shell` like `push_notice.rs`; `notify.rs` does the
//! writing.
//!
//! A picture is named by a hash of its bytes, so a contact's avatar is
//! written once and every later notice of theirs points at the same file;
//! a changed avatar is a new file. A file no notice has pointed at for
//! [`MAX_AGE`] is removed when the next new one is written (`prune`), so
//! the old avatars do not pile up in the cache.

use std::path::Path;
use std::time::{Duration, SystemTime};

/// How long a picture no notice has used is kept.
/// The notices' pictures' folder, under the app's cache (notify.rs).
pub const DIR: &str = "notify-icons";

pub const MAX_AGE: Duration = Duration::from_secs(30 * 24 * 60 * 60);

/// A picture out of a `data:<mime>;base64,<data>` URL: its bytes and the
/// file extension its type takes, for the image types an avatar comes in.
/// None for anything else, or for data that does not decode.
pub fn decode(url: &str) -> Option<(Vec<u8>, &'static str)> {
    let rest = url.strip_prefix("data:")?;
    let (head, data) = rest.split_once(',')?;
    let mime = head.strip_suffix(";base64")?;
    let ext = match mime.to_ascii_lowercase().as_str() {
        "image/png" => "png",
        "image/jpeg" | "image/jpg" => "jpg",
        "image/webp" => "webp",
        "image/gif" => "gif",
        _ => return None,
    };
    let bytes = base64(data)?;
    if bytes.is_empty() {
        return None;
    }
    Some((bytes, ext))
}

/// The extension a picture of type `ext` is kept under: a WebP is kept as
/// PNG (notify.rs re-encodes it), since the Mac's UNNotificationAttachment
/// refuses WebP (`UNErrorCodeAttachmentUnsupportedType`, an error line per
/// notice) and Windows' toast drops it without a word; PNG is what every
/// notification server takes. The others are kept as they come.
pub fn stored_ext(ext: &'static str) -> &'static str {
    if ext == "webp" { "png" } else { ext }
}

/// The file name a picture is kept under: the first 128 bits of its
/// bytes' SHA-256 (`digest`, notify.rs), in hex, and its extension. A
/// cryptographic hash, since a file of that name is reused: a picture
/// crafted to share another's name would stand in for it beside that
/// contact's notices (AUD-N3 N3-7; FNV-1a was a name, not a defence).
pub fn file_name(digest: &[u8; 32], ext: &str) -> String {
    let hex: String = digest[..16].iter().map(|b| format!("{b:02x}")).collect();
    format!("{hex}.{ext}")
}

/// Mark the picture at `path` as used now, so `prune` keeps it.
pub fn touch(path: &Path) {
    if let Ok(f) = std::fs::File::options().append(true).open(path) {
        let _ = f.set_modified(SystemTime::now());
    }
}

/// Remove every file in `dir` last used longer than `max_age` before `now`.
pub fn prune(dir: &Path, max_age: Duration, now: SystemTime) {
    let Ok(entries) = std::fs::read_dir(dir) else { return };
    for entry in entries.flatten() {
        let Ok(meta) = entry.metadata() else { continue };
        let old = meta.modified().ok().and_then(|m| now.duration_since(m).ok()).is_some_and(|age| age > max_age);
        if meta.is_file() && old {
            let _ = std::fs::remove_file(entry.path());
        }
    }
}

/// Standard base64, padding optional, whitespace ignored.
fn base64(s: &str) -> Option<Vec<u8>> {
    let mut out = Vec::with_capacity(s.len() * 3 / 4);
    let mut acc: u32 = 0;
    let mut bits = 0;
    for c in s.bytes() {
        let v = match c {
            b'A'..=b'Z' => c - b'A',
            b'a'..=b'z' => c - b'a' + 26,
            b'0'..=b'9' => c - b'0' + 52,
            b'+' => 62,
            b'/' => 63,
            b'=' => break,
            b' ' | b'\n' | b'\r' | b'\t' => continue,
            _ => return None,
        };
        acc = (acc << 6) | u32::from(v);
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push((acc >> bits) as u8);
            acc &= (1 << bits) - 1;
        }
    }
    Some(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_png_data_url_is_its_bytes_and_png() {
        // "\x89PNG" in base64.
        assert_eq!(decode("data:image/png;base64,iVBORw=="), Some((vec![0x89, b'P', b'N', b'G'], "png")));
    }

    #[test]
    fn jpeg_webp_and_gif_take_their_extensions() {
        assert_eq!(decode("data:image/jpeg;base64,/9j/").map(|(_, e)| e), Some("jpg"));
        assert_eq!(decode("data:image/webp;base64,UklGRg==").map(|(_, e)| e), Some("webp"));
        assert_eq!(decode("data:IMAGE/GIF;base64,R0lGOA==").map(|(_, e)| e), Some("gif"));
    }

    #[test]
    fn a_webp_is_kept_as_png_and_the_others_as_they_come() {
        assert_eq!(stored_ext("webp"), "png");
        for ext in ["png", "jpg", "gif"] {
            assert_eq!(stored_ext(ext), ext);
        }
    }

    #[test]
    fn anything_else_is_no_picture() {
        assert_eq!(decode(""), None);
        assert_eq!(decode("./icons/icon-192.png"), None);
        assert_eq!(decode("data:image/svg+xml;base64,PHN2Zz4="), None);
        assert_eq!(decode("data:image/png,raw"), None);
        assert_eq!(decode("data:image/png;base64,"), None);
        assert_eq!(decode("data:image/png;base64,not*base64"), None);
    }

    #[test]
    fn base64_without_padding_and_with_line_breaks_decodes() {
        assert_eq!(base64("aGVsbG8"), Some(b"hello".to_vec()));
        assert_eq!(base64("aGVs\nbG8="), Some(b"hello".to_vec()));
    }

    #[test]
    fn the_same_bytes_name_the_same_file_and_others_another() {
        let (one, two) = ([0xab; 32], [0xcd; 32]);
        let a = file_name(&one, "png");
        assert_eq!(a, file_name(&one, "png"));
        assert_ne!(a, file_name(&two, "png"));
        assert_eq!(a, format!("{}.png", "ab".repeat(16)));
    }

    #[test]
    fn a_picture_unused_too_long_is_pruned_and_a_used_one_kept() {
        let dir = std::env::temp_dir().join(format!("notify-icons-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let (old, used, fresh) = (dir.join("old.png"), dir.join("used.png"), dir.join("fresh.png"));
        let long_ago = SystemTime::now() - MAX_AGE - Duration::from_secs(60);
        for p in [&old, &used, &fresh] {
            std::fs::write(p, b"x").unwrap();
        }
        for p in [&old, &used] {
            std::fs::File::options().append(true).open(p).unwrap().set_modified(long_ago).unwrap();
        }
        touch(&used);
        prune(&dir, MAX_AGE, SystemTime::now());
        assert!(!old.exists());
        assert!(used.exists());
        assert!(fresh.exists());
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
