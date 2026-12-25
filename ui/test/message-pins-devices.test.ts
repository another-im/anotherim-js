// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import type { ChatEntry, Message } from '../src/protocol/model.js';
import { pins } from '../src/state/pins.js';
import { Store } from '../src/state/store.js';
import { syncStore } from '../src/state/sync.js';
import { MIRROR } from '../src/state/workspace-pins.js';
import { waitUntil } from './timing.js';

/*
 * Pinned messages on two devices of one account that do not see each other's
 * changes at once, and beside a version through 0.11-rc2, which keeps a
 * chat's pins as one list and writes it whole ("pins must never be lost",
 * the owner, 2026-12-25). As workspace-pins-devices.test.ts, for a chat.
 */

const REAL = { ...MIRROR };
const QUICK = { still: 80, settle: 10, retry: 30 };
const ACC = 'ann@another.im';
const CHAT = 'pavel@another.im';
const LIST = `pins/${CHAT}`;

interface Entry {
    key: string;
    value: string;
    ts: number;
    deleted: boolean;
    dev?: number;
}
interface Pin {
    id: string;
    at: number;
    also?: string[];
}

const running: Backend[] = [];
beforeEach(() => {
    Object.assign(MIRROR, QUICK);
});
afterEach(async () => {
    // The timers of a stopped page's lists.
    await rest(120);
    for (const b of running.splice(0)) await b.stop();
    Object.assign(MIRROR, REAL);
    localStorage.clear();
    vi.restoreAllMocks();
});

const rest = (ms = 60) => new Promise((r) => setTimeout(r, ms));
const now = () => Date.now() * 1000;
const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => `m${from + i}`);
const msg = (id: string, more: Partial<Message> = {}) => ({ server_id: id, timestamp: 1, ...more }) as Message;
const listEntry = (ids: readonly string[], ts = now() - 60_000_000, chat = CHAT): Entry => ({ key: `pins/${chat}`, value: JSON.stringify(ids.map((id, i) => ({ id, at: 100 + i }))), ts, deleted: false });

async function device(entries: Entry[] = [], opts: { synced?: boolean; chat?: string; rows?: Partial<ChatEntry>[] } = {}) {
    const backend = new Backend(new MockTransport({ autoScript: false }), { timeoutMs: 4000 });
    running.push(backend);
    await backend.start();
    await backend.request('mock', 'syncHold', { acc: ACC });
    const dev = running.length + 10;
    const merge = (e: Entry[]) => backend.request('mock', 'syncMerge', { acc: ACC, entries: e as never });
    await merge(entries);
    const store = new Store(backend);
    await store.begin();
    const p = pins(store);
    const chat = opts.chat ?? CHAT;
    // A list held is dropped at the connect: read after it.
    await waitUntil(() => store.state.connState[ACC] === 'connected');
    p.list(ACC, chat);
    await waitUntil(() => syncStore(store).loaded(ACC) && store.state.chatsListed.includes(ACC));
    if (opts.rows) (store.state.chats as ChatEntry[]).push(...(opts.rows as ChatEntry[]));
    const synced = async () => {
        await backend.request('mock', 'syncSynced', { acc: ACC });
        await waitUntil(() => syncStore(store).synced(ACC));
        await rest();
    };
    if (opts.synced !== false) await synced();
    return {
        backend,
        store,
        merge,
        link: (up: boolean) => backend.request('mock', 'emit', { module: 'conn', name: 'State', args: { acc: ACC, state: up ? 'connected' : 'disconnected' } }),
        synced,
        ids: () => p.list(ACC, chat).map((x) => x.id),
        pin: (id: string | Message) => p.pin(ACC, chat, typeof id === 'string' ? msg(id) : id),
        unpin: (id: string | Message) => p.unpin(ACC, chat, typeof id === 'string' ? msg(id) : id),
        dump: async () => (await backend.request('mock', 'syncDump', { acc: ACC, dev })) as unknown as Entry[],
    };
}
type Device = Awaited<ReturnType<typeof device>>;

/** The list as `a` wrote it, which it does only for a change of its own. */
async function mirrored(a: Device): Promise<Entry[]> {
    for (let i = 0; i < 200; i++) {
        const e = await a.dump();
        if (e.find((x) => x.key === LIST)?.value.includes('pins_base')) return e;
        await rest(20);
    }
    throw new Error('the list was not written');
}

