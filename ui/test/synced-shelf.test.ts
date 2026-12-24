// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Backend, BackendError } from '../src/protocol/backend.js';
import type { Args } from '../src/protocol/frames.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { Store } from '../src/state/store.js';
import { syncStore } from '../src/state/sync.js';
import { GIF_KIND, type GifEntry } from '../src/state/gifs.js';
import {
    ITEM_MAX_BYTES,
    PART_BYTES,
    POOL_PARTS,
    ShelfFull,
    ShelfTooLarge,
    ShelfUnsupported,
    SyncedShelf,
    cacheKey,
    cutParts,
    memoryShelfCache,
    noRoom,
    partItems,
    pepTransfer,
    sha256Hex,
    sharedUnsupported,
    syncFull,
    type ShelfCache,
    type ShelfTransfer,
} from '../src/state/synced-shelf.js';
import { tooLarge } from '../src/state/style-picture.js';
import { fakeTransfer } from './shelf-fakes.js';
import { waitUntil } from './timing.js';

/*
 * The per-account synced shelf (state/synced-shelf.ts, DESIGN §5a of
 * webapps-1212, D18 and D19): the list in the account's sync store
 * (`gif/<sha256>` {…, key, iv, parts}); the bytes sealed once and cut into
 * `shared put_blob` parts named by `saved.<16 hex>.<n>` items in the
 * account's own whitelist audience; fetched only when a cell is shown or
 * the item sent (`shared fetch`), a few at a time, joined, opened and
 * checked; a refusal anywhere retracting what went up; never evicting.
 */

const ACC = 'ann@another.im';

async function onMock() {
    const backend = new Backend(new MockTransport({ autoScript: false }), { timeoutMs: 4000 });
    await backend.start();
    const store = new Store(backend);
    await store.begin();
    await syncStore(store).ready();
    const sent: Array<[string, string, Args]> = [];
    const request = backend.request.bind(backend);
    vi.spyOn(backend, 'request').mockImplementation(((m: string, n: string, a?: Args) => {
        sent.push([m, n, a ?? {}]);
        return request(m, n, a);
    }) as typeof backend.request);
    const frames = (m: string, n: string) => sent.filter((f) => f[0] === m && f[1] === n).map((f) => f[2]);
    return { backend, store, frames };
}

function shelf(store: Store, opts: { cache?: ShelfCache; transfer?: ShelfTransfer; onFull?: (acc: string) => void; onEvicted?: (acc: string, n: number) => void; now?: () => number } = {}) {
    const cache = opts.cache ?? memoryShelfCache();
    const transfer = opts.transfer ?? pepTransfer(store);
    const s = new SyncedShelf(store, GIF_KIND, {
        cache,
        transfer,
        ...(opts.onFull ? { onFull: opts.onFull } : {}),
        ...(opts.onEvicted ? { onEvicted: opts.onEvicted } : {}),
        ...(opts.now ? { now: opts.now } : {}),
    });
    return { s, cache, transfer };
}

const gif = (text: string) => new Blob([new TextEncoder().encode(text)], { type: 'image/gif' });
/** Plain bytes of `n`, not all alike. */
const bytesOf = (n: number) => {
    const b = new Uint8Array(n);
    for (let i = 0; i < n; i++) b[i] = (i * 7 + 3) & 0xff;
    return new Blob([b], { type: 'image/gif' });
};
const FIELDS = { name: 'cat.gif', type: 'image/gif', width: 2, height: 3 };
const entryOf = (store: Store, id: string) => JSON.parse(syncStore(store).get(ACC, `gif/${id}`)?.value ?? 'null') as (GifEntry & Record<string, unknown>) | null;
/** Our own shared items' keys starting `saved.` on the mock. */
const savedKeys = async (backend: Backend) =>
    ((await backend.request('shared', 'list', { acc: ACC, jid: ACC })) as Array<{ key: string }>).map((i) => i.key).filter((k) => k.startsWith('saved.')).sort();

