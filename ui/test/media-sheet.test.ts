// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Store } from '../src/state/store.js';
import { syncStore } from '../src/state/sync.js';
import type { GifStore, SavedGif } from '../src/state/gifs.js';
import { EMOJI_RECENTS } from '../src/state/emoji-recents.js';
import { SEND_OFFLINE } from '../src/state/preferences.js';
import '../src/views/media-sheet.js';
import '../src/views/emoji-picker.js';
import '../src/views/composer.js';
import '../src/views/overlays.js';
import { MEDIA_TAB_KEY, lastMediaTab, type AimMediaSheet } from '../src/views/media-sheet.js';
import type { AimEmojiPicker } from '../src/views/emoji-picker.js';
import type { AimComposer } from '../src/views/composer.js';
import { fakeBackend, flush } from './fake-transport.js';
import { overlaysFor, sheetEl, until } from './views2-cov-helpers.js';

/*
 * The composer's Media sheet (views/media-sheet.ts): three tabs, Emoji,
 * Stickers and GIFs, the last one kept for this device; each tab's own
 * content; an emoji picked fired for the field; the GIF grid drawn from
 * state/gifs.ts, a tap sending, the menu's Remove, "Pick a file…" sending a
 * file as a GIF; Esc over the field; the phone's `media` sheet; and the
 * composer's insertText that the emoji goes in by.
 */

const ACC = 'ann@another.im';
const PAVEL = 'pavel@another.im';

const SAVED: SavedGif[] = [
    { id: 'g1', name: 'cat.webm', mime: 'video/webm', bytes: 1000, added: 2, src: 'data:video/webm;base64,AAAA', state: 'ready' },
    { id: 'g2', name: 'dance.gif', mime: 'image/gif', bytes: 2000, added: 1, src: 'data:image/gif;base64,R0lGODlhAQABAAAAACw=', state: 'ready' },
];

/** A GifStore stand-in, registered as the store's `gifs` feature before anything asks for it. */
function fakeGifs(store: Store, list: SavedGif[] = SAVED) {
    let items = [...list];
    const subs = new Set<() => void>();
    const g = {
        list: (_acc: string) => items,
        subscribe: (fn: () => void) => {
            subs.add(fn);
            return () => void subs.delete(fn);
        },
        sendGif: vi.fn(async (_a: string, _c: string, _id: string) => {}),
        sendFileAsGif: vi.fn(async (_a: string, _c: string, _f: File) => {}),
        remove: vi.fn(async (_acc: string, id: string) => {
            items = items.filter((x) => x.id !== id);
            for (const fn of subs) fn();
        }),
        saveFromMessage: vi.fn(async () => {}),
        want: vi.fn((_acc: string, _id: string) => {}),
        clear: vi.fn(async () => {}),
    } satisfies GifStore;
    store.feature('gifs', () => g);
    return g;
}

async function rigged(list?: SavedGif[]) {
    const { transport, backend } = await fakeBackend();
    const store = new Store(backend);
    // The sync store the Apps tab's shelf reads (state/synced-shelf.ts), opened with a store.
    syncStore(store);
    // No session here: Send while offline on, so a GIF goes without the
    // offline question (state/offline-send.ts).
    store.settings.set(SEND_OFFLINE, '1');
    vi.spyOn(store, 'loadAttachment').mockImplementation(() => undefined);
    const g = fakeGifs(store, list);
    return { transport, store, g };
}

async function sheet(opts: { floating?: boolean; list?: SavedGif[] } = {}) {
    const r = await rigged(opts.list);
    const el = document.createElement('aim-media-sheet') as AimMediaSheet;
    el.store = r.store;
    el.acc = ACC;
    el.jid = PAVEL;
    el.floating = !!opts.floating;
    document.body.appendChild(el);
    await el.updateComplete;
    return { ...r, el, root: el.shadowRoot! };
}

const tabs = (root: ShadowRoot) => [...root.querySelectorAll<HTMLButtonElement>('.bar [role="tab"]')];
const selected = (root: ShadowRoot) => tabs(root).find((b) => b.getAttribute('aria-selected') === 'true')?.dataset.tab;

beforeEach(() => localStorage.removeItem(MEDIA_TAB_KEY));

afterEach(() => {
    document.body.replaceChildren();
    vi.restoreAllMocks();
    localStorage.removeItem(MEDIA_TAB_KEY);
});

