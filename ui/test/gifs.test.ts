// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import type { Args } from '../src/protocol/frames.js';
import type { Message, Transfer } from '../src/protocol/model.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { attachment, media } from '../src/protocol/mock/fixtures.js';
import { SEND_FILE_ANIMATION } from '../src/protocol/api.js';
import { memoryShelf, type GifShelf } from '../src/state/gif-shelf.js';
import { GIFS_MAX, GIFS_MOVED_KEY, gifs } from '../src/state/gifs.js';
import { memoryShelfCache } from '../src/state/synced-shelf.js';
import { syncStore } from '../src/state/sync.js';
import { Store } from '../src/state/store.js';
import { Ui } from '../src/state/ui.js';
import { menuItems } from '../src/views/menus.js';
import { savableGif } from '../src/views/gif-actions.js';
import '../src/views/chat-actions.js';
import '../src/views/message-row.js';
import '../src/views/media-viewer.js';
import '../src/views/media-sheet.js';
import { MEDIA_TAB_KEY, type AimMediaSheet } from '../src/views/media-sheet.js';
import type { AimMessageRow } from '../src/views/message-row.js';
import type { AimMediaViewer, ViewerItem } from '../src/views/media-viewer.js';
import { viewerItem } from '../src/views/media-viewer.js';
import { waitUntil } from './timing.js';
import { fakeTransfer } from './shelf-fakes.js';

// The page's own upload (a browser's) to the mock's slot: taken, nothing on the network.
vi.mock('../src/protocol/http.js', async (orig) => ({
    ...(await orig<typeof import('../src/protocol/http.js')>()),
    httpPut: vi.fn(async () => undefined),
}));
// A video's poster is taken from its first frame, which happy-dom never decodes.
vi.mock('../src/protocol/thumbs.js', async (orig) => ({
    ...(await orig<typeof import('../src/protocol/thumbs.js')>()),
    wireVideoThumbnail: async () => null,
}));

/*
 * Saved GIFs (r13 lane GF): the store (add, list, remove, the bound), the
 * sends (`message send_file` with `animation` once the pin takes it), the
 * message menu's "Save GIF", the Media sheet's GIFs tab over this store,
 * and the three kinds of GIF drawn alike.
 */

const ACC = 'ann@another.im';
const PAVEL = 'pavel@another.im';

function msg(over: Partial<Message>): Message {
    return {
        timestamp: 1000,
        is_outgoing: false,
        edited: false,
        edited_ts: 0,
        retracted: false,
        reply_to_ts: 0,
        reactions: {},
        from_jid: PAVEL,
        ...over,
    } as Message;
}

const gifPicture = () => msg({ content: media('', [attachment({ url: 'https://x/cat.gif', type: 'image', mime: 'image/gif', name: 'cat.gif', size: 10 })]) });
const webmGif = () =>
    msg({ content: media('', [attachment({ url: 'https://x/dog.webm', type: 'file', mime: 'video/webm', name: 'dog.webm', kind: 'animation', size: 10, width: 320, height: 240 })]) });
const mp4Gif = () => msg({ content: media('', [attachment({ url: 'https://x/owl.mp4', type: 'file', mime: 'video/mp4', name: 'owl.mp4', kind: 'animation', size: 10 })]) });
const plainVideo = () => msg({ content: media('', [attachment({ url: 'https://x/v.mp4', type: 'file', mime: 'video/mp4', name: 'v.mp4', size: 10 })]) });
const png = () => msg({ content: media('', [attachment({ url: 'https://x/p.png', type: 'image', mime: 'image/png', name: 'p.png', size: 10 })]) });
const done = (src: string): Transfer => ({ state: 'done', loaded: 9, total: 9, src, width: 320, height: 240, error: '' });

/**
 * Every clip drawn is on screen at once. Stubbed before any test draws one:
 * views/clips.ts keeps the page's one set of clips, made with the observer
 * there is the first time a GIF is drawn (the Media sheet's grid, too).
 */
