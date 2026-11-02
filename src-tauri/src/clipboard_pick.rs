//! Which of the clipboard's targets the picture is read from (`clipboard.rs`).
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
}
