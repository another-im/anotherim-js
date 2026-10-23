// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { StickerPack } from '../src/protocol/generated/api.js';
import { messagePreview, type Message, type Transfer } from '../src/protocol/model.js';
import { share } from '../src/protocol/mock/fixtures.js';
import { label } from '../src/state/drafts.js';
import { Store } from '../src/state/store.js';
import '../src/views/message-row.js';
import type { AimMessageRow } from '../src/views/message-row.js';
import '../src/views/sticker-picker.js';
import type { AimStickerPicker } from '../src/views/sticker-picker.js';
import type { AimStickerPackSheet } from '../src/views/sticker-pack-sheet.js';
import { createFailure, type AimStickerPacksSheet } from '../src/views/sticker-packs-sheet.js';
import { BackendError } from '../src/protocol/backend.js';
import { fakeBackend, flush } from './fake-transport.js';

/*
 * XEP-0449 stickers: the composer's picker over libtacky's `stickers`
 * module, a sticker row drawn as its picture alone (or as the file share it
 * also is, with "Show stickers" off), and the word the chat list and a
 * reply's quote use for one.
 */

const ACC = 'ann@another.im';
const PAVEL = 'pavel@another.im';
const URL_ = 'https://ebala.net/sticker.webp';
const CATS_URI = 'xmpp:pavel@another.im?pubsub;action=retrieve;node=urn:xmpp:stickers:0;item=cats';

const PACKS: StickerPack[] = [
    {
        id: 'mine',
        name: 'My stickers',
        stickers: [{ id: 'sha-a', hash: 'sha-256:a', mime: 'image/webp', name: 'duck', url: URL_ }],
    },
    {
        id: 'cats',
        name: 'Cats',
        summary: 'Some cats',
        stickers: [
            { id: 'sha-b', hash: 'sha-256:b', mime: 'image/png', name: 'wave', url: 'https://example.org/b.png' },
            { id: 'sha-c', hash: 'sha-256:c', mime: 'image/png', name: 'nap', url: 'https://example.org/c.png' },
        ],
    },
];

afterEach(() => {
    document.body.innerHTML = '';
});

async function picker() {
    const { transport, backend } = await fakeBackend();
    const store = new Store(backend);
    const load = vi.spyOn(store, 'loadAttachment').mockImplementation(() => undefined);
    const el = document.createElement('aim-sticker-picker') as AimStickerPicker;
    el.store = store;
    el.acc = ACC;
    el.jid = PAVEL;
    el.floating = true;
    document.body.appendChild(el);
    await el.updateComplete;
    return { transport, store, el, load };
}

