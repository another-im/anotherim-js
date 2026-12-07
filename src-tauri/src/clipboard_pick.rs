//! Which of the clipboard's targets the picture is read from (`clipboard.rs`),
//! and which ones a copied picture is offered under.
//!
//! `image/png` is taken as it is, the bytes the source offered: no decoding,
//! so no gdk-pixbuf loader is needed for it -- the loaders are what an
//! AppImage carries a copy of, and a newer gdk-pixbuf hands decoding to
//! glycin's sandboxed loaders, which a bundle may not reach. Any other
//! image type (JPEG, BMP, TIFF from an older editor) goes through
//! `wait_for_image`, which decodes and is saved as PNG.
//!
//! A read on Wayland can come back cancelled ("error reading selection
//! buffer: Operation was cancelled") while the webview reads the same
//! selection for the paste event it is dispatching; the read is then tried
//! again `RETRY_MS` later, up to `ATTEMPTS` times, while the clipboard still
//! offers a picture.
//!
//! A copied picture (`clipboard_put_image`, the viewer's and the message
//! menu's Copy image) is offered as `image/png` -- the bytes when they are a
//! PNG, else a PNG the shell makes of them off the main thread -- and, beside
//! it, under its own type with its own bytes (`own_target`): a JPEG stays
//! the camera's JPEG, a GIF keeps its frames.
//!
//! Plain `std`, tested under `make test-shell`.

/// How the picture is read.
#[derive(Debug, PartialEq, Eq)]
pub enum Pick {
    /// The target's bytes are a PNG already.
    Png(&'static str),
    /// Another image type: decoded and saved as PNG.
    Decode,
}

/// The PNG target, by the name every toolkit offers it under.
pub const PNG: &str = "image/png";

/// Tries of a read that came back empty while a picture was offered.
pub const ATTEMPTS: u32 = 4;
/// The wait between them.
pub const RETRY_MS: u64 = 120;

/// How long one read waits for the clipboard's owner to answer, on the
/// command's thread (the main thread never waits): GTK's asynchronous
/// requests always call back, but an owner that hangs is not waited out.
pub const READ_TIMEOUT_MS: u64 = 3_000;

/// What to read, from the clipboard's target names; `None` without a picture.
pub fn pick<S: AsRef<str>>(targets: &[S]) -> Option<Pick> {
    let names = || targets.iter().map(|t| t.as_ref().trim().to_ascii_lowercase());
    if names().any(|t| t == PNG) {
        return Some(Pick::Png(PNG));
    }
    names().any(|t| t.starts_with("image/")).then_some(Pick::Decode)
}

/// The widest and the tallest picture the shell decodes to make a PNG of.
pub const PUT_MAX_SIDE: u32 = 16_384;
/// What that decoding may allocate at once.
pub const PUT_MAX_ALLOC: u64 = 512 * 1024 * 1024;

/// The kind of picture `bytes` are by their first bytes, of the four a
/// copied picture may be (PNG, JPEG, GIF, WebP); None for anything else,
/// which is not handed to a platform decoder (macOS' ImageIO reads many
/// more, each one more parser a remote sender's bytes would reach).
pub fn sniff(bytes: &[u8]) -> Option<&'static str> {
    if is_png(bytes) {
        Some("image/png")
    } else if bytes.starts_with(&[0xff, 0xd8, 0xff]) {
        Some("image/jpeg")
    } else if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") {
        Some("image/gif")
    } else if bytes.len() >= 12 && &bytes[..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        Some("image/webp")
    } else {
        None
    }
}

/// Whether a picture of `width` x `height` may be decoded to be copied:
/// each side within `PUT_MAX_SIDE`, its pixels (four bytes each) within
/// `PUT_MAX_ALLOC`.
pub fn size_ok(width: u32, height: u32) -> bool {
    width > 0 && height > 0 && width <= PUT_MAX_SIDE && height <= PUT_MAX_SIDE && u64::from(width) * u64::from(height) * 4 <= PUT_MAX_ALLOC
}

/// The target a copied picture's own bytes are offered under, beside the
/// PNG: None for a PNG (it is the PNG) or a type no other app would read.
pub fn own_target(mime: &str) -> Option<&'static str> {
    match mime.split(';').next().unwrap_or("").trim().to_ascii_lowercase().as_str() {
        "image/jpeg" | "image/jpg" => Some("image/jpeg"),
        "image/gif" => Some("image/gif"),
        "image/webp" => Some("image/webp"),
        _ => None,
    }
}

