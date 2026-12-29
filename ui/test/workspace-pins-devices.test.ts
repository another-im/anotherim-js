// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Backend, BackendError } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { Store } from '../src/state/store.js';
import { syncStore } from '../src/state/sync.js';
import { canonWorkspaces, emptyValue, mergeWorkspaces, parseWorkspaces, stampOf, tags, WINDOWS, WORKSPACES_KEY, type WsRecord, type WsValue } from '../src/state/tags.js';
import { normJid, type TagMatch } from '../src/state/tag-filter.js';
import { composePins, MIRROR, movePinTo, planPins, type PinEntry } from '../src/state/workspace-pins.js';
import { workspaces } from '../src/state/workspaces.js';
import { waitUntil } from './timing.js';

/*
 * A workspace's pins on two devices of one account that do not see each
 * other's changes at once (the owner, 2026-12-25: "pins must never be
 * lost"), and beside a version through 0.11-rc2, which keeps a workspace's
 * pins as one list and writes it whole. Each device is a mock backend with a
 * sync store of its own; `meet` carries the entries between them as the
 * account's node does, the newer stamp winning.
 */

const ACC = 'ann@another.im';
const WORK = 'twork';
const chat = (n: number | string) => `c${n}@example.org`;
const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => chat(from + i));

interface Entry {
    key: string;
    value: string;
    ts: number;
    deleted: boolean;
    /** The device that wrote it. */
    dev?: number;
}

const REAL = { ...MIRROR };
const QUICK = { still: 80, settle: 10, retry: 30 };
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

async function until(done: () => Promise<boolean>): Promise<void> {
    for (let i = 0; i < 200; i++) {
        if (await done()) return;
        await rest(20);
    }
    throw new Error('not yet');
}
const rest = (ms = 60) => new Promise((r) => setTimeout(r, ms));
const pinsOf = (jids: readonly string[], acc = ACC): TagMatch[] => jids.map((jid) => ({ acc, jid }));

/** What the old version wrote: one record "Work" with this list, or none of its own. */
function oldValue(jids: readonly string[] | undefined, ts: number, id = WORK): string {
    const w: WsRecord = { id, name: 'Work', filter: { symbol: '⚙', ...(jids ? { pins: pinsOf(jids) } : {}) }, ts };
    return canonWorkspaces({ ...emptyValue(), workspaces: [w] });
}

interface Device {
    backend: Backend;
    store: Store;
    pins: () => string[];
    pin: (jid: string, on?: boolean, acc?: string) => Promise<void>;
    move: (jid: string, place: number) => Promise<void>;
    dump: (acc?: string) => Promise<Entry[]>;
    merge: (e: Entry[], acc?: string) => Promise<unknown>;
    synced: (acc?: string) => Promise<void>;
    link: (up: boolean) => Promise<unknown>;
}

/** A device of this version. `entries` are what its store holds at the start, `local` the records kept on it, `synced` false one not in step with the server yet. */
async function device(entries: Entry[] = [], opts: { synced?: boolean; local?: string; saved?: string; accounts?: string[] } = {}): Promise<Device> {
    const backend = new Backend(new MockTransport({ autoScript: false, ...(opts.accounts ? { accounts: opts.accounts } : {}) }), { timeoutMs: 4000 });
    running.push(backend);
    const merge = (e: Entry[], acc = ACC) => backend.request('mock', 'syncMerge', { acc, entries: e as never });
    await backend.start();
    for (const acc of opts.accounts ?? [ACC]) await backend.request('mock', 'syncHold', { acc });
    const dev = running.length + 10;
    if (opts.saved) await backend.request('setting', 'set', { key: WINDOWS, value: opts.saved });
    if (opts.local) await backend.request('setting', 'set', { key: WINDOWS, value: JSON.stringify({ value: JSON.parse(opts.local), undocked: {} }) });
    await merge(entries);
    const store = new Store(backend);
    await store.begin();
    await waitUntil(() => tags(store).loaded && syncStore(store).loaded(ACC) && store.state.connState[ACC] === 'connected');
    const synced = async (acc = ACC) => {
        await backend.request('mock', 'syncSynced', { acc });
        await waitUntil(() => syncStore(store).synced(acc));
        await rest();
    };
    const ws = workspaces(store);
    const w = () => ws.list.find((x) => x.id === WORK)!;
    if (opts.synced !== false) await synced();
    return {
        backend,
        store,
        synced,
        merge,
        link: (up) => backend.request('mock', 'emit', { module: 'conn', name: 'State', args: { acc: ACC, state: up ? 'connected' : 'disconnected' } }),
        pins: () => (w()?.filter.pins ?? []).map((p) => p.jid),
        pin: (jid, on = true, acc = ACC) => ws.pin(w(), acc, jid, on),
        move: (jid, place) => ws.movePin(w(), ACC, jid, place),
        dump: async (acc = ACC) => (await backend.request('mock', 'syncDump', { acc, dev })) as unknown as Entry[],
    };
}

