//! The picture beside a desktop notice, as Gajim and Dino put the chat's
//! avatar there: the page hands `notify_show` the avatar it already holds as
//! a `data:` URL (`ui/src/state/avatars.ts`), and the notification servers
//! want a file -- freedesktop's `image-path` hint, the toasts' image on
//! Windows and macOS through notify-rust. Plain `std`, tested alone under
//! `make test-shell` like `push_notice.rs`; `notify.rs` does the writing.
//!
//! A picture is named by a hash of its bytes, so a contact's avatar is
//! written once and every later notice of theirs points at the same file;
//! a changed avatar is a new file.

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

/// The file name a picture is kept under: 16 hex digits of its bytes'
/// hash, and its extension.
pub fn file_name(bytes: &[u8], ext: &str) -> String {
    // FNV-1a, 64 bits: stable across runs and builds (std's DefaultHasher is
    // not promised to be), and a name, not a defence.
    let mut h: u64 = 0xcbf2_9ce4_8422_2325;
    for b in bytes {
        h ^= u64::from(*b);
        h = h.wrapping_mul(0x0000_0100_0000_01b3);
    }
    format!("{h:016x}.{ext}")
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
        let a = file_name(b"avatar one", "png");
        assert_eq!(a, file_name(b"avatar one", "png"));
        assert_ne!(a, file_name(b"avatar two", "png"));
        assert!(a.ends_with(".png") && a.len() == 16 + 4);
    }
}
