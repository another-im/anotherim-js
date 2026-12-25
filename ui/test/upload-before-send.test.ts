// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { Store } from '../src/state/store.js';
import { drafts } from '../src/state/drafts.js';
import { askPlainRoomFiles } from '../src/state/plain-room-files.js';
import { waitUntil } from './timing.js';

/*
 * Issue #259 (from libtacky issue #79): a tray's file went up the moment it
 * was attached, and only Send asked "Send this file unencrypted?", so a No
 * left the file, in the clear, on the server. Now a file goes up ahead of
 * Send only where libtacky says it goes up encrypted (`message
 * upload_encrypt`); a file of a chat in the clear waits for Send and for
 * its question, and the chat's mode is read again at Send.
 */

const PAVEL = 'pavel@another.im';
const ROOM = 'tacky@conference.another.im';

/** The page's own PUTs (a browser's lane). */
const puts: string[] = [];
vi.mock('../src/protocol/http.js', async (orig) => ({
    ...(await orig<typeof import('../src/protocol/http.js')>()),
    httpPut: vi.fn(async (url: string, body: Blob | ArrayBuffer, opts: { onProgress?: (p: { loaded: number; total: number }) => void } = {}) => {
        puts.push(url);
        const total = body instanceof Blob ? body.size : body.byteLength;
        await new Promise((r) => setTimeout(r, 10));
        opts.onProgress?.({ loaded: total, total });
    }),
}));

let running: Backend | null = null;

afterEach(async () => {
    vi.restoreAllMocks();
    await running?.stop();
    running = null;
});

/** Every request that puts bytes on a server, or asks for a slot to: what the backend saw. */
const UPLOADS = new Set(['message.upload_file', 'message.upload_slot', 'file.upload', 'file.slot']);

async function open(hostUploads = true) {
    puts.length = 0;
    const transport = new MockTransport({ autoScript: false, hostUploads });
    transport.stageMs = 20;
    const backend = new Backend(transport, { timeoutMs: 4000 });
    running = backend;
    await backend.start();
    const store = new Store(backend);
    await store.begin();
    const uploads: Array<{ call: string; chat: string; encrypt?: boolean }> = [];
    const sent: Array<Record<string, unknown>> = [];
    const request = backend.request.bind(backend);
    backend.request = ((m: string, n: string, a: Record<string, unknown> = {}) => {
        const call = `${m}.${n}`;
        const answer = request(m, n, a as never);
        if (UPLOADS.has(call)) {
            const row: { call: string; chat: string; encrypt?: boolean } = { call, chat: String(a.chat ?? '') };
            uploads.push(row);
            void Promise.resolve(answer).then(
                (r) => {
                    if (r && typeof r === 'object' && 'encrypt' in r) row.encrypt = !!(r as { encrypt: unknown }).encrypt;
                },
                () => undefined,
            );
        }
        if (call === 'message.send_file') sent.push({ n, ...a });
        return answer;
    }) as typeof backend.request;
    const notify = backend.notify.bind(backend);
    backend.notify = (m, n, a) => {
        if (m === 'message' && (n === 'send_album' || n === 'send_file')) sent.push({ n, ...(a as object) });
        notify(m, n, a);
    };
    const acc = store.state.activeAccount;
    const d = drafts(store);
    const tile = (jid: string) => d.get(acc, jid).tray.at(-1)!.id;
    const setOmemo = (jid: string, value: boolean) => backend.request('omemo', 'set_enabled', { acc, jid, value });
    return { transport, backend, store, acc, d, sent, uploads, tile, setOmemo };
}

const pic = (name = 'a.png') => new File(['abcdefgh'], name, { type: 'image/png' });
const settle = () => new Promise((r) => setTimeout(r, 150));