const tabs = (el: AimStickerPicker) => [...el.shadowRoot!.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
const cells = (el: AimStickerPicker) => [...el.shadowRoot!.querySelectorAll<HTMLButtonElement>('.grid button')];

describe('the sticker picker', () => {
    it('lists the packs as tabs, asks for the shown pack\'s pictures and sends a tapped sticker', async () => {
        const { transport, el, load } = await picker();
        expect(transport.calls('stickers', 'packs')[0]![0]).toEqual({ acc: ACC });
        transport.answer('stickers', 'packs', PACKS as never);
        await flush();
        await el.updateComplete;
        expect(tabs(el).map((b) => b.textContent!.trim())).toEqual(['My stickers', 'Cats']);
        expect(cells(el).map((b) => b.title)).toEqual(['duck']);
        expect(load).toHaveBeenCalledWith(URL_, 'image/webp');

        tabs(el)[1]!.click();
        await el.updateComplete;
        expect(cells(el).map((b) => b.title)).toEqual(['wave', 'nap']);

        const dismissed = vi.fn();
        el.addEventListener('dismiss', dismissed);
        cells(el)[1]!.click();
        await flush();
        expect(transport.calls('stickers', 'send').map(([a]) => a)).toEqual([{ acc: ACC, jid: PAVEL, pack_id: 'cats', sticker_id: 'sha-c' }]);
        expect(dismissed).toHaveBeenCalledTimes(1);
    });

    it('draws a fetched picture with its name as the alt, and follows PacksChanged', async () => {
        const { transport, store, el } = await picker();
        transport.answer('stickers', 'packs', PACKS as never);
        await flush();
        const done: Transfer = { state: 'done', loaded: 1, total: 1, src: 'blob:duck', width: 96, height: 96, error: '' };
        (store.state as { transfers: Record<string, Transfer> }).transfers = { [URL_]: done };
        el.requestUpdate();
        await el.updateComplete;
        expect(cells(el)[0]!.querySelector('img')!.getAttribute('alt')).toBe('duck');

        transport.event('stickers', 'PacksChanged', { acc: ACC });
        expect(transport.calls('stickers', 'packs')).toHaveLength(2);
        transport.answer('stickers', 'packs', [] as never);
        await flush();
        await el.updateComplete;
        expect(tabs(el)).toHaveLength(0);
        expect(el.shadowRoot!.querySelector('.empty')!.textContent).toContain('No stickers yet');
    });

    it('opens the Stickers page from +, and offers Open pack and Remove on a pack\'s tab', async () => {
        const { transport, store, el } = await picker();
        transport.answer('stickers', 'packs', PACKS as never);
        await flush();
        await el.updateComplete;
        const dismissed = vi.fn();
        el.addEventListener('dismiss', dismissed);
        el.shadowRoot!.querySelector<HTMLButtonElement>('.more')!.click();
        expect(store.ui.state.sheets.at(-1)).toMatchObject({ kind: 'sticker-packs', props: { acc: ACC, tab: 'all' } });
        expect(dismissed).toHaveBeenCalledTimes(1);

        tabs(el)[1]!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 5, clientY: 5 }));
        const items = store.ui.state.menu!.items;
        expect(items.map((i) => i.label)).toEqual(['Open pack', 'Remove pack…']);
        items[1]!.run();
        await flush();
        store.ui.state.dialog!.resolve(true as never);
        await flush();
        expect(transport.calls('stickers', 'remove_pack').map(([a]) => a)).toEqual([{ acc: ACC, id: 'cats' }]);
    });

    it('draws each pack\'s tab as its first sticker\'s picture, named by the pack', async () => {
        const { transport, store, el } = await picker();
        transport.answer('stickers', 'packs', PACKS as never);
        await flush();
        const done: Transfer = { state: 'done', loaded: 1, total: 1, src: 'blob:wave', width: 96, height: 96, error: '' };
        (store.state as { transfers: Record<string, Transfer> }).transfers = { 'https://example.org/b.png': done };
        el.requestUpdate();
        await el.updateComplete;
        const cats = tabs(el)[1]!;
        expect(cats.title).toBe('Cats');
        expect(cats.querySelector('img')!.getAttribute('src')).toBe('blob:wave');
        expect(tabs(el)[0]!.querySelector('img')).toBeNull();
        expect(tabs(el)[0]!.querySelector('.blank')).not.toBeNull();
    });

    it('searches every pack\'s stickers by name and suggestion, under each pack\'s name', async () => {
        const { transport, el } = await picker();
        const packs: StickerPack[] = [
            PACKS[0]!,
            { ...PACKS[1]!, stickers: [{ ...PACKS[1]!.stickers[0]!, suggest: ['hello'] }, PACKS[1]!.stickers[1]!] },
        ];
        transport.answer('stickers', 'packs', packs as never);
        await flush();
        await el.updateComplete;
        const search = el.shadowRoot!.querySelector<HTMLInputElement>('.search input')!;
        search.value = 'HELLO';
        search.dispatchEvent(new Event('input'));
        await el.updateComplete;
        expect(cells(el).map((b) => b.title)).toEqual(['wave']);
        expect([...el.shadowRoot!.querySelectorAll('h3')].map((h) => h.textContent)).toEqual(['Cats']);
        search.value = 'a';
        search.dispatchEvent(new Event('input'));
        await el.updateComplete;
        expect(cells(el).map((b) => b.title)).toEqual(['wave', 'nap']);
        search.value = 'zebra';
        search.dispatchEvent(new Event('input'));
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('.empty')!.textContent).toContain('No sticker matches that.');
    });

    it('keeps the stickers sent in the settings, and shows them first behind the clock', async () => {
        const { transport, store, el } = await picker();
        transport.answer('stickers', 'packs', PACKS as never);
        await flush();
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('.recent')).toBeNull();
        cells(el)[0]!.click();
        await flush();
        expect(transport.calls('setting', 'set').map(([a]) => a)).toContainEqual({ key: `sticker_recents.${ACC}`, value: '["sha-a"]' });
        // The clock tab is first now, and shown.
        expect(tabs(el).map((b) => b.title)).toEqual(['Recently sent', 'My stickers', 'Cats']);
        tabs(el)[2]!.click();
        await el.updateComplete;
        cells(el)[1]!.click();
        await flush();
        expect(store.settings.get(`sticker_recents.${ACC}`)).toBe('["sha-c","sha-a"]');
        await el.updateComplete;
        const recent = el.shadowRoot!.querySelector<HTMLButtonElement>('.recent')!;
        expect(tabs(el)[0]).toBe(recent);
        recent.click();
        await el.updateComplete;
        expect(cells(el).map((b) => b.title)).toEqual(['nap', 'duck']);
        expect(el.shadowRoot!.querySelector('h3')!.textContent).toBe('Recently sent');
    });

    it('offers Send and Open pack on a sticker\'s own menu', async () => {
        const { transport, store, el } = await picker();
        transport.answer('stickers', 'packs', PACKS as never);
        await flush();
        await el.updateComplete;
        cells(el)[0]!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 5, clientY: 5 }));
        const items = store.ui.state.menu!.items;
        expect(items.map((i) => i.label)).toEqual(['Send', 'Open pack']);
        items[1]!.run();
        expect(store.ui.state.sheets.at(-1)).toMatchObject({ kind: 'sticker-pack', props: { acc: ACC, pack: PACKS[0] } });
        items[0]!.run();
        await flush();
        expect(transport.calls('stickers', 'send').map(([a]) => a)).toEqual([{ acc: ACC, jid: PAVEL, pack_id: 'mine', sticker_id: 'sha-a' }]);
    });
});

