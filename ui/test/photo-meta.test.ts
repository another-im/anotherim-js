import { readFileSync, writeFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { mendPhoto, type Mended } from '../src/protocol/photo-meta.js';
import { bytes, cat, editorGif, editorPng, exifSegment, heic, latin, phoneJpeg, phoneWebp, picture, pngChunk, segment, tiff, withChunks, withSegments } from './photo-files.js';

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
    'a clean webp': picture('webp'),
    'a clean lossless webp': picture('webpLossless'),
    'a clean animated webp': picture('webpAnimated'),
    'a broken webp': phoneWebp(6).subarray(0, 100),
    'a gif': editorGif(),
    'a clean gif': picture('gif'),
    'a broken gif': editorGif().subarray(0, 60),
    'a heic with exif': heic(),
    'a heic without': heic(false),
    'a tiff': tiff(6),
    'a psd': bytes('8BPS\0\x01photo'),
    'an orf': bytes('IIRO\x08\0\0\0'),
    'an orf of the other kind': bytes('IIRS\x08\0\0\0'),
    'an orf big-endian': bytes('MMOR\0\0\0\x08'),
    'an rw2': bytes('IIU\0\x18\0\0\0'),
    'a raf': bytes('FUJIFILMCCD-RAW 0201'),
    'no picture': bytes('jpeg-bytes'),
    'nothing': new Uint8Array(0),
};

describe('mendPhoto', () => {
    it('makes of every file what the shell makes of it', () => {
        const path = new URL('./fixtures/photo-meta.json', import.meta.url);
        const made = Object.entries(CASES).map(([name, file]) => {
            const m = mendPhoto(file);
            return { name, in: b64(file), out: typeof m === 'string' ? m : b64(out(m)) };
        });
        // PHOTO_FIXTURE=1 writes it anew, after a change of what is dropped.
        if (process.env.PHOTO_FIXTURE) writeFileSync(path, `${JSON.stringify(made, null, 1)}\n`);
        expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual(made);
    });

    it('leaves nothing said beside the picture, and is done after one time', () => {
        for (const [name, file] of Object.entries(CASES)) {
            const m = mendPhoto(file);
            if (name.startsWith('a clean') || name.includes('common') || name === 'a heic without' || name.startsWith('no')) {
                expect(m, name).toBe('same');
                continue;
            }
            if (/broken|junk|heic|tiff|psd|orf|rw2|raf/.test(name)) {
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
        // An extended WebP keeps its header, its flags told anew.
        const animated = out(mendPhoto(phoneWebp(1, 'webpAnimated')));
        expect(animated).toEqual(picture('webpAnimated'));
        const still = out(mendPhoto(phoneWebp(6)));
        expect(still[20]).toBe(0x08);
        expect(new DataView(still.buffer).getUint32(4, true)).toBe(still.length - 8);
        expect(latin(still)).toContain(latin(picture('webp').subarray(12)));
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

