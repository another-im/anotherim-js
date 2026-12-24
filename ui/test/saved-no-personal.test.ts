// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { Store } from '../src/state/store.js';
import { drafts } from '../src/state/drafts.js';
import { hiddenSlotName } from '../src/state/uploads.js';
import { waitUntil } from './timing.js';

/*
 * Issue #192: since libtacky 1.3.0-rc8 a personal upload is refused when the
 * server offers no personal storage ({TACKY FILE NO_PERSONAL_STORAGE}), and
 * libtacky makes every file for the chat with oneself a personal one, so on
 * another.im (no storage service) nothing could be sent to Saved messages,
 * voice notes included. The owner's ruling (2026-12-02): Saved messages use
 * the normal HTTP upload. So their files go to the upload service, as a file
 * for any other chat does and as it did up to 0.9.0-beta12: where the backend
 * uploads (the shells) by `file upload` and the url, where the page does
 * (a browser) by `message upload_slot`, as any chat's, and its own PUT; libtacky's
 * personal upload is never asked. The mock refuses Saved messages' personal
 * uploads as libtacky does (`mock.noPersonalStorage`), so a send that asked
 * one would fail here.
 */

const SELF = 'ann@another.im';

/** The page's own PUTs (a browser's lane). */
const puts: string[] = [];
vi.mock('../src/protocol/http.js', async (orig) => ({
    ...(await orig<typeof import('../src/protocol/http.js')>()),
    httpPut: vi.fn(async (url: string, body: Blob | ArrayBuffer, opts: { onProgress?: (p: { loaded: number; total: number }) => void } = {}) => {
        puts.push(url);
        const total = body instanceof Blob ? body.size : body.byteLength;
        opts.onProgress?.({ loaded: total, total });
    }),
}));

let running: Backend | null = null;

afterEach(async () => {
    await running?.stop();
    running = null;
    puts.length = 0;
});

async function open({ hostUploads = true, storage = false } = {}) {
    const transport = new MockTransport({ autoScript: false, hostUploads });
    transport.stageMs = 30;
    const backend = new Backend(transport, { timeoutMs: 4000 });
    running = backend;
    await backend.start();
    // The mock's server has none by default, as another.im; `storage` gives it one.
    await backend.request('mock', 'noPersonalStorage', { on: storage ? 0 : 1 });
    const store = new Store(backend);
    await store.begin();
    await store.openChat(SELF);
    const calls: Array<{ m: string; n: string; a: Record<string, unknown> }> = [];
    const notify = backend.notify.bind(backend);
    backend.notify = (m, n, a) => {
        calls.push({ m, n, a: { ...(a as object) } });
        notify(m, n, a);
    };
    const request = backend.request.bind(backend);
    backend.request = ((m: string, n: string, a: Record<string, unknown> = {}) => {
        calls.push({ m, n, a: { ...a } });
        return request(m, n, a as never);
    }) as typeof backend.request;
    const sends = () => calls.filter((c) => c.m === 'message' && (c.n === 'send_file' || c.n === 'send_album')).map((c) => c.a);
    const asked = (m: string, n: string) => calls.filter((c) => c.m === m && c.n === n).map((c) => c.a);
    return { transport, backend, store, acc: store.state.activeAccount, sends, asked };
}

const pic = (name = 'a.png') => new File(['abcdefgh'], name, { type: 'image/png' });
const voice = () => new Blob([new Uint8Array(64).fill(7)], { type: 'audio/webm' });

/** The page's rows gone (the backend's took over) or failed. */
async function settled(store: Store) {
    await waitUntil(() => store.state.uploads.length === 0 || store.state.uploads.every((u) => !!u.error));
}