/// The targets a copied picture is offered under, best first: its own
/// bytes when they are not a PNG and their type is one (`own_target`),
/// then the PNG.
pub fn put_targets(mime: &str, bytes_are_png: bool) -> Vec<&'static str> {
    match own_target(mime) {
        Some(own) if !bytes_are_png => vec![own, PNG],
        _ => vec![PNG],
    }
}

/// Whether `bytes` start as a PNG does.
pub fn is_png(bytes: &[u8]) -> bool {
    bytes.starts_with(b"\x89PNG\r\n\x1a\n")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn png_is_read_as_it_is() {
        assert_eq!(pick(&["TARGETS", "image/png", "image/jpeg"]), Some(Pick::Png(PNG)));
        assert_eq!(pick(&["Image/PNG"]), Some(Pick::Png(PNG)));
    }

    #[test]
    fn another_image_type_is_decoded() {
        assert_eq!(pick(&["TARGETS", "image/bmp"]), Some(Pick::Decode));
        assert_eq!(pick(&["image/jpeg", "text/plain"]), Some(Pick::Decode));
    }

    #[test]
    fn no_picture_no_read() {
        assert_eq!(pick(&["TARGETS", "text/plain;charset=utf-8", "UTF8_STRING"]), None);
        assert_eq!(pick::<&str>(&[]), None);
    }

    #[test]
    fn a_hung_owner_is_not_waited_out_for_long() {
        // A read that times out counts as no picture and is not retried,
        // so one paste waits at most this long for a silent owner.
        assert!(READ_TIMEOUT_MS > RETRY_MS);
        assert!(READ_TIMEOUT_MS <= 5_000);
    }

    #[test]
    fn png_signature() {
        assert!(is_png(b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR"));
        assert!(!is_png(b"GIF89a"));
        assert!(!is_png(b""));
    }

    #[test]
    fn a_copied_png_is_offered_as_it_is() {
        assert_eq!(put_targets("image/png", true), vec![PNG]);
        // Bytes that are a PNG whatever the page called them.
        assert_eq!(put_targets("image/jpeg", true), vec![PNG]);
        assert_eq!(put_targets("", true), vec![PNG]);
    }

    #[test]
    fn a_copied_jpeg_gif_or_webp_keeps_its_own_bytes_beside_the_png() {
        assert_eq!(put_targets("image/jpeg", false), vec!["image/jpeg", PNG]);
        assert_eq!(put_targets("IMAGE/JPG; foo=bar", false), vec!["image/jpeg", PNG]);
        assert_eq!(put_targets(" image/gif ", false), vec!["image/gif", PNG]);
        assert_eq!(put_targets("image/webp", false), vec!["image/webp", PNG]);
    }

    #[test]
    fn another_type_is_offered_as_the_png_alone() {
        assert_eq!(put_targets("image/bmp", false), vec![PNG]);
        assert_eq!(put_targets("", false), vec![PNG]);
        assert_eq!(own_target("image/png"), None);
        assert_eq!(own_target("text/plain"), None);
    }

    #[test]
    fn a_camera_photo_is_within_the_decode_bounds() {
        // A 50 MP phone photo (8160 x 6120), decoded as RGBA.
        assert!(8160 <= PUT_MAX_SIDE && 6120 <= PUT_MAX_SIDE);
        assert!(8160u64 * 6120 * 4 <= PUT_MAX_ALLOC);
    }

    #[test]
    fn only_the_four_kinds_of_picture_within_bounds_are_decoded_to_be_copied() {
        assert_eq!(sniff(b"\x89PNG\r\n\x1a\n...."), Some("image/png"));
        assert_eq!(sniff(&[0xff, 0xd8, 0xff, 0xe0, 0, 0]), Some("image/jpeg"));
        assert_eq!(sniff(b"GIF89a.."), Some("image/gif"));
        assert_eq!(sniff(b"RIFF\0\0\0\0WEBPVP8 "), Some("image/webp"));
        // TIFF, PDF, HEIC, BMP, nothing: not handed over.
        for other in [&b"II*\0...."[..], b"MM\0*", b"%PDF-1.7", b"\0\0\0\x18ftypheic", b"BM....", b"", b"RIFF\0\0\0\0AVI "] {
            assert_eq!(sniff(other), None, "{other:?}");
        }
        assert!(size_ok(8160, 6120) && size_ok(1, 1));
        assert!(!size_ok(0, 10) && !size_ok(PUT_MAX_SIDE + 1, 1) && !size_ok(1, PUT_MAX_SIDE + 1));
        assert!(!size_ok(PUT_MAX_SIDE, PUT_MAX_SIDE), "16384 x 16384 x 4 is past the allocation bound");
    }
}
