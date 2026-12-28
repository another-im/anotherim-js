//! A picture without what was written beside it (issue #308): the page's
//! `ui/src/protocol/photo-meta.ts` in Rust, for a file the shell holds by its
//! path (another app's share on Android, a large drop on the desktop), whose
//! bytes the page never has. What is kept and what goes is told there; both
//! are tested against `ui/test/fixtures/photo-meta.json`.

use std::collections::{HashMap, HashSet};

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
    let in_place = if is_heif(b) {
        heif(b)
    } else if is_tiff(b) {
        tiff(b)
    } else {
        None
    };
    let mended = if in_place.is_some() {
        in_place
    } else if b.starts_with(&[0xff, 0xd8, 0xff]) {
        jpeg(b)
    } else if b.starts_with(PNG) {
        png(b)
    } else if is_webp(b) {
        webp(b)
    } else if is_gif(b) {
        gif(b)
    } else if is_raw(b) || [Some(&b"ftypmif3"[..]), Some(b"ftypcrx ")].contains(&b.get(4..12)) || (is_heif(b) && names_any(b)) {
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

/// TIFF (BigTIFF too) and the raws made of it, Olympus', Panasonic's, Fujifilm's and Sigma's, PSD, JPEG 2000, JPEG XL.
fn is_raw(b: &[u8]) -> bool {
    [&b"II*\0"[..], b"MM\0*", b"IIRO", b"IIRS", b"MMOR", b"IIU\0", b"II+\0", b"MM\0+", b"8BPS", b"FOVb", b"FUJIFILM", b"\0\0\0\x0cjP  ", b"\0\0\0\x0cJXL ", b"\xff\x0a"].iter().any(|m| b.starts_with(m))
}

fn is_tiff(b: &[u8]) -> bool {
    b.starts_with(b"II*\0") || b.starts_with(b"MM\0*")
}

/// HEIC, AVIF: by the brands the file names itself with.
fn is_heif(b: &[u8]) -> bool {
    const BRANDS: [&[u8]; 15] =
        [b"heic", b"heix", b"heim", b"heis", b"hevc", b"hevx", b"hevm", b"hevs", b"mif1", b"mif2", b"mif3", b"msf1", b"avif", b"avis", b"crx "];
    if b.get(4..8) != Some(b"ftyp") {
        return false;
    }
    let end = (u32be(b, 0).unwrap_or(0) as usize).min(136).min(b.len());
    b.get(8..end).is_some_and(|names| names.chunks_exact(4).any(|n| BRANDS.contains(&n)))
}

/// How much of a file's beginning tells its kind ([`looks_picture`]).
pub const HEAD: usize = 136;

/// Whether a file that begins with `head` is a picture [`mend`] has an answer
/// for, whatever type it was given. A bare JPEG XL begins with two bytes
/// anything may, so its name says it too.
pub fn looks_picture(head: &[u8], name: &str) -> bool {
    head.starts_with(&[0xff, 0xd8, 0xff])
        || head.starts_with(PNG)
        || is_webp(head)
        || is_gif(head)
        || is_heif(head)
        || (is_raw(head) && (head[0] != 0xff || name.to_ascii_lowercase().ends_with(".jxl")))
}

/// Whether a HEIC or an AVIF names what may tell of its place or time, or its tracks tell when they were made or changed.
fn names_any(b: &[u8]) -> bool {
    let dated = |at: usize| {
        let to = at + if b.get(at + 4) == Some(&1) { 24 } else { 16 };
        b.get(at + 8..).is_some_and(|rest| rest[..rest.len().min(to - at - 8)].iter().any(|&x| x != 0))
    };
    [&b"Exif"[..], b"rdf+xml", b"udta", b"uuid", b"crtt", b"mdft"].iter().any(|w| holds(b, w))
        || (0..b.len().saturating_sub(3)).any(|at| [b"mvhd", b"tkhd", b"mdhd"].iter().any(|w| &b[at..at + 4] == *w) && dated(at))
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
        } else if m == 0xe0 {
            // JFIF's 14 bytes, the thumbnail's size none; a shorter one no decoder takes for it.
            if body.starts_with(b"JFIF\0") && body.len() >= 14 {
                out.extend_from_slice(&[0xff, 0xe0, 0, 16]);
                out.extend_from_slice(&body[..12]);
                out.extend_from_slice(&[0, 0]);
            }
        } else if m == 0xee {
            // Adobe's 12, the last of them how the colours are told.
            if body.starts_with(b"Adobe") && body.len() >= 12 {
                out.extend_from_slice(&[0xff, 0xee, 0, 14]);
                out.extend_from_slice(&body[..12]);
            }
        } else if match m {
            0xe2 => body.starts_with(b"ICC_PROFILE\0"),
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
            if kind == b"ANMF" {
                webp_frame(&mut out, &b[at + 8..end])?;
                at = next;
                continue;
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

/// A frame of an animation: an ANMF chunk with what the frame is drawn from, nothing else.
fn webp_frame(out: &mut Vec<u8>, b: &[u8]) -> Option<()> {
    out.extend_from_slice(b"ANMF\0\0\0\0");
    let from = out.len();
    out.extend_from_slice(b.get(..16)?);
    let mut at = 16;
    let mut drawn = false;
    while at < b.len() {
        let end = (at + 8).checked_add(u32le(b, at + 4)? as usize)?;
        if end > b.len() {
            return None;
        }
        let next = (end + (end & 1)).min(b.len());
        if [&b"ALPH"[..], b"VP8 ", b"VP8L"].contains(&&b[at..at + 4]) {
            drawn = true;
            out.extend_from_slice(&b[at..next]);
            if end & 1 == 1 && next == end {
                out.push(0);
            }
        }
        at = next;
    }
    let size = (out.len() - from) as u32;
    out[from - 4..from].copy_from_slice(&size.to_le_bytes());
    drawn.then_some(())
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

/// The most boxes, items, extents, directories or strips one file is read for.
const MANY: usize = 1 << 16;

/// A stretch of the file.
type Span = std::ops::Range<usize>;

/// The spans' union, in order.
fn union<'a>(spans: impl IntoIterator<Item = &'a Span>) -> Vec<Span> {
    let mut sorted: Vec<Span> = spans.into_iter().filter(|s| !s.is_empty()).cloned().collect();
    sorted.sort_unstable_by_key(|s| (s.start, s.end));
    let mut all: Vec<Span> = Vec::new();
    for s in sorted {
        match all.last_mut() {
            Some(last) if s.start <= last.end => last.end = last.end.max(s.end),
            _ => all.push(s),
        }
    }
    all
}

/// Whether a span of the one union shares a byte with one of the other.
fn meet(a: &[Span], b: &[Span]) -> bool {
    let (mut i, mut k) = (0, 0);
    while let (Some(x), Some(y)) = (a.get(i), b.get(k)) {
        if x.end <= y.start {
            i += 1;
        } else if y.end <= x.start {
            k += 1;
        } else {
            return true;
        }
    }
    false
}

/// Each of `spans` lies in one of `places`; both are unions.
fn within(spans: &[Span], places: &[Span]) -> bool {
    let mut i = 0;
    spans.iter().all(|s| {
        while places.get(i).is_some_and(|p| p.end < s.end) {
            i += 1;
        }
        places.get(i).is_some_and(|p| p.start <= s.start)
    })
}

/// A picture within the picture (a thumbnail, a JPEG strip, a WebP tile) mended in its own place; what it no longer takes is blank.
fn inner_mend(b: &[u8], out: &mut [u8], s: &Span) -> Option<()> {
    let own = &b[s.clone()];
    let mended = if own.starts_with(&[0xff, 0xd8]) {
        jpeg(own)?
    } else if is_webp(own) {
        webp(own)?
    } else {
        return None;
    };
    if mended.len() > own.len() {
        return None;
    }
    let (drawn, rest) = out[s.clone()].split_at_mut(mended.len());
    drawn.copy_from_slice(&mended);
    rest.fill(0);
    Some(())
}

struct Bmff {
    kind: [u8; 4],
    at: usize,
    body: usize,
    end: usize,
}

/// The box at `at`, none where no whole one fits before `end`.
fn box_at(b: &[u8], at: usize, end: usize) -> Option<Bmff> {
    if end - at < 8 {
        return None;
    }
    let mut size = u64::from(u32be(b, at)?);
    let mut body = at + 8;
    if size == 1 {
        if end - at < 16 {
            return None;
        }
        size = u64::from(u32be(b, body)?) << 32 | u64::from(u32be(b, body + 4)?);
        body += 8;
    } else if size == 0 {
        size = (end - at) as u64;
    }
    let size = usize::try_from(size).ok()?;
    if size < body - at || size > end - at {
        return None;
    }
    Some(Bmff { kind: b[at + 4..at + 8].try_into().ok()?, at, body, end: at + size })
}

fn boxes(b: &[u8], from: usize, end: usize) -> Option<Vec<Bmff>> {
    let mut all = Vec::new();
    let mut at = from;
    while at < end {
        if all.len() == MANY {
            return None;
        }
        let one = box_at(b, at, end)?;
        at = one.end;
        all.push(one);
    }
    Some(all)
}

/// Makes a box one of free space, nothing in it.
fn blank(out: &mut [u8], one: &Bmff) {
    out[one.at + 4..one.at + 8].copy_from_slice(b"free");
    out[one.body..one.end].fill(0);
}

/// Reads on within a box, never past its end.
struct Cursor<'a> {
    b: &'a [u8],
    at: usize,
    end: usize,
}

impl Cursor<'_> {
    fn skip(&mut self, n: usize) -> Option<usize> {
        let at = self.at;
        if n > self.end - at {
            return None;
        }
        self.at += n;
        Some(at)
    }

    /// A number of `n` bytes, 8 at the most.
    fn num(&mut self, n: usize) -> Option<usize> {
        let at = self.skip(n)?;
        // One that does not fit is no place in any file.
        Some(usize::try_from(self.b[at..at + n].iter().fold(0u64, |v, &x| v << 8 | u64::from(x))).unwrap_or(usize::MAX))
    }

    /// A string up to its NUL.
    fn str(&mut self) -> Option<Span> {
        let from = self.at;
        let to = from + self.b[from..self.end].iter().position(|&x| x == 0)?;
        self.at = to + 1;
        Some(from..to)
    }
}

/// What becomes of an item: kept, or blanked, as an empty Exif or XMP.
#[derive(Clone, Copy, PartialEq)]
enum Fate {
    Keep,
    Exif,
    Xmp,
    Blank,
}

struct Item {
    jpeg: bool,
    fate: Fate,
}

fn heif(b: &[u8]) -> Option<Vec<u8>> {
    const OWN: [&[u8; 4]; 9] = [b"hdlr", b"pitm", b"iinf", b"iloc", b"iprp", b"iref", b"idat", b"grpl", b"dinf"];
    const EMPTY_XMP: &[u8] = b"<x:xmpmeta xmlns:x=\"adobe:ns:meta/\"/>";
    let mut out = b.to_vec();
    let mut end = b.len();
    let mut meta: Option<Span> = None;
    let mut top: Vec<Bmff> = Vec::new();
    let mut data: Vec<Span> = Vec::new();
    let mut film: Option<Span> = None;
    let mut at = 0;
    while at < b.len() {
        let one = box_at(b, at, b.len());
        let kind = b.get(at + 4..at + 8).unwrap_or_default();
        // Another file, or no box at all, after the picture's own.
        if meta.is_some() && if one.is_some() { kind == b"ftyp" } else { ![&b"meta"[..], b"mdat", b"moov", b"moof"].contains(&kind) } {
            end = at;
            break;
        }
        let one = one?;
        match &one.kind {
            b"moof" => return None,
            // A still's tracks are something else than its frames.
            b"moov" if film.is_some() || !moves(b) => return None,
            b"ftyp" if at > 0 => return None,
            _ if top.len() == MANY => return None,
            b"ftyp" => {}
            b"meta" if meta.is_some() => return None,
            b"meta" => meta = Some(one.body..one.end),
            b"mdat" => data.push(one.body..one.end),
            b"moov" => film = Some(one.body..one.end),
            _ => blank(&mut out, &one),
        }
        at = one.end;
        top.push(one);
    }
    let meta = meta.filter(|m| m.len() >= 4)?;
    // The boxes blanked at the very end need not be there at all.
    for one in top.iter().rev().take_while(|x| ![b"ftyp", b"meta", b"mdat", b"moov"].contains(&&x.kind)) {
        if b[one.at..one.end] != out[one.at..one.end] {
            end = one.at;
        }
    }

    let mut own: Vec<Bmff> = Vec::new();
    for one in boxes(b, meta.start + 4, meta.end)? {
        if [b"free", b"skip", b"uuid", b"xml ", b"bxml"].contains(&&one.kind) {
            blank(&mut out, &one);
        } else if own.iter().any(|x| x.kind == one.kind) || !OWN.contains(&&one.kind) {
            return None;
        } else {
            own.push(one);
        }
    }
    let find = |kind: &[u8; 4]| own.iter().find(|x| &x.kind == kind);
    // The handler's name is free text.
    let hdlr = find(b"hdlr")?;
    if hdlr.end - hdlr.body < 24 || &b[hdlr.body + 8..hdlr.body + 12] != b"pict" {
        return None;
    }
    out[hdlr.body + 24..hdlr.end].fill(0);
    // No longer than it is with "in this very file" alone in it.
    if find(b"dinf").is_some_and(|d| d.end - d.at != 36) {
        return None;
    }
    properties(b, &mut out, find(b"iprp")?)?;
    let items = items(b, &mut out, find(b"iinf")?)?;
    let pitm = find(b"pitm")?;
    let mut first = Cursor { b, at: pitm.body, end: pitm.end };
    let wide = first.num(4)? >= 1 << 24;
    if items.get(&first.num(if wide { 4 } else { 2 })?)?.fate != Fate::Keep {
        return None;
    }

    let idat = find(b"idat").map(|d| d.body..d.end);
    data.extend(idat.clone());
    let places = locations(b, find(b"iloc")?, idat)?;
    let (mut kept, mut gone, mut inner) = (Vec::new(), Vec::new(), Vec::new());
    let mut looked = 0;
    for (id, spans) in &places {
        let item = items.get(id)?;
        if item.fate == Fate::Keep { &mut kept } else { &mut gone }.extend(spans.iter().cloned());
        if item.jpeg {
            // Read once each, not one place of the file over and over.
            let [one] = &spans[..] else { return None };
            looked += one.len();
            if looked > b.len() {
                return None;
            }
            inner.push(one.clone());
        }
    }
    if let Some(film) = film {
        let mut left = MANY;
        tracks(b, &mut out, b"moov", film, &mut left, &mut kept, &mut gone)?;
    }
    let stay = union(&kept);
    if meet(&stay, &union(&gone)) || !within(&union(kept.iter().chain(&gone)), &union(&data)) {
        return None;
    }
    for s in data {
        out[s].fill(0);
    }
    for s in stay {
        out[s.clone()].copy_from_slice(&b[s]);
    }
    for s in &inner {
        inner_mend(b, &mut out, s)?;
    }
    for (id, spans) in &places {
        match items.get(id)?.fate {
            Fate::Exif => {
                // Where the whole of one does not fit, its mark alone: some refuse a picture whose Exif has none.
                let own = [&[0; 4][..], &upright(1)].concat();
                if !lay(&mut out, spans, &own, 0) {
                    lay(&mut out, spans, &own[..8], 0);
                }
            }
            Fate::Xmp => {
                lay(&mut out, spans, EMPTY_XMP, b' ');
            }
            _ => {}
        }
    }
    out.truncate(end);
    Some(out)
}

/// Whether the file's brands say that its picture moves.
fn moves(b: &[u8]) -> bool {
    const BRANDS: [&[u8]; 6] = [b"avis", b"msf1", b"hevc", b"hevx", b"hevm", b"hevs"];
    let end = (u32be(b, 0).unwrap_or(0) as usize).min(136).min(b.len());
    b.get(8..end).is_some_and(|names| names.chunks_exact(4).any(|n| BRANDS.contains(&n)))
}

/// What a box of a track of frames is made of; none where none is known.
fn made_of(parent: &[u8; 4]) -> &'static [&'static [u8; 4]] {
    match parent {
        b"moov" => &[b"mvhd", b"trak"],
        b"trak" => &[b"tkhd", b"tref", b"edts", b"mdia"],
        b"edts" => &[b"elst"],
        b"mdia" => &[b"mdhd", b"hdlr", b"minf"],
        b"minf" => &[b"vmhd", b"nmhd", b"hdlr", b"dinf", b"stbl"],
        b"stbl" => &[b"stsd", b"stts", b"ctts", b"cslg", b"stsc", b"stsz", b"stco", b"co64", b"stss", b"sdtp", b"sbgp", b"sgpd"],
        b"av01" => &[b"av1C", b"colr", b"pixi", b"ccst", b"auxi", b"pasp", b"clap", b"clli", b"mdcv", b"cclv", b"btrt", b"fiel"],
        b"hvc1" => &[b"hvcC", b"colr", b"pixi", b"ccst", b"auxi", b"pasp", b"clap", b"clli", b"mdcv", b"cclv", b"btrt", b"fiel"],
        _ => &[],
    }
}

