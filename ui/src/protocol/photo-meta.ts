/**
 * A picture without what was written beside it (issue #308): where it was
 * taken, when, with what camera, by whom. Lossless: nothing is decoded and
 * no pixel's byte changes, whole pieces of the file are left out.
 *
 * - JPEG: kept are JFIF without its thumbnail, an ICC profile, Adobe's colour
 *   mark (its own 12 bytes) and what the picture is drawn from. Exif, XMP, IPTC, comments, every other APPn and
 *   whatever follows the picture's own end go (a motion photo's video, a
 *   second picture with an Exif of its own).
 * - PNG: kept are the critical chunks and those of colour, transparency and
 *   animation (`PNG_KEEP`); texts, eXIf, the time, unknown chunks go.
 * - WebP: EXIF, XMP and unknown chunks go, VP8X's flags with them; so they do
 *   within an animation's frames.
 * - GIF: comments and application blocks go, but the loop count's and ICC.
 * - HEIC, AVIF: the picture's own items stay where they are in the file; every
 *   other byte of its data is blanked, an Exif made an empty one, the times
 *   and descriptions among the properties too. Boxes beside the picture and
 *   what is appended go (a motion photo's video). It is turned by a property
 *   (irot, imir), not by the Exif. In one that moves (an animated AVIF, a HEIC
 *   sequence) the frames stay too, where its tables say they are; its tracks'
 *   times are zero, their names, user data and own Exif blank.
 * - TIFF: every page's directory keeps the tags the picture is drawn with
 *   (`TIFF_KEEP`, the orientation with them), and every byte no kept tag
 *   points to is blanked. Not a camera's raw: that one goes as it is, or as
 *   the JPEG its camera put in it (`rawJpeg`), cleaned as any JPEG.
 *
 * The last two are full of offsets, so nothing in them moves.
 *
 * An orientation other than upright is written back as an Exif of its own
 * with nothing else in it, or the picture would lie on its side.
 *
 * The shells do the same for a file they hold by its path
 * (src-tauri/src/photo_meta.rs); test/fixtures/photo-meta.json is what both
 * are tested against.
 */

/**
 * `same`: nothing in it to drop, or no picture that holds such data.
 * `unread`: it may well hold it, and cannot be mended here (raws,
 * PSD, JPEG XL, a HEIC, AVIF or TIFF with something unknown in it, a broken file). Else the pieces of the mended file, in order.
 */
export type Mended = 'same' | 'unread' | Uint8Array[];

class Broken extends Error {}

export function mendPhoto(b: Uint8Array): Mended {
    try {
        if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return jpeg(b);
        if (text(b, 0, 8) === '\x89PNG\r\n\x1a\n') return png(b);
        if (text(b, 0, 4) === 'RIFF' && text(b, 8, 4) === 'WEBP') return webp(b);
        if (/^GIF8[79]a$/.test(text(b, 0, 6))) return gif(b);
    } catch (err) {
        if (err instanceof Broken) return 'unread';
        throw err;
    }
    try {
        if (isHeif(b)) return heif(b);
        if (['II*\0', 'MM\0*'].includes(text(b, 0, 4))) return tiff(b);
    } catch (err) {
        if (!(err instanceof Broken)) throw err;
    }
    return mayHold(b) ? 'unread' : 'same';
}

/** The kept pieces of a file, neighbours joined; whether anything was left out. */
class Kept {
    parts: Uint8Array[] = [];
    changed = false;
    #from = 0;
    #to = 0;

    constructor(readonly b: Uint8Array) {}

    /** `b[from..to)` stays. */
    keep(from: number, to: number): void {
        if (from !== this.#to) {
            this.#flush();
            this.changed = true;
            this.#from = from;
        }
        this.#to = to;
    }

    /** `bytes` in place of what is skipped there. */
    put(bytes: Uint8Array): void {
        this.#flush();
        this.#from = this.#to;
        this.parts.push(bytes);
        this.changed = true;
    }

    #flush(): void {
        if (this.#to > this.#from) this.parts.push(this.b.subarray(this.#from, this.#to));
    }

