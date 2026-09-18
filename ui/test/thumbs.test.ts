import { describe, expect, it } from 'vitest';
import { fitWithin, isAnimated, thumbnail, wireThumbnail, WIRE_MAX } from '../src/protocol/thumbs.js';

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
