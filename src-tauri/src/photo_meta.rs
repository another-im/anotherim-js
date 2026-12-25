//! A picture without what was written beside it (issue #308): the page's
//! `ui/src/protocol/photo-meta.ts` in Rust, for a file the shell holds by its
//! path (another app's share on Android, a large drop on the desktop), whose
//! bytes the page never has. What is kept and what goes is told there; both
//! are tested against `ui/test/fixtures/photo-meta.json`.

/// What became of a picture.
#[derive(Debug, PartialEq)]
pub enum Mended {
    /// Nothing in it to drop, or no picture that holds such data.
    Same,
    /// It may well hold it, and cannot be mended here.
    Unread,
    Clean(Vec<u8>),
}

pub fn mend(b: &[u8]) -> Mended {
    let mended = if b.starts_with(&[0xff, 0xd8, 0xff]) {
        jpeg(b)
    } else if b.starts_with(PNG) {
        png(b)
    } else if is_webp(b) {
        webp(b)
    } else if is_gif(b) {
        gif(b)
    } else if is_raw(b) || (is_heif(b) && (holds(b, b"Exif") || holds(b, b"rdf+xml"))) {
        None
    } else {
        return Mended::Same;
    };
    match mended {
        None => Mended::Unread,
        Some(out) if out == b => Mended::Same,
        Some(out) => Mended::Clean(out),
    }
}

const PNG: &[u8] = b"\x89PNG\r\n\x1a\n";

fn is_webp(b: &[u8]) -> bool {
    b.starts_with(b"RIFF") && b.get(8..12) == Some(b"WEBP")
}

fn is_gif(b: &[u8]) -> bool {
    b.starts_with(b"GIF87a") || b.starts_with(b"GIF89a")
}

/// TIFF and the raws made of it, Olympus', Panasonic's and Fujifilm's, PSD, JPEG 2000, JPEG XL.
fn is_raw(b: &[u8]) -> bool {
    [&b"II*\0"[..], b"MM\0*", b"IIRO", b"IIRS", b"MMOR", b"IIU\0", b"8BPS", b"FUJIFILM", b"\0\0\0\x0c", b"\xff\x0a"].iter().any(|m| b.starts_with(m))
}

/// HEIC, AVIF: by the brands the file names itself with.
fn is_heif(b: &[u8]) -> bool {
    const BRANDS: [&[u8]; 14] =
        [b"heic", b"heix", b"heim", b"heis", b"hevc", b"hevx", b"hevm", b"hevs", b"mif1", b"mif2", b"msf1", b"avif", b"avis", b"crx "];
    if b.get(4..8) != Some(b"ftyp") {
        return false;
    }
    let end = (u32be(b, 0).unwrap_or(0) as usize).min(136).min(b.len());
    b.get(8..end).is_some_and(|names| names.chunks_exact(4).any(|n| BRANDS.contains(&n)))
}

fn holds(b: &[u8], word: &[u8]) -> bool {
    b.windows(word.len()).any(|w| w == word)
}

fn jpeg(b: &[u8]) -> Option<Vec<u8>> {
    let mut out = Vec::with_capacity(b.len());
    out.extend_from_slice(&b[..2]);
    let mut at = 2;
    let (mut exif, mut drawn) = (false, false);
    loop {
        // Cut short within its scans: every decoder shows what there is of it.
        if drawn && at >= b.len() {
            return Some(out);
        }
        let start = at;
        if b.get(at) != Some(&0xff) {
            return None;
        }
        while b.get(at) == Some(&0xff) {
            at += 1;
        }
        let m = *b.get(at)?;
        at += 1;
        match m {
            0 | 0xd8 => return None,
            0xd9 => {
                out.extend_from_slice(&b[start..at]);
                return drawn.then_some(out);
            }
            0x01 | 0xd0..=0xd7 => {
                out.extend_from_slice(&b[start..at]);
                continue;
            }
            _ => {}
        }
        let size = u16be(b, at)? as usize;
        let end = at + size;
        if size < 2 || end > b.len() {
            return None;
        }
        let body = &b[at + 2..end];
        at = end;
        if m == 0xda {
            at = scan_end(b, end);
            drawn = true;
            out.extend_from_slice(&b[start..at]);
        } else if m == 0xe1 && !exif && body.starts_with(b"Exif\0\0") {
            exif = true;
            let turn = orientation(&body[6..]);
            if turn != 1 {
                out.extend_from_slice(&[0xff, 0xe1, 0, 34]);
                out.extend_from_slice(b"Exif\0\0");
                out.extend_from_slice(&upright(turn));
            }
        } else if match m {
            0xe0 => body.starts_with(b"JFIF\0"),
            0xe2 => body.starts_with(b"ICC_PROFILE\0"),
            0xee => body.starts_with(b"Adobe"),
            _ => !(0xe0..=0xef).contains(&m) && m != 0xfe,
        } {
            out.extend_from_slice(&b[start..end]);
        }
    }
}

