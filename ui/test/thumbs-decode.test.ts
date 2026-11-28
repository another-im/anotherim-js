// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DECODES_AT_ONCE, inlineThumb, PNG_MAX, PNG_MAX_BYTES, smallPng, thumbnail, THUMB_MAX, videoPoster, WIRE_MAX, WIRE_MAX_BYTES, wireThumbnail, wireVideoThumbnail } from '../src/protocol/thumbs.js';

/*
 * Thumbnails with a decoder (protocol/thumbs.ts). thumbs.test.ts runs where
 * there is none; here the test plays the browser's `createImageBitmap`,
 * `OffscreenCanvas` and `<video>`, so what is asserted is what this module
 * decides: which size, whether the original is kept, the format and the cap
 * on what goes on the wire, and that every decode is closed.
 */

interface Drawn {
    width: number;
    height: number;
    drew: Array<[number, number]>;
}

/** A decoder for images `w`×`h`, and canvases that encode `encoded` bytes. */
function decoder(w: number, h: number, encoded = 2048, opts: { decodeFails?: boolean; noContext?: boolean; encodeFails?: boolean; alpha?: number } = {}) {
    const bitmaps: Array<{ closed: boolean }> = [];
    const canvases: Drawn[] = [];
    vi.stubGlobal(
        'createImageBitmap',
        vi.fn(async () => {
            if (opts.decodeFails) throw new DOMException('not an image', 'InvalidStateError');
            const b = { width: w, height: h, closed: false, close: () => (b.closed = true) };
            bitmaps.push(b);
            return b;
        }),
    );
    class FakeOffscreenCanvas {
        drawn: Drawn;
        constructor(width: number, height: number) {
            this.drawn = { width, height, drew: [] };
            canvases.push(this.drawn);
        }
        getContext() {
            if (opts.noContext) return null;
            const { width, height } = this.drawn;
            return {
                drawImage: (_b: unknown, _x: number, _y: number, dw: number, dh: number) => void this.drawn.drew.push([dw, dh]),
                // Every pixel opaque, but the last one's alpha `opts.alpha`.
                getImageData: () => {
                    const data = new Uint8ClampedArray(width * height * 4).fill(255);
                    if (opts.alpha !== undefined) data[data.length - 1] = opts.alpha;
                    return { data };
                },
            };
        }
        async convertToBlob(o: { type: string; quality?: number }) {
            if (opts.encodeFails) throw new Error('encoder busy');
            encodes.push(o);
            return new Blob([new Uint8Array(encoded)], { type: o.type });
        }
    }
    vi.stubGlobal('OffscreenCanvas', FakeOffscreenCanvas);
    return { bitmaps, canvases };
}

/** What each canvas was asked to encode as. */
let encodes: Array<{ type: string; quality?: number }> = [];

const png = () => new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], { type: 'image/png' });

/** A WebP whose chunk list carries ANIM: an animated one. */
const animatedWebp = () => new Blob(['RIFF\u0000\u0000\u0000\u0000WEBPVP8X\u0000\u0000\u0000\u0000ANIM'], { type: 'image/webp' });

let urls = 0;
beforeEach(() => {
    urls = 0;
    encodes = [];
    vi.spyOn(URL, 'createObjectURL').mockImplementation(() => `blob:thumb-${++urls}`);
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
});

afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    vi.useRealTimers();
});

