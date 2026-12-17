// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import type { ChatEntry } from '../src/protocol/model.js';
import type { AimChatList } from '../src/views/chat-list.js';
import '../src/views/chat-list.js';
import { OVERSCAN, RowWindow, STEP, WINDOW_FROM } from '../src/views/row-window.js';

/*
 * A long list drawn by the rows near the view (views/row-window.ts, the
 * user, 2026-11-02: "please all the attention on optimization and speed"):
 * a short one whole, as ever; a long one by its window, the rest standing
 * as padding at their heights; the run following the scroller, and a row
 * above the view found taller than taken moving the scroller by the
 * difference so what is in view stays put.
 */

const keyOf = (n: number) => `r${n}`;
const range = (n: number) => Array.from({ length: n }, (_, i) => i);

/** A scroller over a list whose children are fixed-height rows, as far as RowWindow reads them. */
function fakeView(heights: number[], viewHeight = 520) {
    const scroller = { scrollTop: 0, clientHeight: viewHeight, getBoundingClientRect: () => ({ top: 0 }) } as unknown as HTMLElement;
    let drawn: number[] = [];
    const list = {
        getBoundingClientRect: () => ({ top: -(scroller as unknown as { scrollTop: number }).scrollTop }),
        get children() {
            return drawn.map((i) => ({ offsetHeight: heights[i] }));
        },
    } as unknown as HTMLElement;
    return { scroller, list, draw: (rows: number[]) => (drawn = rows) };
}

describe('RowWindow', () => {
    it('draws a list shorter than WINDOW_FROM whole', () => {
        const w = new RowWindow();
        const s = w.slice(range(WINDOW_FROM - 1), (i) => keyOf(i));
        expect(s.windowed).toBe(false);
        expect(s.rows).toHaveLength(WINDOW_FROM - 1);
        expect(s.before + s.after).toBe(0);
    });

    it('draws a long one by the rows in view and OVERSCAN past, the rest as padding at the guessed height', () => {
        const w = new RowWindow();
        const v = fakeView([], 520);
        w.slice(range(2000), keyOf);
        w.viewChanged(v.scroller, v.list);
        const s = w.slice(range(2000), keyOf);
        expect(s.windowed).toBe(true);
        expect(s.first).toBe(0);
        // 10 rows of 52 px in view, OVERSCAN more, rounded up to STEP.
        expect(s.rows).toHaveLength(Math.ceil((10 + OVERSCAN) / STEP) * STEP);
        expect(s.before).toBe(0);
        expect(s.after).toBe((2000 - s.rows.length) * 52);
    });

    it('follows the scroller in STEP rows, and keeps the whole height', () => {
        const w = new RowWindow();
        const v = fakeView([], 520);
        w.slice(range(2000), keyOf);
        (v.scroller as unknown as { scrollTop: number }).scrollTop = 52 * 1000;
        expect(w.viewChanged(v.scroller, v.list)).toBe(true);
        const s = w.slice(range(2000), keyOf);
        expect(s.first % STEP).toBe(0);
        expect(s.first).toBeLessThanOrEqual(1000 - OVERSCAN);
        expect(s.first + s.rows.length).toBeGreaterThanOrEqual(1010 + OVERSCAN);
        expect(s.before + s.after + s.rows.length * 52).toBe(2000 * 52);
        // A few pixels more: the same run, nothing to draw again.
        (v.scroller as unknown as { scrollTop: number }).scrollTop += 10;
        expect(w.viewChanged(v.scroller, v.list)).toBe(false);
    });

    it('keeps what is in view still when a row drawn above it is taller than taken, and learns the common height', () => {
        const heights = range(2000).map((i) => (i === 990 ? 100 : 60));
        const w = new RowWindow();
        const v = fakeView(heights, 520);
        w.slice(range(2000), keyOf);
        (v.scroller as unknown as { scrollTop: number }).scrollTop = 52 * 1000;
        w.viewChanged(v.scroller, v.list);
        const s = w.slice(range(2000), keyOf);
        v.draw(range(s.rows.length).map((i) => s.first + i));
        const top = (v.scroller as unknown as { scrollTop: number }).scrollTop;
        // The guess moves to 60 px: the padding is drawn again.
        expect(w.measure(v.scroller, v.list)).toBe(true);
        const above = heights.slice(s.first, 1000).reduce((a, h) => a + h - 52, 0);
        expect((v.scroller as unknown as { scrollTop: number }).scrollTop - top).toBe(above);
        // Measured rows keep their own heights; the rest take 60.
        const again = w.slice(range(2000), keyOf);
        const total = again.before + again.after + again.rows.reduce((a, i) => a + heights[i]!, 0);
        expect(total).toBe(s.first * 60 + heights.slice(s.first, s.first + s.rows.length).reduce((a, h) => a + h, 0) + (2000 - s.first - s.rows.length) * 60);
    });

    it('settles after a draw: the guess never takes turns between two runs (the list drawn again every frame)', () => {
        // chat-list.ts's loop: draw the slice; measure it, and draw again
        // while the guess changes; else draw again while the run must move.
        // Lists of mixed row heights (two-line rows, an unfolded space's
        // children) scrolled into the middle: with the guess from the drawn
        // rows alone, a run whose commonest height was 64 moved the padding
        // to a run whose commonest was 52 and back, for ever.
        let seed = 0;
        const rnd = () => {
            seed = (seed * 1103515245 + 12345) & 0x7fffffff;
            return seed / 0x7fffffff;
        };
        const stuck: number[] = [];
        for (let k = 1; k <= 300; k++) {
            seed = k;
            const n = 200 + Math.floor(rnd() * 800);
            const kinds = [52, 64, 72, 88, 120].slice(0, 2 + Math.floor(rnd() * 4));
            const block = 1 + Math.floor(rnd() * 40);
            const heights = range(n).map((i) => kinds[Math.floor(i / block + rnd() * 1.5) % kinds.length]!);
            const w = new RowWindow();
            const v = fakeView(heights, 400 + Math.floor(rnd() * 600));
            w.slice(range(n), keyOf);
            (v.scroller as unknown as { scrollTop: number }).scrollTop = Math.floor(rnd() * n * 60);
            w.viewChanged(v.scroller, v.list);
            let rounds = 0;
            for (; rounds < 100; rounds++) {
                const s = w.slice(range(n), keyOf);
                v.draw(range(s.rows.length).map((i) => s.first + i));
                if (!w.measure(v.scroller, v.list) && !w.viewChanged(v.scroller, v.list)) break;
            }
            if (rounds === 100) stuck.push(k);
        }
        expect(stuck).toEqual([]);
    });

    it('forgets the heights of rows gone from the list', () => {
        const w = new RowWindow();
        const v = fakeView(range(2000).map(() => 70), 520);
        const s = w.slice(range(2000), keyOf);
        v.draw(range(s.rows.length));
        w.measure(v.scroller, v.list);
        // Only the first 300 are left: the measured ones still count, nothing more is held.
        const t = w.slice(range(300), keyOf);
        expect(t.windowed).toBe(true);
        expect(t.before + t.after + t.rows.length * 70).toBe(300 * 70);
    });
});

