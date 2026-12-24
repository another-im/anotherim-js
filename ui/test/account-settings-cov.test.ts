// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AVATAR_EDGE, accountSettings, encodeAvatar } from '../src/state/account-settings.js';
import { chatRow, seededStore } from './seeded-store.js';

/*
 * The profile picture before it is sent: cropped to the middle square and
 * scaled to 128 x 128 as QImageAvatarEncoder does, through createImageBitmap
 * or an <img> where there is none, and the reasons a picture is refused.
 */

afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

/** A 2D context that records what was drawn, and a canvas that answers `url`. */
function canvas(url = 'data:image/png;base64,UE5H') {
    const drawn: unknown[][] = [];
    const ctx = { drawImage: (...a: unknown[]) => void drawn.push(a), imageSmoothingEnabled: false, imageSmoothingQuality: 'low' };
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(ctx as never);
    vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue(url);
    return { drawn, ctx };
}

describe('encodeAvatar', () => {
    it('crops a landscape picture to its middle square and gives a 128 PNG, the bitmap closed', async () => {
        const close = vi.fn();
        const bitmap = { width: 300, height: 200, close };
        vi.stubGlobal('createImageBitmap', async () => bitmap);
        const { drawn, ctx } = canvas();
        const png = await encodeAvatar(new Blob(['x'], { type: 'image/jpeg' }));
        expect(png).toEqual({ data: 'UE5H', width: AVATAR_EDGE, height: AVATAR_EDGE });
        expect(drawn).toEqual([[bitmap, 50, 0, 200, 200, 0, 0, 128, 128]]);
        expect(ctx.imageSmoothingQuality).toBe('high');
        expect(close).toHaveBeenCalledOnce();
    });

    it('refuses what cannot be decoded, or has no size, as an unsupported format', async () => {
        vi.stubGlobal('createImageBitmap', async () => {
            throw new DOMException('bad', 'InvalidStateError');
        });
        await expect(encodeAvatar(new Blob(['x']))).rejects.toThrow('That picture could not be read.');
        vi.stubGlobal('createImageBitmap', async () => ({ width: 0, height: 10, close() {} }));
        await expect(encodeAvatar(new Blob(['x']))).rejects.toThrow('That picture could not be read.');
    });

    it('says it could not encode where there is no 2D canvas or it gives no PNG', async () => {
        vi.stubGlobal('createImageBitmap', async () => ({ width: 10, height: 10, close() {} }));
        vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
        await expect(encodeAvatar(new Blob(['x']))).rejects.toThrow('Could not encode the picture');
        vi.restoreAllMocks();
        canvas('data:image/jpeg;base64,abc');
        await expect(encodeAvatar(new Blob(['x']))).rejects.toThrow('Could not encode the picture');
        vi.restoreAllMocks();
        canvas('data:image/png;base64,');
        await expect(encodeAvatar(new Blob(['x']))).rejects.toThrow('Could not encode the picture');
    });

    it('decodes through an <img> where there is no createImageBitmap, the object URL let go', async () => {
        vi.stubGlobal('createImageBitmap', undefined);
        const revoked: string[] = [];
        vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:pic');
        vi.spyOn(URL, 'revokeObjectURL').mockImplementation((u) => void revoked.push(u));
        vi.spyOn(HTMLImageElement.prototype, 'decode').mockResolvedValue(undefined);
        vi.spyOn(HTMLImageElement.prototype, 'width', 'get').mockReturnValue(100);
        vi.spyOn(HTMLImageElement.prototype, 'height', 'get').mockReturnValue(400);
        const { drawn } = canvas();
        expect(await encodeAvatar(new Blob(['x']))).toMatchObject({ data: 'UE5H' });
        const [img, sx, sy, side] = drawn[0]!;
        expect((img as HTMLImageElement).src).toBe('blob:pic');
        expect([sx, sy, side]).toEqual([0, 150, 100]);
        expect(revoked).toEqual(['blob:pic']);
        // An <img> that cannot decode: refused, and the URL still let go.
        vi.spyOn(HTMLImageElement.prototype, 'decode').mockRejectedValue(new Error('EncodingError'));
        await expect(encodeAvatar(new Blob(['x']))).rejects.toThrow('That picture could not be read.');
        expect(revoked).toEqual(['blob:pic', 'blob:pic']);
    });
});

describe('a picture that could not be read', () => {
    it('shows the reason, or a plain one, as an error in the picture line', async () => {
        const { store } = await seededStore({ 'ann@another.im': [chatRow({ jid: 'b@x' })] });
        const s = accountSettings(store, 'ann@another.im');
        s.avatarUnreadable('Unsupported image format');
        expect([s.avatarStatus, s.avatarError]).toEqual(['Unsupported image format', true]);
        s.avatarUnreadable('');
        expect([s.avatarStatus, s.avatarError]).toEqual(['Could not read that picture', true]);
        expect(s.avatarBusy).toBe(false);
    });
});