// Both may have written the same words in the same moment.
const sorted = (e: Entry[]) => JSON.stringify(e.map(({ dev: _d, ...x }) => x).sort((a, b) => (a.key < b.key ? -1 : 1)));

/** Carry the entries both ways until neither writes any more. */
async function meet(a: Device, b: Device, acc = ACC): Promise<void> {
    for (let i = 0; i < 25; i++) {
        await a.merge(await b.dump(acc), acc);
        await b.merge(await a.dump(acc), acc);
        await rest(40);
        if (sorted(await a.dump(acc)) === sorted(await b.dump(acc))) {
            await rest(60);
            if (sorted(await a.dump(acc)) === sorted(await b.dump(acc))) return;
        }
    }
    throw new Error('the two devices never agree: each writes over the other');
}

/** Work on both, as the account's node has it. */
const WORK_ENTRY = (jids?: readonly string[], ts = Date.now() * 1000 - 60_000_000): Entry => ({ key: WORKSPACES_KEY, value: oldValue(jids, ts), ts, deleted: false });

/** Work's list as `a` last wrote it. */
const listed = async (a: Device) => parseWorkspaces((await a.dump()).find((e) => e.key === WORKSPACES_KEY)!.value)!.workspaces.find((w) => w.id === WORK)!;
/** Have `a` write the list for the older versions, its pins as they were: it does so only for a change. */
async function written(a: Device): Promise<void> {
    const has = async () => (await listed(a)).filter.pins?.some((p) => p.jid === chat('x')) ?? false;
    await a.pin(chat('x'));
    await until(has);
    await a.pin(chat('x'), false);
    await until(async () => !(await has()));
}

/** A device of 0.10 to 0.11-rc2: the whole list, the newer record whole (its tags.ts, the merge is the same function). */
class Old {
    v: WsValue = emptyValue();
    /** Later than what was done just before, in the same millisecond too. */
    now = () => (Date.now() + 5) * 1000;
    ts = 0;
    dev = 99;
    take(entries: Entry[]): void {
        const e = entries.find((x) => x.key === WORKSPACES_KEY);
        if (!e || e.ts <= this.ts) return;
        this.ts = e.ts;
        this.v = mergeWorkspaces(this.v, parseWorkspaces(e.value)!);
    }
    get rec(): WsRecord {
        return this.v.workspaces.find((w) => w.id === WORK)!;
    }
    get pins(): string[] {
        return (this.rec.filter.pins ?? []).map((p) => p.jid);
    }
    set(jids: readonly string[]): void {
        this.rec.filter = { ...this.rec.filter, pins: pinsOf(jids) };
        this.rec.ts = Math.max(this.now(), stampOf(this.v) + 1);
    }
    /** The editor's save: the record made anew from what it knows. */
    rename(name: string): void {
        const { id, filter } = this.rec;
        const ts = Math.max(this.now(), stampOf(this.v) + 1);
        this.v.workspaces = this.v.workspaces.map((w) => (w.id === WORK ? { id, name, filter, ts } : w));
    }
    entries(at = this.now()): Entry[] {
        this.ts = Math.max(at, this.ts + 1);
        return [{ key: WORKSPACES_KEY, value: canonWorkspaces(this.v), ts: this.ts, deleted: false, dev: this.dev }];
    }
}

const set = (xs: readonly string[]) => [...xs].sort();

