// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import type { Args } from '../src/protocol/frames.js';
import type { Message, Transfer } from '../src/protocol/model.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { attachment, media } from '../src/protocol/mock/fixtures.js';
import { SEND_FILE_ANIMATION } from '../src/protocol/api.js';
import { memoryShelf } from '../src/state/gif-shelf.js';
import { gifs } from '../src/state/gifs.js';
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

/** A store stand-in for the GIF store alone: its bytes by url, its toasts. */
function fakeStore() {
    const ui = new Ui();
    const toast = vi.spyOn(ui, 'toast');
    const features = new Map<string, unknown>();
    const store = {
        state: { activeAccount: ACC, openChat: PAVEL },
        ui,
        attachmentBytes: vi.fn(async (url: string) => new TextEncoder().encode(`bytes of ${url}`)),
        sendFile: vi.fn(),
        feature<T>(key: string, make: (s: unknown) => T): T {
            if (!features.has(key)) features.set(key, make(store));
            return features.get(key) as T;
        },
    };
    return { store: store as unknown as Store & typeof store, toast };
}

afterEach(() => {
    document.body.innerHTML = '';
    vi.restoreAllMocks();
});

describe('the saved GIFs', () => {
    it('keeps a GIF from a message, newest first, once per bytes, and removes one', async () => {
        const { store, toast } = fakeStore();
        const g = gifs(store, memoryShelf());
        expect(g.list()).toEqual([]);
        await g.saveFromMessage({ url: 'https://x/a.webm', name: 'a.webm', mime: 'video/webm', width: 320, height: 240 });
        await g.saveFromMessage({ url: 'https://x/b.gif', name: 'b.gif', mime: 'image/gif' });
        expect(toast).toHaveBeenLastCalledWith('GIF saved');
        let list = g.list();
        expect(list.map((x) => x.name)).toEqual(['b.gif', 'a.webm']);
        expect(list[1]).toMatchObject({ mime: 'video/webm', width: 320, height: 240, bytes: 'bytes of https://x/a.webm'.length });
        expect(list[0]!.src).toMatch(/^blob:/);
        // The same bytes again: one GIF, moved to the front.
        await g.saveFromMessage({ url: 'https://x/a.webm', name: 'a.webm', mime: 'video/webm' });
        list = g.list();
        expect(list.map((x) => x.name)).toEqual(['a.webm', 'b.gif']);
        await g.remove(list[0]!.id);
        expect(g.list().map((x) => x.name)).toEqual(['b.gif']);
    });

    it('is read from the shelf it was kept on', async () => {
        const shelf = memoryShelf();
        await shelf.put({ id: 'old', name: 'old.gif', mime: 'image/gif', bytes: 1, added: 1, blob: new Blob(['x'], { type: 'image/gif' }) });
        await shelf.put({ id: 'new', name: 'new.gif', mime: 'image/gif', bytes: 1, added: 2, blob: new Blob(['y'], { type: 'image/gif' }) });
        const { store } = fakeStore();
        const g = gifs(store, shelf);
        const told = vi.fn();
        g.subscribe(told);
        expect(g.list()).toEqual([]);
        await waitUntil(() => g.list().length === 2);
        expect(told).toHaveBeenCalled();
        expect(g.list().map((x) => x.id)).toEqual(['new', 'old']);
    });

    it('keeps 200 at most: the oldest goes and the user is told', async () => {
        const { store, toast } = fakeStore();
        const shelf = memoryShelf();
        const g = gifs(store, shelf);
        let now = 1_000;
        vi.spyOn(Date, 'now').mockImplementation(() => ++now);
        for (let i = 0; i < 200; i++) await g.saveFromMessage({ url: `https://x/${i}.gif`, name: `${i}.gif`, mime: 'image/gif' });
        expect(g.list()).toHaveLength(200);
        expect(toast).not.toHaveBeenCalledWith('The oldest saved GIF was removed to make room.', 4000);
        await g.saveFromMessage({ url: 'https://x/200.gif', name: '200.gif', mime: 'image/gif' });
        const list = g.list();
        expect(list).toHaveLength(200);
        expect(list[0]!.name).toBe('200.gif');
        expect(list.some((x) => x.name === '0.gif')).toBe(false);
        expect(await shelf.all()).toHaveLength(200);
        expect(toast).toHaveBeenCalledWith('The oldest saved GIF was removed to make room.', 4000);
    });

    it('says why a GIF could not be kept', async () => {
        const { store, toast } = fakeStore();
        store.attachmentBytes.mockRejectedValueOnce(new Error('gone'));
        await gifs(store, memoryShelf()).saveFromMessage({ url: 'https://x/a.gif', mime: 'image/gif' });
        expect(toast).toHaveBeenCalledWith('Could not save the GIF: gone', 5000);
    });

    it('refuses a file that is no GIF in words, and types one by its extension', async () => {
        const { store, toast } = fakeStore();
        const g = gifs(store, memoryShelf());
        await g.sendFileAsGif(ACC, PAVEL, new File(['x'], 'notes.txt', { type: 'text/plain' }));
        await g.sendFileAsGif(ACC, PAVEL, new File(['x'], 'clip.mov', { type: 'video/quicktime' }));
        expect(store.sendFile).not.toHaveBeenCalled();
        expect(toast).toHaveBeenCalledWith('A GIF is a .gif, .webm or .mp4 file.', 4000);
        await g.sendFileAsGif(ACC, PAVEL, new File(['x'], 'clip.webm'));
        const [files, opts] = store.sendFile.mock.calls[0]!;
        expect((files as File[])[0]!.type).toBe('video/webm');
        expect(opts).toEqual({ animation: true });
    });
});

