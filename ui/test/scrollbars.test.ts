// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LINGER_MS, THUMB } from '../src/views/scrollbars.js';

/*
 * The overlay-style scroll bars (views/scrollbars.ts): the thumb shown on
 * the one view being scrolled, inline, and cleared a moment after the last
 * scroll; nothing set on the root, which would style every element again.
 */

function scroller(): HTMLElement {
    const el = document.createElement('div');
    el.style.overflowY = 'auto';
    Object.defineProperty(el, 'scrollHeight', { value: 1000 });
    Object.defineProperty(el, 'clientHeight', { value: 100 });
    const inner = document.createElement('p');
    el.appendChild(inner);
    document.body.appendChild(el);
    return el;
}

afterEach(() => {
    vi.useRealTimers();
    document.body.replaceChildren();
});

describe('scroll bars', () => {
    it('a wheel shows the thumb on the view it scrolls alone, and clears it a moment after the last', () => {
        vi.useFakeTimers();
        const el = scroller();
        el.firstElementChild!.dispatchEvent(new WheelEvent('wheel', { deltaY: 40, bubbles: true, composed: true }));
        expect(el.style.getPropertyValue('scrollbar-color')).toBe(THUMB);
        expect(document.documentElement.getAttribute('style') ?? '').not.toContain('scroll');
        vi.advanceTimersByTime(LINGER_MS - 100);
        el.firstElementChild!.dispatchEvent(new WheelEvent('wheel', { deltaY: 40, bubbles: true, composed: true }));
        vi.advanceTimersByTime(LINGER_MS - 100);
        expect(el.style.getPropertyValue('scrollbar-color')).toBe(THUMB);
        vi.advanceTimersByTime(200);
        expect(el.style.getPropertyValue('scrollbar-color')).toBe('');
    });

    it('nothing that does not scroll gets a thumb, and a key that does not scroll shows none', () => {
        vi.useFakeTimers();
        const el = scroller();
        const flat = document.createElement('div');
        document.body.appendChild(flat);
        flat.dispatchEvent(new WheelEvent('wheel', { deltaY: 40, bubbles: true, composed: true }));
        expect(flat.style.getPropertyValue('scrollbar-color')).toBe('');
        el.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', bubbles: true, composed: true }));
        expect(el.style.getPropertyValue('scrollbar-color')).toBe('');
        el.dispatchEvent(new KeyboardEvent('keydown', { key: 'PageDown', bubbles: true, composed: true }));
        expect(el.style.getPropertyValue('scrollbar-color')).toBe(THUMB);
    });
});
