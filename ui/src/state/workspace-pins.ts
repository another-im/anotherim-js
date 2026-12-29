import { errorCondition } from './reason.js';
import type { Store } from './store.js';
import type { SyncValue } from './sync.js';
import { normJid, type TagMatch } from './tag-filter.js';

/*
 * A workspace's pins, one entry each in the sync store of the pin's own
 * account (ns `shared`), so two devices that pin side by side each keep
 * the other's:
 *
 *   wspin/<workspace id>/<chat>  {"weight": N}   pinned; the order is by
 *                                                weight, ties by account and chat
 *                                {"off": true}   unpinned; with "old": T, the
 *                                                stamp of an older version's list
 *                                                without it: that one knows, so in
 *                                                a list of a later stamp it is
 *                                                pinned again
 *
 * An unpin is an entry and not a deletion: `sync delete` of a key the store
 * does not hold leaves nothing behind, and a deleted key is in no read, so
 * "unpinned" could not be told from "not here (yet)". What is only not here
 * stays shown.
 *
 * The record's own `filter.pins` stays what it was before: the whole list,
 * for the versions through 0.11-rc2, which know nothing else and write it
 * whole. `pins_base` beside it (theirs keep a record's keys they do not know)
 * names those of the list whose entries its writer held, so what such a
 * version changed is read as a change against it (`plan`), not as the whole
 * truth: a pin it never saw is not unpinned by it, one unpinned meanwhile
 * not pinned again.
 */

export const PIN_PREFIX = 'wspin/';
/** Between two pins side by side. */
const STEP = 1024;
/** What a `workspaces` value may take: 16384 bytes, with some room left for an older version's own changes. */
const VALUE_MAX = 15000;

/** An entry as read: its weight, null for unpinned; `ts` Infinity until the store has answered the write. */
export interface PinEntry {
    weight: number | null;
    ts: number;
    /** Unpinned: the stamp of an older version's list that no longer had it. */
    old?: number;
}

/** A workspace's entries by pinKey. */
export type PinEntries = ReadonlyMap<string, PinEntry>;

/** The pins `filter.pins` had when a version that knows the entries wrote it ("<acc> <chat>"); `cut` when it holds the first ones only. */
export interface PinsBase {
    pins: string[];
    /** The newest stamp among their entries then: a pin made since was not known to whoever read the list. */
    at: number;
    cut?: boolean;
}

/** What to write, by pinKey: a weight, or null to unpin. */
export type PinWrites = Map<string, number | null>;

/**
 * A pin's key, as tags.tcl NormPin compared them: the account
 * bare and lowercased; the chat JID's bare part lowercased, a room PM's
 * nick as it is, a room's `?join` kept.
 */
export function pinKey(acc: string, jid: string): string {
    let j = jid.trim();
    const join = j.endsWith('?join');
    if (join) j = j.slice(0, -5);
    const slash = j.indexOf('/');
    j = slash < 0 ? j.toLowerCase() : j.slice(0, slash).toLowerCase() + j.slice(slash);
    return `${normJid(acc)}\n${join ? j.split('/')[0] + '?join' : j}`;
}

/** The account and the chat of a pinKey. */
export function pinOf(key: string): TagMatch {
    const at = key.indexOf('\n');
    return { acc: key.slice(0, at), jid: key.slice(at + 1) };
}

export function pinEntryKey(id: string, key: string): string {
    return `${PIN_PREFIX}${id}/${pinOf(key).jid}`;
}

export function parsePinEntry(acc: string, key: string, v: SyncValue): { id: string; key: string; entry: PinEntry } | null {
    const rest = key.slice(PIN_PREFIX.length);
    const at = rest.indexOf('/');
    if (!key.startsWith(PIN_PREFIX) || at < 1 || at === rest.length - 1) return null;
    try {
        const j = JSON.parse(v.value) as { weight?: unknown; off?: unknown; old?: unknown } | null;
        const weight = j?.off === true ? null : j?.weight;
        if (weight !== null && (typeof weight !== 'number' || !Number.isFinite(weight))) return null;
        return { id: rest.slice(0, at), key: pinKey(acc, rest.slice(at + 1)), entry: { weight, ts: v.ts || Infinity, ...(weight === null && typeof j?.old === 'number' ? { old: j.old } : {}) } };
    } catch {
        return null;
    }
}

