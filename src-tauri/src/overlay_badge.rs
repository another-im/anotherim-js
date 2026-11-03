//! The unread count as the Windows taskbar button's overlay icon (#52):
//! what it says ("1" to "99", then "99+"), and its pixels, a red disc with
//! the count in white, drawn here at run time in a small pixel font so no
//! font or image crate is needed. `badge.rs` hands them to
//! `ITaskbarList3::SetOverlayIcon`; Tauri's `set_badge_count` does nothing
//! on Windows.
//!
//! Plain `std`, so `make test-shell` runs its tests without a webview.

/// The disc's red, the tray dot's (`tray_logic.rs`).
const RED: [u8; 3] = [0xe0, 0x1b, 0x24];

/// The largest count written out; past it the badge says "99+".
pub const MAX_SHOWN: i64 = 99;

/// What the badge says for an unread count: nothing at 0 (the overlay is
/// cleared), the number up to `MAX_SHOWN`, then "99+".
pub fn label(count: i64) -> Option<String> {
    match count {
        n if n <= 0 => None,
        n if n > MAX_SHOWN => Some(format!("{MAX_SHOWN}+")),
        n => Some(n.to_string()),
    }
}

/// Columns and rows of a glyph.
const GLYPH_W: usize = 3;
const GLYPH_H: usize = 5;

/// A glyph's rows, top first, the high of three bits the left column.
fn glyph(c: char) -> Option<[u8; GLYPH_H]> {
    Some(match c {
        '0' => [0b111, 0b101, 0b101, 0b101, 0b111],
        '1' => [0b010, 0b110, 0b010, 0b010, 0b111],
        '2' => [0b111, 0b001, 0b111, 0b100, 0b111],
        '3' => [0b111, 0b001, 0b111, 0b001, 0b111],
        '4' => [0b101, 0b101, 0b111, 0b001, 0b001],
        '5' => [0b111, 0b100, 0b111, 0b001, 0b111],
        '6' => [0b111, 0b100, 0b111, 0b101, 0b111],
        '7' => [0b111, 0b001, 0b010, 0b010, 0b010],
        '8' => [0b111, 0b101, 0b111, 0b101, 0b111],
        '9' => [0b111, 0b101, 0b111, 0b001, 0b111],
        '+' => [0b000, 0b010, 0b111, 0b010, 0b000],
        _ => return None,
    })
}

/// The text's size in font pixels: glyphs side by side, one column apart.
fn text_size(text: &str) -> (usize, usize) {
    let n = text.chars().filter(|c| glyph(*c).is_some()).count();
    if n == 0 {
        return (0, 0);
    }
    (n * GLYPH_W + (n - 1), GLYPH_H)
}

/// How many screen pixels a font pixel takes on a `size` icon: the largest
/// whole number whose text box still fits inside the disc, at least 1.
pub fn scale_for(text: &str, size: u32) -> usize {
    let (w, h) = text_size(text);
    let r = size as f32 / 2.0 - 0.5;
    let mut best = 1;
    for s in 1..=size as usize {
        let (hw, hh) = ((w * s) as f32 / 2.0, (h * s) as f32 / 2.0);
        if hw * hw + hh * hh <= r * r { best = s } else { break }
    }
    best
}

/// How much of the pixel at (`x`, `y`) lies within `r` of (`c`, `c`), 0
/// to 16, sampled on a 4×4 grid.
fn coverage(x: usize, y: usize, c: f32, r: f32) -> u32 {
    let mut n = 0;
    for sy in 0..4 {
        for sx in 0..4 {
            let px = x as f32 + (sx as f32 + 0.5) / 4.0 - c;
            let py = y as f32 + (sy as f32 + 0.5) / 4.0 - c;
            if px * px + py * py <= r * r {
                n += 1;
            }
        }
    }
    n
}

