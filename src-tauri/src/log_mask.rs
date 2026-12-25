//! A backup code (XEP-0373 5.4: six groups of four, `ABCD-…`) in a log a
//! person may open or send: masked. What is a code and what is not is said
//! in ui/src/log-mask.ts, whose rules these are, byte for byte; both are
//! tested on ui/test/log-mask-cases.json.
//!
//! [mask] is for a text the shell writes or hands on. The log files
//! themselves are written past the shell (libtacky appends to its own, C and
//! Tcl to stderr), so [scrub] writes the mark over a code where it stands,
//! as many bytes as it takes: nothing moves, and a line appended meanwhile
//! is not lost. [sweep] does so over a folder's logs, those an older build
//! wrote among them, and from then on over what is new in them.
//!
//! Plain `std`, tested under `make test-shell`.

use std::collections::HashMap;
use std::fs::{File, OpenOptions};
use std::io::{self, Read, Seek, SeekFrom, Write};
use std::ops::Range;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

/// What stands in a code's place.
pub const MARK: &str = "[code]";

const GROUPS: usize = 6;
/// How far a line is looked at about a run, each way; and how much of a file is read again before what is new in it.
const LINE: usize = 4096;
/// How much of a file is held at once.
const PIECE: usize = 1024 * 1024;

fn is_run(b: &[u8], i: usize) -> bool {
    b.get(i).is_some_and(u8::is_ascii_alphanumeric)
}

fn run_end(b: &[u8], mut i: usize) -> usize {
    while is_run(b, i) {
        i += 1;
    }
    i
}

fn hex(b: &[u8], i: usize, n: usize) -> bool {
    (i..i + n).all(|k| b.get(k).is_some_and(u8::is_ascii_hexdigit))
}

/// The end of the up to eight backslashes at `i`.
fn slashes(b: &[u8], i: usize) -> usize {
    let mut j = i;
    while j < i + 8 && b.get(j) == Some(&b'\\') {
        j += 1;
    }
    j
}

/// `b` at `i` begins, whatever its case, with one of `words`: where it ends.
fn word(b: &[u8], i: usize, words: &[&str]) -> Option<usize> {
    words.iter().find_map(|w| b.get(i..i + w.len()).filter(|have| have.eq_ignore_ascii_case(w.as_bytes())).map(|_| i + w.len()))
}

/// A `%XX` of `codes` at `i`, encoded up to four times over (`%2520`).
fn percent(b: &[u8], i: usize, codes: &[&str]) -> Option<usize> {
    if b.get(i) != Some(&b'%') {
        return None;
    }
    let mut j = i + 1;
    for _ in 0..4 {
        if let Some(end) = word(b, j, codes) {
            return Some(end);
        }
        j = word(b, j, &["25"])?;
    }
    None
}

/// One space or line break at `i`, plain or escaped.
fn space(b: &[u8], i: usize) -> Option<usize> {
    match *b.get(i)? {
        b' ' | b'\t' | b'\r' | b'\n' | b'+' => Some(i + 1),
        0xc2 if b.get(i + 1) == Some(&0xa0) => Some(i + 2),
        b'%' => percent(b, i, &["20", "09", "0a", "0d"]),
        b'\\' => {
            let j = slashes(b, i);
            match b.get(j) {
                Some(b'n' | b'r' | b't' | b' ' | b'\n') => Some(j + 1),
                _ => word(b, j, &["u0020", "u0009", "u000a", "u000d", "u00a0"]),
            }
        }
        _ => None,
    }
}

fn spaces(b: &[u8], mut i: usize) -> usize {
    for _ in 0..12 {
        match space(b, i) {
            Some(j) => i = j,
            None => break,
        }
    }
    i
}

