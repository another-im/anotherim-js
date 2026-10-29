use super::*;
use image::codecs::png::PngEncoder;
use image::{ImageEncoder, RgbaImage};

macro_rules! fixture {
    ($name:literal) => {
        include_bytes!(concat!(env!("CARGO_MANIFEST_DIR"), "/tests/stickers/", $name)).as_slice()
    };
}

/// The WebP `convert` wrote, decoded back.
fn decode(webp: &[u8]) -> RgbaImage {
    assert!(webp.starts_with(b"RIFF") && &webp[8..12] == b"WEBP", "not a WebP");
    // Lossless: VP8L, never VP8 (lossy).
    assert_eq!(&webp[12..16], b"VP8L", "not lossless");
    image::load_from_memory_with_format(webp, ImageFormat::WebP).expect("a WebP image reads back").to_rgba8()
}

fn png(img: &RgbaImage) -> Vec<u8> {
    let mut out = Vec::new();
    PngEncoder::new(&mut out).write_image(img.as_raw(), img.width(), img.height(), image::ExtendedColorType::Rgba8).unwrap();
    out
}

fn jpeg(img: &image::RgbImage) -> Vec<u8> {
    let mut out = Vec::new();
    image::codecs::jpeg::JpegEncoder::new_with_quality(&mut out, 95).encode_image(img).unwrap();
    out
}

#[test]
fn fitted_keeps_small_and_fits_large() {
    assert_eq!(fitted(1, 1), (1, 1));
    assert_eq!(fitted(512, 300), (512, 300));
    assert_eq!(fitted(1024, 512), (512, 256));
    assert_eq!(fitted(300, 900), (171, 512));
    // A sliver keeps a pixel.
    assert_eq!(fitted(8192, 1), (512, 1));
    assert_eq!(fitted(8192, 8192), (512, 512));
}

#[test]
fn small_png_is_lossless() {
    let mut img = RgbaImage::new(7, 5);
    for (x, y, p) in img.enumerate_pixels_mut() {
        *p = Rgba([(x * 30) as u8, (y * 50) as u8, 99, if x == 0 { 0 } else { 200 }]);
    }
    let back = decode(&convert(&png(&img)).unwrap());
    assert_eq!(back.dimensions(), (7, 5));
    for (a, b) in img.pixels().zip(back.pixels()) {
        if a.0[3] == 0 {
            assert_eq!(b.0[3], 0);
        } else {
            assert_eq!(a, b);
        }
    }
}

#[test]
fn large_png_is_fitted_without_dark_fringes() {
    // White on the right half, fully transparent black on the left.
    let img = RgbaImage::from_fn(1500, 900, |x, _| if x >= 750 { Rgba([255, 255, 255, 255]) } else { Rgba([0, 0, 0, 0]) });
    let back = decode(&convert(&png(&img)).unwrap());
    assert_eq!(back.dimensions(), (512, 307));
    for p in back.pixels() {
        if p.0[3] > 0 {
            assert!(p.0[0] >= 250 && p.0[1] >= 250 && p.0[2] >= 250, "a fringe pixel {p:?}");
        }
    }
    assert_eq!(back.get_pixel(0, 0).0[3], 0);
    assert_eq!(back.get_pixel(511, 306).0, [255, 255, 255, 255]);
}

#[test]
fn very_large_png_goes_through_the_box_step() {
    // 4100 wide: k = 4, the box average first, then Lanczos.
    let img = RgbaImage::from_fn(4100, 600, |x, _| if x % 2 == 0 { Rgba([255, 0, 0, 255]) } else { Rgba([0, 0, 255, 255]) });
    let back = decode(&convert(&png(&img)).unwrap());
    assert_eq!(back.dimensions(), (512, 75));
    let p = back.get_pixel(256, 37).0;
    // Stripes average to purple.
    assert!((110..=145).contains(&p[0]) && (110..=145).contains(&p[2]) && p[1] < 10, "{p:?}");
}

