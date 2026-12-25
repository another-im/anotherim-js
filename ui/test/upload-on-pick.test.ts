// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { Store } from '../src/state/store.js';
import { drafts } from '../src/state/drafts.js';
import { waitUntil } from './timing.js';

/*
 * A file goes up the moment it is picked (the user, 2026-11-22: "when we
 * select the file from the gallery it instantly starts uploading, et
 * cetera -- look how -swift does it and do the same"): anotherim-swift's
 * ComposerTray and AttachmentService.stage. The tile shows its upload,
 * Send sends what went up (and waits for what is still going), the cross
 * stops it and its url is never sent, a failed one is tried again from its
 * tile, an album goes by its urls, and a url put up for a chat whose
 * encryption changed since is not sent: the file goes the old way. Only
 * in a chat whose file goes up encrypted (Pavel's, under OMEMO): one in
 * the clear waits for Send (issue #259, test/upload-before-send.test.ts).
 */

const PAVEL = 'pavel@another.im';

/** The page's own PUTs (a browser's lane), each told half way and then done. */
const puts: string[] = [];
vi.mock('../src/protocol/http.js', async (orig) => ({
    ...(await orig<typeof import('../src/protocol/http.js')>()),
    httpPut: vi.fn(async (url: string, body: Blob | ArrayBuffer, opts: { onProgress?: (p: { loaded: number; total: number }) => void } = {}) => {
        puts.push(url);
        const total = body instanceof Blob ? body.size : body.byteLength;
        opts.onProgress?.({ loaded: total / 2, total });
        await new Promise((r) => setTimeout(r, 20));
        opts.onProgress?.({ loaded: total, total });
    }),
}));

let running: Backend | null = null;

afterEach(async () => {
    await running?.stop();
    running = null;
});

async function open(hostUploads = true) {
    const transport = new MockTransport({ autoScript: false, hostUploads });
    transport.stageMs = 40;
    const backend = new Backend(transport, { timeoutMs: 4000 });
    running = backend;
    await backend.start();
    const store = new Store(backend);
    await store.begin();
    await store.openChat(PAVEL);
    const sent: Array<Record<string, unknown>> = [];
    const notify = backend.notify.bind(backend);
    backend.notify = (m, n, a) => {
        if (m === 'message' && (n === 'send_album' || n === 'send_file' || n === 'send')) sent.push({ n, ...(a as object) });
        notify(m, n, a);
    };
    // A file's send is asked, not told (issue #193): seen the same.
    const request = backend.request.bind(backend);
    backend.request = ((m: string, n: string, a: Record<string, unknown> = {}) => {
        if (m === 'message' && (n === 'send_file' || n === 'send_album')) sent.push({ n, ...(a as object) });
        return request(m, n, a as never);
    }) as typeof backend.request;
    const acc = store.state.activeAccount;
    const d = drafts(store);
    const tile = () => d.get(acc, PAVEL).tray.at(-1)!.id;
    return { transport, backend, store, acc, d, sent, tile };
}

const pic = (name = 'a.png', bytes = 'abcdefgh') => new File([bytes], name, { type: 'image/png' });

