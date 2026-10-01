// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
    DEFAULT_SCALE,
    SCALES,
    SCALE_KEY,
    applyScale,
    chooseScale,
    cssPerWindowPx,
    currentScale,
    onScaleChange,
    placeInside,
    scaleNamed,
} from '../src/state/scale.js';

const zoom = () => (document.documentElement.style as CSSStyleDeclaration & { zoom?: string }).zoom ?? '';

describe('the interface scale', () => {
    afterEach(() => chooseScale(DEFAULT_SCALE));

    it('is four steps of a quarter from three quarters to one and a half, 100% by default', () => {
        expect([...SCALES]).toEqual([75, 100, 125, 150]);
        expect(DEFAULT_SCALE).toBe(100);
        expect(currentScale()).toBe(100);
        expect(localStorage.getItem(SCALE_KEY)).toBeNull();
        applyScale();
        expect(zoom()).toBe('');
    });

    it('zooms the page, keeps a pick in this browser, and the default clears the key', () => {
        const heard = vi.fn();
        const off = onScaleChange(heard);
        chooseScale(125);
        expect(currentScale()).toBe(125);
        expect(zoom()).toBe('1.25');
        expect(localStorage.getItem(SCALE_KEY)).toBe('125');
        expect(heard).toHaveBeenCalledTimes(1);

        // The same again is nothing.
        chooseScale(125);
        expect(heard).toHaveBeenCalledTimes(1);

        chooseScale(75);
        expect(zoom()).toBe('0.75');
        expect(localStorage.getItem(SCALE_KEY)).toBe('75');

        chooseScale(100);
        expect(zoom()).toBe('');
        expect(localStorage.getItem(SCALE_KEY)).toBeNull();
        expect(heard).toHaveBeenCalledTimes(3);
        off();
        chooseScale(150);
        expect(heard).toHaveBeenCalledTimes(3);
    });

    it('reads only a step back from storage', () => {
        expect(scaleNamed('150')).toBe(150);
        expect(scaleNamed('110')).toBeNull();
        expect(scaleNamed('abc')).toBeNull();
        expect(scaleNamed('')).toBeNull();
        expect(scaleNamed(null)).toBeNull();
        // A value that is no step is refused at the setter too.
        chooseScale(90 as never);
        expect(currentScale()).toBe(100);
    });
});

describe('a menu placed under the scale', () => {
    const win = { left: 0, top: 0, right: 1100, bottom: 720 };

    it('opens at the pointer, in CSS pixels the zoom will draw back to it', () => {
        expect(placeInside({ x: 300, y: 200 }, { width: 200, height: 150 }, win, 1)).toEqual({ left: 300, top: 200 });
        // 125%: a pointer 500 window pixels in is 400 of the page's own.
        expect(placeInside({ x: 500, y: 250 }, { width: 200, height: 150 }, win, 0.8)).toEqual({ left: 400, top: 200 });
        expect(placeInside({ x: 300, y: 300 }, { width: 200, height: 150 }, win, 1 / 0.75)).toEqual({ left: 400, top: 400 });
    });

    it('is pushed back in from the right and the bottom against the window, not innerHeight times the zoom', () => {
        // A right-click in the corner at 125%: the menu, drawn 250x300 window
        // pixels, ends 8 clear of the corner -- 1100-250-8 = 842, 720-300-8 = 412.
        const p = placeInside({ x: 1050, y: 700 }, { width: 250, height: 300 }, win, 0.8);
        expect(p.left).toBeCloseTo(842 * 0.8);
        expect(p.top).toBeCloseTo(412 * 0.8);
        // Drawn back at 1.25 it fits: its bottom right is inside the window.
        expect(p.top / 0.8 + 300).toBeLessThanOrEqual(720 - 8 + 1e-9);
        expect(p.left / 0.8 + 250).toBeLessThanOrEqual(1100 - 8 + 1e-9);
    });

    it('never goes out past the left or the top, even when taller than the window', () => {
        expect(placeInside({ x: 2, y: 2 }, { width: 200, height: 900 }, win, 0.8)).toEqual({ left: 8 * 0.8, top: 8 * 0.8 });
    });

    it('reads the ratio off an element, drawn size against its own', () => {
        const el = document.createElement('div');
        Object.defineProperty(el, 'offsetWidth', { value: 880 });
        el.getBoundingClientRect = () => ({ width: 1100 }) as DOMRect;
        expect(cssPerWindowPx(el)).toBeCloseTo(0.8);
        // Not laid out: no ratio to read, so none is assumed.
        const bare = document.createElement('div');
        expect(cssPerWindowPx(bare)).toBe(1);
    });
});