/** Have `a` write it, its pins as they were. */
async function written(a: Device): Promise<Entry[]> {
    await a.pin('m0');
    await mirrored(a);
    await a.unpin('m0');
    for (let i = 0; i < 200; i++) {
        const e = await a.dump();
        if (!e.find((x) => x.key === LIST)!.value.includes('"m0"')) return e;
        await rest(20);
    }
    throw new Error('the list was not written again');
}

// Both may have written the same words in the same moment.
const text = (e: Entry[]) => JSON.stringify(e.map(({ dev: _d, ...x }) => x).sort((a, b) => (a.key < b.key ? -1 : 1)));

/** Carry the entries both ways until neither writes any more. */
async function meet(a: Device, b: Device): Promise<void> {
    for (let i = 0; i < 25; i++) {
        await a.merge(await b.dump());
        await b.merge(await a.dump());
        await rest(80);
        if (text(await a.dump()) !== text(await b.dump())) continue;
        return;
    }
    throw new Error('the two devices never agree: each writes over the other');
}

/** A device of 0.10 to 0.11-rc2 (its pins.ts): the chat's list whole, nothing of it kept but id, at and also. */
class Old {
    list: Pin[] = [];
    ts = 0;
    dev = 99;
    take(entries: Entry[]): void {
        const e = entries.find((x) => x.key === LIST);
        if (!e || e.ts <= this.ts) return;
        this.ts = e.ts;
        this.list = e.deleted ? [] : (JSON.parse(e.value) as Pin[]).map(({ id, at, also }) => ({ id, at, ...(also?.length ? { also } : {}) }));
    }
    get ids(): string[] {
        return this.list.map((p) => p.id);
    }
    pin(id: string): void {
        this.list = [...this.list, { id, at: Math.floor(Date.now() / 1000) }];
    }
    unpin(id: string): void {
        this.list = this.list.filter((p) => p.id !== id);
    }
    entries(ts = (Date.now() + 5) * 1000): Entry[] {
        this.ts = Math.max(ts, this.ts + 1);
        return [{ key: LIST, value: this.list.length ? JSON.stringify(this.list) : '', ts: this.ts, deleted: !this.list.length, dev: this.dev }];
    }
}

const set = (x: readonly string[]) => [...x].sort();

