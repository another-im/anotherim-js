// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { chatlistView, SHOW_SEARCH } from '../src/state/chatlist-view.js';
import { Store } from '../src/state/store.js';
import { tags } from '../src/state/tags.js';
import { workspaces } from '../src/state/workspaces.js';
import { backAtRoot, dismissRootLayer } from '../src/state/shell.js';
import type { AimChatList } from '../src/views/chat-list.js';
import { ListPull, PULL_PX, REVEAL_AT, pullProgress, type PullEnd } from '../src/views/list-pull.js';
import '../src/views/features.js';
import '../src/views/chat-list.js';
import { waitUntil } from './timing.js';
import type { TagFilter } from '../src/protocol/generated/api.js';

/*
 * The user, 2026-11-26: "Android: pulling down at the top of the chat list
 * opens the search bar (as anotherim-swift does on iOS)" and "the
 * workspaces bar: same logic as the search bar but at the bottom: pulling
 * up at the bottom opens the workspaces list with +". On a phone only; the
 * desk keeps Ctrl+F, the glass and the rail.
 */

const ACC = 'ann@another.im';

afterEach(() => {
    document.body.replaceChildren();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

function phone(on = true) {
    vi.stubGlobal('matchMedia', (q: string) => ({ matches: on && q.includes('720'), media: q, addEventListener() {}, removeEventListener() {} }));
}

let clock = 1000;

/** A finger on `el`: down at y0, moved to y1 in steps, then (when the returned function is called) lifted. */
function pull(el: Element, y0: number, y1: number, steps = 8, x = 150) {
    const fire = (type: string, y: number) => {
        const e = new PointerEvent(type, { pointerType: 'touch', pointerId: 3, isPrimary: true, clientX: x, clientY: y, bubbles: true, composed: true });
        clock = Math.max(clock, performance.now()) + 30;
        Object.defineProperty(e, 'timeStamp', { value: clock });
        el.dispatchEvent(e);
    };
    fire('pointerdown', y0);
    for (let i = 1; i <= steps; i++) fire('pointermove', y0 + ((y1 - y0) * i) / steps);
    return () => fire('pointerup', y1);
}

describe('ListPull', () => {
    function host(may: PullEnd[] = ['top', 'end']) {
        const seen: string[] = [];
        const pullHost = {
            may: (end: PullEnd, _at: number) => may.includes(end),
            progress: (end: PullEnd, p: number) => seen.push(`${end} ${p.toFixed(2)}`),
            done: (end: PullEnd, open: boolean) => seen.push(`${end} ${open ? 'open' : 'back'}`),
        };
        return { seen, pullHost };
    }

    function scroller(top: number, height = 1000, client = 400) {
        const el = document.createElement('div');
        Object.defineProperty(el, 'scrollTop', { value: top });
        Object.defineProperty(el, 'scrollHeight', { value: height });
        Object.defineProperty(el, 'clientHeight', { value: client });
        return el;
    }

    function drive(p: ListPull, el: HTMLElement, y0: number, y1: number, x1 = 150) {
        el.addEventListener('pointerdown', p.pointerdown);
        el.addEventListener('pointermove', p.pointermove);
        el.addEventListener('pointerup', p.pointerup);
        const fire = (type: string, x: number, y: number) =>
            el.dispatchEvent(new PointerEvent(type, { pointerType: 'touch', pointerId: 1, isPrimary: true, clientX: x, clientY: y }));
        fire('pointerdown', 150, y0);
        for (let i = 1; i <= 6; i++) fire('pointermove', 150 + ((x1 - 150) * i) / 6, y0 + ((y1 - y0) * i) / 6);
        fire('pointerup', x1, y1);
    }

    it('follows the finger, a short pull (72 px, kept past some 63) the whole bar', () => {
        expect(PULL_PX).toBe(72);
        expect(pullProgress(PULL_PX / 2)).toBe(0.5);
        expect(pullProgress(PULL_PX * 3)).toBe(1);
        expect(pullProgress(-20)).toBe(0);
        expect(REVEAL_AT).toBe(0.87);
    });

    it('down at the top far enough: the top bar out; short of the threshold: back', () => {
        phone();
        const a = host();
        drive(new ListPull(a.pullHost), scroller(0), 100, 100 + PULL_PX);
        expect(a.seen.at(-1)).toBe('top open');
        const b = host();
        drive(new ListPull(b.pullHost), scroller(0), 100, 100 + PULL_PX * 0.5);
        expect(b.seen.at(-1)).toBe('top back');
    });

    it('up at the end: the end bar; up in the middle of the list or down at the end: nothing', () => {
        phone();
        const a = host();
        drive(new ListPull(a.pullHost), scroller(600), 500, 500 - PULL_PX);
        expect(a.seen.at(-1)).toBe('end open');
        const b = host();
        drive(new ListPull(b.pullHost), scroller(300), 500, 500 - PULL_PX);
        drive(new ListPull(b.pullHost), scroller(600), 300, 300 + PULL_PX);
        expect(b.seen).toEqual([]);
    });

    it('a sideways swipe is no pull, nor is a mouse, a desk, or an end the host refuses', () => {
        phone();
        const a = host();
        drive(new ListPull(a.pullHost), scroller(0), 100, 140, 300);
        expect(a.seen).toEqual([]);
        const mouse = host();
        const p = new ListPull(mouse.pullHost);
        const el = scroller(0);
        el.addEventListener('pointerdown', p.pointerdown);
        el.addEventListener('pointermove', p.pointermove);
        el.dispatchEvent(new PointerEvent('pointerdown', { pointerType: 'mouse', clientX: 0, clientY: 0 }));
        el.dispatchEvent(new PointerEvent('pointermove', { pointerType: 'mouse', clientX: 0, clientY: 200 }));
        expect(mouse.seen).toEqual([]);
        const refused = host(['end']);
        drive(new ListPull(refused.pullHost), scroller(0), 100, 100 + PULL_PX);
        expect(refused.seen).toEqual([]);
        phone(false);
        const desk = host();
        drive(new ListPull(desk.pullHost), scroller(0), 100, 100 + PULL_PX);
        expect(desk.seen).toEqual([]);
    });

    it('a touchmove it takes is cancelled, so the list does not scroll under the pull', () => {
        phone();
        const a = host();
        const p = new ListPull(a.pullHost);
        const el = scroller(0);
        const touch = (y: number) => ({ clientX: 150, clientY: y }) as Touch;
        p.touchstart.handleEvent({ touches: [touch(100)], currentTarget: el } as unknown as TouchEvent);
        const small = { touches: [touch(103)], cancelable: true, preventDefault: vi.fn() };
        p.touchmove.handleEvent(small as unknown as TouchEvent);
        expect(small.preventDefault).not.toHaveBeenCalled();
        const far = { touches: [touch(100 + PULL_PX)], cancelable: true, preventDefault: vi.fn() };
        p.touchmove.handleEvent(far as unknown as TouchEvent);
        expect(far.preventDefault).toHaveBeenCalled();
        p.touchend.handleEvent();
        expect(a.seen.at(-1)).toBe('top open');
    });

    it('a touchcancel past the threshold puts the bar back; only a lift opens it', () => {
        phone();
        const a = host();
        const p = new ListPull(a.pullHost);
        const el = scroller(0);
        const touch = (y: number) => ({ clientX: 150, clientY: y }) as Touch;
        p.touchstart.handleEvent({ touches: [touch(100)], currentTarget: el } as unknown as TouchEvent);
        p.touchmove.handleEvent({ touches: [touch(100 + PULL_PX)], cancelable: true, preventDefault: () => undefined } as unknown as TouchEvent);
        p.touchend.handleEvent(new Event('touchcancel'));
        expect(a.seen.at(-1)).toBe('top back');
        expect(p.pulling).toBe(false);
    });
});

describe('the chat list on a phone', () => {
    async function world(settings: Record<string, string> = {}) {
        const transport = new MockTransport({ autoScript: false, settings });
        const backend = new Backend(transport, { timeoutMs: 4000 });
        await backend.start();
        const store = new Store(backend);
        await store.begin();
        await waitUntil(() => tags(store).loaded && store.state.chats.length > 0);
        const el = document.createElement('aim-chat-list') as AimChatList;
        el.store = store;
        el.acc = ACC;
        el.chats = store.state.chats;
        document.body.appendChild(el);
        await el.updateComplete;
        const root = el.shadowRoot!;
        return { store, el, root, scroll: root.querySelector<HTMLElement>('.scroll')! };
    }

    it('pulled down at the top, the search row grows with the finger and stays out past the threshold, with no caret (no keyboard)', async () => {
        phone();
        const { el, root, scroll } = await world();
        const row = () => root.querySelector<HTMLElement>('.search-row')!;
        expect(row().hidden).toBe(true);
        const lift = pull(scroll, 100, 100 + PULL_PX * 0.5);
        await el.updateComplete;
        expect(row().hidden).toBe(false);
        expect(row().classList.contains('pulling')).toBe(true);
        // In whole pixels; the box in it is drawn whole at every height (no ring for the row to cut).
        expect(row().style.getPropertyValue('--pull-h')).toBe('21px');
        expect(row().classList.contains('ready')).toBe(false);
        lift();
        await el.updateComplete;
        // Short of the threshold: back, settling there from where the finger left it, not at once.
        expect(row().hidden).toBe(false);
        expect(row().classList.contains('pulling')).toBe(true);
        await waitUntil(() => row().hidden);
        // Far enough (short of the whole row), the row says so before the finger lifts.
        const go = pull(scroll, 100, 100 + PULL_PX * 0.92);
        await el.updateComplete;
        expect(row().classList.contains('ready')).toBe(true);
        go();
        // The user, 2026-11-28: the first pull only shows the row; the keyboard waits for a second pull or a tap.
        expect(root.activeElement).toBeNull();
        await el.updateComplete;
        expect(row().hidden).toBe(false);
        // On its way the rest of the way out, then the row that stays.
        expect(row().classList.contains('pulling')).toBe(true);
        await waitUntil(() => !row().classList.contains('pulling'));
        expect(row().hidden).toBe(false);
        expect(row().getAttribute('style') ?? '').toBe('');
        expect(root.activeElement).toBeNull();
    });

    it('a second pull with the row out puts the caret in the field at the lift; a short one does not', async () => {
        phone();
        const { el, root, scroll } = await world();
        const row = () => root.querySelector<HTMLElement>('.search-row')!;
        const input = root.querySelector<HTMLInputElement>('input.search')!;
        pull(scroll, 100, 100 + PULL_PX)();
        await el.updateComplete;
        await waitUntil(() => !row().classList.contains('pulling'));
        expect(root.activeElement).toBeNull();
        // Short of the threshold: nothing; the row stays out, still drawn whole.
        const short = pull(scroll, 100, 100 + PULL_PX * 0.5);
        await el.updateComplete;
        expect(row().classList.contains('pulling')).toBe(false);
        short();
        await el.updateComplete;
        expect(row().hidden).toBe(false);
        expect(root.activeElement).toBeNull();
        // Far enough: the caret in the field at the lift itself (the keyboard comes with it on Android).
        pull(scroll, 100, 100 + PULL_PX)();
        expect(root.activeElement).toBe(input);
        await el.updateComplete;
        expect(row().hidden).toBe(false);
    });

    it('a tap on the pulled-out field takes the caret at once, and a scroll then keeps the row', async () => {
        phone();
        const { el, root, scroll } = await world();
        pull(scroll, 100, 100 + PULL_PX)();
        await el.updateComplete;
        const input = root.querySelector<HTMLInputElement>('input.search')!;
        input.click();
        input.focus();
        expect(root.activeElement).toBe(input);
        scroll.scrollTop = 200;
        scroll.dispatchEvent(new Event('scroll'));
        await el.updateComplete;
        expect(root.querySelector<HTMLElement>('.search-row')!.hidden).toBe(false);
        expect(root.activeElement).toBe(input);
    });

    it('the row a pull brought out survives its own settle, and goes once the list scrolls away, empty and unfocused', async () => {
        phone();
        const { el, root, scroll } = await world();
        const row = () => root.querySelector<HTMLElement>('.search-row')!;
        pull(scroll, 100, 100 + PULL_PX * 0.9)();
        await el.updateComplete;
        expect(row().classList.contains('pulling')).toBe(true);
        // The list under the growing row moves while it settles: not a scroll away.
        scroll.scrollTop = 60;
        scroll.dispatchEvent(new Event('scroll'));
        scroll.scrollTop = 0;
        scroll.dispatchEvent(new Event('scroll'));
        await waitUntil(() => !row().classList.contains('pulling'));
        expect(row().hidden).toBe(false);
        // A scroll at the top (the settle's last word) keeps it too.
        scroll.dispatchEvent(new Event('scroll'));
        await el.updateComplete;
        expect(row().hidden).toBe(false);
        // Scrolled on: away.
        scroll.scrollTop = 200;
        scroll.dispatchEvent(new Event('scroll'));
        await el.updateComplete;
        expect(row().hidden).toBe(true);
    });

    it('a pull past the threshold that the system takes away (touchcancel) puts the search row back', async () => {
        phone();
        const { el, root, scroll } = await world();
        const row = () => root.querySelector<HTMLElement>('.search-row')!;
        pull(scroll, 100, 100 + PULL_PX * 0.95);
        await el.updateComplete;
        expect(row().classList.contains('ready')).toBe(true);
        const cancel = new Event('touchcancel', { bubbles: true }) as Event & { touches: unknown[] };
        Object.defineProperty(cancel, 'touches', { value: [] });
        scroll.dispatchEvent(cancel);
        expect(root.activeElement).not.toBe(root.querySelector('input.search'));
        await waitUntil(() => row().hidden);
    });

    it('with reduced motion the lift puts the row where it goes at once', async () => {
        vi.stubGlobal('matchMedia', (q: string) => ({ matches: q.includes('720') || q.includes('reduce'), media: q, addEventListener() {}, removeEventListener() {} }));
        const { el, root, scroll } = await world();
        const row = () => root.querySelector<HTMLElement>('.search-row')!;
        pull(scroll, 100, 100 + PULL_PX * 0.5)();
        await el.updateComplete;
        expect(row().hidden).toBe(true);
        pull(scroll, 100, 100 + PULL_PX)();
        await el.updateComplete;
        expect(row().hidden).toBe(false);
        expect(row().classList.contains('pulling')).toBe(false);
    });

    it('a new pull while the row settles back takes it from there', async () => {
        phone();
        const { el, root, scroll } = await world();
        const row = () => root.querySelector<HTMLElement>('.search-row')!;
        pull(scroll, 100, 100 + PULL_PX * 0.5)();
        await el.updateComplete;
        expect(row().hidden).toBe(false);
        const lift = pull(scroll, 100, 100 + PULL_PX * 0.25);
        await el.updateComplete;
        expect(row().style.getPropertyValue('--pull-h')).toBe(`${Math.round(42 * 0.25)}px`);
        lift();
        await waitUntil(() => row().hidden);
    });

    it('a finger scrolling the list takes the caret (and the keyboard) away; empty, the pulled row goes', async () => {
        phone();
        const { el, root, scroll } = await world();
        pull(scroll, 100, 100 + PULL_PX)();
        await el.updateComplete;
        await waitUntil(() => !root.querySelector('.search-row.pulling'));
        pull(scroll, 100, 100 + PULL_PX)();
        await el.updateComplete;
        const input = root.querySelector<HTMLInputElement>('input.search')!;
        expect(root.activeElement).toBe(input);
        // A scroll with no finger on the list (the keyboard resizing it) keeps it.
        scroll.dispatchEvent(new Event('scroll'));
        expect(root.activeElement).toBe(input);
        const touch = (type: string, n: number) => {
            const e = new Event(type, { bubbles: true }) as Event & { touches: unknown[] };
            Object.defineProperty(e, 'touches', { value: n ? [{ clientX: 150, clientY: 300 }] : [] });
            scroll.dispatchEvent(e);
        };
        touch('touchstart', 1);
        scroll.dispatchEvent(new Event('scroll'));
        touch('touchend', 0);
        expect(root.activeElement).toBeNull();
        await el.updateComplete;
        expect(root.querySelector<HTMLElement>('.search-row')!.hidden).toBe(true);
    });

    it('the press that stops a flick at the top is no pull', async () => {
        phone();
        const { el, root, scroll } = await world();
        const e = new Event('scroll');
        clock = Math.max(clock, performance.now()) + 30;
        Object.defineProperty(e, 'timeStamp', { value: clock });
        scroll.dispatchEvent(e);
        pull(scroll, 100, 100 + PULL_PX)();
        await el.updateComplete;
        expect(root.querySelector<HTMLElement>('.search-row')!.hidden).toBe(true);
        clock += 400;
        pull(scroll, 100, 100 + PULL_PX)();
        await el.updateComplete;
        expect(root.querySelector<HTMLElement>('.search-row')!.hidden).toBe(false);
    });

    it('with Show search bar on the row is out already: a pull draws nothing, and far enough puts the caret in it', async () => {
        phone();
        const { el, root, scroll } = await world({ [SHOW_SEARCH]: '1' });
        await waitUntil(() => chatlistView(el.store!).searchShown);
        await el.updateComplete;
        const lift = pull(scroll, 100, 100 + PULL_PX * 0.5);
        await el.updateComplete;
        expect(root.querySelector('.search-row.pulling')).toBeNull();
        lift();
        expect(root.activeElement).toBeNull();
        pull(scroll, 100, 100 + PULL_PX)();
        expect(root.activeElement).toBe(root.querySelector('input.search'));
    });

    it('on a desk a pull is nothing: the glass and Ctrl+F bring the row', async () => {
        phone(false);
        const { el, root, scroll } = await world();
        pull(scroll, 100, 100 + PULL_PX)();
        await el.updateComplete;
        expect(root.querySelector<HTMLElement>('.search-row')!.hidden).toBe(true);
    });

    it('pulled up at the end with Default alone, the workspaces bar comes (told to the shell as it grows) and a scroll away puts it back', async () => {
        phone();
        const { store, el, scroll } = await world();
        // Workspaces on (off on a new installation; Settings, Behaviour).
        await workspaces(store).setEnabled(true);
        const ws = workspaces(store);
        expect(ws.tiles.length).toBe(1);
        expect(ws.barShown).toBe(false);
        expect(ws.pullable).toBe(true);
        const told: number[] = [];
        document.body.addEventListener('workspaces-pull', (e) => told.push((e as CustomEvent<{ progress: number }>).detail.progress));
        pull(scroll, 500, 500 - PULL_PX * 0.5)();
        expect(ws.pulled).toBe(false);
        pull(scroll, 500, 500 - PULL_PX)();
        await waitUntil(() => ws.pulled);
        expect(ws.barShown).toBe(true);
        expect(told.some((p) => p > 0 && p < 1)).toBe(true);
        expect(told.at(-1)).toBe(0);
        await el.updateComplete;
        // The list scrolled on: the bar goes.
        await new Promise((r) => requestAnimationFrame(r));
        await new Promise((r) => setTimeout(r, 0));
        Object.defineProperty(scroll, 'scrollTop', { value: 200, configurable: true });
        scroll.dispatchEvent(new Event('scroll'));
        expect(ws.pulled).toBe(false);
    });

    it('no pull up with Workspaces off', async () => {
        phone();
        const off = await world();
        await workspaces(off.store).setEnabled(false);
        expect(workspaces(off.store).pullable).toBe(false);
        pull(off.scroll, 500, 500 - PULL_PX)();
        expect(workspaces(off.store).pulled).toBe(false);
    });

    it('with two workspaces the bar is away too until pulled up (the user, 2026-11-27: "just like search bar, hidden by default"); a step back puts it away', async () => {
        phone();
        const { store, scroll } = await world();
        await tags(store).save({ name: 'Work', filter: { color: 'teal' } as TagFilter });
        const ws = workspaces(store);
        // A workspace of the user's: Workspaces reads on.
        await waitUntil(() => ws.railShown);
        expect(ws.barShown).toBe(false);
        expect(ws.pullable).toBe(true);
        pull(scroll, 500, 500 - PULL_PX)();
        await waitUntil(() => ws.pulled);
        expect(ws.barShown).toBe(true);
        expect(backAtRoot(store)).toBe(false);
        expect(dismissRootLayer()).toBe(true);
        expect(ws.pulled).toBe(false);
        expect(ws.barShown).toBe(false);
    });
});
