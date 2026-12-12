// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { Store } from '../src/state/store.js';
import { syncStore } from '../src/state/sync.js';
import { GIF_KIND, type GifEntry } from '../src/state/gifs.js';
import { DeadLink, ShelfFull, SyncedShelf, cacheKey, memoryShelfCache, sha256Hex, shelfTransfer, type ShelfKind } from '../src/state/synced-shelf.js';
import { waitUntil } from './timing.js';

/*
 * The per-account synced shelf (state/synced-shelf.ts, DESIGN §5 of
 * webapps-1212): the list in the account's sync store (`gif/<sha256>`),
 * merged from <Changed>, removed by tombstone; the bytes fetched once and
 * hash-checked into a per-account cache; a dead link healed by a device
 * that holds the bytes; a full store, a refused upload and the bounds
 * refusing a save whole; the store local (no OMEMO) uploading nothing; a
 * message of our own kept on the server rather than copied.
 */

const ACC = 'ann@another.im';
const KEY = 'ab'.repeat(44);

async function onMock() {
    const backend = new Backend(new MockTransport({ autoScript: false }), { timeoutMs: 2000 });
    await backend.start();
    const store = new Store(backend);
    await store.begin();
    await syncStore(store).ready();
    return { backend, store };
}

/** The account's upload service, in memory: url -> plain bytes (the pretend server keeps them sealed). */
function fakeTransfer() {
    const server = new Map<string, Uint8Array>();
    let n = 0;
    return {
        server,
        upload: vi.fn(async (_acc: string, blob: Blob) => {
            const url = `aesgcm://upload.another.im/u/${++n}/f#${KEY}`;
            server.set(url, new Uint8Array(await blob.arrayBuffer()));
            return url;
        }),
        download: vi.fn(async (_acc: string, url: string) => {
            const b = server.get(url);
            if (!b) throw new DeadLink(url);
            return b;
        }),
        keep: vi.fn(async (_acc: string, _url: string, _keep: boolean) => {}),
    };
}

function shelf(store: Store, opts: { kind?: ShelfKind<GifEntry>; transfer?: ReturnType<typeof fakeTransfer> } = {}) {
    const transfer = opts.transfer ?? fakeTransfer();
    const cache = memoryShelfCache();
    const s = new SyncedShelf(store, opts.kind ?? GIF_KIND, { cache, transfer });
    return { s, cache, transfer };
}

const gif = (text: string) => new Blob([new TextEncoder().encode(text)], { type: 'image/gif' });
const FIELDS = { name: 'cat.gif', type: 'image/gif', width: 2, height: 3 };
const entryOf = (store: Store, id: string) => JSON.parse(syncStore(store).get(ACC, `gif/${id}`)?.value ?? 'null') as Record<string, unknown> | null;

/** Another device of the account writing (or, null, deleting) an entry. */
const remote = (backend: Backend, id: string, value: object | null) =>
    backend.request('mock', 'syncRemote', { acc: ACC, key: `gif/${id}`, value: value === null ? null : JSON.stringify(value) });

afterEach(() => vi.restoreAllMocks());

