// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    ANDROID_DEFAULT_SCALE,
    DEFAULT_SCALE,
    SCALES,
    SCALE_KEY,
    SCALE_MIGRATION_KEY,
    applyScale,
    chooseScale,
    cssPerWindowPx,
    currentScale,
    defaultScale,
    onScaleChange,
    placeInside,
    scaleNamed,
} from '../src/state/scale.js';
import { fakeAndroidShell } from './android-shell-fake.js';

const zoom = () => (document.documentElement.style as CSSStyleDeclaration & { zoom?: string }).zoom ?? '';

describe('the interface scale', () => {
    afterEach(() => chooseScale(defaultScale()));

    it('is four steps from 85% to one and a half, 100% by default off Android, with nothing stored', () => {
        expect([...SCALES]).toEqual([85, 100, 125, 150]);
        expect(DEFAULT_SCALE).toBe(100);
        expect(defaultScale()).toBe(100);
        expect(currentScale()).toBe(100);
        expect(localStorage.getItem(SCALE_KEY)).toBeNull();
        applyScale();
        expect(zoom()).toBe('');
    });

    it('zooms the page, keeps a pick in this browser -- 125 among them -- and the default, 100, clears the key', () => {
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

        chooseScale(85);
        expect(zoom()).toBe('0.85');
        expect(localStorage.getItem(SCALE_KEY)).toBe('85');

        chooseScale(100);
        expect(zoom()).toBe('');
        expect(localStorage.getItem(SCALE_KEY)).toBeNull();
        expect(heard).toHaveBeenCalledTimes(3);
        off();
        chooseScale(150);
        expect(heard).toHaveBeenCalledTimes(3);
    });

    it('reads any whole per cent from 50 to 200 back from storage, and nothing else', () => {
        expect(scaleNamed('150')).toBe(150);
        expect(scaleNamed('110')).toBe(110);
        expect(scaleNamed('49')).toBeNull();
        expect(scaleNamed('201')).toBeNull();
        expect(scaleNamed('82.5')).toBeNull();
        expect(scaleNamed('abc')).toBeNull();
        expect(scaleNamed('')).toBeNull();
        expect(scaleNamed(null)).toBeNull();
        // A value out of bounds is refused at the setter too.
        chooseScale(300);
        expect(currentScale()).toBe(100);
    });

    it('takes a value off the steps (82) and zooms the page by it (raw settings)', () => {
        chooseScale(82);
        expect(currentScale()).toBe(82);
        expect(zoom()).toBe('0.82');
        expect(localStorage.getItem(SCALE_KEY)).toBe('82');
    });

    it('rewrites a stored 75, the old smallest step, as 85 once, by the migration flag (0.9.0-beta5)', async () => {
        expect(scaleNamed('75')).toBe(75);
        localStorage.removeItem(SCALE_MIGRATION_KEY);
        localStorage.setItem(SCALE_KEY, '75');
        vi.resetModules();
        const fresh = await import('../src/state/scale.js');
        try {
            expect(fresh.currentScale()).toBe(85);
            expect(localStorage.getItem(SCALE_KEY)).toBe('85');
            fresh.applyScale();
            expect(zoom()).toBe('0.85');
        } finally {
            fresh.chooseScale(fresh.defaultScale());
        }
    });

    it('keeps a 75 set after the migration ran: 75 can be chosen again', async () => {
        localStorage.setItem(SCALE_MIGRATION_KEY, '1');
        localStorage.setItem(SCALE_KEY, '75');
        vi.resetModules();
        const fresh = await import('../src/state/scale.js');
        try {
            expect(fresh.currentScale()).toBe(75);
            expect(localStorage.getItem(SCALE_KEY)).toBe('75');
            fresh.chooseScale(85);
            fresh.chooseScale(75);
            expect(localStorage.getItem(SCALE_KEY)).toBe('75');
        } finally {
            fresh.chooseScale(fresh.defaultScale());
        }
    });
});

describe('the interface scale in the Android app', () => {
    // The shell's bridge object, as MainActivity puts it in the window
    // before the page loads (state/android-shell.ts knows it by pushStatus).
    const g = globalThis as { AndroidShell?: unknown };
    beforeEach(() => {
        g.AndroidShell = fakeAndroidShell();
    });
    afterEach(() => {
        chooseScale(defaultScale());
        delete g.AndroidShell;
    });

    it('is 125% by default, drawn as a zoom of 1.25 with nothing stored', () => {
        expect(ANDROID_DEFAULT_SCALE).toBe(125);
        expect(defaultScale()).toBe(125);
        expect(localStorage.getItem(SCALE_KEY)).toBeNull();
        expect(currentScale()).toBe(125);
        // What main.ts does before the first paint.
        applyScale();
        expect(zoom()).toBe('1.25');
    });

    it('writes 100, a pick there like 85 or 150, and 125 clears the key', () => {
        const heard = vi.fn();
        const off = onScaleChange(heard);
        // The default chosen again is nothing.
        chooseScale(125);
        expect(heard).toHaveBeenCalledTimes(0);

        chooseScale(100);
        expect(currentScale()).toBe(100);
        expect(zoom()).toBe('');
        expect(localStorage.getItem(SCALE_KEY)).toBe('100');

        chooseScale(150);
        expect(zoom()).toBe('1.5');
        expect(localStorage.getItem(SCALE_KEY)).toBe('150');

        chooseScale(125);
        expect(zoom()).toBe('1.25');
        expect(localStorage.getItem(SCALE_KEY)).toBeNull();
        expect(heard).toHaveBeenCalledTimes(3);
        off();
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

    it('under a button near the bottom edge, flips above the button rather than over it', () => {
        // The trust menu of a key row low in an 800 px window (interop, the
        // OMEMO keys column): button 636-666, the menu 148 tall. Below it
        // does not fit, so its foot goes 4 above the button's top.
        const tall = { left: 0, top: 0, right: 1280, bottom: 800 };
        expect(placeInside({ x: 1000, y: 670, above: 632 }, { width: 240, height: 148 }, tall, 1)).toEqual({ left: 1000, top: 484 });
        // Where it fits below, `above` changes nothing.
        expect(placeInside({ x: 1000, y: 300, above: 262 }, { width: 240, height: 148 }, tall, 1)).toEqual({ left: 1000, top: 300 });
        // Short of room on both sides, the larger: a button near the top stays under, pushed in.
        expect(placeInside({ x: 1000, y: 120, above: 82 }, { width: 240, height: 760 }, tall, 1)).toEqual({ left: 1000, top: 32 });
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
