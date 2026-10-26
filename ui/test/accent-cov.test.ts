// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';

/*
 * Auto's colour read from the wallpaper's own pixels through a small canvas
 * (the other tests hand in pixels), and a pick changed by another window of
 * this page, read again.
 */

async function fresh() {
    vi.resetModules();
    return import('../src/state/accent.js');
}

afterEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
    document.documentElement.removeAttribute('style');
});

describe('a picture’s pixels', () => {
    it('are read from the picture scaled down to a few dozen across', async () => {
        const accent = await fresh();
        vi.spyOn(HTMLImageElement.prototype, 'decode').mockResolvedValue();
        vi.spyOn(HTMLImageElement.prototype, 'naturalWidth', 'get').mockReturnValue(640);
        vi.spyOn(HTMLImageElement.prototype, 'naturalHeight', 'get').mockReturnValue(320);
        const sizes: Array<[number, number]> = [];
        vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
            drawImage: (_i: unknown, _x: number, _y: number, w: number, h: number) => sizes.push([w, h]),
            getImageData: (_x: number, _y: number, w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4).fill(200) }),
        } as never);
        const data = await accent.samplePixels('data:image/png;base64,x');
        expect(sizes).toEqual([[64, 32]]);
        expect(data).toHaveLength(64 * 32 * 4);
    });

    it('cannot be read without a canvas', async () => {
        const accent = await fresh();
        vi.spyOn(HTMLImageElement.prototype, 'decode').mockResolvedValue();
        vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
        await expect(accent.samplePixels('data:image/png;base64,x')).rejects.toThrow('No canvas');
    });
});

describe('another window’s pick', () => {
    it('is put in force when the page reads it again', async () => {
        const accent = await fresh();
        expect(accent.accentPick()).toBe('theme');
        const heard = vi.fn();
        accent.onAccentChange(heard);
        const preset = Object.keys(accent.ACCENT_PRESETS)[0]!;
        localStorage.setItem(accent.ACCENT_KEY, preset);
        accent.reloadAccent();
        expect(accent.accentPick()).toBe(preset);
        expect(heard).toHaveBeenCalled();
        expect(document.documentElement.style.length).toBeGreaterThan(0);
    });
});
