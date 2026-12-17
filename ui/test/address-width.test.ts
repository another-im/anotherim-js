// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import { render } from 'lit';
import { addressTag, fitAddress } from '../src/views/address-tag.js';

/*
 * RVL-7: the address's floor was counted in characters (`ch`), so wide
 * glyphs (CJK, emoji, w and m) drew wider than it and the kept domain end
 * was clipped at its END ("…wmmwwmm." for wwmmwwmm.mw). The floor is now
 * measured by rendered width as well (`--addr-px`, the larger one wins).
 */

/** How wide a glyph is drawn, in px: a CJK or an emoji character twice a Latin one, w and m wider. */
function glyph(c: string): number {
    if (/[　-鿿가-힯]/u.test(c) || /\p{Extended_Pictographic}/u.test(c)) return 16;
    if (c === 'w' || c === 'm') return 12;
    return 7;
}
const width = (s: string) => [...s].reduce((n, c) => n + glyph(c), 0);

/** The address drawn and fitted in a box wide enough; its measured floor in px (NaN for none) and its parts. */
function fit(address: string) {
    const box = document.createElement('div');
    document.body.append(box);
    render(addressTag(address), box);
    const a = box.querySelector<HTMLElement>('.addr')!;
    const create = document.createRange.bind(document);
    const spy = vi.spyOn(document, 'createRange').mockImplementation(() => {
        const r = create();
        let node: Node | null = null;
        let from = 0;
        let to = 0;
        r.setStart = (n: Node, o: number) => void ((node = n), (from = o));
        r.setEnd = (_n: Node, o: number) => void (to = o);
        r.getBoundingClientRect = () => ({ width: width((node as Text | null)?.data.slice(from, to) ?? '') }) as DOMRect;
        return r;
    });
    try {
        fitAddress(a);
    } finally {
        spy.mockRestore();
    }
    const px = parseFloat(a.style.getPropertyValue('--addr-px'));
    const tail = a.querySelector('.addr-tail')?.textContent ?? '';
    box.remove();
    return { px, tail };
}

describe("an address's floor, by rendered width (RVL-7)", () => {
    it('holds the whole domain end of wide Latin letters, not their count in ch', () => {
        const { px, tail } = fit('office.support@another.im.wwmmwwmm.mw');
        expect(tail).toBe('wwmmwwmm.mw');
        // The name part's first letters, the "@" and the whole end, at least.
        expect(px).toBeGreaterThanOrEqual(width('office.s') + width('@') + width(tail));
    });

    it('holds a CJK domain end whole', () => {
        const { px, tail } = fit('support.team@支持团队.另一个例子.中国');
        expect(tail.length).toBeGreaterThan(0);
        expect(px).toBeGreaterThanOrEqual(width('@') + width(tail));
    });

    it('holds a short address of wide glyphs whole (too short to cut)', () => {
        const a = '张伟@例子.中国';
        const { px, tail } = fit(a);
        expect(tail).toBe('');
        expect(px).toBeGreaterThanOrEqual(width(a));
    });

    it('holds an emoji-wide Matrix ID end', () => {
        const { px, tail } = fit('@someone.long:😀😀😀😀😀.example');
        expect(px).toBeGreaterThanOrEqual(width(tail));
    });
});
