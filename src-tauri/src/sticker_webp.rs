//! A picture made into a sticker: decoded, fitted into 512 px on its longer
//! side and written as lossless WebP (the user, 2026-10-29: "I guess stickers
//! should go to webP when we save it"), before the page hands it to
//! `stickers add_files` or `stickers create_pack`. The host's work, not
//! libtacky's (image work is the host's, 2026-09-29).
//!
//! Pure Rust throughout: the `image` crate's PNG, JPEG (zune-jpeg), GIF and
//! WebP decoders and image-webp's lossless encoder, no libpng, libjpeg or
//! libwebp. The bytes are someone's file, so:
//!
//! - at most [`MAX_INPUT`] of them are read;
//! - the format is told by the magic bytes alone, and only those four are
//!   taken (no SVG, nothing else);
//! - the header is read first and a picture past [`MAX_SIDE`] either way is
//!   refused before anything is decoded, and the decoder's allocations are
//!   held under [`MAX_ALLOC`] (decompression bombs);
//! - an animation gives its first frame (static stickers in this line);
//! - the EXIF orientation is applied, and nothing of the source's metadata
//!   (EXIF, ICC, XMP, text chunks) is carried over;
//! - [`convert_guarded`] runs it on a thread of its own with a clock and
//!   catches a panic, and the command runs off the UI thread.
//!
//! Any failure is an error the page answers by keeping the original file:
//! a sticker is never lost to its conversion.

use std::io::Cursor;
use std::time::Duration;

use image::imageops::FilterType;
use image::{DynamicImage, GenericImageView, ImageBuffer, ImageDecoder, ImageFormat, ImageReader, Limits, Rgba};

/// The most bytes a picture may have to be converted.
pub const MAX_INPUT: usize = 10 * 1024 * 1024;
/// The widest and the tallest picture decoded.
pub const MAX_SIDE: u32 = 8192;
/// What the decoder may allocate at once.
pub const MAX_ALLOC: u64 = 256 * 1024 * 1024;
/// The longer side of a sticker.
pub const TARGET: u32 = 512;
/// How long a conversion may take before the original is kept.
pub const TIMEOUT: Duration = Duration::from_secs(30);

/// The formats taken, by their magic bytes.
fn format_of(bytes: &[u8]) -> Option<ImageFormat> {
    if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        Some(ImageFormat::Png)
    } else if bytes.starts_with(b"\xff\xd8\xff") {
        Some(ImageFormat::Jpeg)
    } else if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") {
        Some(ImageFormat::Gif)
    } else if bytes.len() >= 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        Some(ImageFormat::WebP)
    } else {
        None
    }
}

/// The size a `w` x `h` picture is written at: fitted into [`TARGET`] on
/// its longer side, never enlarged.
pub fn fitted(w: u32, h: u32) -> (u32, u32) {
    let long = w.max(h);
    if long <= TARGET {
        return (w, h);
    }
    let scale = |side: u32| ((u64::from(side) * u64::from(TARGET) + u64::from(long) / 2) / u64::from(long)).max(1) as u32;
    (scale(w), scale(h))
}

/// `bytes` as a lossless WebP sticker, or why not.
pub fn convert(bytes: &[u8]) -> Result<Vec<u8>, String> {
    if bytes.is_empty() {
        return Err("empty".into());
    }
    if bytes.len() > MAX_INPUT {
        return Err(format!("{} bytes, at most {MAX_INPUT}", bytes.len()));
    }
    let format = format_of(bytes).ok_or("not a PNG, JPEG, GIF or WebP picture")?;
    let mut limits = Limits::default();
    limits.max_image_width = Some(MAX_SIDE);
    limits.max_image_height = Some(MAX_SIDE);
    limits.max_alloc = Some(MAX_ALLOC);
    let mut reader = ImageReader::with_format(Cursor::new(bytes), format);
    reader.limits(limits);
    // The header alone, here: the size is known before a pixel is decoded.
    let mut decoder = reader.into_decoder().map_err(|e| e.to_string())?;
    let (w, h) = decoder.dimensions();
    if w == 0 || h == 0 {
        return Err("no pixels".into());
    }
    if w > MAX_SIDE || h > MAX_SIDE {
        return Err(format!("{w}x{h}, at most {MAX_SIDE}x{MAX_SIDE}"));
    }
    if decoder.total_bytes() > MAX_ALLOC {
        return Err(format!("{w}x{h} needs {} bytes decoded, at most {MAX_ALLOC}", decoder.total_bytes()));
    }
    let orientation = decoder.orientation().ok();
    let mut img = DynamicImage::from_decoder(decoder).map_err(|e| e.to_string())?;
    if let Some(o) = orientation {
        img.apply_orientation(o);
    }
    let rgba = fit(&img);
    drop(img);
    encode(&rgba)
}