/// Where the scan's data ends: at the next marker that is neither a stuffed FF nor a restart.
fn scan_end(b: &[u8], from: usize) -> usize {
    let mut at = from;
    while let Some(n) = b.get(at..).and_then(|rest| rest.iter().position(|&x| x == 0xff)) {
        at += n;
        let mut m = at + 1;
        while b.get(m) == Some(&0xff) {
            m += 1;
        }
        match b.get(m) {
            None => break,
            Some(0 | 0xd0..=0xd7) => at = m + 1,
            Some(_) => return at,
        }
    }
    b.len()
}

fn png(b: &[u8]) -> Option<Vec<u8>> {
    /// The ancillary chunks a picture is drawn with; a critical one (a capital first letter) stays whatever it is.
    const KEEP: [&[u8]; 17] = [
        b"tRNS", b"cHRM", b"gAMA", b"iCCP", b"sBIT", b"sRGB", b"cICP", b"mDCV", b"mDCv", b"cLLI", b"cLLi", b"bKGD", b"hIST", b"pHYs", b"acTL", b"fcTL",
        b"fdAT",
    ];
    let mut out = Vec::with_capacity(b.len());
    out.extend_from_slice(PNG);
    let mut at = 8;
    let mut exif = false;
    loop {
        let size = u32be(b, at)? as usize;
        let kind = b.get(at + 4..at + 8)?;
        let data = at + 8;
        let end = data.checked_add(size)?.checked_add(4)?;
        if end > b.len() || !kind.iter().all(u8::is_ascii_alphabetic) {
            return None;
        }
        let body = &b[data..end - 4];
        match kind {
            b"IEND" => {
                out.extend_from_slice(&b[at..end]);
                return Some(out);
            }
            b"eXIf" => {
                let turn = if exif { 1 } else { orientation(body) };
                exif = true;
                if turn != 1 {
                    chunk(&mut out, b"eXIf", &upright(turn));
                }
            }
            b"iCCP" => {
                let nul = body.iter().position(|&x| x == 0)?;
                if common_profile(&body[..nul]) {
                    out.extend_from_slice(&b[at..end]);
                } else {
                    chunk(&mut out, b"iCCP", &[b"icc", &body[nul..]].concat());
                }
            }
            _ if kind[0].is_ascii_uppercase() || KEEP.contains(&kind) => out.extend_from_slice(&b[at..end]),
            _ => {}
        }
        at = end;
    }
}

/// Whether a colour profile's name is one they commonly go by: any other may be a person's or a machine's.
fn common_profile(name: &[u8]) -> bool {
    let Ok(name) = std::str::from_utf8(name) else { return false };
    let name = name.to_ascii_lowercase();
    if ["icc", "icc profile", "icc_profile", "icc-profile", "photoshop icc profile"].contains(&name.as_str()) {
        return true;
    }
    let digits_after = |s: &str| {
        let s = s.strip_prefix('.').unwrap_or(s);
        s.strip_prefix(' ').unwrap_or(s).starts_with(|c: char| c.is_ascii_digit())
    };
    let known = [
        "srgb", "adobergb", "adobe rgb", "displayp3", "display p3", "display-p3", "dcip3", "dci p3", "dci-p3", "prophoto", "gray", "grey", "apple rgb", "kcgcolorspace",
    ]
    .iter()
    .any(|k| name.starts_with(k))
        || ["rec", "bt"].iter().any(|k| name.strip_prefix(k).is_some_and(digits_after));
    known && name.chars().all(|c| c.is_ascii_alphanumeric() || "_ .()-".contains(c))
}