/// The tracks of a picture that moves, blanked in `out` but for what plays
/// them: where their frames are to `kept`, what is said beside them to `gone`.
fn tracks(b: &[u8], out: &mut [u8], parent: &[u8; 4], within: Span, left: &mut usize, kept: &mut Vec<Span>, gone: &mut Vec<Span>) -> Option<()> {
    let mut own: Vec<Bmff> = Vec::new();
    for one in boxes(b, within.start, within.end)? {
        *left = left.checked_sub(1)?;
        let (kind, body, end) = (one.kind, one.body, one.end);
        if [b"free", b"skip", b"udta", b"uuid"].contains(&&kind) {
            blank(out, &one);
        } else if &kind == b"meta" && [b"moov", b"trak"].contains(&parent) {
            // Of a track: its Exif and XMP, their bytes elsewhere in the file.
            if let Some(iloc) = boxes(b, body + 4, end)?.iter().find(|x| &x.kind == b"iloc") {
                gone.extend(locations(b, iloc, None)?.into_values().flatten());
            }
            blank(out, &one);
        } else if !made_of(parent).contains(&&kind) || (own.iter().any(|x| x.kind == kind) && ![b"trak", b"sbgp", b"sgpd"].contains(&&kind)) {
            return None;
        } else {
            match &kind {
                b"mvhd" | b"tkhd" | b"mdhd" => {
                    let times = if b.get(body) == Some(&1) { 16 } else { 8 };
                    if end - body < 4 + times + 12 {
                        return None;
                    }
                    out[body + 4..body + 4 + times].fill(0);
                }
                b"hdlr" => {
                    if end - body < 24 || ![b"pict", b"vide", b"auxv", b"url "].iter().any(|k| &b[body + 8..body + 12] == *k) {
                        return None;
                    }
                    out[body + 24..end].fill(0);
                }
                b"dinf" if end - one.at != 36 => return None,
                b"dinf" => {}
                b"stsd" => {
                    for entry in boxes(b, body + 8, end)? {
                        if ![b"av01", b"hvc1"].contains(&&entry.kind) || entry.end - entry.body < 78 {
                            return None;
                        }
                        // The compressor's name, up to 31 letters of anyone's.
                        out[entry.body + 42..entry.body + 74].fill(0);
                        tracks(b, out, &entry.kind, entry.body + 78..entry.end, left, kept, gone)?;
                    }
                }
                _ if !made_of(&kind).is_empty() => tracks(b, out, &kind, body..end, left, kept, gone)?,
                _ => {}
            }
            own.push(one);
        }
    }
    if parent == b"stbl" {
        kept.extend(frames(b, &own)?);
        if kept.len() > MANY * 4 {
            return None;
        }
    }
    Some(())
}

