// @vitest-environment happy-dom
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { pins } from '../src/state/pins.js';
import { Store } from '../src/state/store.js';
import { syncStore } from '../src/state/sync.js';
import { canonWorkspaces, emptyValue, mergeWorkspaces, parseWorkspaces, stampOf, tags, WINDOWS, WORKSPACES_KEY, type WsValue } from '../src/state/tags.js';
import { MIRROR } from '../src/state/workspace-pins.js';
import { workspaces } from '../src/state/workspaces.js';

/*
 * Pins never lost (the owner, 2026-12-25), at random: two devices of this
 * version and one of 0.10 to 0.11-rc2 pin, unpin, go offline and start
 * again; the account's node keeps the newer stamp of a key. Once all are
 * connected no pin made and unpinned by nobody may be missing on any.
 * By its seed a game is also without the older version, has two accounts
 * (the pins of a workspace), a message known by another id on one of the
 * devices, writes that fail, or devices that begin offline with unpins of
 * long ago; two games of each kind have more pins than a list can hold.
 *
 * Left out is what cannot be kept: a pin the older version makes while it
 * is offline, which a list written meanwhile replaces on it, or in the very
 * moment one is on its way (here a list comes after 25 ms, not 30 s).
 *
 * PINS_SEEDS=300 for more than the everyday number (PINS_FROM=1000 other
 * ones), PINS_SEED=7 for one.
 */

const ACC = 'ann@another.im';
const BOB = 'bob@work.example';
const CHAT = 'pavel@another.im';
const WORK = 'twork';
const STEPS = 16;
const TOGETHER = 6;
const one = Number(process.env.PINS_SEED ?? 0);
const SEEDS = one ? [one] : Array.from({ length: Number(process.env.PINS_SEEDS ?? 24) }, (_, i) => i + Number(process.env.PINS_FROM ?? 1));

interface Entry {
    key: string;
    value: string;
    ts: number;
    deleted: boolean;
    dev?: number;
    acc?: string;
}
type Kind = 'workspace' | 'messages';
/** What a game has beside the ordinary. */
interface Mode {
    alone: boolean;
    two: boolean;
    alias: boolean;
    fails: boolean;
    late: boolean;
    many: number;
}
const modeOf = (kind: Kind, seed: number, many: number): Mode => ({
    alone: seed % 4 === 0,
    two: kind === 'workspace' && seed % 5 < 2,
    alias: kind === 'messages' && seed % 5 < 3,
    fails: seed % 3 === 1,
    late: seed % 7 < 2,
    many,
});
const REAL = { ...MIRROR };
beforeAll(() => Object.assign(MIRROR, { still: 25, settle: 6, retry: 150 }));
afterAll(() => {
    Object.assign(MIRROR, REAL);
    if (passed.lost || process.env.PINS_SEEDS) console.log(`pins of the older version ${passed.kept}, replaced on their way ${passed.lost}: seeds ${[...passed.seeds].join(', ')}`);
    // The known second in which our list is on its way, shortened here to milliseconds: some seventy pins a run, so a loaded machine sees 4 now and then.
    expect(passed.lost).toBeLessThanOrEqual(Math.max(4, passed.kept / 10));
});

const rest = (ms: number) => new Promise((r) => setTimeout(r, ms));
const sorted = (x: Iterable<string>) => [...x].sort();
async function until(what: string, done: () => boolean | Promise<boolean>, ms = 15_000): Promise<void> {
    for (const end = Date.now() + ms; !(await done()); await rest(10)) if (Date.now() > end) throw new Error(`not yet: ${what}`);
}