describe('a file attached in a chat in the clear', () => {
    it('is not put up before Send: no slot, no upload, no ring on its tile', async () => {
        const { transport, store, acc, d, uploads, tile, setOmemo } = await open();
        await setOmemo(PAVEL, false);
        await store.openChat(PAVEL);
        d.attach(acc, PAVEL, [pic('a.png'), pic('b.png')]);
        const id = tile(PAVEL);
        await settle();
        expect(uploads).toEqual([]);
        expect(transport.stagedCalls).toEqual([]);
        expect(store.state.staged[id]).toBeUndefined();
    });

    it('a declined "Send unencrypted?" leaves nothing on the server; a Yes uploads it at Send', async () => {
        const { store, acc, d, sent, uploads, setOmemo } = await open();
        await setOmemo(PAVEL, false);
        await store.openChat(PAVEL);
        d.attach(acc, PAVEL, [pic()]);
        await settle();
        const confirm = vi.spyOn(store.ui, 'confirm').mockResolvedValue(false);
        // The composer's Send: the question first (its `fileGate`).
        expect(await askPlainRoomFiles(store, acc, PAVEL, 1)).toBe(false);
        expect(confirm).toHaveBeenCalledTimes(1);
        await settle();
        expect(uploads).toEqual([]);
        expect(d.get(acc, PAVEL).tray.length).toBe(1);
        // Asked again and answered Yes: it goes up now, by its path, as libtacky decides.
        confirm.mockResolvedValue(true);
        expect(await askPlainRoomFiles(store, acc, PAVEL, 1)).toBe(true);
        d.send(acc, PAVEL);
        await waitUntil(() => sent.length === 1);
        expect(sent[0]!.url ?? '').toBe('');
        expect(String(sent[0]!.path)).not.toBe('');
        expect(uploads.filter((u) => u.call === 'message.upload_file')).toEqual([]);
    });

    it('removed before Send was never put up', async () => {
        const { store, acc, d, sent, uploads, tile, setOmemo } = await open();
        await setOmemo(PAVEL, false);
        await store.openChat(PAVEL);
        d.attach(acc, PAVEL, [pic()]);
        d.unattach(acc, PAVEL, tile(PAVEL));
        await settle();
        expect(uploads).toEqual([]);
        expect(sent).toEqual([]);
    });

    it('in a browser: no slot asked and no PUT before Send', async () => {
        const { store, acc, d, sent, uploads, setOmemo } = await open(false);
        await setOmemo(PAVEL, false);
        await store.openChat(PAVEL);
        d.attach(acc, PAVEL, [pic()]);
        await settle();
        expect(puts).toEqual([]);
        expect(uploads).toEqual([]);
        d.send(acc, PAVEL);
        await waitUntil(() => sent.length === 1);
        // Put up at Send, in the clear as the chat is.
        expect(puts.length).toBe(1);
        expect(String(sent[0]!.url)).toMatch(/^https?:\/\//);
    });

    it('is read again at Send: a chat that turned to OMEMO meanwhile sends it encrypted', async () => {
        const { store, acc, d, sent, uploads, setOmemo } = await open(false);
        await setOmemo(PAVEL, false);
        await store.openChat(PAVEL);
        d.attach(acc, PAVEL, [pic()]);
        await settle();
        expect(uploads).toEqual([]);
        await setOmemo(PAVEL, true);
        d.send(acc, PAVEL);
        await waitUntil(() => sent.length === 1);
        expect(String(sent[0]!.url)).toMatch(/^aesgcm:\/\//);
    });
});

describe('a file attached in a chat under OMEMO', () => {
    it('goes up ahead of Send, encrypted', async () => {
        const { transport, store, acc, d, uploads, tile } = await open();
        await store.openChat(PAVEL);
        d.attach(acc, PAVEL, [pic()]);
        const id = tile(PAVEL);
        await waitUntil(() => store.state.staged[id]?.state === 'done');
        expect(transport.stagedCalls.length).toBe(1);
        expect(uploads).toEqual([{ call: 'message.upload_file', chat: PAVEL, encrypt: true }]);
    });

    it('in a browser goes only into a slot that encrypts', async () => {
        const { store, acc, d, sent, tile } = await open(false);
        await store.openChat(PAVEL);
        d.attach(acc, PAVEL, [pic()]);
        await waitUntil(() => store.state.staged[tile(PAVEL)]?.state === 'done');
        expect(puts.length).toBe(1);
        d.send(acc, PAVEL);
        await waitUntil(() => sent.length === 1);
        expect(String(sent[0]!.url)).toMatch(/^aesgcm:\/\//);
    });

    it('whose files turn to the clear while it is copied is not put up', async () => {
        const { transport, store, acc, d, uploads, tile } = await open();
        await store.openChat(PAVEL);
        // Under OMEMO when it is staged, in the clear just before the upload.
        const real = store.api.messageUploadEncrypt.bind(store.api);
        let asked = 0;
        vi.spyOn(store.api, 'messageUploadEncrypt').mockImplementation(async (a, c) => (++asked <= 2 ? real(a, c) : false));
        d.attach(acc, PAVEL, [pic()]);
        const id = tile(PAVEL);
        await waitUntil(() => asked >= 3);
        await settle();
        expect(transport.stagedCalls).toEqual([]);
        expect(uploads).toEqual([]);
        expect(store.state.staged[id]).toBeUndefined();
    });
});

describe('an early upload that libtacky itself refuses', () => {
    it('asks for an encrypted upload only, and a chat that turned to the clear after our last look gets no file and no failed tile', async () => {
        const { transport, store, acc, d, tile, setOmemo } = await open();
        await setOmemo(PAVEL, false);
        await store.openChat(PAVEL);
        // The page is told the chat is under OMEMO every time it asks; libtacky knows better at the upload.
        vi.spyOn(store.api, 'messageUploadEncrypt').mockImplementation(async () => true);
        d.attach(acc, PAVEL, [pic()]);
        const id = tile(PAVEL);
        await waitUntil(() => transport.stagedCalls.length > 0);
        await settle();
        expect(transport.stagedCalls.map((c) => c.encrypt)).toEqual([true]);
        expect(store.state.staged[id]).toBeUndefined();
    });
});

describe('its refusals told by code (libtacky 1.5.0), whatever the words', () => {
    it.each(['TACKY MESSAGE UPLOAD_CLEAR', 'MESSAGE UPLOAD_FILE ROUTE'])('%s: no failed tile, the file goes at Send as ever', async (code) => {
        const { store, acc, d, tile } = await open();
        await store.backend.request('mock', 'fail', { method: 'message.upload_file', reason: 'не загружено', detail: { code } });
        await store.openChat(PAVEL);
        const asked = vi.spyOn(store.api, 'messageUploadFile');
        d.attach(acc, PAVEL, [pic()]);
        const id = tile(PAVEL);
        await waitUntil(() => asked.mock.calls.length > 0);
        await settle();
        expect(store.state.staged[id]).toBeUndefined();
    });

    it('another refusal is a failed tile with its words', async () => {
        const { store, acc, d, tile } = await open();
        await store.backend.request('mock', 'fail', { method: 'message.upload_file', reason: 'UPLOAD_CLEAR нельзя', detail: { condition: 'forbidden', type: 'auth' } });
        await store.openChat(PAVEL);
        d.attach(acc, PAVEL, [pic()]);
        const id = tile(PAVEL);
        await waitUntil(() => store.state.staged[id]?.state === 'failed');
        expect(store.state.staged[id]!.error).toBe('Not allowed (UPLOAD_CLEAR нельзя)');
    });
});

describe('a file attached in a members-only room that opens while the draft waits', () => {
    it('goes up encrypted, is asked about at Send, and a No uploads nothing in the clear', async () => {
        const { transport, store, acc, d, sent, uploads, tile, setOmemo } = await open();
        await store.openChat(ROOM);
        d.attach(acc, ROOM, [pic()]);
        await waitUntil(() => store.state.staged[tile(ROOM)]?.state === 'done');
        expect(uploads).toEqual([{ call: 'message.upload_file', chat: ROOM, encrypt: true }]);
        // The room stops being end-to-end encrypted (members-only off).
        await setOmemo(ROOM, false);
        const confirm = vi.spyOn(store.ui, 'confirm').mockResolvedValue(false);
        expect(await askPlainRoomFiles(store, acc, ROOM, 1)).toBe(false);
        expect(confirm).toHaveBeenCalledTimes(1);
        await settle();
        expect(uploads.length).toBe(1);
        expect(sent).toEqual([]);
        // A Yes: the encrypted url is not sent into the open room; it goes up again at Send, not asked about twice.
        confirm.mockResolvedValue(true);
        expect(await askPlainRoomFiles(store, acc, ROOM, 1)).toBe(true);
        d.send(acc, ROOM);
        await waitUntil(() => sent.length === 1);
        expect(sent[0]!.url ?? '').toBe('');
        expect(String(sent[0]!.path)).not.toBe(String(transport.stagedCalls[0]!.path));
        expect(confirm).toHaveBeenCalledTimes(2);
    });
});