/// A dash at `i`: a keyboard's, a typographer's (U+2010 to U+2015, U+2212), or one escaped.
fn dash(b: &[u8], i: usize) -> Option<usize> {
    let j = slashes(b, i);
    if j > i {
        if let Some(end) = word(b, j, &["u002d", "u2010", "u2011", "u2012", "u2013", "u2014", "u2015", "x2d"]) {
            return Some(end);
        }
    }
    match b.get(j)? {
        b'-' => Some(j + 1),
        0xe2 if matches!(b.get(j + 1..j + 3), Some([0x80, 0x90..=0x95] | [0x88, 0x92])) => Some(j + 3),
        b'%' if j == i => percent(b, i, &["2d"]).or_else(|| word(b, i, &["%E2%80%90", "%E2%80%91", "%E2%80%92", "%E2%80%93", "%E2%80%94", "%E2%80%95"])),
        _ => None,
    }
}

/// A dash with whatever spaces stand about it.
fn dashed(b: &[u8], i: usize) -> Option<usize> {
    dash(b, spaces(b, i)).map(|j| spaces(b, j))
}

fn ellipsis(b: &[u8], i: usize) -> bool {
    let rest = b.get(i..).unwrap_or_default();
    let j = slashes(b, i);
    rest.starts_with(b"...") || rest.starts_with("…".as_bytes()) || (j > i && word(b, j, &["u2026"]).is_some())
}

/// Where the run that begins at `s` begins once an escape's own letters are off it (`\nABCD`, `%20ABCD`, `\u0022ABCD`).
fn past_escape(b: &[u8], s: usize) -> usize {
    match s.checked_sub(1).map(|p| b[p]) {
        Some(b'%') => {
            let mut j = s;
            for _ in 0..3 {
                if b.get(j..j + 2) != Some(b"25") || !hex(b, j + 2, 2) {
                    break;
                }
                j += 2;
            }
            if hex(b, j, 2) { j + 2 } else { s }
        }
        Some(b'\\') => match b[s] {
            b'u' if hex(b, s + 1, 4) => s + 5,
            b'x' if hex(b, s + 1, 2) => s + 3,
            b'n' | b'r' | b't' => s + 1,
            _ => s,
        },
        _ => s,
    }
}

/// The groups of four of a chain, and what letters they hold.
#[derive(Default)]
struct Chain {
    at: Vec<usize>,
    lower: bool,
    upper: bool,
    digit: bool,
    /// A chain begun before this is the end of this one: where this is no code, neither is that.
    next: usize,
}

impl Chain {
    fn end(&self) -> usize {
        self.at.last().map_or(0, |s| s + 4)
    }

    fn letters(&self) -> bool {
        self.lower || self.upper
    }

    fn one_case(&self) -> bool {
        !(self.lower && self.upper)
    }

    /// The group at `s` taken; not one of the other case, where `one_case` is asked.
    fn push(&mut self, b: &[u8], s: usize, one_case: bool) -> bool {
        let g = &b[s..s + 4];
        let (lower, upper) = (self.lower || g.iter().any(u8::is_ascii_lowercase), self.upper || g.iter().any(u8::is_ascii_uppercase));
        if one_case && lower && upper {
            return false;
        }
        (self.lower, self.upper, self.digit) = (lower, upper, self.digit || g.iter().any(u8::is_ascii_digit));
        // From a later group the chain is this one's end; past the last letter it may go on in the other case.
        if g.iter().any(u8::is_ascii_alphabetic) {
            self.next = s + 1;
        } else if !self.letters() {
            self.next = s;
        }
        self.at.push(s);
        true
    }

    /// A fingerprint in groups of four: eight and more in a row of hex digits, and little else about them.
    fn fingerprint(&self, b: &[u8]) -> bool {
        let (mut row, mut most, mut other) = (0, 0, 0);
        for &s in &self.at {
            row = if hex(b, s, 4) { row + 1 } else { 0 };
            other += usize::from(row == 0);
            most = most.max(row);
        }
        most >= 8 && other <= 3
    }
}