/// Where a track's samples are, by its tables: one span a chunk, for they lie in it one after another.
fn frames(b: &[u8], stbl: &[Bmff]) -> Option<Vec<Span>> {
    let find = |kind: &[u8; 4]| stbl.iter().find(|x| &x.kind == kind);
    let table = |kind: &[u8; 4]| {
        let one = find(kind)?;
        let mut c = Cursor { b, at: one.body, end: one.end };
        c.skip(4)?;
        Some(c)
    };
    let wide = find(b"co64").is_some();
    if wide && find(b"stco").is_some() {
        return None;
    }
    let (mut sizes, mut runs, mut chunks) = (table(b"stsz")?, table(b"stsc")?, table(if wide { b"co64" } else { b"stco" })?);
    let each = sizes.num(4)?;
    let mut left = sizes.num(4)?;
    let mut more = runs.num(4)?;
    let count = chunks.num(4)?;
    if left > MANY || count > MANY || left == 0 || more == 0 {
        return None;
    }
    let mut next = runs.num(4)?;
    more -= 1;
    if next != 1 {
        return None;
    }
    let mut per = 0;
    let mut all = Vec::with_capacity(count);
    for chunk in 1..=count {
        if chunk == next {
            per = runs.num(4)?;
            runs.skip(4)?;
            next = if more > 0 { runs.num(4)? } else { 0 };
            if next != 0 && next <= chunk {
                return None;
            }
            more = more.saturating_sub(1);
        }
        let from = chunks.num(if wide { 8 } else { 4 })?;
        left = left.checked_sub(per)?;
        let mut to = from;
        for _ in 0..per {
            to = to.checked_add(if each == 0 { sizes.num(4)? } else { each })?;
        }
        if to > b.len() || from >= to {
            return None;
        }
        all.push(from..to);
    }
    (left == 0).then_some(all)
}

