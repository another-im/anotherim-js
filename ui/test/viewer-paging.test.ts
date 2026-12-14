// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Attachment, Message, Transfer } from '../src/protocol/model.js';
import { HISTORY, attachment } from '../src/protocol/mock/fixtures.js';
import type { Store } from '../src/state/store.js';
import { Ui } from '../src/state/ui.js';
import { type AimMediaViewer, pagingOrder, viewAttachment, viewerItemsOf } from '../src/views/media-viewer.js';
import '../src/views/media-viewer.js';

/*
 * #236: a tap on a loaded picture opens the viewer without a fetch, paging
 * through its album first (from the tapped one), then the chat's other
 * pictures in timeline order; a page not here yet is its thumbnail and a
 * Download, put only to the auto-download rules.
 */

const CHAT = 'pavel@another.im';
const ACC = 'ann@another.im';
const base: Message = HISTORY[CHAT]![0]!;

function msg(id: string, ts: number, ...files: Array<Partial<Attachment> & Pick<Attachment, 'url'>>): Message {
    return {
        ...base,
        id,
        stanza_id: id,
        origin_id: id,
        timestamp: ts,
        is_outgoing: false,
        nick: 'Pavel',
        content: { type: 'media', caption: '', attachments: files.map((f) => attachment({ type: 'image', mime: 'image/jpeg', name: f.url, ...f })) },
    } as Message;
}

const BEFORE = msg('m1', 1_000_000, { url: 'https://x/before.jpg' });
const ALBUM = msg('m2', 2_000_000, { url: 'https://x/a1.jpg' }, { url: 'https://x/a2.jpg' }, { url: 'https://x/a3.jpg' });
const AFTER = msg('m3', 3_000_000, { url: 'https://x/after.jpg' });

const done = (src: string): Transfer => ({ state: 'done', loaded: 9, total: 9, src, width: 640, height: 480, error: '' });

function fakeStore(messages: Message[], transfers: Record<string, Transfer>) {
    const listeners = new Set<() => void>();
    const store = {
        state: { messages, openChat: CHAT, activeAccount: ACC, chats: [], transfers },
        ui: new Ui(),
        feature: () => ({ names: () => ({}) }),
        subscribe: (fn: () => void) => (listeners.add(fn), () => listeners.delete(fn)),
        changed: () => listeners.forEach((fn) => fn()),
        openAttachment: vi.fn(async (url: string) => `blob:${url}`),
        closeAttachment: vi.fn(),
        fetchPreview: vi.fn(),
        loadAttachment: vi.fn(),
    };
    return store as unknown as Store & typeof store;
}

const settle = () => new Promise((r) => setTimeout(r, 0));

afterEach(() => {
    document.body.replaceChildren();
});

describe('#236 paging order', () => {
    const items = viewerItemsOf([BEFORE, ALBUM, AFTER], CHAT, ACC);
    const names = (xs: typeof items) => xs.map((i) => i.url.slice('https://x/'.length, -'.jpg'.length));

    it('starts at the tapped picture, pages the album round first, then the chat in timeline order', () => {
        const p = pagingOrder(items, 2); // a2
        expect(names(p.items)).toEqual(['before', 'a2', 'a3', 'a1', 'after']);
        expect(p.index).toBe(1);
    });

    it('keeps the timeline as it is for a picture alone, or the album first one', () => {
        expect(names(pagingOrder(items, 0).items)).toEqual(['before', 'a1', 'a2', 'a3', 'after']);
        expect(pagingOrder(items, 1)).toEqual({ items, index: 1 });
        expect(pagingOrder(items, 4).index).toBe(4);
    });

    it('opens a tapped album picture there, in that order', () => {
        const store = fakeStore([BEFORE, ALBUM, AFTER], {});
        expect(viewAttachment(store, 'https://x/a3.jpg', 'image/jpeg', 'image')).toBe(true);
        const open = store.ui.state.sheets.find((s) => s.kind === 'media-viewer');
        const props = open!.props as { items: typeof items; index: number };
        expect(names(props.items)).toEqual(['before', 'a3', 'a1', 'a2', 'after']);
        expect(props.index).toBe(1);
    });
});

describe('#236 pages not here yet', () => {
    it('fetches nothing for them but what the auto-download rules allow, and draws them once here', async () => {
        const transfers: Record<string, Transfer> = { 'https://x/a1.jpg': done('blob:row:a1') };
        const store = fakeStore([ALBUM], transfers);
        const items = viewerItemsOf([ALBUM], CHAT, ACC);
        const el = document.createElement('aim-media-viewer') as AimMediaViewer;
        el.store = store;
        el.items = items;
        el.index = 0;
        document.body.appendChild(el);
        await el.updateComplete;
        await settle();
        await el.updateComplete;
        // The tapped one is read; its neighbour, not here, is only put to the rules.
        expect(store.openAttachment.mock.calls.map((c) => c[0])).toEqual(['https://x/a1.jpg']);
        expect(store.fetchPreview).toHaveBeenCalledTimes(1);
        expect(store.fetchPreview.mock.calls[0]![1].url).toBe('https://x/a2.jpg');
        el.go(1);
        await el.updateComplete;
        const fetch = el.shadowRoot!.querySelector<HTMLButtonElement>('.notice.waiting .btn.fetch');
        expect(fetch).toBeTruthy();
        fetch!.click();
        expect(store.loadAttachment).toHaveBeenCalledWith('https://x/a2.jpg', 'image/jpeg', undefined);
        // Its bytes come: it is drawn.
        transfers['https://x/a2.jpg'] = done('blob:row:a2');
        store.changed();
        await settle();
        await el.updateComplete;
        expect(store.openAttachment.mock.calls.map((c) => c[0])).toContain('https://x/a2.jpg');
        expect(el.held[items[1]!.key]).toBe('blob:https://x/a2.jpg');
    });
});
