import { PICTURES } from './pictures.js';

/** Pictures with things written beside them, as phones and editors write them, for the tests of photo-meta.ts and of every way out. */

export const raw = (b64: string): Uint8Array => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
export const picture = (name: keyof typeof PICTURES): Uint8Array => raw(PICTURES[name]);
export const bytes = (s: string): Uint8Array => Uint8Array.from(s, (c) => c.charCodeAt(0));
export const cat = (...parts: Array<Uint8Array | string | number[]>): Uint8Array => {
    const all = parts.map((p) => (typeof p === 'string' ? bytes(p) : Uint8Array.from(p)));
    const out = new Uint8Array(all.reduce((n, p) => n + p.length, 0));
    let at = 0;
    for (const p of all) out.set(p, at), (at += p.length);
    return out;
};
export const latin = (b: Uint8Array): string => new TextDecoder('latin1').decode(b);
const be = (n: number, size: number) => Array.from({ length: size }, (_, i) => Math.floor(n / 256 ** (size - 1 - i)) % 256);
const le = (n: number, size: number) => be(n, size).reverse();

/** A TIFF block as a phone writes one: maker, model, orientation, time, author, a GPS directory. */
export function tiff(orientation: number, order: 'II' | 'MM' = 'II'): Uint8Array {
    const n = order === 'II' ? le : be;
    const texts: Array<[number, string]> = [
        [0x010f, 'SECRETMAKER\0'],
        [0x0110, 'SECRETMODEL\0'],
        [0x0132, '2026:12:25 10:00:00\0'],
        [0x013b, 'SECRETAUTHOR\0'],
    ];
    const count = texts.length + (orientation ? 2 : 1);
    let at = 8 + 2 + count * 12 + 4;
    const rows: Array<[number, number[]]> = [];
    let tail = new Uint8Array(0);
    for (const [tag, s] of texts) {
        rows.push([tag, [...n(tag, 2), ...n(2, 2), ...n(s.length, 4), ...n(at, 4)]]);
        tail = cat(tail, s) as Uint8Array<ArrayBuffer>;
        at += s.length;
    }
    if (orientation) rows.push([0x0112, [...n(0x0112, 2), ...n(3, 2), ...n(1, 4), ...n(orientation, 2), 0, 0]]);
    rows.push([0x8825, [...n(0x8825, 2), ...n(4, 2), ...n(1, 4), ...n(at, 4)]]);
    rows.sort((a, b) => a[0] - b[0]);
    const gps = [...n(2, 2), ...n(1, 2), ...n(2, 2), ...n(2, 4), 0x4e, 0, 0, 0, ...n(2, 2), ...n(5, 2), ...n(3, 4), ...n(at + 30, 4), ...n(0, 4)];
    const where = [59, 1, 26, 1, 0, 1].flatMap((v) => n(v, 4));
    return cat(order, n(42, 2), n(8, 4), n(count, 2), ...rows.map((r) => r[1]), n(0, 4), tail, gps, where, 'SECRETGPS');
}

export const segment = (marker: number, body: Uint8Array | string): Uint8Array => cat([0xff, marker], be(body.length + 2, 2), body);
export const exifSegment = (t: Uint8Array): Uint8Array => segment(0xe1, cat('Exif\0\0', t));
export const XMP = 'http://ns.adobe.com/xap/1.0/\0<x:xmpmeta>SECRETXMP</x:xmpmeta>';

/** `jpeg` with segments put in after its SOI (and JFIF). */
export function withSegments(jpeg: Uint8Array, ...segments: Uint8Array[]): Uint8Array {
    const at = jpeg[3] === 0xe0 ? 4 + jpeg[4]! * 256 + jpeg[5]! : 2;
    return cat(jpeg.subarray(0, at), ...segments, jpeg.subarray(at));
}

/** A phone's JPEG: everything there is to drop, an ICC profile to keep, a second picture with an Exif of its own behind it. */
export function phoneJpeg(orientation = 6, from: keyof typeof PICTURES = 'jpeg'): Uint8Array {
    const second = withSegments(picture('jpeg'), exifSegment(tiff(1)));
    return cat(
        withSegments(
            picture(from),
            exifSegment(tiff(orientation)),
            segment(0xe1, XMP),
            segment(0xe2, 'ICC_PROFILE\0\x01\x01profile'),
            segment(0xe2, 'MPF\0SECRETMPF'),
            segment(0xed, 'Photoshop 3.0\0SECRETIPTC'),
            segment(0xe5, 'SECRETVENDOR'),
            segment(0xfe, 'SECRETCOMMENT'),
        ),
        second,
        'SECRETTRAILER',
    );
}

function crc(b: Uint8Array): number {
    let c = 0xffffffff;
    for (const x of b) {
        c ^= x;
        for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1;
    }
    return (c ^ 0xffffffff) >>> 0;
}
export const pngChunk = (type: string, body: Uint8Array | string): Uint8Array => {
    const c = cat(type, body);
    return cat(be(body.length, 4), c, be(crc(c), 4));
};
/** `png` with chunks put in after its IHDR. */
export const withChunks = (png: Uint8Array, ...chunks: Uint8Array[]): Uint8Array => cat(png.subarray(0, 33), ...chunks, png.subarray(33));
export const editorPng = (orientation = 6, from: 'png' | 'apng' = 'png'): Uint8Array =>
    cat(
        withChunks(
            picture(from),
            pngChunk('gAMA', cat(be(45455, 4))),
            pngChunk('tEXt', 'Author\0SECRETAUTHOR'),
            pngChunk('zTXt', 'Comment\0\0SECRETZ'),
            pngChunk('iTXt', 'XML:com.adobe.xmp\0\0\0\0\0SECRETXMP'),
            pngChunk('eXIf', tiff(orientation, 'MM')),
            pngChunk('tIME', cat([7, 234, 12, 25, 10, 0, 0])),
            pngChunk('caBX', 'SECRETCLAIM'),
        ),
        'SECRETTRAILER',
    );

const riff = (type: string, body: Uint8Array | string): Uint8Array => cat(type, le(body.length, 4), body, body.length % 2 ? [0] : []);
/** `webp` as an extended file with EXIF and XMP in it. */
export function phoneWebp(orientation = 6, from: 'webp' | 'webpLossless' | 'webpAnimated' = 'webp'): Uint8Array {
    const w = picture(from);
    let rest = w.subarray(12);
    let flags = 0;
    if (latin(rest.subarray(0, 4)) === 'VP8X') {
        flags = rest[8]!;
        rest = rest.subarray(18);
    }
    const body = cat('WEBP', riff('VP8X', cat([flags | 0x0c, 0, 0, 0], le(23, 3), le(15, 3))), rest, riff('EXIF', tiff(orientation)), riff('XMP ', 'SECRETXMP'), riff('MAKR', 'SECRETVENDOR'));
    return cat('RIFF', le(body.length, 4), body, 'SECRETTRAILER');
}

/** A GIF with a comment and an XMP block before its trailer. */
export function editorGif(): Uint8Array {
    const g = picture('gif');
    const xmp = cat([0x21, 0xff, 11], 'XMP DataXMP', [9], 'SECRETXMP', [0]);
    return cat(g.subarray(0, -1), [0x21, 0xfe, 13], 'SECRETCOMMENT', [0], xmp, [0x3b], 'SECRETTRAILER');
}

export const heic = (exif = true): Uint8Array => cat(be(24, 4), 'ftypheic', be(0, 4), 'mif1heic', be(20, 4), 'meta', be(0, 4), exif ? 'infeExif' : 'infehvc1');