afterEach(() => vi.restoreAllMocks());

describe('the parts', () => {
    it('cuts the ciphertext at 73728 bytes: 0, 1, 73728 and 73729 bytes', () => {
        const sizes = (n: number) => cutParts(new Uint8Array(n)).map((p) => p.length);
        expect(sizes(0)).toEqual([0]);
        expect(sizes(1)).toEqual([1]);
        expect(sizes(PART_BYTES)).toEqual([PART_BYTES]);
        expect(sizes(PART_BYTES + 1)).toEqual([PART_BYTES, 1]);
        expect(partItems('ab'.repeat(32), 1)).toEqual(['saved.abababababababab.0']);
        expect(partItems('ab'.repeat(32), 5)).toEqual(['saved.abababababababab.0', 'saved.abababababababab.1']);
    });
});

describe('the synced shelf', () => {
    it('saves: sealed parts in the whitelist audience, saved.<16 hex>.<n> items, then gif/<sha256> in exactly its shape; the same bytes again are one', async () => {
        const { backend, store, frames } = await onMock();
        const { s } = shelf(store);
        const blob = gif('GIF89a one');
        const { id } = await s.save(ACC, blob, FIELDS);
        expect(id).toBe(await sha256Hex(blob));
        const puts = frames('shared', 'put_blob');
        expect(puts).toHaveLength(1);
        expect(puts[0]).toMatchObject({ acc: ACC, audience: 'whitelist', type: 'application/octet-stream' });
        // Sealed: the plain bytes never go.
        expect(puts[0]!.data).not.toBe(btoa('GIF89a one'));
        expect(atob(String(puts[0]!.data)).length).toBe('GIF89a one'.length + 16);
        expect(frames('shared', 'publish')).toEqual([{ acc: ACC, key: `saved.${id.slice(0, 16)}.0`, audience: 'whitelist', value: '{}', blobs: [expect.stringMatching(/^[0-9a-f]{64}$/)] }]);
        const e = entryOf(store, id)!;
        expect(Object.keys(e)).toEqual(['name', 'type', 'size', 'width', 'height', 'added', 'key', 'iv', 'parts']);
        expect(e).toMatchObject({ name: 'cat.gif', type: 'image/gif', size: 10, width: 2, height: 3, key: expect.stringMatching(/^[0-9a-f]{64}$/), iv: expect.stringMatching(/^[0-9a-f]{24}$/) });
        expect(e.parts).toEqual(frames('shared', 'publish')[0]!.blobs);
        expect(s.items(ACC).map((x) => x.state)).toEqual(['ready']);
        await s.save(ACC, blob, FIELDS);
        expect(frames('shared', 'put_blob')).toHaveLength(1);
        expect(s.entries(ACC)).toHaveLength(1);
        await backend.stop();
    });

    it('a plaintext of 73712 bytes is one part, 73713 two; 4 MiB is 57 parts in 15 items, in order; one byte more is too large', async () => {
        const { backend, store, frames } = await onMock();
        const { s } = shelf(store);
        const one = await s.save(ACC, bytesOf(PART_BYTES - 16), FIELDS);
        expect(entryOf(store, one.id)!.parts).toHaveLength(1);
        const two = await s.save(ACC, bytesOf(PART_BYTES - 15), FIELDS);
        expect(entryOf(store, two.id)!.parts).toHaveLength(2);
        const n = frames('shared', 'put_blob').length;
        const big = await s.save(ACC, bytesOf(ITEM_MAX_BYTES), FIELDS);
        const e = entryOf(store, big.id)!;
        expect(e.parts).toHaveLength(57);
        expect(frames('shared', 'put_blob').length - n).toBe(57);
        const items = frames('shared', 'publish').filter((p) => String(p.key).startsWith(`saved.${big.id.slice(0, 16)}.`));
        expect(items.map((p) => p.key)).toEqual(partItems(big.id, 57));
        expect(items.flatMap((p) => p.blobs as string[])).toEqual(e.parts);
        await expect(s.save(ACC, bytesOf(ITEM_MAX_BYTES + 1), FIELDS)).rejects.toBeInstanceOf(ShelfTooLarge);
        await backend.stop();
    }, 30_000);

    it('another device: the entry by <Changed>, nothing fetched until shown; shown, its parts fetched in order, joined, opened and cached', async () => {
        const { backend, store, frames } = await onMock();
        const blob = bytesOf(PART_BYTES * 2 + 5);
        const { id } = await shelf(store).s.save(ACC, blob, FIELDS);
        const parts = entryOf(store, id)!.parts;
        // This device holds none of them: another device put them up.
        await backend.request('mock', 'sharedLazy', { hashes: parts });
        const { s, cache } = shelf(store);
        expect(s.items(ACC)).toMatchObject([{ id, state: 'remote' }]);
        await new Promise((r) => setTimeout(r, 20));
        expect(frames('shared', 'fetch')).toEqual([]);
        s.want(ACC, id);
        s.want(ACC, id);
        expect(s.items(ACC)[0]!.state).toBe('loading');
        await waitUntil(() => s.items(ACC)[0]!.state === 'ready');
        expect(frames('shared', 'fetch')).toEqual([{ acc: ACC, hashes: parts }]);
        const held = (await cache.all('gif', ACC))[0]!;
        expect(held.key).toBe(cacheKey(ACC, id));
        expect(new Uint8Array(await held.blob.arrayBuffer())).toEqual(new Uint8Array(await blob.arrayBuffer()));
        // Cached: never asked again, here or by a shelf over the same cache.
        s.want(ACC, id);
        expect(await s.blob(ACC, id)).not.toBeNull();
        const again = shelf(store, { cache }).s;
        await again.ready(ACC);
        expect(again.items(ACC)[0]!.state).toBe('ready');
        expect(frames('shared', 'fetch')).toHaveLength(1);
        await backend.stop();
    });

    it('sending an item not here fetches it first', async () => {
        const { backend, store, frames } = await onMock();
        const blob = gif('GIF89a to send');
        const { id } = await shelf(store).s.save(ACC, blob, FIELDS);
        await backend.request('mock', 'sharedLazy', { hashes: entryOf(store, id)!.parts });
        const { s } = shelf(store);
        const got = await s.blob(ACC, id);
        expect(await got!.text()).toBe('GIF89a to send');
        expect(frames('shared', 'fetch')).toHaveLength(1);
        await backend.stop();
    });

    it('a part not to be had, or bytes that are not the saved ones: "Not available", asked no more', async () => {
        const { backend, store, frames } = await onMock();
        const a = await shelf(store).s.save(ACC, gif('GIF89a lost'), FIELDS);
        const parts = entryOf(store, a.id)!.parts;
        await backend.request('mock', 'sharedLose', { hashes: parts });
        const { s } = shelf(store);
        s.want(ACC, a.id);
        await waitUntil(() => s.items(ACC).find((x) => x.id === a.id)?.state === 'missing');
        s.want(ACC, a.id);
        await new Promise((r) => setTimeout(r, 20));
        expect(frames('shared', 'fetch')).toHaveLength(1);
        // An entry naming another item's parts under its own hash: opens, but is not the saved bytes.
        const b = await shelf(store).s.save(ACC, gif('GIF89a real'), FIELDS);
        const fake = 'f'.repeat(64);
        await backend.request('mock', 'syncRemote', { acc: ACC, key: `gif/${fake}`, value: JSON.stringify({ ...entryOf(store, b.id), added: 9 }) });
        const t = shelf(store).s;
        await waitUntil(() => t.items(ACC).some((x) => x.id === fake));
        expect(await t.blob(ACC, fake)).toBeNull();
        expect(t.items(ACC).find((x) => x.id === fake)!.state).toBe('missing');
        await backend.stop();
    });

    it('a refusal mid-way ("storage full" on the second item) retracts what went up; nothing written, nothing cached', async () => {
        const { backend, store } = await onMock();
        const { s, cache } = shelf(store);
        // Five parts in two items: five blobs and the first item taken, the second refused.
        await backend.request('mock', 'sharedFull', { after: 6 });
        await expect(s.save(ACC, bytesOf(PART_BYTES * 4 + 100), FIELDS)).rejects.toBeInstanceOf(ShelfFull);
        expect(s.entries(ACC)).toEqual([]);
        expect(await savedKeys(backend)).toEqual([]);
        expect(await cache.all('gif', ACC)).toEqual([]);
        // A refused blob: nothing published at all.
        await backend.request('mock', 'sharedFull', { after: 0 });
        await expect(s.save(ACC, gif('GIF89a none'), FIELDS)).rejects.toBeInstanceOf(ShelfFull);
        await backend.request('mock', 'sharedFull', { after: -1 });
        await backend.stop();
    });

    it('a server without shared items: "Not supported", nothing written', async () => {
        const { backend, store } = await onMock();
        const { s } = shelf(store);
        await backend.request('mock', 'sharedUnsupported', { on: 1 });
        await expect(s.save(ACC, gif('GIF89a x'), FIELDS)).rejects.toBeInstanceOf(ShelfUnsupported);
        expect(s.entries(ACC)).toEqual([]);
        await backend.request('mock', 'sharedUnsupported', { on: 0 });
        await backend.stop();
    });

    it('TACKY SYNC FULL on the entry: its parts retracted, "Storage full"', async () => {
        const { backend, store } = await onMock();
        const { s } = shelf(store);
        vi.spyOn(store.api.wire.sync, 'set').mockRejectedValue(new Error('TACKY SYNC FULL the store is full'));
        await expect(s.save(ACC, gif('GIF89a full'), FIELDS)).rejects.toBeInstanceOf(ShelfFull);
        expect(await savedKeys(backend)).toEqual([]);
        await backend.stop();
    });

    it('tells its refusals by their codes and conditions (libtacky 1.5.0), whatever the words', () => {
        const err = (code: string, condition = '') => new BackendError('shared', 'put_blob', 'не сохранено', code, condition, condition ? 'cancel' : '');
        expect([syncFull(err('TACKY SYNC FULL')), noRoom(err('TACKY SYNC FULL'))]).toEqual([true, true]);
        expect([syncFull(err('TACKY SHARED NODE_FULL')), noRoom(err('TACKY SHARED NODE_FULL'))]).toEqual([true, true]);
        expect([syncFull(err('TACKY SHARED TOO_LARGE')), noRoom(err('TACKY SHARED TOO_LARGE'))]).toEqual([true, false]);
        expect([syncFull(err('', 'resource-constraint')), noRoom(err('', 'resource-constraint'))]).toEqual([true, true]);
        expect([syncFull(err('', 'forbidden')), noRoom(err('', 'forbidden')), sharedUnsupported(err('', 'forbidden'))]).toEqual([false, false, false]);
        expect([sharedUnsupported(err('TACKY SHARED UNSUPPORTED')), sharedUnsupported(err('', 'feature-not-implemented'))]).toEqual([true, true]);
        expect([tooLarge(err('TACKY SHARED TOO_LARGE')), tooLarge(err('TACKY AVATAR TOO_LARGE')), tooLarge(err('TACKY SHARED EMPTY'))]).toEqual([true, true, false]);
        // The words alone, as before 1.5.0.
        const old = (words: string) => new BackendError('shared', 'put_blob', words);
        expect([syncFull(old('shared put_blob: storage full: over quota')), sharedUnsupported(old('TACKY SHARED UNSUPPORTED')), tooLarge(old('file exceeds server limit (2 > 1)'))]).toEqual([true, true, true]);
    });

    it("the server's late refusal of the store's publish (sync <Failed> resource-constraint) undoes the save in flight", async () => {
        const { backend, store } = await onMock();
        const onFull = vi.fn();
        const { s } = shelf(store, { onFull });
        const { id } = await s.save(ACC, gif('GIF89a late'), FIELDS);
        expect(await savedKeys(backend)).toHaveLength(1);
        await backend.request('mock', 'emit', { module: 'sync', name: 'Failed', args: { acc: ACC, reason: 'resource-constraint' } });
        await waitUntil(() => !s.entries(ACC).length);
        await waitUntil(() => onFull.mock.calls.length > 0);
        expect(onFull).toHaveBeenCalledWith(ACC);
        expect(entryOf(store, id)).toBeNull();
        await vi.waitFor(async () => expect(await savedKeys(backend)).toEqual([]));
        await backend.stop();
    });

    it('a store whose status says it would not fit, or past the count: refused before anything goes up', async () => {
        const { backend, store, frames } = await onMock();
        const { s } = shelf(store);
        vi.spyOn(store.api.wire.sync, 'status').mockResolvedValue({ state: 'ready', bytes: (4 << 20) - 10, entries: 5, max_bytes: 4 << 20, max_entries: 16384 } as never);
        await expect(s.save(ACC, gif('GIF89a big'), FIELDS)).rejects.toBeInstanceOf(ShelfFull);
        expect(frames('shared', 'put_blob')).toEqual([]);
        await backend.stop();
    });

    it("the store's limits are its status's: libtacky 1.4's open tier (4 MiB, 16384 entries) takes a save past 1 MiB", async () => {
        const { backend, store } = await onMock();
        expect(await store.api.wire.sync.status({ acc: ACC })).toMatchObject({ max_bytes: 4 << 20, max_entries: 16384 });
        const transfer = fakeTransfer();
        const { s } = shelf(store, { transfer });
        vi.spyOn(store.api.wire.sync, 'status').mockResolvedValue({ state: 'ready', bytes: 2 << 20, entries: 5000, max_bytes: 4 << 20, max_entries: 16384 } as never);
        await s.save(ACC, gif('GIF89a past 1 MiB'), FIELDS);
        expect(transfer.put).toHaveBeenCalledTimes(1);
        expect(s.entries(ACC)).toHaveLength(1);
        await backend.stop();
    });

    it('a remove: the tombstone, then its saved.* items retracted; another device drops its copy', async () => {
        const { backend, store } = await onMock();
        const { s, cache } = shelf(store);
        const { id } = await s.save(ACC, bytesOf(PART_BYTES * 5), FIELDS);
        expect(await savedKeys(backend)).toEqual(partItems(id, 6));
        await s.remove(ACC, id);
        expect(syncStore(store).get(ACC, `gif/${id}`)).toBeUndefined();
        await vi.waitFor(async () => expect(await savedKeys(backend)).toEqual([]));
        expect(await cache.all('gif', ACC)).toEqual([]);
        // Theirs: the entry's tombstone drops our copy.
        const b = await s.save(ACC, gif('GIF89a theirs'), FIELDS);
        await backend.request('mock', 'syncRemote', { acc: ACC, key: `gif/${b.id}`, value: null });
        await waitUntil(() => !s.entries(ACC).length);
        await vi.waitFor(async () => expect(await cache.all('gif', ACC)).toEqual([]));
        await backend.stop();
    });

    it('a store local to this device (no OMEMO): the list is kept, nothing published', async () => {
        const { backend, store, frames } = await onMock();
        vi.spyOn(store.api.wire.sync, 'status').mockResolvedValue({ state: 'local', bytes: 0, entries: 0 } as never);
        const { s } = shelf(store);
        const { id } = await s.save(ACC, gif('GIF89a local'), FIELDS);
        expect(frames('shared', 'put_blob')).toEqual([]);
        expect(frames('shared', 'publish')).toEqual([]);
        expect(entryOf(store, id)).toMatchObject({ key: '', iv: '', parts: [] });
        expect(s.items(ACC).map((x) => x.state)).toEqual(['ready']);
        await backend.stop();
    });

    it('an entry of the shape before (an upload url) is not drawn, and is deleted on sight', async () => {
        const { backend, store } = await onMock();
        const id = 'e'.repeat(64);
        await backend.request('mock', 'syncRemote', { acc: ACC, key: `gif/${id}`, value: JSON.stringify({ name: 'old.gif', type: 'image/gif', size: 3, width: 1, height: 1, added: 1, url: `aesgcm://upload.another.im/x#${'ab'.repeat(44)}` }) });
        const { s } = shelf(store);
        await waitUntil(() => !!syncStore(store).get(ACC, `gif/${id}`));
        expect(s.items(ACC)).toEqual([]);
        await waitUntil(() => !syncStore(store).get(ACC, `gif/${id}`));
        await backend.stop();
    });

    it('fetches a few items at a time', async () => {
        const { backend, store } = await onMock();
        const transfer = fakeTransfer();
        const ids: string[] = [];
        for (let i = 0; i < 6; i++) ids.push((await shelf(store, { transfer }).s.save(ACC, gif(`GIF89a ${i}`), FIELDS)).id);
        let open = 0;
        let most = 0;
        const release: Array<() => void> = [];
        const get = transfer.get.getMockImplementation()!;
        transfer.get.mockImplementation(async (acc: string, id: string) => {
            most = Math.max(most, ++open);
            await new Promise<void>((r) => release.push(r));
            open--;
            return get(acc, id);
        });
        const { s } = shelf(store, { transfer });
        for (const id of ids) s.want(ACC, id);
        await waitUntil(() => release.length === 3);
        await new Promise((r) => setTimeout(r, 20));
        expect(most).toBe(3);
        while (s.items(ACC).some((x) => x.state !== 'ready')) {
            release.shift()?.();
            await new Promise((r) => setTimeout(r, 5));
        }
        expect(most).toBe(3);
        expect(transfer.get).toHaveBeenCalledTimes(6);
        await backend.stop();
    });

    it("drops cache rows whose entry is gone, and an account's whole cache when it is removed", async () => {
        const { backend, store } = await onMock();
        const { s, cache } = shelf(store);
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

describe('the order of the writes', () => {
    it("each saved.* item right after its parts, and two saves one after the other", async () => {
        const { backend, store } = await onMock();
        const order: string[] = [];
        const request = backend.request.bind(backend);
        vi.spyOn(backend, 'request').mockImplementation(((m: string, n: string, a?: Args) => {
            if (m === 'shared' && (n === 'put_blob' || n === 'publish')) order.push(n === 'publish' ? `publish ${String(a?.key).split('.').slice(1).join('.')}` : 'put');
            return request(m, n, a);
        }) as typeof backend.request);
        const { s } = shelf(store);
        const one = bytesOf(PART_BYTES * 4 + 10);
        const two = gif('GIF89a second');
        const [a, b] = await Promise.all([s.save(ACC, one, FIELDS), s.save(ACC, two, FIELDS)]);
        const ia = a.id.slice(0, 16);
        const ib = b.id.slice(0, 16);
        expect(order).toEqual(['put', 'put', 'put', 'put', `publish ${ia}.0`, 'put', `publish ${ia}.1`, 'put', `publish ${ib}.0`]);
        await backend.stop();
    });
});

describe('a part missing while the stream is down', () => {
    it('"Not available" now, asked again at the next show once the account connects', async () => {
        const { backend, store, frames } = await onMock();
        const { id } = await shelf(store).s.save(ACC, gif('GIF89a later'), FIELDS);
        const parts = entryOf(store, id)!.parts;
        await backend.request('mock', 'sharedLazy', { hashes: parts });
        const { s } = shelf(store);
        const fetch = vi.spyOn(store.backend, 'request');
        const real = fetch.getMockImplementation()!;
        fetch.mockImplementation(((m: string, n: string, a?: Args) =>
            m === 'shared' && n === 'fetch' ? Promise.resolve({ fetched: [], missing: parts }) : real(m, n, a)) as typeof backend.request);
        s.want(ACC, id);
        await waitUntil(() => s.items(ACC)[0]!.state === 'missing');
        s.want(ACC, id);
        await new Promise((r) => setTimeout(r, 20));
        fetch.mockImplementation(real);
        expect(s.items(ACC)[0]!.state).toBe('missing');
        await backend.request('mock', 'emit', { module: 'conn', name: 'State', args: { acc: ACC, state: 'connected' } });
        await waitUntil(() => s.items(ACC)[0]!.state === 'remote');
        s.want(ACC, id);
        await waitUntil(() => s.items(ACC)[0]!.state === 'ready');
        expect(frames('shared', 'fetch').length).toBeGreaterThanOrEqual(1);
        await backend.stop();
    });
});

describe('making room (D21)', () => {
    /** Another device's saved GIF filling `parts` of the pool: its entry and its saved.* items. */
    async function seed(backend: Backend, n: number, parts: number, over: Record<string, unknown> = {}) {
        const id = (n + 1).toString(16).padStart(2, '0').repeat(32);
        const hashes = Array.from({ length: parts }, (_, i) => `${id.slice(0, 56)}${i.toString(16).padStart(8, '0')}`);
        for (const key of partItems(id, parts)) await backend.request('shared', 'publish', { acc: ACC, key, audience: 'whitelist', value: '{}', blobs: [] });
        await backend.request('mock', 'syncRemote', {
            acc: ACC,
            key: `gif/${id}`,
            value: JSON.stringify({ name: `${n}.gif`, type: 'image/gif', size: 10, width: 1, height: 1, added: 1000 + n, key: 'a'.repeat(64), iv: 'b'.repeat(24), parts: hashes, ...over }),
        });
        return id;
    }

    it('a full pool: the least recently used item goes whole (its entry, every saved.* key, its cached bytes), the new one is saved, told once', async () => {
        const { backend, store } = await onMock();
        const ids: string[] = [];
        for (let n = 0; n < POOL_PARTS / 50; n++) ids.push(await seed(backend, n, 50));
        const onEvicted = vi.fn();
        const { s } = shelf(store, { onEvicted });
        await waitUntil(() => s.entries(ACC).length === ids.length);
        const { id, evicted } = await s.save(ACC, gif('GIF89a new'), FIELDS);
        expect(evicted).toBe(1);
        expect(onEvicted).toHaveBeenCalledExactlyOnceWith(ACC, 1);
        expect(s.entries(ACC).map((x) => x.id)).not.toContain(ids[0]);
        expect(s.entries(ACC).map((x) => x.id)).toContain(id);
        expect(s.entries(ACC)).toHaveLength(ids.length);
        const keys = await savedKeys(backend);
        expect(keys.filter((k) => k.startsWith(`saved.${ids[0]!.slice(0, 16)}.`))).toEqual([]);
        expect(keys.filter((k) => k.startsWith(`saved.${ids[1]!.slice(0, 16)}.`))).toHaveLength(13);
        await backend.stop();
    });

    it('`used` outranks `added`: the item sent lately stays, the older unused one goes', async () => {
        const { backend, store } = await onMock();
        const old = await seed(backend, 0, 50, { used: 999_999 });
        const newer = await seed(backend, 1, 50);
        for (let n = 2; n < POOL_PARTS / 50; n++) await seed(backend, n, 50, { used: 999_999 });
        const { s } = shelf(store);
        await waitUntil(() => s.entries(ACC).length === POOL_PARTS / 50);
        await s.save(ACC, gif('GIF89a more'), FIELDS);
        expect(s.entries(ACC).map((x) => x.id)).toContain(old);
        expect(s.entries(ACC).map((x) => x.id)).not.toContain(newer);
        await backend.stop();
    });

    it('a send writes `used` only when the one held is more than a day old', async () => {
        const { backend, store, frames } = await onMock();
        let now = 1_700_000_000_000;
        const { s } = shelf(store, { now: () => now });
        const { id } = await s.save(ACC, gif('GIF89a fav'), FIELDS);
        const writes = () => frames('sync', 'set').filter((f) => f.key === `gif/${id}`).length;
        const n = writes();
        now += 3600_000;
        await s.touch(ACC, id);
        expect(writes()).toBe(n);
        now += 86_400_000;
        await s.touch(ACC, id);
        expect(writes()).toBe(n + 1);
        expect(entryOf(store, id)!.used).toBe(Math.floor(now / 1000));
        now += 3600_000;
        await s.touch(ACC, id);
        expect(writes()).toBe(n + 1);
        await backend.stop();
    });

    it("the server's refusal mid-save makes room the same way, then the save goes through", async () => {
        const { backend, store } = await onMock();
        const old = await seed(backend, 0, 4);
        const { s } = shelf(store);
        await waitUntil(() => s.entries(ACC).length === 1);
        await backend.request('mock', 'sharedFull', { after: 0, once: true });
        const { id, evicted } = await s.save(ACC, gif('GIF89a after'), FIELDS);
        expect(evicted).toBe(1);
        expect(s.entries(ACC).map((x) => x.id)).toEqual([id]);
        expect((await savedKeys(backend)).some((k) => k.startsWith(`saved.${old.slice(0, 16)}.`))).toBe(false);
        expect(await savedKeys(backend)).toEqual([`saved.${id.slice(0, 16)}.0`]);
        await backend.stop();
    });

    it('one past 4 MiB is refused up front and removes nothing', async () => {
        const { backend, store } = await onMock();
        const ids = [await seed(backend, 0, 50), await seed(backend, 1, 50)];
        const onEvicted = vi.fn();
        const { s } = shelf(store, { onEvicted });
        await waitUntil(() => s.entries(ACC).length === 2);
        await expect(s.save(ACC, bytesOf(ITEM_MAX_BYTES + 1), FIELDS)).rejects.toBeInstanceOf(ShelfTooLarge);
        expect(s.entries(ACC).map((x) => x.id).sort()).toEqual(ids.sort());
        expect(onEvicted).not.toHaveBeenCalled();
        await backend.stop();
    });

    it('evict false (the move of the installation\'s GIFs): a full pool is "Storage full", nothing removed', async () => {
        const { backend, store } = await onMock();
        for (let n = 0; n < POOL_PARTS / 50; n++) await seed(backend, n, 50);
        const { s } = shelf(store);
        await waitUntil(() => s.entries(ACC).length === POOL_PARTS / 50);
        await expect(s.save(ACC, gif('GIF89a local'), FIELDS, { evict: false })).rejects.toBeInstanceOf(ShelfFull);
        expect(s.entries(ACC)).toHaveLength(POOL_PARTS / 50);
        await backend.stop();
    });

    it("another device's entry arriving, or a read, removes nothing", async () => {
        const { backend, store, frames } = await onMock();
        for (let n = 0; n < POOL_PARTS / 50 + 2; n++) await seed(backend, n, 50);
        const { s } = shelf(store);
        await waitUntil(() => s.entries(ACC).length === POOL_PARTS / 50 + 2);
        s.items(ACC);
        await new Promise((r) => setTimeout(r, 30));
        expect(frames('sync', 'delete')).toEqual([]);
        expect(frames('shared', 'retract')).toEqual([]);
        await backend.stop();
    });
});