describe('two devices', () => {
    it('ten pinned on one, another on the second that has not seen them: all eleven on both, in one order', async () => {
        const a = await device([WORK_ENTRY()]);
        const b = await device([WORK_ENTRY()]);
        for (const c of range(1, 10)) await a.pin(c);
        await b.pin(chat(11));
        await meet(a, b);
        expect(set(a.pins())).toEqual(set(range(1, 11)));
        expect(b.pins()).toEqual(a.pins());
        expect(a.pins()).toEqual(range(1, 11));
    });

    it("the same over a list both had: neither device's pin nor unpin undoes the other's", async () => {
        const a = await device([WORK_ENTRY(range(1, 4))]);
        const b = await device([WORK_ENTRY(range(1, 4))]);
        await meet(a, b);
        await a.pin(chat(2), false);
        await a.pin(chat('a'));
        await b.pin(chat('b'));
        await b.pin(chat(4), false);
        await meet(a, b);
        expect(a.pins()).toEqual([chat(1), chat(3), chat('a'), chat('b')]);
        expect(b.pins()).toEqual(a.pins());
    });

    it('the pins of before, shown from the accounts’ list, are taken as its own by both at once', async () => {
        const a = await device([WORK_ENTRY()]);
        const b = await device([WORK_ENTRY()]);
        for (const d of [a, b]) {
            for (const jid of ['pavel@another.im', 'nadia@example.org']) await d.backend.request('chatlist', 'pin', { acc: ACC, jid });
            await waitUntil(() => d.store.state.chats.find((c) => c.jid === 'nadia@example.org')?.pinned === 2);
        }
        await a.pin(chat(1));
        await b.pin(chat(2));
        await meet(a, b);
        expect(a.pins()).toEqual(['pavel@another.im', 'nadia@example.org', chat(1), chat(2)]);
        expect(b.pins()).toEqual(a.pins());
    });

    it('both put them in another order: one order on both, none lost', async () => {
        const a = await device([WORK_ENTRY(range(1, 6))]);
        const b = await device([WORK_ENTRY(range(1, 6))]);
        await meet(a, b);
        await a.move(chat(6), 1);
        await b.move(chat(1), 4);
        expect(a.pins()).toEqual([chat(6), ...range(1, 5)]);
        expect(b.pins()).toEqual([chat(2), chat(3), chat(4), chat(1), chat(5), chat(6)]);
        await meet(a, b);
        expect(a.pins()).toEqual([chat(6), chat(2), chat(3), chat(4), chat(1), chat(5)]);
        expect(b.pins()).toEqual(a.pins());
    });

    it('before its store is in step a device writes the pin alone, never the list', async () => {
        const a = await device([WORK_ENTRY()]);
        for (const c of range(1, 10)) await a.pin(c);
        const b = await device([], { synced: false, local: oldValue(undefined, 5) });
        await b.pin(chat(11));
        expect((await b.dump()).map((e) => e.key)).toEqual([`wspin/${WORK}/${chat(11)}`]);
        expect(b.pins()).toEqual([chat(11)]);
        await b.merge(await a.dump());
        await b.synced();
        await meet(a, b);
        expect(b.pins()).toEqual(range(1, 11));
        expect(a.pins()).toEqual(range(1, 11));
    });

    it('a workspace deleted on one while the other pins in it comes back with all its pins', async () => {
        const a = await device([WORK_ENTRY(range(1, 3))]);
        const b = await device([WORK_ENTRY(range(1, 3))]);
        await meet(a, b);
        await tags(a.store).remove(WORK);
        await rest(5);
        await b.pin(chat(4));
        await meet(a, b);
        expect(a.pins()).toEqual(range(1, 4));
        await tags(a.store).remove(WORK);
        await meet(a, b);
        expect(tags(b.store).record(WORK)).toBeUndefined();
    });

    it('the pins of a workspace removed over a month ago leave the store', async () => {
        const a = await device([WORK_ENTRY(range(1, 3))]);
        await until(async () => (await a.dump()).filter((e) => e.key.startsWith('wspin/')).length === 3);
        const pins = (await a.dump()).filter((e) => e.key.startsWith('wspin/'));
        const gone = (days: number): Entry => {
            const ts = (Date.now() - days * 86400e3) * 1000;
            return { key: WORKSPACES_KEY, value: canonWorkspaces({ ...emptyValue(), removed: [{ id: WORK, ts }] }), ts: Date.now() * 1000, deleted: false };
        };
        const left = async (days: number) => (await (await device([gone(days), ...pins])).dump()).filter((e) => e.key.startsWith('wspin/') && !e.deleted).length;
        expect(await left(10)).toBe(3);
        expect(await left(31)).toBe(0);
    });

    it("a device without one of the accounts keeps that account's pins in the list", async () => {
        const BOB = 'bob@work.example';
        const mixed = canonWorkspaces({ ...emptyValue(), workspaces: [{ id: WORK, name: 'Work', filter: { pins: [...pinsOf([chat(1)]), ...pinsOf([chat('w')], BOB), ...pinsOf([chat(2)])] }, ts: 5 }] });
        const b = await device([{ key: WORKSPACES_KEY, value: mixed, ts: 5, deleted: false }]);
        await b.pin(chat(3));
        await b.pin(chat(1), false);
        expect(b.pins()).toEqual([chat('w'), chat(2), chat(3)]);
        const read = async () => parseWorkspaces((await b.dump()).find((e) => e.key === WORKSPACES_KEY)!.value)!;
        await until(async () => (await read()).workspaces.find((w) => w.id === WORK)!.filter.pins!.some((p) => p.jid === chat(3)));
        const v = await read();
        expect(v.workspaces.find((w) => w.id === WORK)!.filter.pins!.map((p) => `${normJid(p.acc)} ${p.jid}`)).toEqual([`${BOB} ${chat('w')}`, `${ACC} ${chat(2)}`, `${ACC} ${chat(3)}`]);
    });

    it('a pin whose entry is not here stays shown, and nothing is written for it', async () => {
        const a = await device([WORK_ENTRY(range(1, 5))]);
        await written(a);
        await rest();
        // A bucket this device cannot open yet: two of the entries.
        const all = await a.dump();
        const b = await device(all.filter((e) => ![chat(2), chat(5)].some((c) => e.key.endsWith(c))));
        await rest(200);
        expect(b.pins()).toEqual(range(1, 5));
        expect((await b.dump()).length).toBe(all.length - 2);
        await b.merge(all);
        await rest();
        expect(sorted(await b.dump())).toBe(sorted(all));
        // Unpinned there all the same.
        await b.pin(chat(5), false);
        await meet(a, b);
        expect(a.pins()).toEqual(range(1, 4));
    });

    it('a store that refuses the pin: it is kept in the list, and nobody asks for ever', async () => {
        const a = await device([WORK_ENTRY(range(1, 2))]);
        await rest();
        const real = a.store.api.wire.sync.set.bind(a.store.api.wire.sync);
        const asked = vi.spyOn(a.store.api.wire.sync, 'set').mockImplementation(((args: { acc: string; ns: string; key: string; value: string }) =>
            args.key.startsWith('wspin/') ? Promise.reject(new Error('sync: the store would hold more')) : real(args)) as never);
        await a.pin(chat(3));
        await rest(250);
        expect(a.pins()).toEqual(range(1, 3));
        expect(asked.mock.calls.length).toBeLessThan(6);
        asked.mockRestore();
        // Taken in by the next one that can.
        const b = await device(await a.dump());
        await until(async () => (await b.dump()).some((e) => e.key.endsWith(chat(3)) && !e.deleted));
        expect(b.pins()).toEqual(range(1, 3));
    });

    it('the list grows past what the store takes while the other listens: what is cut from it is not unpinned (V1)', async () => {
        const b = await device([WORK_ENTRY(range(1, 110))]);
        await written(b);
        const a = await device(await b.dump());
        const cut = async () => !!(await listed(b)).pins_base?.cut;
        for (let i = 111; !(await cut()); i += 5) {
            expect(i).toBeLessThan(300);
            for (const c of range(i, i + 4)) await b.pin(c);
            await until(async () => (await cut()) || (await listed(b)).filter.pins!.some((p) => p.jid === chat(i + 4)));
            await a.merge(await b.dump());
        }
        await rest(200);
        expect(a.pins()).toEqual(b.pins());
        await b.merge(await a.dump());
        await rest(200);
        expect(b.pins()).toHaveLength(set(a.pins()).length);
        expect(b.pins().length).toBeGreaterThan(110);
        expect((await a.dump()).filter((e) => e.key.startsWith('wspin/') && e.value.includes('off'))).toHaveLength(1);
    });

    it('three hundred pins: all of them on both, the value within what the store takes', async () => {
        const a = await device([WORK_ENTRY(range(1, 100))]);
        await rest();
        await Promise.all(range(101, 300).map((c) => a.pin(c)));
        const b = await device([WORK_ENTRY(range(1, 100))]);
        await b.pin(chat('b'));
        await meet(a, b);
        expect(set(a.pins())).toEqual(set([...range(1, 300), chat('b')]));
        expect(b.pins()).toEqual(a.pins());
        const text = (await a.dump()).find((e) => e.key === WORKSPACES_KEY)!.value;
        expect(text.length).toBeLessThan(16384);
        // An older version sees the first of them.
        const seen = parseWorkspaces(text)!.workspaces.find((w) => w.id === WORK)!.filter.pins!;
        expect(seen.length).toBeGreaterThan(80);
        expect(seen.map((p) => p.jid)).toEqual(a.pins().slice(0, seen.length));
    });
});

