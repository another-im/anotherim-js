// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TILE, TILE_OPACITY, forgetTiles, patternTile, renderTile, setTileRenderer, tileNow, tileScale } from '../src/state/wallpaper-tile.js';

afterEach(() => {
    setTileRenderer(null);
    vi.restoreAllMocks();
});

/** A 2D context that writes down what is drawn, and the state each fill was made in. */
function recorder() {
    const log: string[] = [];
    const ctx = {
        imageSmoothingEnabled: false,
        imageSmoothingQuality: 'low',
        globalCompositeOperation: 'source-over',
        globalAlpha: 1,
        fillStyle: '#000000',
        drawImage: (_img: unknown, x: number, y: number, w: number, h: number) => log.push(`draw ${x},${y} ${w}x${h}`),
        fillRect(x: number, y: number, w: number, h: number) {
            log.push(`fill ${this.fillStyle} ${this.globalCompositeOperation} ${this.globalAlpha} ${x},${y} ${w}x${h}`);
        },
    };
    return { ctx, log };
}

describe('the pattern wallpaper tile', () => {
    it('is drawn at 1x, and at 2x from a pixel ratio of one and a half', () => {
        expect(tileScale(1)).toBe(1);
        expect(tileScale(1.25)).toBe(1);
        expect(tileScale(1.5)).toBe(2);
        expect(tileScale(3)).toBe(2);
        expect(tileScale()).toBe(1);
    });

    it('is the drawing in the ink at the pattern opacity, over the fill, as a PNG object URL', async () => {
        vi.spyOn(HTMLImageElement.prototype, 'decode').mockResolvedValue();
        const { ctx, log } = recorder();
        vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(ctx as never);
        let type = '';
        vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation((cb: BlobCallback, t?: string) => {
            type = t ?? '';
            cb(new Blob(['png'], { type: t }));
        });
        vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:tile');
        expect(await renderTile('#2c6bed', '#e8eefb', 2)).toBe('blob:tile');
        const edge = TILE * 2;
        expect(log).toEqual([
            `draw 0,0 ${edge}x${edge}`,
            `fill #2c6bed source-in ${TILE_OPACITY} 0,0 ${edge}x${edge}`,
            `fill #e8eefb destination-over 1 0,0 ${edge}x${edge}`,
        ]);
        expect(ctx.imageSmoothingQuality).toBe('high');
        expect(type).toBe('image/png');
    });

    it('fails without a canvas or an encoder', async () => {
        vi.spyOn(HTMLImageElement.prototype, 'decode').mockResolvedValue();
        const get = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
        await expect(renderTile('#fff', '#000', 1)).rejects.toThrow('No 2D canvas');
        get.mockReturnValue(recorder().ctx as never);
        vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation((cb: BlobCallback) => cb(null));
        await expect(renderTile('#fff', '#000', 1)).rejects.toThrow('Could not encode the tile');
    });

    it('reads the drawing again after it would not decode', async () => {
        // A fresh module: the drawing is read once per page and kept.
        vi.resetModules();
        const fresh = await import('../src/state/wallpaper-tile.js');
        const decode = vi.spyOn(HTMLImageElement.prototype, 'decode').mockRejectedValueOnce(new Error('broken'));
        await expect(fresh.renderTile('#fff', '#000', 1)).rejects.toThrow('broken');
        decode.mockResolvedValue();
        vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
        await expect(fresh.renderTile('#fff', '#000', 1)).rejects.toThrow('No 2D canvas');
        expect(decode).toHaveBeenCalledTimes(2);
    });

    it('is drawn once per colours and scale, keeps four, and lets the oldest go', async () => {
        const revoked: string[] = [];
        vi.spyOn(URL, 'revokeObjectURL').mockImplementation((u: string) => void revoked.push(u));
        const drawn: string[] = [];
        setTileRenderer(async (ink, fill, scale) => {
            drawn.push(`${ink}/${fill}@${scale}`);
            return `blob:${ink}/${fill}@${scale}`;
        });
        expect(tileNow('a', 'f', 1)).toBeNull();
        expect(await patternTile('a', 'f', 1)).toBe('blob:a/f@1');
        expect(tileNow('a', 'f', 1)).toBe('blob:a/f@1');
        expect(await patternTile('a', 'f', 1)).toBe('blob:a/f@1');
        expect(drawn).toEqual(['a/f@1']);
        await patternTile('b', 'f', 1);
        await patternTile('c', 'f', 1);
        await patternTile('d', 'f', 1);
        // `a` used again: `b` is now the oldest.
        await patternTile('a', 'f', 1);
        await patternTile('a', 'f', 2);
        expect(revoked).toEqual(['blob:b/f@1']);
        expect(tileNow('b', 'f', 1)).toBeNull();
        expect(tileNow('a', 'f', 1)).toBe('blob:a/f@1');

        // Pushed out before it was drawn: let go once drawn, nobody shown it.
        let finish: (u: string) => void = () => undefined;
        setTileRenderer((ink) => (ink === 'slow' ? new Promise<string>((r) => (finish = r)) : Promise.resolve(`blob:${ink}`)));
        const slow = patternTile('slow', 'f', 1);
        for (const ink of ['p', 'q', 'r', 's']) await patternTile(ink, 'f', 1);
        finish('blob:slow');
        expect(await slow).toBeNull();
        expect(revoked).toContain('blob:slow');

        forgetTiles();
        expect(revoked).toEqual(expect.arrayContaining(['blob:p', 'blob:q', 'blob:r', 'blob:s']));
    });

    it('shows the fill alone where the tile cannot be drawn, and tries again when asked again', async () => {
        let fail = true;
        setTileRenderer(async () => {
            if (fail) throw new Error('no canvas');
            return 'blob:ok';
        });
        expect(await patternTile('a', 'f', 1)).toBeNull();
        expect(tileNow('a', 'f', 1)).toBeNull();
        fail = false;
        expect(await patternTile('a', 'f', 1)).toBe('blob:ok');
    });
});