/// `bytes` and then `pad` over what the spans hold, if it fits.
fn lay(out: &mut [u8], spans: &[Span], bytes: &[u8], pad: u8) -> bool {
    if spans.iter().map(|s| s.len()).sum::<usize>() < bytes.len() {
        return false;
    }
    let mut left = bytes.iter();
    for s in spans {
        for x in &mut out[s.clone()] {
            *x = *left.next().unwrap_or(&pad);
        }
    }
    true
}

fn properties(b: &[u8], out: &mut [u8], iprp: &Bmff) -> Option<()> {
    /// What a picture is drawn with.
    const DRAWN: [&[u8; 4]; 26] = [
        b"ispe", b"pixi", b"colr", b"hvcC", b"av1C", b"avcC", b"vvcC", b"lhvC", b"irot", b"imir", b"clap", b"pasp", b"auxC", b"rloc", b"lsel", b"a1op", b"a1lx",
        b"clli", b"mdcv", b"cclv", b"amve", b"oinf", b"tols", b"iscl", b"cmin", b"cmex",
    ];
    /// Apple's own of a spatial photo's two cameras, from before `cmin` and `cmex`: a few numbers.
    const APPLE: [u128; 3] = [0x22cc04c7_d6d9_4e07_9d90_4eb6ecbaf3a3, 0x4363e914_5b7d_4aab_97ae_bea69803b434, 0xde225085_36cb_4365_8743_2f8705e7c78a];
    /// What tells of it: when, by what name.
    const TOLD: [&[u8; 4]; 4] = [b"udes", b"altt", b"crtt", b"mdft"];
    let mut held = false;
    for one in boxes(b, iprp.body, iprp.end)? {
        if &one.kind == b"ipma" {
            continue;
        }
        if &one.kind != b"ipco" || held {
            return None;
        }
        held = true;
        // Named by their number, so each stays one.
        for p in boxes(b, one.body, one.end)? {
            if [b"free", b"skip"].contains(&&p.kind) {
                blank(out, &p);
            } else if TOLD.contains(&&p.kind) {
                out[(p.body + 4).min(p.end)..p.end].fill(0);
            } else if &p.kind == b"uuid" && (16..=64).contains(&(p.end - p.body)) && APPLE.iter().any(|a| b[p.body..].starts_with(&a.to_be_bytes())) {
                continue;
            } else if !DRAWN.contains(&&p.kind) {
                return None;
            }
        }
    }
    held.then_some(())
}

