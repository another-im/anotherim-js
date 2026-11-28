// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SEND_OFFLINE } from '../src/state/preferences.js';
import { Store } from '../src/state/store.js';
import { REACTION_EXTRAS } from '../src/state/emoji-recents.js';
import { QUICK_REACTIONS, reactionBar } from '../src/views/chat-actions.js';
import { AimOverlays, quickEdges, quickWheel } from '../src/views/overlays.js';
import type { MenuHead } from '../src/state/ui.js';
import type { Message } from '../src/protocol/model.js';
import { fakeBackend } from './fake-transport.js';
import { overlaysFor } from './views2-cov-helpers.js';

/*
 * The message menu's order (the owner, 2026-11-28): the reaction strip on
 * top, the items, and the views line last, under the destructive Delete,
 * a separator over it. The strip a window of five emoji scrolling sideways
 * (a swipe, a trackpad, the plain wheel), the "+" pinned outside it.
 */

const ACC = 'ann@another.im';
const PAVEL = 'pavel@another.im';
const EXTRA = ['\u{1F525}', '\u{1F389}', '\u{1F914}', '\u{1F440}', '\u{1F680}'];

afterEach(() => {
    document.body.replaceChildren();
    vi.restoreAllMocks();
});

async function rigged(extras?: string[]) {
    const { backend } = await fakeBackend();
    const store = new Store(backend);
    store.settings.set(SEND_OFFLINE, '1');
    vi.spyOn(store.settings, 'load').mockResolvedValue();
    if (extras) store.settings.set(REACTION_EXTRAS, JSON.stringify(extras));
    return store;
}

const m = { id: 'm1', timestamp: 1, reactions: {} } as unknown as Message;

const head: MenuHead = { label: '1 view', aria: 'Read by 1 person', faces: [], run: () => undefined };

const items = [
    { label: 'Reply', icon: 'reply' as const, run: () => undefined },
    { label: 'Copy text', icon: 'contentCopy' as const, run: () => undefined },
    { label: 'View XML', icon: 'code' as const, separator: true, run: () => undefined },
    { label: 'Delete locally', icon: 'trash' as const, danger: true, separator: true, run: () => undefined },
];

/** A strip with a scroll of its own: happy-dom lays nothing out. */
function sized(strip: HTMLElement, scrollWidth: number, clientWidth: number) {
    Object.defineProperty(strip, 'scrollWidth', { configurable: true, get: () => scrollWidth });
    Object.defineProperty(strip, 'clientWidth', { configurable: true, get: () => clientWidth });
}

function wheel(strip: HTMLElement, init: WheelEventInit): WheelEvent {
    const e = new WheelEvent('wheel', { cancelable: true, bubbles: true, ...init });
    Object.defineProperty(e, 'currentTarget', { value: strip });
    // happy-dom's WheelEvent leaves the modifier keys of its init out.
    Object.defineProperty(e, 'shiftKey', { value: !!init.shiftKey });
    quickWheel(e);
    return e;
}

describe('the message menu order', () => {
    it('strip first, the items, then a separator and the views line last, after Delete', async () => {
        const store = await rigged(EXTRA);
        const overlays = await overlaysFor(store);
        store.ui.menu({ x: 10, y: 20, quick: reactionBar(store, ACC, PAVEL, m), head, items });
        await overlays.updateComplete;
        const menu = overlays.shadowRoot!.querySelector('.menu')!;
        const kids = [...menu.children];
        expect(kids[0]!.classList.contains('quick')).toBe(true);
        const views = menu.querySelector('button.views')!;
        expect(kids.at(-1)).toBe(views);
        expect(kids.at(-2)!.classList.contains('sep')).toBe(true);
        const del = kids.at(-3)!;
        expect(del.classList.contains('danger')).toBe(true);
        expect(del.textContent).toContain('Delete locally');
        // Not counted among the items (a click on an item finds its spec by index).
        expect(menu.querySelectorAll('button.item')).toHaveLength(items.length);
    });
});

