import type { ChatEntry } from '../protocol/model.js';

/**
 * A contact's last known presence, held over a session that is not sure
 * yet (the Android report of 2026-11-03: "after turning on the screen ...
 * the status circles are not seen; contacts show offline", for the half
 * minute a fresh bind's presence flood took to come in).
 *
 * A fresh session knows nobody's presence until the server's flood after
 * the initial presence has come in: every 1:1 row the backend gives meanwhile
 * says `presence ""`, which the list draws as offline -- no dot, "Last seen"
 * in the header -- for contacts who are online and whose presence the page
 * had a moment ago. The page reloads at every lock of the phone
 * (state/device-lock.ts), and libtacky rebuilds the account's client at the
 * lock and the unlock, so after the screen comes on every row read offline
 * until the flood was through.
 *
 * Here, as Conversations does, a row whose presence is not known yet keeps
 * the presence it last had, marked `presence_stale` (drawn dimmed), until
 * the account's session is sure:
 *
 * - while the account is not connected and not disabled (`connecting`,
 *   `authenticating`, `binding`, `waiting`, `suspended`, `offline`, and
 *   before the first `conn <State>`): every row with no presence is unsure;
 * - once `connected`, until the presence flood is over: `SETTLE_QUIET_MS`
 *   with no presence coming in (`presence <Changed>`, or a row with a
 *   presence), and no later than `SETTLE_MAX_MS` after the connect. Then a
 *   row still without presence is offline indeed, and it is said so
 *   (`settled`).
 *
 * A disabled account (`disconnected`) has no session coming: its rows are
 * taken as they are. A row that comes with a presence is the truth and
 * is remembered. Rooms, MUC PMs and secret chats are not touched: their
 * dot is not their presence, or is their contact's row's.
 *
 * What was known is kept over the page's reload at a lock in sessionStorage
 * (`keepLastPresence`, read once by the reloaded page), as the notices'
 * context is (state/notice-context.ts): a show and an idle time per address,
 * nothing of the messages, nothing the call tier's session is not told by
 * the server as well.
 */

/** Quiet after the last presence before a connected session is sure of the rest. */
export const SETTLE_QUIET_MS = 2500;
/** A connected session is sure by this long after the connect, flood or not. */
export const SETTLE_MAX_MS = 20000;

/** sessionStorage: the presence kept for the reloaded page (`keepLastPresence`). */
export const LAST_PRESENCE_KEY = 'anotherim.lastPresence';

interface Known {
    presence: string;
    idle: number;
}

interface AccountClock {
    state: string;
    settled: boolean;
    connectedAt: number;
    lastFresh: number;
    timer: ReturnType<typeof setTimeout> | undefined;
}

/** What a row's dot is drawn from: 1:1 rows only (see the header). */
export function tracks(row: ChatEntry): boolean {
    if (row.groupchat || !row.jid) return false;
    const kind = row.kind ?? 'chat';
    return kind === 'chat' && !row.jid.includes('/');
}

function key(acc: string, jid: string): string {
    return `${acc}\u001f${jid}`;
}

export class LastPresence {
    #known = new Map<string, Known>();
    #accounts = new Map<string, AccountClock>();
    #settled: (acc: string) => void;
    #now: () => number;

    /**
     * `settled` is told when an account's session became sure, so the rows
     * it still holds as stale are taken again (`settle`).
     */
    constructor(settled: (acc: string) => void, kept: Record<string, [string, number]> = {}, now: () => number = () => Date.now()) {
        this.#settled = settled;
        this.#now = now;
        for (const [k, v] of Object.entries(kept)) {
            if (Array.isArray(v) && typeof v[0] === 'string' && v[0]) this.#known.set(k, { presence: v[0], idle: Number(v[1]) || 0 });
        }
    }

    /** Whether `acc`'s rows without presence are not known to be offline yet. */
    unsure(acc: string): boolean {
        const a = this.#accounts.get(acc);
        if (!a) return true;
        if (a.state === 'disconnected') return false;
        return a.state !== 'connected' || !a.settled;
    }

    /** The account's `conn <State>`. */
    conn(acc: string, state: string): void {
        const a = this.#accounts.get(acc) ?? { state: '', settled: false, connectedAt: 0, lastFresh: 0, timer: undefined };
        this.#accounts.set(acc, a);
        if (state === a.state) return;
        const was = a.state;
        a.state = state;
        if (state === 'connected') {
            a.settled = false;
            a.connectedAt = this.#now();
            a.lastFresh = 0;
            this.#arm(acc, a);
            return;
        }
        if (was === 'connected') {
            clearTimeout(a.timer);
            a.timer = undefined;
            a.settled = false;
        }
        // A disabled account says what it has: nothing is held for it.
        if (state === 'disconnected') this.#settled(acc);
    }