describe('the synced shelf', () => {
    it('saves: uploads under a fresh key, then writes gif/<sha256> in exactly its shape; the same bytes again are one', async () => {
        const { backend, store } = await onMock();
        const { s, cache, transfer } = shelf(store);
        const blob = gif('GIF89a one');
        const id = await sha256Hex(blob);
        vi.spyOn(Date, 'now').mockReturnValue(1_700_000_000_500);
        await s.save(ACC, blob, FIELDS);
        expect(transfer.upload).toHaveBeenCalledOnce();
        const e = entryOf(store, id)!;
        expect(Object.keys(e)).toEqual(['name', 'type', 'size', 'width', 'height', 'added', 'url']);
        expect(e).toEqual({ name: 'cat.gif', type: 'image/gif', size: blob.size, width: 2, height: 3, added: 1_700_000_000, url: `aesgcm://upload.another.im/u/1/f#${KEY}` });
        expect((await cache.all('gif', ACC)).map((r) => r.key)).toEqual([cacheKey(ACC, id)]);
        expect(s.items(ACC)).toMatchObject([{ id, state: 'ready', src: expect.stringMatching(/^blob:/) }]);
        await s.save(ACC, blob, FIELDS);
        expect(transfer.upload).toHaveBeenCalledOnce();
        expect(s.entries(ACC)).toHaveLength(1);
        await backend.stop();
    });

    it("takes another device's entry from <Changed>: fetched when shown, hash-checked, cached per account", async () => {
        const { backend, store } = await onMock();
        const { s, cache, transfer } = shelf(store);
        const bytes = new TextEncoder().encode('GIF89a from the phone');
        const id = await sha256Hex(bytes);
        const url = `aesgcm://upload.another.im/u/9/p#${KEY}`;
        transfer.server.set(url, bytes);
        await remote(backend, id, { name: 'phone.gif', type: 'image/gif', size: bytes.length, width: 0, height: 0, added: 5, url });
        await waitUntil(() => s.entries(ACC).length === 1);
        expect(s.items(ACC)[0]!.state).toBe('loading');
        await waitUntil(() => s.items(ACC)[0]!.state === 'ready');
        expect(transfer.download).toHaveBeenCalledWith(ACC, url);
        expect((await cache.all('gif', ACC)).map((r) => r.id)).toEqual([id]);
        await backend.stop();
    });

    it('keeps no bytes that are not the hash: the item is "Not available"', async () => {
        const { backend, store } = await onMock();
        const { s, cache, transfer } = shelf(store);
        const id = await sha256Hex(new TextEncoder().encode('the real GIF'));
        const url = `aesgcm://upload.another.im/u/9/x#${KEY}`;
        transfer.server.set(url, new TextEncoder().encode('something else'));
        await remote(backend, id, { name: 'x.gif', type: 'image/gif', size: 12, width: 0, height: 0, added: 5, url });
        await waitUntil(() => s.entries(ACC).length === 1);
        s.items(ACC);
        await waitUntil(() => s.items(ACC)[0]!.state === 'missing');
        expect(await cache.all('gif', ACC)).toEqual([]);
        // Not asked again: the same bytes would come.
        s.items(ACC);
        expect(transfer.download).toHaveBeenCalledOnce();
        await backend.stop();
    });

    it('a delete is a tombstone: ours deletes the entry and lets the server expire the file; theirs drops our copy', async () => {
        const { backend, store } = await onMock();
        const { s, cache, transfer } = shelf(store);
        const a = gif('GIF89a a');
        const b = gif('GIF89a b');
        const ida = await sha256Hex(a);
        const idb = await sha256Hex(b);
        await s.save(ACC, a, FIELDS);
        await s.save(ACC, b, FIELDS);
        const urlA = String(entryOf(store, ida)!.url);
        await s.remove(ACC, ida);
        expect(transfer.keep).toHaveBeenCalledWith(ACC, urlA, false);
        const listed = await backend.request<{ entries: Array<{ key: string; deleted: boolean }> }>('sync', 'list', { acc: ACC, ns: 'shared', deleted: 1 });
        expect(listed.entries.find((e) => e.key === `gif/${ida}`)).toMatchObject({ deleted: true });
        await remote(backend, idb, null);
        await waitUntil(() => s.entries(ACC).length === 0);
        await vi.waitFor(async () => expect(await cache.all('gif', ACC)).toHaveLength(0));
        expect(s.items(ACC)).toEqual([]);
        await backend.stop();
    });

    it('a 404: the device without the bytes clears the url, the one holding them uploads them again', async () => {
        const { backend, store } = await onMock();
        // This device lacks the bytes; the link is dead.
        const { s, transfer } = shelf(store);
        const bytes = new TextEncoder().encode('GIF89a lost');
        const id = await sha256Hex(bytes);
        const dead = `aesgcm://upload.another.im/u/7/gone#${KEY}`;
        await remote(backend, id, { name: 'l.gif', type: 'image/gif', size: bytes.length, width: 0, height: 0, added: 5, url: dead });
        await waitUntil(() => s.entries(ACC).length === 1);
        s.items(ACC);
        await waitUntil(() => entryOf(store, id)?.url === '');
        expect(s.items(ACC)[0]!.state).toBe('missing');
        expect(transfer.upload).not.toHaveBeenCalled();

        // Another shelf (a device that holds them) sees the entry with no url when shown, and heals it.
        const holder = shelf(store, { transfer });
        await holder.cache.put('gif', { key: cacheKey(ACC, id), acc: ACC, id, blob: new Blob([bytes]), meta: {} });
        await holder.s.ready(ACC);
        holder.s.items(ACC);
        await waitUntil(() => !!entryOf(store, id)?.url);
        expect(transfer.upload).toHaveBeenCalledOnce();
        expect(entryOf(store, id)).toMatchObject({ name: 'l.gif', added: 5, url: `aesgcm://upload.another.im/u/1/f#${KEY}` });
        // And the first device fetches it now.
        await waitUntil(() => s.items(ACC)[0]!.state === 'ready');
        await backend.stop();
    });

    it('TACKY SYNC FULL: "Storage full", nothing written, nothing cached', async () => {
        const { backend, store } = await onMock();
        const { s, cache } = shelf(store);
        vi.spyOn(store.api.wire.sync, 'set').mockRejectedValue(new Error('TACKY SYNC FULL the store is full'));
        await expect(s.save(ACC, gif('GIF89a full'), FIELDS)).rejects.toBeInstanceOf(ShelfFull);
        expect(s.entries(ACC)).toEqual([]);
        expect(await cache.all('gif', ACC)).toEqual([]);
        await backend.stop();
    });

    it('a store whose status says it would not fit: refused before anything goes up', async () => {
        const { backend, store } = await onMock();
        const { s, transfer } = shelf(store);
        vi.spyOn(store.api.wire.sync, 'status').mockResolvedValue({ state: 'ready', bytes: (1 << 20) - 10, entries: 5, max_bytes: 1 << 20, max_entries: 4096 } as never);
        await expect(s.save(ACC, gif('GIF89a big'), FIELDS)).rejects.toBeInstanceOf(ShelfFull);
        expect(transfer.upload).not.toHaveBeenCalled();
        await backend.stop();
    });

    it("the store's limits are its status's: libtacky 1.4's open tier (4 MiB, 16384 entries) takes a save past 1 MiB", async () => {
        const { backend, store } = await onMock();
        expect(await store.api.wire.sync.status({ acc: ACC })).toMatchObject({ max_bytes: 4 << 20, max_entries: 16384 });
        const { s, transfer } = shelf(store);
        vi.spyOn(store.api.wire.sync, 'status').mockResolvedValue({ state: 'ready', bytes: 2 << 20, entries: 5000, max_bytes: 4 << 20, max_entries: 16384 } as never);
        await s.save(ACC, gif('GIF89a past 1 MiB'), FIELDS);
        expect(transfer.upload).toHaveBeenCalledTimes(1);
        expect(s.entries(ACC)).toHaveLength(1);
        await backend.stop();
    });

    it("the server's refusal of the kept upload is \"Storage full\" too, with nothing written", async () => {
        const { backend, store } = await onMock();
        const { s, transfer } = shelf(store);
        transfer.upload.mockRejectedValueOnce(new Error('storage full (slot refused: resource-constraint)'));
        await expect(s.save(ACC, gif('GIF89a quota'), FIELDS)).rejects.toBeInstanceOf(ShelfFull);
        expect(s.entries(ACC)).toEqual([]);
        // An ordinary upload failure keeps its own words: it is no "Storage full".
        transfer.upload.mockRejectedValueOnce(new Error('upload slot: resource-constraint (file too large)'));
        const err = await s.save(ACC, gif('GIF89a other'), FIELDS).catch((e: unknown) => e);
        expect(err).not.toBeInstanceOf(ShelfFull);
        expect(String(err)).toContain('file too large');
        await backend.stop();
    });

    it('the GIFs and apps of an account share 32 MiB: past it a save is refused, nothing evicted', async () => {
        const { backend, store } = await onMock();
        const { s } = shelf(store);
        const other = shelf(store, { kind: { ...GIF_KIND, kind: 'app' } }).s;
        const big = (tag: string) => new Blob([new Uint8Array(20 * 1024 * 1024).fill(tag.charCodeAt(0))], { type: 'image/gif' });
        await s.save(ACC, big('a'), FIELDS);
        await expect(other.save(ACC, big('b'), FIELDS)).rejects.toBeInstanceOf(ShelfFull);
        expect(s.entries(ACC)).toHaveLength(1);
        await backend.stop();
    });

    it('never evicts: past the bound a save is refused and every saved item stays', async () => {
        const { backend, store } = await onMock();
        const { s } = shelf(store, { kind: { ...GIF_KIND, max: 2 } });
        await s.save(ACC, gif('1'), FIELDS);
        await s.save(ACC, gif('2'), FIELDS);
        await expect(s.save(ACC, gif('3'), FIELDS)).rejects.toBeInstanceOf(ShelfFull);
        expect(s.entries(ACC)).toHaveLength(2);
        // The same bytes again are no new item.
        await s.save(ACC, gif('1'), FIELDS);
        await backend.stop();
    });

    it('a store local to this device (no OMEMO): the list is kept, nothing goes up, nothing is healed', async () => {
        const { backend, store } = await onMock();
        const { s, transfer } = shelf(store);
        vi.spyOn(store.api.wire.sync, 'status').mockResolvedValue({ state: 'local', bytes: 0, entries: 0 } as never);
        const blob = gif('GIF89a here');
        const id = await sha256Hex(blob);
        await s.save(ACC, blob, FIELDS, { reuse: `aesgcm://upload.another.im/u/3/m#${KEY}` });
        expect(entryOf(store, id)).toMatchObject({ url: '' });
        expect(s.items(ACC)[0]!.state).toBe('ready');
        await new Promise((r) => setTimeout(r, 20));
        expect(transfer.upload).not.toHaveBeenCalled();
        expect(transfer.keep).not.toHaveBeenCalled();
        await backend.stop();
    });

    it('a GIF of a message we sent is kept on the server where it is (file keep), no copy; else uploaded anew', async () => {
        const { backend, store } = await onMock();
        const { s, transfer } = shelf(store);
        const own = `aesgcm://upload.another.im/u/3/m#${KEY}`;
        const a = gif('GIF89a sent by us');
        await s.save(ACC, a, FIELDS, { reuse: own });
        expect(transfer.keep).toHaveBeenCalledWith(ACC, own, true);
        expect(transfer.upload).not.toHaveBeenCalled();
        expect(entryOf(store, await sha256Hex(a))!.url).toBe(own);
        // Not ours to keep (forbidden, or a libtacky without file keep): a sealed copy of our own.
        transfer.keep.mockRejectedValueOnce(new Error('TACKY FILE FORBIDDEN'));
        const b = gif('GIF89a theirs');
        await s.save(ACC, b, FIELDS, { reuse: `aesgcm://elsewhere.example/u/1#${KEY}` });
        expect(transfer.upload).toHaveBeenCalledOnce();
        expect(entryOf(store, await sha256Hex(b))!.url).toBe(`aesgcm://upload.another.im/u/1/f#${KEY}`);
        // The kept-uploads quota: refused whole.
        transfer.keep.mockRejectedValueOnce(new Error('storage full: kept uploads quota'));
        await expect(s.save(ACC, gif('GIF89a over'), FIELDS, { reuse: own.replace('/3/', '/4/') })).rejects.toBeInstanceOf(ShelfFull);
        expect(transfer.upload).toHaveBeenCalledOnce();
        await backend.stop();
    });

    it("drops cache rows whose entry is gone, and an account's whole cache when it is removed", async () => {
        const { backend, store } = await onMock();
        const { s, cache } = shelf(store);
        await cache.put('gif', { key: cacheKey(ACC, 'f'.repeat(64)), acc: ACC, id: 'f'.repeat(64), blob: new Blob(['x']), meta: {} });
        const blob = gif('GIF89a stays');
        await s.save(ACC, blob, FIELDS);
        s.items(ACC);
        await vi.waitFor(async () => expect(await cache.all('gif', ACC)).toHaveLength(1));
        expect((await cache.all('gif', ACC))[0]!.id).toBe(await sha256Hex(blob));
        await s.forget(ACC);
        expect(await cache.all('gif', ACC)).toEqual([]);
        await backend.stop();
    });
});