function stickerRow(over: Partial<Message> = {}): Message {
    return {
        timestamp: 1000,
        from_jid: PAVEL,
        is_outgoing: false,
        edited: false,
        edited_ts: 0,
        retracted: false,
        reply_to_ts: 0,
        reactions: {},
        sticker: true,
        sticker_pack: 'cats',
        sticker_pack_uri: CATS_URI,
        content: { ...share({ url: URL_, mime: 'image/webp', name: 'sticker.webp', size: 9000, width: 512, height: 512 }), caption: '\u{1f986}' },
        ...over,
    };
}

async function row(m: Message, set: (el: AimMessageRow) => void = () => undefined) {
    const el = document.createElement('aim-message-row') as AimMessageRow;
    el.message = m;
    el.transfers = { [URL_]: { state: 'done', loaded: 1, total: 1, src: 'blob:duck', width: 320, height: 320, error: '' } };
    set(el);
    document.body.appendChild(el);
    await el.updateComplete;
    return el.shadowRoot!;
}

describe('a sticker row', () => {
    it('draws its picture alone, at most 192 pixels, its name as the alt, and a tap opens its pack with the pack\'s URI', async () => {
        const root = await row(stickerRow());
        expect(root.querySelector('.bubble')!.classList.contains('bubble--sticker')).toBe(true);
        const img = root.querySelector<HTMLImageElement>('img.shot--sticker')!;
        expect(img.getAttribute('alt')).toBe('\u{1f986}');
        expect(img.getAttribute('title')).toBe('\u{1f986}');
        expect(img.getAttribute('style')).toContain('width: 192px');
        expect(root.querySelector('.body')).toBeNull();
        const viewer = vi.fn();
        const opened = vi.fn();
        root.host.addEventListener('open-attachment', viewer);
        root.host.addEventListener('open-sticker', opened);
        img.click();
        expect(viewer).not.toHaveBeenCalled();
        expect(opened.mock.calls[0]![0].detail).toEqual({ uri: CATS_URI, url: URL_, mime: 'image/webp', name: '\u{1f986}' });
    });

    it('is the plain file share with "Show stickers" off', async () => {
        const root = await row(stickerRow(), (el) => (el.noStickers = true));
        expect(root.querySelector('.bubble--sticker')).toBeNull();
        expect(root.querySelector('img.shot--sticker')).toBeNull();
        expect(root.querySelector('img.shot')).not.toBeNull();
        expect(root.querySelector('.body')!.textContent).toContain('\u{1f986}');
    });

    it('is quoted as "Sticker" by a reply to it, and in the reply banner', async () => {
        const reply = stickerRow({ sticker: false, timestamp: 2000, reply_to_ts: 1000, reply_body: 'duck', content: { type: 'text', body: 'nice' } });
        const root = await row(reply, (el) => (el.replySticker = true));
        expect(root.querySelector('.quote .what')!.textContent).toBe('Sticker');
        expect(label(stickerRow({ content: { ...stickerRow().content!, caption: 'duck' } }))).toBe('Sticker');
    });
});