describe('the tabs', () => {
    it('are Emoji, Stickers, GIFs and Apps, in a tab list, Emoji first by default', async () => {
        const { root } = await sheet();
        expect(root.querySelector('.bar')!.getAttribute('role')).toBe('tablist');
        expect(tabs(root).map((b) => b.textContent!.trim())).toEqual(['Emoji', 'Stickers', 'GIFs', 'Apps']);
        expect(selected(root)).toBe('emoji');
        // One tab in the Tab order, the picked one (the arrows move between them).
        expect(tabs(root).map((b) => b.tabIndex)).toEqual([0, -1, -1, -1]);
    });

    it("mounts each tab's own content", async () => {
        const { el, root } = await sheet();
        expect(root.querySelector('aim-emoji-picker')).not.toBeNull();
        tabs(root)[1]!.click();
        await el.updateComplete;
        const st = root.querySelector('aim-sticker-picker')!;
        expect(st).not.toBeNull();
        expect([st.acc, st.jid, st.floating]).toEqual([ACC, PAVEL, false]);
        expect(root.querySelector('aim-emoji-picker')).toBeNull();
        tabs(root)[2]!.click();
        await el.updateComplete;
        expect(root.querySelector('.gifs .grid')).not.toBeNull();
        expect(root.querySelector('aim-sticker-picker')).toBeNull();
    });

    it('remembers the last tab on this device and opens on it next time', async () => {
        const a = await sheet();
        tabs(a.root)[2]!.click();
        await a.el.updateComplete;
        expect(localStorage.getItem(MEDIA_TAB_KEY)).toBe('gifs');
        a.el.remove();
        const b = await sheet();
        expect(selected(b.root)).toBe('gifs');
        expect(b.el.shown).toBe('gifs');
        // Something else in the key: Emoji.
        localStorage.setItem(MEDIA_TAB_KEY, 'nonsense');
        expect(lastMediaTab()).toBe('emoji');
    });

    it('turns to a tab asked for from outside, as if picked (the field menu’s Insert Emoji)', async () => {
        localStorage.setItem(MEDIA_TAB_KEY, 'gifs');
        const { el, root } = await sheet();
        el.show('emoji');
        await el.updateComplete;
        expect(selected(root)).toBe('emoji');
        expect(localStorage.getItem(MEDIA_TAB_KEY)).toBe('emoji');
    });

    it('moves between the tabs with the arrows, round the ends', async () => {
        const { el, root } = await sheet();
        const bar = root.querySelector('.bar')!;
        tabs(root)[0]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, composed: true }));
        await el.updateComplete;
        expect(selected(root)).toBe('stickers');
        tabs(root)[1]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true, composed: true }));
        await el.updateComplete;
        expect(selected(root)).toBe('emoji');
        tabs(root)[0]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true, composed: true }));
        await el.updateComplete;
        expect(selected(root)).toBe('apps');
        expect(bar.isConnected).toBe(true);
    });

    it('Esc dismisses it over the field, and is left to the sheet otherwise', async () => {
        const floating = await sheet({ floating: true });
        const gone = vi.fn();
        floating.el.addEventListener('dismiss', gone);
        floating.el.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', bubbles: true }));
        floating.el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        expect(gone).toHaveBeenCalledOnce();
        floating.el.remove();
        const fixed = await sheet();
        const kept = vi.fn();
        fixed.el.addEventListener('dismiss', kept);
        fixed.el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        expect(kept).not.toHaveBeenCalled();
    });
});

describe('the Emoji tab', () => {
    it('fires `emoji` with the picked one and remembers it as a recent one', async () => {
        const { el, root, store } = await sheet();
        const got: string[] = [];
        el.addEventListener('emoji', (e) => got.push((e as CustomEvent<{ emoji: string }>).detail.emoji));
        const picker = root.querySelector<AimEmojiPicker>('aim-emoji-picker')!;
        await until(() => !!picker.shadowRoot?.querySelector('.grid button'));
        const first = picker.shadowRoot!.querySelector<HTMLButtonElement>('.grid button')!;
        first.click();
        expect(got).toEqual([first.dataset.emoji]);
        expect(store.settings.get(EMOJI_RECENTS, '')).toContain(first.dataset.emoji!);
    });
});