fn items(b: &[u8], out: &mut [u8], iinf: &Bmff) -> Option<HashMap<usize, Item>> {
    /// The items a picture is made of.
    const DRAWN: [&[u8]; 9] = [b"hvc1", b"av01", b"avc1", b"vvc1", b"jpeg", b"grid", b"iovl", b"iden", b"tmap"];
    /// What encoders call their items: any other name is blanked.
    const NAMES: [&[u8]; 4] = [b"Color", b"Alpha", b"Exif", b"XMP"];
    let mut all = HashMap::new();
    let mut head = Cursor { b, at: iinf.body, end: iinf.end };
    let narrow = head.num(4)? < 1 << 24;
    let count = head.num(if narrow { 2 } else { 4 })?;
    let entries = boxes(b, head.at, iinf.end)?;
    if entries.len() != count {
        return None;
    }
    for one in entries {
        let mut c = Cursor { b, at: one.body, end: one.end };
        let version = c.num(1)?;
        c.skip(3)?;
        if &one.kind != b"infe" || !(2..=3).contains(&version) {
            return None;
        }
        let id = c.num(if version == 2 { 2 } else { 4 })?;
        // Protected ones are nobody's to read.
        if c.num(2)? != 0 {
            return None;
        }
        let at = c.skip(4)?;
        let kind = &b[at..at + 4];
        let name = c.str()?;
        if !NAMES.contains(&&b[name.clone()]) {
            out[name].fill(b' ');
        }
        let fate = if kind == b"Exif" {
            Fate::Exif
        } else if kind == b"mime" {
            let said = &b[c.str()?];
            if said.starts_with(b"image/") {
                return None;
            }
            let plain = c.at == c.end || b[c.at] == 0;
            if !plain {
                c.str()?;
            }
            if said == b"application/rdf+xml" && plain { Fate::Xmp } else { Fate::Blank }
        } else if kind == b"iptc" {
            Fate::Blank
        } else if DRAWN.contains(&kind) {
            Fate::Keep
        } else {
            return None;
        };
        out[c.at..c.end].fill(0);
        if all.insert(id, Item { jpeg: kind == b"jpeg", fate }).is_some() {
            return None;
        }
    }
    Some(all)
}

/// Where in the file each item lies.
fn locations(b: &[u8], iloc: &Bmff, idat: Option<Span>) -> Option<HashMap<usize, Vec<Span>>> {
    let mut all = HashMap::new();
    let mut c = Cursor { b, at: iloc.body, end: iloc.end };
    let version = c.num(1)?;
    c.skip(3)?;
    let sizes = c.num(2)?;
    let (offset, length, base) = (sizes >> 12, sizes >> 8 & 15, sizes >> 4 & 15);
    let index = if version == 0 { 0 } else { sizes & 15 };
    // An extent of no told length is the whole file.
    if version > 2 || length == 0 || [offset, length, base, index].iter().any(|n| ![0, 4, 8].contains(n)) {
        return None;
    }
    let word = if version < 2 { 2 } else { 4 };
    let mut extents = 0;
    for _ in 0..c.num(word)? {
        let id = c.num(word)?;
        // Neither within another item nor in another file.
        let area = match if version == 0 { 0 } else { c.num(2)? & 15 } {
            0 => 0..b.len(),
            1 => idat.clone()?,
            _ => return None,
        };
        if c.num(2)? != 0 {
            return None;
        }
        let start = area.start.checked_add(c.num(base)?)?;
        let n = c.num(2)?;
        extents += n;
        if extents > MANY || all.len() == MANY {
            return None;
        }
        let mut spans = Vec::with_capacity(n);
        for _ in 0..n {
            c.skip(index)?;
            let from = start.checked_add(c.num(offset)?)?;
            let to = from.checked_add(c.num(length)?)?;
            if to <= from || to > area.end {
                return None;
            }
            spans.push(from..to);
        }
        if all.insert(id, spans).is_some() {
            return None;
        }
    }
    Some(all)
}

/// A value of a TIFF directory: where, of what type, how many.
type Tag = (usize, u16, usize);

struct Tiff<'a> {
    b: &'a [u8],
    little: bool,
}

impl Tiff<'_> {
    fn short(&self, at: usize) -> Option<usize> {
        let n = u16be(self.b, at)?;
        Some(usize::from(if self.little { n.swap_bytes() } else { n }))
    }

    fn long(&self, at: usize) -> Option<usize> {
        let n = u32be(self.b, at)?;
        Some(if self.little { n.swap_bytes() } else { n } as usize)
    }

    /// A tag's numbers, none where it is not there.
    fn numbers(&self, tags: &HashMap<usize, Tag>, tag: usize) -> Option<Vec<usize>> {
        let Some(&(at, kind, count)) = tags.get(&tag) else { return Some(Vec::new()) };
        if count > MANY * 4 {
            return None;
        }
        match kind {
            3 => (0..count).map(|i| self.short(at + i * 2)).collect(),
            4 | 13 => (0..count).map(|i| self.long(at + i * 4)).collect(),
            _ => None,
        }
    }

    fn number(&self, tags: &HashMap<usize, Tag>, tag: usize, or: Option<usize>) -> Option<usize> {
        self.numbers(tags, tag)?.first().copied().or(or)
    }

    /// The bytes a page's samples take, unpacked.
    fn samples(&self, tags: &HashMap<usize, Tag>, tiled: bool) -> Option<f64> {
        let (w, h, each) = (self.number(tags, 256, None)?, self.number(tags, 257, None)?, self.number(tags, 277, Some(1))?);
        let mut bits = self.numbers(tags, 258)?;
        if bits.is_empty() {
            bits.push(1);
        }
        if bits.len() != each {
            bits = vec![bits[0]; each.min(MANY)];
        }
        // Each plane's own, or all in one.
        if self.number(tags, 284, Some(1))? != 2 {
            bits = vec![bits.iter().sum()];
        }
        let row = |wide: usize| bits.iter().map(|&d| (wide as f64 * d as f64 / 8.0).ceil()).sum::<f64>();
        if !tiled {
            return Some(row(w) * h as f64);
        }
        let (tw, th) = (self.number(tags, 322, None)?, self.number(tags, 323, None)?);
        if tw == 0 || th == 0 {
            return None;
        }
        Some(w.div_ceil(tw) as f64 * h.div_ceil(th) as f64 * row(tw) * th as f64)
    }
}

