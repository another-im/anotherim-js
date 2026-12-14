// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import '../src/views/composer.js';
import { AimComposer, COMPOSER_MAX_LINES, composerCap } from '../src/views/composer.js';

/*
 * A long message in the composer grew past the composer's own box and was
 * drawn over the feed (the user's phone, 0.8.x, 2026-11-17): the words'
 * place was capped by `max-height: 40vh` while the strip, a contained
 * layout boundary, was held at the height #fit() measured. The keyboard
 * going down gave the page its height back, 40vh grew, the place grew past
 * the strip (bottom-aligned, so upward) and nothing measured again. Now
 * the cap is #fit()'s own, in pixels, the same for the strip and the
 * place, and it is measured again whenever the visible page changes.
 */

async function composer(): Promise<AimComposer> {
    const el = document.createElement('aim-composer') as AimComposer;
    document.body.appendChild(el);
    await el.updateComplete;
    return el;
}

const area = (c: AimComposer) => c.shadowRoot!.querySelector('textarea')!;

function type(c: AimComposer, text: string) {
    const a = area(c);
    a.value = text;
    a.setSelectionRange(text.length, text.length);
    a.dispatchEvent(new Event('input', { bubbles: true }));
}

/** happy-dom lays nothing out: 20px a line, 20px of padding, a 2px border, the field as tall as its place. */
function lay(a: HTMLTextAreaElement) {
    const content = () => 20 * Math.max(1, a.value.split('\n').length) + 20;
    const box = () => parseFloat(a.parentElement!.style.height) || 42;
    Object.defineProperty(a, 'scrollHeight', { configurable: true, get: () => Math.max(content(), box() - 2) });
    Object.defineProperty(a, 'clientHeight', { configurable: true, get: () => box() - 2 });
    Object.defineProperty(a, 'offsetHeight', { configurable: true, get: () => box() });
}

const lines = (n: number) => Array.from({ length: n }, (_, i) => `line ${i + 1}`).join('\n');
const frame = () => new Promise((r) => requestAnimationFrame(() => r(undefined)));

let height = 900;
function viewport(h: number) {
    height = h;
    Object.defineProperty(window, 'innerHeight', { configurable: true, get: () => height });
    const vv = window.visualViewport;
    if (vv) Object.defineProperty(vv, 'height', { configurable: true, get: () => height });
}

afterEach(() => {
    document.body.innerHTML = '';
    viewport(900);
});

describe('composerCap', () => {
    it('is eight lines where the page has room for them', () => {
        expect(COMPOSER_MAX_LINES).toBe(8);
        expect(composerCap(20, 22, 900)).toBe(8 * 20 + 22);
    });

    it('is 40 % of the visible page where that is less (the keyboard up)', () => {
        expect(composerCap(20, 22, 380)).toBe(152);
    });

    it('follows a larger line (a large font scale)', () => {
        expect(composerCap(28, 22, 2000)).toBe(8 * 28 + 22);
    });

    it('is never less than one line', () => {
        expect(composerCap(20, 22, 50)).toBe(42);
        expect(composerCap(20, 22, 0)).toBe(8 * 20 + 22);
    });
});

describe('a long message in the composer', () => {
    it('holds the place and the strip to the cap, the same height, and scrolls in the field', async () => {
        viewport(900);
        const c = await composer();
        const a = area(c);
        lay(a);
        type(c, lines(30));
        const place = a.parentElement!;
        const strip = place.parentElement!;
        expect(place.style.height).toBe('182px');
        expect(strip.style.height).toBe('182px');
        expect(a.classList.contains('scrolls')).toBe(true);
        // The caret at the end is kept in view.
        expect(a.scrollTop).toBeGreaterThanOrEqual(a.scrollHeight - a.clientHeight);
        type(c, lines(3));
        expect(place.style.height).toBe('82px');
        expect(a.classList.contains('scrolls')).toBe(false);
    });

    it('measures again when the keyboard comes and goes, never taller than the strip', async () => {
        viewport(900);
        const c = await composer();
        const a = area(c);
        lay(a);
        type(c, lines(30));
        const place = a.parentElement!;
        const strip = place.parentElement!;
        // The keyboard up: the page shrinks to 380px.
        viewport(380);
        window.dispatchEvent(new Event('resize'));
        await frame();
        expect(strip.style.height).toBe('152px');
        expect(place.style.height).toBe('152px');
        // And down again.
        viewport(900);
        window.dispatchEvent(new Event('resize'));
        await frame();
        expect(strip.style.height).toBe('182px');
        expect(place.style.height).toBe('182px');
    });

    it('lets go of the page when it leaves', async () => {
        const c = await composer();
        const a = area(c);
        lay(a);
        type(c, lines(30));
        c.remove();
        viewport(380);
        window.dispatchEvent(new Event('resize'));
        await frame();
        expect(a.parentElement!.style.height).not.toBe('152px');
    });
});

/*
 * The box stood a line taller than its words (#242, 0.10.0-rc4): the words
 * went in while Fira Sans' Cyrillic subset was still loading, were measured
 * in the system's wider face, and nothing measured again once Fira came in.
 * Nor when Prefer system fonts swapped the face under the words.
 */
describe('the composer measures again when the face changes', () => {
    afterEach(() => {
        delete (document as { fonts?: unknown }).fonts;
        delete document.documentElement.dataset.font;
    });

    it('once a face still loading when it measured has come in', async () => {
        viewport(900);
        let arrive = () => {};
        const ready = new Promise<void>((r) => (arrive = r));
        const fonts = { status: 'loading', ready };
        Object.defineProperty(document, 'fonts', { configurable: true, value: fonts });
        const c = await composer();
        const a = area(c);
        let wide = true;
        lay(a);
        const content = () => 20 * (wide ? 3 : 2) + 20;
        Object.defineProperty(a, 'scrollHeight', { configurable: true, get: () => Math.max(content(), (parseFloat(a.parentElement!.style.height) || 42) - 2) });
        type(c, 'words that wrap');
        expect(a.parentElement!.style.height).toBe('82px');
        // Fira in: the words take a line less.
        wide = false;
        fonts.status = 'loaded';
        arrive();
        await ready;
        await frame();
        expect(a.parentElement!.style.height).toBe('62px');
    });

    it('when Prefer system fonts swaps the face', async () => {
        viewport(900);
        const c = await composer();
        const a = area(c);
        let lines = 3;
        lay(a);
        Object.defineProperty(a, 'scrollHeight', { configurable: true, get: () => Math.max(20 * lines + 20, (parseFloat(a.parentElement!.style.height) || 42) - 2) });
        type(c, 'words that wrap');
        expect(a.parentElement!.style.height).toBe('82px');
        lines = 2;
        document.documentElement.dataset.font = 'system';
        await new Promise((r) => setTimeout(r, 0));
        await frame();
        expect(a.parentElement!.style.height).toBe('62px');
    });
});