/// The groups from `s` on, joined by a dash, or by a dash or a space (then of one case).
fn chain(b: &[u8], s: usize, spaced: bool) -> Chain {
    let mut c = Chain::default();
    if !c.push(b, s, spaced) {
        c.at.push(s);
        c.next = s + 1;
        return c;
    }
    loop {
        let end = c.end();
        let next = dashed(b, end).or_else(|| Some(spaces(b, end)).filter(|&j| spaced && j > end));
        let Some(i) = next else { break };
        let e = run_end(b, i);
        if e < i + 4 || (spaced && e > i + 4) || !c.push(b, i, spaced) || e > i + 4 {
            break;
        }
    }
    c
}

/// A word of the line by which a bare run in it may be a code, at `i`.
fn sign(b: &[u8], i: usize) -> bool {
    const ANYWHERE: [&str; 12] = [
        "openpgp", "backup", "back_up", "backedup", "backed_up", "restore", "sync", "passphrase", "secret_encrypt", "secret_decrypt", "takesecret",
        "keyfrom",
    ];
    if !matches!(b[i] | 0x20, b'o' | b'b' | b'r' | b's' | b'p' | b't' | b'k' | b'c') {
        return false;
    }
    let letter = |i: usize| b.get(i).is_some_and(u8::is_ascii_alphabetic);
    word(b, i, &ANYWHERE).is_some() || (!(i > 0 && letter(i - 1)) && word(b, i, &["ox", "code"]).is_some_and(|end| !letter(end)))
}

fn line_end(b: &[u8], i: usize) -> usize {
    b[i..].iter().position(|&c| c == b'\n').map_or(b.len(), |p| i + p)
}

/// Whether what stands before `s` names a code: `code` or `passphrase`, and what comes between a name and its value.
fn named(b: &[u8], s: usize) -> bool {
    let from = s.saturating_sub(48);
    let mut i = s;
    for _ in 0..16 {
        let ends = |w: &str| i >= from + w.len() && b[i - w.len()..i].eq_ignore_ascii_case(w.as_bytes());
        if i < s && (ends("code") || ends("passphrase")) {
            return true;
        }
        let back = |n: usize| i.checked_sub(n).filter(|&j| j >= from);
        i = if let Some(j) = back(3).filter(|&j| b[j] == b'%' && hex(b, j + 1, 2)) {
            j
        } else if let Some(j) = back(6).filter(|&j| b[j] == b'\\' && b[j + 1] == b'u' && hex(b, j + 2, 4)) {
            j
        } else if let Some(j) = back(2).filter(|&j| b[j] == b'\\' && matches!(b[j + 1], b'n' | b'r' | b't')) {
            j
        } else if let Some(j) = back(1).filter(|&j| b"\"'{}[(:=> \t\r\n\\".contains(&b[j])) {
            j
        } else {
            return false;
        };
    }
    false
}

/// One reading of a text, from its start to its end. A chain that is no
/// code is not walked again from its next group, nor a line looked through
/// again for its next run: the time goes by the text's length alone,
/// whatever is in it.
struct Scan<'a> {
    b: &'a [u8],
    /// What begins before these begins no chain that is a code: one walked already had it.
    no_dashed: usize,
    no_spaced: usize,
    /// Where the line last looked at begins and ends, and the first word of a backup from there on.
    from: usize,
    to: Option<usize>,
    sign: Option<usize>,
}