describe('the update, and versions through 0.11-rc2 beside it', () => {
    it('two devices that had gone out of step: both lists are taken in, and once only', async () => {
        const a = await device([WORK_ENTRY(range(1, 10))]);
        const b = await device([WORK_ENTRY([chat(11), chat(3)])]);
        await meet(a, b);
        expect(set(a.pins())).toEqual(set(range(1, 11)));
        expect(b.pins()).toEqual(a.pins());
        // Unpinned now, it stays so for a third device that updates with the old list still on it.
        await a.pin(chat(3), false);
        const c = await device(await a.dump(), { local: oldValue(range(1, 10), WORK_ENTRY().ts) });
        await meet(a, c);
        expect(set(c.pins())).toEqual(set(range(1, 11).filter((x) => x !== chat(3))));
        expect(a.pins()).toEqual(c.pins());
    });

    it('an older version that has not seen the ten pins one more: none is lost, on it neither', async () => {
        const a = await device([WORK_ENTRY([])]);
        const old = new Old();
        old.take(await a.dump());
        for (const c of range(1, 10)) await a.pin(c);
        await rest(5);
        old.set([...old.pins, chat(11)]);
        await a.merge(old.entries());
        await waitUntil(() => a.pins().length === 11);
        expect(set(a.pins())).toEqual(set(range(1, 11)));
        await until(async () => (await listed(a)).filter.pins!.length === 11);
        old.take(await a.dump());
        expect(old.pins).toEqual(a.pins());
    });

    it('one unpinned here while the older version did not know stays unpinned; what it unpins and moves is taken', async () => {
        const a = await device([WORK_ENTRY(range(1, 6))]);
        await written(a);
        const old = new Old();
        old.take(await a.dump());
        await a.pin(chat(1), false);
        await a.pin(chat(7));
        await rest(5);
        // It still lists c1, unpins c2 and puts c6 first.
        old.set([chat(6), chat(1), chat(3), chat(4), chat(5)]);
        await a.merge(old.entries());
        await waitUntil(() => a.pins()[0] === chat(6));
        await until(async () => (await listed(a)).filter.pins!.some((p) => p.jid === chat(7)));
        expect(a.pins()).toEqual([chat(6), chat(3), chat(4), chat(5), chat(7)]);
        old.take(await a.dump());
        expect(old.pins).toEqual(a.pins());
        // In step again: a pin and an unpin of its own.
        old.set([...old.pins.filter((x) => x !== chat(3)), chat(8)]);
        await a.merge(old.entries());
        await waitUntil(() => a.pins().includes(chat(8)));
        await rest();
        expect(a.pins()).toEqual([chat(6), chat(4), chat(5), chat(7), chat(8)]);
    });

    it('its editor drops what it does not know of the record: its list only adds then', async () => {
        const a = await device([WORK_ENTRY(range(1, 3))]);
        await written(a);
        const old = new Old();
        old.take(await a.dump());
        await a.pin(chat(4));
        old.rename('Job');
        old.set([...old.pins, chat(5)]);
        await a.merge(old.entries());
        await waitUntil(() => a.pins().includes(chat(5)));
        await rest();
        expect(tags(a.store).record(WORK)!.name).toBe('Job');
        expect(set(a.pins())).toEqual(set(range(1, 5)));
    });

    it('two of this version beside an older one settle: no write answers a write', async () => {
        const a = await device([WORK_ENTRY(range(1, 3))]);
        const b = await device([WORK_ENTRY(range(1, 3))]);
        await meet(a, b);
        const old = new Old();
        old.take(await a.dump());
        old.set([...old.pins, chat(4)]);
        const e = old.entries();
        await a.merge(e);
        await b.merge(e);
        await meet(a, b);
        expect(a.pins()).toEqual(range(1, 4));
        expect(b.pins()).toEqual(range(1, 4));
    });
});