fn tiff(b: &[u8]) -> Option<Vec<u8>> {
    /// The tags a picture is drawn with, all of them numbers.
    const KEEP: [usize; 65] = [
        254, 255, 256, 257, 258, 259, 262, 263, 264, 265, 266, 273, 274, 277, 278, 279, 280, 281, 282, 283, 284, 286, 287, 288, 289, 290, 291, 292, 293, 296, 297,
        301, 317, 318, 319, 320, 321, 322, 323, 324, 325, 326, 327, 328, 330, 332, 334, 336, 338, 339, 340, 341, 342, 346, 347, 433, 529, 530, 531, 532, 32995,
        32996, 32997, 32998, 34675,
    ];
    /// Those of a raw, of the old kind of JPEG within, of LERC: not drawn by the tags above alone.
    const OTHER: [usize; 14] = [512, 513, 514, 515, 517, 518, 519, 520, 521, 33421, 33422, 50674, 50706, 50707];
    const STRIPS: usize = 273;
    const STRIP_SIZES: usize = 279;
    const TILES: usize = 324;
    const TILE_SIZES: usize = 325;
    const SUB_IFDS: usize = 330;
    const JPEG_TABLES: usize = 347;
    const ICC: usize = 34675;
    /// Of directories of their own: the Exif, the GPS, the interoperability one.
    const LINKS: [usize; 3] = [34665, 34853, 40965];
    /// A value's bytes, by its type.
    const SIZES: [usize; 14] = [0, 1, 1, 2, 4, 8, 1, 1, 2, 4, 8, 4, 8, 4];
    const PACKED: [usize; 12] = [1, 2, 3, 4, 5, 7, 8, 32773, 32946, 34925, 50000, 50001];
    // A Canon raw has its own mark.
    if b.get(8..10) == Some(b"CR") {
        return None;
    }
    let t = Tiff { b, little: b[0] == b'I' };
    let inside = |from: usize, n: usize| from.checked_add(n).filter(|&to| to <= b.len()).map(|to| from..to);
    // The directories with the entries that stay.
    let mut pages: Vec<(Span, Vec<usize>)> = Vec::new();
    let mut seen = HashSet::new();
    let mut read = HashSet::new();
    // What must share no byte with anything else kept.
    let mut alone: Vec<Span> = vec![0..8];
    let (mut values, mut strips, mut gone, mut inner): (Vec<Span>, Vec<Span>, Vec<Span>, Vec<Span>) = Default::default();
    let mut entries = 0usize;
    let mut next = vec![t.long(4)?];
    while let Some(at) = next.pop() {
        if at == 0 {
            continue;
        }
        let n = t.short(at)?;
        let whole = inside(at, 2 + n * 12 + 4)?;
        entries += n;
        if seen.len() == MANY || !seen.insert(at) || entries * 12 > b.len() {
            return None;
        }
        alone.push(whole.clone());
        let mut tags: HashMap<usize, Tag> = HashMap::new();
        let mut rows = Vec::new();
        for row in (at + 2..whole.end - 4).step_by(12) {
            let (tag, kind, count) = (t.short(row)?, t.short(row + 2)?, t.long(row + 4)?);
            let size = SIZES.get(kind)?.checked_mul(count)?;
            if size == 0 || OTHER.contains(&tag) {
                return None;
            }
            let value = if size > 4 { inside(t.long(row + 8)?, size)? } else { row + 8..row + 8 + size };
            let keep = KEEP.contains(&tag);
            if keep {
                if kind == 2 || (kind == 7 && tag != ICC && tag != JPEG_TABLES) || tags.insert(tag, (value.start, kind as u16, count)).is_some() {
                    return None;
                }
                rows.push(row);
            }
            if size > 4 {
                if keep { &mut values } else { &mut gone }.push(value);
            }
            if LINKS.contains(&tag) {
                let to = t.long(row + 8)?;
                gone.push(to..to.saturating_add(2));
            }
        }
        next.push(t.long(whole.end - 4)?);
        pages.push((whole, rows));

        let subs = t.numbers(&tags, SUB_IFDS)?;
        if subs.len() > MANY || next.len() > MANY {
            return None;
        }
        next.extend(subs);

        let packed = t.number(&tags, 259, Some(1))?;
        if !PACKED.contains(&packed) || !matches!(t.number(&tags, 262, None)?, 0..=6 | 8..=10) {
            return None;
        }
        let tiled = tags.contains_key(&TILES);
        if tiled && tags.contains_key(&STRIPS) {
            return None;
        }
        let from = t.numbers(&tags, if tiled { TILES } else { STRIPS })?;
        let sizes = t.numbers(&tags, if tiled { TILE_SIZES } else { STRIP_SIZES })?;
        if from.is_empty() || from.len() != sizes.len() || strips.len() + from.len() > MANY * 4 {
            return None;
        }
        let mut all = 0usize;
        for (start, size) in from.into_iter().zip(sizes) {
            // A tile left out has neither.
            if size == 0 && start == 0 {
                continue;
            }
            if size == 0 {
                return None;
            }
            let strip = inside(start, size)?;
            all = all.saturating_add(size);
            if packed == 7 || packed == 50001 {
                inner.push(strip.clone());
            }
            strips.push(strip);
        }
        // Samples past the told sizes would be blanked: packed ones cannot be reckoned, a decoder needs their sizes.
        if all == 0 || (packed == 1 && (all as f64) < t.samples(&tags, tiled)?) {
            return None;
        }
        if let Some(&(at, kind, size)) = tags.get(&JPEG_TABLES) {
            if ![1, 7].contains(&kind) || !(4..=MANY).contains(&size) {
                return None;
            }
            if read.insert(at) {
                // Ended as a picture is, with a scan of nothing.
                let own = b[at..at + size].strip_suffix(&[0xff, 0xd9])?;
                let own = [own, &[0xff, 0xda, 0, 2]].concat();
                if !own.starts_with(&[0xff, 0xd8]) || jpeg(&own)? != own {
                    return None;
                }
            }
        }
    }

    // One strip may be told of twice, no two may share a part.
    for spans in [&mut strips, &mut inner] {
        spans.sort_unstable_by_key(|s| (s.start, s.end));
        spans.dedup();
    }
    alone.sort_unstable_by_key(|s| s.start);
    let apart = |spans: &[Span]| spans.windows(2).all(|w| w[0].end <= w[1].start);
    if !apart(&strips) || !apart(&alone) {
        return None;
    }
    let drawn = union(values.iter().chain(&strips));
    let stay = union(drawn.iter().chain(&alone));
    if meet(&union(&alone), &drawn) || meet(&stay, &union(&gone)) {
        return None;
    }

    let mut out = vec![0; b.len()];
    for s in &stay {
        out[s.clone()].copy_from_slice(&b[s.clone()]);
    }
    for s in &inner {
        inner_mend(b, &mut out, s)?;
    }
    for (whole, rows) in pages {
        out[whole.clone()].fill(0);
        let n = rows.len() as u16;
        out[whole.start..whole.start + 2].copy_from_slice(&if t.little { n.to_le_bytes() } else { n.to_be_bytes() });
        let mut to = whole.start + 2;
        for row in rows {
            out[to..to + 12].copy_from_slice(&b[row..row + 12]);
            to += 12;
        }
        out[to..to + 4].copy_from_slice(&b[whole.end - 4..whole.end]);
    }
    // What followed the picture need not be there, blank, at all.
    let end = stay.last()?.end;
    if b[end..].iter().any(|&x| x != 0) {
        out.truncate(end);
    }
    Some(out)
}