impl Scan<'_> {
    /// Whether the line or lines `s` to `e` stands in speak of a backup.
    fn signed(&mut self, s: usize, e: usize) -> bool {
        let b = self.b;
        let mut to = self.to.unwrap_or_else(|| line_end(b, 0));
        while to < s {
            self.from = to + 1;
            to = line_end(b, self.from);
        }
        self.to = Some(to);
        let from = self.from.max(s.saturating_sub(LINE));
        let at = match self.sign {
            Some(at) if at >= from => at,
            _ => (from..b.len()).find(|&i| sign(b, i)).unwrap_or(usize::MAX),
        };
        self.sign = Some(at);
        at < (if e > to { line_end(b, e) } else { to }).min(e + LINE)
    }

    /// What the run `s` to `e` begins or is: a code to mask (true), or a fingerprint to step over; None for neither.
    fn code_at(&mut self, s: usize, e: usize) -> Option<(Range<usize>, bool)> {
        let b = self.b;
        let own = past_escape(b, s);
        if e - 4 >= self.no_dashed {
            // Joined by dashes: whatever stands glued to the first group.
            let c = chain(b, e - 4, false);
            if c.at.len() >= GROUPS {
                if c.letters() {
                    return Some((e - 4..c.end(), !c.fingerprint(b)));
                }
                self.no_dashed = c.next;
            } else if e - own == 4 && c.at.len() > 1 && c.letters() && c.one_case() && own.checked_sub(1).is_none_or(|p| b[p] != b'-') {
                // Cut short: whole groups, a part of the next, an ellipsis.
                let to = dashed(b, c.end()).map_or(c.end(), |j| run_end(b, j));
                if ellipsis(b, to) && (!c.lower || self.signed(own, to)) {
                    return Some((own..to, true));
                }
            }
        }
        if e - own == 4 && own >= self.no_spaced {
            let c = chain(b, own, true);
            if c.at.len() >= GROUPS && c.letters() {
                if c.fingerprint(b) {
                    return Some((own..c.end(), false));
                }
                if !c.lower || (c.digit && self.signed(own, c.end())) {
                    return Some((own..c.end(), true));
                }
            }
            self.no_spaced = c.next;
        }
        if e - own == 24 {
            let run = &b[own..e];
            let (lower, upper) = (run.iter().any(u8::is_ascii_lowercase), run.iter().any(u8::is_ascii_uppercase));
            if !(lower || upper) || b.get(e).is_some_and(|c| b"_+/=-".contains(c)) {
                return None;
            }
            let glued = own == s && s > 0 && b"_+/-".contains(&b[s - 1]);
            let bare = !glued && lower != upper && !run.iter().any(|c| b"0oO".contains(c)) && !hex(b, own, 24) && self.signed(own, e);
            if bare || named(b, own) {
                return Some((own..e, true));
            }
        }
        None
    }
}

/// Where the codes stand in `b`.
fn codes(b: &[u8]) -> Vec<Range<usize>> {
    let mut scan = Scan { b, no_dashed: 0, no_spaced: 0, from: 0, to: None, sign: None };
    let mut found = Vec::new();
    let mut i = 0;
    while i < b.len() {
        if !is_run(b, i) {
            i += 1;
            continue;
        }
        let e = run_end(b, i);
        i = match if e - i >= 4 { scan.code_at(i, e) } else { None } {
            Some((r, code)) => {
                let end = r.end;
                if code {
                    found.push(r);
                }
                end
            }
            None => e,
        };
    }
    found
}

/// `text` with every backup code in it replaced by [MARK].
pub fn mask(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut done = 0;
    // A code begins and ends with an ASCII letter or digit, so both are char boundaries.
    for r in codes(text.as_bytes()) {
        out.push_str(&text[done..r.start]);
        out.push_str(MARK);
        done = r.end;
    }
    out.push_str(&text[done..]);
    out
}

/// The bytes that stand for a code of `n` bytes, no more and no fewer: [MARK], then stars.
fn cover(n: usize) -> Vec<u8> {
    MARK.bytes().chain(std::iter::repeat(b'*')).take(n).collect()
}

/// Every code in `b` covered where it stands.
pub fn cover_in(b: &mut [u8]) {
    for r in codes(b) {
        let with = cover(r.len());
        b[r].copy_from_slice(&with);
    }
}

/// Every code in the file `path` from `from` on covered where it stands;
/// how long the file was, for the next look to begin at. A little before
/// `from` is read again, for a code whose first half was there already; a
/// file shorter than `from` is another one, read from its start. Read and
/// written by one handle: a file moved aside meanwhile is still the one read.
pub fn scrub(path: &Path, from: u64) -> io::Result<u64> {
    scrub_in(&mut open(path)?, from)
}

fn open(path: &Path) -> io::Result<File> {
    OpenOptions::new().read(true).write(true).open(path)
}