const BOB = 'bob@work.example';

describe('an older version pinning while both are online', () => {
    it('one after another: the list is not written between them, so none is replaced on its way (T2b)', async () => {
        Object.assign(MIRROR, REAL, { settle: 10 });
        const a = await device([WORK_ENTRY([])]);
        const old = new Old();
        old.now = () => Date.now() * 1000;
        old.take(await a.dump());
        old.set([...old.pins, chat(1)]);
        const first = old.entries();
        await rest(30);
        old.set([...old.pins, chat(2)]);
        const second = old.entries();
        await rest(30);
        await a.merge(first);
        await rest(80);
        await a.merge(second);
        await rest(80);
        old.take(await a.dump());
        expect(a.pins()).toEqual([chat(1), chat(2)]);
        expect(old.pins).toEqual([chat(1), chat(2)]);
    });

    it('the same with its clock a second behind (T2)', async () => {
        Object.assign(MIRROR, REAL, { settle: 10 });
        const a = await device([WORK_ENTRY([])]);
        const old = new Old();
        old.take(await a.dump());
        old.now = () => (Date.now() - 1000) * 1000;
        for (const n of [1, 2, 3]) {
            old.set([...old.pins, chat(n)]);
            await a.merge(old.entries());
            await rest(80);
        }
        old.take(await a.dump());
        expect(a.pins()).toEqual(range(1, 3));
        expect(old.pins).toEqual(range(1, 3));
    });

    it('the wait begins anew with each change; the list is written once it is still', async () => {
        Object.assign(MIRROR, { still: 250 });
        const a = await device([WORK_ENTRY([chat(0)])]);
        const old = new Old();
        old.take(await a.dump());
        await a.pin(chat('n'));
        for (const n of [1, 2, 3]) {
            old.set([...old.pins, chat(n)]);
            await a.merge(old.entries());
            await rest(250);
            expect((await listed(a)).pins_base).toBeUndefined();
        }
        await until(async () => !!(await listed(a)).pins_base);
        old.take(await a.dump());
        expect(set(old.pins)).toEqual(set([chat(0), chat('n'), ...range(1, 3)]));
    });

    it('a pin of its own it takes back before a list was written comes back once, and is unpinned the second time', async () => {
        const a = await device([WORK_ENTRY([chat(1)])]);
        const old = new Old();
        old.take(await a.dump());
        old.set([chat(1), chat(2)]);
        await a.merge(old.entries());
        await rest(80);
        old.set([chat(1)]);
        await a.merge(old.entries());
        await until(async () => (await listed(a)).filter.pins!.length === 2);
        old.take(await a.dump());
        expect(old.pins).toEqual([chat(1), chat(2)]);
        old.set([chat(1)]);
        await a.merge(old.entries());
        await rest(80);
        expect(a.pins()).toEqual([chat(1)]);
    });

    it('pinning while this one is offline and pins too: the list is not written into the dark (V3)', async () => {
        const a = await device([WORK_ENTRY([chat(1)])]);
        await written(a);
        const old = new Old();
        old.now = () => Date.now() * 1000;
        old.take(await a.dump());
        await a.link(false);
        old.set([...old.pins, chat('d')]);
        const e = old.entries();
        await rest(20);
        await a.pin(chat('c'));
        await rest(250);
        expect((await listed(a)).filter.pins).toHaveLength(1);
        await a.link(true);
        await a.merge(e);
        await until(async () => (await listed(a)).filter.pins!.length === 3);
        old.take(await a.dump());
        expect(set(a.pins())).toEqual(set([chat(1), chat('c'), chat('d')]));
        expect(set(old.pins)).toEqual(set(a.pins()));
    });

    it('a connection that only looks alive gets no list either', async () => {
        const a = await device([WORK_ENTRY([chat(1)])]);
        const real = a.backend.request.bind(a.backend);
        let asked = 0;
        const dead = vi.spyOn(a.backend, 'request').mockImplementation(((m: string, n: string, x: never) => (m === 'disco' ? (asked++, Promise.reject(new Error('timed out'))) : real(m, n, x))) as never);
        await a.pin(chat(2));
        await rest(200);
        expect(asked).toBeGreaterThan(0);
        // Of our own address: a service's answer may be one libtacky kept (1.5.0), and says nothing of now.
        expect(dead.mock.calls.filter(([m]) => m === 'disco').every(([, , x]) => (x as { jid: string }).jid === ACC)).toBe(true);
        expect((await listed(a)).filter.pins).toHaveLength(1);
        // libtacky's own word that no answer came is none; a server that refuses the question is there.
        dead.mockImplementation(((m: string, n: string, x: never) => (m === 'disco' ? Promise.reject(new BackendError(m, n, 'no answer', '', 'remote-server-timeout', 'wait')) : real(m, n, x))) as never);
        await rest(200);
        expect((await listed(a)).filter.pins).toHaveLength(1);
        dead.mockImplementation(((m: string, n: string, x: never) => (m === 'disco' ? Promise.reject(new BackendError(m, n, 'no', '', 'service-unavailable', 'cancel')) : real(m, n, x))) as never);
        await until(async () => (await listed(a)).filter.pins!.length === 2);
        dead.mockRestore();
        await until(async () => (await listed(a)).filter.pins!.length === 2);
    });

    it('it unpins a chat, which is pinned here again, and then changes another, no list written in between: pinned', async () => {
        const a = await device([WORK_ENTRY(range(1, 3))]);
        await written(a);
        Object.assign(MIRROR, REAL, { settle: 10 });
        const old = new Old();
        old.take(await a.dump());
        old.set([chat(1), chat(3)]);
        await a.merge(old.entries());
        await rest(80);
        await a.pin(chat(2));
        await rest(5);
        old.set([chat(1), chat(3), chat(4)]);
        await a.merge(old.entries());
        await rest(80);
        expect(set(a.pins())).toEqual(set(range(1, 4)));
    });

    it('its unpin, taken by a device that had not heard of a later pin of the same chat: the pin stands', async () => {
        const a = await device([WORK_ENTRY(range(1, 3))]);
        await written(a);
        const b = await device(await a.dump());
        const old = new Old();
        old.take(await a.dump());
        old.set([chat(1), chat(3)]);
        const e = old.entries();
        await b.merge(e);
        await rest(80);
        // Pinned again there, which the first does not know when it takes the unpin.
        await b.pin(chat(2));
        await rest(5);
        await a.merge(e);
        await rest(80);
        expect(a.pins()).toEqual([chat(1), chat(3)]);
        await meet(a, b);
        expect(set(a.pins())).toEqual(set(range(1, 3)));
        expect(set(b.pins())).toEqual(set(range(1, 3)));
    });

    it('it unpins a chat and pins it again, no list written in between: pinned', async () => {
        const a = await device([WORK_ENTRY(range(1, 3))]);
        await written(a);
        const old = new Old();
        old.take(await a.dump());
        for (const jids of [[chat(1), chat(3)], [chat(1), chat(3), chat(2)]]) {
            old.set(jids);
            await a.merge(old.entries());
            await rest(80);
            expect(a.pins()).toEqual(jids);
        }
        // Unpinned here first, then there as well, and there again pinned.
        await a.pin(chat(1), false);
        for (const jids of [[chat(3), chat(2)], [chat(3), chat(2), chat(1)]]) {
            old.set(jids);
            await a.merge(old.entries());
            await rest(80);
            expect(set(a.pins())).toEqual(set(jids));
        }
    });

    it('it moves a pin to where it was moved here just before: both keep that order', async () => {
        const a = await device([WORK_ENTRY(range(1, 3))]);
        await written(a);
        Object.assign(MIRROR, REAL, { settle: 10 });
        const old = new Old();
        old.take(await a.dump());
        await a.move(chat(3), 1);
        old.set([chat(3), chat(1), chat(2)]);
        await a.merge(old.entries());
        await rest(200);
        expect(a.pins()).toEqual([chat(3), chat(1), chat(2)]);
    });

    it('a pin whose write failed for a moment outlives a restart before it is tried again (G)', async () => {
        const a = await device([WORK_ENTRY([chat(1)])]);
        Object.assign(MIRROR, REAL);
        const real = a.store.api.wire.sync.set.bind(a.store.api.wire.sync);
        vi.spyOn(a.store.api.wire.sync, 'set').mockImplementation(((x: { key: string }) => (x.key.startsWith('wspin/') ? Promise.reject(new Error('timed out')) : real(x as never))) as never);
        await a.pin(chat(2));
        await rest(80);
        expect(a.pins()).toEqual([chat(1), chat(2)]);
        const b = await device(await a.dump(), { saved: a.store.settings.get(WINDOWS) });
        await rest(80);
        expect(b.pins()).toEqual([chat(1), chat(2)]);
        expect((await b.dump()).some((e) => e.key.endsWith(chat(2)))).toBe(true);
    });

    it('that pin also outlives an unpin another device takes meanwhile from an older list', async () => {
        const list = (Date.now() - 60_000) * 1000;
        const a = await device([WORK_ENTRY([chat(1)])]);
        const real = a.store.api.wire.sync.set.bind(a.store.api.wire.sync);
        const down = vi.spyOn(a.store.api.wire.sync, 'set').mockImplementation(((x: { key: string }) => (x.key.startsWith('wspin/') ? Promise.reject(new Error('timed out')) : real(x as never))) as never);
        await a.pin(chat(2));
        await a.merge([{ key: `wspin/${WORK}/${chat(2)}`, value: `{"off":true,"old":${list}}`, ts: Date.now() * 1000 + 5000, deleted: false }]);
        await rest();
        expect(a.pins()).toEqual([chat(1), chat(2)]);
        down.mockRestore();
        await until(async () => (await a.dump()).some((e) => e.key.endsWith(chat(2)) && e.value.includes('weight')));
        expect(a.pins()).toEqual([chat(1), chat(2)]);
    });

    it('an unpin of long ago is not swept over a pin made meanwhile (F)', async () => {
        const off: Entry = { key: `wspin/${WORK}/${chat(1)}`, value: '{"off":true}', ts: (Date.now() - 91 * 86400e3) * 1000, deleted: false };
        const b = await device([WORK_ENTRY([chat(2)]), off], { synced: false, local: oldValue([chat(2)], 5) });
        await b.pin(chat(1));
        await rest(5);
        const a = await device([WORK_ENTRY([chat(2)]), off]);
        await b.synced();
        await meet(a, b);
        expect(set(a.pins())).toEqual([chat(1), chat(2)]);
        expect(set(b.pins())).toEqual([chat(1), chat(2)]);
    });

    it('its unpin outlives a write that failed once (T9)', async () => {
        const a = await device([WORK_ENTRY(range(1, 3))]);
        await written(a);
        const old = new Old();
        old.take(await a.dump());
        const real = a.store.api.wire.sync.set.bind(a.store.api.wire.sync);
        let n = 0;
        vi.spyOn(a.store.api.wire.sync, 'set').mockImplementation(((x: { key: string }) => (x.key.startsWith('wspin/') && !n++ ? Promise.reject(new Error('timed out')) : real(x as never))) as never);
        vi.spyOn(a.store.api.wire.sync, 'delete').mockImplementationOnce((() => Promise.reject(new Error('timed out'))) as never);
        old.set([chat(1), chat(3)]);
        await a.merge(old.entries());
        await rest(200);
        old.take(await a.dump());
        expect(a.pins()).toEqual([chat(1), chat(3)]);
        expect(old.pins).toEqual([chat(1), chat(3)]);
    });
});