/** A record's list as pinKeys, each once; undefined for a workspace that never had one. */
export function listKeys(pins: unknown): string[] | undefined {
    if (!Array.isArray(pins)) return undefined;
    const keys = (pins as Array<Partial<TagMatch> | null>).filter((p) => p?.acc && p.jid).map((p) => pinKey(String(p!.acc), String(p!.jid)));
    return [...new Set(keys)];
}

export function baseKeys(base: PinsBase | undefined): Set<string> | undefined {
    if (!Array.isArray(base?.pins)) return undefined;
    return new Set(base.pins.map((p) => String(p).replace(' ', '\n')));
}

export function baseOf(keys: readonly string[], at: number, cut = false): PinsBase {
    return { at, pins: keys.map((k) => k.replace('\n', ' ')), ...(cut ? { cut } : {}) };
}

interface Placed {
    key: string;
    weight: number;
}

function placed(entries: PinEntries): Placed[] {
    const out: Placed[] = [];
    for (const [key, e] of entries) if (e.weight !== null) out.push({ key, weight: e.weight });
    return out.sort((a, b) => a.weight - b.weight || (a.key < b.key ? -1 : 1));
}

/**
 * The pins to show, in order: the entries by weight, and those of the
 * record's list nothing is known of (another account's, one whose entry was
 * not read), each after the pin it followed there. Undefined for a
 * workspace with neither a list nor an entry.
 */
export function composePins(list: readonly string[] | undefined, entries: PinEntries): string[] | undefined {
    if (!entries.size) return list && [...list];
    const after = new Map<string, string[]>();
    let prev = '';
    for (const key of list ?? []) {
        const e = entries.get(key);
        if (!e) after.set(prev, [...(after.get(prev) ?? []), key]);
        else if (e.weight !== null) prev = key;
    }
    return [...(after.get('') ?? []), ...placed(entries).flatMap((p) => [p.key, ...(after.get(p.key) ?? [])])];
}

/** A place at the foot: past the last pin and, for the pins not read yet, past every one made before `clock` (microseconds). */
export function footWeight(entries: PinEntries, clock: number): number {
    return Math.max((placed(entries).at(-1)?.weight ?? 0) + STEP, clock);
}

/**
 * Put `key` at `at` in `order`, `wish` its weight where that falls between
 * its neighbours, else midway; with no number left there the ones after it
 * make room.
 */
function insert(order: Placed[], at: number, key: string, wish: number, writes: PinWrites): void {
    const lo = order[at - 1]?.weight ?? 0;
    const hi = order[at]?.weight;
    let weight = wish;
    if (hi === undefined) weight = Math.max(lo + STEP, wish);
    else if (!(wish > lo && wish < hi)) weight = (lo + hi) / 2;
    const tight = hi !== undefined && !(weight > lo && weight < hi);
    if (tight) weight = lo + STEP;
    order.splice(at, 0, { key, weight });
    writes.set(key, weight);
    for (let i = at + 1; tight && i < order.length && order[i]!.weight <= order[i - 1]!.weight; i++) {
        order[i]!.weight = order[i - 1]!.weight + STEP;
        writes.set(order[i]!.key, order[i]!.weight);
    }
}

/** Insert the `keys` of `list` that are to be placed, each after the one before it there. */
function follow(order: Placed[], list: readonly string[], keys: ReadonlySet<string>, wish: (i: number) => number, writes: PinWrites): void {
    list.forEach((key, i) => {
        if (!keys.has(key)) return;
        let at = 0;
        for (let j = i - 1; j >= 0 && !at; j--) at = order.findIndex((p) => p.key === list[j]) + 1;
        insert(order, at, key, wish(i), writes);
    });
}

/** The pins of a workspace that had none of its own, taken as its own: the same weights on every device. */
export function adoptPins(shown: readonly string[]): PinWrites {
    return new Map(shown.map((key, i) => [key, (i + 1) * STEP]));
}

/** `key` moved to place `to` (from 0) among `shown`; a pin beside it with no weight known gets one, or it could stand nowhere. */
export function movePinTo(shown: readonly string[], entries: PinEntries, key: string, to: number): PinWrites {
    const rest = shown.filter((k) => k !== key);
    rest.splice(to, 0, key);
    const known = new Map([...entries].filter(([k]) => k !== key));
    const order = placed(known);
    const writes: PinWrites = new Map();
    follow(order, rest, new Set(rest.filter((k) => known.get(k)?.weight == null)), (i) => (i + 1) * STEP, writes);
    return writes;
}