class OnScreen {
    constructor(private cb: (e: Array<{ target: Element; isIntersecting: boolean }>) => void) {}
    observe(target: Element) {
        this.cb([{ target, isIntersecting: true }]);
    }
    unobserve() {}
    disconnect() {}
}
vi.stubGlobal('IntersectionObserver', OnScreen);

/** A store on the mock with a chat open, every frame it sends kept. */
async function onMock() {
    const backend = new Backend(new MockTransport({ autoScript: false }), { timeoutMs: 2000 });
    await backend.start();
    const store = new Store(backend);
    await store.begin();
    await store.openChat(PAVEL);
    const sent: Array<[string, string, Args]> = [];
    const notify = backend.notify.bind(backend);
    const request = backend.request.bind(backend);
    vi.spyOn(backend, 'notify').mockImplementation((m, n, a) => {
        sent.push([m, n, a ?? {}]);
        notify(m, n, a);
    });
    vi.spyOn(backend, 'request').mockImplementation(((m: string, n: string, a?: Args) => {
        sent.push([m, n, a ?? {}]);
        return request(m, n, a);
    }) as typeof backend.request);
    const frames = (m: string, n: string) => sent.filter((f) => f[0] === m && f[1] === n).map((f) => f[2]);
    return { backend, store, frames };
}


/** The GIF store over the mock with an in-memory cache and upload service, and the installation's shelf of before. */
function onShelf(store: Store, legacy: GifShelf | null = null) {
    const transfer = fakeTransfer();
    const cache = memoryShelfCache();
    return { g: gifs(store, { cache, transfer, legacy }), transfer, cache };
}

async function withToasts() {
    const m = await onMock();
    await syncStore(m.store).ready();
    const toast = vi.spyOn(m.store.ui, 'toast');
    const bytes = vi.spyOn(m.store, 'attachmentBytes').mockImplementation(async (url: string) => new TextEncoder().encode(`bytes of ${url}`));
    return { ...m, toast, bytes };
}

afterEach(() => {
    document.body.innerHTML = '';
    localStorage.removeItem(GIFS_MOVED_KEY);
    vi.restoreAllMocks();
});

