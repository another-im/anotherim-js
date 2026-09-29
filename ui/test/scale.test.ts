// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_SCALE, SCALES, SCALE_KEY, applyScale, chooseScale, currentScale, onScaleChange, scaleNamed } from '../src/state/scale.js';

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