    done(): Mended {
        if (this.#to !== this.b.length) this.changed = true;
        this.#flush();
        this.#from = this.#to;
        return this.changed ? this.parts : 'same';
    }
}

// -- JPEG ----------------------------------------------------------------

function jpeg(b: Uint8Array): Mended {
    const out = new Kept(b);
    out.keep(0, 2);
    let at = 2;
    // The first Exif is the one that turns the picture.
    let exif = false;
    let drawn = false;
    for (;;) {
        // Cut short within its scans: every decoder shows what there is of it.
        if (drawn && at >= b.length) return out.done();
        const start = at;
        if (b[at] !== 0xff) throw new Broken();
        while (b[at] === 0xff) at++;
        const m = b[at++];
        if (m === undefined || m === 0 || m === 0xd8) throw new Broken();
        if (m === 0xd9) {
            if (!drawn) throw new Broken();
            out.keep(start, at);
            return out.done();
        }
        if (m === 0x01 || (m >= 0xd0 && m <= 0xd7)) {
            out.keep(start, at);
            continue;
        }
        const size = u16(b, at);
        const body = at + 2;
        const end = at + size;
        if (size < 2 || end > b.length) throw new Broken();
        at = end;
        if (m === 0xda) {
            at = scanEnd(b, end);
            drawn = true;
            out.keep(start, at);
        } else if (m === 0xe1 && !exif && text(b, body, 6) === 'Exif\0\0') {
            exif = true;
            const turn = orientation(b.subarray(body + 6, end));
            if (turn === 1) continue;
            const tiff = upright(turn);
            const own = new Uint8Array(10 + tiff.length);
            own.set([0xff, 0xe1, 0, 8 + tiff.length, 0x45, 0x78, 0x69, 0x66, 0, 0]);
            own.set(tiff, 10);
            if (same(b.subarray(start, end), own)) out.keep(start, end);
            else out.put(own);
        } else if (m === 0xe0 || m === 0xee) {
            // What a decoder reads of each and no more; a shorter one it does not take for its mark.
            const own = m === 0xe0 ? jfif(b.subarray(body, end)) : adobe(b.subarray(body, end));
            if (!own) continue;
            if (same(b.subarray(body, end), own)) out.keep(start, end);
            else out.put(join([new Uint8Array([0xff, m, 0, own.length + 2]), own]));
        } else if (stays(b, m, body)) out.keep(start, end);
    }
}

/** JFIF's 14 bytes, the thumbnail's size none. */
function jfif(body: Uint8Array): Uint8Array | null {
    if (text(body, 0, 5) !== 'JFIF\0' || body.length < 14) return null;
    const own = body.slice(0, 14);
    own.fill(0, 12);
    return own;
}

/** Adobe's 12 bytes, the last of them how the colours are told. */
function adobe(body: Uint8Array): Uint8Array | null {
    return text(body, 0, 5) === 'Adobe' && body.length >= 12 ? body.subarray(0, 12) : null;
}

function stays(b: Uint8Array, m: number, body: number): boolean {
    if (m === 0xe2) return text(b, body, 12) === 'ICC_PROFILE\0';
    return !(m >= 0xe0 && m <= 0xef) && m !== 0xfe;
}

/** Where the scan's data ends: at the next marker that is neither a stuffed FF nor a restart. */
function scanEnd(b: Uint8Array, from: number): number {
    for (let at = from; ; ) {
        at = b.indexOf(0xff, at);
        if (at < 0) return b.length;
        let m = at + 1;
        while (b[m] === 0xff) m++;
        const v = b[m];
        if (v === undefined) return b.length;
        if (v !== 0 && !(v >= 0xd0 && v <= 0xd7)) return at;
        at = m + 1;
    }
}

// -- PNG -----------------------------------------------------------------

/** The ancillary chunks a picture is drawn with. A critical one (a capital first letter) stays whatever it is. */
const PNG_KEEP = new Set(['tRNS', 'cHRM', 'gAMA', 'iCCP', 'sBIT', 'sRGB', 'cICP', 'mDCV', 'mDCv', 'cLLI', 'cLLi', 'bKGD', 'hIST', 'pHYs', 'acTL', 'fcTL', 'fdAT']);

/** The names colour profiles commonly go by: any other may be a person's or a machine's. */
const ICC_NAME = /^(icc|icc[ _-]profile|photoshop icc profile|(srgb|adobe ?rgb|display[ -]?p3|dci[ -]?p3|prophoto|rec\.? ?\d+|bt\.? ?\d+|gr[ae]y|apple rgb|kcgcolorspace)[\w .()-]*)$/i;

function png(b: Uint8Array): Mended {
    const out = new Kept(b);
    out.keep(0, 8);
    let exif = false;
    for (let at = 8; ; ) {
        if (at + 12 > b.length) throw new Broken();
        const size = u32(b, at);
        const type = text(b, at + 4, 4);
        const data = at + 8;
        const end = data + size + 4;
        if (end > b.length || !/^[A-Za-z]{4}$/.test(type)) throw new Broken();
        if (type === 'IEND') {
            out.keep(at, end);
            return out.done();
        }
        if (type === 'eXIf') {
            const turn = exif ? 1 : orientation(b.subarray(data, end - 4));
            exif = true;
            if (turn !== 1) {
                const own = pngChunk('eXIf', upright(turn));
                if (same(b.subarray(at, end), own)) out.keep(at, end);
                else out.put(own);
            }
        } else if (type === 'iCCP') {
            const nul = b.indexOf(0, data);
            if (nul < 0 || nul >= end - 4) throw new Broken();
            if (ICC_NAME.test(text(b, data, nul - data))) out.keep(at, end);
            else out.put(pngChunk('iCCP', join([ascii('icc'), b.subarray(nul, end - 4)])));
        } else if (/^[A-Z]/.test(type) || PNG_KEEP.has(type)) out.keep(at, end);
        at = end;
    }
}

function pngChunk(type: string, data: Uint8Array): Uint8Array {
    const c = new Uint8Array(12 + data.length);
    const v = new DataView(c.buffer);
    v.setUint32(0, data.length);
    c.set(ascii(type), 4);
    c.set(data, 8);
    v.setUint32(8 + data.length, crc32(c.subarray(4, 8 + data.length)));
    return c;
}

function crc32(b: Uint8Array): number {
    let c = 0xffffffff;
    for (const x of b) {
        c ^= x;
        for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1;
    }
    return (c ^ 0xffffffff) >>> 0;
}

// -- WebP ----------------------------------------------------------------

const WEBP_KEEP = new Set(['VP8X', 'VP8 ', 'VP8L', 'ALPH', 'ANIM', 'ANMF', 'ICCP']);
const [WEBP_EXIF, WEBP_XMP] = [0x08, 0x04];

function webp(b: Uint8Array): Mended {
    const total = 8 + u32le(b, 4);
    if (total > b.length) throw new Broken();
    const parts: Uint8Array[] = [];
    let changed = total !== b.length;
    let head: Uint8Array | null = null;
    let exif = false;
    let turn = 1;
    let kept = false;
    for (let at = 12; at < total; ) {
        if (at + 8 > total) throw new Broken();
        const type = text(b, at, 4);
        const end = at + 8 + u32le(b, at + 4);
        if (end > total) throw new Broken();
        // A chunk of an odd length has a byte after it, which some leave out at the very end.
        const next = Math.min(end + (end & 1), total);
        const chunk = b.subarray(at, next);
        const from = at;
        at = next;
        if (WEBP_KEEP.has(type)) {
            if (type === 'VP8X' && !head) {
                if (chunk.length < 18) throw new Broken();
                parts.push((head = chunk.slice()));
            } else if (type === 'ANMF') {
                const own = webpFrame(b.subarray(from + 8, end));
                if (own) {
                    parts.push(own);
                    changed = kept = true;
                    continue;
                }
                parts.push(chunk);
            } else parts.push(chunk);
            if (type !== 'VP8X') kept = true;
            if (end & 1 && next === end) {
                parts.push(new Uint8Array(1));
                changed = true;
            }
            continue;
        }
        if (type === 'EXIF' && !exif) {
            exif = true;
            const tiffAt = text(chunk, 8, 6) === 'Exif\0\0' ? 14 : 8;
            turn = head ? orientation(chunk.subarray(tiffAt)) : 1;
            if (turn !== 1) {
                const tiff = upright(turn);
                const own = join([ascii('EXIF'), le32(tiff.length), tiff]);
                parts.push(own);
                if (same(own, chunk)) continue;
            }
        }
        changed = true;
    }
    if (!kept) throw new Broken();
    if (head) {
        const was = head[8]!;
        head[8] = (was & ~(WEBP_EXIF | WEBP_XMP)) | (turn === 1 ? 0 : WEBP_EXIF);
        if (head[8] !== was) changed = true;
    }
    if (!changed) return 'same';
    const size = parts.reduce((n, p) => n + p.length, 4);
    return [join([ascii('RIFF'), le32(size), ascii('WEBP')]), ...parts];
}

/** What a frame of an animation is drawn from. */
const WEBP_FRAME = new Set(['ALPH', 'VP8 ', 'VP8L']);

/** An ANMF chunk of the frame `b` with nothing else in it; null where nothing else is. */
function webpFrame(b: Uint8Array): Uint8Array | null {
    const parts: Uint8Array[] = [b.subarray(0, 16)];
    let changed = false;
    for (let at = 16; at < b.length; ) {
        const end = at + 8 + u32le(b, at + 4);
        if (at + 8 > b.length || end > b.length) throw new Broken();
        const next = Math.min(end + (end & 1), b.length);
        if (WEBP_FRAME.has(text(b, at, 4))) {
            parts.push(b.subarray(at, next));
            if (end & 1 && next === end) {
                parts.push(new Uint8Array(1));
                changed = true;
            }
        } else changed = true;
        at = next;
    }
    if (parts.length < 2) throw new Broken();
    if (!changed) return null;
    const body = join(parts);
    return join([ascii('ANMF'), le32(body.length), body]);
}

// -- GIF -----------------------------------------------------------------

function gif(b: Uint8Array): Mended {
    const out = new Kept(b);
    if (b.length < 13) throw new Broken();
    let at = 13 + palette(b[10]!);
    out.keep(0, at);
    let drawn = false;
    for (;;) {
        // Many end without the trailer.
        if (drawn && at === b.length) return out.done();
        const start = at;
        const kind = b[at];
        if (kind === 0x3b) {
            out.keep(start, at + 1);
            return out.done();
        }
        if (kind === 0x2c) {
            if (at + 10 > b.length) throw new Broken();
            at = blocks(b, at + 10 + palette(b[at + 9]!) + 1);
            drawn = true;
            out.keep(start, at);
        } else if (kind === 0x21) {
            const label = b[at + 1];
            at = blocks(b, at + 2);
            const app = label === 0xff ? text(b, start + 3, 11) : '';
            if (label !== 0xfe && (label !== 0xff || /^(NETSCAPE2\.0|ANIMEXTS1\.0|ICCRGBG1012)$/.test(app))) out.keep(start, at);
        } else throw new Broken();
    }
}

function palette(flags: number): number {
    return flags & 0x80 ? 3 << ((flags & 7) + 1) : 0;
}

/** The end of a run of GIF sub-blocks. */
function blocks(b: Uint8Array, at: number): number {
    for (;;) {
        const n = b[at];
        if (n === undefined || at + 1 + n > b.length) throw new Broken();
        at += 1 + n;
        if (!n) return at;
    }
}

// -- what is mended in place ------------------------------------------------

/** The most boxes, items, extents, directories or strips one file is read for. */
const MANY = 1 << 16;

/** A stretch of the file: `[from, to)`. */
interface Span {
    from: number;
    to: number;
}

/** What `out`, a copy of `b` mended in place, comes to when it ends at `end`. */
function inPlace(b: Uint8Array, out: Uint8Array, end: number): Mended {
    if (end === b.length && same(b, out)) return 'same';
    return [out.subarray(0, end)];
}

function byPlace(a: Span, b: Span): number {
    return a.from - b.from || a.to - b.to;
}

/** The spans' union, in order. */
function union(spans: readonly Span[]): Span[] {
    const all: Span[] = [];
    for (const s of [...spans].sort(byPlace)) {
        const last = all.at(-1);
        if (s.to <= s.from) continue;
        if (last && s.from <= last.to) last.to = Math.max(last.to, s.to);
        else all.push({ from: s.from, to: s.to });
    }
    return all;
}

/** Whether a span of the one union shares a byte with one of the other. */
function meet(a: readonly Span[], b: readonly Span[]): boolean {
    for (let i = 0, k = 0; i < a.length && k < b.length; ) {
        if (a[i]!.to <= b[k]!.from) i++;
        else if (b[k]!.to <= a[i]!.from) k++;
        else return true;
    }
    return false;
}

/** A picture within the picture (a thumbnail, a JPEG strip, a WebP tile) mended in its own place; what it no longer takes is blank. */
function within(b: Uint8Array, out: Uint8Array, s: Span): void {
    const own = b.subarray(s.from, s.to);
    let mended: Mended = 'unread';
    if (own[0] === 0xff && own[1] === 0xd8) mended = jpeg(own);
    else if (text(own, 0, 4) === 'RIFF' && text(own, 8, 4) === 'WEBP') mended = webp(own);
    if (mended === 'same') return;
    if (mended === 'unread' || mended.reduce((n, p) => n + p.length, 0) > own.length) throw new Broken();
    out.fill(0, s.from, s.to);
    out.set(join(mended), s.from);
}

// -- HEIC, AVIF --------------------------------------------------------------

function isHeif(b: Uint8Array): boolean {
    return text(b, 4, 4) === 'ftyp' && /^(.{4})*?(hei[cxms]|hev[cxms]|mif[123]|msf1|avi[fs]|crx )/s.test(text(b, 8, Math.min(u32(b, 0), 136) - 8));
}

/** The items a picture is made of. */
const ITEMS = new Set(['hvc1', 'av01', 'avc1', 'vvc1', 'jpeg', 'grid', 'iovl', 'iden', 'tmap']);
/** The properties it is drawn with, and those that tell of it: when, by what name. */
const PROPS = new Set(['ispe', 'pixi', 'colr', 'hvcC', 'av1C', 'avcC', 'vvcC', 'lhvC', 'irot', 'imir', 'clap', 'pasp', 'auxC', 'rloc', 'lsel', 'a1op', 'a1lx', 'clli', 'mdcv', 'cclv', 'amve', 'oinf', 'tols', 'iscl', 'cmin', 'cmex']);
/** Apple's own of a spatial photo's two cameras, from before `cmin` and `cmex`: a few numbers. */
const PROPS_APPLE = new Set(['22cc04c7d6d94e079d904eb6ecbaf3a3', '4363e9145b7d4aab97aebea69803b434', 'de22508536cb436587432f8705e7c78a']);
const PROPS_TOLD = new Set(['udes', 'altt', 'crtt', 'mdft']);
/** What encoders call their items: any other name is blanked. */
const ITEM_NAMES = new Set(['Color', 'Alpha', 'Exif', 'XMP']);
/** The brands of a file whose picture moves. */
const MOVES = /^(.{4})*?(avis|msf1|hev[cxms])/s;
/** What a track of frames is made of, box within box; anything else in one is not understood, but what is blanked. */
const TRACK_TIMES = new Set(['mvhd', 'tkhd', 'mdhd']);
const TRACK_TOLD = new Set(['free', 'skip', 'udta', 'uuid']);
const TRACK_WITHIN: Record<string, string[]> = {
    moov: ['mvhd', 'trak'],
    trak: ['tkhd', 'tref', 'edts', 'mdia'],
    edts: ['elst'],
    mdia: ['mdhd', 'hdlr', 'minf'],
    minf: ['vmhd', 'nmhd', 'hdlr', 'dinf', 'stbl'],
    stbl: ['stsd', 'stts', 'ctts', 'cslg', 'stsc', 'stsz', 'stco', 'co64', 'stss', 'sdtp', 'sbgp', 'sgpd'],
    av01: ['av1C', 'colr', 'pixi', 'ccst', 'auxi', 'pasp', 'clap', 'clli', 'mdcv', 'cclv', 'btrt', 'fiel'],
    hvc1: ['hvcC', 'colr', 'pixi', 'ccst', 'auxi', 'pasp', 'clap', 'clli', 'mdcv', 'cclv', 'btrt', 'fiel'],
};
const EMPTY_XMP = '<x:xmpmeta xmlns:x="adobe:ns:meta/"/>';

interface Box {
    type: string;
    at: number;
    body: number;
    end: number;
}

/** The box at `at`, none where no whole one fits before `end`. */
function boxAt(b: Uint8Array, at: number, end: number): Box | null {
    if (at + 8 > end) return null;
    let size = u32(b, at);
    let body = at + 8;
    if (size === 1) {
        if (at + 16 > end) return null;
        size = u32(b, body) * 2 ** 32 + u32(b, body + 4);
        body += 8;
    } else if (size === 0) size = end - at;
    return size < body - at || size > end - at ? null : { type: text(b, at + 4, 4), at, body, end: at + size };
}

function boxes(b: Uint8Array, from: number, end: number): Box[] {
    const all: Box[] = [];
    for (let at = from; at < end; at = all.at(-1)!.end) {
        const box = boxAt(b, at, end);
        if (!box || all.length === MANY) throw new Broken();
        all.push(box);
    }
    return all;
}

/** Reads on within a box, never past its end. */
class Cursor {
    constructor(
        readonly b: Uint8Array,
        public at: number,
        readonly end: number,
    ) {}