describe('the saved GIFs', () => {
    it("keeps a GIF from a message in the account's list, newest first, once per bytes, and removes one", async () => {
        const { backend, store, toast } = await withToasts();
        const { g, transfer } = onShelf(store);
        expect(g.list(ACC)).toEqual([]);
        let now = 1_700_000_000_000;
        vi.spyOn(Date, 'now').mockImplementation(() => (now += 1000));
        await g.saveFromMessage(ACC, { url: 'https://x/a.webm', name: 'a.webm', mime: 'video/webm', width: 320, height: 240 });
        await g.saveFromMessage(ACC, { url: 'https://x/b.gif', name: 'b.gif', mime: 'image/gif' });
        expect(toast).toHaveBeenLastCalledWith('GIF saved');
        expect(transfer.put).toHaveBeenCalledTimes(2);
        let list = g.list(ACC);
        expect(list.map((x) => x.name)).toEqual(['b.gif', 'a.webm']);
        expect(list[1]).toMatchObject({ mime: 'video/webm', width: 320, height: 240, bytes: 'bytes of https://x/a.webm'.length, state: 'ready' });
        expect(list[0]!.src).toMatch(/^blob:/);
        // Another account's tab has none of them.
        expect(g.list('other@another.im')).toEqual([]);
        // The same bytes again: one GIF, moved to the front, not uploaded again.
        await g.saveFromMessage(ACC, { url: 'https://x/a.webm', name: 'a.webm', mime: 'video/webm' });
        list = g.list(ACC);
        expect(list.map((x) => x.name)).toEqual(['a.webm', 'b.gif']);
        expect(transfer.put).toHaveBeenCalledTimes(2);
        await g.remove(ACC, list[0]!.id);
        expect(g.list(ACC).map((x) => x.name)).toEqual(['b.gif']);
        await backend.stop();
    });

    it('one past 4 MiB is "Too large to save", nothing published', async () => {
        const { backend, store, toast, bytes } = await withToasts();
        const { g, transfer } = onShelf(store);
        bytes.mockResolvedValueOnce(new Uint8Array(4 * 1024 * 1024 + 1));
        await g.saveFromMessage(ACC, { url: 'https://x/huge.gif', name: 'huge.gif', mime: 'image/gif' });
        expect(toast).toHaveBeenLastCalledWith('Too large to save', 5000);
        expect(transfer.put).not.toHaveBeenCalled();
        expect(g.list(ACC)).toEqual([]);
        await backend.stop();
    });

    it('past 200 the least recently used GIF makes room, and a toast says so', async () => {
        const { backend, store, toast } = await withToasts();
        const { g } = onShelf(store);
        let now = 1_700_000_000_000;
        vi.spyOn(Date, 'now').mockImplementation(() => (now += 1000));
        for (let i = 0; i < GIFS_MAX; i++) await g.saveFromMessage(ACC, { url: `https://x/${i}.gif`, name: `${i}.gif`, mime: 'image/gif' });
        expect(g.list(ACC)).toHaveLength(GIFS_MAX);
        await g.saveFromMessage(ACC, { url: 'https://x/200.gif', name: '200.gif', mime: 'image/gif' });
        expect(toast).toHaveBeenCalledWith('Removed 1 old saved item to make room', 5000);
        expect(toast).toHaveBeenLastCalledWith('GIF saved');
        expect(g.list(ACC)).toHaveLength(GIFS_MAX);
        expect(g.list(ACC).some((x) => x.name === '0.gif')).toBe(false);
        expect(g.list(ACC).some((x) => x.name === '200.gif')).toBe(true);
        await backend.stop();
    });

    it('says why a GIF could not be kept', async () => {
        const { backend, store, toast, bytes } = await withToasts();
        bytes.mockRejectedValueOnce(new Error('gone'));
        await onShelf(store).g.saveFromMessage(ACC, { url: 'https://x/a.gif', mime: 'image/gif' });
        expect(toast).toHaveBeenCalledWith('Could not save the GIF: gone', 5000);
        await backend.stop();
    });

    it('refuses a file that is no GIF in words, and types one by its extension', async () => {
        const { backend, store, toast } = await withToasts();
        const sendFile = vi.spyOn(store, 'sendFile').mockImplementation(() => undefined as never);
        await store.openChat(PAVEL);
        const { g } = onShelf(store);
        await g.sendFileAsGif(ACC, PAVEL, new File(['x'], 'notes.txt', { type: 'text/plain' }));
        await g.sendFileAsGif(ACC, PAVEL, new File(['x'], 'clip.mov', { type: 'video/quicktime' }));
        expect(sendFile).not.toHaveBeenCalled();
        expect(toast).toHaveBeenCalledWith('A GIF is a .gif, .webm or .mp4 file.', 4000);
        await g.sendFileAsGif(ACC, PAVEL, new File(['x'], 'clip.webm'));
        const [files, opts] = sendFile.mock.calls[0]!;
        expect((files as File[])[0]!.type).toBe('video/webm');
        expect(opts).toEqual({ animation: true });
        await backend.stop();
    });
});