describe('the GIFs tab', () => {
    beforeEach(() => localStorage.setItem(MEDIA_TAB_KEY, 'gifs'));

    it('draws the saved GIFs in a grid, still (Play GIFs automatically off), a video one muted and looped by hand', async () => {
        const { root } = await sheet();
        const cells = [...root.querySelectorAll<HTMLButtonElement>('.grid button.gif')];
        expect(cells.map((c) => c.dataset.id)).toEqual(['g1', 'g2']);
        expect(cells.map((c) => c.getAttribute('aria-label'))).toEqual(['cat.webm', 'dance.gif']);
        await Promise.all(cells.map((c) => c.querySelector<HTMLElement & { updateComplete: Promise<unknown> }>('aim-gif')!.updateComplete));
        const v = cells[0]!.querySelector('aim-gif video')!;
        expect([v.hasAttribute('muted'), v.hasAttribute('loop'), v.hasAttribute('autoplay'), v.hasAttribute('controls')]).toEqual([true, false, false, false]);
        expect(cells[1]!.querySelector('aim-gif aim-gif-frame')).not.toBeNull();
        expect(cells[1]!.querySelector('img')).toBeNull();
    });

    it('sends one on a tap, and closes', async () => {
        const { el, root, g } = await sheet({ floating: true });
        const gone = vi.fn();
        el.addEventListener('dismiss', gone);
        root.querySelector<HTMLButtonElement>('.grid button[data-id="g2"]')!.click();
        await flush();
        expect(g.sendGif).toHaveBeenCalledWith(ACC, PAVEL, 'g2');
        expect(gone).toHaveBeenCalledOnce();
    });

    it('asks first while the account is not connected, and sends nothing on Cancel', async () => {
        const { root, g, store } = await sheet({ floating: true });
        store.settings.set(SEND_OFFLINE, '0');
        root.querySelector<HTMLButtonElement>('.grid button[data-id="g2"]')!.click();
        await until(() => !!store.ui.state.dialog);
        expect(g.sendGif).not.toHaveBeenCalled();
        const d = store.ui.state.dialog;
        if (d?.type !== 'confirm') throw new Error('no question');
        d.resolve(false);
        await flush();
        await flush();
        expect(g.sendGif).not.toHaveBeenCalled();
    });

    it('says why a send was refused', async () => {
        const { root, g, store } = await sheet();
        g.sendGif.mockRejectedValueOnce(new Error('too big'));
        root.querySelector<HTMLButtonElement>('.grid button')!.click();
        await flush();
        await flush();
        expect(store.ui.state.toast).toContain('too big');
    });

    it('offers Send and Remove on a right click or a long press, Remove taking it out of the grid', async () => {
        const { el, root, g, store } = await sheet();
        root.querySelector<HTMLButtonElement>('.grid button[data-id="g1"]')!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 5, clientY: 5 }));
        const items = store.ui.state.menu!.items;
        expect(items.map((i) => i.label)).toEqual(['Send', 'Remove']);
        items[1]!.run();
        await flush();
        await el.updateComplete;
        expect(g.remove).toHaveBeenCalledWith(ACC, 'g1');
        expect([...root.querySelectorAll<HTMLButtonElement>('.grid button.gif')].map((c) => c.dataset.id)).toEqual(['g2']);
    });

    it('greys a GIF whose bytes are nowhere: "Not available", no Send, a tap sends nothing, Remove still offered; one not here yet is sent, fetched first', async () => {
        const { root, g, store } = await sheet({ list: [{ ...SAVED[0]!, src: '', state: 'missing' }, { ...SAVED[1]!, src: '', state: 'loading' }] });
        const cells = [...root.querySelectorAll<HTMLButtonElement>('.grid button.gif')];
        expect(cells.map((c) => [c.dataset.state, c.classList.contains('missing'), c.getAttribute('aria-disabled')])).toEqual([
            ['missing', true, 'true'],
            ['loading', false, 'false'],
        ]);
        expect(cells[0]!.title).toBe('Not available');
        expect(cells[0]!.textContent!.trim()).toBe('Not available');
        expect(cells[0]!.querySelector('aim-gif')).toBeNull();
        expect(cells[1]!.querySelector('aim-gif')).toBeNull();
        cells[0]!.click();
        await flush();
        expect(g.sendGif).not.toHaveBeenCalled();
        cells[1]!.click();
        await flush();
        expect(g.sendGif).toHaveBeenCalledWith(ACC, PAVEL, SAVED[1]!.id);
        cells[0]!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 5, clientY: 5 }));
        expect(store.ui.state.menu!.items.map((i) => i.label)).toEqual(['Remove']);
    });

    it('says so when there are none, and still offers Pick a file…', async () => {
        const { root } = await sheet({ list: [] });
        expect(root.querySelector('.grid')).toBeNull();
        expect(root.querySelector('.empty')!.textContent!.trim()).toBe('No GIFs yet. Save one from a chat.');
        expect(root.querySelector('button.pick')!.textContent!.trim()).toBe('Pick a file…');
    });

    it('Pick a file… takes a .gif, .webm or .mp4 and sends it as a GIF', async () => {
        const { el, root, g } = await sheet();
        const input = root.querySelector<HTMLInputElement>('input[type="file"]')!;
        expect(input.accept.split(',')).toEqual(expect.arrayContaining(['image/gif', 'video/webm', 'video/mp4']));
        const clicked = vi.spyOn(input, 'click').mockImplementation(() => {});
        root.querySelector<HTMLButtonElement>('button.pick')!.click();
        expect(clicked).toHaveBeenCalledOnce();
        const gone = vi.fn();
        el.addEventListener('dismiss', gone);
        const file = new File([new Uint8Array([1, 2, 3])], 'clip.webm', { type: 'video/webm' });
        Object.defineProperty(input, 'files', { value: [file], configurable: true });
        input.dispatchEvent(new Event('change'));
        await flush();
        expect(g.sendFileAsGif).toHaveBeenCalledWith(ACC, PAVEL, file);
        expect(gone).toHaveBeenCalledOnce();
    });
});