fn chunk(out: &mut Vec<u8>, kind: &[u8], data: &[u8]) {
    out.extend_from_slice(&(data.len() as u32).to_be_bytes());
    let from = out.len();
    out.extend_from_slice(kind);
    out.extend_from_slice(data);
    let crc = crc32(&out[from..]);
    out.extend_from_slice(&crc.to_be_bytes());
}

fn crc32(b: &[u8]) -> u32 {
    !b.iter().fold(!0u32, |c, &x| (0..8).fold(c ^ u32::from(x), |c, _| if c & 1 == 1 { (c >> 1) ^ 0xedb8_8320 } else { c >> 1 }))
}

fn webp(b: &[u8]) -> Option<Vec<u8>> {
    const KEEP: [&[u8]; 7] = [b"VP8X", b"VP8 ", b"VP8L", b"ALPH", b"ANIM", b"ANMF", b"ICCP"];
    const EXIF_XMP: u8 = 0x0c;
    let total = 8usize.checked_add(u32le(b, 4)? as usize)?;
    if total > b.len() {
        return None;
    }
    let mut out = Vec::with_capacity(total);
    out.extend_from_slice(&b[..12]);
    // Where VP8X's flags are in `out`.
    let mut flags = None;
    let (mut exif, mut turn, mut kept) = (false, 1, false);
    let mut at = 12;
    while at < total {
        let kind = b.get(at..at + 4)?;
        let end = (at + 8).checked_add(u32le(b, at + 4)? as usize)?;
        if end > total {
            return None;
        }
        // A chunk of an odd length has a byte after it, which some leave out at the very end.
        let next = (end + (end & 1)).min(total);
        if KEEP.contains(&kind) {
            if kind != b"VP8X" {
                kept = true;
            } else if flags.is_none() {
                if next - at < 18 {
                    return None;
                }
                flags = Some(out.len() + 8);
            }
            out.extend_from_slice(&b[at..next]);
            if end & 1 == 1 && next == end {
                out.push(0);
            }
        } else if kind == b"EXIF" && !exif {
            exif = true;
            let body = &b[at + 8..next];
            turn = if flags.is_some() { orientation(body.strip_prefix(b"Exif\0\0").unwrap_or(body)) } else { 1 };
            if turn != 1 {
                let tiff = upright(turn);
                out.extend_from_slice(b"EXIF");
                out.extend_from_slice(&(tiff.len() as u32).to_le_bytes());
                out.extend_from_slice(&tiff);
            }
        }
        at = next;
    }
    if !kept {
        return None;
    }
    if let Some(f) = flags {
        out[f] = (out[f] & !EXIF_XMP) | if turn == 1 { 0 } else { 0x08 };
    }
    let size = (out.len() - 8) as u32;
    out[4..8].copy_from_slice(&size.to_le_bytes());
    Some(out)
}

fn gif(b: &[u8]) -> Option<Vec<u8>> {
    let mut at = 13 + palette(*b.get(10)?);
    let mut out = Vec::with_capacity(b.len());
    out.extend_from_slice(b.get(..at)?);
    let mut drawn = false;
    loop {
        // Many end without the trailer.
        if drawn && at == b.len() {
            return Some(out);
        }
        let start = at;
        match *b.get(at)? {
            0x3b => {
                out.push(0x3b);
                return Some(out);
            }
            0x2c => {
                at = blocks(b, at + 11 + palette(*b.get(at + 9)?))?;
                drawn = true;
                out.extend_from_slice(&b[start..at]);
            }
            0x21 => {
                let label = *b.get(at + 1)?;
                at = blocks(b, at + 2)?;
                let app = b.get(start + 3..start + 14).unwrap_or_default();
                if label != 0xfe && (label != 0xff || [&b"NETSCAPE2.0"[..], b"ANIMEXTS1.0", b"ICCRGBG1012"].contains(&app)) {
                    out.extend_from_slice(&b[start..at]);
                }
            }
            _ => return None,
        }
    }
}

