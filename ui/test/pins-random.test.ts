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
 * Left out is what cannot be kept: a pin the older version makes while it
 * is offline, which a list written meanwhile replaces on it, or in the very
 * moment one is on its way (here a list comes after 25 ms, not 30 s).
 *
 * PINS_SEEDS=300 for more than the everyday number (PINS_FROM=1000 other
 * ones), PINS_SEED=7 for one.
 */

const ACC = 'ann@another.im';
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
}
type Kind = 'workspace' | 'messages';
const REAL = { ...MIRROR };
beforeAll(() => Object.assign(MIRROR, { still: 25, settle: 6, retry: 20 }));
afterAll(() => {
    Object.assign(MIRROR, REAL);
    expect(passed.lost).toBeLessThan(passed.kept / 4);
    if (process.env.PINS_SEEDS) console.log(`pins of the older version ${passed.kept}, replaced on their way ${passed.lost}`);
});

const rest = (ms: number) => new Promise((r) => setTimeout(r, ms));
const sorted = (x: Iterable<string>) => [...x].sort();
async function until(what: string, done: () => boolean | Promise<boolean>, ms = 8000): Promise<void> {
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
const passed = { kept: 0, lost: 0 };

const value = (ids: readonly string[], ts: number) => canonWorkspaces({ ...emptyValue(), workspaces: [{ id: WORK, name: 'Work', filter: { pins: ids.map((jid) => ({ acc: ACC, jid })) }, ts }] });
const listOf = (kind: Kind, ids: readonly string[], ts: number): Entry =>
    kind === 'workspace' ? { key: WORKSPACES_KEY, value: value(ids, ts), ts, deleted: false } : { key: `pins/${CHAT}`, value: JSON.stringify(ids.map((id) => ({ id, at: 1 }))), ts, deleted: false };

/** The account's node: the newer stamp of a key stays. */
class Node {
    held = new Map<string, Entry>();
    take(entries: readonly Entry[]): void {
        for (const e of entries) {
            const had = this.held.get(e.key);
            if (!had || had.ts < e.ts || (had.ts === e.ts && had.value < e.value)) this.held.set(e.key, e);
        }
    }
}

/** A device of this version. */
class New {
    online = true;
    #backend!: Backend;
    #store!: Store;
    constructor(
        readonly kind: Kind,
        readonly dev: number,
    ) {}

    async start(entries: readonly Entry[], saved = ''): Promise<void> {
        const b = new Backend(new MockTransport({ autoScript: false }), { timeoutMs: 8000 });
        await b.start();
        await b.request('mock', 'syncHold', { acc: ACC });
        if (saved) await b.request('setting', 'set', { key: WINDOWS, value: saved });
        const store = new Store(b);
        this.#backend = b;
        this.#store = store;
        await this.merge(entries);
        await store.begin();
        pins(store);
        await until('a start', () => tags(store).loaded && syncStore(store).loaded(ACC) && store.state.connState[ACC] === 'connected' && store.state.chatsListed.includes(ACC));
        if (this.online) await this.up();
        else await this.link(false);
    }
    async up(): Promise<void> {
        await this.link(true);
        await this.#backend.request('mock', 'syncSynced', { acc: ACC });
    }
    link(on: boolean): Promise<unknown> {
        this.online = on;
        return this.#backend.request('mock', 'emit', { module: 'conn', name: 'State', args: { acc: ACC, state: on ? 'connected' : 'disconnected' } });
    }
    async restart(): Promise<void> {
        const entries = await this.dump();
        const saved = this.#store.settings.get(WINDOWS);
        await this.stop();
        await this.start(entries, saved);
    }
    stop = () => this.#backend.stop();
    dump = async () => (await this.#backend.request('mock', 'syncDump', { acc: ACC, dev: this.dev })) as unknown as Entry[];
    merge = (entries: readonly Entry[]) => this.#backend.request('mock', 'syncMerge', { acc: ACC, entries: entries as never });
    #work = () => workspaces(this.#store).list.find((w) => w.id === WORK)!;
    get pins(): string[] {
        return this.kind === 'workspace' ? (this.#work()?.filter.pins ?? []).map((p) => p.jid) : pins(this.#store).list(ACC, CHAT).map((p) => p.id);
    }
    async set(id: string, on: boolean): Promise<void> {
        if (this.kind === 'workspace') return workspaces(this.#store).pin(this.#work(), ACC, id, on);
        const p = pins(this.#store);
        await (on ? p.pin(ACC, CHAT, { server_id: id, timestamp: 1 } as never) : p.unpin(ACC, CHAT, { server_id: id, timestamp: 1 } as never));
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
    constructor(readonly kind: Kind) {}
    get #rec() {
        return this.#v.workspaces.find((w) => w.id === WORK)!;
    }
    get pins(): string[] {
        return this.kind === 'workspace' ? (this.#rec?.filter.pins ?? []).map((p) => p.jid) : this.#list.map((p) => p.id);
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
    set(id: string, on: boolean): void {
        this.ts = Math.max(stamp(), this.ts + 1);
        if (this.kind === 'messages') {
            this.#list = on ? [...this.#list, { id, at: Math.floor(Date.now() / 1000) }] : this.#list.filter((p) => p.id !== id);
            return;
        }
        const now = this.#rec.filter.pins ?? [];
        this.#rec.filter = { ...this.#rec.filter, pins: on ? [...now, { acc: ACC, jid: id }] : now.filter((p) => p.jid !== id) };
        this.#rec.ts = Math.max(stamp(), stampOf(this.#v) + 1);
    }
    entry(): Entry {
        const text = this.kind === 'workspace' ? canonWorkspaces(this.#v) : this.#list.length ? JSON.stringify(this.#list) : '';
        return { key: this.kind === 'workspace' ? WORKSPACES_KEY : `pins/${CHAT}`, value: text, ts: this.ts, deleted: !text, dev: 99 };
    }
}

async function play(kind: Kind, seed: number): Promise<void> {
    const roll = dice(seed);
    const pick = <T>(of: readonly T[]): T => of[Math.floor(roll() * of.length)]!;
    const name = (n: number) => (kind === 'workspace' ? `c${n}@example.org` : `m${n}`);
    const start = Date.now() * 1000 - 60_000_000;
    const node = new Node();
    const [a, b, old] = [new New(kind, 11), new New(kind, 12), new Old(kind)];
    const told: string[] = [];
    const gone = new Set<string>();
    /** Pinned, and by nobody unpinned. */
    const due = new Set([name(1), name(2)]);
    node.take([listOf(kind, [name(1), name(2)], start)]);
    let n = 3;
    // From before the update, on this device alone.
    const local = kind === 'workspace' ? JSON.stringify({ value: JSON.parse(value([name(n)], start - 1e6)), undocked: {} }) : '';
    if (local) due.add(name(n++));
    await Promise.all([a.start([...node.held.values()], local), b.start([...node.held.values()])]);
    const carry = async () => {
        for (let round = 0; round < 2; round++) {
            for (const d of roll() < 0.5 ? [a, b] : [b, a]) {
                if (!d.online) continue;
                node.take(await d.dump());
                await d.merge([...node.held.values()]);
            }
            if (!old.online) continue;
            const e = old.entry();
            if (old.ts) node.take([e]);
            old.take(node.held.get(e.key));
        }
    };
    try {
        await carry();
        for (let i = 0; i < STEPS; i++) {
            const d = pick([a, b, old, old]);
            const who = d === a ? 'a' : d === b ? 'b' : 'old';
            const what = roll();
            if (what < 0.45) {
                // Some of them one that was unpinned before.
                const again = [...gone].filter((x) => !d.pins.includes(x));
                const back = again.length && roll() < 0.35 ? pick(again) : '';
                // Unpinned and pinned again by the older version with nobody there to hear of the one: as if nothing had been.
                if (back && d === old && !a.online && !b.online) continue;
                // Pinned still for this one, which has not heard: nothing to pin.
                if (back && d instanceof New && !(await d.dump()).some((e) => e.key.endsWith(`/${back}`) && e.value.includes('off'))) continue;
                const id = back || name(n++);
                gone.delete(id);
                told.push(`${who} pins ${id}${d.online ? '' : ' offline'}`);
                await d.set(id, true);
                if (d !== old) due.add(id);
                else if (old.online) {
                    node.take([old.entry()]);
                    await Promise.all([a, b].filter((x) => x.online).map((x) => x.merge([...node.held.values()])));
                    await carry();
                    // Told of on the way back and forth: heard by the others that are there, or gone from the older one.
                    const up = [a, b].filter((x) => x.online);
                    await until(`${id} heard`, async () => (await carry(), !old.pins.includes(id) || up.every((x) => x.pins.includes(id))));
                    // A list written in the very moment it was on its way: the window that is left.
                    if (old.pins.includes(id)) due.add(id);
                    else passed.lost++;
                    passed.kept++;
                }
            } else if (what < 0.6) {
                const id = pick(d.pins);
                if (!id) continue;
                told.push(`${who} unpins ${id}`);
                await d.set(id, false);
                due.delete(id);
                gone.add(id);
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
        old.online = true;
        a.online = b.online = true;
        await carry();
        await a.up();
        await b.up();
        await until('all the same', async () => {
            await carry();
            const x = JSON.stringify(sorted(a.pins));
            return x === JSON.stringify(sorted(b.pins)) && x === JSON.stringify(sorted(old.pins));
        });
        await rest(80);
        await carry();
        for (const d of [a, b, old]) expect(sorted(d.pins)).toEqual(expect.arrayContaining(sorted(due)));
        expect(sorted(b.pins)).toEqual(sorted(a.pins));
    } catch (err) {
        throw new Error(`seed ${seed}: ${told.join('; ')}\ndue ${sorted(due).join(' ')}\na ${a.pins.join(' ')}\nb ${b.pins.join(' ')}\nold ${old.pins.join(' ')}\n${String(err)}`);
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
    });
}