describe('pinned messages, two devices', () => {
    it('three pinned on one, another on the second that has not seen them: all four on both', async () => {
        const a = await device();
        const b = await device();
        for (const id of range(1, 3)) await a.pin(id);
        await rest(5);
        await b.pin('m4');
        await meet(a, b);
        expect(set(a.ids())).toEqual(range(1, 4));
        expect(b.ids()).toEqual(a.ids());
    });

    it('one unpins while the other pins: the unpin stands, the pin stays', async () => {
        const a = await device([listEntry(range(1, 3))]);
        const b = await device([listEntry(range(1, 3))]);
        await meet(a, b);
        await a.unpin('m2');
        await rest(5);
        await b.pin('m4');
        await meet(a, b);
        expect(a.ids()).toEqual(['m1', 'm3', 'm4']);
        expect(b.ids()).toEqual(a.ids());
    });

    it('the same message under another of its ids is one pin, and unpinned on one device it is unpinned', async () => {
        const a = await device();
        const b = await device();
        // Not archived where a pinned it; b has the server's id.
        await a.pin(msg('', { own_id: 'own-1' }));
        await b.pin(msg('srv-1', { own_id: 'own-1', origin_id: 'org-1' }));
        await b.pin('m2');
        await meet(a, b);
        await waitUntil(() => a.ids().length === 2 && b.ids().length === 2);
        expect(b.ids()).toEqual(a.ids());
        await a.unpin(msg('srv-1', { own_id: 'own-1', origin_id: 'org-1' }));
        await meet(a, b);
        expect(a.ids()).toEqual(['m2']);
        expect(b.ids()).toEqual(['m2']);
        // And pinned again.
        await rest(1100);
        await b.pin(msg('srv-1', { own_id: 'own-1' }));
        await meet(a, b);
        expect(set(a.ids())).toEqual(['m2', 'srv-1']);
    });

    it("in a room a pin is its stanza-id's alone: an id another sender chose unpins nothing", async () => {
        const chat = 'tacky@conference.another.im?join';
        const a = await device([], { chat });
        await a.pin(msg('room-1', { origin_id: 'x', own_id: 'x' }));
        await a.pin(msg('room-2', { origin_id: 'x', own_id: 'x' }));
        await a.unpin(msg('room-2', { origin_id: 'x', own_id: 'x' }));
        expect(a.ids()).toEqual(['room-1']);
    });

    it('before the store is in step the pin alone is written, never the list', async () => {
        const b = await device([listEntry(['m1'])], { synced: false });
        const was = (await b.dump()).find((e) => e.key === LIST);
        await b.pin('m/2 ü');
        const got = await b.dump();
        expect(got.find((e) => e.key === LIST)).toEqual(was);
        expect(got.filter((e) => e.key !== LIST).map((e) => e.key)).toEqual([`msgpin/${CHAT}/m%2F2%20%C3%BC`]);
        await rest();
        expect(b.ids()).toEqual(['m1', 'm/2 ü']);
    });

    it('a message this device does not hold, or that is gone, stays pinned', async () => {
        const a = await device([listEntry(range(1, 2))]);
        // None of them is in the mock's history: not found, and kept.
        expect(pins(a.store).list(ACC, CHAT).map((p) => p.timestamp)).toEqual([0, 0]);
        await a.backend.request('mock', 'emit', { module: 'message', name: 'Removed', args: { acc: ACC, jid: CHAT, id: 'x', timestamp: 1 } });
        await a.backend.request('mock', 'emit', { module: 'message', name: 'Cleared', args: { acc: ACC, jid: CHAT } });
        await rest();
        expect(a.ids()).toEqual(['m1', 'm2']);
        expect((await a.dump()).filter((e) => e.key.startsWith('msgpin/') && e.value.includes('at')).length).toBe(2);
    });

    it('a chat with no row any more keeps its pins', async () => {
        const a = await device([listEntry(['m1'], undefined, 'gone@example.org')], { chat: 'gone@example.org' });
        await a.pin('m2');
        expect((await a.dump()).filter((e) => e.key.startsWith('msgpin/gone@example.org/')).length).toBe(2);
        expect(a.ids()).toEqual(['m1', 'm2']);
    });

    it('a store that refuses the pin says so; the pins there stay', async () => {
        const a = await device([listEntry(['m1'])], { synced: false });
        const real = a.store.api.wire.sync.set.bind(a.store.api.wire.sync);
        const asked = vi.spyOn(a.store.api.wire.sync, 'set').mockImplementation(((args: { acc: string; ns: string; key: string; value: string }) =>
            args.key.startsWith('msgpin/') ? Promise.reject(new Error('sync: the store would hold more')) : real(args)) as never);
        await a.synced();
        await expect(a.pin('m2')).rejects.toThrow('hold more');
        await rest(250);
        expect(a.ids()).toEqual(['m1']);
        expect(asked.mock.calls.length).toBeLessThan(6);
    });

    it('the list grows past what the store takes while the other listens: what is cut from it is not unpinned (V2)', async () => {
        const id = (i: number) => `2f0c3a52-6c1e-4d0b-9a57-${String(i).padStart(12, '0')}`;
        const b = await device();
        const put = (i: number) => b.pin(msg(id(i), { own_id: `own-${id(i)}` }));
        for (let i = 0; i < 60; i++) await put(i);
        await mirrored(b);
        const a = await device(await b.dump());
        const list = async () => (await b.dump()).find((e) => e.key === LIST)!.value;
        let n = 60;
        while (!/ cut"/.test(await list())) {
            expect(n).toBeLessThan(200);
            await put(n++);
            await put(n++);
            for (let i = 0; i < 200 && !(await list()).includes(id(n - 1)) && !/ cut"/.test(await list()); i++) await rest(10);
            await a.merge(await b.dump());
        }
        await rest(200);
        await b.merge(await a.dump());
        await rest(200);
        expect(a.ids()).toHaveLength(n);
        expect(b.ids()).toEqual(a.ids());
    });

    it('an unpin of long ago still holds for the message under another id (V5), and is not swept over a pin made meanwhile (F)', async () => {
        const at = now() - 91 * 86400e6;
        const on: Entry = { key: `msgpin/${CHAT}/srv-1`, value: '{"at":100,"also":["own-1"]}', ts: at - 10, deleted: false };
        const off: Entry = { key: `msgpin/${CHAT}/own-1`, value: '{"off":true,"also":["srv-1"]}', ts: at, deleted: false };
        const m1: Entry = { key: `msgpin/${CHAT}/m1`, value: '{"off":true}', ts: at, deleted: false };
        const b = await device([on, off, m1], { synced: false });
        await b.pin('m1');
        await rest(5);
        const a = await device([on, off, m1]);
        await rest();
        expect(a.ids()).toEqual([]);
        await b.synced();
        await meet(a, b);
        expect(a.ids()).toEqual(['m1']);
        expect(b.ids()).toEqual(['m1']);
    });

    it('one message pinned under its own id on each device, the list written between (E)', async () => {
        const a = await device();
        const b = await device();
        // Not archived where b pinned it, and a has not heard.
        await b.pin(msg('', { own_id: 'own-1' }));
        // `at` is in seconds: b's is the older one.
        await rest(1100);
        await a.pin(msg('srv-1', { own_id: 'own-1' }));
        await mirrored(a);
        await meet(a, b);
        await rest(200);
        expect(a.ids()).toEqual(['own-1']);
        expect(b.ids()).toEqual(['own-1']);
    });

    it('a pin whose write failed is said to have failed, whatever the reason (G)', async () => {
        const a = await device([listEntry(['m1'])]);
        const real = a.store.api.wire.sync.set.bind(a.store.api.wire.sync);
        const down = vi.spyOn(a.store.api.wire.sync, 'set').mockImplementation(((x: { key: string }) => (x.key.startsWith('msgpin/') ? Promise.reject(new Error('timed out')) : real(x as never))) as never);
        await expect(a.pin('m2')).rejects.toThrow('timed out');
        await expect(a.unpin('m1')).rejects.toThrow('timed out');
        down.mockRestore();
        await rest(200);
        expect(a.ids()).toEqual(['m1']);
    });

    it('two hundred pins: all on both, the list within what the store takes', async () => {
        const a = await device();
        const b = await device();
        const ids = Array.from({ length: 200 }, (_, i) => `2f0c3a52-6c1e-4d0b-9a57-${String(i).padStart(12, '0')}`);
        await Promise.all(ids.map((id) => a.pin(msg(id, { own_id: `own-${id}` }))));
        await rest(5);
        await b.pin('m1');
        await meet(a, b);
        expect(set(a.ids())).toEqual(set([...ids, 'm1']));
        expect(b.ids()).toEqual(a.ids());
        const list = (await a.dump()).find((e) => e.key === LIST)!.value;
        expect(list.length).toBeLessThan(16384);
        expect((JSON.parse(list) as Pin[]).length).toBeGreaterThan(60);
    });

    it('nothing of a secret chat goes to the store, nor of one that cannot be told from it', async () => {
        const otr = 'reed@example.net/phone';
        const tg = '100200300+e2e-7@telegram.example.org';
        const a = await device([listEntry(['s1'], undefined, otr), listEntry(['t1'], undefined, tg)]);
        await rest(80);
        expect((await a.dump()).filter((e) => e.key.startsWith('msgpin/'))).toEqual([]);
        const b = await device([], { chat: otr, rows: [{ jid: otr, acc: ACC, kind: 'secret', groupchat: false }] });
        await b.pin('s2');
        await rest(80);
        expect(b.ids()).toEqual(['s2']);
        expect((await b.dump()).filter((e) => e.key.includes('pin'))).toEqual([]);
    });
});

describe('pinned messages beside a version through 0.11-rc2', () => {
    it('it pins one more without having seen the others: none is lost, on it neither', async () => {
        const a = await device();
        const old = new Old();
        for (const id of range(1, 3)) await a.pin(id);
        old.pin('m4');
        await a.merge(old.entries());
        await rest(200);
        expect(set(a.ids())).toEqual(range(1, 4));
        old.take(await a.dump());
        expect(old.ids).toEqual(a.ids());
    });

    it('what it unpins is taken; what it had not seen unpinned stays so, what it had not seen pinned too', async () => {
        const a = await device([listEntry(range(1, 4))]);
        const old = new Old();
        old.take(await written(a));
        await a.unpin('m1');
        await a.pin('m5');
        old.unpin('m3');
        await a.merge(old.entries());
        await rest(200);
        expect(a.ids()).toEqual(['m2', 'm4', 'm5']);
        old.take(await a.dump());
        expect(old.ids).toEqual(['m2', 'm4', 'm5']);
        old.unpin('m5');
        old.pin('m6');
        await a.merge(old.entries());
        await rest(200);
        expect(a.ids()).toEqual(['m2', 'm4', 'm6']);
    });

    it('its last pin unpinned: taken where the list was its own; after a list of ours kept, and given back to it (V6)', async () => {
        const a = await device();
        const old = new Old();
        old.pin('m1');
        await a.merge(old.entries());
        await rest();
        expect(a.ids()).toEqual(['m1']);
        old.unpin('m1');
        await a.merge(old.entries());
        await rest();
        expect(a.ids()).toEqual([]);
        await a.pin('ours');
        const ours = (await mirrored(a)).find((e) => e.key === LIST)!;
        const { ts } = ours;
        await a.merge([{ key: LIST, value: '', ts: ts + 1000, deleted: true, dev: 99 }]);
        await rest();
        expect(a.ids()).toEqual(['ours']);
        old.ts = 0;
        const back = await mirrored(a);
        old.take(back);
        expect(old.ids).toEqual(['ours']);
        // 0.10 to 0.11-rc2 pass over the words they had last (their pins.ts, #took).
        expect(back.find((e) => e.key === LIST)!.value).not.toBe(ours.value);
    });

    it('its own list emptied after the connection broke in between: what it knew cannot be told, so kept', async () => {
        const a = await device();
        const old = new Old();
        old.pin('m1');
        await a.merge(old.entries());
        await a.link(false);
        await a.link(true);
        old.unpin('m1');
        await a.merge(old.entries());
        a.ids();
        await rest();
        expect(a.ids()).toEqual(['m1']);
    });

    it('it unpins a message and pins it again, no list written in between: pinned', async () => {
        const a = await device([listEntry(range(1, 3))]);
        const old = new Old();
        old.take(await written(a));
        for (const on of [false, true]) {
            if (on) old.pin('m2');
            else old.unpin('m2');
            await a.merge(old.entries());
            await rest(80);
            expect(set(a.ids())).toEqual(on ? ['m1', 'm2', 'm3'] : ['m1', 'm3']);
        }
    });

    it('it pins while this one is offline and pins too: both stay (V3m)', async () => {
        const a = await device([listEntry(['m1'])]);
        const old = new Old();
        old.take(await a.dump());
        await a.link(false);
        old.pin('d');
        const e = old.entries(now());
        await rest(20);
        await a.pin('c');
        await rest(250);
        expect((await a.dump()).find((x) => x.key === LIST)!.value).not.toContain('"c"');
        await a.link(true);
        await a.merge(e);
        old.take(await mirrored(a));
        expect(set(a.ids())).toEqual(['c', 'd', 'm1']);
        expect(set(old.ids)).toEqual(['c', 'd', 'm1']);
    });

    it('it pins one after another while both are online: the list is not written between them', async () => {
        Object.assign(MIRROR, REAL, { settle: 10 });
        const a = await device();
        const old = new Old();
        const sent: Entry[][] = [];
        for (const id of range(1, 3)) {
            old.pin(id);
            sent.push(old.entries(now()));
            await rest(20);
        }
        for (const e of sent) {
            await a.merge(e);
            await rest(80);
        }
        old.take(await a.dump());
        expect(a.ids()).toEqual(range(1, 3));
        expect(old.ids).toEqual(range(1, 3));
    });

    it('its unpin outlives a write that failed once', async () => {
        const a = await device([listEntry(range(1, 3))]);
        const old = new Old();
        old.take(await written(a));
        const real = a.store.api.wire.sync.set.bind(a.store.api.wire.sync);
        let n = 0;
        vi.spyOn(a.store.api.wire.sync, 'set').mockImplementation(((x: { key: string }) => (x.key.startsWith('msgpin/') && !n++ ? Promise.reject(new Error('timed out')) : real(x as never))) as never);
        old.unpin('m2');
        await a.merge(old.entries());
        await rest(200);
        expect(a.ids()).toEqual(['m1', 'm3']);
        old.take(await a.dump());
        expect(old.ids).toEqual(['m1', 'm3']);
    });

    it('the list of before is taken in once: unpinned since, it does not come back with an old copy', async () => {
        const a = await device([listEntry(range(1, 3))]);
        await a.unpin('m2');
        const c = await device([listEntry(range(1, 3)), ...(await a.dump()).filter((e) => e.key !== LIST)]);
        await meet(a, c);
        expect(c.ids()).toEqual(['m1', 'm3']);
        expect(a.ids()).toEqual(['m1', 'm3']);
    });

    it('two of this version beside it settle: no write answers a write', async () => {
        const a = await device([listEntry(range(1, 2))]);
        const b = await device([listEntry(range(1, 2))]);
        await meet(a, b);
        const old = new Old();
        old.take(await a.dump());
        old.pin('m3');
        const e = old.entries();
        await a.merge(e);
        await b.merge(e);
        await meet(a, b);
        const was = text(await a.dump());
        await rest(250);
        expect(text(await a.dump())).toBe(was);
        expect(text(await b.dump())).toBe(was);
        expect(a.ids()).toEqual(range(1, 3));
    });
});

describe('many pins at a start', () => {
    it('the entries of an account are gone through a few times, not once for each', async () => {
        const n = 400;
        const jid = (i: number) => `c${i % 40}@another.im`;
        const entries: Entry[] = Array.from({ length: n }, (_, i) => ({ key: `msgpin/${jid(i)}/m${i}`, value: JSON.stringify(i % 4 ? { at: 1000 + i } : { off: true }), ts: now() - 60_000_000 + i, deleted: false }));
        const a = await device([], { chat: jid(1) });
        const sync = syncStore(a.store);
        const all = vi.spyOn(sync, 'entries');
        await a.backend.request('mock', 'syncMerge', { acc: ACC, entries: entries as never });
        await waitUntil(() => a.ids().length === 10);
        expect(a.ids()).toEqual(Array.from({ length: 10 }, (_, i) => `m${1 + i * 40}`));
        // The same, told by one whole read as at a start.
        const b = await device(entries, { chat: jid(1), synced: false });
        const read = vi.spyOn(syncStore(b.store), 'entries');
        await b.synced();
        await waitUntil(() => b.ids().length === 10);
        for (const spy of [all, read]) expect(spy.mock.calls.filter(([, p]) => p === 'msgpin/').length).toBeLessThan(10);
    });

    it('an account signed in again in the same page starts from what its store has, not from what it had', async () => {
        const a = await device([]);
        await a.pin('m1');
        await waitUntil(() => a.ids().join() === 'm1');
        const emit = (name: string) => a.backend.request('mock', 'emit', { module: 'account', name, args: { acc: ACC } });
        await emit('Removed');
        expect(syncStore(a.store).synced(ACC)).toBe(false);
        await a.backend.request('sync', 'delete', { acc: ACC, ns: 'shared', key: `msgpin/${CHAT}/m1` });
        await a.merge([listEntry(['m7'])]);
        await a.synced();
        const back = pins(a.store);
        await waitUntil(() => back.list(ACC, CHAT).map((p) => p.id).join() === 'm7');
        await vi.waitFor(async () => expect((await a.dump()).some((e) => e.key === `msgpin/${CHAT}/m7` && !e.deleted)).toBe(true), 5000);
    });

    it('a pin told while the chat’s list is up shows, and its unpin takes it', async () => {
        const a = await device([listEntry([])]);
        await a.pin('m1');
        await a.merge([{ key: `msgpin/${CHAT}/m2`, value: JSON.stringify({ at: 9_999_999_999 }), ts: now(), deleted: false }]);
        await waitUntil(() => a.ids().join() === 'm1,m2');
        await a.merge([{ key: `msgpin/${CHAT}/m1`, value: JSON.stringify({ off: true }), ts: now() + 1000, deleted: false }]);
        await waitUntil(() => a.ids().join() === 'm2');
        await a.merge([{ key: `msgpin/${CHAT}/m2`, value: '', ts: now() + 2000, deleted: true }]);
        await waitUntil(() => a.ids().length === 0);
    });
});
