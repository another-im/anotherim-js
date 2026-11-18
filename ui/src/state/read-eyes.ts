import { isNotice, roomOf, type Message } from '../protocol/model.js';
import type { MessageReader } from '../protocol/generated/api.js';
import type { ReaderRow } from './readers.js';
import { Observable } from './observable.js';
import type { Store } from './store.js';

/*
 * The eyes (the user, 2026-11-18): under every message someone read, an
 * eye and how many. In a room ours or anyone's, counting the occupants
 * whose read point (state/readers.ts) is at or past it, the author left
 * out (they wrote it) and us too (libtacky's readers never hold us); in a
 * 1:1 chat each of ours the peer read, "1". A hover shows a few faces, a
 * tap the whole list (views/room-views.ts). A chat's details turn its eyes
 * off ("Show who read"), Settings' read receipts off every chat's.
 */

/** The chats whose eyes are off, as a JSON list of `acc jid` keys (bare, lower case), this profile's. */
export const READ_EYES_OFF = 'read_eyes_off';

const bare = (jid: string) => roomOf(jid).toLowerCase();
const key = (acc: string, room: string) => `${acc} ${bare(room)}`;

export class ReadEyes extends Observable {
    #store: Store;
    #off: Set<string> | null = null;

    constructor(store: Store) {
        super();
        this.#store = store;
        store.settings.load([READ_EYES_OFF]).then(
            () => this.#reread(),
            () => undefined,
        );
        store.settings.subscribe((k) => {
            if (k === READ_EYES_OFF) this.#reread();
        });
    }

    /** Whether the chat shows its eyes (unset is on). */
    shown(acc: string, room: string): boolean {
        return !this.#offSet().has(key(acc, room));
    }

    /** Turn the chat's eyes on or off. */
    set(acc: string, room: string, on: boolean): void {
        const off = new Set(this.#offSet());
        const k = key(acc, room);
        if (off.has(k) === !on) return;
        if (on) off.delete(k);
        else off.add(k);
        this.#off = off;
        this.#store.settings.set(READ_EYES_OFF, off.size ? JSON.stringify([...off].sort()) : '');
        this.changed();
    }

    #offSet(): Set<string> {
        if (this.#off) return this.#off;
        let got = new Set<string>();
        try {
            const v = JSON.parse(this.#store.settings.get(READ_EYES_OFF, '[]') || '[]') as unknown;
            if (Array.isArray(v)) got = new Set(v.filter((x): x is string => typeof x === 'string'));
        } catch {
            // A mangled value: every room's eyes on.
        }
        this.#off = got;
        return got;
    }

    #reread(): void {
        this.#off = null;
        this.changed();
    }
}

export function readEyes(store: Store): ReadEyes {
    return store.feature('readEyes', (s) => new ReadEyes(s));
}

/**
 * A room's read points sorted for counting, kept per readers list (a new
 * array on every `<Readers>`), so a feed of hundreds of rows asks each its
 * count by a binary search rather than a walk of every reader.
 */
interface Points {
    /** Every reader's read point, oldest first. */
    asc: number[];
    /** A reader's read point by their key (`occ:<id>`, `nick:<nick>`). */
    by: Map<string, number>;
}

const pointsMemo = new WeakMap<readonly MessageReader[], Points>();

function points(list: readonly MessageReader[]): Points {
    const kept = pointsMemo.get(list);
    if (kept) return kept;
    const asc = list.map((r) => r.timestamp).sort((a, b) => a - b);
    const by = new Map<string, number>();
    for (const r of list) {
        by.set(r.reader, r.timestamp);
        if (r.nick && !by.has(`nick:${r.nick}`)) by.set(`nick:${r.nick}`, r.timestamp);
    }
    const p = { asc, by };
    pointsMemo.set(list, p);
    return p;
}

/** The author's read point among the readers: by occupant id, else by nick. */
function authorPoint(p: Points, m: Message): number | undefined {
    if (m.is_outgoing) return undefined;
    if (m.occupant_id) {
        const t = p.by.get(`occ:${m.occupant_id}`);
        if (t !== undefined) return t;
    }
    return m.nick ? p.by.get(`nick:${m.nick}`) : undefined;
}

/** Whether a row can carry an eye: a message that went out and stands, not a notice, a call or a pill. */
export function eyeable(m: Message): boolean {
    if ((m.server_status ?? '') !== '' || m.unreadable || m.retracted || isNotice(m)) return false;
    const type = m.content?.type ?? '';
    return type !== 'call' && type !== 'unreadable' && !!m.timestamp && !!(m.from_jid || m.is_outgoing);
}

/** One of ours not marked read: no eye beside its one check or plain pair, whatever the points say. */
function ownUnread(m: Message): boolean {
    return m.is_outgoing && m.remote_status !== 'read';
}

/** How many read `m` in a room whose readers are `list`: read points at or past it, its author left out. */
export function roomReadCount(list: readonly MessageReader[], m: Message): number {
    if (!list.length || !eyeable(m) || ownUnread(m)) return 0;
    const p = points(list);
    const ts = m.timestamp;
    // The first read point at or past the message.
    let lo = 0;
    let hi = p.asc.length;
    while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (p.asc[mid]! < ts) lo = mid + 1;
        else hi = mid;
    }
    let n = p.asc.length - lo;
    const own = authorPoint(p, m);
    if (own !== undefined && own >= ts) n--;
    return Math.max(0, n);
}

/** Who read `m`, newest read first, its author left out. */
export function roomReadersFor(list: readonly ReaderRow[], m: Message): ReaderRow[] {
    if (!list.length || !eyeable(m) || ownUnread(m)) return [];
    const ts = m.timestamp;
    const occ = !m.is_outgoing && m.occupant_id ? `occ:${m.occupant_id}` : '';
    const nick = !m.is_outgoing ? (m.nick ?? '') : '';
    // The author by occupant id where the room gives one, else by nick, as `authorPoint`.
    const author = (occ && list.find((r) => r.reader === occ)) || (nick ? list.find((r) => r.nick === nick) : undefined);
    return list.filter((r) => r.timestamp >= ts && r !== author);
}

/** A 1:1 chat's count: 1 on each row of ours the peer read, else 0. */
export function directReadCount(m: Message): number {
    return m.is_outgoing && m.remote_status === 'read' && eyeable(m) ? 1 : 0;
}