/// The longer side of a JPEG worth sending for the raw it lies in: less is a thumbnail.
const RAW_JPEG_MIN: usize = 900;
/// The most directories one raw is read for.
const RAW_DIRS: usize = 64;

/// Whether a file that begins with `head` may be a raw [`raw_jpeg`] reads.
pub fn may_be_raw(head: &[u8]) -> bool {
    [&b"II*\0"[..], b"MM\0*", b"IIRO", b"IIRS", b"MMOR", b"IIU\0", b"FUJIFILM"].iter().any(|m| head.starts_with(m)) || head.get(4..12) == Some(b"ftypcrx ")
}

/// The largest JPEG a camera's raw holds of its own picture, without
/// anything written in it; the page's `rawJpeg` tells why. None for no raw,
/// and one with no more than a thumbnail in it.
pub fn raw_jpeg(b: &[u8]) -> Option<Vec<u8>> {
    let (jpegs, turn) = if !may_be_raw(b) {
        return None;
    } else if b.get(4..12) == Some(b"ftypcrx ") {
        in_cr3(b)?
    } else if b.starts_with(b"FUJIFILM") {
        (vec![(u32be(b, 84)? as usize, u32be(b, 88)? as usize)], 0)
    } else {
        in_tiff(b)?
    };
    let mut best: Option<(&[u8], usize, u8)> = None;
    for (from, size) in jpegs.into_iter().take(RAW_DIRS) {
        let Some(own) = from.checked_add(size).and_then(|to| b.get(from..to)) else { continue };
        if let Some((w, h, turn)) = frame(own) {
            if w.max(h) >= RAW_JPEG_MIN && w * h > best.map_or(0, |x| x.1) {
                best = Some((own, w * h, turn));
            }
        }
    }
    let (own, _, told) = best?;
    let mut out = jpeg(own)?;
    // Cut short, it would take along whatever is written behind it.
    if !out.ends_with(&[0xff, 0xd9]) {
        return None;
    }
    if told == 0 && turn > 1 {
        // Its turn is told by the raw alone.
        let at = if out[3] == 0xe0 { 4 + u16be(&out, 4)? as usize } else { 2 };
        out.splice(at..at, [&[0xff, 0xe1, 0, 34][..], b"Exif\0\0", &upright(turn)].concat());
    }
    Some(out)
}

/// A JPEG's size and the turn its Exif names (0: none), by its head; none for one no viewer draws (a raw's lossless one).
fn frame(b: &[u8]) -> Option<(usize, usize, u8)> {
    if !b.starts_with(&[0xff, 0xd8]) {
        return None;
    }
    let (mut at, mut turn) = (2, 0);
    for _ in 0..1000 {
        if at + 9 >= b.len() || b[at] != 0xff {
            return None;
        }
        match b[at + 1] {
            0xff => {
                at += 1;
                continue;
            }
            0xc0..=0xc2 => return (b[at + 4] == 8 && [1, 3].contains(&b[at + 9])).then_some((u16be(b, at + 7)? as usize, u16be(b, at + 5)? as usize, turn)),
            0..=0xbf | 0xc5..=0xcb | 0xcd..=0xda => return None,
            m => {
                let end = at + 2 + u16be(b, at + 2)? as usize;
                if turn == 0 && m == 0xe1 && b[at + 4..].starts_with(b"Exif\0\0") {
                    turn = b.get(at + 10..end.min(b.len())).map_or(0, named);
                }
                at = end;
            }
        }
    }
    None
}

/// Where JPEGs are, each with its size, and how the raw lies (0: not told).
type Within = (Vec<(usize, usize)>, u8);

/// A tag of a raw's directory: how many, where its value is, its number.
#[derive(Default)]
struct Told {
    count: usize,
    at: usize,
    n: usize,
}