/**
 * What a record's list says that the entries do not: a version that knows
 * no entries wrote it at `ts`. Against `base` of `at` what it added, unpinned and
 * moved; with no base only what it adds. An entry written since then is the
 * newer word. A null for a pin unpinned already only notes that this version
 * knows (`PinEntry.old`). `can`: the pins whose account's store is in step.
 */
export function planPins(list: readonly string[] | undefined, base: ReadonlySet<string> | undefined, at: number, ts: number, entries: PinEntries, can: (key: string) => boolean): PinWrites {
    const writes: PinWrites = new Map();
    if (!list) return writes;
    const older = (key: string) => (entries.get(key)?.ts ?? 0) <= ts;
    const on = (key: string) => (entries.get(key)?.weight ?? null) !== null;
    const again = (key: string) => (entries.get(key)?.old ?? Infinity) < ts;
    const place = new Set(list.filter((k) => can(k) && !on(k) && (again(k) || (!base?.has(k) && older(k)))));
    if (base) {
        for (const k of base) {
            const e = entries.get(k);
            if (e && !list.includes(k) && can(k) && (on(k) ? e.ts <= at : e.old === undefined)) writes.set(k, null);
        }
        for (const k of movedKeys([...base].filter((x) => list.includes(x)), list.filter((x) => base.has(x)))) {
            if (can(k) && on(k) && older(k)) place.add(k);
        }
    }
    if (!place.size) return writes;
    const order = placed(entries).filter((p) => !place.has(p.key) && !writes.has(p.key));
    follow(order, list, place, (i) => (base ? ts : (i + 1) * STEP), writes);
    // Moved here to that very place already: a write of the same words changes no stamp, and would be asked for without end.
    for (const [k, weight] of writes) if (weight !== null && entries.get(k)?.weight === weight) writes.delete(k);
    return writes;
}

/** The fewest of `after` that were moved to make it of `before` (the same keys). */
function movedKeys(before: readonly string[], after: readonly string[]): string[] {
    if (before.every((k, i) => k === after[i])) return [];
    // The longest run that kept its order.
    const at = new Map(before.map((k, i) => [k, i]));
    const best: string[][] = [];
    for (let i = 0; i < after.length; i++) {
        let run: string[] = [];
        for (let j = 0; j < i; j++) if (at.get(after[j]!)! < at.get(after[i]!)! && best[j]!.length > run.length) run = best[j]!;
        best.push([...run, after[i]!]);
    }
    const kept = new Set(best.reduce((a, b) => (b.length > a.length ? b : a), []));
    return after.filter((k) => !kept.has(k));
}

/** The unpins among `writes`, and the rest. */
export function unpinsApart<T>(writes: ReadonlyMap<string, T>, unpin: (v: T) => boolean): [Map<string, T>, Map<string, T>] {
    const all = [...writes];
    return [new Map(all.filter(([, v]) => unpin(v))), new Map(all.filter(([, v]) => !unpin(v)))];
}

/** Whether the store refused an entry for what it is or for want of room; any other failure may pass. */
export function refusedForGood(err: unknown): boolean {
    const { code = '', message = '' } = (err ?? {}) as { code?: string; message?: string };
    return /TACKY SYNC (FULL|BAD_KEY|BAD_VALUE)|would (hold more|pass)|key must be|bad key/.test(`${code} ${message}`);
}

/**
 * How long the pins must have been still before the list for the older
 * versions is written (`still`) and before an unpin is taken from one of
 * theirs (`settle`: at a connect the list may come before a newer pin), and
 * how soon a write that failed is tried again, ms.
 */
export const MIRROR = { still: 30_000, settle: 2000, retry: 10_000 };
/** A timer this late, ms, slept with the machine: whatever it knows of the connection is old. */
const SLEPT = 5000;

/**
 * When the list for the older versions is written. They write theirs whole,
 * so one of ours replaces for good a pin made there that has not come here
 * yet. So only once nothing has changed for a while, here or from there,
 * the wait beginning anew at each connect, and only when the server has just
 * answered: never into a connection that is gone. At times not at all, and
 * at the next start then: the list is a copy, and may be late.
 */
export class Still {
    #store: Store;
    #kind: 'still' | 'settle';
    #until = new Map<string, number>();
    #all = 0;
    #timers = new Map<string, ReturnType<typeof setTimeout>>();