describe('a file picked into the tray', () => {
    it('goes up at once, before Send, its tile showing the upload, and Send sends its url', async () => {
        const { transport, store, acc, d, sent, tile } = await open();
        d.attach(acc, PAVEL, [pic()]);
        const id = tile();
        // Its ring once libtacky said it goes up encrypted (issue #259).
        await waitUntil(() => store.state.staged[id]?.state === 'uploading');
        await waitUntil(() => transport.stagedCalls.length === 1);
        const call = transport.stagedCalls[0]!;
        expect(call.chat).toBe(PAVEL);
        expect(call.name).toBe('a.png');
        expect(Number(call.id)).toBeLessThan(0);
        await waitUntil(() => store.state.staged[id]?.state === 'done');
        expect(sent).toEqual([]);
        d.setText(acc, PAVEL, 'look');
        d.send(acc, PAVEL);
        expect(store.state.staged[id]).toBeUndefined();
        await waitUntil(() => sent.length === 1);
        expect(sent[0]!.n).toBe('send_file');
        expect(sent[0]!.url).toMatch(/mock-upload\/a\.png$/);
        expect(sent[0]!.path).toBe(call.path);
        expect(sent[0]!.caption).toBe('look');
        // Nothing went up a second time.
        expect(transport.stagedCalls.length).toBe(1);
    });

    it('sent while still going up waits for it, its row following the upload, then goes', async () => {
        const { transport, store, acc, d, sent } = await open();
        transport.stageHold = true;
        d.attach(acc, PAVEL, [pic()]);
        await waitUntil(() => transport.stagedCalls.length === 1);
        d.send(acc, PAVEL);
        expect(d.get(acc, PAVEL).tray).toEqual([]);
        expect(store.state.uploads.map((u) => u.name)).toEqual(['a.png']);
        await waitUntil(() => (store.state.uploads[0]?.loaded ?? 0) > 0);
        expect(sent).toEqual([]);
        transport.releaseStaged();
        await waitUntil(() => sent.length === 1);
        expect(sent[0]!.url).toMatch(/mock-upload\/a\.png$/);
        expect(transport.stagedCalls.length).toBe(1);
    });

    it('removed while it goes up is stopped, its copy dropped, and nothing is ever sent', async () => {
        const { transport, store, acc, d, sent, tile } = await open();
        transport.stageHold = true;
        d.attach(acc, PAVEL, [pic()]);
        const id = tile();
        await waitUntil(() => transport.stagedCalls.length === 1);
        const path = String(transport.stagedCalls[0]!.path);
        await waitUntil(() => transport.xferPaths.includes(path));
        d.unattach(acc, PAVEL, id);
        expect(store.state.staged[id]).toBeUndefined();
        await waitUntil(() => transport.cancelledIds.includes(Number(transport.stagedCalls[0]!.id)));
        await waitUntil(() => !transport.xferPaths.includes(path));
        transport.releaseStaged();
        d.send(acc, PAVEL);
        await new Promise((r) => setTimeout(r, 150));
        expect(sent).toEqual([]);
        expect(store.state.uploads).toEqual([]);
    });

    it('removed once it is up is never sent: its url goes nowhere and its copy is dropped', async () => {
        const { transport, store, acc, d, sent, tile } = await open();
        d.attach(acc, PAVEL, [pic()]);
        const id = tile();
        await waitUntil(() => store.state.staged[id]?.state === 'done');
        const path = String(transport.stagedCalls[0]!.path);
        d.unattach(acc, PAVEL, id);
        await waitUntil(() => !transport.xferPaths.includes(path));
        expect(transport.cancelledIds).toEqual([]);
        d.send(acc, PAVEL);
        await new Promise((r) => setTimeout(r, 100));
        expect(sent).toEqual([]);
    });

    it('that failed says why on its tile, and its retry puts it up again', async () => {
        const { transport, store, acc, d, sent, tile } = await open();
        transport.stageFailure = 'file exceeds server limit (8 > 4)';
        d.attach(acc, PAVEL, [pic()]);
        const id = tile();
        await waitUntil(() => store.state.staged[id]?.state === 'failed');
        expect(store.state.staged[id]!.error).toContain('file exceeds server limit');
        transport.stageFailure = '';
        d.restage(acc, PAVEL, id);
        await waitUntil(() => store.state.staged[id]?.state === 'uploading');
        await waitUntil(() => store.state.staged[id]?.state === 'done');
        expect(transport.stagedCalls.length).toBe(2);
        d.send(acc, PAVEL);
        await waitUntil(() => sent.length === 1);
        expect(sent[0]!.url).toMatch(/mock-upload\/a\.png$/);
    });

    it('that failed and is sent as it is goes the old way: Send uploads it', async () => {
        const { transport, store, acc, d, sent, tile } = await open();
        transport.stageFailure = 'PUT status=ok code=500';
        d.attach(acc, PAVEL, [pic()]);
        const id = tile();
        await waitUntil(() => store.state.staged[id]?.state === 'failed');
        d.send(acc, PAVEL);
        await waitUntil(() => sent.length === 1);
        expect(sent[0]!.url ?? '').toBe('');
        expect(String(sent[0]!.path)).not.toBe('');
    });

    it('two or more go as one album of their urls, the words its caption', async () => {
        const { transport, store, acc, d, sent } = await open();
        d.attach(acc, PAVEL, [pic('a.png'), pic('b.png')]);
        await waitUntil(() => Object.values(store.state.staged).filter((v) => v.state === 'done').length === 2);
        d.setText(acc, PAVEL, 'our trip');
        d.send(acc, PAVEL);
        await waitUntil(() => sent.length === 1);
        expect(sent[0]!.n).toBe('send_album');
        expect(sent[0]!.caption).toBe('our trip');
        const files = sent[0]!.files as Array<Record<string, unknown>>;
        expect(files.map((f) => String(f.url).split('/').pop())).toEqual(['a.png', 'b.png']);
        expect(transport.stagedCalls.length).toBe(2);
    });

    it('put up before the chat\'s encryption changed is not sent by its url: it goes the old way, asked about', async () => {
        const { transport, backend, store, acc, d, sent, tile } = await open();
        d.attach(acc, PAVEL, [pic()]);
        const id = tile();
        await waitUntil(() => store.state.staged[id]?.state === 'done');
        const was = await backend.request('message', 'upload_encrypt', { acc, chat: PAVEL });
        await backend.request('omemo', 'set_enabled', { acc, jid: PAVEL, value: !was });
        // The chat turned past Send's own question: asked about now, and gone on a yes.
        const ask = vi.spyOn(store.ui, 'confirm').mockResolvedValue(true);
        d.send(acc, PAVEL);
        await waitUntil(() => sent.length === 1);
        expect(ask).toHaveBeenCalledTimes(1);
        expect(sent[0]!.url ?? '').toBe('');
        expect(String(sent[0]!.path)).not.toBe(String(transport.stagedCalls[0]!.path));
    });
});

describe('a file picked into the tray in a browser', () => {
    it('goes up from the page at once and Send sends its url, nothing put up twice', async () => {
        puts.length = 0;
        const { transport, store, acc, d, sent, tile } = await open(false);
        d.attach(acc, PAVEL, [pic()]);
        const id = tile();
        await waitUntil(() => puts.length === 1);
        expect(sent).toEqual([]);
        await waitUntil(() => store.state.staged[id]?.state === 'done');
        d.send(acc, PAVEL);
        await waitUntil(() => sent.length === 1);
        // An OMEMO chat's: the key and iv in its fragment.
        expect(sent[0]!.url).toMatch(/^aesgcm:\/\/.*\/mock-upload\/a\.png#[0-9a-f]{88}$/);
        expect(puts.length).toBe(1);
        expect(transport.stagedCalls).toEqual([]);
    });
});
