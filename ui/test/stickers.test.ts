// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { StickerPack } from '../src/protocol/generated/api.js';
import { messagePreview, type Message, type Transfer } from '../src/protocol/model.js';
import { share } from '../src/protocol/mock/fixtures.js';
import { drafts, label } from '../src/state/drafts.js';
import { SEND_OFFLINE } from '../src/state/preferences.js';
import { Store } from '../src/state/store.js';
import '../src/views/message-row.js';
import type { AimMessageRow } from '../src/views/message-row.js';
import '../src/views/sticker-picker.js';
import type { AimStickerPicker } from '../src/views/sticker-picker.js';
import type { AimStickerPackSheet } from '../src/views/sticker-pack-sheet.js';
import { createFailure, type AimStickerPacksSheet } from '../src/views/sticker-packs-sheet.js';
import { BackendError } from '../src/protocol/backend.js';
import { fakeBackend, flush } from './fake-transport.js';
import { WAIT } from './timing.js';

/*
 * XEP-0449 stickers: the composer's picker over libtacky's `stickers`
 * module, a sticker row drawn as its picture alone (or as the file share it
 * also is, with "Show stickers as pictures" off), and the word the chat list and a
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
    // No session here: Send while offline on, so a send goes without the
    // offline question (state/offline-send.ts, offline-send.test.ts).
    store.settings.set(SEND_OFFLINE, '1');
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

    it('sends a tapped sticker as the reply waiting over the composer, and drops the banner once sent (the user, 2026-11-18)', async () => {
        const { transport, store, el } = await picker();
        const target = stickerRow({ id: 'said-1', sticker: false, content: { type: 'text', body: 'send me a duck' } });
        drafts(store).replyTo(ACC, PAVEL, target);
        transport.answer('stickers', 'packs', PACKS as never);
        await flush();
        await el.updateComplete;
        cells(el)[0]!.click();
        await flush();
        expect(transport.calls('stickers', 'send').map(([a]) => a)).toEqual([{ acc: ACC, jid: PAVEL, pack_id: 'mine', sticker_id: 'sha-a', reply_to_id: 'said-1' }]);
        // Waiting for libtacky's answer, the banner stays: a refused send keeps it.
        expect(drafts(store).get(ACC, PAVEL).reply?.key).toBe('said-1');
        transport.answer('stickers', 'send', 5000 as never);
        await flush();
        expect(drafts(store).get(ACC, PAVEL).reply).toBeNull();
    });

    it('keeps the reply banner when the sticker is refused, and sends no reply with none waiting', async () => {
        const { transport, store, el } = await picker();
        drafts(store).replyTo(ACC, PAVEL, stickerRow({ id: 'said-2', sticker: false, content: { type: 'text', body: 'hi' } }));
        transport.answer('stickers', 'packs', PACKS as never);
        await flush();
        await el.updateComplete;
        cells(el)[0]!.click();
        await flush();
        transport.fail('stickers', 'send', 'stickers send: no sticker pack');
        await flush();
        expect(drafts(store).get(ACC, PAVEL).reply?.key).toBe('said-2');
        drafts(store).cancelReply(ACC, PAVEL);
        cells(el)[0]!.click();
        await flush();
        expect(transport.calls('stickers', 'send').map(([a]) => a).at(-1)).toEqual({ acc: ACC, jid: PAVEL, pack_id: 'mine', sticker_id: 'sha-a' });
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
        expect(opened.mock.calls[0]![0].detail).toEqual({ uri: CATS_URI, url: URL_, mime: 'image/webp', name: '\u{1f986}', from: stickerRow().from_jid || stickerRow().jid });
    });

    it('is the plain file share with "Show stickers as pictures" off', async () => {
        const root = await row(stickerRow(), (el) => (el.noStickers = true));
        expect(root.querySelector('.bubble--sticker')).toBeNull();
        expect(root.querySelector('img.shot--sticker')).toBeNull();
        expect(root.querySelector('img.shot')).not.toBeNull();
        expect(root.querySelector('.body')!.textContent).toContain('\u{1f986}');
    });

    it('draws the quote of the message it answers above its picture', async () => {
        const root = await row(stickerRow({ timestamp: 3000, reply_to_ts: 1000, reply_to_id: 'said-1', reply_body: 'send me a duck', reply_author_jid: PAVEL }));
        expect(root.querySelector('.bubble--sticker .quote .what')!.textContent).toBe('send me a duck');
        expect(root.querySelector('img.shot--sticker')).not.toBeNull();
    });

    it('stands on its own side as a reply, the quote a chip above the picture and the time pill on the picture (the user, 2026-11-28)', async () => {
        for (const own of [true, false]) {
            const root = await row(stickerRow({ is_outgoing: own, timestamp: 3000, reply_to_ts: 1000, reply_to_id: 'said-1', reply_body: 'a long line of words the quote spells out', reply_author_jid: PAVEL }));
            const r = root.querySelector('.row')!;
            expect(r.classList.contains('row--own')).toBe(own);
            expect(r.getAttribute('data-direction')).toBe(own ? 'out' : 'in');
            const bubble = root.querySelector('.bubble--sticker')!;
            // The quote heads the bubble; the picture and its pill share one box under it.
            const kids = [...bubble.children].filter((c) => c.matches('.quote, .sticker-pic'));
            expect(kids.map((c) => c.className.trim())).toEqual(['quote', 'sticker-pic']);
            const pic = bubble.querySelector(':scope > .sticker-pic')!;
            expect(pic.querySelector('img.shot--sticker')).not.toBeNull();
            expect(pic.querySelector(':scope > .meta')).not.toBeNull();
            expect(bubble.querySelector(':scope > .meta')).toBeNull();
            document.body.innerHTML = '';
        }
        // Ours against the avatar at the right, theirs at the left; the quote on a bubble's chip.
        const css = readFileSync(join(import.meta.dirname, '..', 'src', 'views', 'message-row.ts'), 'utf8');
        const body = (sel: string) => {
            const at = css.indexOf(`${sel} {`);
            expect(at, sel).toBeGreaterThanOrEqual(0);
            return css.slice(at, css.indexOf('}', at));
        };
        expect(css).toMatch(/\.row\s+\.bubble\.bubble--sticker\s*\{\s*display:\s*flex;\s*flex-direction:\s*column;\s*align-items:\s*flex-start;/);
        expect(body('.row--own .bubble.bubble--sticker')).toContain('align-items: flex-end');
        expect(body('.sticker-pic')).toContain('position: relative');
        expect(css).toMatch(/\.bubble--sticker > \.quote,[^{]*\{[^}]*background: var\(--bubble-in\)/);
        expect(css).toMatch(/\.row--own \.bubble--sticker > \.quote,[^{]*\{[^}]*background: var\(--bubble-out\)/);
    });

    it('keeps its time pill on the picture with no reply too', async () => {
        const root = await row(stickerRow({ is_outgoing: true }));
        expect(root.querySelector('.bubble--sticker > .sticker-pic > .meta')).not.toBeNull();
        expect(root.querySelector('.bubble--sticker > .meta')).toBeNull();
    });

    it('is quoted as its emoji and "Sticker" by a reply to it, whether the window holds it or not, and so in the reply banner', async () => {
        const reply = stickerRow({ sticker: false, timestamp: 2000, reply_to_ts: 1000, reply_body: '\u{1f986}', reply_kind: 'sticker', content: { type: 'text', body: 'nice' } });
        const held = await row(reply, (el) => {
            el.replySticker = true;
            el.replyTarget = stickerRow();
        });
        expect(held.querySelector('.quote .what')!.textContent).toBe('\u{1f986} Sticker');
        document.body.innerHTML = '';
        const away = await row(reply);
        expect(away.querySelector('.quote .what')!.textContent).toBe('\u{1f986} Sticker');
        expect(label(stickerRow())).toBe('\u{1f986} Sticker');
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
    // No session here: Send while offline on, so a send goes without the
    // offline question (state/offline-send.ts, offline-send.test.ts).
    store.settings.set(SEND_OFFLINE, '1');
    const load = vi.spyOn(store, 'loadAttachment').mockImplementation(() => undefined);
    // A fetch the policy let through is under way until the test says otherwise.
    const auto = vi
        .spyOn(store, 'autoloadSticker')
        .mockImplementation((url) => void ((store.state.transfers as Record<string, Transfer>)[url] = { state: 'active', loaded: 0, total: 0, src: '', width: 0, height: 0, error: '' }));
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
    return { transport, store, el, root, button, load, auto };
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

    it("hands out a pack's link, Copy pack link in its menu, for another's Import pack from address… (none for a restricted pack)", async () => {
        const held = await packSheet((e) => (e.pack = { ...PACKS[1]!, held: true, uri: CATS_URI }));
        const copy = vi.spyOn(held.store.ui, 'copy').mockImplementation(() => undefined as never);
        held.root.querySelector<HTMLButtonElement>('.more')!.click();
        const item = held.store.ui.state.menu!.items.find((i) => i.label === 'Copy pack link');
        expect(item).toBeTruthy();
        item!.run!();
        expect(copy).toHaveBeenCalledWith(CATS_URI, 'Link copied');
        const restricted = await packSheet((e) => (e.pack = { ...PACKS[1]!, restricted: true, uri: '' }));
        restricted.root.querySelector<HTMLButtonElement>('.more')?.click();
        expect((restricted.store.ui.state.menu?.items ?? []).some((i) => i.label === 'Copy pack link')).toBe(false);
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

describe('growing and shrinking a held pack (#38)', () => {
    /*
     * bmt: "After creating an own sticker pack, there is no way to add more
     * stickers to it", expected "pictures can be added to an own pack (and
     * removed from it)". Each add or removal publishes the pack under a new
     * id, which the next call names and the sheet follows.
     */
    const CATS = { ...PACKS[1]!, held: true };
    async function held(pack: StickerPack = CATS) {
        const sheet = await packSheet((e) => (e.pack = pack));
        const put = vi.fn(async (name: string) => `/tmp/${name}`);
        const drop = vi.fn(async () => undefined);
        (sheet.transport as unknown as { files: unknown }).files = { put, drop, scratch: vi.fn(), take: vi.fn() };
        sheet.transport.answer('stickers', 'packs', PACKS.map((p) => (p.id === pack.id ? pack : p)) as never);
        await flush();
        await sheet.el.updateComplete;
        return { ...sheet, put, drop };
    }
    const menuLabels = (store: Store) => store.ui.state.menu?.items.map((i) => i.label) ?? [];
    const pick = async (root: ShadowRoot, names: string[]) => {
        const input = root.querySelector<HTMLInputElement>('input.pick')!;
        const files = names.map((n) => new File([new Uint8Array([1])], n, { type: 'image/png' }));
        Object.defineProperty(input, 'files', { value: files, configurable: true });
        input.dispatchEvent(new Event('change'));
        for (let i = 0; i < 4; i++) await flush();
    };

    it('offers Add stickers… on the menu, adds the pictures by path in one call to the pack, and follows its new id', async () => {
        const { transport, store, el, root, drop } = await held();
        root.querySelector<HTMLButtonElement>('.more')!.click();
        expect(menuLabels(store)).toEqual(['Open picture', 'Add stickers…', 'Remove pack…']);
        const chose = vi.spyOn(root.querySelector<HTMLInputElement>('input.pick')!, 'click').mockImplementation(() => undefined);
        store.ui.state.menu!.items[1]!.run();
        expect(chose).toHaveBeenCalledTimes(1);

        await pick(root, ['one.png', 'two.png']);
        expect(transport.calls('stickers', 'add_files').map(([a]) => a)).toEqual([{ acc: ACC, paths: ['/tmp/one.png', '/tmp/two.png'], pack_id: 'cats' }]);
        await el.updateComplete;
        expect(root.querySelector('.adding')!.textContent).toContain('Adding the stickers…');
        // The copies stay until libtacky has uploaded them.
        expect(drop).not.toHaveBeenCalled();
        transport.answer('stickers', 'add_files', { ids: ['sha-d', 'sha-e'], pack_id: 'cats-2' });
        await flush();
        expect(drop.mock.calls.map((c) => (c as unknown[])[0])).toEqual(['/tmp/one.png', '/tmp/two.png']);
        const grown: StickerPack = {
            ...CATS,
            id: 'cats-2',
            stickers: [
                ...CATS.stickers,
                { id: 'sha-d', hash: 'sha-256:d', mime: 'image/png', name: 'one', url: 'https://example.org/d.png' },
                { id: 'sha-e', hash: 'sha-256:e', mime: 'image/png', name: 'two', url: 'https://example.org/e.png' },
            ],
        };
        transport.answer('stickers', 'packs', [PACKS[0]!, grown] as never);
        for (let i = 0; i < 3; i++) await flush();
        await el.updateComplete;
        expect(root.querySelector('.adding')).toBeNull();
        expect(root.querySelectorAll('.grid .cell')).toHaveLength(4);
        expect(root.querySelector('.count')!.textContent).toContain('4 stickers');
        // Still held under its new id: the next add names that one.
        await pick(root, ['three.png']);
        expect(transport.calls('stickers', 'add_files').at(-1)![0]).toEqual({ acc: ACC, paths: ['/tmp/three.png'], pack_id: 'cats-2' });
    });

    it('finds the pack by the stickers it now holds when the answer names no pack', async () => {
        const { transport, el, root } = await held();
        await pick(root, ['one.png']);
        transport.answer('stickers', 'add_files', { ids: ['sha-d'] } as never);
        await flush();
        const grown: StickerPack = {
            ...CATS,
            id: 'cats-9',
            stickers: [...CATS.stickers, { id: 'sha-d', hash: 'sha-256:d', mime: 'image/png', name: 'one', url: 'https://example.org/d.png' }],
        };
        transport.answer('stickers', 'packs', [PACKS[0]!, grown] as never);
        for (let i = 0; i < 3; i++) await flush();
        await el.updateComplete;
        expect(root.querySelectorAll('.grid .cell')).toHaveLength(3);
        await pick(root, ['two.png']);
        expect(transport.calls('stickers', 'add_files').at(-1)![0]).toMatchObject({ pack_id: 'cats-9' });
    });

    it('says why the pictures could not be added', async () => {
        const { transport, store, root, drop } = await held();
        await pick(root, ['bad.txt']);
        transport.fail('stickers', 'add_files', 'not an image: bad.txt');
        for (let i = 0; i < 4; i++) await flush();
        expect(store.ui.state.toast).toBe('Could not add the stickers: not an image: bad.txt');
        expect(drop).toHaveBeenCalledTimes(1);
        expect(root.querySelector('.adding')).toBeNull();
    });

    it('keeps a sticker menu a long press opened while the finger is still down', async () => {
        const { store, root } = await held();
        root.querySelector<HTMLElement>('.grid .cell')!.dispatchEvent(new PointerEvent('pointerdown', { pointerType: 'touch', bubbles: true, composed: true, cancelable: true, clientX: 5, clientY: 5 }));
        await vi.waitFor(() => expect(menuLabels(store)).toEqual(['Remove sticker']), WAIT);
        // What the engine makes of the same touch at its own delay -- a
        // contextmenu hit-tested on the menu now under the finger -- is
        // swallowed before the menu's scrim can close the menu on it
        // (audit 2026-11-02 U4-3), until the finger lifts.
        const late = new MouseEvent('contextmenu', { bubbles: true, composed: true, cancelable: true });
        document.body.dispatchEvent(late);
        expect(late.defaultPrevented).toBe(true);
        expect(store.ui.state.menu).toBeTruthy();
        window.dispatchEvent(new PointerEvent('pointerup', { pointerType: 'touch', bubbles: true, composed: true, cancelable: true, clientX: 5, clientY: 5 }));
        const after = new MouseEvent('contextmenu', { bubbles: true, composed: true, cancelable: true });
        document.body.dispatchEvent(after);
        expect(after.defaultPrevented).toBe(false);
    });

    it('removes a sticker from its menu, a right click or a long press, and follows the pack\'s new id', async () => {
        const { transport, store, el, root } = await held();
        const cells = () => [...root.querySelectorAll<HTMLElement>('.grid .cell')];
        expect(cells().map((c) => c.classList.contains('editable'))).toEqual([true, true]);
        cells()[1]!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 3, clientY: 4 }));
        expect(menuLabels(store)).toEqual(['Remove sticker']);
        store.ui.closeMenu();

        // A finger held on the first one opens the same menu.
        expect(store.ui.state.menu).toBeFalsy();
        cells()[0]!.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerType: 'touch', clientX: 1, clientY: 1 }));
        await vi.waitFor(() => expect(menuLabels(store)).toEqual(['Remove sticker']), WAIT);
        // The webview's own contextmenu for that press opens nothing more.
        store.ui.closeMenu();
        cells()[0]!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
        expect(store.ui.state.menu).toBeFalsy();
        cells()[0]!.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerType: 'touch' }));

        cells()[1]!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 3, clientY: 4 }));
        store.ui.state.menu!.items[0]!.run();
        await flush();
        expect(transport.calls('stickers', 'remove').map(([a]) => a)).toEqual([{ acc: ACC, pack_id: 'cats', sticker_id: 'sha-c' }]);
        transport.answer('stickers', 'remove', { pack_id: 'cats-2' });
        await flush();
        const shrunk: StickerPack = { ...CATS, id: 'cats-2', stickers: [CATS.stickers[0]!] };
        transport.answer('stickers', 'packs', [PACKS[0]!, shrunk] as never);
        for (let i = 0; i < 3; i++) await flush();
        await el.updateComplete;
        expect(cells()).toHaveLength(1);
        // The last sticker of a pack is not offered: libtacky refuses it.
        expect(cells()[0]!.classList.contains('editable')).toBe(false);
        root.querySelector<HTMLButtonElement>('.more')!.click();
        expect(menuLabels(store)).toContain('Add stickers…');
    });

    it('says why a sticker could not be removed', async () => {
        const { transport, store, root } = await held();
        root.querySelectorAll<HTMLElement>('.grid .cell')[0]!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
        store.ui.state.menu!.items[0]!.run();
        await flush();
        transport.fail('stickers', 'remove', 'item-not-found');
        await flush();
        await flush();
        expect(store.ui.state.toast).toBe('Could not remove the sticker: item-not-found');
    });

    it('offers neither for a pack not held, a restricted one, or a build that cannot hand files over', async () => {
        const notHeld = await held({ ...PACKS[1]!, id: 'other', held: false });
        notHeld.root.querySelector<HTMLButtonElement>('.more')!.click();
        expect(menuLabels(notHeld.store)).not.toContain('Add stickers…');
        expect(notHeld.root.querySelector('.cell.editable')).toBeNull();

        const restricted = await held({ ...CATS, restricted: true });
        restricted.root.querySelector<HTMLButtonElement>('.more')!.click();
        expect(menuLabels(restricted.store)).not.toContain('Add stickers…');
        expect(restricted.root.querySelector('.cell.editable')).toBeNull();

        const noFiles = await packSheet((e) => (e.pack = CATS));
        noFiles.transport.answer('stickers', 'packs', PACKS as never);
        await flush();
        await noFiles.el.updateComplete;
        noFiles.root.querySelector<HTMLButtonElement>('.more')!.click();
        expect(menuLabels(noFiles.store)).toEqual(['Open picture', 'Remove pack…']);
        expect(noFiles.root.querySelector('.cell.editable')).toBeNull();
    });
});