describe("the installation's saved GIFs of before", () => {
    /** The shelf of before with `n` GIFs, saved a second apart. */
    async function before(n: number) {
        const legacy = memoryShelf();
        for (let i = 0; i < n; i++) {
            const blob = new Blob([`GIF89a old ${i}`], { type: 'image/gif' });
            const id = [...new Uint8Array(await crypto.subtle.digest('SHA-256', await blob.arrayBuffer()))].map((b) => b.toString(16).padStart(2, '0')).join('');
            await legacy.put({ id, name: `old${i}.gif`, mime: 'image/gif', width: 4, height: 4, bytes: blob.size, added: 1_600_000_000_000 + i * 1000, blob });
        }
        return legacy;
    }

    it('move into the account in front, one after another, re-keyed not doubled; again does nothing', async () => {
        const { backend, store } = await withToasts();
        const legacy = await before(3);
        const { g, transfer } = onShelf(store, legacy);
        await g.migrate();
        expect(transfer.put).toHaveBeenCalledTimes(3);
        expect(await legacy.all()).toEqual([]);
        expect(JSON.parse(localStorage.getItem(GIFS_MOVED_KEY)!)).toEqual({ acc: ACC, state: 'done' });
        const list = g.list(ACC);
        expect(list.map((x) => [x.name, x.added, x.local])).toEqual([
            ['old2.gif', 1_600_000_002_000, undefined],
            ['old1.gif', 1_600_000_001_000, undefined],
            ['old0.gif', 1_600_000_000_000, undefined],
        ]);
        await g.migrate();
        expect(transfer.put).toHaveBeenCalledTimes(3);
        await backend.stop();
    });

    it('resume after a cut: a GIF already in the account is not uploaded twice', async () => {
        const { backend, store } = await withToasts();
        const legacy = await before(2);
        const [first] = (await legacy.all()).sort((a, b) => a.added - b.added);
        // A run cut short after the first one's entry was written, before its row went.
        localStorage.setItem(GIFS_MOVED_KEY, JSON.stringify({ acc: ACC, state: 'moving' }));
        await syncStore(store).set(ACC, `gif/${first!.id}`, {
            name: first!.name,
            type: 'image/gif',
            size: first!.bytes,
            width: 4,
            height: 4,
            added: 1_600_000_000,
            key: 'a'.repeat(64),
            iv: 'b'.repeat(24),
            parts: ['c'.repeat(64)],
        });
        const { g, transfer } = onShelf(store, legacy);
        await g.migrate();
        expect(transfer.put).toHaveBeenCalledOnce();
        expect(g.list(ACC)).toHaveLength(2);
        expect(await legacy.all()).toEqual([]);
        await backend.stop();
    });

    it('the first refusal stops it for good: the rest stay on this device, usable, never tried again', async () => {
        const { backend, store } = await withToasts();
        const legacy = await before(3);
        const { g, transfer } = onShelf(store, legacy);
        const put = transfer.put.getMockImplementation()!;
        transfer.put.mockImplementationOnce(put).mockRejectedValueOnce(new Error('shared put_blob: storage full: resource-constraint'));
        await g.migrate();
        expect(JSON.parse(localStorage.getItem(GIFS_MOVED_KEY)!)).toEqual({ acc: ACC, state: 'stopped' });
        expect(await legacy.all()).toHaveLength(2);
        const list = g.list(ACC);
        expect(list.map((x) => [x.name, !!x.local, x.state])).toEqual([
            ['old2.gif', true, 'ready'],
            ['old1.gif', true, 'ready'],
            ['old0.gif', false, 'ready'],
        ]);
        await g.migrate();
        expect(transfer.put).toHaveBeenCalledTimes(2);
        // One left here is removed from this device.
        await g.remove(ACC, list[0]!.id);
        expect(await legacy.all()).toHaveLength(1);
        await backend.stop();
    });

    it("never removes the account's own saved items to make room: a full pool stops it, the rest stay here", async () => {
        const { backend, store } = await withToasts();
        for (let n = 0; n < 18; n++) {
            const id = (n + 1).toString(16).padStart(2, '0').repeat(32);
            const parts = Array.from({ length: 50 }, (_, i) => `${id.slice(0, 56)}${i.toString(16).padStart(8, '0')}`);
            await syncStore(store).set(ACC, `gif/${id}`, { name: `${n}.gif`, type: 'image/gif', size: 1, width: 1, height: 1, added: 1000 + n, key: 'a'.repeat(64), iv: 'b'.repeat(24), parts });
        }
        const legacy = await before(2);
        const { g, transfer } = onShelf(store, legacy);
        await g.migrate();
        expect(JSON.parse(localStorage.getItem(GIFS_MOVED_KEY)!)).toEqual({ acc: ACC, state: 'stopped' });
        expect(transfer.put).not.toHaveBeenCalled();
        expect(await legacy.all()).toHaveLength(2);
        expect(g.list(ACC).filter((x) => !x.local)).toHaveLength(18);
        await backend.stop();
    });

    it('a store local to this device (no OMEMO): they move into its list, nothing goes up', async () => {
        const { backend, store } = await withToasts();
        vi.spyOn(store.api.wire.sync, 'status').mockResolvedValue({ state: 'local', bytes: 0, entries: 0 } as never);
        const legacy = await before(2);
        const { g, transfer } = onShelf(store, legacy);
        await g.migrate();
        expect(transfer.put).not.toHaveBeenCalled();
        expect(g.list(ACC).map((x) => x.state)).toEqual(['ready', 'ready']);
        expect(await legacy.all()).toEqual([]);
        await backend.stop();
    });
});