fn scrub_in(file: &mut File, from: u64) -> io::Result<u64> {
    let size = file.metadata()?.len();
    if size == from {
        return Ok(size);
    }
    let mut at = if from > size { 0 } else { from.saturating_sub(LINE as u64) };
    let mut held = Vec::new();
    loop {
        file.seek(SeekFrom::Start(at))?;
        held.clear();
        let n = file.take(PIECE as u64).read_to_end(&mut held)?;
        for r in codes(&held) {
            // Still there: the file may have been cut to its newer half since it was read.
            let mut now = vec![0; r.len()];
            file.seek(SeekFrom::Start(at + r.start as u64))?;
            if file.read_exact(&mut now).is_err() || now != held[r.clone()] {
                continue;
            }
            file.seek(SeekFrom::Start(at + r.start as u64))?;
            file.write_all(&cover(r.len()))?;
        }
        if n < PIECE {
            return Ok(at + n as u64);
        }
        at += (PIECE - LINE) as u64;
    }
}

/// How far the logs of a folder were looked at, kept beside them so that
/// the days kept are read once and not at every start: a line of
/// [SEEN_RULES], then `<head> <length>` a file, `head` a number made of the
/// file's first bytes (its first record's time). By that and not by its
/// name, since a file is moved aside and another takes its name.
pub const SEEN_FILE: &str = "anotherim-log.seen";
/// The rules' own number: another one, and all is read again.
const SEEN_RULES: &str = "codes 1";
/// How many bytes make a head; a shorter file has none yet.
const HEAD: usize = 64;
/// How much new text is let wait before [SEEN_FILE] is written again.
const SAVE_EACH: u64 = 256 * 1024;

/// FNV-1a.
fn head(file: &mut File) -> io::Result<Option<u64>> {
    let mut b = [0u8; HEAD];
    file.seek(SeekFrom::Start(0))?;
    match file.read_exact(&mut b) {
        Ok(()) => Ok(Some(b.iter().fold(0xcbf2_9ce4_8422_2325, |h, &c| (h ^ u64::from(c)).wrapping_mul(0x100_0000_01b3)))),
        Err(e) if e.kind() == io::ErrorKind::UnexpectedEof => Ok(None),
        Err(e) => Err(e),
    }
}

/// The logs of one folder, and how far each was looked at.
struct Seen {
    dir: PathBuf,
    heads: HashMap<u64, u64>,
    /// The length and the head of each at the last look, by its path; no length where it was left to [sweep].
    paths: HashMap<PathBuf, (Option<u64>, Option<u64>)>,
    /// How much was read since [SEEN_FILE] was written.
    unsaved: u64,
}

impl Seen {
    fn load(dir: &Path) -> Self {
        let text = std::fs::read_to_string(dir.join(SEEN_FILE)).unwrap_or_default();
        let mut lines = text.lines();
        let heads = if lines.next() == Some(SEEN_RULES) {
            lines.filter_map(|l| l.split_once(' ')).filter_map(|(h, n)| Some((u64::from_str_radix(h, 16).ok()?, n.parse().ok()?))).collect()
        } else {
            HashMap::new()
        };
        Self { dir: dir.to_owned(), heads, paths: HashMap::new(), unsaved: 0 }
    }

    fn save(&mut self) {
        let kept: Vec<(u64, u64)> = self.paths.values().filter_map(|&(_, h)| h).filter_map(|h| Some((h, *self.heads.get(&h)?))).collect();
        self.heads = kept.iter().copied().collect();
        let text = kept.iter().fold(format!("{SEEN_RULES}\n"), |t, (h, n)| format!("{t}{h:016x} {n}\n"));
        let new = self.dir.join(format!("{SEEN_FILE}.new"));
        if std::fs::write(&new, text).and_then(|()| std::fs::rename(&new, self.dir.join(SEEN_FILE))).is_ok() {
            self.unsaved = 0;
        }
    }