describe('two accounts', () => {
    for (const order of [
        [BOB, ACC],
        [ACC, BOB],
    ])
        it(`pins from before the update outlive a newer record, in step in the order ${order.join(', ')} (T1)`, async () => {
            const now = Date.now() * 1000;
            const newer = canonWorkspaces({ ...emptyValue(), workspaces: [{ id: WORK, name: 'Work', filter: { pins: pinsOf([chat('z')]) }, pins_base: { at: 1, pins: [`${ACC} ${chat('z')}`] }, ts: now - 1e6 }] });
            const theirs: Entry = { key: WORKSPACES_KEY, value: newer, ts: now - 1e6, deleted: false };
            const z: Entry = { key: `wspin/${WORK}/${chat('z')}`, value: '{"weight":5}', ts: now - 2e6, deleted: false };
            const b = await device([], { synced: false, local: oldValue(range(1, 10), now - 5e6), accounts: [ACC, BOB] });
            await b.merge([theirs, z], ACC);
            await b.merge([theirs], BOB);
            await b.synced(order[0]);
            // Shown meanwhile too, and kept over a restart.
            expect(set(b.pins())).toEqual(set([...range(1, 10), chat('z')]));
            const again = new Store(b.backend);
            await again.begin();
            await waitUntil(() => tags(again).loaded && syncStore(again).loaded(ACC));
            if (order[0] === BOB) await waitUntil(() => tags(again).record(WORK)!.filter.pins!.length === 11);
            await b.synced(order[1]);
            await until(async () => (await b.dump()).filter((e) => e.key.startsWith('wspin/')).length === 11);
            await rest(200);
            expect(set(b.pins())).toEqual(set([...range(1, 10), chat('z')]));
            expect((JSON.parse(b.store.settings.get(WINDOWS)) as { own: unknown[] }).own).toEqual([]);
        });

    it('an account that never comes in step: what is kept for it does not grow, nor bring back what was unpinned (V4)', async () => {
        const a = await device([], { synced: false, local: oldValue([chat(1)], 5), accounts: [ACC, BOB] });
        await a.synced(BOB);
        const first = Date.now() * 1000 - 1e9;
        const theirs = (jids: string[], i: number): Entry => ({ key: WORKSPACES_KEY, value: oldValue(jids, first + i * 1e6), ts: Date.now() * 1000 + i, deleted: false, dev: 99 });
        const kept = () => (JSON.parse(a.store.settings.get(WINDOWS)) as { own: unknown[] }).own;
        for (let i = 1; i <= 40; i++) {
            await a.merge([theirs(range(1, 20 + i), i)], BOB);
            await rest(3);
            expect(kept()).toEqual([{ id: WORK, pins: [`${ACC}\n${chat(1)}`], ts: 5 }]);
        }
        const last = theirs([chat(1)], 50);
        await a.merge([last], BOB);
        await a.merge([last], ACC);
        await a.synced(ACC);
        await rest(250);
        expect(a.pins()).toEqual([chat(1)]);
        expect(kept()).toEqual([]);
    });

    it('the pins of removed workspaces leave the store of each (T3)', async () => {
        const ts = (Date.now() - 31 * 86400e3) * 1000;
        const w: Entry = { key: WORKSPACES_KEY, value: canonWorkspaces({ ...emptyValue(), removed: [{ id: WORK, ts }] }), ts: Date.now() * 1000, deleted: false };
        const p = (n: number): Entry => ({ key: `wspin/${WORK}/${chat(n)}`, value: '{"weight":5}', ts, deleted: false });
        const b = await device([], { synced: false, local: canonWorkspaces(emptyValue()), accounts: [ACC, BOB] });
        await b.merge([w, p(1)], ACC);
        await b.merge([w, p(2)], BOB);
        await b.synced(ACC);
        await b.synced(BOB);
        await rest(80);
        for (const acc of [ACC, BOB]) expect((await b.dump(acc)).filter((e) => e.key.startsWith('wspin/') && !e.deleted)).toEqual([]);
    });
});

