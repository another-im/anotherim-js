// @vitest-environment happy-dom
import { LitElement, html } from 'lit';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TileWords } from '../src/views/profile-head.js';

/*
 * The words of the account and contact pages' tiles, sized to fit. happy-dom
 * lays nothing out and answers 0 for every width, so nothing here ever "did
 * not fit" and the loop that sizes them ran in no test; the widths are given.
 */
class TilesHost extends LitElement {
    words = new TileWords(this);
    override render() {
        return html`<div class="tiles"><div class="tile"><span class="word">Encryption</span></div><div class="tile"><span class="word">Mute</span></div></div>`;
    }
}
customElements.define('test-tiles-host', TilesHost);

/** Words `perPx` wide for each px of their size, in boxes of `box`; `drawn` the size the page gives them. How often a width was read. */
async function fitted(drawn: number, box: number, perPx = 6) {
    let reads = 0;
    const size = (el: Element) => parseFloat((el as HTMLElement).style.fontSize) || drawn;
    vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockImplementation(function (this: HTMLElement) {
        // A page that would lay itself out for ever is stopped, not waited for.
        if (++reads > 5000) throw new Error('laid out without end');
        return this.textContent === 'Mute' ? size(this) : size(this) * perPx;
    });
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(box);
    vi.spyOn(window, 'getComputedStyle').mockImplementation((el) => ({ fontSize: `${size(el)}px` }) as CSSStyleDeclaration);
    const el = document.createElement('test-tiles-host') as TilesHost;
    document.body.append(el);
    await el.updateComplete;
    const words = [...el.renderRoot.querySelectorAll<HTMLElement>('.word')];
    return { reads, sizes: words.map((w) => w.style.fontSize), wrapped: words.map((w) => w.classList.contains('wrap')) };
}

afterEach(() => {
    vi.restoreAllMocks();
    document.body.replaceChildren();
});

describe('the tiles’ words', () => {
    it('stay as drawn where they fit', async () => {
        expect(await fitted(12, 100)).toMatchObject({ sizes: ['', ''], wrapped: [false, false] });
    });

    it('are one size, the largest that fits to half a pixel', async () => {
        const { sizes, wrapped } = await fitted(12, 59);
        expect(sizes[0]).toBe(sizes[1]);
        expect(parseFloat(sizes[0]!)).toBeGreaterThan(59 / 6 - 1);
        expect(parseFloat(sizes[0]!) * 6).toBeLessThanOrEqual(59.5);
        expect(wrapped).toEqual([false, false]);
    });

    it('go no smaller than 8px: one that still does not fit takes two lines', async () => {
        expect(await fitted(12, 20)).toMatchObject({ sizes: ['8px', '8px'], wrapped: [true, false] });
    });

    it('are sized in a few looks from any size, on a screen with no numbers of its own too', async () => {
        // Seen live, 2026-12-25: devicePixelRatio -0.01, every font 9000000px, and the page stood still.
        const { reads, sizes } = await fitted(9_000_000, 59);
        expect(reads).toBeLessThan(100);
        expect(parseFloat(sizes[0]!)).toBeGreaterThan(8);
        expect((await fitted(72, 59)).reads).toBeLessThan(60);
    });
});