describe('thumbnail (what a row draws)', () => {
    it("scales a large picture to fit 320px, as WebP, keeping the original's size for the box", async () => {
        const { bitmaps, canvases } = decoder(4000, 3000);
        const t = await thumbnail(png());
        expect(t).toMatchObject({ src: 'blob:thumb-1', width: 4000, height: 3000, original: false });
        expect(t!.blob.type).toBe('image/webp');
        expect(canvases).toEqual([{ width: THUMB_MAX, height: 240, drew: [[THUMB_MAX, 240]] }]);
        // The full decode is gone once the small one exists.
        expect(bitmaps.every((b) => b.closed)).toBe(true);
    });

    it('decodes at most DECODES_AT_ONCE pictures at a time, however many rows ask together (iOS tab kills)', async () => {
        decoder(4000, 3000);
        let open = 0;
        let peak = 0;
        const gates: Array<() => void> = [];
        vi.stubGlobal(
            'createImageBitmap',
            vi.fn(async () => {
                open++;
                peak = Math.max(peak, open);
                await new Promise<void>((resolve) => gates.push(resolve));
                return { width: 4000, height: 3000, close: () => void open-- };
            }),
        );
        const all = Promise.all(Array.from({ length: 8 }, () => thumbnail(png())));
        // Let each decode in turn finish, as the browser's would.
        for (let i = 0; i < 8; i++) {
            for (let j = 0; j < 20 && !gates.length; j++) await Promise.resolve();
            gates.shift()?.();
            for (let j = 0; j < 20; j++) await Promise.resolve();
        }
        const thumbs = await all;
        expect(thumbs.every((t) => t && !t.original)).toBe(true);
        expect(DECODES_AT_ONCE).toBe(2);
        expect(peak).toBeLessThanOrEqual(DECODES_AT_ONCE);
        expect(open).toBe(0);
    });

    it('keeps a picture already small enough as it is, drawing no canvas', async () => {
        const { canvases, bitmaps } = decoder(200, 120);
        const blob = png();
        const t = await thumbnail(blob);
        expect(t).toMatchObject({ width: 200, height: 120, original: true });
        expect(t!.blob).toBe(blob);
        expect(canvases).toHaveLength(0);
        expect(bitmaps[0]!.closed).toBe(true);
    });

    it('keeps an animation as it is, however large, so it still moves', async () => {
        const { canvases } = decoder(1200, 800);
        const gif = new Blob(['GIF89a'], { type: 'image/gif' });
        expect(await thumbnail(gif)).toMatchObject({ blob: gif, original: true, width: 1200 });
        expect(await thumbnail(animatedWebp())).toMatchObject({ original: true });
        expect(canvases).toHaveLength(0);
    });

    it('is null for bytes the decoder will not read', async () => {
        decoder(10, 10, 10, { decodeFails: true });
        await expect(thumbnail(png())).resolves.toBeNull();
    });

    it('falls back to the original when there is no 2D context or the encoder fails, and still closes the decode', async () => {
        const a = decoder(2000, 1000, 10, { noContext: true });
        expect(await thumbnail(png())).toMatchObject({ original: true, width: 2000 });
        expect(a.bitmaps[0]!.closed).toBe(true);
        vi.unstubAllGlobals();
        const b = decoder(2000, 1000, 10, { encodeFails: true });
        expect(await thumbnail(png())).toMatchObject({ original: true, width: 2000 });
        expect(b.bitmaps[0]!.closed).toBe(true);
    });

    it('honours a box other than the default', async () => {
        const { canvases } = decoder(1000, 2000);
        await thumbnail(png(), 100);
        expect(canvases[0]).toMatchObject({ width: 50, height: 100 });
    });
});