describe('a GIF on the wire', () => {
    it('the pin is read for send_file -animation; while it lacks it the file goes unmarked', async () => {
        const { backend, store, frames } = await onMock();
        expect(store.api.sendFileAnimation).toBe(SEND_FILE_ANIMATION);
        store.api.sendFileAnimation = false;
        await onShelf(store).g.sendFileAsGif(ACC, PAVEL, new File(['GIF89a'], 'cat.gif', { type: 'image/gif' }));
        await waitUntil(() => frames('message', 'send_file').length > 0);
        expect(frames('message', 'send_file')[0]).toMatchObject({ acc: ACC, chat: PAVEL, mime: 'image/gif', name: 'cat.gif' });
        expect(frames('message', 'send_file')[0]).not.toHaveProperty('animation');
        await backend.stop();
    });

    it('sends a saved GIF with animation 1, and the mock reads it back as kind animation', async () => {
        const { backend, store, frames } = await onMock();
        store.api.sendFileAnimation = true;
        await syncStore(store).ready();
        const { g } = onShelf(store);
        vi.spyOn(store, 'attachmentBytes').mockResolvedValue(new TextEncoder().encode('webm'));
        await g.saveFromMessage(ACC, { url: 'https://x/dog.webm', name: 'dog.webm', mime: 'video/webm' });
        await g.sendGif(ACC, PAVEL, g.list(ACC)[0]!.id);
        await waitUntil(() => frames('message', 'send_file').length > 0);
        expect(frames('message', 'send_file')[0]).toMatchObject({ acc: ACC, chat: PAVEL, mime: 'video/webm', name: 'dog.webm', animation: 1 });
        await waitUntil(() => store.state.messages.some((m) => m.content?.attachments?.[0]?.name === 'dog.webm' && !!m.content.attachments[0].url));
        const row = store.state.messages.find((m) => m.content?.attachments?.[0]?.name === 'dog.webm')!;
        expect(row.content!.attachments![0]!.kind).toBe('animation');
        await expect(g.sendGif(ACC, PAVEL, 'nope')).rejects.toThrow('This GIF is no longer saved.');
        await backend.stop();
    });
});