describe('a GIF on the wire', () => {
    it('the pin is read for send_file -animation; while it lacks it the file goes unmarked', async () => {
        const { backend, store, frames } = await onMock();
        expect(store.api.sendFileAnimation).toBe(SEND_FILE_ANIMATION);
        store.api.sendFileAnimation = false;
        await gifs(store, memoryShelf()).sendFileAsGif(ACC, PAVEL, new File(['GIF89a'], 'cat.gif', { type: 'image/gif' }));
        await waitUntil(() => frames('message', 'send_file').length > 0);
        expect(frames('message', 'send_file')[0]).toMatchObject({ acc: ACC, chat: PAVEL, mime: 'image/gif', name: 'cat.gif' });
        expect(frames('message', 'send_file')[0]).not.toHaveProperty('animation');
        await backend.stop();
    });

    it('sends a saved GIF with animation 1, and the mock reads it back as kind animation', async () => {
        const { backend, store, frames } = await onMock();
        store.api.sendFileAnimation = true;
        const shelf = memoryShelf();
        await shelf.put({ id: 'g1', name: 'dog.webm', mime: 'video/webm', bytes: 4, added: 1, blob: new Blob(['webm'], { type: 'video/webm' }) });
        const g = gifs(store, shelf);
        await g.sendGif(ACC, PAVEL, 'g1');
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
        const g = gifs(store, memoryShelf());
        const el = await tab(store);
        expect(cells(el)).toEqual([]);
        menuItems('message', { acc: ACC, chat: { jid: PAVEL } as never, message: webmGif() }, store)
            .find((i) => i.label === 'Save GIF')!
            .run!();
        await waitUntil(() => g.list().length === 1);
        await el.updateComplete;
        expect(cells(el).map((c) => c.getAttribute('aria-label'))).toEqual(['dog.webm']);
        cells(el)[0]!.click();
        await waitUntil(() => frames('message', 'send_file').length > 0);
        expect(frames('message', 'send_file')[0]).toMatchObject({ acc: ACC, chat: PAVEL, mime: 'video/webm', name: 'dog.webm', animation: 1 });
        await backend.stop();
    });

    it('Pick a file… sends the picked GIF with animation 1', async () => {
        const { backend, store, frames } = await onMock();
        gifs(store, memoryShelf());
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
        const g = gifs(store, memoryShelf());
        menuItems('message', { acc: ACC, chat, message: webmGif() }, store)
            .find((i) => i.label === 'Save GIF')!
            .run!();
        await waitUntil(() => g.list().length === 1);
        expect(bytes).toHaveBeenCalledWith('https://x/dog.webm');
        expect(g.list()[0]).toMatchObject({ name: 'dog.webm', mime: 'video/webm', bytes: 3, width: 320, height: 240 });
        await backend.stop();
    });
});

describe('a GIF drawn', () => {

    async function draw(m: Message, transfers: Record<string, Transfer>) {
        vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
        const el = document.createElement('aim-message-row') as AimMessageRow;
        el.message = m;
        el.transfers = transfers;
        // "Play GIFs automatically" on, where a tap opens the viewer (off: gif-autoplay.test.ts).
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