    constructor(store: Store, kind: 'still' | 'settle' = 'still') {
        this.#store = store;
        this.#kind = kind;
        const anew = () => {
            this.#all = Date.now() + MIRROR[kind];
        };
        anew();
        store.onConnected(anew);
        store.backend.on('sync', 'Synced', anew);
    }

    /** Something changed: the wait begins anew. */
    touch(key: string): void {
        this.#until.set(key, Date.now() + MIRROR[this.#kind]);
    }

    /** Do `fn` once it is still and the servers of `accounts` answer; null for nothing to do. */
    arm(key: string, accounts: readonly string[], fn: (() => void) | null): void {
        clearTimeout(this.#timers.get(key));
        this.#timers.delete(key);
        if (!fn) return;
        const at = this.#at(key);
        // Some more at random: two devices do not both write.
        const wait = Math.max(0, at - Date.now()) + (Math.random() * MIRROR[this.#kind]) / 4;
        const due = Date.now() + wait;
        const timer = setTimeout(async () => {
            const again = () => this.#timers.get(key) === timer && this.arm(key, accounts, fn);
            if (Date.now() > due + SLEPT) {
                this.touch(key);
                return again();
            }
            if (this.#at(key) > at) return again();
            if (!(await this.#answer(accounts))) {
                this.touch(key);
                return again();
            }
            if (this.#at(key) > at) return again();
            if (this.#timers.get(key) !== timer) return;
            this.#timers.delete(key);
            fn();
        }, wait);
        this.#timers.set(key, timer);
    }

    #at(key: string): number {
        return Math.max(this.#all, this.#until.get(key) ?? 0);
    }

    /**
     * Whether each account's server answers now: asked of the account's own
     * address. What a service says of itself libtacky keeps for an hour
     * (since 1.5.0), and answers from it on a dead connection too. A refusal
     * is an answer, but for libtacky's own word that none came.
     */
    async #answer(accounts: readonly string[]): Promise<boolean> {
        const { state, api } = this.#store;
        if (!accounts.every((acc) => state.connState[acc] === 'connected')) return false;
        try {
            await Promise.all(
                accounts.map((acc) =>
                    api.wire.disco.info({ acc, jid: normJid(acc) }).catch((err: unknown) => {
                        if (['', 'remote-server-timeout'].includes(errorCondition(err))) throw err;
                    }),
                ),
            );
            return true;
        } catch {
            return false;
        }
    }
}

/** The newest stamp among `entries`. */
export function newestOf(entries: Iterable<{ ts: number }>): number {
    let ts = 0;
    for (const e of entries) if (e.ts !== Infinity) ts = Math.max(ts, e.ts);
    return ts;
}

/** A record's list and its base. */
export interface PinsKept {
    list: string[];
    base: string[];
    cut: boolean;
}

/**
 * The list a record should carry for the older versions, null when it
 * carries it: `entries` those of the accounts in step, `more` pins that
 * belong in it and have no entry. One cut to its first
 * pins (`fitPins`) is right while they are the first. That its base alone is
 * behind is no reason to write: an unpin made there then comes back once.
 */
export function mirrorPins(list: readonly string[] | undefined, base: ReadonlySet<string> | undefined, cut: boolean, entries: PinEntries, more: readonly string[] = []): PinsKept | null {
    const want = composePins(more.length ? [...(list ?? []), ...more] : list, entries);
    if (!want || (!list && !entries.size)) return null;
    const known = want.filter((k) => entries.has(k) || base?.has(k));
    if (list && list.every((k, i) => k === want[i]) && (cut || list.length === want.length)) return null;
    return { list: want, base: known, cut: false };
}

/**
 * The records' lists cut until `size` says the value fits the store: the
 * longest one first, and only pins that have their entry (the versions that
 * read those miss nothing).
 */
export function fitPins(lists: readonly PinsKept[], size: () => number): void {
    for (let over = size() - VALUE_MAX; over > 0; over = size() - VALUE_MAX) {
        const l = lists.reduce<PinsKept | null>((a, b) => (b.base.length > (a?.base.length ?? 0) ? b : a), null);
        if (!l) return;
        const gone = new Set(l.base.splice(Math.floor(l.base.length * 0.8)));
        l.list = l.list.filter((k) => !gone.has(k));
        l.cut = true;
    }
}