describe('the chat list says', () => {
    it('"Sticker", or the sticker\'s emoji when that is its name', () => {
        expect(messagePreview(stickerRow(), false)).toBe('\u{1f986}');
        expect(messagePreview(stickerRow({ content: { ...stickerRow().content!, caption: 'duck waving' } }), false)).toBe('Sticker');
        expect(messagePreview(stickerRow({ is_outgoing: true, content: { ...stickerRow().content!, caption: '' } }), true)).toBe('You: Sticker');
        expect(messagePreview(stickerRow({ content: { ...stickerRow().content!, caption: '\u{1f44b}\u{1f3fd}' } }), false)).toBe('\u{1f44b}\u{1f3fd}');
    });
});

async function packSheet(set: (el: AimStickerPackSheet) => void) {
    const { transport, backend } = await fakeBackend();
    const store = new Store(backend);
    vi.spyOn(store, 'loadAttachment').mockImplementation(() => undefined);
    const el = document.createElement('aim-sticker-pack-sheet') as AimStickerPackSheet;
    el.store = store;
    el.acc = ACC;
    el.url = URL_;
    el.mime = 'image/webp';
    el.name = '\u{1f986}';
    set(el);
    document.body.appendChild(el);
    await el.updateComplete;
    const root = el.shadowRoot!;
    const button = () => root.querySelector<HTMLButtonElement>('[slot="actions"]');
    return { transport, store, el, root, button };
}

describe('the sticker pack sheet', () => {
    it('fetches the pack at the sticker\'s URI, the sticker large meanwhile, then its name, count and grid, and Add imports it', async () => {
        const { transport, store, el, root, button } = await packSheet((e) => (e.uri = CATS_URI));
        expect(transport.calls('stickers', 'fetch_pack').map(([a]) => a)).toEqual([{ acc: ACC, uri: CATS_URI }]);
        expect(root.querySelector('.hero')).not.toBeNull();
        expect(root.querySelector('.status')!.textContent).toContain('Loading the sticker pack…');
        expect(button()).toBeNull();

        transport.answer('stickers', 'fetch_pack', { ...PACKS[1]!, held: false } as never);
        await flush();
        await el.updateComplete;
        expect(root.querySelector('aim-sheet')!.getAttribute('heading')).toBe('Cats');
        expect(root.querySelector('.summary')!.textContent).toBe('Some cats');
        expect(root.querySelector('.count')!.textContent).toContain('2 stickers');
        expect(root.querySelectorAll('.grid .cell')).toHaveLength(2);
        expect(button()!.textContent!.trim()).toBe('Add to my stickers');

        button()!.click();
        await flush();
        expect(transport.calls('stickers', 'import_pack').map(([a]) => a)).toEqual([{ acc: ACC, uri: CATS_URI }]);
        transport.answer('stickers', 'import_pack', 'cats');
        await flush();
        transport.answer('stickers', 'packs', PACKS as never);
        await flush();
        await el.updateComplete;
        expect(button()!.textContent!.trim()).toBe('Added');
        expect(button()!.disabled).toBe(true);
        root.querySelector<HTMLButtonElement>('.more')!.click();
        expect(store.ui.state.menu!.items.map((i) => i.label)).toEqual(['Open picture', 'Remove pack…']);
    });

    it('says "In your stickers" for a pack the account holds, and a restricted one cannot be added', async () => {
        const held = await packSheet((e) => (e.pack = { ...PACKS[1]!, held: true, uri: CATS_URI }));
        expect(held.transport.calls('stickers', 'fetch_pack')).toHaveLength(0);
        expect(held.button()!.textContent!.trim()).toBe('In your stickers');
        expect(held.button()!.disabled).toBe(true);

        const restricted = await packSheet((e) => (e.pack = { ...PACKS[1]!, restricted: true }));
        restricted.transport.answer('stickers', 'packs', [] as never);
        await flush();
        await restricted.el.updateComplete;
        expect(restricted.root.querySelector('.note')!.textContent).toContain('This pack cannot be added.');
        expect(restricted.root.querySelectorAll('.grid .cell')).toHaveLength(2);
        expect(restricted.button()).toBeNull();
    });

    it('offers a sticker with no pack, or one that cannot be fetched, on its own: Save sticker', async () => {
        const none = await packSheet(() => undefined);
        expect(none.transport.calls('stickers', 'fetch_pack')).toHaveLength(0);
        expect(none.root.querySelector('.hero')).not.toBeNull();
        expect(none.root.querySelector('.status')!.textContent).toContain('This sticker names no pack.');
        expect(none.button()!.textContent!.trim()).toBe('Save sticker');
        none.button()!.click();
        await flush();
        expect(none.transport.calls('stickers', 'add').map(([a]) => a)).toEqual([{ acc: ACC, url: URL_ }]);
        none.transport.answer('stickers', 'add', 'sha-x');
        await flush();
        await none.el.updateComplete;
        expect(none.button()!.textContent!.trim()).toBe('Saved');

        const gone = await packSheet((e) => (e.uri = CATS_URI));
        gone.transport.fail('stickers', 'fetch_pack', 'item-not-found');
        await flush();
        await gone.el.updateComplete;
        expect(gone.root.querySelector('.status')!.textContent).toContain('item-not-found');
        expect(gone.button()!.textContent!.trim()).toBe('Save sticker');
    });
});

