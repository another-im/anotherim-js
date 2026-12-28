// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { hideBars, holdLayer } from '../src/views/modal-layer.js';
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

describe('scroll bars behind a layer (issue #327)', () => {
    const LINUX = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15';
    const WINDOWS = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36 Edg/140.0.0.0';
    const as = (agent: string) => vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(agent);
    const bars = (el: HTMLElement) => el.style.getPropertyValue('--scrollbars');

    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('WebKitGTK has none in what lies behind a layer while it is up, and has them in the layer', () => {
        as(LINUX);
        const chat = scroller();
        const layer = scroller();
        const release = holdLayer(layer);
        expect([chat.inert, bars(chat), bars(layer)]).toEqual([true, 'none', '']);
        release();
        expect([chat.inert, bars(chat)]).toEqual([false, '']);
    });

    it('an engine whose bars take room of the view keeps them, so nothing is laid out anew', () => {
        as(WINDOWS);
        const chat = scroller();
        const release = holdLayer(scroller());
        expect([chat.inert, bars(chat)]).toEqual([true, '']);
        release();
        hideBars(chat, true);
        expect(bars(chat)).toBe('');
    });
});