describe('the weights', () => {
    const at = (weights: Record<string, number | null>, ts = 1) => new Map<string, PinEntry>(Object.entries(weights).map(([k, weight]) => [`a\n${k}`, { weight, ts }]));
    const keys = (s: string) => [...s].map((c) => `a\n${c}`);
    const letters = (l: readonly string[] | undefined) => l?.map((k) => k.slice(2)).join('');

    it('a pin put between two again and again always finds a place, the ones after it making room', () => {
        const entries = at({ a: 1.7e15, b: 1.7e15 + 1024, c: 1.7e15 + 2048, d: 1.7e15 + 2048.5 });
        let order = 'abcd';
        for (let i = 0; i < 200; i++) {
            // The last to the second place, over and over: the gap after the first halves each time.
            const next = order[0]! + order[3]! + order.slice(1, 3);
            for (const [k, weight] of movePinTo(keys(order), entries, `a\n${order[3]}`, 1)) entries.set(k, { weight, ts: 1 });
            order = next;
            expect(letters(composePins(undefined, entries))).toBe(order);
        }
    });

    it('one of equal weight is told by its name, the same everywhere', () => {
        expect(letters(composePins(undefined, at({ b: 5, a: 5, c: 1 })))).toBe('cab');
    });

    it("of an older version's new order only what it moved is written", () => {
        const entries = at({ a: 1, b: 2, c: 3, d: 4, e: 5 });
        const w = planPins(keys('dabce'), new Set(keys('abcde')), 9, 9, entries, () => true);
        expect([...w.keys()]).toEqual(keys('d'));
        expect(w.get('a\nd')).toBeLessThan(1);
        // Moved to that place here before: nothing to write (the page hung over it).
        expect(planPins(keys('dabce'), new Set(keys('abcde')), 9, 9, at({ a: 1, b: 2, c: 3, d: 0.5, e: 5 }), () => true).size).toBe(0);
        // Moved here since: that stands.
        expect(planPins(keys('dabce'), new Set(keys('abcde')), 9, 9, at({ a: 1, b: 2, c: 3, d: 4, e: 5 }, 10), () => true).size).toBe(0);
    });
});