describe('wireThumbnail (what goes in the stanza)', () => {
    it('is always re-encoded, a small picture too, at its own size, as a data: URI', async () => {
        const { canvases } = decoder(100, 50, 3);
        const w = await wireThumbnail(png());
        // The wire thumbnail's canvas, then the tiny PNG's (interop #66).
        expect(canvases).toHaveLength(2);
        expect(w).toEqual({ dataUrl: 'data:image/jpeg;base64,AAAA', width: 100, height: 50, png: 'data:image/png;base64,AAAA' });
    });

    it('is JPEG, not WebP, so Dino draws it (M32); PNG when the picture has transparency', async () => {
        decoder(640, 480, 900);
        expect((await wireThumbnail(png()))!.dataUrl.startsWith('data:image/jpeg;base64,')).toBe(true);
        expect(encodes).toEqual([{ type: 'image/jpeg', quality: 0.8 }, { type: 'image/png' }]);
        vi.unstubAllGlobals();
        encodes = [];
        decoder(640, 480, 900, { alpha: 0 });
        expect((await wireThumbnail(png()))!.dataUrl.startsWith('data:image/png;base64,')).toBe(true);
        expect(encodes).toEqual([{ type: 'image/png' }, { type: 'image/png' }]);
    });

    it('scales to 160px, and is a still even of an animation', async () => {
        const { canvases } = decoder(640, 480);
        const w = await wireThumbnail(animatedWebp());
        expect(canvases[0]).toMatchObject({ width: WIRE_MAX, height: 120 });
        expect(w).toMatchObject({ width: WIRE_MAX, height: 120 });
        expect(w!.dataUrl.startsWith('data:image/jpeg;base64,')).toBe(true);
    });

    it('is refused past the 64 KiB the backend accepts, and taken right at it', async () => {
        decoder(640, 480, WIRE_MAX_BYTES + 1);
        await expect(wireThumbnail(png())).resolves.toBeNull();
        vi.unstubAllGlobals();
        decoder(640, 480, WIRE_MAX_BYTES);
        await expect(wireThumbnail(png())).resolves.not.toBeNull();
    });
});

describe('smallPng (the tiny PNG Dino 0.5 draws, interop #66)', () => {
    it('is a PNG data: URI of at most 32px on the long side (the tiny Telegram-style preview), every decode closed', async () => {
        const { canvases, bitmaps } = decoder(160, 120, 900);
        const uri = await smallPng(png());
        expect(uri.startsWith('data:image/png;base64,')).toBe(true);
        expect(PNG_MAX).toBe(32);
        expect(canvases).toEqual([expect.objectContaining({ width: PNG_MAX, height: 24 })]);
        expect(bitmaps.every((b) => b.closed)).toBe(true);
    });

    it('tries a smaller side while it is past about a kilobyte (under the 2 KiB libtacky allows a never_plain share), and gives none when every size is', async () => {
        expect(PNG_MAX_BYTES).toBeLessThanOrEqual(2048);
        const { canvases } = decoder(160, 120, PNG_MAX_BYTES + 1);
        expect(await smallPng(png())).toBe('');
        expect(canvases.map((c) => c.width)).toEqual([32, 24, 20, 16]);
        vi.unstubAllGlobals();
        decoder(160, 120, PNG_MAX_BYTES);
        expect(await smallPng(png())).not.toBe('');
    });

    it('is none when the thumbnail will not decode', async () => {
        decoder(160, 120, 900, { decodeFails: true });
        expect(await smallPng(png())).toBe('');
    });
});

describe('inlineThumb', () => {
    it('lets only a data:image URI through to an <img>', () => {
        expect(inlineThumb('data:image/webp;base64,AAAA')).toBe('data:image/webp;base64,AAAA');
        expect(inlineThumb('DATA:IMAGE/PNG;base64,AAAA')).toBe('DATA:IMAGE/PNG;base64,AAAA');
        for (const bad of ['https://example.net/t.png', 'javascript:alert(1)', 'data:text/html,<b>', '', undefined]) {
            expect(inlineThumb(bad)).toBe('');
        }
    });
});

/*
 * The video frame: the test is the browser, firing `loadeddata` and
 * `seeked` on the <video> the module made and drawing through a canvas
 * whose `toBlob` it answers (video-poster.test.ts has the clock's side).
 */