describe("the Media sheet's GIFs tab on this store", () => {
    afterEach(() => localStorage.removeItem(MEDIA_TAB_KEY));

    /** The sheet over the open chat, on the GIFs tab. */
    async function tab(store: Store) {
        localStorage.setItem(MEDIA_TAB_KEY, 'gifs');
        const el = document.createElement('aim-media-sheet') as AimMediaSheet;
        el.store = store;
        el.acc = ACC;
        el.jid = PAVEL;
        el.floating = true;
        document.body.appendChild(el);
        await el.updateComplete;
        return el;
    }
    const cells = (el: AimMediaSheet) => [...el.shadowRoot!.querySelectorAll<HTMLButtonElement>('.grid button.gif')];

    it('shows a GIF kept with Save GIF, and a tap on it sends it with animation 1 (the pin takes it)', async () => {
        const { backend, store, frames } = await onMock();
        expect(SEND_FILE_ANIMATION).toBe(true);
        vi.spyOn(store, 'attachmentBytes').mockResolvedValue(new Uint8Array([1, 2, 3, 4]));
        await syncStore(store).ready();
        const { g } = onShelf(store);
        const el = await tab(store);
        expect(cells(el)).toEqual([]);
        menuItems('message', { acc: ACC, chat: { jid: PAVEL } as never, message: webmGif() }, store)
            .find((i) => i.label === 'Save GIF')!
            .run!();
        // The entry is in the store (sync set tells it at once) before this
        // device holds the bytes: the cell is drawn "loading" first, and a
        // tap on that one sends nothing. The tap waits for the cell drawn ready.
        await waitUntil(() => g.list(ACC).length === 1);
        await waitUntil(() => cells(el)[0]?.dataset.state === 'ready');
        expect(cells(el).map((c) => c.getAttribute('aria-label'))).toEqual(['dog.webm']);
        cells(el)[0]!.click();
        await waitUntil(() => frames('message', 'send_file').length > 0);
        expect(frames('message', 'send_file')[0]).toMatchObject({ acc: ACC, chat: PAVEL, mime: 'video/webm', name: 'dog.webm', animation: 1 });
        await backend.stop();
    });

    it('Pick a file… sends the picked GIF with animation 1', async () => {
        const { backend, store, frames } = await onMock();
        await syncStore(store).ready();
        onShelf(store);
        const el = await tab(store);
        const input = el.shadowRoot!.querySelector<HTMLInputElement>('input[type="file"]')!;
        const file = new File(['GIF89a'], 'cat.gif', { type: 'image/gif' });
        Object.defineProperty(input, 'files', { value: [file], configurable: true });
        input.dispatchEvent(new Event('change'));
        await waitUntil(() => frames('message', 'send_file').length > 0);
        expect(frames('message', 'send_file')[0]).toMatchObject({ acc: ACC, chat: PAVEL, mime: 'image/gif', name: 'cat.gif', animation: 1 });
        await backend.stop();
    });
});

describe('Save GIF in the message menu', () => {
    const chat = { jid: PAVEL } as never;
    const labels = (m: Message, store: Store) => menuItems('message', { acc: ACC, chat, message: m }, store).map((i) => i.label);

    it('is offered for a GIF picture and a clip marked a GIF, never for a plain video or picture', async () => {
        const { backend, store } = await onMock();
        expect(labels(gifPicture(), store)).toContain('Save GIF');
        expect(labels(webmGif(), store)).toContain('Save GIF');
        expect(labels({ ...mp4Gif(), is_outgoing: true }, store)).toContain('Save GIF');
        expect(labels(plainVideo(), store)).not.toContain('Save GIF');
        expect(labels(png(), store)).not.toContain('Save GIF');
        expect(labels({ ...gifPicture(), retracted: true }, store)).not.toContain('Save GIF');
        expect(savableGif({ url: '', kind: 'animation', mime: 'video/mp4', type: 'file' })).toBe(false);
        await backend.stop();
    });

    it('follows the menu scope: on the GIF itself, offered; on the words, not (#143)', async () => {
        const { backend, store } = await onMock();
        const scoped = (m: Message, scope: { file?: number; text?: boolean }) =>
            menuItems('message', { acc: ACC, chat, message: m, ...scope }, store).map((i) => i.label);
        expect(scoped(gifPicture(), { file: 0 })).toContain('Save GIF');
        expect(scoped(gifPicture(), { text: true })).not.toContain('Save GIF');
        expect(scoped(png(), { file: 0 })).not.toContain('Save GIF');
        await backend.stop();
    });

    it('keeps the bytes the message carries', async () => {
        const { backend, store } = await onMock();
        const bytes = vi.spyOn(store, 'attachmentBytes').mockResolvedValue(new Uint8Array([1, 2, 3]));
        await syncStore(store).ready();
        const { g } = onShelf(store);
        menuItems('message', { acc: ACC, chat, message: webmGif() }, store)
            .find((i) => i.label === 'Save GIF')!
            .run!();
        await waitUntil(() => g.list(ACC).length === 1);
        expect(bytes).toHaveBeenCalledWith('https://x/dog.webm');
        expect(g.list(ACC)[0]).toMatchObject({ name: 'dog.webm', mime: 'video/webm', bytes: 3, width: 320, height: 240 });
        await backend.stop();
    });
});

