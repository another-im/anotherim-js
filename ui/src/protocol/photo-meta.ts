/**
 * A picture without what was written beside it (issue #308): where it was
 * taken, when, with what camera, by whom. Lossless: nothing is decoded and
 * no pixel's byte changes, whole pieces of the file are left out.
 *
 * - JPEG: kept are JFIF, an ICC profile, Adobe's colour mark and what the
 *   picture is drawn from. Exif, XMP, IPTC, comments, every other APPn and
 *   whatever follows the picture's own end go (a motion photo's video, a
 *   second picture with an Exif of its own).
 * - PNG: kept are the critical chunks and those of colour, transparency and
 *   animation (`PNG_KEEP`); texts, eXIf, the time, unknown chunks go.
 * - WebP: EXIF, XMP and unknown chunks go, VP8X's flags with them.
 * - GIF: comments and application blocks go, but the loop count's and ICC.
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
 * `unread`: it may well hold it, and cannot be mended here (HEIC, AVIF, TIFF
 * and other raws, PSD, JPEG XL, a broken file). Else the pieces of the mended file, in order.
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
        } else if (stays(b, m, body)) out.keep(start, end);
    }
}

function stays(b: Uint8Array, m: number, body: number): boolean {
    if (m === 0xe0) return text(b, body, 5) === 'JFIF\0';
    if (m === 0xe2) return text(b, body, 12) === 'ICC_PROFILE\0';
    if (m === 0xee) return text(b, body, 5) === 'Adobe';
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
        at = next;
        if (WEBP_KEEP.has(type)) {
            if (type === 'VP8X' && !head) {
                if (chunk.length < 18) throw new Broken();
                parts.push((head = chunk.slice()));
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

// -- what is not mended ----------------------------------------------------

/** Whether the file is of a kind that holds such data and is not read here. */
function mayHold(b: Uint8Array): boolean {
    const four = text(b, 0, 4);
    // TIFF and the raws made of it, Olympus', Panasonic's and Fujifilm's, PSD, JPEG 2000, JPEG XL.
    if (['II*\0', 'MM\0*', 'IIRO', 'IIRS', 'MMOR', 'IIU\0', '8BPS', '\0\0\0\x0c'].includes(four) || text(b, 0, 8) === 'FUJIFILM' || (b[0] === 0xff && b[1] === 0x0a)) return true;
    if (text(b, 4, 4) !== 'ftyp' || !/^(.{4})*?(hei[cxms]|hev[cxms]|mif[12]|msf1|avi[fs]|crx )/s.test(text(b, 8, Math.min(u32(b, 0), 136) - 8))) return false;
    // Named in the file, where it holds any: an AVIF or a HEIC a tool made mostly has none.
    const all = new TextDecoder('latin1').decode(b);
    return all.includes('Exif') || all.includes('rdf+xml');
}

// -- Exif ------------------------------------------------------------------

/** The orientation a TIFF block names, 1 (upright) where it names none. */
function orientation(t: Uint8Array): number {
    const order = text(t, 0, 2);
    if (order !== 'II' && order !== 'MM') return 1;
    const le = order === 'II';
    const v = new DataView(t.buffer, t.byteOffset, t.byteLength);
    if (t.length < 14 || v.getUint16(2, le) !== 42) return 1;
    const ifd = v.getUint32(4, le);
    if (ifd + 2 > t.length) return 1;
    const n = v.getUint16(ifd, le);
    for (let i = 0; i < n; i++) {
        const at = ifd + 2 + i * 12;
        if (at + 12 > t.length) return 1;
        if (v.getUint16(at, le) !== 0x0112) continue;
        const turn = v.getUint16(at + 2, le) === 3 ? v.getUint16(at + 8, le) : 1;
        return turn >= 1 && turn <= 8 ? turn : 1;
    }
    return 1;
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
    return a.length === b.length && a.every((x, i) => x === b[i]);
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