    /** Presence came in for `acc` (any JID's): the flood is still going. */
    heard(acc: string): void {
        const a = this.#accounts.get(acc);
        if (!a || a.state !== 'connected' || a.settled) return;
        a.lastFresh = this.#now();
    }

    /**
     * `presence <Changed>` for `jid`: what its presence is now, the truth
     * whatever the session's state -- remembered when there is one, and
     * an offline one forgotten, so the row says offline at once rather
     * than its last known show.
     */
    told(acc: string, jid: string, presence: string, idle: number): void {
        const k = key(acc, jid);
        if (presence) this.#known.set(k, { presence, idle });
        else this.#known.delete(k);
        this.heard(acc);
    }

    /** The row as the list holds it: a presence remembered, or one kept while unsure. */
    take(acc: string, row: ChatEntry): ChatEntry {
        if (!tracks(row)) return row;
        const k = key(acc, row.jid);
        const presence = row.presence ?? '';
        if (presence) {
            this.#known.set(k, { presence, idle: row.idle_since ?? 0 });
            this.heard(acc);
            return row.presence_stale ? { ...row, presence_stale: false } : row;
        }
        const known = this.#known.get(k);
        if (!known) return row;
        if (!this.unsure(acc)) {
            this.#known.delete(k);
            return row;
        }
        return { ...row, presence: known.presence, idle_since: known.idle, presence_stale: true };
    }

    /**
     * Rows of `acc` after its session became sure: the stale ones offline,
     * forgotten; null when none changed.
     */
    settle(acc: string, rows: readonly ChatEntry[]): ChatEntry[] | null {
        if (this.unsure(acc)) return null;
        let changed = false;
        const out = rows.map((r) => {
            if (!r.presence_stale || (r.acc ?? acc) !== acc) return r;
            changed = true;
            this.#known.delete(key(acc, r.jid));
            return { ...r, presence: '', idle_since: 0, presence_stale: false };
        });
        return changed ? out : null;
    }

    #arm(acc: string, a: AccountClock): void {
        clearTimeout(a.timer);
        const now = this.#now();
        const quietAt = Math.max(a.connectedAt, a.lastFresh) + SETTLE_QUIET_MS;
        const at = Math.min(quietAt, a.connectedAt + SETTLE_MAX_MS);
        a.timer = setTimeout(
            () => {
                a.timer = undefined;
                if (a.state !== 'connected' || a.settled) return;
                const t = this.#now();
                const quiet = Math.max(a.connectedAt, a.lastFresh) + SETTLE_QUIET_MS;
                if (t < quiet && t < a.connectedAt + SETTLE_MAX_MS) {
                    this.#arm(acc, a);
                    return;
                }
                a.settled = true;
                this.#settled(acc);
            },
            Math.max(0, at - now),
        );
    }
}

function session(): Storage | null {
    try {
        return typeof sessionStorage === 'undefined' ? null : sessionStorage;
    } catch {
        return null;
    }
}

/** Keep the rows' presence for the page about to reload (state/device-lock.ts). */
export function keepLastPresence(rows: readonly ChatEntry[], activeAccount: string, storage: Pick<Storage, 'setItem'> | null = session()): void {
    if (!storage) return;
    const kept: Record<string, [string, number]> = {};
    for (const r of rows) {
        const acc = r.acc ?? activeAccount;
        if (!acc || !tracks(r) || !r.presence) continue;
        kept[key(acc, r.jid)] = [r.presence, r.idle_since ?? 0];
    }
    try {
        storage.setItem(LAST_PRESENCE_KEY, JSON.stringify({ v: 1, kept }));
    } catch {
        // A storage that refuses: the reloaded page waits for the flood.
    }
}

/** What the last page kept, taken once: read and removed. */
export function takeLastPresence(storage: Pick<Storage, 'getItem' | 'removeItem'> | null = session()): Record<string, [string, number]> {
    if (!storage) return {};
    try {
        const raw = storage.getItem(LAST_PRESENCE_KEY);
        storage.removeItem(LAST_PRESENCE_KEY);
        const parsed = raw ? (JSON.parse(raw) as { v?: number; kept?: Record<string, [string, number]> }) : null;
        return parsed?.v === 1 && parsed.kept && typeof parsed.kept === 'object' ? parsed.kept : {};
    } catch {
        return {};
    }
}