/// By the directories of a raw made of TIFF.
fn in_tiff(b: &[u8]) -> Option<Within> {
    /// What the samples of a raw are, no other TIFF's: a colour filter's, or linear.
    const SAMPLES: [usize; 2] = [32803, 34892];
    /// And its tags: the filter's pattern, the DNG version.
    const TAGS: [usize; 2] = [33421, 50706];
    let t = Tiff { b, little: b[0] == b'I' };
    // Nothing where the file has ended.
    let short = |at: usize| t.short(at).unwrap_or(0);
    let long = |at: usize| t.long(at).unwrap_or(0);
    let olympus = b.starts_with(b"IIR") || b.starts_with(b"MMO");
    let mut raw = !is_tiff(b) || b.get(8..10) == Some(b"CR");
    let mut turn = 0;
    let mut jpegs = Vec::new();
    let mut seen = HashSet::new();
    let get = |dir: usize, tag: usize| {
        let rows = if dir == 0 { 0 } else { short(dir).min(4096) };
        (0..rows).map(|i| dir + 2 + i * 12).find(|&row| short(row) == tag).map_or(Told::default(), |row| Told {
            count: long(row + 4),
            at: long(row + 8),
            n: if short(row + 2) == 3 { short(row + 8) } else { long(row + 8) },
        })
    };
    let mut todo = std::collections::VecDeque::from([long(4)]);
    while let Some(at) = todo.pop_front() {
        // No directory there, or read already: nothing follows from it.
        if at == 0 || at + 2 > b.len() || seen.len() == RAW_DIRS || !seen.insert(at) {
            continue;
        }
        let colours = get(at, 262);
        raw |= SAMPLES.contains(&colours.n) || TAGS.iter().any(|&tag| get(at, tag).count > 0);
        if turn == 0 {
            turn = get(at, 274).n;
        }
        jpegs.push((get(at, 513).n, get(at, 514).n));
        let (from, sizes) = (get(at, 273), get(at, 279));
        if [6, 7].contains(&get(at, 259).n) && from.count == 1 && sizes.count == 1 && (colours.count == 0 || colours.n == 6) {
            jpegs.push((from.n, sizes.n));
        }
        // Panasonic's, whole in one tag.
        if b.starts_with(b"IIU\0") {
            let whole = get(at, 0x2e);
            jpegs.push((whole.at, whole.count));
        }
        let subs = get(at, 330);
        if subs.count == 1 {
            todo.push_back(subs.n);
        } else {
            todo.extend((0..subs.count.min(RAW_DIRS)).map(|i| long(subs.at + i * 4)));
        }
        todo.push_back(long(at + 2 + short(at).min(4096) * 12));
        // Olympus' is told in the maker's notes, all their places from where they begin.
        if olympus {
            let notes = get(get(at, 34665).n, 37500).at;
            let head = match b.get(notes..) {
                Some(own) if own.starts_with(b"OLYMPUS\0") => 12,
                Some(own) if own.starts_with(b"OM SYSTEM") => 16,
                _ => 0,
            };
            let settings = if head > 0 { get(notes + head, 0x2020).n } else { 0 };
            if settings > 0 {
                jpegs.push((notes + get(notes + settings, 0x101).n, get(notes + settings, 0x102).n));
            }
        }
    }
    jpegs.retain(|&(from, size)| from > 0 && size > 0);
    raw.then_some((jpegs, if turn <= 8 { turn as u8 } else { 0 }))
}

/// By the tracks of a CR3, one of which is a JPEG alone; how it lies is told in Canon's own box.
fn in_cr3(b: &[u8]) -> Option<Within> {
    const CANON: [u8; 16] = 0x85c0b687_820f_11e0_8111_f4ce462b6a48u128.to_be_bytes();
    let mut from = 0;
    let mut film = None;
    for _ in 0..RAW_DIRS {
        let one = box_at(b, from, b.len())?;
        from = one.end;
        if &one.kind == b"moov" {
            film = Some(one);
            break;
        }
    }
    let film = film?;
    let (mut jpegs, mut turn) = (Vec::new(), 0);
    for one in boxes(b, film.body, film.end)? {
        if &one.kind == b"uuid" && b[one.body..one.end].starts_with(&CANON) {
            if let Some(cmt) = boxes(b, one.body + 16, one.end)?.iter().find(|x| &x.kind == b"CMT1") {
                turn = named(&b[cmt.body..cmt.end]);
            }
        }
        if &one.kind != b"trak" || jpegs.len() == RAW_DIRS {
            continue;
        }
        let mut stbl = Some(one);
        for kind in [b"mdia", b"minf", b"stbl"] {
            stbl = match stbl {
                Some(x) => boxes(b, x.body, x.end)?.into_iter().find(|x| &x.kind == kind),
                None => None,
            };
        }
        if let Some(stbl) = stbl {
            jpegs.extend(frames(b, &boxes(b, stbl.body, stbl.end)?)?.first().map(|s| (s.start, s.len())));
        }
    }
    Some((jpegs, turn))
}

/// The orientation a TIFF block names, 1 (upright) where it names none.
fn orientation(t: &[u8]) -> u8 {
    named(t).max(1)
}

/// The orientation a TIFF block names, 0 where it names none.
fn named(t: &[u8]) -> u8 {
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
        _ => 0,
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
            let jpeg = raw_jpeg(&file);
            assert!(jpeg == c.get("jpeg").map(bytes), "{name}: its jpeg");
            assert!(jpeg.is_none() || may_be_raw(&file[..file.len().min(HEAD)]), "{name}");
            assert_eq!(looks_picture(&file[..file.len().min(HEAD)], ""), c["picture"].as_bool().unwrap(), "{name}");
            // Cut anywhere, a word damaged anywhere: an answer, never a panic.
            for n in 0..file.len().min(400) {
                let _ = (mend(&file[..n]), raw_jpeg(&file[..n]));
                let mut bad = file.clone();
                bad[n] ^= 0xff;
                let _ = (mend(&bad), raw_jpeg(&bad));
            }
        }
        assert!(drawn >= 8, "{drawn} drawn");
    }
}
