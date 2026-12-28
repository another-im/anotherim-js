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

/** The animated WebP with chunks of its own in its first frame, behind what that is drawn from. */
export function framedWebp(): Uint8Array {
    const w = picture('webpAnimated');
    const at = latin(w).indexOf('ANMF');
    const size = new DataView(w.buffer, w.byteOffset).getUint32(at + 4, true);
    const frame = cat(w.subarray(at + 8, at + 8 + size), riff('EXIF', tiff(1)), riff('MAKR', 'SECRETFRAME'));
    const body = cat(w.subarray(8, at), riff('ANMF', frame), w.subarray(at + 8 + size));
    return cat('RIFF', le(body.length, 4), body);
}
/** The JPEG with a thumbnail in its JFIF segment. */
export function thumbedJpeg(): Uint8Array {
    const j = picture('jpeg');
    return cat([0xff, 0xd8], segment(0xe0, cat(j.subarray(6, 18), [2, 2], 'SECRETTHUMB!')), j.subarray(20));
}

/** A GIF with a comment and an XMP block before its trailer. */
export function editorGif(): Uint8Array {
    const g = picture('gif');
    const xmp = cat([0x21, 0xff, 11], 'XMP DataXMP', [9], 'SECRETXMP', [0]);
    return cat(g.subarray(0, -1), [0x21, 0xfe, 13], 'SECRETCOMMENT', [0], xmp, [0x3b], 'SECRETTRAILER');
}

export const heic = (exif = true): Uint8Array => cat(be(24, 4), 'ftypheic', be(0, 4), 'mif1heic', be(20, 4), 'meta', be(0, 4), exif ? 'infeExif' : 'infehvc1');

/**
 * 24 by 16, made for these tests by heif-enc, avifenc and libtiff (two pages, LZW),
 * and written beside by exiftool: Exif, GPS and XMP, IPTC in the TIFF.
 */
