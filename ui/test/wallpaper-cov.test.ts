// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WALLPAPER_EDGE, WallpaperError, chooseWallpaperImage, clearWallpaperImage, encodeWallpaper, setWallpaperKind, wallpaperKind } from '../src/state/wallpaper.js';

/*
 * The wallpaper's picture as the page encodes it (scaled to fit, a JPEG)
 * with createImageBitmap and without it, the ways the encoding fails, and
 * a browser whose storage cannot even be read.
 */

const jpeg = 'data:image/jpeg;base64,/9j/4AAQ';

/** A canvas that draws and encodes, kept: the size it was given and what was drawn. */
function canvasStub(url = jpeg, ctx = true) {
    const drawn: Array<[number, number]> = [];
    const context = { imageSmoothingEnabled: false, imageSmoothingQuality: 'low', drawImage: (_s: unknown, _x: number, _y: number, w: number, h: number) => drawn.push([w, h]) };
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue((ctx ? context : null) as never);
    vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue(url);
    return { drawn, context };
}

afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    clearWallpaperImage();
    setWallpaperKind('pattern');
});

describe('encoding the wallpaper’s picture', () => {
    it('scales a large photo down to the edge and encodes it as a JPEG, the bitmap let go', async () => {
        const close = vi.fn();
        vi.stubGlobal('createImageBitmap', vi.fn(async () => ({ width: 4000, height: 3000, close })));
        const { drawn, context } = canvasStub();
        expect(await encodeWallpaper(new Blob(['x']))).toBe(jpeg);
        expect(drawn).toEqual([[WALLPAPER_EDGE, 1200]]);
        expect([context.imageSmoothingEnabled, context.imageSmoothingQuality]).toEqual([true, 'high']);
        expect(close).toHaveBeenCalled();
    });

    it('decodes through an <img> where there is no createImageBitmap, keeping a small picture’s size', async () => {
        vi.stubGlobal('createImageBitmap', undefined);
        const revoke = vi.spyOn(URL, 'revokeObjectURL');
        vi.spyOn(HTMLImageElement.prototype, 'decode').mockResolvedValue();
        vi.spyOn(HTMLImageElement.prototype, 'width', 'get').mockReturnValue(320);
        vi.spyOn(HTMLImageElement.prototype, 'height', 'get').mockReturnValue(200);
        const { drawn } = canvasStub();
        expect(await encodeWallpaper(new Blob(['x'], { type: 'image/png' }))).toBe(jpeg);
        expect(drawn).toEqual([[320, 200]]);
        expect(revoke).toHaveBeenCalled();
    });

    it('a picture with no size, no canvas, or a canvas that will not encode is refused as unreadable', async () => {
        vi.stubGlobal('createImageBitmap', vi.fn(async () => ({ width: 0, height: 0, close: () => undefined })));
        canvasStub();
        await expect(encodeWallpaper(new Blob(['x']))).rejects.toThrow('Could not read the picture');
        await expect(chooseWallpaperImage(new Blob(['x']))).rejects.toEqual(new WallpaperError('unreadable'));
        expect(wallpaperKind()).toBe('pattern');

        vi.stubGlobal('createImageBitmap', vi.fn(async () => ({ width: 10, height: 10, close: () => undefined })));
        vi.restoreAllMocks();
        canvasStub(jpeg, false);
        await expect(encodeWallpaper(new Blob(['x']))).rejects.toThrow('Could not encode the picture');

        vi.restoreAllMocks();
        canvasStub('data:,');
        await expect(encodeWallpaper(new Blob(['x']))).rejects.toThrow('Could not encode the picture');
    });

    it('the picture encoded is kept and put in force', async () => {
        vi.stubGlobal('createImageBitmap', vi.fn(async () => ({ width: 10, height: 10, close: () => undefined })));
        canvasStub();
        await chooseWallpaperImage(new Blob(['x']));
        expect(wallpaperKind()).toBe('image');
    });
});

describe('a browser whose storage cannot be read', () => {
    it('has the default wallpaper', async () => {
        vi.resetModules();
        const had = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
        Object.defineProperty(globalThis, 'localStorage', {
            configurable: true,
            get() {
                throw new Error('SecurityError');
            },
        });
        try {
            const fresh = await import('../src/state/wallpaper.js');
            expect(fresh.wallpaperKind()).toBe('pattern');
            expect(fresh.wallpaperImage()).toBeNull();
            // Nor can it keep a pick; the pick holds for this page.
            fresh.setWallpaperKind('plain');
            expect(fresh.wallpaperKind()).toBe('plain');
        } finally {
            if (had) Object.defineProperty(globalThis, 'localStorage', had);
        }
    });
});