    skip(n: number): number {
        const at = this.at;
        if (at + n > this.end) throw new Broken();
        this.at += n;
        return at;
    }

    /** A number of `n` bytes; one past 2^53 is no place in any file, exact or not. */
    num(n: number): number {
        const at = this.skip(n);
        let v = 0;
        for (let i = 0; i < n; i++) v = v * 256 + this.b[at + i]!;
        return v;
    }

    /** A string up to its NUL. */
    str(): Span {
        const from = this.at;
        const n = this.b.subarray(from, this.end).indexOf(0);
        if (n < 0) throw new Broken();
        this.at = from + n + 1;
        return { from, to: from + n };
    }
}

/** What becomes of an item: `keep`, or blanked, as an empty Exif or XMP. */
type Fate = 'keep' | 'exif' | 'xmp' | 'blank';

function heif(b: Uint8Array): Mended {
    const out = b.slice();
    let end = b.length;
    let meta: Box | null = null;
    const top: Box[] = [];
    const data: Span[] = [];
    let film: Box | null = null;
    for (let at = 0; at < b.length; at = top.at(-1)!.end) {
        const box = boxAt(b, at, b.length);
        const type = box?.type ?? text(b, at + 4, 4);
        // Another file, or no box at all, after the picture's own.
        if (meta && (box ? type === 'ftyp' : !['meta', 'mdat', 'moov', 'moof'].includes(type))) {
            end = at;
            break;
        }
        if (!box || type === 'moof' || (type === 'ftyp' && at) || top.length === MANY) throw new Broken();
        if (type === 'moov') {
            // A still's tracks are something else than its frames.
            if (film || !MOVES.test(text(b, 8, Math.min(u32(b, 0), 136) - 8))) throw new Broken();
            film = box;
        } else if (type === 'meta') {
            if (meta) throw new Broken();
            meta = box;
        } else if (type === 'mdat') data.push({ from: box.body, to: box.end });
        else if (type !== 'ftyp') blank(out, box);
        top.push(box);
    }
    if (!meta || meta.end - meta.body < 4) throw new Broken();
    // The boxes blanked at the very end need not be there at all.
    for (let box = top.pop(); box && !['ftyp', 'meta', 'mdat', 'moov'].includes(box.type); box = top.pop()) {
        if (!same(b.subarray(box.at, box.end), out.subarray(box.at, box.end))) end = box.at;
    }

    const own = new Map<string, Box>();
    for (const box of boxes(b, meta.body + 4, meta.end)) {
        if (['free', 'skip', 'uuid', 'xml ', 'bxml'].includes(box.type)) blank(out, box);
        else if (own.has(box.type) || !['hdlr', 'pitm', 'iinf', 'iloc', 'iprp', 'iref', 'idat', 'grpl', 'dinf'].includes(box.type)) throw new Broken();
        else own.set(box.type, box);
    }
    const need = (type: string): Box => {
        const box = own.get(type);
        if (!box) throw new Broken();
        return box;
    };
    // The handler's name is free text.
    const hdlr = need('hdlr');
    if (hdlr.end - hdlr.body < 24 || text(b, hdlr.body + 8, 4) !== 'pict') throw new Broken();
    out.fill(0, hdlr.body + 24, hdlr.end);
    // No longer than it is with "in this very file" alone in it.
    const dinf = own.get('dinf');
    if (dinf && dinf.end - dinf.at !== 36) throw new Broken();
    properties(b, out, need('iprp'));
    const fates = items(b, out, need('iinf'));
    const pitm = need('pitm');
    const first = new Cursor(b, pitm.body, pitm.end);
    const wide = first.num(4) >= 2 ** 24;
    if (fates.get(first.num(wide ? 4 : 2))?.fate !== 'keep') throw new Broken();

    const idat = own.get('idat');
    if (idat) data.push({ from: idat.body, to: idat.end });
    const places = locations(b, need('iloc'), idat);
    const kept: Span[] = [];
    const gone: Span[] = [];
    const inner: Span[] = [];
    let looked = 0;
    for (const [id, spans] of places) {
        const item = fates.get(id);
        if (!item) throw new Broken();
        for (const s of spans) (item.fate === 'keep' ? kept : gone).push(s);
        if (item.type !== 'jpeg') continue;
        // Read once each, not one place of the file over and over.
        if (spans.length !== 1 || (looked += spans[0]!.to - spans[0]!.from) > b.length) throw new Broken();
        inner.push(spans[0]!);
    }
    if (film) tracks(b, out, film, kept, gone);
    const stay = union(kept);
    if (meet(stay, union(gone))) throw new Broken();
    covered(union([...kept, ...gone]), union(data));
    for (const s of data) out.fill(0, s.from, s.to);
    for (const s of stay) out.set(b.subarray(s.from, s.to), s.from);
    for (const s of inner) within(b, out, s);
    for (const [id, spans] of places) {
        const { fate } = fates.get(id)!;
        if (fate === 'exif') {
            // Where the whole of one does not fit, its mark alone: some refuse a picture whose Exif has none.
            const own = join([new Uint8Array(4), upright(1)]);
            if (!lay(out, spans, own, 0)) lay(out, spans, own.subarray(0, 8), 0);
        }
        if (fate === 'xmp') lay(out, spans, ascii(EMPTY_XMP), 0x20);
    }
    return inPlace(b, out, end);
}

/** The tracks of a picture that moves, blanked in `out` but for what plays them: where their frames are to `kept`, what is said beside them to `gone`. */
function tracks(b: Uint8Array, out: Uint8Array, film: Box, kept: Span[], gone: Span[]): void {
    let left = MANY;
    const walk = (parent: string, from: number, end: number): void => {
        const own = new Map<string, Box>();
        for (const box of boxes(b, from, end)) {
            const { type, body } = box;
            if (!left--) throw new Broken();
            if (TRACK_TOLD.has(type)) blank(out, box);
            else if (type === 'meta' && (parent === 'moov' || parent === 'trak')) {
                // Of a track: its Exif and XMP, their bytes elsewhere in the file.
                const iloc = boxes(b, body + 4, box.end).find((x) => x.type === 'iloc');
                if (iloc) for (const spans of locations(b, iloc, undefined).values()) for (const s of spans) gone.push(s);
                blank(out, box);
            } else if (!TRACK_WITHIN[parent]!.includes(type) || (own.has(type) && !['trak', 'sbgp', 'sgpd'].includes(type))) throw new Broken();
            else if (TRACK_TIMES.has(type)) {
                const times = b[body] === 1 ? 16 : 8;
                if (box.end - body < 4 + times + 12) throw new Broken();
                out.fill(0, body + 4, body + 4 + times);
            } else if (type === 'hdlr') {
                if (box.end - body < 24 || !['pict', 'vide', 'auxv', 'url '].includes(text(b, body + 8, 4))) throw new Broken();
                out.fill(0, body + 24, box.end);
            } else if (type === 'dinf') {
                if (box.end - box.at !== 36) throw new Broken();
            } else if (type === 'stsd') {
                for (const entry of boxes(b, body + 8, box.end)) {
                    if (!['av01', 'hvc1'].includes(entry.type) || entry.end - entry.body < 78) throw new Broken();
                    // The compressor's name, up to 31 letters of anyone's.
                    out.fill(0, entry.body + 42, entry.body + 74);
                    walk(entry.type, entry.body + 78, entry.end);
                }
            } else if (TRACK_WITHIN[type]) walk(type, body, box.end);
            own.set(type, box);
        }
        if (parent === 'stbl') for (const s of frames(b, own)) if (kept.push(s) > MANY * 4) throw new Broken();
    };
    walk('moov', film.body, film.end);
}

/** Where a track's samples are, by its tables: one span a chunk, for they lie in it one after another. */
function frames(b: Uint8Array, stbl: ReadonlyMap<string, Box>): Span[] {
    const table = (type: string): Cursor => {
        const box = stbl.get(type);
        if (!box) throw new Broken();
        const c = new Cursor(b, box.body, box.end);
        c.skip(4);
        return c;
    };
    const wide = stbl.has('co64');
    if (wide && stbl.has('stco')) throw new Broken();
    const [sizes, runs, chunks] = [table('stsz'), table('stsc'), table(wide ? 'co64' : 'stco')];
    const each = sizes.num(4);
    let left = sizes.num(4);
    let more = runs.num(4);
    const count = chunks.num(4);
    if (left > MANY || count > MANY || !left) throw new Broken();
    const all: Span[] = [];
    let next = more-- ? runs.num(4) : 0;
    let per = 0;
    if (next !== 1) throw new Broken();
    for (let chunk = 1; chunk <= count; chunk++) {
        if (chunk === next) {
            per = runs.num(4);
            runs.skip(4);
            next = more > 0 ? runs.num(4) : 0;
            if (next && next <= chunk) throw new Broken();
            more--;
        }
        const from = chunks.num(wide ? 8 : 4);
        let to = from;
        if (per > left) throw new Broken();
        left -= per;
        for (let i = 0; i < per; i++) to += each || sizes.num(4);
        if (to > b.length || from >= to) throw new Broken();
        all.push({ from, to });
    }
    if (left) throw new Broken();
    return all;
}

/** Makes a box one of free space, nothing in it. */
function blank(out: Uint8Array, box: Box): void {
    out.set(ascii('free'), box.at + 4);
    out.fill(0, box.body, box.end);
}

/** Each of `spans` lies in one of `places`; both are unions. */
function covered(spans: readonly Span[], places: readonly Span[]): void {
    let i = 0;
    for (const s of spans) {
        while (i < places.length && places[i]!.to < s.to) i++;
        if (!places[i] || places[i]!.from > s.from) throw new Broken();
    }
}

/** `bytes` and then `pad` over what the spans hold, if it fits. */
function lay(out: Uint8Array, spans: readonly Span[], bytes: Uint8Array, pad: number): boolean {
    if (spans.reduce((n, s) => n + s.to - s.from, 0) < bytes.length) return false;
    let done = 0;
    for (const s of spans) {
        out.fill(pad, s.from, s.to);
        const part = bytes.subarray(done, done + s.to - s.from);
        out.set(part, s.from);
        done += part.length;
    }
    return true;
}

function properties(b: Uint8Array, out: Uint8Array, iprp: Box): void {
    let held = false;
    for (const box of boxes(b, iprp.body, iprp.end)) {
        if (box.type === 'ipma') continue;
        if (box.type !== 'ipco' || held) throw new Broken();
        held = true;
        // Named by their number, so each stays one.
        for (const p of boxes(b, box.body, box.end)) {
            if (p.type === 'free' || p.type === 'skip') blank(out, p);
            else if (PROPS_TOLD.has(p.type)) out.fill(0, Math.min(p.body + 4, p.end), p.end);
            else if (p.type === 'uuid' && p.end - p.body <= 64 && PROPS_APPLE.has(hex(b.subarray(p.body, Math.min(p.body + 16, p.end))))) continue;
            else if (!PROPS.has(p.type)) throw new Broken();
        }
    }
    if (!held) throw new Broken();
}

function items(b: Uint8Array, out: Uint8Array, iinf: Box): Map<number, { type: string; fate: Fate }> {
    const all = new Map<number, { type: string; fate: Fate }>();
    const head = new Cursor(b, iinf.body, iinf.end);
    const count = head.num(head.num(4) < 2 ** 24 ? 2 : 4);
    const entries = boxes(b, head.at, iinf.end);
    if (entries.length !== count) throw new Broken();
    for (const box of entries) {
        const c = new Cursor(b, box.body, box.end);
        const version = c.num(1);
        c.skip(3);
        if (box.type !== 'infe' || (version !== 2 && version !== 3)) throw new Broken();
        const id = c.num(version === 2 ? 2 : 4);
        // Protected ones are nobody's to read.
        if (all.has(id) || c.num(2) !== 0) throw new Broken();
        const type = text(b, c.skip(4), 4);
        const name = c.str();
        if (name.to - name.from > 5 || !ITEM_NAMES.has(text(b, name.from, name.to - name.from))) out.fill(0x20, name.from, name.to);
        let fate: Fate = 'keep';
        if (type === 'Exif') fate = 'exif';
        else if (type === 'mime') {
            const kind = c.str();
            const said = text(b, kind.from, Math.min(kind.to - kind.from, 32));
            if (said.startsWith('image/')) throw new Broken();
            const plain = c.at === c.end || b[c.at] === 0;
            fate = said === 'application/rdf+xml' && plain ? 'xmp' : 'blank';
            if (!plain) c.str();
        } else if (type === 'iptc') fate = 'blank';
        else if (!ITEMS.has(type)) throw new Broken();
        out.fill(0, c.at, c.end);
        all.set(id, { type, fate });
    }
    return all;
}

/** Where in the file each item lies. */
function locations(b: Uint8Array, iloc: Box, idat: Box | undefined): Map<number, Span[]> {
    const all = new Map<number, Span[]>();
    const c = new Cursor(b, iloc.body, iloc.end);
    const version = c.num(1);
    c.skip(3);
    const sizes = c.num(2);
    const [offset, length, base, index] = [sizes >> 12, (sizes >> 8) & 15, (sizes >> 4) & 15, version ? sizes & 15 : 0] as const;
    // An extent of no told length is the whole file.
    if (version > 2 || !length || [offset, length, base, index].some((n) => n % 4 || n > 8)) throw new Broken();
    const count = c.num(version < 2 ? 2 : 4);
    let extents = 0;
    for (let i = 0; i < count; i++) {
        const id = c.num(version < 2 ? 2 : 4);
        const way = version ? c.num(2) & 15 : 0;
        // Neither within another item nor in another file.
        if (all.has(id) || way > 1 || c.num(2) !== 0) throw new Broken();
        const area = way ? idat : { body: 0, end: b.length };
        const start = c.num(base);
        const n = c.num(2);
        if ((extents += n) > MANY || all.size === MANY || !area) throw new Broken();
        const spans: Span[] = [];
        for (let k = 0; k < n; k++) {
            c.skip(index);
            const from = area.body + start + c.num(offset);
            const to = from + c.num(length);
            if (to <= from || to > area.end) throw new Broken();
            spans.push({ from, to });
        }
        all.set(id, spans);
    }
    return all;
}

// -- TIFF ----------------------------------------------------------------------

/** The tags a picture is drawn with, all of them numbers: its size, its samples, where they are, its colours, its place on the page and its turn. */
const TIFF_KEEP = new Set([
    254, 255, 256, 257, 258, 259, 262, 263, 264, 265, 266, 273, 274, 277, 278, 279, 280, 281, 282, 283, 284, 286, 287, 288, 289, 290, 291, 292, 293, 296, 297, 301, 317, 318, 319, 320,
    321, 322, 323, 324, 325, 326, 327, 328, 330, 332, 334, 336, 338, 339, 340, 341, 342, 346, 347, 433, 529, 530, 531, 532, 32995, 32996, 32997, 32998, 34675,
]);
/** Those of a raw, of the old kind of JPEG within, of LERC: not drawn by the tags above alone. */
const TIFF_OTHER = new Set([512, 513, 514, 515, 517, 518, 519, 520, 521, 33421, 33422, 50674, 50706, 50707]);
const [STRIPS, STRIP_SIZES, TILES, TILE_SIZES, SUB_IFDS, JPEG_TABLES, ICC] = [273, 279, 324, 325, 330, 347, 34675];
/** Of directories of their own: the Exif, the GPS, the interoperability one. */
const TIFF_LINKS = new Set([34665, 34853, 40965]);
/** A value's bytes, by its type. */
const TIFF_SIZES = [0, 1, 1, 2, 4, 8, 1, 1, 2, 4, 8, 4, 8, 4];
const TIFF_PACKED = new Set([1, 2, 3, 4, 5, 7, 8, 32773, 32946, 34925, 50000, 50001]);
const TIFF_COLOURS = new Set([0, 1, 2, 3, 4, 5, 6, 8, 9, 10]);

interface Tag {
    /** Where its entry is, and its value. */
    row: number;
    at: number;
    type: number;
    count: number;
}

function tiff(b: Uint8Array): Mended {
    // A Canon raw has its own mark.
    if (text(b, 8, 2) === 'CR') throw new Broken();
    const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
    const little = b[0] === 0x49;
    const inside = (from: number, n: number): number => {
        if (from + n > b.length) throw new Broken();
        return from;
    };
    const short = (at: number) => v.getUint16(inside(at, 2), little);
    const long = (at: number) => v.getUint32(inside(at, 4), little);

    /** The directories with the entries that stay. */
    const pages: Array<{ at: number; end: number; rows: number[] }> = [];
    const seen = new Set<number>();
    const read = new Set<number>();
    /** What must share no byte with anything else kept. */
    const alone: Span[] = [{ from: 0, to: 8 }];
    const values: Span[] = [];
    const strips: Span[] = [];
    const gone: Span[] = [];
    const inner: Span[] = [];
    let entries = 0;
    const next = [long(4)];
    for (let at = next.pop(); at !== undefined; at = next.pop()) {
        if (!at) continue;
        const n = short(at);
        const end = inside(at + 2 + n * 12 + 4, 0);
        if (seen.has(at) || seen.size === MANY || (entries += n) * 12 > b.length) throw new Broken();
        seen.add(at);
        alone.push({ from: at, to: end });
        const tags = new Map<number, Tag>();
        const rows: number[] = [];
        for (let row = at + 2; row < end - 4; row += 12) {
            const [tag, type, count] = [short(row), short(row + 2), long(row + 4)];
            const size = (TIFF_SIZES[type] ?? 0) * count;
            if (!size || TIFF_OTHER.has(tag)) throw new Broken();
            const value = size > 4 ? inside(long(row + 8), size) : row + 8;
            const keep = TIFF_KEEP.has(tag);
            if (keep) {
                if (tags.has(tag) || type === 2 || (type === 7 && tag !== ICC && tag !== JPEG_TABLES)) throw new Broken();
                tags.set(tag, { row, at: value, type, count });
                rows.push(row);
            }
            if (size > 4) (keep ? values : gone).push({ from: value, to: value + size });
            if (TIFF_LINKS.has(tag)) gone.push({ from: long(row + 8), to: long(row + 8) + 2 });
        }
        pages.push({ at, end, rows });
        next.push(long(end - 4));

        const numbers = (tag: number, or: number[] = []): number[] => {
            const t = tags.get(tag);
            if (!t) return or;
            if (t.count > MANY * 4 || ![3, 4, 13].includes(t.type)) throw new Broken();
            return Array.from({ length: t.count }, (_, i) => (t.type === 3 ? short(t.at + i * 2) : long(t.at + i * 4)));
        };
        const number = (tag: number, or?: number): number => {
            const n = numbers(tag)[0] ?? or;
            if (n === undefined) throw new Broken();
            return n;
        };
        const subs = numbers(SUB_IFDS);
        if (subs.length > MANY || next.length > MANY) throw new Broken();
        next.push(...subs);

        const packed = number(259, 1);
        if (!TIFF_PACKED.has(packed) || !TIFF_COLOURS.has(number(262))) throw new Broken();
        const tiled = tags.has(TILES);
        if (tiled && tags.has(STRIPS)) throw new Broken();
        const from = numbers(tiled ? TILES : STRIPS);
        const sizes = numbers(tiled ? TILE_SIZES : STRIP_SIZES);
        if (!from.length || from.length !== sizes.length || strips.length + from.length > MANY * 4) throw new Broken();
        let all = 0;
        from.forEach((start, i) => {
            const size = sizes[i]!;
            // A tile left out has neither.
            if (!size && !start) return;
            if (!size) throw new Broken();
            const strip = { from: inside(start, size), to: start + size };
            strips.push(strip);
            all += size;
            if (packed === 7 || packed === 50001) inner.push(strip);
        });
        // Samples past the told sizes would be blanked: packed ones cannot be reckoned, a decoder needs their sizes.
        if (packed === 1 && all < samples(number, numbers, tiled)) throw new Broken();
        if (!all) throw new Broken();
        const tables = tags.get(JPEG_TABLES);
        if (tables) {
            const [t, size] = [tables.at, tables.count];
            if (![1, 7].includes(tables.type) || size < 4 || size > MANY) throw new Broken();
            // Ended as a picture is, with a scan of nothing.
            if (!read.has(t) && (u16(b, t) !== 0xffd8 || u16(b, t + size - 2) !== 0xffd9 || jpeg(join([b.subarray(t, t + size - 2), new Uint8Array([0xff, 0xda, 0, 2])])) !== 'same')) throw new Broken();
            read.add(t);
        }
    }

    // One strip may be told of twice, no two may share a part.
    let last: Span = { from: 0, to: 0 };
    for (const s of strips.sort(byPlace)) {
        if (s.from < last.to && (s.from !== last.from || s.to !== last.to)) throw new Broken();
        last = s;
    }
    last = { from: 0, to: 0 };
    for (const s of alone.sort(byPlace)) {
        if (s.from < last.to) throw new Broken();
        last = s;
    }
    const drawn = union([...values, ...strips]);
    const stay = union([...drawn, ...alone]);
    if (meet(union(alone), drawn) || meet(stay, union(gone))) throw new Broken();

    const out = new Uint8Array(b.length);
    for (const s of stay) out.set(b.subarray(s.from, s.to), s.from);
    last = { from: 0, to: 0 };
    for (const s of inner.sort(byPlace)) {
        if (s.from !== last.from) within(b, out, s);
        last = s;
    }
    for (const { at, end, rows } of pages) {
        out.fill(0, at, end);
        new DataView(out.buffer).setUint16(at, rows.length, little);
        let to = at + 2;
        for (const row of rows) {
            out.set(b.subarray(row, row + 12), to);
            to += 12;
        }
        out.set(b.subarray(end - 4, end), to);
    }
    // What followed the picture need not be there, blank, at all.
    const end = stay.at(-1)!.to;
    return inPlace(b, out, b.subarray(end).some((x) => x !== 0) ? end : b.length);
}

/** The bytes a page's samples take, unpacked. */
function samples(number: (tag: number, or?: number) => number, numbers: (tag: number, or?: number[]) => number[], tiled: boolean): number {
    const [w, h, each] = [number(256), number(257), number(277, 1)];
    let bits = numbers(258, [1]);
    if (bits.length !== each) bits = new Array<number>(Math.min(each, MANY)).fill(bits[0]!);
    // Each plane's own, or all in one.
    const planes = number(284, 1) === 2 ? bits : [bits.reduce((n, d) => n + d, 0)];
    const row = (wide: number) => planes.reduce((n, d) => n + Math.ceil((wide * d) / 8), 0);
    if (!tiled) return row(w) * h;
    const [tw, th] = [number(322), number(323)];
    if (!tw || !th) throw new Broken();
    return Math.ceil(w / tw) * Math.ceil(h / th) * row(tw) * th;
}

// -- a raw's own JPEG --------------------------------------------------------

/** The longer side of a JPEG worth sending for the raw it lies in: less is a thumbnail. */
const RAW_JPEG_MIN = 900;
/** What the samples of a raw are, no other TIFF's: a colour filter's, or linear. */
const RAW_SAMPLES = new Set([32803, 34892]);
/** And its tags: the filter's pattern, the DNG version. */
const RAW_TAGS = [33421, 50706];
/** The most directories one raw is read for. */
const RAW_DIRS = 64;

/** The JPEGs a raw holds, and how it lies (0: not told). */
interface Within {
    jpegs: Span[];
    turn: number;
}

/**
 * The largest JPEG a camera's raw holds of its own picture, without
 * anything written in it, in pieces: DNG, CR2, CR3, NEF, ARW, RAF, ORF, RW2,
 * PEF, SRW. The raw itself cannot be cleaned: its maker's notes hold the
 * serial number and the time in ways of their own, some of them scrambled,
 * and what its colours are made with too. Null for no raw, and one with no
 * more than a thumbnail in it.
 */
export function rawJpeg(b: Uint8Array): Uint8Array[] | null {
    try {
        const { jpegs, turn } = text(b, 4, 8) === 'ftypcrx ' ? inCr3(b) : text(b, 0, 8) === 'FUJIFILM' ? { jpegs: [{ from: u32(b, 84), to: u32(b, 84) + u32(b, 88) }], turn: 0 } : inTiff(b);
        let best: { own: Uint8Array; area: number; turn: number } | null = null;
        for (const { from, to } of jpegs.slice(0, RAW_DIRS)) {
            if (to > b.length) continue;
            const own = b.subarray(from, to);
            const f = frame(own);
            if (f && Math.max(f.w, f.h) >= RAW_JPEG_MIN && f.w * f.h > (best?.area ?? 0)) best = { own, area: f.w * f.h, turn: f.turn };
        }
        if (!best) return null;
        const mended = jpeg(best.own);
        const parts = mended === 'same' ? [best.own] : (mended as Uint8Array[]);
        const last = parts.at(-1)!;
        // Cut short, it would take along whatever is written behind it.
        if (u16(last, last.length - 2) !== 0xffd9) return null;
        if (best.turn || turn < 2) return parts;
        // Its turn is told by the raw alone.
        const [whole, own] = [join(parts), upright(turn)];
        const at = whole[3] === 0xe0 ? 4 + u16(whole, 4) : 2;
        return [whole.subarray(0, at), join([new Uint8Array([0xff, 0xe1, 0, 8 + own.length]), ascii('Exif\0\0'), own]), whole.subarray(at)];
    } catch (err) {
        if (err instanceof Broken) return null;
        throw err;
    }
}

/** A JPEG's size and the turn its Exif names, by its head; null for none a viewer draws (a raw's lossless one). */
function frame(b: Uint8Array): { w: number; h: number; turn: number } | null {
    if (u16(b, 0) !== 0xffd8) return null;
    let turn = 0;
    for (let at = 2, n = 0; n < 1000 && at + 9 < b.length && b[at] === 0xff; n++) {
        const m = b[at + 1]!;
        if (m === 0xff) {
            at++;
            continue;
        }
        if (m === 0xc0 || m === 0xc1 || m === 0xc2) return b[at + 4] === 8 && (b[at + 9] === 1 || b[at + 9] === 3) ? { h: u16(b, at + 5), w: u16(b, at + 7), turn } : null;
        if (m < 0xc0 || (m > 0xc4 && m < 0xdb && m !== 0xcc)) return null;
        const end = at + 2 + u16(b, at + 2);
        if (!turn && m === 0xe1 && text(b, at + 4, 6) === 'Exif\0\0') turn = named(b.subarray(at + 10, end));
        at = end;
    }
    return null;
}

/** By the directories of a raw made of TIFF. */
function inTiff(b: Uint8Array): Within {
    const magic = text(b, 0, 4);
    if (!['II*\0', 'MM\0*', 'IIRO', 'IIRS', 'MMOR', 'IIU\0'].includes(magic)) throw new Broken();
    const little = b[0] === 0x49;
    const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
    const short = (at: number) => (at + 2 > b.length ? 0 : v.getUint16(at, little));
    const long = (at: number) => (at + 4 > b.length ? 0 : v.getUint32(at, little));
    let raw = !['II*\0', 'MM\0*'].includes(magic) || text(b, 8, 2) === 'CR';
    let turn = 0;
    const jpegs: Span[] = [];
    const add = (from: number, size: number) => from && size && jpegs.push({ from, to: from + size });
    const seen = new Set<number>();
    /** Reads the directory at `at`, once; the next one's place. */
    const read = (at: number): { get: (tag: number) => { count: number; at: number; n: number }; next: number } => {
        if (!at || at + 2 > b.length || seen.has(at) || seen.size === RAW_DIRS) return { get: () => ({ count: 0, at: 0, n: 0 }), next: 0 };
        seen.add(at);
        const rows = Math.min(short(at), 4096);
        const get = (tag: number) => {
            for (let row = at + 2, i = 0; i < rows; i++, row += 12) if (short(row) === tag) return { count: long(row + 4), at: long(row + 8), n: short(row + 2) === 3 ? short(row + 8) : long(row + 8) };
            return { count: 0, at: 0, n: 0 };
        };
        return { get, next: long(at + 2 + rows * 12) };
    };
    const todo = [long(4)];
    for (let at = todo.shift(); at !== undefined; at = todo.shift()) {
        // No directory there, or read already: nothing follows from it.
        if (!at || seen.has(at) || seen.size === RAW_DIRS) continue;
        const { get, next } = read(at);
        const colours = get(262);
        if (RAW_SAMPLES.has(colours.n) || RAW_TAGS.some((tag) => get(tag).count)) raw = true;
        turn ||= get(274).n;
        add(get(513).n, get(514).n);
        const [from, sizes] = [get(273), get(279)];
        if ([6, 7].includes(get(259).n) && from.count === 1 && sizes.count === 1 && (!colours.count || colours.n === 6)) add(from.n, sizes.n);
        // Panasonic's, whole in one tag.
        const whole = get(0x2e);
        if (magic === 'IIU\0') add(whole.at, whole.count);
        const subs = get(330);
        if (subs.count === 1) todo.push(subs.n);
        else for (let i = 0; i < Math.min(subs.count, RAW_DIRS); i++) todo.push(long(subs.at + i * 4));
        todo.push(next);
        // Olympus' is told in the maker's notes, all their places from where they begin.
        if (/^(IIR|MMO)/.test(magic) && get(34665).count) {
            const { at: notes } = read(get(34665).n).get(37500);
            const head = text(b, notes, 8) === 'OLYMPUS\0' ? 12 : text(b, notes, 9) === 'OM SYSTEM' ? 16 : 0;
            const settings = head ? read(notes + head).get(0x2020).n : 0;
            const { get: of } = read(settings ? notes + settings : 0);
            if (of(0x101).n) add(notes + of(0x101).n, of(0x102).n);
        }
    }
    if (!raw) throw new Broken();
    return { jpegs, turn: turn <= 8 ? turn : 0 };
}

/** By the tracks of a CR3, one of which is a JPEG alone; how it lies is told in Canon's own box. */
function inCr3(b: Uint8Array): Within {
    const jpegs: Span[] = [];
    let turn = 0;
    const at = (box: Box, ...path: string[]): Box | undefined => path.reduce<Box | undefined>((in_, type) => in_ && boxes(b, in_.body, in_.end).find((x) => x.type === type), box);
    let film: Box | null = null;
    for (let from = 0, n = 0; from < b.length && !film && n < RAW_DIRS; n++) {
        const box = boxAt(b, from, b.length);
        if (!box) break;
        if (box.type === 'moov') film = box;
        from = box.end;
    }
    if (!film) throw new Broken();
    for (const box of boxes(b, film.body, film.end)) {
        if (box.type === 'uuid' && hex(b.subarray(box.body, box.body + 16)) === '85c0b687820f11e08111f4ce462b6a48') {
            const cmt = boxes(b, box.body + 16, box.end).find((x) => x.type === 'CMT1');
            if (cmt) turn = named(b.subarray(cmt.body, cmt.end));
        }
        const stbl = box.type === 'trak' ? at(box, 'mdia', 'minf', 'stbl') : undefined;
        if (stbl && jpegs.length < RAW_DIRS) jpegs.push(...frames(b, new Map(boxes(b, stbl.body, stbl.end).map((x) => [x.type, x]))).slice(0, 1));
    }
    return { jpegs, turn };
}

// -- what is not mended ----------------------------------------------------

/** How much of a file's beginning tells its kind (`looksPicture`): all of a HEIC's brands that are looked at. */
export const PHOTO_HEAD = 136;

/**
 * Whether a file that begins with `head` is a picture this module has an
 * answer for, whatever type it was given: a browser gives a HEIC or a raw
 * none. A bare JPEG XL begins with two bytes anything may, so its name says it too.
 */
export function looksPicture(head: Uint8Array, name = ''): boolean {
    return (
        (head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) ||
        text(head, 0, 8) === '\x89PNG\r\n\x1a\n' ||
        (text(head, 0, 4) === 'RIFF' && text(head, 8, 4) === 'WEBP') ||
        /^GIF8[79]a$/.test(text(head, 0, 6)) ||
        isHeif(head) ||
        (isRaw(head) && (head[0] !== 0xff || /\.jxl$/i.test(name)))
    );
}

/** TIFF (BigTIFF too) and the raws made of it, Olympus', Panasonic's, Fujifilm's and Sigma's, PSD, JPEG 2000, JPEG XL. */
function isRaw(b: Uint8Array): boolean {
    return ['II*\0', 'MM\0*', 'IIRO', 'IIRS', 'MMOR', 'IIU\0', 'II+\0', 'MM\0+', '8BPS', 'FOVb'].includes(text(b, 0, 4)) || ['FUJIFILM', '\0\0\0\x0cjP  ', '\0\0\0\x0cJXL '].includes(text(b, 0, 8)) || (b[0] === 0xff && b[1] === 0x0a);
}

/** Whether the file is of a kind that holds such data and is not read here. */
function mayHold(b: Uint8Array): boolean {
    // A Canon raw, and an AVIF of the short kind, name none of it.
    if (isRaw(b) || ['ftypcrx ', 'ftypmif3'].includes(text(b, 4, 8))) return true;
    if (!isHeif(b)) return false;
    // Named in the file, where it holds any: an AVIF or a HEIC a tool made mostly has none.
    const all = new TextDecoder('latin1').decode(b);
    return ['Exif', 'rdf+xml', 'udta', 'uuid', 'crtt', 'mdft'].some((w) => all.includes(w)) || ['mvhd', 'tkhd', 'mdhd'].some((w) => dated(b, all, w));
}

/** Whether a header of tracks, `word`, tells when they were made or changed. */
function dated(b: Uint8Array, all: string, word: string): boolean {
    for (let at = all.indexOf(word); at >= 0; at = all.indexOf(word, at + 4)) {
        const times = at + 8;
        if (b.subarray(times, times + (b[at + 4] === 1 ? 16 : 8)).some((x) => x !== 0)) return true;
    }
    return false;
}

// -- Exif ------------------------------------------------------------------

/** The orientation a TIFF block names, 1 (upright) where it names none. */
function orientation(t: Uint8Array): number {
    return named(t) || 1;
}

/** The orientation a TIFF block names, 0 where it names none. */
function named(t: Uint8Array): number {
    const order = text(t, 0, 2);
    if (order !== 'II' && order !== 'MM') return 0;
    const le = order === 'II';
    const v = new DataView(t.buffer, t.byteOffset, t.byteLength);
    if (t.length < 14 || v.getUint16(2, le) !== 42) return 0;
    const ifd = v.getUint32(4, le);
    if (ifd + 2 > t.length) return 0;
    const n = v.getUint16(ifd, le);
    for (let i = 0; i < n; i++) {
        const at = ifd + 2 + i * 12;
        if (at + 12 > t.length) return 0;
        if (v.getUint16(at, le) !== 0x0112) continue;
        const turn = v.getUint16(at + 2, le) === 3 ? v.getUint16(at + 8, le) : 0;
        return turn <= 8 ? turn : 0;
    }
    return 0;
}

/** A TIFF block of an orientation alone. */
function upright(turn: number): Uint8Array {
    return new Uint8Array([0x4d, 0x4d, 0, 42, 0, 0, 0, 8, 0, 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, turn, 0, 0, 0, 0, 0, 0]);
}

// -- bytes -----------------------------------------------------------------

function text(b: Uint8Array, at: number, n: number): string {
    let s = '';
    for (let i = at; i < at + n && i < b.length; i++) s += String.fromCharCode(b[i]!);
    return s;
}

function hex(b: Uint8Array): string {
    return Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
}

function ascii(s: string): Uint8Array {
    return Uint8Array.from(s, (c) => c.charCodeAt(0));
}

function u16(b: Uint8Array, at: number): number {
    return ((b[at] ?? 0) << 8) | (b[at + 1] ?? 0);
}

function u32(b: Uint8Array, at: number): number {
    return u16(b, at) * 0x10000 + u16(b, at + 2);
}

function u32le(b: Uint8Array, at: number): number {
    return (b[at] ?? 0) + (b[at + 1] ?? 0) * 0x100 + (b[at + 2] ?? 0) * 0x10000 + (b[at + 3] ?? 0) * 0x1000000;
}

function le32(n: number): Uint8Array {
    return new Uint8Array([n & 255, (n >>> 8) & 255, (n >>> 16) & 255, (n >>> 24) & 255]);
}

function same(a: Uint8Array, b: Uint8Array): boolean {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
    return true;
}

function join(parts: readonly Uint8Array[]): Uint8Array {
    const all = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    let at = 0;
    for (const p of parts) {
        all.set(p, at);
        at += p.length;
    }
    return all;
}