export const TAGGED = {
    heic: 'AAAAHGZ0eXBoZWljAAAAAG1pZjFoZWljbWlhZgAAAgdtZXRhAAAAAAAAACFoZGxyAAAAAAAAAABwaWN0AAAAAAAAAAAAAAAAAAAAAEZpbG9jAAAAAERAAAMAAQAAAAAEjQABAAAAAAAAAEgAAgAAAAAAAAABAAACKwAAAOAAAwAAAAAAAAABAAADCwAAAYIAAABhaWluZgAAAAAAAwAAABVpbmZlAgAAAAABAABodmMxAAAAABVpbmZlAgAAAQACAABFeGlmAAAAAClpbmZlAgAAAQADAABtaW1lAGFwcGxpY2F0aW9uL3JkZit4bWwAAAAAKGlyZWYAAAAAAAAADmNkc2MAAgABAAEAAAAOY2RzYwADAAEAAQAAAA5waXRtAAAAAAABAAAA/WlwcnAAAADdaXBjbwAAAHZodmNDAQNwAAAAkAAAAAAAHvAA/P34+AAADwNgAAEAGEABDAH//wNwAAADAJAAAAMAAAMAHroCQGEAAQAqQgEBA3AAAAMAkAAAAwAAAwAeoCCBBZbqr2ubgIaDAgAAAwAyAAADAAIQYgABAAZEAcFzwYkAAAATY29scm5jbHgAAQANAAaAAAAAFGlzcGUAAAAAAAAAQAAAAEAAAAAoY2xhcAAAABgAAAABAAAAEAAAAAH////YAAAAAv///9AAAAACAAAAEHBpeGkAAAAAAwgICAAAABhpcG1hAAAAAAAAAAEAAQWBAgMFhAAAArJtZGF0AAAABkV4aWYAAE1NACoAAAAIAAQBDwACAAAADAAAAD4CEwADAAAAAQABAACHaQAEAAAAAQAAAEqIJQAEAAAAAQAAAJQAAAAAU0VDUkVUTUFLRVIAAASQAAAHAAAABDAyMzKQAwACAAAAFAAAAICRAQAHAAAABAECAwCgAQADAAAAAf//AAAAAAAAMjAyNjoxMjoyNSAxMDowMDowMAAAAwAAAAEAAAAEAgMAAAABAAIAAAACTgAAAAACAAUAAAADAAAAvgAAAAAAAAA7AAAAAQAAABkAAAABAAAAMAAAAAE8P3hwYWNrZXQgYmVnaW49J++7vycgaWQ9J1c1TTBNcENlaGlIenJlU3pOVGN6a2M5ZCc/Pgo8eDp4bXBtZXRhIHhtbG5zOng9J2Fkb2JlOm5zOm1ldGEvJyB4OnhtcHRrPSdJbWFnZTo6RXhpZlRvb2wgMTMuMjUnPgo8cmRmOlJERiB4bWxuczpyZGY9J2h0dHA6Ly93d3cudzMub3JnLzE5OTkvMDIvMjItcmRmLXN5bnRheC1ucyMnPgoKIDxyZGY6RGVzY3JpcHRpb24gcmRmOmFib3V0PScnCiAgeG1sbnM6cGhvdG9zaG9wPSdodHRwOi8vbnMuYWRvYmUuY29tL3Bob3Rvc2hvcC8xLjAvJz4KICA8cGhvdG9zaG9wOkNpdHk+U0VDUkVUQ0lUWTwvcGhvdG9zaG9wOkNpdHk+CiA8L3JkZjpEZXNjcmlwdGlvbj4KPC9yZGY6UkRGPgo8L3g6eG1wbWV0YT4KPD94cGFja2V0IGVuZD0ndyc/PgAAAEQoAa9SF9Is53iq9w9oXuf9VCYhGSmeFv9p13V7gvXuSiVyCMAmdLrt226oFOCP6jTe9QbtoWRt4vqyem5/RICsr4/DMA==',
    avif: 'AAAAIGZ0eXBhdmlmAAAAAGF2aWZtaWYxbWlhZk1BMUEAAAF3bWV0YQAAAAAAAAAhaGRscgAAAAAAAAAAcGljdAAAAAAAAAAAAAAAAAAAAAAOcGl0bQAAAAAAAQAAADppbG9jAAAAAEQAAAMAAQAAAAEAAAQBAAAAMwACAAAAAQAAAZ8AAADgAAMAAAABAAACfwAAAYIAAABmaWluZgAAAAAAAwAAABppbmZlAgAAAAABAABhdjAxQ29sb3IAAAAAFWluZmUCAAABAAIAAEV4aWYAAAAAKWluZmUCAAABAAMAAG1pbWUAYXBwbGljYXRpb24vcmRmK3htbAAAAAAoaXJlZgAAAAAAAAAOY2RzYwACAAEAAQAAAA5jZHNjAAMAAQABAAAAdGlwcnAAAABUaXBjbwAAABRpc3BlAAAAAAAAABgAAAAQAAAAEHBpeGkAAAAAAwgICAAAAAxhdjFDgSAAAAAAABNjb2xybmNseAABAA0ABoAAAAAJaXJvdAEAAAAYaXBtYQAAAAAAAAABAAEFAQKDBIUAAAKdbWRhdAAAAAZFeGlmAABNTQAqAAAACAAEAQ8AAgAAAAwAAAA+AhMAAwAAAAEAAQAAh2kABAAAAAEAAABKiCUABAAAAAEAAACUAAAAAFNFQ1JFVE1BS0VSAAAEkAAABwAAAAQwMjMykAMAAgAAABQAAACAkQEABwAAAAQBAgMAoAEAAwAAAAH//wAAAAAAADIwMjY6MTI6MjUgMTA6MDA6MDAAAAMAAAABAAAABAIDAAAAAQACAAAAAk4AAAAAAgAFAAAAAwAAAL4AAAAAAAAAOwAAAAEAAAAZAAAAAQAAADAAAAABPD94cGFja2V0IGJlZ2luPSfvu78nIGlkPSdXNU0wTXBDZWhpSHpyZVN6TlRjemtjOWQnPz4KPHg6eG1wbWV0YSB4bWxuczp4PSdhZG9iZTpuczptZXRhLycgeDp4bXB0az0nSW1hZ2U6OkV4aWZUb29sIDEzLjI1Jz4KPHJkZjpSREYgeG1sbnM6cmRmPSdodHRwOi8vd3d3LnczLm9yZy8xOTk5LzAyLzIyLXJkZi1zeW50YXgtbnMjJz4KCiA8cmRmOkRlc2NyaXB0aW9uIHJkZjphYm91dD0nJwogIHhtbG5zOnBob3Rvc2hvcD0naHR0cDovL25zLmFkb2JlLmNvbS9waG90b3Nob3AvMS4wLyc+CiAgPHBob3Rvc2hvcDpDaXR5PlNFQ1JFVENJVFk8L3Bob3Rvc2hvcDpDaXR5PgogPC9yZGY6RGVzY3JpcHRpb24+CjwvcmRmOlJERj4KPC94OnhtcG1ldGE+Cjw/eHBhY2tldCBlbmQ9J3cnPz4SAAoIOBDv7CAhoNIyJRmAEEEEBAAGBOehKSv/z8BNAFmRj4A7CXEmsIqT+Cf//+OI/mA=',
    tiff: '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',
};