/// The picture at its sticker size, in 8-bit RGBA.
fn fit(img: &DynamicImage) -> ImageBuffer<Rgba<u8>, Vec<u8>> {
    let (w, h) = img.dimensions();
    let (tw, th) = fitted(w, h);
    if (tw, th) == (w, h) {
        return img.to_rgba8();
    }
    // A box average by a whole factor first, down to no less than twice
    // the target, so a big photo never needs a float copy at full size;
    // then Lanczos the rest of the way. Both on premultiplied colour, so
    // transparent pixels do not bleed their (often black) colour into the
    // edges they share with opaque ones.
    let k = (w.max(h) / (2 * TARGET)).max(1);
    let small = match img {
        DynamicImage::ImageRgba8(b) => reduce(w, h, k, |x, y| b.get_pixel(x, y).0),
        DynamicImage::ImageRgb8(b) => reduce(w, h, k, |x, y| {
            let [r, g, b] = b.get_pixel(x, y).0;
            [r, g, b, 255]
        }),
        _ => reduce(w, h, k, |x, y| img.get_pixel(x, y).0),
    };
    let scaled = image::imageops::resize(&small, tw, th, FilterType::Lanczos3);
    let mut out = ImageBuffer::<Rgba<u8>, Vec<u8>>::new(tw, th);
    for (src, dst) in scaled.pixels().zip(out.pixels_mut()) {
        let [r, g, b, a] = src.0;
        let a = a.clamp(0.0, 1.0);
        let a8 = (a * 255.0).round() as u8;
        dst.0 = if a8 == 0 {
            [0, 0, 0, 0]
        } else {
            let un = |c: f32| ((c / a).clamp(0.0, 1.0) * 255.0).round() as u8;
            [un(r), un(g), un(b), a8]
        };
    }
    out
}

/// A `w` x `h` picture read through `px`, every `k` x `k` block averaged
/// (partial ones at the edges by what they hold), premultiplied, 0..1.
fn reduce(w: u32, h: u32, k: u32, px: impl Fn(u32, u32) -> [u8; 4]) -> ImageBuffer<Rgba<f32>, Vec<f32>> {
    let (bw, bh) = (w.div_ceil(k), h.div_ceil(k));
    let mut out = ImageBuffer::<Rgba<f32>, Vec<f32>>::new(bw, bh);
    let mut sums = vec![[0f64; 4]; bw as usize];
    for by in 0..bh {
        sums.iter_mut().for_each(|s| *s = [0.0; 4]);
        let rows = (by * k)..((by + 1) * k).min(h);
        let nrows = rows.len() as f64;
        for y in rows {
            for x in 0..w {
                let [r, g, b, a] = px(x, y);
                let a = f64::from(a) / 255.0;
                let s = &mut sums[(x / k) as usize];
                s[0] += f64::from(r) / 255.0 * a;
                s[1] += f64::from(g) / 255.0 * a;
                s[2] += f64::from(b) / 255.0 * a;
                s[3] += a;
            }
        }
        for (bx, s) in sums.iter().enumerate() {
            let cols = (k.min(w - bx as u32 * k)) as f64;
            let n = cols * nrows;
            out.put_pixel(bx as u32, by, Rgba([(s[0] / n) as f32, (s[1] / n) as f32, (s[2] / n) as f32, (s[3] / n) as f32]));
        }
    }
    out
}

/// Lossless WebP of `img`: RGB when every pixel is opaque, RGBA otherwise.
fn encode(img: &ImageBuffer<Rgba<u8>, Vec<u8>>) -> Result<Vec<u8>, String> {
    use image::codecs::webp::WebPEncoder;
    use image::ExtendedColorType;
    let (w, h) = img.dimensions();
    let mut out = Vec::new();
    let enc = WebPEncoder::new_lossless(&mut out);
    if img.pixels().all(|p| p.0[3] == 255) {
        let rgb: Vec<u8> = img.pixels().flat_map(|p| [p.0[0], p.0[1], p.0[2]]).collect();
        enc.encode(&rgb, w, h, ExtendedColorType::Rgb8)
    } else {
        enc.encode(img.as_raw(), w, h, ExtendedColorType::Rgba8)
    }
    .map_err(|e| e.to_string())?;
    Ok(out)
}

/// [`convert`] on a thread of its own: a panic is an error, and so is a
/// conversion still running after `timeout` (the thread is left to finish
/// on its own; the limits above bound what it can cost).
pub fn convert_guarded(bytes: Vec<u8>, timeout: Duration) -> Result<Vec<u8>, String> {
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::Builder::new()
        .name("sticker-webp".into())
        .spawn(move || {
            let got = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| convert(&bytes)));
            let _ = tx.send(got.unwrap_or_else(|_| Err("the conversion panicked".into())));
        })
        .map_err(|e| e.to_string())?;
    match rx.recv_timeout(timeout) {
        Ok(got) => got,
        Err(std::sync::mpsc::RecvTimeoutError::Timeout) => Err("the conversion took too long".into()),
        Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => Err("the conversion stopped".into()),
    }
}

/// The request's picture as a WebP sticker (the page's `stickerWebp`); an
/// error the page answers by keeping the file it has.
#[tauri::command]
pub async fn sticker_webp(request: tauri::ipc::Request<'_>) -> Result<tauri::ipc::Response, String> {
    let bytes = crate::files::body(&request)?;
    if bytes.len() > MAX_INPUT {
        return Err(format!("{} bytes, at most {MAX_INPUT}", bytes.len()));
    }
    let webp = tauri::async_runtime::spawn_blocking(move || convert_guarded(bytes, TIMEOUT))
        .await
        .map_err(|e| e.to_string())??;
    Ok(tauri::ipc::Response::new(webp))
}

#[cfg(test)]
#[path = "sticker_webp_tests.rs"]
mod tests;
