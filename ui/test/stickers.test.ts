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

    it('adds a sticker from an https link, imports a pack and removes one, from the + menu', async () => {
        const { transport, store, el } = await picker();
        transport.answer('stickers', 'packs', PACKS as never);
        await flush();
        await el.updateComplete;
        const more = () => {
            el.shadowRoot!.querySelector<HTMLButtonElement>('.more')!.click();
            return store.ui.state.menu!.items;
        };
        const answer = async (value: string | boolean) => {
            await flush();
            const d = store.ui.state.dialog!;
            if (d.type === 'prompt') d.resolve(value as string);
            else d.resolve(value as boolean);
            await flush();
        };

        expect(more().map((i) => i.label)).toEqual(['Add sticker from link…', 'Import pack…', 'Remove pack…']);
        more()[0]!.run();
        await answer('ftp://ebala.net/sticker.webp');
        expect(transport.calls('stickers', 'add')).toHaveLength(0);
        expect(store.ui.state.toast).toBe('Only an https: link can be added.');
        more()[0]!.run();
        await answer(` ${URL_} `);
        expect(transport.calls('stickers', 'add').map(([a]) => a)).toEqual([{ acc: ACC, url: URL_ }]);

        more()[1]!.run();
        await answer('xmpp:pubsub.another.im?;node=urn:xmpp:stickers:0;item=cats');
        expect(transport.calls('stickers', 'import_pack').map(([a]) => a)).toEqual([
            { acc: ACC, uri: 'xmpp:pubsub.another.im?;node=urn:xmpp:stickers:0;item=cats' },
        ]);

        more()[2]!.run();
        await answer(true);
        expect(transport.calls('stickers', 'remove_pack').map(([a]) => a)).toEqual([{ acc: ACC, id: 'mine' }]);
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
    it('draws its picture alone, at most 160 pixels, its name as the alt, and opens it in the viewer', async () => {
        const root = await row(stickerRow());
        expect(root.querySelector('.bubble')!.classList.contains('bubble--sticker')).toBe(true);
        const img = root.querySelector<HTMLImageElement>('img.shot--sticker')!;
        expect(img.getAttribute('alt')).toBe('\u{1f986}');
        expect(img.getAttribute('title')).toBe('\u{1f986}');
        expect(img.getAttribute('style')).toContain('width: 160px');
        expect(root.querySelector('.body')).toBeNull();
        const opened = vi.fn();
        root.host.addEventListener('open-attachment', opened);
        img.click();
        expect(opened.mock.calls[0]![0].detail).toMatchObject({ url: URL_, kind: 'image' });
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