/// The badge as `size`×`size` pixels, BGRA, rows top first, alpha straight
/// (not premultiplied, as an icon's 32-bit colour bits are, the .ico
/// format's and CreateIconIndirect's alike): a top-down 32-bpp DIB
/// section's bytes as they are (badge.rs). A red disc filling the square, `text` centred on it in white.
pub fn render(text: &str, size: u32) -> Vec<u8> {
    let s = size as usize;
    let mut px = vec![0u8; s * s * 4];
    let c = size as f32 / 2.0;
    let r = c - 0.5;
    for y in 0..s {
        for x in 0..s {
            let a = coverage(x, y, c, r) * 255 / 16;
            if a == 0 {
                continue;
            }
            let p = &mut px[(y * s + x) * 4..(y * s + x) * 4 + 4];
            p.copy_from_slice(&[RED[2], RED[1], RED[0], a as u8]);
        }
    }
    let scale = scale_for(text, size);
    let (w, h) = text_size(text);
    let (w, h) = (w * scale, h * scale);
    if w == 0 || w > s || h > s {
        return px;
    }
    let x0 = (s - w) / 2;
    let y0 = (s - h) / 2;
    let mut col = 0;
    for ch in text.chars() {
        let Some(rows) = glyph(ch) else { continue };
        for (gy, bits) in rows.iter().enumerate() {
            for gx in 0..GLYPH_W {
                if bits & (1 << (GLYPH_W - 1 - gx)) == 0 {
                    continue;
                }
                for dy in 0..scale {
                    for dx in 0..scale {
                        let x = x0 + (col + gx) * scale + dx;
                        let y = y0 + gy * scale + dy;
                        let p = &mut px[(y * s + x) * 4..(y * s + x) * 4 + 4];
                        p.copy_from_slice(&[255, 255, 255, 255]);
                    }
                }
            }
        }
        col += GLYPH_W + 1;
    }
    px
}

/// The icon's AND mask, `CreateBitmap`'s monochrome bits: one bit a
/// pixel, rows padded to a 16-bit boundary, all clear, so the colour bits'
/// alpha decides.
pub fn and_mask(size: u32) -> Vec<u8> {
    let s = size as usize;
    vec![0u8; s.div_ceil(16) * 2 * s]
}

#[cfg(test)]
mod tests {
    use super::*;

    fn at(px: &[u8], size: u32, x: usize, y: usize) -> [u8; 4] {
        let i = (y * size as usize + x) * 4;
        [px[i], px[i + 1], px[i + 2], px[i + 3]]
    }

    #[test]
    fn nothing_at_zero_the_number_up_to_99_then_99_plus() {
        assert_eq!(label(0), None);
        assert_eq!(label(-3), None);
        assert_eq!(label(1).as_deref(), Some("1"));
        assert_eq!(label(42).as_deref(), Some("42"));
        assert_eq!(label(99).as_deref(), Some("99"));
        assert_eq!(label(100).as_deref(), Some("99+"));
        assert_eq!(label(4000).as_deref(), Some("99+"));
    }

    #[test]
    fn every_label_character_has_a_glyph() {
        for c in "0123456789+".chars() {
            assert!(glyph(c).is_some(), "{c}");
        }
    }

    #[test]
    fn a_bgra_square_of_the_size_with_clear_corners_and_a_red_rim() {
        for size in [16u32, 20, 24, 32, 48] {
            let px = render("7", size);
            assert_eq!(px.len(), (size * size * 4) as usize);
            assert_eq!(at(&px, size, 0, 0)[3], 0, "corner at {size}");
            assert_eq!(at(&px, size, size as usize - 1, size as usize - 1)[3], 0);
            // Just inside the disc's left edge, on the middle row: red.
            assert_eq!(at(&px, size, 1, size as usize / 2), [RED[2], RED[1], RED[0], 255], "rim at {size}");
        }
    }

    #[test]
    fn the_text_is_white_and_stays_inside_the_disc() {
        for (text, size) in [("1", 16u32), ("8", 16), ("42", 16), ("99+", 16), ("99+", 24), ("5", 32), ("99+", 32)] {
            let px = render(text, size);
            let c = size as f32 / 2.0;
            let mut white = 0;
            for y in 0..size as usize {
                for x in 0..size as usize {
                    if at(&px, size, x, y) == [255, 255, 255, 255] {
                        white += 1;
                        let (dx, dy) = (x as f32 + 0.5 - c, y as f32 + 0.5 - c);
                        assert!(dx * dx + dy * dy <= c * c, "{text} at {size}: ({x},{y}) outside");
                    }
                }
            }
            assert!(white > 0, "{text} at {size} has no text");
        }
    }

    #[test]
    fn one_digit_is_drawn_larger_than_three() {
        assert!(scale_for("8", 16) > scale_for("99+", 16));
        assert_eq!(scale_for("99+", 16), 1);
        assert!(scale_for("99+", 32) >= 2);
    }

    #[test]
    fn the_and_mask_is_word_padded_and_clear() {
        assert_eq!(and_mask(16).len(), 2 * 16);
        assert_eq!(and_mask(20).len(), 4 * 20);
        assert_eq!(and_mask(32).len(), 4 * 32);
        assert!(and_mask(24).iter().all(|b| *b == 0));
    }
}