describe("the saved items' cells ask for their bytes when shown (D19)", () => {
    it('only a cell in view and not here yet asks, once', async () => {
        const watched: Element[] = [];
        let fire: (targets: Element[]) => void = () => undefined;
        class Watch {
            constructor(cb: (e: Array<{ target: Element; isIntersecting: boolean }>) => void) {
                fire = (targets) => cb(targets.map((target) => ({ target, isIntersecting: true })));
            }
            observe(t: Element) {
                watched.push(t);
            }
            disconnect() {}
        }
        vi.stubGlobal('IntersectionObserver', Watch);
        localStorage.setItem(MEDIA_TAB_KEY, 'gifs');
        try {
            const list: SavedGif[] = [
                { ...SAVED[0]!, src: '', state: 'remote' },
                { ...SAVED[1]!, src: '', state: 'remote' },
                { ...SAVED[0]!, id: 'g9', src: 'blob:x', state: 'ready' },
            ];
            const { root, g } = await sheet({ list });
            expect(watched.map((c) => (c as HTMLElement).dataset.id)).toEqual([SAVED[0]!.id, SAVED[1]!.id, 'g9']);
            expect(g.want).not.toHaveBeenCalled();
            const cells = [...root.querySelectorAll<HTMLButtonElement>('.grid button.gif')];
            fire([cells[1]!, cells[2]!]);
            expect(g.want.mock.calls).toEqual([[ACC, SAVED[1]!.id]]);
        } finally {
            vi.unstubAllGlobals();
        }
    });
});

describe('on a phone', () => {
    it('is the `media` sheet; an emoji goes into the field and closes it', async () => {
        const { store } = await rigged();
        const overlays = await overlaysFor(store);
        const insert = vi.fn();
        store.ui.open('media', { acc: ACC, jid: PAVEL, insert });
        const el = await sheetEl<AimMediaSheet>(overlays, 'aim-media-sheet');
        expect([el.acc, el.jid]).toEqual([ACC, PAVEL]);
        el.dispatchEvent(new CustomEvent('emoji', { detail: { emoji: '\u{1F600}' }, bubbles: true, composed: true }));
        expect(insert).toHaveBeenCalledWith('\u{1F600}');
        expect(store.ui.state.sheets).toEqual([]);
    });
});

describe("the composer's insertText", () => {
    it('puts the words at the caret without taking the focus, and the draft hears of it', async () => {
        const c = document.createElement('aim-composer') as AimComposer;
        c.value = 'hi there';
        document.body.appendChild(c);
        await c.updateComplete;
        const area = c.shadowRoot!.querySelector('textarea')!;
        area.setSelectionRange(2, 2);
        const typed: string[] = [];
        c.addEventListener('draft-input', (e) => typed.push((e as CustomEvent<{ text: string }>).detail.text));
        c.insertText('\u{1F600}');
        expect(area.value).toBe('hi\u{1F600} there');
        expect(typed.at(-1)).toBe('hi\u{1F600} there');
        c.disabled = true;
        await c.updateComplete;
        c.insertText('x');
        expect(area.value).toBe('hi\u{1F600} there');
    });
});
