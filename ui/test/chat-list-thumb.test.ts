// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ChatEntry, Message, Transfer } from '../src/protocol/model.js';
import { CHATS, attachment } from '../src/protocol/mock/fixtures.js';
import { Store } from '../src/state/store.js';
import { Attachments } from '../src/state/attachments.js';
import type { TackyApi } from '../src/protocol/api.js';
import { clearPreviewThumbs } from '../src/views/chat-list-thumb.js';
import '../src/views/chat-list.js';
import type { AimChatList } from '../src/views/chat-list.js';
import { fakeBackend, flush } from './fake-transport.js';

/*
 * #34 (bmt): the chat list row shows a thumbnail of the newest picture or
 * video in place of the generic glyph -- the one the message carried, else
 * one already here -- and the glyph when there is none. Nothing is fetched
 * for the list.
 */

const THUMB = 'data:image/webp;base64,UklGRg==';
const PEER = CHATS[2]!;

function media(type: string, a: Partial<Parameters<typeof attachment>[0]> = {}, over: Partial<Message> = {}): Message {
    return {
        timestamp: 5,
        jid: PEER.jid,
        from_jid: PEER.jid,
        is_outgoing: false,
        body: '',
        content: {
            type: 'media',
            caption: '',
            attachments: [attachment({ url: 'https://x/p.jpg', type, name: 'p.jpg', mime: type === 'video' ? 'video/mp4' : 'image/jpeg', ...a })],
        },
        ...over,
    } as Message;
}

async function list(m: Message, store?: Store) {
    const el = document.createElement('aim-chat-list') as AimChatList;
    if (store) el.store = store;
    el.chats = [{ ...PEER, last_message: m } as ChatEntry];
    document.body.appendChild(el);
    await el.updateComplete;
    const preview = () => el.shadowRoot!.querySelector('.preview')!;
    return { el, preview };
}

afterEach(() => {
    document.body.innerHTML = '';
    clearPreviewThumbs();
    vi.restoreAllMocks();
});

describe('the chat list row of a picture', () => {
    it('draws the thumbnail the message carried in place of the glyph', async () => {
        const { preview } = await list(media('image', { thumb: THUMB }));
        const img = preview().querySelector<HTMLImageElement>('.media img.thumb');
        expect(img?.getAttribute('src')).toBe(THUMB);
        expect(preview().querySelector('.media svg')).toBeNull();
    });

    it('a video too', async () => {
        const { preview } = await list(media('video', { url: 'https://x/v.mp4', thumb: THUMB }));
        expect(preview().querySelector('.media img.thumb')?.getAttribute('src')).toBe(THUMB);
    });

    it('keeps the glyph when no thumbnail is here, asking only the kept ones', async () => {
        const { backend } = await fakeBackend();
        const store = new Store(backend);
        const kept = vi.spyOn(store, 'keptThumb').mockResolvedValue(null);
        const load = vi.spyOn(store, 'loadAttachment');
        const { el, preview } = await list(media('image'), store);
        expect(preview().querySelector('.media img')).toBeNull();
        expect(preview().querySelector('.media svg')).not.toBeNull();
        expect(kept).toHaveBeenCalledWith(expect.any(String), 'https://x/p.jpg');
        await flush();
        el.requestUpdate();
        await el.updateComplete;
        expect(preview().querySelector('.media img')).toBeNull();
        // Asked once, and never fetched.
        expect(kept).toHaveBeenCalledTimes(1);
        expect(load).not.toHaveBeenCalled();
    });

    it('draws a thumbnail kept from an earlier visit once it is read', async () => {
        const { backend } = await fakeBackend();
        const store = new Store(backend);
        vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => 'blob:kept', revokeObjectURL: () => undefined }));
        vi.spyOn(store, 'keptThumb').mockResolvedValue(new Blob([new Uint8Array([1])], { type: 'image/png' }));
        const { el, preview } = await list(media('image'), store);
        await flush();
        await el.updateComplete;
        expect(preview().querySelector('.media img.thumb')?.getAttribute('src')).toBe('blob:kept');
    });

    it('draws the open chat\'s own scaled copy when the message carried none', async () => {
        const { backend } = await fakeBackend();
        const store = new Store(backend);
        const kept = vi.spyOn(store, 'keptThumb').mockResolvedValue(null);
        const done: Transfer = { state: 'done', loaded: 1, total: 1, src: 'blob:scaled', width: 4, height: 3, error: '' };
        vi.spyOn(store, 'state', 'get').mockReturnValue({ ...store.state, transfers: { 'https://x/p.jpg': done } });
        const { preview } = await list(media('image'), store);
        expect(preview().querySelector('.media img.thumb')?.getAttribute('src')).toBe('blob:scaled');
        expect(kept).not.toHaveBeenCalled();
    });

    it('keeps the glyph for a sticker, a file and a retracted picture', async () => {
        const sticker = await list(media('image', { thumb: THUMB }, { sticker: true }));
        expect(sticker.preview().querySelector('img')).toBeNull();
        document.body.innerHTML = '';
        const file = await list(media('file', { url: 'https://x/a.pdf', name: 'a.pdf', mime: 'application/pdf', thumb: THUMB }));
        expect(file.preview().querySelector('img')).toBeNull();
        expect(file.preview().querySelector('.media svg')).not.toBeNull();
        document.body.innerHTML = '';
        const gone = await list(media('image', { thumb: THUMB }, { retracted: true }));
        expect(gone.preview().querySelector('img')).toBeNull();
    });

    it('never draws a thumbnail that is not a data:image URI', async () => {
        const { preview } = await list(media('image', { thumb: 'https://tracker.example/t.png' }));
        expect(preview().querySelector('img')).toBeNull();
    });
});

describe('Attachments.keptThumb', () => {
    it('answers the store\'s kept thumbnail, read-only, and null without one', async () => {
        const asked: string[] = [];
        const api = {
            fileThumbnail: async (acc: string, url: string) => {
                asked.push(`${acc} ${url}`);
                return url.endsWith('kept.jpg') ? { bytes: new Uint8Array([1, 2]), mime: 'image/png', width: 4, height: 3 } : null;
            },
        } as unknown as TackyApi;
        const changes: string[] = [];
        const att = new Attachments(api, (url) => changes.push(url));
        const blob = await att.keptThumb('ann@x', 'https://x/kept.jpg');
        expect(blob?.type).toBe('image/png');
        expect(blob?.size).toBe(2);
        expect(await att.keptThumb('ann@x', 'https://x/none.jpg')).toBeNull();
        expect(asked).toEqual(['ann@x https://x/kept.jpg', 'ann@x https://x/none.jpg']);
        // Nothing a message row shows was touched.
        expect(changes).toEqual([]);
        expect(att.get('https://x/kept.jpg')).toBeUndefined();
    });
});