    /// One look: what is new in each log (a name with `.log` in it) scrubbed;
    /// how many bytes were read. A file not known yet and past [SAVE_EACH]
    /// is read only where `all` is asked.
    fn look(&mut self, all: bool) -> u64 {
        let Ok(dir) = std::fs::read_dir(&self.dir) else { return 0 };
        let logs: Vec<(PathBuf, u64)> = dir
            .filter_map(|e| e.ok())
            .filter(|e| e.file_name().to_string_lossy().contains(".log"))
            .filter_map(|e| e.metadata().ok().filter(|m| m.is_file()).map(|m| (e.path(), m.len())))
            .collect();
        self.paths.retain(|p, _| logs.iter().any(|(l, _)| l == p));
        let (mut read, mut finished) = (0, false);
        for (path, len) in logs {
            if self.paths.get(&path).is_some_and(|&(n, _)| n.map_or(!all, |n| n == len)) {
                continue;
            }
            let _ = open(&path).and_then(|mut file| {
                // One that begins as another file here does is not known by its head.
                let known = head(&mut file)?
                    .filter(|h| !self.paths.iter().any(|(p, &(_, o))| *p != path && o == Some(*h)))
                    .and_then(|h| self.heads.get(&h).copied());
                if known.is_none() && !all && len > SAVE_EACH {
                    self.paths.insert(path, (None, None));
                    return Ok(());
                }
                let from = known.unwrap_or(0);
                let to = scrub_in(&mut file, from)?;
                let n = if from > to { to } else { to - from };
                read += n;
                finished |= known.is_none() && n > SAVE_EACH;
                // After the scrub: a code may have stood in the head.
                let head = head(&mut file)?;
                if let Some(h) = head {
                    self.heads.insert(h, to);
                }
                self.paths.insert(path, (Some(to), head));
                Ok(())
            });
        }
        self.unsaved += read;
        if finished || self.unsaved > SAVE_EACH {
            self.save();
        }
        read
    }
}

static SEEN: Mutex<Option<Seen>> = Mutex::new(None);

fn look(dir: &Path, all: bool) {
    let mut held = SEEN.lock().unwrap_or_else(|e| e.into_inner());
    if held.as_ref().is_none_or(|s| s.dir != dir) {
        *held = Some(Seen::load(dir));
    }
    if let Some(seen) = held.as_mut() {
        seen.look(all);
    }
}

/// [scrub] over every log in `dir`: all of those never looked at, and what is new in the others.
pub fn sweep(dir: &Path) {
    look(dir, true);
}

/// The same for a start that must not wait on the days kept (a push's, on
/// Android): what is new alone. The page's own [sweep] reads the rest.
pub fn follow(dir: &Path) {
    look(dir, false);
}

#[cfg(test)]
mod tests {
    use super::*;

    const CASES: &str = include_str!("../../ui/test/log-mask-cases.json");
    const CODE: &str = "K7QM-2VXH-9TRB-4WNE-L3ZC-8DPY";

    /// The cases' lines, each a JSON array of strings; `masked` ones have three, `kept` two.
    fn cases() -> Vec<Vec<String>> {
        CASES.lines().map(str::trim).filter(|l| l.starts_with("[\"")).map(strings).collect()
    }

    /// The strings of one line of JSON.
    fn strings(line: &str) -> Vec<String> {
        let mut out = Vec::new();
        let mut it = line.chars();
        while it.by_ref().any(|c| c == '"') {
            let mut s = String::new();
            while let Some(c) = it.next() {
                match c {
                    '"' => break,
                    '\\' => match it.next().unwrap() {
                        'n' => s.push('\n'),
                        c @ ('"' | '\\') => s.push(c),
                        c => panic!("an escape these cases do not use: {c}"),
                    },
                    c => s.push(c),
                }
            }
            out.push(s);
        }
        out
    }

