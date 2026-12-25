import type { SyncValue } from './sync.js';
import { autoId } from './tag-filter.js';
import { composePins, fitPins, mirrorPins, newestOf, planPins, type PinEntry } from './workspace-pins.js';

/*
 * The account's own pinned messages, one entry each in its sync store (ns
 * `shared`), as a workspace's pins are (state/workspace-pins.ts says why an
 * unpin is an entry too):
 *
 *   msgpin/<chat>/<message id, percent-encoded>  {"at": seconds, "also": [ids]}  pinned
 *                                                {"off": true, "also": [ids]}    unpinned,
 *                                                with "old" as a workspace's
 *
 * One message may be pinned under another id on another device (its server
 * id, its origin id, our own): entries that share an id are of one message,
 * and the newest unpin holds for all of them made before it. In a room only
 * the entry's own id counts, an origin id being its sender's to choose.
 *
 * `pins/<chat>`, the whole list, stays for the versions through 0.11-rc2.
 * It is an array of pins and they keep nothing else of it, so what the list
 * was when one of this version wrote it stands among the `also` ids of its
 * last pins (MARK, a short hash for each pin and `@` with the newest stamp
 * among their entries), which they copy along. An
 * empty list is written as `[]`; the key is deleted by an older version alone.
 */

export const LIST_PREFIX = 'pins/';
export const MSG_PREFIX = 'msgpin/';
const MARK = 'pins_base ';
/** How many of the list's pins carry MARK: an older version may unpin some of them. */
const CARRIERS = 8;

/** A stored pin (`pins/<chat>`). */
export interface StoredPin {
    id: string;
    at: number;
    also?: string[];
}

export interface MsgEntry {
    /** Pinned at, seconds; null for unpinned. */
    at: number | null;
    also: string[];
    /** Infinity until the store has answered the write. */
    ts: number;
    /** As PinEntry.old. */
    old?: number;
}

export type MsgEntries = ReadonlyMap<string, MsgEntry>;

/** Changes to write: a pin's id and what its entry says. */
export type MsgWrites = Map<string, Omit<MsgEntry, 'ts'>>;

export function msgEntryKey(jid: string, id: string): string {
    return `${MSG_PREFIX}${jid}/${encodeURIComponent(id)}`;
}

export function msgEntryValue(e: Omit<MsgEntry, 'ts'>): Record<string, unknown> {
    return { ...(e.at === null ? { off: true, old: e.old } : { at: e.at }), ...(e.also.length ? { also: e.also } : {}) };
}

const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x !== '') : []);

export function parseMsgEntry(key: string, v: SyncValue): { jid: string; id: string; entry: MsgEntry } | null {
    const at = key.lastIndexOf('/');
    if (!key.startsWith(MSG_PREFIX) || at <= MSG_PREFIX.length || at === key.length - 1) return null;
    try {
        const id = decodeURIComponent(key.slice(at + 1));
        const o = JSON.parse(v.value) as { at?: unknown; off?: unknown; also?: unknown; old?: unknown } | null;
        if (!o || (o.off !== true && typeof o.at !== 'number')) return null;
        return { jid: key.slice(MSG_PREFIX.length, at), id, entry: { at: o.off === true ? null : Number(o.at), also: strings(o.also), ts: v.ts || Infinity, ...(typeof o.old === 'number' ? { old: o.old } : {}) } };
    } catch {
        return null;
    }
}

/** `pins/<chat>` as kept, MARK and all (what an older version starts from). */
export function rawPins(raw: unknown): StoredPin[] {
    if (!Array.isArray(raw)) return [];
    const out: StoredPin[] = [];
    for (const p of raw as Array<Record<string, unknown> | null>) {
        if (!p || typeof p !== 'object' || typeof p.id !== 'string' || !p.id) continue;
        const also = strings(p.also);
        out.push({ id: p.id, at: Number(p.at) || 0, ...(also.length ? { also } : {}) });
    }
    return out;
}

/** The pins of `pins/<chat>`. */
export function storedOf(raw: unknown): StoredPin[] {
    return rawPins(raw).map(({ id, at, also = [] }) => {
        const ids = also.filter((x) => !x.startsWith(MARK));
        return { id, at, ...(ids.length ? { also: ids } : {}) };
    });
}

/** The ids a pin's message goes by: in a room its own alone. */
export function idsOf(p: { id: string; also?: string[] }, room: boolean): string[] {
    return room ? [p.id] : [p.id, ...(p.also ?? [])];
}

const meet = (a: readonly string[], b: readonly string[]) => a.some((x) => b.includes(x));
const hash = (id: string) => autoId(id).slice(1);

/** What the store says of a chat's pins, worked out once: entries of one message as one, the list's pins by their entry's id. */
export class ChatPins {
    readonly #data = new Map<string, StoredPin>();
    readonly #entries = new Map<string, PinEntry>();
    readonly #list: string[] | undefined;
    readonly #base: Set<string> | undefined;
    readonly #cut: boolean;
    /** As PinsBase.at. */
    #at = 0;
    /** The entries that say pinned, whatever another of the same message says. */
    readonly #pinned = new Set<string>();
    /** The other ids of those that say unpinned. */
    readonly #gone = new Map<string, string[]>();

