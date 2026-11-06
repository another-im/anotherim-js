// @vitest-environment happy-dom
import { keyOf } from '../src/protocol/message-key.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Message } from '../src/protocol/model.js';
import { Selection } from '../src/state/selection.js';
import type { Store } from '../src/state/store.js';
import { DragSelect, EDGE_TICK_MS, pressIsOwn } from '../src/views/drag-select.js';

/*
 * The sweep's edges (views/drag-select.ts): a press on nothing that is a
 * row's, the engine's text selection while rows are swept, a cancelled
 * pointer, and the edge band when the feed goes away mid-sweep.
 */

const ROW = 50;
const VIEW = 400;

function msg(ts: number): Message {
    return {
        timestamp: ts,
        is_outgoing: false,
        edited: false,
        edited_ts: 0,
        retracted: false,
        reply_to_ts: 0,
        reactions: {},
        content: { type: 'text', body: `m${ts}` },
    };
}

const fakeStore = () => ({ state: { openChat: '' }, subscribe: () => () => {} }) as unknown as Store;

/** 20 fixed 50px rows in a 400px feed; `scroller` can be taken away as a view leaving would. */
function feed() {
    const messages = Array.from({ length: 20 }, (_, i) => msg(i + 1));
    const el = document.createElement('div');
    let top = 0;
    Object.defineProperty(el, 'scrollTop', {
        get: () => top,
        set: (v: number) => (top = Math.max(0, Math.min(v, messages.length * ROW - VIEW))),
        configurable: true,
    });
    el.getBoundingClientRect = () => ({ top: 0, bottom: VIEW, height: VIEW, left: 0, right: 300, width: 300 }) as DOMRect;
    messages.forEach((m, i) => {
        const row = document.createElement('aim-message-row');
        row.dataset.ts = String(m.timestamp);
        row.dataset.key = keyOf(m);
        row.getBoundingClientRect = () => ({ top: i * ROW - top, bottom: (i + 1) * ROW - top, height: ROW }) as DOMRect;
        const body = document.createElement('span');
        body.textContent = m.content?.body ?? '';
        row.append(body);
        el.append(row);
    });
    document.body.append(el);
    const sel = new Selection(fakeStore());
    let scroller: HTMLElement | null = el;
    const ds = new DragSelect({
        get scroller() {
            return scroller;
        },
        messages,
        selection: sel,
        openMenu: () => {},
        sweeping: () => {},
    });
    el.addEventListener('pointerdown', ds.down);
    el.addEventListener('click', ds.click, { capture: true });
    el.addEventListener('selectstart', ds.selectstart);
    const body = (ts: number) => el.querySelector(`[data-ts="${ts}"] span`)!;
    return {
        el,
        sel,
        ds,
        body,
        get top() {
            return top;
        },
        dropScroller: () => (scroller = null),
    };
}

function pointer(target: EventTarget, type: string, y: number, pointerId = 1) {
    const e = new PointerEvent(type, {
        pointerType: 'mouse',
        pointerId,
        button: 0,
        clientX: 100,
        clientY: y,
        bubbles: true,
        composed: true,
        cancelable: true,
    });
    target.dispatchEvent(e);
    return e;
}

const yOf = (i: number) => i * ROW + ROW / 2;
const selectstart = (el: Element) => {
    const e = new Event('selectstart', { bubbles: true, cancelable: true });
    el.dispatchEvent(e);
    return e.defaultPrevented;
};
const click = (el: Element) => {
    const e = new MouseEvent('click', { bubbles: true, composed: true, cancelable: true });
    el.dispatchEvent(e);
    return e.defaultPrevented;
};

afterEach(() => {
    document.body.replaceChildren();
    vi.useRealTimers();
});

describe('the sweep, at its edges', () => {
    it('finds nothing of its own in a press outside any row or control', () => {
        expect(pressIsOwn([document.createElement('span'), document.createElement('div'), document, window])).toBe(false);
    });

    it('lets the engine select text in one bubble, and stops it once rows are swept', () => {
        const f = feed();
        pointer(f.body(2), 'pointerdown', yOf(1));
        expect(selectstart(f.body(2))).toBe(false);
        pointer(window, 'pointermove', yOf(3));
        expect(f.ds.sweepingRows).toBe(true);
        expect(selectstart(f.body(4))).toBe(true);
        f.ds.cancel();
        expect(selectstart(f.body(4))).toBe(false);
    });

    it('ends on its own pointer cancelled, keeps the run, and swallows the click after; another pointer is ignored', () => {
        const f = feed();
        pointer(f.body(2), 'pointerdown', yOf(1));
        pointer(window, 'pointermove', yOf(3));
        pointer(window, 'pointercancel', yOf(3), 9);
        expect(f.ds.active).toBe(true);
        pointer(window, 'pointercancel', yOf(3));
        expect(f.ds.active).toBe(false);
        expect(f.sel.rows.map((m) => m.timestamp)).toEqual([2, 3, 4]);
        expect(click(f.body(4))).toBe(true);
        expect(click(f.body(4))).toBe(false);
    });

    it('stops the edge band when the feed is gone between ticks', () => {
        vi.useFakeTimers();
        const f = feed();
        pointer(f.body(2), 'pointerdown', yOf(1));
        pointer(window, 'pointermove', yOf(3));
        // Deep in the bottom band: the feed scrolls each tick.
        pointer(window, 'pointermove', VIEW - 2);
        expect(f.ds.edgeSpeed).toBeGreaterThan(0);
        vi.advanceTimersByTime(EDGE_TICK_MS);
        const scrolled = f.top;
        expect(scrolled).toBeGreaterThan(0);
        f.dropScroller();
        vi.advanceTimersByTime(EDGE_TICK_MS);
        expect(f.ds.edgeSpeed).toBe(0);
        vi.advanceTimersByTime(EDGE_TICK_MS * 5);
        expect(f.top).toBe(scrolled);
        expect(vi.getTimerCount()).toBeLessThanOrEqual(1); // only the click swallow's, if any
    });
});