describe('Saved messages on a server with no personal storage, where the backend uploads (the shells)', () => {
    it('a voice note goes up to the upload service and is sent by its url, never by a path libtacky refuses', async () => {
        const { store, sends, asked } = await open();
        store.sendVoice(voice(), 2300);
        await waitUntil(() => sends().length === 1);
        const s = sends()[0]!;
        expect(s.chat).toBe(SELF);
        expect(String(s.url)).toMatch(/mock-upload\/voice-message-.*\.webm$/);
        expect(s.kind).toBe('voice');
        expect(s.duration).toBe(2300);
        // Never libtacky's personal upload: the upload service at once.
        expect(asked('message', 'upload_file')).toEqual([]);
        const up = asked('file', 'upload');
        expect(up.length).toBe(1);
        expect(up[0]!).not.toHaveProperty('personal');
        expect(Number(up[0]!.id)).toBeLessThan(0);
        await settled(store);
        expect(store.state.uploads.filter((u) => u.error)).toEqual([]);
    });

    it('a file sent goes the same way', async () => {
        const { store, sends, asked } = await open();
        store.sendFile([pic()]);
        await waitUntil(() => sends().length === 1);
        expect(String(sends()[0]!.url)).toMatch(/mock-upload\/a\.png$/);
        expect(sends()[0]!.path).toBeTruthy();
        expect(asked('file', 'upload')[0]!).not.toHaveProperty('personal');
        await settled(store);
        expect(store.state.uploads.filter((u) => u.error)).toEqual([]);
    });

    it('a file put up from the tray falls back too, and Send sends its url', async () => {
        const { store, acc, sends, asked } = await open();
        const d = drafts(store);
        d.attach(acc, SELF, [pic('b.png')]);
        const id = d.get(acc, SELF).tray.at(-1)!.id;
        await waitUntil(() => store.state.staged[id]?.state === 'done');
        expect(asked('file', 'upload')[0]!).not.toHaveProperty('personal');
        d.send(acc, SELF);
        await waitUntil(() => sends().length === 1);
        expect(String(sends()[0]!.url)).toMatch(/mock-upload\/b\.png$/);
        // Up once: Send took what went up.
        expect(asked('file', 'upload').length).toBe(1);
    });

    it('an album goes by the urls of its files', async () => {
        const { store, sends } = await open();
        store.sendAlbum([pic('c.png'), pic('d.png')], 'two');
        await waitUntil(() => sends().length === 1);
        const files = sends()[0]!.files as Array<Record<string, unknown>>;
        expect(files.map((f) => String(f.url).split('/').pop())).toEqual(['c.png', 'd.png']);
    });

    it('with a personal storage too, the normal upload: the owner\'s ruling', async () => {
        const { store, sends, asked } = await open({ storage: true });
        store.sendVoice(voice(), 1000);
        await waitUntil(() => sends().length === 1);
        expect(asked('message', 'upload_file')).toEqual([]);
        expect(asked('file', 'upload').map((a) => 'personal' in a)).toEqual([false]);
    });

    it('another chat is untouched: its file goes by its path, the backend uploading it', async () => {
        const { store, sends, asked } = await open();
        await store.openChat('pavel@another.im');
        store.sendVoice(voice(), 1000);
        await waitUntil(() => sends().length === 1);
        expect(sends()[0]!.url).toBe('');
        expect(sends()[0]!.path).toBeTruthy();
        expect(asked('message', 'upload_file')).toEqual([]);
    });
});

describe('Saved messages on a server with no personal storage, in a browser (the page uploads)', () => {
    it('a voice note and a file take a slot of the upload service, are PUT there and sent by their urls', async () => {
        const { store, sends, asked } = await open({ hostUploads: false });
        store.sendVoice(voice(), 1500);
        store.sendFile([pic('e.png')]);
        await waitUntil(() => sends().length === 2);
        // The account's own upload service, asked as for any chat: `file slot` answers text, with no address to read.
        expect(asked('file', 'slot')).toEqual([]);
        const slots = asked('message', 'upload_slot');
        expect(slots.length).toBe(2);
        expect(slots.every((s) => s.own === true && s.chat === SELF)).toBe(true);
        // Each to its slot's address.
        expect(puts.length).toBe(2);
        for (const u of puts) expect(u).toMatch(/^https?:\/\/[^/]+\/mock-upload\//);
        // Saved messages encrypt (the mock's own chat is an OMEMO one): the
        // url carries the key. The hidden name and the GCM tag's 16 bytes are libtacky's, asked with the file's own.
        expect(Number(slots.find((s) => s.name === 'e.png')!.size)).toBe(8);
        for (const s of sends()) expect(String(s.url)).toMatch(/^aesgcm:\/\/.*#[0-9a-f]+$/);
        // Each goes out when its own bytes are up: which of two uploads ends first is not this test's to say.
        expect(sends().map((s) => s.kind ?? '').sort()).toEqual(['', 'voice']);
        expect(store.state.uploads.filter((u) => u.error)).toEqual([]);
    });

    it('an album and a file put up from the tray go the same way', async () => {
        const { store, sends, asked } = await open({ hostUploads: false });
        store.sendAlbum([pic('f.png'), pic('g.png')], 'two');
        await waitUntil(() => sends().length === 1);
        const tray = pic('h.png');
        store.stageFile(store.state.activeAccount, SELF, 'tile', tray);
        await waitUntil(() => puts.length === 3);
        expect(sends().length).toBe(1);
        store.sendFile([tray]);
        await waitUntil(() => sends().length === 2);
        expect(puts.length).toBe(3);
        for (const u of puts) expect(u).toMatch(/^https?:\/\/[^/]+\/mock-upload\//);
        expect(asked('file', 'slot')).toEqual([]);
        expect(asked('message', 'upload_slot').every((s) => s.own === true)).toBe(true);
        expect(String(sends()[1]!.url)).toMatch(/^aesgcm:\/\/.*h\.png#[0-9a-f]+$/);
        expect(store.state.uploads.filter((u) => u.error)).toEqual([]);
    });
});

describe('a PUT', () => {
    it('goes to a whole address alone', async () => {
        const { httpPut } = await vi.importActual<typeof import('../src/protocol/http.js')>('../src/protocol/http.js');
        const open = vi.spyOn(XMLHttpRequest.prototype, 'open');
        for (const url of ['', '/upload/a.png', 'upload/a.png', '//', 'https://']) await expect(httpPut(url, 'x')).rejects.toThrow('Upload failed');
        expect(open).not.toHaveBeenCalled();
        open.mockRestore();
    });
});

describe('the hidden name', () => {
    it('a hidden slot name is 16 hex digits and the extension, never the name', () => {
        expect(hiddenSlotName('Holiday photo.JPG')).toMatch(/^[0-9a-f]{16}\.jpg$/);
        expect(hiddenSlotName('notes')).toMatch(/^[0-9a-f]{16}$/);
        expect(hiddenSlotName('x.not-an-ext!')).toMatch(/^[0-9a-f]{16}$/);
    });
});