describe('a video poster from a decoded frame', () => {
    let videos: HTMLVideoElement[] = [];
    let drawn: Array<[number, number]> = [];
    let encodedBytes = 1500;

    beforeEach(() => {
        videos = [];
        drawn = [];
        encodedBytes = 1500;
        const create = document.createElement.bind(document);
        vi.spyOn(document, 'createElement').mockImplementation((tag: string, options?: ElementCreationOptions) => {
            const el = create(tag, options);
            if (tag === 'video') videos.push(el as HTMLVideoElement);
            if (tag === 'canvas') {
                const c = el as HTMLCanvasElement;
                vi.spyOn(c, 'getContext').mockReturnValue({
                    drawImage: (_v: unknown, _x: number, _y: number, w: number, h: number) => void drawn.push([w, h]),
                } as unknown as CanvasRenderingContext2D);
                vi.spyOn(c, 'toBlob').mockImplementation((cb: BlobCallback, type?: string) => {
                    cb(new Blob([new Uint8Array(encodedBytes)], { type: type ?? 'image/png' }));
                });
            }
            return el;
        });
    });

    /** Play the browser: the clip `w`×`h` and `seconds` long loads, and seeks if asked. */
    async function play(w: number, h: number, seconds: number) {
        await new Promise((r) => setTimeout(r, 0));
        const video = videos.at(-1)!;
        Object.defineProperty(video, 'videoWidth', { value: w });
        Object.defineProperty(video, 'videoHeight', { value: h });
        Object.defineProperty(video, 'duration', { value: seconds });
        let seekedTo: number | null = null;
        Object.defineProperty(video, 'currentTime', {
            configurable: true,
            get: () => seekedTo ?? 0,
            set: (t: number) => {
                seekedTo = t;
                queueMicrotask(() => video.onseeked?.call(video, new Event('seeked')));
            },
        });
        video.onloadeddata!.call(video, new Event('loadeddata'));
        await new Promise((r) => setTimeout(r, 0));
        return { video, seekedTo: () => seekedTo };
    }

    const clip = () => new Blob(['a clip'], { type: 'video/mp4' });

    it("draws a frame half a second in, scaled to 320px, with the video's own size for the box", async () => {
        const poster = videoPoster(clip());
        const { video, seekedTo } = await play(1920, 1080, 12);
        const t = await poster;
        expect(seekedTo()).toBe(0.5);
        // The first frame, kept should the seek fail, then the one half a second in over it.
        expect(drawn).toEqual([
            [THUMB_MAX, 180],
            [THUMB_MAX, 180],
        ]);
        expect(t).toMatchObject({ width: 1920, height: 1080, original: false });
        expect(t!.blob.type).toBe('image/webp');
        // The element is emptied and its handlers gone.
        expect(video.getAttribute('src')).toBeNull();
        expect(video.onloadeddata).toBeNull();
        expect(video.onseeked).toBeNull();
        expect(URL.revokeObjectURL).toHaveBeenCalled();
    });

    it('takes the first frame of a clip too short to seek in, a third of the way at most', async () => {
        const poster = videoPoster(clip());
        const { seekedTo } = await play(640, 480, 0.5);
        expect(await poster).not.toBeNull();
        expect(seekedTo()).toBeNull();
        const short = videoPoster(clip());
        const second = await play(640, 480, 0.9);
        await short;
        expect(second.seekedTo()).toBeCloseTo(0.3);
    });

    it('is null for a clip with no picture (audio only)', async () => {
        const poster = videoPoster(clip());
        await play(0, 0, 3);
        await expect(poster).resolves.toBeNull();
        expect(drawn).toHaveLength(0);
    });

    it("sends a 160px frame with the clip's length in milliseconds", async () => {
        const thumb = wireVideoThumbnail(clip());
        await play(1280, 720, 7.25);
        const w = await thumb;
        expect(w).toMatchObject({ width: WIRE_MAX, height: 90, durationMs: 7250 });
        expect(w!.dataUrl.startsWith('data:image/jpeg;base64,')).toBe(true);
        // The poster's tiny PNG too (none here: no createImageBitmap), as a picture's.
        expect(w).toHaveProperty('png', '');
    });

    it('sends no frame past the 64 KiB cap', async () => {
        encodedBytes = WIRE_MAX_BYTES + 1;
        const thumb = wireVideoThumbnail(clip());
        await play(1280, 720, 3);
        await expect(thumb).resolves.toBeNull();
    });
});