export const box = (type: string, ...body: Array<Uint8Array | string | number[]>): Uint8Array => {
    const b = cat(...body);
    return cat(be(b.length + 8, 4), type, b);
};

interface HeifItem {
    type: string;
    data: Uint8Array | string | number[];
    /** Its lengths, where it lies in several places, each with other bytes between. */
    cuts?: number[];
    /** In `idat`, not in `mdat`. */
    idat?: boolean;
    name?: string;
    /** After the name: a mime item's type. */
    mime?: string;
}

/** A HEIF of its own making, as phones write them: `items` numbered from 1, the first one the picture. */
export function heifFile(items: HeifItem[], { props = [] as Uint8Array[], meta = [] as Uint8Array[], after = [] as Uint8Array[], handler = '' } = {}): Uint8Array {
    const area = { mdat: [] as Uint8Array[], idat: [] as Uint8Array[] };
    const infe = items.map((it, i) => box('infe', [2, 0, 0, 0], be(i + 1, 2), [0, 0], it.type, it.name ?? '', [0], it.mime === undefined ? [] : cat(it.mime, [0])));
    const places = items.map((it) => {
        const data = cat(it.data);
        let at = 0;
        return (it.cuts ?? [data.length]).map((n) => {
            const to = it.idat ? area.idat : area.mdat;
            const from = to.reduce((k, p) => k + p.length, 0);
            to.push(data.subarray(at, (at += n)), bytes('SECRETGAP'));
            return [from, n] as const;
        });
    });
    const head = box('ftyp', 'heic', be(0, 4), 'mif1heic');
    const whole = (start: number) => {
        const iloc = items.map((it, i) => cat(be(i + 1, 2), be(it.idat ? 1 : 0, 2), be(0, 2), be(it.idat ? 0 : start, 4), be(places[i]!.length, 2), ...places[i]!.map(([from, n]) => cat(be(from, 4), be(n, 4)))));
        return box(
            'meta',
            be(0, 4),
            box('hdlr', be(0, 8), 'pict', be(0, 12), handler, [0]),
            box('pitm', be(0, 4), be(1, 2)),
            box('iinf', be(0, 4), be(items.length, 2), ...infe),
            box('iloc', [1, 0, 0, 0, 0x44, 0x40], be(items.length, 2), ...iloc),
            box('iprp', box('ipco', box('ispe', be(0, 4), be(24, 4), be(16, 4)), box('irot', [3]), ...props), box('ipma', be(0, 4), be(1, 4), be(1, 2), [2, 1, 0x82])),
            ...(area.idat.length ? [box('idat', ...area.idat)] : []),
            ...meta,
        );
    };
    return cat(head, whole(head.length + whole(0).length + 8), box('mdat', ...area.mdat), ...after);
}

const xmp = (n: number) => '<x:xmpmeta xmlns:x="adobe:ns:meta/">SECRETXMP</x:xmpmeta>'.padEnd(n);
const picked: HeifItem = { type: 'hvc1', data: 'PIXELS-OF-THE-PICTURE', name: 'SECRET.JPG' };
const exifData = cat(be(6, 4), 'Exif\0\0', tiff(6));
const exifItem: HeifItem = { type: 'Exif', data: exifData };

