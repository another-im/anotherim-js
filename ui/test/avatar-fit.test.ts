// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AVATAR_MAX_BYTES, base64Bytes, encodeAvatar, fitAvatarImage } from '../src/state/account-settings.js';

/*
 * libtacky 1.2.1 refuses an avatar rendition over 72 KiB ({TACKY AVATAR
 * TOO_LARGE}), so every picture the app publishes is made to fit first: the
 * PNG at a smaller edge, another picture as a smaller or lower-quality JPEG.
 */

afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

/** Base64 of `n` bytes. */
function b64(n: number): string {
    return btoa('x'.repeat(n));
}

/**
 * A canvas whose output size the test decides from what was asked: the
 * canvas's edges, the type and the quality. Records every encode.
 */
function canvas(size: (w: number, h: number, mime: string, q: number | undefined) => number) {
    const asked: Array<[number, number, string, number | undefined]> = [];
    const ctx = { drawImage: () => undefined, imageSmoothingEnabled: false, imageSmoothingQuality: 'low' };
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(ctx as never);
    vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockImplementation(function (this: HTMLCanvasElement, mime?: string, q?: unknown) {
        const m = mime ?? 'image/png';
        asked.push([this.width, this.height, m, q as number | undefined]);
        return `data:${m};base64,${b64(size(this.width, this.height, m, q as number | undefined))}`;
    });
    return asked;
}

describe('base64Bytes', () => {
    it('counts decoded bytes, padding and whitespace left out', () => {
        expect(base64Bytes('')).toBe(0);
        expect(base64Bytes(btoa('a'))).toBe(1);
        expect(base64Bytes(btoa('ab'))).toBe(2);
        expect(base64Bytes(btoa('abc'))).toBe(3);
        expect(base64Bytes(`${b64(300)}\n`)).toBe(300);
        expect(AVATAR_MAX_BYTES).toBe(73_728);
    });
});

describe('encodeAvatar under the cap', () => {
    it('makes the PNG again at a smaller edge until it fits', async () => {
        vi.stubGlobal('createImageBitmap', async () => ({ width: 4000, height: 3000, close() {} }));
        // 128 and 96 too large, 64 fits.
        const asked = canvas((w) => (w > 64 ? AVATAR_MAX_BYTES + 1 : AVATAR_MAX_BYTES));
        const png = await encodeAvatar(new Blob(['x'], { type: 'image/jpeg' }));
        expect([png.width, png.height, base64Bytes(png.data)]).toEqual([64, 64, AVATAR_MAX_BYTES]);
        expect(asked.map(([w, h, m]) => [w, h, m])).toEqual([
            [128, 128, 'image/png'],
            [96, 96, 'image/png'],
            [64, 64, 'image/png'],
        ]);
    });

    it('refuses with a reason when not even the smallest PNG fits', async () => {
        vi.stubGlobal('createImageBitmap', async () => ({ width: 10, height: 10, close() {} }));
        canvas(() => AVATAR_MAX_BYTES + 1);
        await expect(encodeAvatar(new Blob(['x']))).rejects.toThrow('The picture is too large to publish');
    });
});

describe('fitAvatarImage', () => {
    it('keeps a picture that fits as it is, decoding nothing', async () => {
        const decode = vi.fn();
        vi.stubGlobal('createImageBitmap', decode);
        const small = b64(AVATAR_MAX_BYTES);
        expect(await fitAvatarImage(small, 'image/jpeg')).toEqual({ data: small, type: 'image/jpeg' });
        expect(decode).not.toHaveBeenCalled();
    });

    it('makes a large JPEG smaller and lower in quality stepwise, its shape kept', async () => {
        const close = vi.fn();
        vi.stubGlobal('createImageBitmap', async () => ({ width: 4000, height: 2000, close }));
        // Fits once the longest edge is 384 or less.
        const asked = canvas((w) => (w > 384 ? AVATAR_MAX_BYTES * 2 : 50_000));
        const out = await fitAvatarImage(b64(400_000), 'image/jpeg');
        expect(out.type).toBe('image/jpeg');
        expect(base64Bytes(out.data)).toBe(50_000);
        expect(asked).toEqual([
            [512, 256, 'image/jpeg', 0.85],
            [512, 256, 'image/jpeg', 0.7],
            [384, 192, 'image/jpeg', 0.7],
        ]);
        expect(close).toHaveBeenCalledOnce();
    });

    it('never scales a small picture up, only lowers its quality', async () => {
        vi.stubGlobal('createImageBitmap', async () => ({ width: 100, height: 80, close() {} }));
        const asked = canvas((_w, _h, _m, q) => (q !== undefined && q > 0.5 ? AVATAR_MAX_BYTES + 1 : 1000));
        const out = await fitAvatarImage(b64(100_000), 'image/webp');
        expect(out.type).toBe('image/jpeg');
        expect(asked.every(([w, h]) => w === 100 && h === 80)).toBe(true);
        expect(asked.at(-1)![3]).toBe(0.5);
    });

    it('makes a large PNG the 128 avatar PNG', async () => {
        vi.stubGlobal('createImageBitmap', async () => ({ width: 1024, height: 1024, close() {} }));
        const asked = canvas(() => 30_000);
        const out = await fitAvatarImage(b64(200_000), 'image/png');
        expect(out.type).toBe('image/png');
        expect(base64Bytes(out.data)).toBe(30_000);
        expect(asked).toEqual([[128, 128, 'image/png', undefined]]);
    });

    it('refuses when no step fits', async () => {
        vi.stubGlobal('createImageBitmap', async () => ({ width: 4000, height: 3000, close() {} }));
        canvas(() => AVATAR_MAX_BYTES + 1);
        await expect(fitAvatarImage(b64(100_000), 'image/jpeg')).rejects.toThrow('The picture is too large to publish');
    });
});