    fn scratch(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("log-mask-{}-{name}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn the_pages_cases() {
        let all = cases();
        assert!(all.iter().filter(|c| c.len() == 3).count() >= 30 && all.iter().filter(|c| c.len() == 2).count() >= 20, "{}", all.len());
        for c in all {
            let want = c.last().unwrap();
            assert_eq!(&mask(&c[1]), want, "{}", c[0]);
            assert_eq!(&mask(want), want, "{}, again", c[0]);
        }
    }

    #[test]
    fn a_file_keeps_its_length_and_all_else() {
        let dir = scratch("scrub");
        let path = dir.join("anotherim-2026-12-24.log");
        for c in cases() {
            std::fs::write(&path, &c[1]).unwrap();
            assert_eq!(scrub(&path, 0).unwrap(), c[1].len() as u64);
            let left = std::fs::read_to_string(&path).unwrap();
            assert_eq!(left.len(), c[1].len(), "{}", c[0]);
            // The stars after the mark aside, the page's own answer.
            let mut short = left.clone();
            if c.len() == 3 {
                while short.contains("[code]*") {
                    short = short.replace("[code]*", "[code]");
                }
            }
            assert_eq!(&short, c.last().unwrap(), "{}", c[0]);
        }
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_code_across_two_pieces_of_a_file_or_two_looks_goes() {
        let dir = scratch("pieces");
        let path = dir.join("anotherim-2026-12-24.log");
        for before in [PIECE - 20, PIECE - LINE - 10, PIECE - LINE + 3, 2 * PIECE - LINE - 15] {
            std::fs::write(&path, format!("{}\n{CODE}\nend\n", ".".repeat(before - 1))).unwrap();
            scrub(&path, 0).unwrap();
            let left = std::fs::read_to_string(&path).unwrap();
            assert!(left.contains(&format!("\n[code]{}\nend\n", "*".repeat(CODE.len() - 6))), "{before}");
        }
        std::fs::write(&path, &CODE[..11]).unwrap();
        let seen = scrub(&path, 0).unwrap();
        let mut f = std::fs::OpenOptions::new().append(true).open(&path).unwrap();
        writeln!(f, "{}", &CODE[11..]).unwrap();
        assert_eq!(scrub(&path, seen).unwrap(), CODE.len() as u64 + 1);
        assert!(!std::fs::read_to_string(&path).unwrap().contains("8DPY"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_folders_logs_are_looked_at_again_as_they_grow() {
        let dir = scratch("sweep");
        let holds = |n: &str| std::fs::read_to_string(dir.join(n)).unwrap().contains(CODE);
        for n in ["anotherim-2026-12-23.log", "anotherim-2026-12-24.log", "anotherim-2026-12-24.log.2", "tacky.log", "store.db"] {
            std::fs::write(dir.join(n), format!("{n} {CODE}\n")).unwrap();
        }
        sweep(&dir);
        assert!(!holds("anotherim-2026-12-23.log") && !holds("anotherim-2026-12-24.log") && !holds("anotherim-2026-12-24.log.2") && !holds("tacky.log"));
        assert!(holds("store.db"), "a log alone");
        let today = dir.join("anotherim-2026-12-24.log");
        writeln!(std::fs::OpenOptions::new().append(true).open(&today).unwrap(), "later {CODE}").unwrap();
        sweep(&dir);
        assert!(!holds("anotherim-2026-12-24.log"));
        // Moved aside, and a new one begun, shorter.
        std::fs::rename(&today, dir.join("anotherim-2026-12-24.log.3")).unwrap();
        std::fs::write(&today, format!("{CODE}\n")).unwrap();
        sweep(&dir);
        assert!(!holds("anotherim-2026-12-24.log"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn two_files_that_begin_alike_are_both_looked_at() {
        let dir = scratch("twins");
        let text = format!("{}\n{CODE}\n{}\n", "the same first line of both, longer than what a file is known by, head to tail", "x".repeat(2 * LINE));
        for n in ["a.log", "b.log"] {
            std::fs::write(dir.join(n), &text).unwrap();
        }
        sweep(&dir);
        assert!(["a.log", "b.log"].iter().all(|n| !std::fs::read_to_string(dir.join(n)).unwrap().contains(CODE)));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_file_moved_aside_during_a_look_is_the_one_written() {
        let dir = scratch("moved");
        let (path, aside) = (dir.join("anotherim-2026-12-24.log"), dir.join("anotherim-2026-12-24.log.2"));
        std::fs::write(&path, format!("before {CODE}\n")).unwrap();
        let mut file = open(&path).unwrap();
        std::fs::rename(&path, &aside).unwrap();
        std::fs::write(&path, "new\n").unwrap();
        scrub_in(&mut file, 0).unwrap();
        assert!(std::fs::read_to_string(&aside).unwrap().starts_with("before [code]*"));
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "new\n");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn the_days_kept_are_read_once_and_not_by_a_pushs_start() {
        let dir = scratch("once");
        let day = |d: u32| dir.join(format!("anotherim-2026-12-{d}.log"));
        let holds = |p: &Path| std::fs::read_to_string(p).unwrap().contains(CODE);
        let filler = "x".repeat(400 * 1024);
        for d in 20..24 {
            std::fs::write(day(d), format!("[2026-12-{d} 12:00:00.000 warning] ::frontend.start: the first line of it\n{filler} {CODE}\n")).unwrap();
        }
        // A push's start after the update: the days are left, what it writes itself is not.
        let mut push = Seen::load(&dir);
        std::fs::write(day(24), format!("[2026-12-24 12:00:00.000 warning] ::frontend.start: today {CODE}\n")).unwrap();
        assert!(push.look(false) < 1024);
        assert!(!holds(&day(24)) && holds(&day(20)));
        // Then the page's in the same process: all of them.
        assert!(push.look(true) > 1600 * 1024);
        assert!((20..25).all(|d| !holds(&day(d))));
        // Every later start: none, whatever name a file has by now.
        std::fs::rename(day(23), dir.join("anotherim-2026-12-23.log.2")).unwrap();
        for all in [true, false] {
            assert!(Seen::load(&dir).look(all) < 1024);
        }
        // What came meanwhile is, and a new file under a known name.
        writeln!(OpenOptions::new().append(true).open(day(22)).unwrap(), "later {CODE}").unwrap();
        std::fs::write(day(23), format!("[2026-12-23 13:00:00.000 warning] ::frontend.start: another first line\n{filler}{filler} {CODE}\n")).unwrap();
        let read = Seen::load(&dir).look(true);
        assert!(!holds(&day(22)) && !holds(&day(23)) && read < 900 * 1024, "{read}");
        assert!(!std::fs::read_to_string(dir.join(SEEN_FILE)).unwrap().contains("start"), "numbers alone");
        // Other rules: all again.
        std::fs::write(dir.join(SEEN_FILE), std::fs::read_to_string(dir.join(SEEN_FILE)).unwrap().replace(SEEN_RULES, "codes 0")).unwrap();
        assert!(Seen::load(&dir).look(true) > 1600 * 1024);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn the_time_goes_by_the_length_whatever_is_in_it() {
        for line in cases_long() {
            for size in [64 * 1024, 1024 * 1024] {
                let text = line.repeat(size / line.len() + 1);
                let t0 = std::time::Instant::now();
                assert_eq!(mask(&text), text, "{line}");
                let took = t0.elapsed().as_millis();
                assert!(took < 2000, "{line}: {size} bytes in {took} ms");
            }
        }
        // And a code behind or in the midst of such a line still goes.
        for words in ["test ", "1234 ", "test-1234 "] {
            let many = words.repeat(5000);
            assert_eq!(mask(&format!("{many}, {CODE}, {many}")), format!("{many}, [code], {many}"));
        }
    }

    /// The lines of `long` in the cases' file.
    fn cases_long() -> Vec<String> {
        let line = CASES.lines().find(|l| l.trim_start().starts_with("\"long\"")).unwrap();
        strings(line).split_off(1)
    }

    #[test]
    fn bytes_that_are_no_text_are_left() {
        let mut b = [&[0xff, 0xfe, b'\n'][..], CODE.as_bytes(), &[0xe2, 0x80]].concat();
        let n = b.len();
        cover_in(&mut b);
        assert_eq!((b.len(), &b[..9], &b[n - 3..]), (n, &b"\xff\xfe\n[code]"[..], &[b'*', 0xe2, 0x80][..]));
    }
}