/** All a phone's HEIC may have: a grid and the XMP in `idat`, an Exif in two places, a thumbnail of the JPEG kind with an Exif of its own, times and words among the properties, a video behind it. */
export const phoneHeic = (): Uint8Array =>
    heifFile(
        [
            picked,
            { type: 'grid', data: [0, 0, 0, 0, 0, 24, 0, 16], idat: true },
            { ...exifItem, cuts: [20, exifData.length - 20] },
            { type: 'mime', data: xmp(80), mime: 'application/rdf+xml', idat: true },
            { type: 'mime', data: 'SECRETPACKED', mime: 'application/rdf+xml\0deflate' },
            { type: 'jpeg', data: phoneJpeg(1) },
            { type: 'hvc1', data: 'DEPTH-MAP', cuts: [5, 4] },
        ],
        {
            handler: 'SECRETHANDLER',
            props: [box('crtt', be(0, 4), 'SECRETTI'), box('udes', be(0, 4), 'en\0SECRETNAME\0\0\0')],
            meta: [box('uuid', 'SECRETSECRETSECRET')],
            after: [box('free', 'SECRETFREE'), box('mpvd', box('ftyp', 'mp42', be(0, 4)), 'SECRETVIDEO')],
        },
    );
/** One whose Exif is too short for an empty one in its place, a second file behind it. */
export const shortHeic = (): Uint8Array => heifFile([picked, { type: 'Exif', data: 'SECRETSECRET' }], { after: [box('ftyp', 'mp42', be(0, 4)), box('moov', 'SECRETVIDEO')] });
/** `b` with the first `from` in it now `to`, as long. */
export function swap(b: Uint8Array, from: string, to: string): Uint8Array {
    const out = b.slice();
    out.set(bytes(to), latin(b).indexOf(from));
    return out;
}
export const oddHeics = {
    'a heic with an unknown item': heifFile([picked, exifItem, { type: 'what', data: 'SECRET' }]),
    'a heic with an unknown property': heifFile([picked, exifItem], { props: [box('what', 'SECRET')] }),
    'a heic with tracks': heifFile([picked, exifItem], { after: [box('moov', 'SECRET')] }),
    'a heic cut short': heifFile([picked, exifItem]).subarray(0, -40),
    'a heic whose items lie in no data of its own': swap(heifFile([picked, exifItem]), 'mdat', 'skip'),
};

/** An animated AVIF as avifenc writes one, no Exif in it: its tracks tell when it was made, or do not. */
export const sequence = (made: number): Uint8Array =>
    cat(box('ftyp', 'avis', be(0, 4), 'avismsf1'), box('meta', be(0, 4)), box('moov', box('mvhd', be(0, 4), be(made, 4), be(made, 4), be(1000, 4)), box('trak', box('tkhd', [1, 0, 0, 0], be(made, 8), be(made, 8), be(1, 4)))));

/** A plain TIFF of 4 by 2, gray; `more` are rows of tag, type, count and value, after the picture's own. */
export function plainTiff(more: Array<[number, number, number, number]> = [], tail: Uint8Array | string = '', { sizes = 8, next = 0 } = {}): Uint8Array {
    const rows: Array<[number, number, number, number]> = [
        [256, 3, 1, 4],
        [257, 3, 1, 2],
        [258, 3, 1, 8],
        [262, 3, 1, 1],
        [273, 4, 1, 8],
        [274, 3, 1, 6],
        [279, 4, 1, sizes],
        ...more,
    ];
    return cat('II*\0', le(16, 4), [1, 2, 3, 4, 5, 6, 7, 8], le(rows.length, 2), ...rows.map(([tag, type, n, v]) => cat(le(tag, 2), le(type, 2), le(n, 4), le(v, 4))), le(next, 4), tail);
}
/** Where `plainTiff`'s tail begins. */
export const tiffTail = (more: number): number => 16 + 2 + (7 + more) * 12 + 4;