describe('a GIF drawn', () => {

    async function draw(m: Message, transfers: Record<string, Transfer>) {
        vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
        const el = document.createElement('aim-message-row') as AimMessageRow;
        el.message = m;
        el.transfers = transfers;
        // "GIF autoplay" on, where a tap opens the viewer (off: gif-autoplay.test.ts).
        el.autoplayGifs = true;
        document.body.appendChild(el);
        await el.updateComplete;
        await el.shadowRoot!.querySelector<HTMLElement & { updateComplete: Promise<unknown> }>('aim-gif')?.updateComplete;
        return el.shadowRoot!;
    }

    it('a GIF picture is the picture itself: no controls, no length, a tap opens it', async () => {
        const root = await draw(gifPicture(), { 'https://x/cat.gif': done('blob:cat') });
        const img = root.querySelector<HTMLElement & { src: string; paused: boolean }>('aim-gif-frame.shot')!;
        expect(img.getAttribute('src')).toBe('blob:cat');
        expect(img.paused).toBe(false);
        expect(root.querySelector('video, [controls], .clip-meta')).toBeNull();
        const opened = vi.fn();
        root.host.addEventListener('open-attachment', (e) => opened((e as CustomEvent).detail));
        img.click();
        expect(opened).toHaveBeenCalledWith({ url: 'https://x/cat.gif', mime: 'image/gif', kind: 'image' });
    });

    for (const [what, m, url] of [
        ['a silent webm', webmGif, 'https://x/dog.webm'],
        ['a silent mp4', mp4Gif, 'https://x/owl.mp4'],
    ] as const) {
        it(`${what} marked a GIF plays muted and looping, no controls, no length; a tap opens it`, async () => {
            const root = await draw(m(), { [url]: done('blob:clip') });
            const v = root.querySelector<HTMLVideoElement>('video.clip.animation')!;
            expect(v.muted).toBe(true);
            expect(v.hasAttribute('controls')).toBe(false);
            expect(root.querySelector('.clip-meta, .play')).toBeNull();
            const opened = vi.fn();
            root.host.addEventListener('open-attachment', (e) => opened((e as CustomEvent).detail));
            v.click();
            expect(opened).toHaveBeenCalledWith(expect.objectContaining({ url, kind: 'video' }));
        });
    }

    it('the viewer plays a GIF clip muted and looping with no controls; a plain video keeps them', async () => {
        const m = webmGif();
        const gif = viewerItem(m, m.content!.attachments![0]!, PAVEL, 'k0')!;
        const plain = viewerItem(plainVideo(), plainVideo().content!.attachments![0]!, PAVEL, 'k1')!;
        expect(gif.animation).toBe(true);
        expect(plain.animation).toBeUndefined();
        vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
        const ui = new Ui();
        const store = {
            state: { messages: [], openChat: PAVEL },
            ui,
            openAttachment: vi.fn(async (u: string) => `blob:${u}`),
            closeAttachment: vi.fn(),
        } as unknown as Store;
        const el = document.createElement('aim-media-viewer') as AimMediaViewer;
        el.store = store;
        el.items = [gif, plain] as ViewerItem[];
        el.index = 0;
        document.body.appendChild(el);
        await waitUntil(() => !!el.shadowRoot?.querySelector('video.movie'));
        const v = el.shadowRoot!.querySelector<HTMLVideoElement>('video.movie')!;
        expect(v.classList.contains('animation')).toBe(true);
        expect(v.muted).toBe(true);
        expect(v.hasAttribute('controls')).toBe(false);
        expect(v.hasAttribute('autoplay')).toBe(true);
        v.currentTime = 1;
        v.dispatchEvent(new Event('ended'));
        expect(v.currentTime).toBe(0);
        el.go(1);
        await waitUntil(() => !el.shadowRoot!.querySelector('video.movie.animation') && !!el.shadowRoot!.querySelector('video.movie'));
        expect(el.shadowRoot!.querySelector('video.movie')!.hasAttribute('controls')).toBe(true);
    });
});