#[test]
fn opaque_jpeg_is_rgb_webp() {
    let img = image::RgbImage::from_pixel(40, 30, image::Rgb([10, 200, 30]));
    let webp = convert(&jpeg(&img)).unwrap();
    let back = decode(&webp);
    assert_eq!(back.dimensions(), (40, 30));
    let p = back.get_pixel(20, 15).0;
    assert!(p[3] == 255 && p[1] > 180 && p[0] < 40, "{p:?}");
}

#[test]
fn cmyk_jpeg() {
    let back = decode(&convert(fixture!("cmyk.jpg")).unwrap());
    assert_eq!(back.dimensions(), (16, 8));
    let p = back.get_pixel(8, 4).0;
    // Saved as C0 M255 Y255 K0: red.
    assert!(p[0] > 200 && p[1] < 60 && p[2] < 60 && p[3] == 255, "{p:?}");
}

#[test]
fn sixteen_bit_pngs() {
    let back = decode(&convert(fixture!("gray16.png")).unwrap());
    assert_eq!(back.dimensions(), (40, 20));
    let p = back.get_pixel(1, 1).0;
    assert!((150..=160).contains(&p[0]) && p[0] == p[1] && p[1] == p[2], "{p:?}");

    let back = decode(&convert(fixture!("rgba16.png")).unwrap());
    assert_eq!(back.dimensions(), (30, 20));
    let p = back.get_pixel(3, 3).0;
    assert!(p[0] == 255 && p[1] == 0 && p[2] == 0 && (126..=129).contains(&p[3]), "{p:?}");
}

#[test]
fn palette_with_trns() {
    let back = decode(&convert(fixture!("palette_trns.png")).unwrap());
    assert_eq!(back.dimensions(), (20, 20));
    assert_eq!(back.get_pixel(2, 2).0[3], 0);
    assert_eq!(back.get_pixel(15, 2).0, [0, 200, 0, 255]);
}

#[test]
fn animations_give_their_first_frame() {
    for bytes in [fixture!("animated.gif"), fixture!("animated.webp")] {
        let webp = convert(bytes).unwrap();
        let back = decode(&webp);
        assert_eq!(back.dimensions(), (10, 10));
        let p = back.get_pixel(5, 5).0;
        assert!(p[0] > 240 && p[2] < 15, "not the red first frame: {p:?}");
        // One frame: no animation chunks.
        assert!(!webp.windows(4).any(|w| w == b"ANIM" || w == b"ANMF"));
    }
}

#[test]
fn exif_orientation_is_applied_and_metadata_dropped() {
    let src = fixture!("exif_rot6.jpg");
    assert!(src.windows(4).any(|w| w == b"Exif"));
    let webp = convert(src).unwrap();
    assert!(!webp.windows(4).any(|w| w == b"EXIF" || w == b"Exif" || w == b"ICCP" || w == b"XMP "));
    let back = decode(&webp);
    // Stored 20x10, red left and blue right; orientation 6 turns it a
    // quarter clockwise: 10x20, red on top.
    assert_eq!(back.dimensions(), (10, 20));
    let top = back.get_pixel(5, 2).0;
    let bottom = back.get_pixel(5, 17).0;
    assert!(top[0] > 200 && top[2] < 60, "top {top:?}");
    assert!(bottom[2] > 200 && bottom[0] < 60, "bottom {bottom:?}");
}

#[test]
fn bombs_are_refused_before_decoding() {
    let err = convert(fixture!("bomb_9000.png")).unwrap_err();
    assert!(!err.is_empty());
    let err = convert(fixture!("header_huge.png")).unwrap_err();
    assert!(!err.is_empty());
}