fn palette(flags: u8) -> usize {
    if flags & 0x80 == 0 { 0 } else { 3 << ((flags & 7) + 1) }
}

/// The end of a run of GIF sub-blocks.
fn blocks(b: &[u8], mut at: usize) -> Option<usize> {
    loop {
        let n = *b.get(at)? as usize;
        at += 1 + n;
        if at > b.len() {
            return None;
        }
        if n == 0 {
            return Some(at);
        }
    }
}

/// The orientation a TIFF block names, 1 (upright) where it names none.
fn orientation(t: &[u8]) -> u8 {
    let find = || {
        let le = match t.get(..2)? {
            b"II" => true,
            b"MM" => false,
            _ => return None,
        };
        let short = |at: usize| Some(if le { u16be(t, at)?.swap_bytes() } else { u16be(t, at)? });
        let long = |at: usize| if le { u32le(t, at) } else { u32be(t, at) };
        if short(2)? != 42 {
            return None;
        }
        let ifd = long(4)? as usize;
        for i in 0..short(ifd)? as usize {
            let at = ifd + 2 + i * 12;
            t.get(at..at + 12)?;
            if short(at)? == 0x0112 {
                return (short(at + 2)? == 3).then(|| short(at + 8))?;
            }
        }
        None
    };
    match find() {
        Some(turn @ 1..=8) => turn as u8,
        _ => 1,
    }
}

/// A TIFF block of an orientation alone.
fn upright(turn: u8) -> [u8; 26] {
    [0x4d, 0x4d, 0, 42, 0, 0, 0, 8, 0, 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, turn, 0, 0, 0, 0, 0, 0]
}

fn u16be(b: &[u8], at: usize) -> Option<u16> {
    Some(u16::from_be_bytes(b.get(at..at.checked_add(2)?)?.try_into().ok()?))
}

fn u32be(b: &[u8], at: usize) -> Option<u32> {
    Some(u32::from_be_bytes(b.get(at..at.checked_add(4)?)?.try_into().ok()?))
}

fn u32le(b: &[u8], at: usize) -> Option<u32> {
    u32be(b, at).map(u32::swap_bytes)
}

#[cfg(test)]
mod tests {
    use super::*;
    use base64::{Engine, engine::general_purpose::STANDARD};
    use image::GenericImageView;

    /// The page's own cases, byte for byte, and the pixels both ways.
    #[test]
    fn the_pages_files_come_out_as_the_page_makes_them() {
        let cases: serde_json::Value = serde_json::from_str(include_str!("../../ui/test/fixtures/photo-meta.json")).unwrap();
        let bytes = |v: &serde_json::Value| STANDARD.decode(v.as_str().unwrap()).unwrap();
        let mut drawn = 0;
        for c in cases.as_array().unwrap() {
            let name = c["name"].as_str().unwrap();
            let file = bytes(&c["in"]);
            let want = match c["out"].as_str().unwrap() {
                "same" => Mended::Same,
                "unread" => Mended::Unread,
                _ => Mended::Clean(bytes(&c["out"])),
            };
            let got = mend(&file);
            assert!(got == want, "{name}");
            if let Mended::Clean(out) = got {
                assert_eq!(mend(&out), Mended::Same, "{name}: mended once is mended");
                if let (Ok(a), Ok(b)) = (image::load_from_memory(&file), image::load_from_memory(&out)) {
                    assert_eq!(a.dimensions(), b.dimensions(), "{name}");
                    assert!(a.as_bytes() == b.as_bytes(), "{name}: the pixels stand");
                    drawn += 1;
                }
            }
            // Cut anywhere, a word damaged anywhere: an answer, never a panic.
            for n in 0..file.len().min(400) {
                let _ = mend(&file[..n]);
                let mut bad = file.clone();
                bad[n] ^= 0xff;
                let _ = mend(&bad);
            }
        }
        assert!(drawn >= 8, "{drawn} drawn");
    }
}
