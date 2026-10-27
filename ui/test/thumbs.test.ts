import { describe, expect, it } from 'vitest';
import { fitWithin, imageSize, isAnimated, MAX_PIXELS, thumbnail, tooManyPixels, wireThumbnail, WIRE_MAX } from '../src/protocol/thumbs.js';

describe('fitWithin', () => {
    /*
     * The same arithmetic as `file.tcl`'s `fit_within`, refusal to upscale
     * included -- `file-fitwithin` pins the identical cases from the Tcl side,
     * so the two clients scale a picture to the same box.
     */
    it('shrinks within the box, keeps the aspect, and never grows', () => {
        expect(fitWithin(200, 100, 50)).toEqual([50, 25]);
        expect(fitWithin(100, 200, 50)).toEqual([25, 50]);
        expect(fitWithin(40, 30, 100)).toEqual([40, 30]);
        expect(fitWithin(50, 50, 50)).toEqual([50, 50]);
    });

    it('never rounds a dimension away to nothing', () => {
        expect(fitWithin(4000, 3, WIRE_MAX)).toEqual([160, 1]);
    });

    it('leaves a zero-sized image alone rather than dividing by it', () => {
        expect(fitWithin(0, 0, 160)).toEqual([0, 0]);
    });
});

describe('isAnimated', () => {
    /*
     * It decides whether a *local* thumbnail may be a still. A chat client
     * that quietly stops playing GIFs is a bug nobody reports and everybody
     * notices, so the answer comes from the bytes rather than from trust.
     */
    const webp = (chunks: string) =>
        new Blob([new TextEncoder().encode(`RIFFsizeWEBP${chunks}`)], { type: 'image/webp' });

    it('takes gif and apng from their type', async () => {
        await expect(isAnimated(new Blob([], { type: 'image/gif' }))).resolves.toBe(true);
        await expect(isAnimated(new Blob([], { type: 'image/apng' }))).resolves.toBe(true);
    });

    it('reads an animated webp out of its chunk list', async () => {
        await expect(isAnimated(webp('VP8XflagANIM'))).resolves.toBe(true);
        await expect(isAnimated(webp('VP8 size'))).resolves.toBe(false);
    });

    it('reads an animated webp by its VP8X flag when an ICC profile puts ANIM far in', async () => {
        // RIFF size WEBP, VP8X (size 10: flags with ICC and animation, 3 reserved,
        // two 24-bit sizes), then an ICCP chunk of 100 bytes, then ANIM.
        const bytes = new Uint8Array([
            ...new TextEncoder().encode('RIFF'), 0, 0, 0, 0, ...new TextEncoder().encode('WEBPVP8X'), 10, 0, 0, 0,
            0x20 | 0x02, 0, 0, 0, 0xff, 0x01, 0, 0xff, 0x01, 0,
            ...new TextEncoder().encode('ICCP'), 100, 0, 0, 0, ...new Uint8Array(100),
            ...new TextEncoder().encode('ANIM'), 6, 0, 0, 0, 0, 0, 0, 0, 0, 0,
        ]);
        await expect(isAnimated(new Blob([bytes], { type: 'image/webp' }))).resolves.toBe(true);
        // The same still, its animation flag clear.
        const still = bytes.slice(0, 38);
        still[20] = 0x20;
        await expect(isAnimated(new Blob([still], { type: 'image/webp' }))).resolves.toBe(false);
    });

    it('says no for a still image', async () => {
        await expect(isAnimated(new Blob([], { type: 'image/png' }))).resolves.toBe(false);
        await expect(isAnimated(new Blob([], { type: 'image/jpeg' }))).resolves.toBe(false);
    });
});

/*
 * Without `createImageBitmap` and `OffscreenCanvas` there is no thumbnail to
 * be had, and `null` says so rather than throwing: every caller reads it as
 * "draw the original", which is the behaviour this module had before it
 * existed. Node is that browser, which is why this is testable here at all.
 */
describe('a runtime with no image decoder', () => {
    it('makes no thumbnail rather than failing', async () => {
        await expect(thumbnail(new Blob([], { type: 'image/png' }))).resolves.toBeNull();
        await expect(wireThumbnail(new Blob([], { type: 'image/png' }))).resolves.toBeNull();
    });
});

describe('a picture\u2019s size from its header (the audit of 2026-10-27, U10)', () => {
    const blob = (bytes: number[] | Uint8Array) => new Blob([new Uint8Array(bytes)]);
    const le = (n: number, len: number) => Array.from({ length: len }, (_, i) => (n >> (8 * i)) & 0xff);
    const png = (w: number, h: number) => {
        const b = new Uint8Array(33);
        b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
        new DataView(b.buffer).setUint32(16, w);
        new DataView(b.buffer).setUint32(20, h);
        return b;
    };
    const riff = (chunk: string, body: number[]) => [...'RIFF'].map((c) => c.charCodeAt(0)).concat(le(0, 4), [...'WEBP'].map((c) => c.charCodeAt(0)), [...chunk].map((c) => c.charCodeAt(0)), le(body.length, 4), body);

    it('reads PNG, GIF, the three WebP kinds and a JPEG frame after its other segments', async () => {
        expect(await imageSize(blob(png(10_000, 8_000)))).toEqual({ width: 10_000, height: 8_000 });
        expect(await imageSize(blob([...'GIF89a'].map((c) => c.charCodeAt(0)).concat(le(640, 2), le(480, 2), [0, 0, 0])))).toEqual({ width: 640, height: 480 });
        expect(await imageSize(blob(riff('VP8X', [0, 0, 0, 0, ...le(8_000 - 1, 3), ...le(7_000 - 1, 3)])))).toEqual({ width: 8_000, height: 7_000 });
        // VP8L: 0x2f, then 14 bits of width-1 and 14 of height-1.
        const w = 16_384 - 1;
        const h = 16_384 - 1;
        const bits = w | (h << 14);
        expect(await imageSize(blob(riff('VP8L', [0x2f, bits & 0xff, (bits >> 8) & 0xff, (bits >> 16) & 0xff, (bits >>> 24) & 0xff])))).toEqual({ width: 16_384, height: 16_384 });
        expect(await imageSize(blob(riff('VP8 ', [0, 0, 0, 0x9d, 0x01, 0x2a, ...le(4_000, 2), ...le(3_000, 2)])))).toEqual({ width: 4_000, height: 3_000 });
        const exif = [0xff, 0xe1, 0x01, 0x02, ...new Array(0x0102 - 2).fill(0)];
        const sof = [0xff, 0xc2, 0x00, 0x11, 0x08, ...[8_000 >> 8, 8_000 & 0xff], ...[9_000 >> 8, 9_000 & 0xff], 3];
        expect(await imageSize(blob([0xff, 0xd8, ...exif, 0xff, 0xff, ...sof]))).toEqual({ width: 9_000, height: 8_000 });
        expect(await imageSize(blob([1, 2, 3, 4]))).toBeNull();
    });

    it('refuses above fifty megapixels, and lets a header it cannot read through', async () => {
        expect(MAX_PIXELS).toBe(50_000_000);
        expect(await tooManyPixels(blob(png(10_000, 10_000)))).toBe(true);
        expect(await tooManyPixels(blob(png(8_000, 6_000)))).toBe(false);
        expect(await tooManyPixels(blob([0, 0, 0]))).toBe(false);
    });
});
