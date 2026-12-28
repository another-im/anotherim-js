import { readFileSync, writeFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { looksPicture, mendPhoto, PHOTO_HEAD, rawJpeg, type Mended } from '../src/protocol/photo-meta.js';
import { MOVING_AVIF, TAGGED, box, bytes, cat, cr3, editorGif, editorPng, exifSegment, framedWebp, heic, heifFile, latin, oddHeics, orf, phoneHeic, phoneJpeg, phoneWebp, picture, plainTiff, pngChunk, raf, raw, rawsJpeg, rw2, segment, sequence, shortHeic, swap, thumbedJpeg, tiff, tiffRaw, tiffTail, withChunks, withSegments } from './photo-files.js';

const out = (m: Mended): Uint8Array => {
    if (typeof m === 'string') throw new Error(`${m}, not mended`);
    return cat(...m);
};
const b64 = (b: Uint8Array) => btoa(latin(b));

const big = (n: number) => {
    // Data of a scan that holds everything a scan may: stuffed bytes, restarts.
    const jpeg = picture('jpeg');
    const scan = new Uint8Array(n);
    for (let i = 0; i < n; i++) scan[i] = (i * 31) % 255;
    for (let i = 1000; i + 1 < n; i += 1000) scan.set(i % 3000 ? [0xff, 0x00] : [0xff, 0xd0 + ((i / 3000) % 8)], i);
    return withSegments(cat(jpeg.subarray(0, -2), scan, [0xff, 0xd9]), exifSegment(tiff(6)));
};

/** The rows of a maker, an Exif and a GPS directory. */
const TOLD: Array<[number, number, number, number]> = [
    [271, 2, 12, tiffTail(3)],
    [34665, 4, 1, tiffTail(3) + 12],
    [34853, 4, 1, tiffTail(3) + 40],
];
/** A TIFF of one strip, a JPEG of its own. */
const jpegTiff = (jpeg: Uint8Array): Uint8Array => {
    const b = plainTiff([[259, 3, 1, 7]], jpeg);
    const v = new DataView(b.buffer);
    v.setUint32(18 + 4 * 12 + 8, tiffTail(1), true);
    v.setUint32(18 + 6 * 12 + 8, jpeg.length, true);
    return b;
};

/** Raws, each with its JPEG or none worth sending. */
const RAWS: Record<string, Uint8Array> = {
    'a dng, broken': tiffRaw(rawsJpeg(), { turn: 6 }),
    'a dng whose jpeg has a thumbnail in its jfif, broken': tiffRaw(cat([0xff, 0xd8], segment(0xe0, 'JFIF\0\x01\x01\0\0\x01\0\x01\x01\x01abc'), rawsJpeg().subarray(20)), { turn: 6 }),
    'a nef, broken': tiffRaw(rawsJpeg(3), { turn: 6, at: 'pair' }),
    'a cr3 with a jpeg, broken': cr3(rawsJpeg(), 8),
    'a raf with a jpeg, broken': raf(rawsJpeg(6)),
    'an rw2 with a jpeg, broken': rw2(rawsJpeg(1)),
    'an orf with a jpeg, broken': orf(rawsJpeg()),
    'a dng whose directories go round, broken': tiffRaw(rawsJpeg(), { loop: true }),
    'a raw with a thumbnail, broken': tiffRaw(picture('jpeg')),
    'a raw whose jpeg has no end, broken': tiffRaw(rawsJpeg().subarray(0, -2)),
    'a raw whose jpeg lies past its end, broken': tiffRaw(rawsJpeg()).subarray(0, -40),
    'a tiff of no raw with a jpeg below, broken': tiffRaw(rawsJpeg(), { plain: true }),
};

/** Every case, for this file and for the shell's half (src-tauri/src/photo_meta.rs). */
const CASES: Record<string, Uint8Array> = {
    'a phone jpeg on its side': phoneJpeg(6),
    'a phone jpeg upright': phoneJpeg(1),
    'a progressive jpeg': phoneJpeg(8, 'jpegProgressive'),
    'a jpeg with restarts': phoneJpeg(3, 'jpegRestarts'),
    'a jpeg with a big-endian exif': withSegments(picture('jpeg'), exifSegment(tiff(6, 'MM'))),
    'a jpeg with an exif that names no orientation': withSegments(picture('jpeg'), exifSegment(tiff(0))),
    'a jpeg cut short in its scan': withSegments(picture('jpeg'), exifSegment(tiff(6))).subarray(0, -40),
    'a jpeg with adobe and jfxx': withSegments(picture('jpeg'), segment(0xe0, 'JFXX\0SECRETTHUMB'), segment(0xee, 'Adobe\0d\0\0\0\0\x01')),
    'a jpeg with a thumbnail in its jfif': thumbedJpeg(),
    'a jpeg with more in its adobe mark': withSegments(picture('jpeg'), segment(0xee, 'Adobe\0d\0\0\0\0\x01SECRETADOBE')),
    'a jpeg with a short jfif and a short adobe mark': withSegments(picture('jpeg'), segment(0xe0, 'JFIF\0SECRET'), segment(0xee, 'AdobeSECRE')),
    'a clean jpeg': picture('jpeg'),
    'a clean progressive jpeg': picture('jpegProgressive'),
    'a clean jpeg with restarts': picture('jpegRestarts'),
    'a broken jpeg': cat([0xff, 0xd8, 0xff, 0xe1, 0xff, 0xff], 'Exif\0\0', tiff(6)),
    'a jpeg with junk between its segments': withSegments(picture('jpeg'), exifSegment(tiff(6)), bytes('junk')),
    'an edited png': editorPng(6),
    'an edited png upright': editorPng(1),
    'an animated png': editorPng(6, 'apng'),
    'a png with a common profile': withChunks(picture('png'), pngChunk('iCCP', 'ICC Profile\0\0data')),
    'a png with a profile of a name': withChunks(picture('png'), pngChunk('iCCP', 'SECRET iMac\0\0data')),
    'a clean png': picture('png'),
    'a clean animated png': picture('apng'),
    'a broken png': editorPng(6).subarray(0, 300),
    'a webp': phoneWebp(6),
    'a lossless webp': phoneWebp(1, 'webpLossless'),
    'an animated webp': phoneWebp(3, 'webpAnimated'),
    'an animated webp with chunks in a frame': framedWebp(),
    'an animated webp with a frame of nothing, broken': swap(picture('webpAnimated'), 'VP8 ', 'WHAT'),
    'a clean webp': picture('webp'),
    'a clean lossless webp': picture('webpLossless'),
    'a clean animated webp': picture('webpAnimated'),
    'a broken webp': phoneWebp(6).subarray(0, 100),
    'a gif': editorGif(),
    'a clean gif': picture('gif'),
    'a broken gif': editorGif().subarray(0, 60),
    'a heic with exif': heic(),
    'a heic without': heic(false),
    'a heic a tool tagged': raw(TAGGED.heic),
    'an avif a tool tagged': raw(TAGGED.avif),
    'a phone heic': phoneHeic(),
    'a heic with a short exif': shortHeic(),
    'a clean heif': swap(heifFile([{ type: 'hvc1', data: 'PIXELS' }]), 'SECRETGAP', '\0'.repeat(9)),
    ...Object.fromEntries(Object.entries(oddHeics).map(([name, file]) => [`${name}, broken`, file])),
    'an avif of the short kind, broken': bytes('\0\0\0\x10ftypmif3avif'),
    'pages of two a tool tagged': raw(TAGGED.tiff),
    'a scan with an exif and a gps directory': plainTiff(TOLD, `${'SECRETMAKER\0'}${latin(tiff(6))}`),
    'a scan of jpeg strips': jpegTiff(phoneJpeg(1)),
    'a clean scan': plainTiff(),
    'a tiff with no picture in it': tiff(6),
    'a tiff of a raw, broken': plainTiff([[50706, 1, 4, 1]]),
    'a tiff with a tag told in words, broken': plainTiff([[317, 2, 1, 65]]),
    'a tiff with less data than it takes, broken': plainTiff([], '', { sizes: 7 }),
    'a tiff whose pages go round, broken': plainTiff([], '', { next: 16 }),
    'a tiff with a value within its picture, broken': plainTiff([[315, 2, 8, 8]]),
    'a tiff with a value past its end, broken': plainTiff([[315, 2, 99, 100]]),
    'a tiff cut short, broken': plainTiff().subarray(0, 60),
    'a big tiff': bytes('II+\0\x08\0\0\0'),
    'an animated avif a tool tagged': raw(MOVING_AVIF),
    'an animated avif with user data in its tracks': swap(swap(raw(MOVING_AVIF), 'stss', 'udta'), 'vmhd', 'free'),
    'an animated avif with a sound, broken': swap(raw(MOVING_AVIF), 'vmhd', 'smhd'),
    'an animated avif whose frames lie past its end, broken': raw(MOVING_AVIF).subarray(0, -40),
    'an animated avif whose frames are not all told of, broken': swap(raw(MOVING_AVIF), 'stsz', 'skip'),
    'a still avif with tracks, broken': bytes(latin(raw(MOVING_AVIF)).replaceAll(/avis|msf1/g, 'mif1')),
    'an animated avif that tells when, broken': sequence(3_800_000_000),
    'a clean animated avif that does not': sequence(0),
    'an avif with tracks and a uuid box, broken': cat(sequence(0), box('uuid', 'SECRET')),
    'a cr3, broken': bytes('\0\0\0\x18ftypcrx \0\0\0\x01crx isom'),
    'an x3f, broken': bytes('FOVb\0\0\x02\0'),
    'a jpeg xl in boxes, broken': bytes('\0\0\0\x0cJXL \r\n\x87\n'),
    'no picture, a box of 12': bytes('\0\0\0\x0cwhat....'),
    'a psd': bytes('8BPS\0\x01photo'),
    'an orf': bytes('IIRO\x08\0\0\0'),
    'an orf of the other kind': bytes('IIRS\x08\0\0\0'),
    'an orf big-endian': bytes('MMOR\0\0\0\x08'),
    'an rw2': bytes('IIU\0\x18\0\0\0'),
    'a raf': bytes('FUJIFILMCCD-RAW 0201'),
    ...RAWS,
    'no picture': bytes('jpeg-bytes'),
    'nothing': new Uint8Array(0),
};

/** The tags and the strips of each page of a little-endian TIFF. */
function pages(b: Uint8Array): Array<{ tags: number[]; data: string }> {
    const v = new DataView(b.buffer, b.byteOffset, b.length);
    const all: Array<{ tags: number[]; data: string }> = [];
    for (let at = v.getUint32(4, true); at; ) {
        const n = v.getUint16(at, true);
        const rows = Array.from({ length: n }, (_, i) => at + 2 + i * 12);
        const values = (tag: number): number[] => {
            const row = rows.find((r) => v.getUint16(r, true) === tag)!;
            const [short, count] = [v.getUint16(row + 2, true) === 3, v.getUint32(row + 4, true)];
            const from = count * (short ? 2 : 4) > 4 ? v.getUint32(row + 8, true) : row + 8;
            return Array.from({ length: count }, (_, i) => (short ? v.getUint16(from + i * 2, true) : v.getUint32(from + i * 4, true)));
        };
        const sizes = values(279);
        all.push({ tags: rows.map((r) => v.getUint16(r, true)), data: values(273).map((from, i) => latin(b.subarray(from, from + sizes[i]!))).join('|') });
        at = v.getUint32(at + 2 + n * 12, true);
    }
    return all;
}

describe('mendPhoto', () => {
    it('makes of every file what the shell makes of it', () => {
        const path = new URL('./fixtures/photo-meta.json', import.meta.url);
        const made = Object.entries(CASES).map(([name, file]) => {
            const m = mendPhoto(file);
            const jpeg = rawJpeg(file);
            return { name, in: b64(file), out: typeof m === 'string' ? m : b64(out(m)), ...(jpeg ? { jpeg: b64(cat(...jpeg)) } : {}), picture: looksPicture(file.subarray(0, PHOTO_HEAD)) };
        });
        // PHOTO_FIXTURE=1 writes it anew, after a change of what is dropped.
        if (process.env.PHOTO_FIXTURE) writeFileSync(path, `${JSON.stringify(made, null, 1)}\n`);
        expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual(made);
    });

    it('knows every picture it has an answer for by its first bytes, and nothing else', () => {
        for (const [name, file] of Object.entries(CASES)) expect(looksPicture(file.subarray(0, PHOTO_HEAD)), name).toBe(!name.startsWith('no'));
        const bare = bytes('\xff\x0a....');
        expect([looksPicture(bare, 'a.JXL'), looksPicture(bare, 'a.bin')]).toEqual([true, false]);
        for (const other of ['%PDF-1.7', 'PK\x03\x04', '\0\0\0\x18ftypmp42\0\0\0\0', 'RIFF\0\0\0\0WAVE', 'II', '']) expect(looksPicture(bytes(other)), other).toBe(false);
    });

    it('leaves nothing said beside the picture, and is done after one time', () => {
        for (const [name, file] of Object.entries(CASES)) {
            const m = mendPhoto(file);
            if (name.startsWith('a clean') || name.includes('common') || name === 'a heic without' || name.startsWith('no')) {
                expect(m, name).toBe('same');
                continue;
            }
            if (/broken|junk|heic with exif|tiff|psd|orf|rw2|raf/.test(name)) {
                expect(m, name).toBe('unread');
                continue;
            }
            const b = out(m);
            expect(latin(b), name).not.toMatch(/SECRET|2026:|Photoshop|MPF/);
            expect(mendPhoto(b), name).toBe('same');
        }
    });

    it('keeps the picture itself byte for byte', () => {
        // What is left once the orientation goes too is the encoder's own file.
        const turn = exifSegment(cat('MM', [0, 42, 0, 0, 0, 8, 0, 1, 1, 0x12, 0, 3, 0, 0, 0, 1, 0, 6, 0, 0, 0, 0, 0, 0]));
        const icc = segment(0xe2, 'ICC_PROFILE\0\x01\x01profile');
        expect(out(mendPhoto(phoneJpeg(6)))).toEqual(withSegments(picture('jpeg'), turn, icc));
        expect(out(mendPhoto(phoneJpeg(1, 'jpegProgressive')))).toEqual(withSegments(picture('jpegProgressive'), icc));
        expect(out(mendPhoto(phoneJpeg(1, 'jpegRestarts')))).toEqual(withSegments(picture('jpegRestarts'), icc));
        expect(out(mendPhoto(editorPng(1)))).toEqual(withChunks(picture('png'), pngChunk('gAMA', cat([0, 0, 0xb1, 0x8f]))));
        expect(out(mendPhoto(editorGif()))).toEqual(picture('gif'));
        expect(out(mendPhoto(framedWebp()))).toEqual(picture('webpAnimated'));
        expect(out(mendPhoto(thumbedJpeg()))).toEqual(picture('jpeg'));
        // The mark that says how the colours are told stands, all 12 bytes of it.
        expect(out(mendPhoto(CASES['a jpeg with more in its adobe mark']!))).toEqual(withSegments(picture('jpeg'), segment(0xee, 'Adobe\0d\0\0\0\0\x01')));
        // An extended WebP keeps its header, its flags told anew.
        const animated = out(mendPhoto(phoneWebp(1, 'webpAnimated')));
        expect(animated).toEqual(picture('webpAnimated'));
        const still = out(mendPhoto(phoneWebp(6)));
        expect(still[20]).toBe(0x08);
        expect(new DataView(still.buffer).getUint32(4, true)).toBe(still.length - 8);
        expect(latin(still)).toContain(latin(picture('webp').subarray(12)));
    });

    it('blanks a HEIC in place: what the picture is made of stays where it was', () => {
        const [was, is] = [phoneHeic(), out(mendPhoto(phoneHeic()))];
        // The free box and the video at its end are gone, nothing else is.
        expect(is.length).toBe(latin(was).indexOf('SECRETFREE') - 8);
        for (const kept of ['PIXELS-OF-THE-PICTURE', 'DEPTH', '-MAP', 'ispe', 'irot', 'ipma', 'iloc']) expect(latin(is).indexOf(kept), kept).toBe(latin(was).indexOf(kept));
        // The Exif left is a whole one that says "upright", the XMP one that says nothing.
        expect(latin(is)).toContain('<x:xmpmeta xmlns:x="adobe:ns:meta/"/>');
        expect(latin(is)).toContain('MM\0*');
        expect(latin(is)).not.toMatch(/xpacket|mp42/);
        // The thumbnail is its encoder's own, in the same place.
        const thumb = out(mendPhoto(phoneJpeg(1)));
        expect(is.subarray(latin(was).indexOf('\xff\xd8\xff')).subarray(0, thumb.length)).toEqual(thumb);
        const short = out(mendPhoto(shortHeic()));
        expect(latin(short)).toContain('\0\0\0\0MM\0*\0\0\0\0');
    });

    it('keeps every frame of an animated AVIF where it was, its times zero and its words gone', () => {
        const [was, is] = [raw(MOVING_AVIF), out(mendPhoto(raw(MOVING_AVIF)))];
        expect(is.length).toBe(was.length);
        const v = new DataView(was.buffer);
        const at = (word: string) => latin(was).indexOf(word) + 4;
        const [sizes, first] = [at('stsz') + 4, v.getUint32(at('stco') + 8)];
        const n = v.getUint32(sizes + 4);
        expect(n).toBe(3);
        const end = Array.from({ length: n }, (_, i) => v.getUint32(sizes + 8 + i * 4)).reduce((a, b) => a + b, first);
        expect(latin(is.subarray(first, end))).toBe(latin(was.subarray(first, end)));
        for (const head of ['mvhd', 'tkhd', 'mdhd']) {
            const long = was[at(head)] === 1 ? 16 : 8;
            const times = (b: Uint8Array) => b.subarray(at(head) + 4, at(head) + 4 + long);
            expect([times(was).some((x) => x !== 0), times(is).some((x) => x !== 0)], head).toEqual([true, false]);
        }
        expect(latin(is)).not.toMatch(/SECRET|xpacket|AOM/);
    });

    it('finds the JPEG in a raw, clean and turned as the raw lies', () => {
        const turned = (n: number) => latin(cat(...(mendPhoto(rawsJpeg(n)) as Uint8Array[])));
        const got = Object.entries(RAWS).map(([name, b]) => {
            const jpeg = rawJpeg(b);
            if (jpeg) expect(mendPhoto(cat(...jpeg)), name).toBe('same');
            return jpeg && latin(cat(...jpeg));
        });
        expect(got).toEqual([
            turned(6),
            turned(6),
            // Its own Exif has the word.
            turned(3),
            turned(8),
            turned(6),
            latin(rawsJpeg()),
            latin(rawsJpeg()),
            latin(rawsJpeg()),
            ...new Array<null>(4).fill(null),
        ]);
        for (const [name, file] of Object.entries(CASES)) if (!(name in RAWS)) expect(rawJpeg(file), name).toBe(null);
    });

    it('takes the tags out of every page of a TIFF, the turn and the samples stand', () => {
        const told = CASES['a scan with an exif and a gps directory']!;
        // As if they had never been written: only the room of their rows is left.
        expect(out(mendPhoto(told))).toEqual(cat(plainTiff(), new Uint8Array(36)));
        const [was, is] = [raw(TAGGED.tiff), out(mendPhoto(raw(TAGGED.tiff)))];
        const [a, b] = [pages(was), pages(is)];
        expect(a.length).toBe(2);
        expect(b.map((p) => p.data)).toEqual(a.map((p) => p.data));
        expect(a[0]!.tags).toEqual(expect.arrayContaining([271, 274, 700, 34665, 34853]));
        for (const p of b) expect(p.tags.filter((t) => [271, 306, 700, 33723, 34665, 34853].includes(t))).toEqual([]);
        expect(b[0]!.tags).toContain(274);
    });

    it('answers for a damaged file, whatever is damaged in it, and calls none clean that it read halfway', () => {
        let seed = 317;
        const random = (n: number) => (seed = (seed * 1103515245 + 12345) % 2 ** 31) % n;
        const files = [raw(MOVING_AVIF), ...Object.values(RAWS), raw(TAGGED.heic), raw(TAGGED.avif), raw(TAGGED.tiff), phoneHeic(), shortHeic(), CASES['a scan of jpeg strips']!, CASES['a scan with an exif and a gps directory']!];
        const from = performance.now();
        for (let i = 0; i < 6000; i++) {
            const bad = files[i % files.length]!.slice(0, i % 9 ? undefined : random(1500));
            for (let k = random(4); k >= 0; k--) bad[random(Math.min(bad.length, 900)) || 0] = [0, 1, 0xff, 0x7f, random(256)][random(5)]!;
            const m = mendPhoto(bad);
            const jpeg = rawJpeg(bad);
            if (jpeg) expect(mendPhoto(cat(...jpeg)), String(i)).toBe('same');
            if (typeof m === 'string') continue;
            const once = out(m);
            expect(once.length).toBeLessThanOrEqual(bad.length);
            expect(mendPhoto(once), String(i)).toBe('same');
        }
        expect(performance.now() - from).toBeLessThan(20_000);
    });

    it('does not lose itself in a file made to keep it busy', () => {
        const n = 4 * 1024 * 1024;
        // Directories in a row, each of the most entries; a HEIC of nothing but small boxes; places without end.
        const dirs = new Uint8Array(n).fill(1);
        dirs.set(bytes('II*\0\x08\0\0\0'));
        const small = new Uint8Array(n);
        small.set(cat([0, 0, 0, 16], 'ftypheic', [0, 0, 0, 0]));
        for (let at = 16; at < n; at += 8) small.set([0, 0, 0, 8, 0x66, 0x72, 0x65, 0x65], at);
        const from = performance.now();
        expect(mendPhoto(dirs)).toBe('unread');
        expect(mendPhoto(small)).toBe('same');
        // A raw whose directories are all of the most entries and each tells of others.
        const many = dirs.slice();
        for (let at = 8; at + 12 < n; at += 12) many.set([0x4a, 1, 4, 0, 0xff, 0xff, 0, 0, 16, 0, 0, 0], at + 2);
        many.set([0xff, 0xff], 8);
        expect(rawJpeg(dirs)).toBe(null);
        expect(rawJpeg(many)).toBe(null);
        expect(performance.now() - from).toBeLessThan(3000);
    });

    it('takes a photo of 20 MB in a moment', () => {
        const file = big(20 * 1024 * 1024);
        const from = performance.now();
        const m = mendPhoto(file);
        expect(performance.now() - from).toBeLessThan(1500);
        // Pieces of the file itself, no second copy of it.
        expect((m as Uint8Array[]).every((p) => p.length < 100 || p.buffer === file.buffer)).toBe(true);
        expect((m as Uint8Array[]).reduce((n, p) => n + p.length, 0)).toBeLessThan(file.length);
    });
});