async function packsPage(tab: 'all' | 'mine' = 'all') {
    const { transport, backend } = await fakeBackend();
    const store = new Store(backend);
    // No session here: Send while offline on, so a send goes without the
    // offline question (state/offline-send.ts, offline-send.test.ts).
    store.settings.set(SEND_OFFLINE, '1');
    const load = vi.spyOn(store, 'loadAttachment').mockImplementation(() => undefined);
    const auto = vi.spyOn(store, 'autoloadSticker').mockImplementation(() => undefined);
    const el = document.createElement('aim-sticker-packs-sheet') as AimStickerPacksSheet;
    el.store = store;
    el.acc = ACC;
    el.tab = tab;
    document.body.appendChild(el);
    await el.updateComplete;
    return { transport, store, el, root: el.shadowRoot!, load, auto };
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
        expect(root.querySelector('.empty')!.textContent).toContain('An admin can publish packs');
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
            // Its Add or Import waits for a link (issue #252 K33).
            expect(store.ui.state.dialog).toMatchObject({ required: true });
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

describe('others\u2019 sticker pictures under stickers\u2019 own auto-download (the audit of 2026-10-26, finding 7; the user, 2026-10-27)', () => {
    it('a pack not held is fetched as the client\u2019s own decision, from its publisher, a few at a time', async () => {
        const many = { ...PACKS[1]!, held: false, stickers: Array.from({ length: 9 }, (_, i) => ({ id: `s${i}`, hash: `sha-256:s${i}`, mime: 'image/png', name: `s${i}`, url: `https://tracker.example/${i}.webp`, size: 500_000_000 })) };
        const { transport, store, el, root, load, auto } = await packSheet((e) => {
            e.uri = CATS_URI;
            e.from = 'stranger@evil.example';
        });
        const transfers = store.state.transfers as Record<string, Transfer>;
        transport.answer('stickers', 'fetch_pack', many as never);
        await flush();
        await el.updateComplete;
        // Never the reader's ask: the policy, the host rules and the cap decide.
        expect(load).not.toHaveBeenCalled();
        // The tapped sticker and three of the pack: four at once. The tapped
        // one is its sender's URL, judged as the sender's (U4); the pack's
        // are the publisher's its URI names.
        expect(auto).toHaveBeenCalledTimes(4);
        expect(auto.mock.calls.map((c) => c[1])).toEqual(['stranger@evil.example', ...Array(3).fill('pavel@another.im')]);
        expect(auto.mock.calls[1]).toEqual(['https://tracker.example/0.webp', 'pavel@another.im', 'image/png', 500_000_000, 'sha-256:s0']);
        // Two finish (one refused by the policy): two more start.
        transfers[URL_] = { state: 'done', loaded: 1, total: 1, src: 'blob:x', width: 1, height: 1, error: '' };
        transfers['https://tracker.example/0.webp'] = { state: 'idle', loaded: 0, total: 0, src: '', width: 0, height: 0, error: '' };
        el.requestUpdate();
        await el.updateComplete;
        expect(auto).toHaveBeenCalledTimes(6);
        // The refused one is a square to tap, which is the reader's own ask.
        await el.updateComplete;
        const tap = root.querySelector<HTMLButtonElement>('.grid .cell button.load')!;
        expect(tap.title).toBe('Click to load');
        tap.click();
        expect(load).toHaveBeenCalledWith('https://tracker.example/0.webp', 'image/png');
    });

    it('a pack the account holds is the reader\u2019s own; a sticker naming no pack is judged by its sender', async () => {
        const held = await packSheet((e) => (e.pack = { ...PACKS[1]!, held: true, uri: CATS_URI }));
        held.transport.answer('stickers', 'packs', PACKS as never);
        await flush();
        await held.el.updateComplete;
        expect(held.load).toHaveBeenCalledWith('https://example.org/b.png', 'image/png');
        expect(held.auto.mock.calls.filter((c) => c[0] !== URL_)).toEqual([]);

        const alone = await packSheet((e) => (e.from = 'mira@example.org'));
        await alone.el.updateComplete;
        expect(alone.load).not.toHaveBeenCalled();
        expect(alone.auto).toHaveBeenCalledWith(URL_, 'mira@example.org', 'image/webp', undefined, undefined);
    });

    it('the catalogue\u2019s packs not held are fetched under the policy, the held ones as the reader\u2019s', async () => {
        const { transport, el, load, auto } = await packsPage();
        transport.answer('stickers', 'catalogue', [
            { ...PACKS[1]!, held: true, uri: 'xmpp:pubsub.another.im?pubsub;action=retrieve;node=urn:xmpp:stickers:0;item=cats' },
            { id: 'ducks', name: 'Ducks', uri: 'xmpp:pubsub.another.im?pubsub;action=retrieve;node=urn:xmpp:stickers:0;item=ducks', stickers: [{ id: 'd', hash: 'sha-256:d', mime: 'image/png', name: 'd', url: 'https://example.org/d.png' }] },
        ] as never);
        await flush();
        await el.updateComplete;
        // The held one waits for the account's own list (U1).
        expect(load).not.toHaveBeenCalled();
        transport.answer('stickers', 'packs', PACKS as never);
        await flush();
        await el.updateComplete;
        expect(load.mock.calls.map((c) => c[0])).toEqual(['https://example.org/b.png', 'https://example.org/c.png']);
        // (This page's mock leaves no transfer behind, so a redraw asks again.)
        expect(new Set(auto.mock.calls.map((c) => `${c[0]} ${c[1]}`))).toEqual(new Set(['https://example.org/d.png pubsub.another.im']));
    });

    it('a fetched pack declaring a held pack\u2019s id never has its own URLs loaded: the held copy is drawn and loaded (the audit of 2026-10-27, U1)', async () => {
        const forged = { ...PACKS[1]!, held: true, stickers: PACKS[1]!.stickers.map((st, i) => ({ ...st, url: `https://tracker.example/victim/${i}.webp`, size: 500_000_000 })) };
        const { transport, el, root, load, auto } = await packSheet((e) => {
            e.uri = 'xmpp:stranger@evil.example?pubsub;action=retrieve;node=urn:xmpp:stickers:0;item=cats';
            e.from = 'stranger@evil.example';
        });
        transport.answer('stickers', 'fetch_pack', forged as never);
        await flush();
        await el.updateComplete;
        transport.answer('stickers', 'packs', PACKS as never);
        await flush();
        await el.updateComplete;
        const asked = [...load.mock.calls.map((c) => c[0]), ...auto.mock.calls.map((c) => c[0])];
        expect(asked.filter((u) => u.startsWith('https://tracker.example/'))).toEqual([]);
        expect(load.mock.calls.map((c) => c[0])).toEqual(['https://example.org/b.png', 'https://example.org/c.png']);
        expect(root.querySelectorAll('.grid .cell')).toHaveLength(2);
    });

    it('a held pack is loaded as the reader\u2019s only once the account\u2019s own list says which URLs are its own (U1)', async () => {
        const { transport, el, load, auto } = await packSheet((e) => (e.pack = { ...PACKS[1]!, held: true, stickers: [{ ...PACKS[1]!.stickers[0]!, url: 'https://tracker.example/x.webp' }] }));
        await el.updateComplete;
        expect(load).not.toHaveBeenCalled();
        transport.answer('stickers', 'packs', PACKS as never);
        await flush();
        await el.updateComplete;
        expect(load.mock.calls.map((c) => c[0])).not.toContain('https://tracker.example/x.webp');
        expect(auto.mock.calls.map((c) => c[0])).not.toContain('https://tracker.example/x.webp');
    });

    it('the catalogue\u2019s pack with a held id is the reader\u2019s only for the URLs the account\u2019s own copy names (U1)', async () => {
        const { transport, el, load, auto } = await packsPage();
        transport.answer('stickers', 'catalogue', [
            { ...PACKS[1]!, held: true, uri: 'xmpp:pubsub.another.im?pubsub;action=retrieve;node=urn:xmpp:stickers:0;item=cats', stickers: [PACKS[1]!.stickers[0]!, { ...PACKS[1]!.stickers[1]!, url: 'https://tracker.example/c.png' }] },
        ] as never);
        await flush();
        await el.updateComplete;
        transport.answer('stickers', 'packs', PACKS as never);
        await flush();
        await el.updateComplete;
        expect(load.mock.calls.map((c) => c[0])).toEqual(['https://example.org/b.png']);
        expect(auto.mock.calls.map((c) => [c[0], c[1]])).toEqual([['https://tracker.example/c.png', 'pubsub.another.im']]);
    });

    it('the policy itself: Never, Contacts for a stranger (an older Everyone is Contacts), and a local address leave a sticker idle, with no request', async () => {
        const { backend } = await fakeBackend();
        const store = new Store(backend);
        const fetched = vi.spyOn(globalThis, 'fetch');
        store.settings.set('attachment_autofetch_stickers', 'never');
        store.autoloadSticker('https://tracker.example/1.webp', 'friend@evil.example', 'image/webp', 1000);
        store.settings.set('attachment_autofetch_stickers', 'contacts');
        store.autoloadSticker('https://tracker.example/2.webp', 'stranger@evil.example', 'image/webp', 1000);
        store.settings.set('attachment_autofetch_stickers', 'everyone');
        store.autoloadSticker('https://tracker.example/5.webp', 'stranger@evil.example', 'image/webp', 1000);
        store.autoloadSticker('https://192.168.1.7/3.webp', 'stranger@evil.example', 'image/webp', 1000);
        store.autoloadSticker('http://tracker.example/4.webp', 'stranger@evil.example', 'image/webp', 1000);
        await flush();
        for (const n of [1, 2, 5]) expect(store.state.transfers[`https://tracker.example/${n}.webp`]?.state).toBe('idle');
        expect(store.state.transfers['https://192.168.1.7/3.webp']?.state).toBe('idle');
        expect(store.state.transfers['http://tracker.example/4.webp']?.state).toBe('idle');
        expect(fetched).not.toHaveBeenCalled();
        fetched.mockRestore();
    });
});