describe('the reaction strip', () => {
    it('holds more than five, the "+" outside its scroll, a window of five drawn', async () => {
        const store = await rigged(EXTRA);
        const overlays = await overlaysFor(store);
        store.ui.menu({ x: 10, y: 20, quick: reactionBar(store, ACC, PAVEL, m), items });
        await overlays.updateComplete;
        const strip = overlays.shadowRoot!.querySelector<HTMLElement>('.quick-emoji')!;
        expect(strip.querySelectorAll('button')).toHaveLength(QUICK_REACTIONS.length + EXTRA.length);
        const more = overlays.shadowRoot!.querySelector('.quick > button.more')!;
        expect(more).not.toBeNull();
        expect(strip.contains(more)).toBe(false);
        expect(more.previousElementSibling).toBe(strip);
        const sheet = (AimOverlays.styles as Array<{ cssText: string }>).map((s) => s.cssText).join('\n');
        const rule = /\.quick-emoji \{[^}]*\}/.exec(sheet)![0];
        expect(rule).toContain('width: calc(5 * var(--quick-size) + 4 * 2px)');
        expect(rule).toContain('overflow-x: auto');
        expect(rule).toContain('scrollbar-width: none');
    });

    it('turns the plain wheel sideways while there is more that way, and leaves it otherwise', () => {
        const strip = document.createElement('div');
        sized(strip, 400, 168);
        let e = wheel(strip, { deltaY: 50 });
        expect(e.defaultPrevented).toBe(true);
        expect(strip.scrollLeft).toBe(50);
        e = wheel(strip, { deltaY: 3, deltaMode: 1 });
        expect(strip.scrollLeft).toBe(98);
        // Shift's or a trackpad's sideways scroll is the engine's own.
        e = wheel(strip, { deltaY: 40, shiftKey: true });
        expect(e.defaultPrevented).toBe(false);
        e = wheel(strip, { deltaX: 40, deltaY: 5 });
        expect(e.defaultPrevented).toBe(false);
        // At the start, scrolling back goes on to the page.
        strip.scrollLeft = 0;
        e = wheel(strip, { deltaY: -50 });
        expect(e.defaultPrevented).toBe(false);
        // A strip that fits takes no wheel.
        const short = document.createElement('div');
        sized(short, 168, 168);
        expect(wheel(short, { deltaY: 50 }).defaultPrevented).toBe(false);
    });

    it('fades an edge with more emoji past it', () => {
        const strip = document.createElement('div');
        document.body.appendChild(strip);
        sized(strip, 400, 168);
        quickEdges(strip);
        expect([strip.classList.contains('more-start'), strip.classList.contains('more-end')]).toEqual([false, true]);
        strip.scrollLeft = 100;
        quickEdges(strip);
        expect([strip.classList.contains('more-start'), strip.classList.contains('more-end')]).toEqual([true, true]);
        strip.scrollLeft = 232;
        quickEdges(strip);
        expect([strip.classList.contains('more-start'), strip.classList.contains('more-end')]).toEqual([true, false]);
    });

    it('Left and Right walk the strip and the "+", round the ends', async () => {
        const store = await rigged(EXTRA);
        const overlays = await overlaysFor(store);
        store.ui.menu({ x: 10, y: 20, quick: reactionBar(store, ACC, PAVEL, m), items });
        await overlays.updateComplete;
        const root = overlays.shadowRoot!;
        const row = [...root.querySelectorAll<HTMLButtonElement>('.quick button')];
        const key = (k: string) => (root.activeElement as HTMLElement).dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, composed: true }));
        row[0]!.focus();
        key('ArrowRight');
        expect(root.activeElement).toBe(row[1]);
        for (let i = 1; i < row.length - 1; i++) key('ArrowRight');
        expect(root.activeElement).toBe(row.at(-1));
        key('ArrowRight');
        expect(root.activeElement).toBe(row[0]);
        key('ArrowLeft');
        expect(root.activeElement).toBe(row.at(-1));
        // Down walks every button in order, as before.
        row[0]!.focus();
        key('ArrowDown');
        expect(root.activeElement).toBe(row[1]);
    });
});