describe('the chat list by its window', () => {
    afterEach(() => document.body.replaceChildren());

    const chat = (i: number): ChatEntry => ({
        jid: `c${String(i).padStart(4, '0')}@x`,
        name: `Chat ${i}`,
        groupchat: false,
        autojoin: false,
        last_activity: 10_000 - i,
        unread: 0,
        unread_mentions: 0,
        approved: true,
        groups: [],
    });

    async function list(n: number) {
        const el = document.createElement('aim-chat-list') as AimChatList;
        el.acc = 'ann@x';
        el.chats = range(n).map(chat);
        document.body.append(el);
        await el.updateComplete;
        return el.shadowRoot!;
    }

    it('draws every row of a list shorter than WINDOW_FROM, with no padding and no set sizes', async () => {
        const root = await list(WINDOW_FROM - 1);
        expect(root.querySelectorAll('li[data-jid]')).toHaveLength(WINDOW_FROM - 1);
        expect(root.querySelector('ul')!.getAttribute('style')).toBeNull();
        expect(root.querySelector('li')!.hasAttribute('aria-setsize')).toBe(false);
    });

    it('draws a long one by its first rows, the rest as padding, each row saying its place in the whole', async () => {
        const root = await list(2000);
        const rows = [...root.querySelectorAll('li[data-jid]')];
        expect(rows.length).toBeGreaterThan(0);
        expect(rows.length).toBeLessThan(200);
        expect(rows[0]!.getAttribute('data-jid')).toBe('c0000@x');
        expect(rows[0]!.getAttribute('aria-posinset')).toBe('1');
        expect(rows[0]!.getAttribute('aria-setsize')).toBe('2000');
        expect(root.querySelector('ul')!.getAttribute('style')).toContain(`padding-bottom:${(2000 - rows.length) * 52}px`);
    });
});