    /** `raw` is `pins/<chat>` as JSON, undefined for none. */
    constructor(raw: unknown, entries: MsgEntries, room: boolean) {
        const all = [...entries].map(([id, e]) => ({ id, ...e, ids: idsOf({ id, also: e.also }, room) }));
        const offs = all.filter((e) => e.at === null);
        const ons: typeof all = [];
        /** An entry's id -> the one its message is kept by. */
        const same = new Map<string, string>();
        for (const e of [...all].sort((a, b) => (a.at ?? 0) - (b.at ?? 0) || (a.id < b.id ? -1 : 1))) {
            if (e.at === null) {
                this.#entries.set(e.id, { weight: null, ts: e.ts, old: e.old });
                this.#gone.set(e.id, e.also);
                continue;
            }
            this.#pinned.add(e.id);
            const by = offs.filter((o) => o.ts > e.ts && meet(o.ids, e.ids)).sort((x, y) => y.ts - x.ts)[0];
            const off = by?.ts ?? 0;
            const twin = off ? undefined : ons.find((o) => meet(o.ids, e.ids));
            this.#entries.set(e.id, { weight: off || twin ? null : e.at, ts: off || e.ts, old: by?.old });
            if (twin) same.set(e.id, twin.id);
            else if (!off) ons.push(e);
            this.#data.set(e.id, { id: e.id, at: e.at, ...(e.also.length ? { also: e.also } : {}) });
        }
        if (!Array.isArray(raw)) {
            this.#cut = false;
            return;
        }
        const marks = rawPins(raw).flatMap((p) => (p.also ?? []).filter((x) => x.startsWith(MARK)));
        const words = marks.at(-1)?.slice(MARK.length).split(' ') ?? [];
        const known = new Set(words);
        this.#cut = known.has('cut');
        this.#at = Number(words.find((w) => w.startsWith('@'))?.slice(1)) || 0;
        // By the id its message is kept by, as the list below: or the list would seem to lack it.
        const base = new Set([...entries.keys()].filter((id) => known.has(hash(id))).map((id) => same.get(id) ?? id));
        const list = new Set<string>();
        for (const p of storedOf(raw)) {
            const ids = idsOf(p, room);
            const e = entries.has(p.id) ? p.id : (ons.find((o) => meet(o.ids, ids)) ?? offs.find((o) => meet(o.ids, ids)))?.id;
            const id = same.get(e ?? '') ?? e ?? p.id;
            list.add(id);
            if (known.has(hash(p.id))) base.add(id);
            // What an entry says of the pin itself is newer, unless it only says that it is unpinned.
            if (!this.#data.has(id)) this.#data.set(id, { id, at: p.at, ...(ids.length > 1 || p.also ? { also: [p.id, ...(p.also ?? [])].filter((x) => x !== id) } : {}) });
        }
        this.#list = [...list];
        this.#base = marks.length ? base : undefined;
    }

    /** The chat's pins in pinning order. */
    get pins(): StoredPin[] {
        return (composePins(this.#list, this.#entries) ?? []).map((id) => this.#data.get(id)!);
    }

    /** What an older version changed in the list, which it wrote at `ts`. */
    plan(ts: number, can: (id: string) => boolean): MsgWrites {
        const out: MsgWrites = new Map();
        for (const [id, weight] of planPins(this.#list, this.#base, this.#at, ts, this.#entries, can)) {
            if (weight === null) {
                out.set(id, { at: null, also: this.#data.get(id)?.also ?? this.#gone.get(id) ?? [], old: ts });
                continue;
            }
            const p = this.#data.get(id)!;
            const e = this.#entries.get(id);
            // The order is by time: nothing is moved.
            if (e && e.weight !== null) continue;
            // Unpinned under another id, its own entry still says pinned: a write of the same words would be none.
            const at = p.at + (this.#pinned.has(id) ? 1 : 0);
            out.set(id, { at, also: p.also ?? [] });
        }
        return out;
    }

    /** Every pin of the list, unpinned: its writer deleted it at `ts`, knowing it. */
    emptied(ts: number): MsgWrites {
        const on = (this.#list ?? []).filter((id) => (this.#entries.get(id)?.weight ?? null) !== null && this.#entries.get(id)!.ts <= ts);
        return new Map(on.map((id) => [id, { at: null, also: this.#data.get(id)?.also ?? [], old: ts }]));
    }

    /** The list the older versions should find, null when they do; `[]` for none left. */
    mirror(): StoredPin[] | null {
        if (!this.#list?.length && !this.pins.length) return null;
        const kept = mirrorPins(this.#list, this.#base, this.#cut, this.#entries);
        if (!kept) return null;
        // Given back to a version that deleted it: in the very words it had before, that one would take it for old news.
        const anew = this.#list ? [] : [`~${Date.now().toString(36)}`];
        const build = () => {
            const mark = MARK + [...anew, `@${newestOf(this.#entries.values())}`, ...kept.base.map(hash), ...(kept.cut ? ['cut'] : [])].join(' ');
            return kept.list.map((id, i): StoredPin => {
                const p = this.#data.get(id)!;
                return i < kept.list.length - CARRIERS ? p : { ...p, also: [...(p.also ?? []), mark] };
            });
        };
        fitPins([kept], () => new TextEncoder().encode(JSON.stringify(build())).length);
        return build();
    }
}