/** A repeatable random number in [0, 1). */
function dice(seed: number): () => number {
    let a = seed * 0x9e3779b9;
    return () => {
        a = (a + 0x6d2b79f5) | 0;
        let t = Math.imul(a ^ (a >>> 15), 1 | a);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

/** Pins the older version made online, and those of them replaced on their way. */
const passed = { kept: 0, lost: 0, seeds: new Set<string>() };

/** A chat's account: with two, every other chat is the second's. */
const accOf = (id: string, two: boolean) => (two && Number(/\d+/.exec(id)![0]) % 2 ? BOB : ACC);
const value = (ids: readonly string[], ts: number, two: boolean) => canonWorkspaces({ ...emptyValue(), workspaces: [{ id: WORK, name: 'Work', filter: { pins: ids.map((jid) => ({ acc: accOf(jid, two), jid })) }, ts }] });
const listOf = (kind: Kind, ids: readonly string[], ts: number, two: boolean): Entry =>
    kind === 'workspace' ? { key: WORKSPACES_KEY, value: value(ids, ts, two), ts, deleted: false } : { key: `pins/${CHAT}`, value: JSON.stringify(ids.map((id) => ({ id, at: 1 }))), ts, deleted: false };

/** The account's node: the newer stamp of a key stays. */
class Node {
    held = new Map<string, Entry>();
    take(entries: readonly Entry[]): void {
        for (const e of entries) {
            const k = `${e.acc ?? ACC} ${e.key}`;
            const had = this.held.get(k);
            if (!had || had.ts < e.ts || (had.ts === e.ts && had.value < e.value)) this.held.set(k, e);
        }
    }
}

/** A message by the server's id, whichever it is named by. */
const plain = (id: string) => id.replace(/^o/, '');

/** A device of this version. */
class New {
    online = true;
    #backend!: Backend;
    #store!: Store;
    #accs: string[];
    #swap = false;
    #fail: () => number;
    constructor(
        readonly kind: Kind,
        readonly dev: number,
        readonly mode: Mode,
        seed: number,
    ) {
        this.#accs = mode.two ? [ACC, BOB] : [ACC];
        this.#fail = dice(seed * 31 + dev);
    }

    async start(entries: readonly Entry[], saved = ''): Promise<void> {
        const b = new Backend(new MockTransport({ autoScript: false, accounts: this.#accs }), { timeoutMs: 8000 });
        await b.start();
        for (const acc of this.#accs) await b.request('mock', 'syncHold', { acc });
        if (saved) await b.request('setting', 'set', { key: WINDOWS, value: saved });
        const store = new Store(b);
        if (this.mode.fails) {
            const sync = store.api.wire.sync;
            const real = sync.set.bind(sync);
            sync.set = ((x: { key: string }) => (/^(ws|msg)pin/.test(x.key) && this.#fail() < 0.15 ? Promise.reject(new Error('timed out')) : real(x as never))) as never;
        }
        this.#backend = b;
        this.#store = store;
        await this.merge(entries);
        await store.begin();
        pins(store);
        await until('a start', () => tags(store).loaded && this.#accs.every((acc) => syncStore(store).loaded(acc) && store.state.connState[acc] === 'connected' && store.state.chatsListed.includes(acc)));
        if (this.online) await this.up();
        else await this.link(false);
    }
    async up(): Promise<void> {
        await this.link(true);
        // In step one after the other, in turn the one or the other first.
        for (const acc of (this.#swap = !this.#swap) ? this.#accs : [...this.#accs].reverse()) {
            await this.#backend.request('mock', 'syncSynced', { acc });
            if (this.mode.two) await rest(15);
        }
    }
    async link(on: boolean): Promise<void> {
        this.online = on;
        for (const acc of this.#accs) await this.#backend.request('mock', 'emit', { module: 'conn', name: 'State', args: { acc, state: on ? 'connected' : 'disconnected' } });
    }
    async restart(): Promise<void> {
        const entries = await this.dump();
        const saved = this.#store.settings.get(WINDOWS);
        await this.stop();
        await this.start(entries, saved);
    }
    stop = () => this.#backend.stop();
    async dump(): Promise<Entry[]> {
        const of = async (acc: string) => ((await this.#backend.request('mock', 'syncDump', { acc, dev: this.dev })) as unknown as Entry[]).map((e) => ({ ...e, acc }));
        return (await Promise.all(this.#accs.map(of))).flat();
    }
    async merge(entries: readonly Entry[]): Promise<void> {
        for (const acc of this.#accs) await this.#backend.request('mock', 'syncMerge', { acc, entries: entries.filter((e) => (e.acc ?? ACC) === acc) as never });
    }
    #work = () => workspaces(this.#store).list.find((w) => w.id === WORK)!;
    get pins(): string[] {
        return this.kind === 'workspace' ? (this.#work()?.filter.pins ?? []).map((p) => p.jid) : pins(this.#store).list(ACC, CHAT).map((p) => plain(p.id));
    }
    /** Pin or unpin; false where the app says that it could not. */
    async set(id: string, on: boolean): Promise<boolean> {
        if (this.kind === 'workspace') {
            await workspaces(this.#store).pin(this.#work(), accOf(id, this.mode.two), id, on);
            return true;
        }
        const p = pins(this.#store);
        // The second device wrote them: it has its own id, and never the server's.
        const m = { ...(this.mode.alias ? { own_id: `o${id}` } : {}), ...(this.mode.alias && this.dev === 12 ? {} : { server_id: id }), timestamp: 1 } as never;
        try {
            await (on ? p.pin(ACC, CHAT, m) : p.unpin(ACC, CHAT, m));
            return true;
        } catch {
            return false;
        }
    }
}

/** The older version's clock: never the very stamp of another device, which the account's node could not tell apart. */
const stamp = () => Date.now() * 1000 + 500;

/** The older version: its list whole, the newer one whole. */
class Old {
    online = true;
    ts = 0;
    #v: WsValue = emptyValue();
    #list: Array<{ id: string; at: number; also?: string[] }> = [];
    constructor(
        readonly kind: Kind,
        readonly mode: Mode,
    ) {}
    get #rec() {
        return this.#v.workspaces.find((w) => w.id === WORK)!;
    }
    get pins(): string[] {
        return this.kind === 'workspace' ? (this.#rec?.filter.pins ?? []).map((p) => p.jid) : this.#list.map((p) => plain(p.id));
    }
    take(e: Entry | undefined): void {
        if (!e || e.ts <= this.ts) return;
        this.ts = e.ts;
        if (this.kind === 'messages') this.#list = e.deleted ? [] : (JSON.parse(e.value) as Array<{ id: string; at: number; also?: string[] }>);
        else {
            this.#v = mergeWorkspaces(this.#v, parseWorkspaces(e.value)!);
            // Its own record was the newer one: it writes that again (its Tags.#push).
            if (canonWorkspaces(this.#v) !== e.value) this.ts = Math.max(stamp(), this.ts + 1);
        }
    }
    set(id: string, on: boolean): boolean {
        this.ts = Math.max(stamp(), this.ts + 1);
        if (this.kind === 'messages') {
            this.#list = on ? [...this.#list, { id, at: Math.floor(Date.now() / 1000) }] : this.#list.filter((p) => plain(p.id) !== id);
            return true;
        }
        const now = this.#rec.filter.pins ?? [];
        this.#rec.filter = { ...this.#rec.filter, pins: on ? [...now, { acc: accOf(id, this.mode.two), jid: id }] : now.filter((p) => p.jid !== id) };
        this.#rec.ts = Math.max(stamp(), stampOf(this.#v) + 1);
        return true;
    }
    entry(): Entry {
        const text = this.kind === 'workspace' ? canonWorkspaces(this.#v) : this.#list.length ? JSON.stringify(this.#list) : '';
        return { key: this.kind === 'workspace' ? WORKSPACES_KEY : `pins/${CHAT}`, value: text, ts: this.ts, deleted: !text, dev: 99 };
    }
}

async function play(kind: Kind, seed: number, many = 2): Promise<void> {
    const mode = modeOf(kind, seed, many);
    const { two } = mode;
    const roll = dice(seed);
    const pick = <T>(of: readonly T[]): T => of[Math.floor(roll() * of.length)]!;
    const name = (n: number) => (kind === 'workspace' ? `c${n}@example.org` : many > 2 ? `m${n}-0c3a52-6c1e-4d0b-9a57-2f0c3a52aa17` : `m${n}`);
    const start = Date.now() * 1000 - 60_000_000;
    const node = new Node();
    const [a, b, old] = [new New(kind, 11, mode, seed), new New(kind, 12, mode, seed), new Old(kind, mode)];
    if (mode.alone) old.online = false;
    const told: string[] = [];
    const gone = new Set<string>();
    /** Pinned, and by nobody unpinned. */
    const first = Array.from({ length: many }, (_, i) => name(i + 1));
    const due = new Set(first);
    const both = (e: Entry): Entry[] => (two ? [ACC, BOB] : [ACC]).map((acc) => ({ ...e, acc }));
    node.take(both(listOf(kind, first, start, two)));
    let n = many + 1;
    if (mode.late) {
        a.online = b.online = false;
        // Unpinned long ago.
        for (const id of [name(901), name(902)]) {
            const key = kind === 'workspace' ? `wspin/${WORK}/${id}` : `msgpin/${CHAT}/${id}`;
            node.take([{ key, value: '{"off":true}', ts: start - 100 * 86400e6, deleted: false, acc: accOf(id, two) }]);
            gone.add(id);
        }
    }
    // From before the update, on this device alone.
    const kept = (ids: string[]) => JSON.stringify({ value: JSON.parse(value(ids, start - 1e6, two)), undocked: {} });
    const local = kind === 'workspace' ? kept([name(n)]) : '';
    if (local) due.add(name(n++));
    await Promise.all([a.start([...node.held.values()], local), b.start([...node.held.values()], mode.late && kind === 'workspace' ? kept(first) : '')]);
    const carry = async () => {
        for (let round = 0; round < 2; round++) {
            for (const d of roll() < 0.5 ? [a, b] : [b, a]) {
                if (!d.online) continue;
                node.take(await d.dump());
                await d.merge([...node.held.values()]);
            }
            if (!old.online) continue;
            const e = old.entry();
            if (old.ts) node.take(both(e));
            for (const { acc } of both(e)) old.take(node.held.get(`${acc} ${e.key}`));
        }
    };
    try {
        await carry();
        for (let i = 0; i < STEPS; i++) {
            const d = pick(mode.alone ? [a, b] : [a, b, old, old]);
            // Pinned on the other one, and not heard of here.
            const other = d === a ? b : a;
            const twin = mode.alias && d instanceof New ? other.pins.filter((x) => due.has(x) && !d.pins.includes(x)) : [];
            const who = d === a ? 'a' : d === b ? 'b' : 'old';
            const what = roll();
            if (what < 0.45) {
                // Some of them one that was unpinned before.
                const again = [...gone].filter((x) => !d.pins.includes(x));
                const back = again.length && roll() < 0.35 ? pick(again) : '';
                // Unpinned and pinned again by the older version with nobody there to hear of the one: as if nothing had been.
                if (back && d === old && !a.online && !b.online) continue;
                // Pinned still for this one, which has not heard: nothing to pin.
                if (back && d instanceof New && !(await d.dump()).some((e) => plain(e.key.slice(e.key.lastIndexOf('/') + 1)) === back && e.value.includes('off'))) continue;
                const id = back || (twin.length && roll() < 0.6 ? pick(twin) : name(n++));
                gone.delete(id);
                told.push(`${who} pins ${id}${d.online ? '' : ' offline'}`);
                if (!(await d.set(id, true))) {
                    told.push('refused');
                    if (back) gone.add(id);
                } else if (d !== old) due.add(id);
                else if (old.online) {
                    node.take(both(old.entry()));
                    await Promise.all([a, b].filter((x) => x.online).map((x) => x.merge([...node.held.values()])));
                    await carry();
                    // Told of on the way back and forth: heard by the others that are there, or gone from the older one.
                    const up = [a, b].filter((x) => x.online);
                    await until(`${id} heard`, async () => (await carry(), !old.pins.includes(id) || up.every((x) => x.pins.includes(id))));
                    // A list written in the very moment it was on its way: the window that is left.
                    if (old.pins.includes(id)) due.add(id);
                    else {
                        passed.lost++;
                        passed.seeds.add(`${kind} ${seed}`);
                    }
                    passed.kept++;
                }
            } else if (what < 0.6) {
                const id = pick(d.pins);
                if (!id) continue;
                told.push(`${who} unpins ${id}`);
                if (await d.set(id, false)) gone.add(id);
                due.delete(id);
            } else if (what < 0.85) {
                told.push(`${who} ${d.online ? 'off' : 'on'}`);
                if (d instanceof Old) d.online = !d.online;
                else if (d.online) await d.link(false);
                else {
                    // Read first, then told that it is in step.
                    d.online = true;
                    await carry();
                    await d.up();
                }
            } else if (d instanceof New) {
                told.push(`${who} starts again`);
                await d.restart();
            }
            await carry();
            await rest(roll() < 0.5 ? 0 : roll() * 60);
            await carry();
        }
        told.push('all on');
        old.online = !mode.alone;
        a.online = b.online = true;
        await carry();
        await a.up();
        await b.up();
        await until('all the same', async () => {
            await carry();
            const x = JSON.stringify(sorted(a.pins));
            return x === JSON.stringify(sorted(b.pins)) && (many > 2 || mode.alone || x === JSON.stringify(sorted(old.pins)));
        });
        // Past the retries, and whatever they lead to.
        for (let i = 0; i < (mode.fails ? 5 : 1); i++) {
            await rest(mode.fails ? 200 : 80);
            await carry();
        }
        // A list with more pins than it can hold: the older version has the first of them.
        if (many > 2) await until('a list cut', async () => (await carry(), [...node.held.values()].some((e) => /"cut"| cut"/.test(e.value))));
        for (const d of many > 2 || mode.alone ? [a, b] : [a, b, old]) expect(sorted(d.pins)).toEqual(expect.arrayContaining(sorted(due)));
        expect(sorted(b.pins)).toEqual(sorted(a.pins));
    } catch (err) {
        throw new Error(`seed ${seed} ${JSON.stringify(mode)}: ${told.join('; ')}\ndue ${sorted(due).join(' ')}\na ${a.pins.join(' ')}\nb ${b.pins.join(' ')}\nold ${old.pins.join(' ')}\n${String(err)}`);
    } finally {
        await a.stop();
        await b.stop();
    }
}

for (const kind of ['workspace', 'messages'] as const) {
    describe(`${kind}: two new devices and an older one, at random`, () => {
        for (let i = 0; i < SEEDS.length; i += TOGETHER) {
            const some = SEEDS.slice(i, i + TOGETHER);
            it(`no pin is lost, seeds ${some[0]} to ${some.at(-1)}`, { timeout: 90_000 }, async () => {
                const done = await Promise.allSettled(some.map((seed) => play(kind, seed)));
                const bad = done.flatMap((r) => (r.status === 'rejected' ? [String(r.reason)] : []));
                expect(bad.join('\n\n')).toBe('');
            });
        }
        it('no pin is lost of more than the list can hold, two games', { timeout: 120_000 }, async () => {
            // Two devices alone, and with the older one.
            for (const seed of one ? [] : [8, 11]) await play(kind, seed, kind === 'workspace' ? 185 : 140);
        });
    });
}