describe("the shelf's transfer on the mock", () => {
    it("a browser tab hands libtacky the bytes as data, keep 1; the shells' download and read answer them", async () => {
        const { backend, store } = await onMock();
        const sent: Array<Record<string, unknown>> = [];
        const request = backend.request.bind(backend);
        vi.spyOn(backend, 'request').mockImplementation(((m: string, n: string, a?: Record<string, unknown>) => {
            if (m === 'file') sent.push({ method: n, ...a });
            return request(m, n, a as never);
        }) as typeof backend.request);
        const t = shelfTransfer(store);
        const bytes = new TextEncoder().encode('GIF89a up');
        const url = await t.upload(ACC, new Blob([bytes]));
        expect(url).toMatch(/^aesgcm:\/\/upload\.another\.im\//);
        expect(sent[0]).toMatchObject({ method: 'upload', acc: ACC, encrypt: 1, hide: '1', keep: true, data: expect.any(String) });
        expect(sent[0]).not.toHaveProperty('path');
        await t.keep(ACC, url, false);
        expect(sent[1]).toEqual({ method: 'keep', acc: ACC, url, keep: false });
        await expect(t.keep(ACC, `aesgcm://elsewhere.example/x#${KEY}`, true)).rejects.toThrow(/FORBIDDEN/);
        await backend.stop();
    });
});