#[test]
fn truncated_files_are_errors() {
    let img = RgbaImage::from_fn(64, 64, |x, y| Rgba([x as u8, y as u8, 7, 255]));
    let full = png(&img);
    for cut in [8, 20, 33, full.len() / 2, full.len() - 13] {
        assert!(convert(&full[..cut]).is_err(), "a PNG cut at {cut}");
    }
    let full = jpeg(&image::RgbImage::from_fn(64, 64, |x, y| image::Rgb([x as u8, y as u8, 7])));
    for cut in [3, 50, full.len() / 3] {
        // A short JPEG may be decoded as far as it goes (zune-jpeg fills
        // the rest), but never panics and never makes a wrong size.
        if let Ok(webp) = convert(&full[..cut]) {
            assert_eq!(decode(&webp).dimensions(), (64, 64));
        }
    }
    for bytes in [fixture!("animated.gif"), fixture!("cmyk.jpg"), fixture!("animated.webp")] {
        let _ = convert(&bytes[..bytes.len() / 2]);
    }
}

#[test]
fn oversize_input_is_refused() {
    let mut big = png(&RgbaImage::new(2, 2));
    big.resize(MAX_INPUT + 1, 0);
    assert!(convert(&big).unwrap_err().contains("at most"));
}

#[test]
fn non_images_are_refused() {
    assert!(convert(b"").is_err());
    assert!(convert(b"<svg xmlns='http://www.w3.org/2000/svg'/>").is_err());
    assert!(convert(b"BM\x00\x00\x00\x00").is_err());
    assert!(convert(b"\x00\x00\x00\x1cftypavif").is_err());
    assert!(convert(&[0u8; 100]).is_err());
    assert!(convert(b"RIFF\x00\x00\x00\x00WAVE").is_err());
}

#[test]
fn guarded_answers_and_times_out() {
    let ok = convert_guarded(png(&RgbaImage::new(3, 3)), TIMEOUT).unwrap();
    assert!(ok.starts_with(b"RIFF"));
    assert!(convert_guarded(b"nope".to_vec(), TIMEOUT).is_err());
    let big = png(&RgbaImage::from_fn(3000, 3000, |x, y| Rgba([x as u8, y as u8, (x ^ y) as u8, 255])));
    assert_eq!(convert_guarded(big, Duration::from_nanos(1)).unwrap_err(), "the conversion took too long");
}

mod props {
    use super::*;
    use proptest::prelude::*;

    proptest! {
        #![proptest_config(ProptestConfig::with_cases(256))]

        /// Any bytes at all: an answer, never a panic.
        #[test]
        fn arbitrary_bytes(bytes in proptest::collection::vec(any::<u8>(), 0..2048)) {
            let _ = convert(&bytes);
        }

        /// The fixtures with a few bytes changed: an answer, never a panic,
        /// and a picture when it is one is at most the target in size.
        #[test]
        fn mutated_fixtures(which in 0usize..8, edits in proptest::collection::vec((any::<prop::sample::Index>(), any::<u8>()), 1..8)) {
            let fixtures: [&[u8]; 8] = [
                fixture!("cmyk.jpg"), fixture!("gray16.png"), fixture!("rgba16.png"), fixture!("palette_trns.png"),
                fixture!("animated.gif"), fixture!("animated.webp"), fixture!("exif_rot6.jpg"), fixture!("header_huge.png"),
            ];
            let mut bytes = fixtures[which].to_vec();
            for (at, b) in edits {
                let i = at.index(bytes.len());
                bytes[i] = b;
            }
            if let Ok(webp) = convert(&bytes) {
                let (w, h) = decode(&webp).dimensions();
                prop_assert!(w <= TARGET && h <= TARGET);
            }
        }

        /// A small picture comes back pixel for pixel (fully transparent
        /// pixels as transparent).
        #[test]
        fn small_round_trip(w in 1u32..24, h in 1u32..24, seed in any::<u64>()) {
            let mut s = seed;
            let img = RgbaImage::from_fn(w, h, |_, _| {
                s = s.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
                let [r, g, b, a, ..] = s.to_le_bytes();
                Rgba([r, g, b, a])
            });
            let back = decode(&convert(&png(&img)).unwrap());
            prop_assert_eq!(back.dimensions(), (w, h));
            for (a, b) in img.pixels().zip(back.pixels()) {
                if a.0[3] == 0 { prop_assert_eq!(b.0[3], 0); } else { prop_assert_eq!(a, b); }
            }
        }
    }
}