async function packsPage(tab: 'all' | 'mine' = 'all') {
    const { transport, backend } = await fakeBackend();
    const store = new Store(backend);
    vi.spyOn(store, 'loadAttachment').mockImplementation(() => undefined);
    const el = document.createElement('aim-sticker-packs-sheet') as AimStickerPacksSheet;
    el.store = store;
    el.acc = ACC;
    el.tab = tab;
    document.body.appendChild(el);
    await el.updateComplete;
    return { transport, store, el, root: el.shadowRoot! };
}

describe('the Stickers page', () => {
    const CATALOGUE: StickerPack[] = [
        { ...PACKS[1]!, uri: 'xmpp:pubsub.another.im?pubsub;action=retrieve;node=urn:xmpp:stickers:0;item=cats' },
        {
            id: 'ducks',
            name: 'Ducks',
            summary: 'The pond',
            uri: 'xmpp:pubsub.another.im?pubsub;action=retrieve;node=urn:xmpp:stickers:0;item=ducks',
            stickers: Array.from({ length: 7 }, (_, i) => ({ id: `d${i}`, hash: `sha-256:d${i}`, mime: 'image/png', name: `d${i}`, url: `https://example.org/d${i}.png` })),
        },
    ];

    it('lists the catalogue as rows, five pictures each, a tick on the held one and the arrow importing the other', async () => {
        const { transport, store, el, root } = await packsPage();
        expect(transport.calls('stickers', 'catalogue').map(([a]) => a)).toEqual([{ acc: ACC }]);
        transport.answer('stickers', 'catalogue', CATALOGUE as never);
        await flush();
        await el.updateComplete;
        // Held or not is the account's own list, read as the rows are drawn.
        transport.answer('stickers', 'packs', PACKS as never);
        await flush();
        await el.updateComplete;
        const rows = [...root.querySelectorAll('.pack')];
        expect(rows.map((r) => r.querySelector('.name')!.textContent)).toEqual(['Cats', 'Ducks']);
        expect(rows[1]!.querySelector('.summary')!.textContent).toBe('The pond');
        expect(rows[1]!.querySelectorAll('.thumbs > *')).toHaveLength(5);
        expect(rows[0]!.querySelector('.get.held')).not.toBeNull();
        expect(rows[1]!.querySelector('.get.held')).toBeNull();

        rows[1]!.querySelector<HTMLButtonElement>('.get.import')!.click();
        await flush();
        expect(transport.calls('stickers', 'import_pack').map(([a]) => a)).toEqual([{ acc: ACC, uri: CATALOGUE[1]!.uri }]);

        rows[0]!.querySelector<HTMLButtonElement>('.get.held')!.click();
        expect(store.ui.state.sheets.at(-1)).toMatchObject({ kind: 'sticker-pack', props: { acc: ACC, uri: CATALOGUE[0]!.uri } });

        root.querySelector<HTMLButtonElement>('.refresh')!.click();
        expect(transport.calls('stickers', 'catalogue').at(-1)![0]).toEqual({ acc: ACC, refresh: true });
    });

    it('says how a pack is published when the server has none', async () => {
        const { transport, el, root } = await packsPage();
        transport.answer('stickers', 'catalogue', [] as never);
        await flush();
        await el.updateComplete;
        expect(root.querySelector('.empty')!.textContent).toContain('No public packs on this server yet.');
        expect(root.querySelector('.empty')!.textContent).toContain('tackyd stickers publish');
    });

    it('lists my packs, and keeps the link and address entries on its menu', async () => {
        const { transport, store, el, root } = await packsPage('mine');
        transport.answer('stickers', 'packs', PACKS as never);
        await flush();
        await el.updateComplete;
        expect([...root.querySelectorAll('.pack .name')].map((n) => n.textContent)).toEqual(['My stickers', 'Cats']);
        expect(root.querySelector('.create')).not.toBeNull();
        root.querySelector<HTMLButtonElement>('.more')!.click();
        const items = store.ui.state.menu!.items;
        expect(items.map((i) => i.label)).toEqual(['Add sticker from link…', 'Import pack from address…']);
        const answer = async (value: string) => {
            await flush();
            store.ui.state.dialog!.resolve(value as never);
            await flush();
        };
        items[0]!.run();
        await answer('ftp://ebala.net/sticker.webp');
        expect(transport.calls('stickers', 'add')).toHaveLength(0);
        expect(store.ui.state.toast).toBe('Only an https: link can be added.');
        items[0]!.run();
        await answer(` ${URL_} `);
        expect(transport.calls('stickers', 'add').map(([a]) => a)).toEqual([{ acc: ACC, url: URL_ }]);
        items[1]!.run();
        await answer(CATS_URI);
        expect(transport.calls('stickers', 'import_pack').map(([a]) => a)).toEqual([{ acc: ACC, uri: CATS_URI }]);
    });

    it('creates a pack from pictures written where the backend reads them, and drops the copies after', async () => {
        const { transport, store, el, root } = await packsPage('mine');
        const put = vi.fn(async (name: string) => `/tmp/${name}`);
        const drop = vi.fn(async () => undefined);
        (transport as unknown as { files: unknown }).files = { put, drop, scratch: vi.fn(), take: vi.fn() };
        transport.answer('stickers', 'packs', [] as never);
        await flush();
        await el.updateComplete;
        root.querySelector<HTMLButtonElement>('.create')!.click();
        await el.updateComplete;
        const name = root.querySelector<HTMLInputElement>('.pack-name')!;
        name.value = 'Frogs';
        name.dispatchEvent(new Event('input'));
        const summary = root.querySelector<HTMLInputElement>('.pack-summary')!;
        summary.value = 'Green ones';
        summary.dispatchEvent(new Event('input'));
        await el.updateComplete;
        const input = root.querySelector<HTMLInputElement>('input[type="file"]')!;
        const picked = [new File([new Uint8Array([1])], 'hop.png', { type: 'image/png' }), new File([new Uint8Array([2])], 'sit.webp', { type: 'image/webp' })];
        Object.defineProperty(input, 'files', { value: picked, configurable: true });
        input.dispatchEvent(new Event('change'));
        await flush();
        await flush();
        expect(put.mock.calls.map((c) => c[0])).toEqual(['hop.png', 'sit.webp']);
        expect(transport.calls('stickers', 'create_pack').map(([a]) => a)).toEqual([
            { acc: ACC, name: 'Frogs', summary: 'Green ones', files: [{ path: '/tmp/hop.png' }, { path: '/tmp/sit.webp' }] },
        ]);
        // The copies stay while libtacky uploads them (#39): not dropped
        // before it answers, however long that takes.
        expect(drop).not.toHaveBeenCalled();
        transport.answer('stickers', 'create_pack', 'frogs');
        await flush();
        await flush();
        expect(drop.mock.calls.map((c) => (c as unknown[])[0])).toEqual(['/tmp/hop.png', '/tmp/sit.webp']);
        await el.updateComplete;
        expect(root.querySelector('form.new')).toBeNull();
        expect(store.ui.state.toast).toBeFalsy();
    });

    async function creating(transport: Awaited<ReturnType<typeof packsPage>>['transport'], el: AimStickerPacksSheet, root: ShadowRoot) {
        const drop = vi.fn(async () => undefined);
        (transport as unknown as { files: unknown }).files = { put: vi.fn(async (n: string) => `/tmp/${n}`), drop, scratch: vi.fn(), take: vi.fn() };
        transport.answer('stickers', 'packs', [] as never);
        await flush();
        await el.updateComplete;
        root.querySelector<HTMLButtonElement>('.create')!.click();
        await el.updateComplete;
        const name = root.querySelector<HTMLInputElement>('.pack-name')!;
        name.value = 'Frogs';
        name.dispatchEvent(new Event('input'));
        await el.updateComplete;
        const input = root.querySelector<HTMLInputElement>('input[type="file"]')!;
        const picked = ['a', 'b', 'c'].map((n) => new File([new Uint8Array([1])], `${n}.png`, { type: 'image/png' }));
        Object.defineProperty(input, 'files', { value: picked, configurable: true });
        input.dispatchEvent(new Event('change'));
        await flush();
        await flush();
        await el.updateComplete;
        return { drop };
    }

    it('shows how far the upload has got from <CreateProgress>, a plain Creating… before it (#39)', async () => {
        const { transport, el, root } = await packsPage('mine');
        await creating(transport, el, root);
        expect(transport.calls('stickers', 'create_pack')).toHaveLength(1);
        const status = () => root.querySelector('.status.progress')?.textContent?.replace(/\s+/g, ' ').trim() ?? '';
        expect(status()).toBe('Creating…');
        transport.event('stickers', 'CreateProgress', { acc: ACC, done: 1, total: 3, name: 'a.png' });
        await el.updateComplete;
        expect(status()).toBe('Uploading 2 of 3…');
        expect(root.querySelector<HTMLProgressElement>('.status.progress progress')!.value).toBe(1);
        // Another account's pack is not this one.
        transport.event('stickers', 'CreateProgress', { acc: 'other@x', done: 3, total: 9, name: 'z.png' });
        await el.updateComplete;
        expect(status()).toBe('Uploading 2 of 3…');
        transport.event('stickers', 'CreateProgress', { acc: ACC, done: 3, total: 3, name: 'c.png' });
        await el.updateComplete;
        expect(status()).toBe('Uploading 3 of 3…');
        transport.answer('stickers', 'create_pack', 'frogs');
        await flush();
        await flush();
        await el.updateComplete;
        expect(root.querySelector('.status.progress')).toBeNull();
    });

    it('says the pack could not be made in the reader\'s words, with libtacky\'s reason (#39)', async () => {
        const { transport, store, el, root } = await packsPage('mine');
        const { drop } = await creating(transport, el, root);
        transport.fail('stickers', 'create_pack', 'slot refused: file-too-large max-file-size=1048576');
        await flush();
        await flush();
        expect(store.ui.state.toast).toBe('Could not create the pack: slot refused: file-too-large max-file-size=1048576');
        expect(drop).toHaveBeenCalledTimes(3);
        expect(root.querySelector('.status.progress')).toBeNull();
    });

    it('a request the backend never answered is no reason to show (#39)', () => {
        expect(createFailure(new BackendError('stickers', 'create_pack', 'no reply in 30000ms -- the backend must answer every token'))).toBe(
            'Could not create the pack',
        );
        expect(createFailure(new BackendError('stickers', 'create_pack', 'the backend stopped: gone'))).toBe('Could not create the pack');
        expect(createFailure(new Error('boom'))).toBe('Could not create the pack');
        expect(createFailure(new BackendError('stickers', 'create_pack', 'not an image: x.txt'))).toBe('Could not create the pack: not an image: x.txt');
    });

    it('says so where the build cannot hand files over', async () => {
        const { store, root } = await packsPage('mine');
        root.querySelector<HTMLButtonElement>('.create')!.click();
        expect(store.ui.state.toast).toBe('This build cannot make a pack from files.');
    });
});
