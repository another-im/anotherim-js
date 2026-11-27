import type { Store } from './store.js';
import type { PinnedMessage } from '../protocol/generated/api.js';
import type { Message } from '../protocol/model.js';
import { Observable } from './observable.js';
import { eventKey, keyOf, type MsgKey } from '../protocol/message-key.js';
import { accChatKey } from './per-account.js';

/**
 * Pinned messages, the account's own (the user, 2026-10-05: "Implement
 * 'pinned messages' at least for myself using existing chatstate sync
 * possibility that is being used for mute state/drafts"). Tacky keeps them
 * by the id every device of the account finds the message by and syncs the
 * list over a private PEP node, as it does the mute list (chatsync.tcl,
 * `chats pin_message`, `unpin_message`, `pinned_messages`); nothing is told
 * to the chat. Each chat's list is read on first use and kept current by
 * `chats <PinnedMessages>`, here or from another device.
 *
 * That event tells a change of the pinned ids only. The timestamp each pin
 * carries is tacky's lookup of its id at the time of the answer (0 for a
 * message not stored here), so a list kept here goes stale whenever what an
 * id names moves without the ids changing: the chat's history cleared (the
 * pins stay, naming rows that are gone), a pending send confirmed at the
 * server's stamp, a row moved to its archived stamp or expired, or the
 * pinned message arriving after the pin (told by its ids). The bar then showed "A message
 * further up" for a row no longer at that stamp, until its cross asked
 * tacky again (the user, 2026-10-23). So those events, and opening the
 * chat, read the chat's list again; the old one stays meanwhile.
 *
 * The pinned rows themselves, for the bar's words, are kept here too (the
 * user, 2026-10-31: "it is present in our local database. We can even cache
 * it"): the bar read them among the rows the chat had loaded, so a pin older
 * than that window, or one the window let go after a jump to it, said "A
 * message further up". A row not loaded is read from the store by its stamp
 * (`message goto` -source local -limit 1: the store's nearest row and nothing
 * either side, never the archive), a loaded one is remembered as drawn, and
 * each is kept per (account, chat, row key -- `pinKey`, the pin's
 * `message_id`) until its pin goes, its chat is cleared, or it is removed;
 * an edit or a retraction is written into it. `null` is a pin the store has
 * no row for, the one case for "further up".
 */

/** What both kinds of pin carry (PinnedMessage, SharedPin). */
export interface PinLike {
    id: string;
    at: number;
    timestamp: number;
    message_id?: string;
    by?: string;
    own?: boolean;
}

/**
 * One kind of pin per chat, read on first use and kept current by its event
 * and by the message events that move what a pin names: the account's own
 * (`Pins`) and the shared ones (state/shared-pins.ts). `read` answers a
 * chat's list; `event` is the `chats` event that tells it whole; `chatOf`
 * maps the event's chat to the key the lists are kept under (a room's
 * shared pins are told under `room?join`).
 */
export class PinLists<P extends PinLike> extends Observable {
    protected readonly store: Store;
    #read: (acc: string, jid: string) => Promise<P[]>;
    #lists = new Map<string, P[]>();
    #reading = new Set<string>();
    /** Chats being read again, and whether another read is wanted after the one out. */
    #refreshing = new Map<string, boolean>();
    /** The pinned rows by `acc\njid\nkey`; null where the store has none. */
    #rows = new Map<string, Message | null>();
    #fetching = new Set<string>();

    constructor(store: Store, event: string, read: (acc: string, jid: string) => Promise<P[]>, chatOf: (acc: string, jid: string) => string = (_a, j) => j) {
        super();
        this.store = store;
        this.#read = read;
        store.backend.on('chats', event, (args) => {
            const acc = String(args.acc ?? '');
            const jid = String(args.jid ?? '');
            if (!acc || !jid) return;
            this.put(acc, chatOf(acc, jid), args.pins);
        });
        store.onConnected((acc) => {
            for (const k of [...this.#lists.keys()]) if (k.startsWith(`${acc}\n`)) this.#lists.delete(k);
            this.changed();
        });
        const on = (name: string, stale: (list: P[], args: Record<string, unknown>) => boolean) =>
            store.backend.on('message', name, (args) => {
                const acc = String(args.acc ?? '');
                const jid = String(args.jid ?? args.chat ?? '');
                if (!acc) return;
                for (const [k, list] of this.#lists) {
                    const [a, j] = k.split('\n') as [string, string];
                    if (a === acc && (j === jid || (!jid && name === 'Cleared')) && list.length && stale(list, args)) this.#refresh(a, j);
                }
            });
        // Everything gone, the pins naming nothing here now (jid "" for every chat).
        on('Cleared', () => true);
        on('Expired', () => true);
        // A row that moved: the pin's stamp is its old one (its id stays).
        on('Confirmed', (list, a) => Number(a.newtimestamp) !== Number(a.timestamp) && has(list, eventKey(a)));
        on('Removed', (list, a) => has(list, eventKey(a)));
        // The message an unresolved pin names arriving (a pin from another
        // device, or one left by a cleared history): only that one, by its
        // ids, or every message of the chat would read the list again.
        on('New', (list, a) => {
            const m = (a.message ?? {}) as Record<string, unknown>;
            const ids = [m.server_id, m.own_id, m.origin_id].filter((x): x is string => typeof x === 'string' && x !== '');
            return ids.length > 0 && list.some((p) => !pinKey(p) && ids.includes(p.id));
        });
        // The rows kept for the bar: an edit re-sends the row, a retraction
        // leaves its tombstone, a row gone or a chat cleared is read again.
        const kept = (args: Record<string, unknown>) => ({ acc: String(args.acc ?? ''), jid: String(args.jid ?? args.chat ?? '') });
        store.backend.on('message', 'Edited', (args) => {
            const { acc, jid } = kept(args);
            const m = args.message as unknown as Message | undefined;
            const k = rowKey(acc, jid, m ? keyOf(m) : eventKey(args));
            if (m && this.#rows.get(k)) this.#keep(k, m);
        });
        store.backend.on('message', 'Retracted', (args) => {
            const { acc, jid } = kept(args);
            const k = rowKey(acc, jid, eventKey(args));
            const m = this.#rows.get(k);
            if (m) this.#keep(k, { ...m, retracted: true, content: undefined });
        });
        for (const name of ['Removed', 'Expired', 'Confirmed']) {
            store.backend.on('message', name, (args) => {
                const { acc, jid } = kept(args);
                if (name === 'Confirmed' && Number(args.newtimestamp) === Number(args.timestamp)) return;
                const row = rowKey(acc, jid, eventKey(args, name === 'Expired' ? 'message_id' : 'id'));
                // An expiry may name its row by its stanza id alone: the chat's rows are read again.
                this.#forget((k) => k === row || (name === 'Expired' && k.startsWith(accChatKey(acc, jid) + '\n')));
            });
        }
        store.backend.on('message', 'Cleared', (args) => {
            const { acc, jid } = kept(args);
            this.#forget((k) => k.startsWith(jid ? accChatKey(acc, jid) + '\n' : `${acc}\n`));
        });
        store.subscribe((s) => {
            const k = accChatKey(s.activeAccount, s.openChat);
            if (k === this.#open) return;
            this.#open = k;
            if (s.openChat && this.#lists.has(k)) this.#refresh(s.activeAccount, s.openChat);
        });
    }

    #open = '';

    /** The chat's pins in pinning order; [] until read. */
    list(acc: string, jid: string): readonly P[] {
        const k = accChatKey(acc, jid);
        const got = this.#lists.get(k);
        if (got) return got;
        if (acc && jid && !this.#reading.has(k)) {
            this.#reading.add(k);
            this.#read(acc, jid).then(
                (pins) => {
                    this.#reading.delete(k);
                    if (!this.#lists.has(k)) this.put(acc, jid, pins);
                },
                () => this.#reading.delete(k),
            );
        }
        return [];
    }

    /**
     * A pin's row as kept here: the row, `null` when the store has none,
     * `undefined` while it is being read (the read starts here, and its
     * answer tells the subscribers).
     */
    row(acc: string, jid: string, pin: PinLike): Message | null | undefined {
        const pk = pinKey(pin);
        const ts = Number(pin.timestamp) || 0;
        if (!acc || !jid || !pk || !ts) return null;
        const k = rowKey(acc, jid, pk);
        if (this.#rows.has(k)) return this.#rows.get(k);
        if (!this.#fetching.has(k)) {
            this.#fetching.add(k);
            const done = (m: Message | null) => {
                // Forgotten while out (a clearing, the pin gone): not kept.
                if (!this.#fetching.delete(k)) return;
                this.#keep(k, m);
            };
            this.store.api.messageGoto(acc, jid, ts, { limit: 1, source: 'local' }).then(
                (r) => done((r?.messages ?? []).find((m) => keyOf(m) === pk) ?? (r?.messages ?? []).find((m) => Number(m.timestamp) === ts) ?? null),
                () => done(null),
            );
        }
        return undefined;
    }

    /** A pinned row the chat has loaded, kept for when its window lets it go; tells nobody. */
    remember(acc: string, jid: string, m: Message): void {
        if (!acc || !jid || !keyOf(m)) return;
        const k = rowKey(acc, jid, keyOf(m));
        this.#fetching.delete(k);
        this.#rows.set(k, m);
    }

    #keep(k: string, m: Message | null): void {
        this.#rows.set(k, m);
        this.changed();
    }

    /** Drop the kept rows (and reads out) whose key `drop` picks. */
    #forget(drop: (k: string) => boolean): void {
        let any = false;
        for (const k of [...this.#rows.keys()]) if (drop(k)) any = this.#rows.delete(k) || any;
        for (const k of [...this.#fetching]) if (drop(k)) this.#fetching.delete(k);
        if (any) this.changed();
    }

    isPinned(acc: string, jid: string, k: MsgKey): boolean {
        return has(this.list(acc, jid), k);
    }

    /** Read the chat's list again, keeping the one held until the answer; one read at a time. */
    #refresh(acc: string, jid: string): void {
        const k = accChatKey(acc, jid);
        if (this.#refreshing.has(k)) {
            this.#refreshing.set(k, true);
            return;
        }
        this.#refreshing.set(k, false);
        const done = () => {
            const again = this.#refreshing.get(k);
            this.#refreshing.delete(k);
            if (again) this.#refresh(acc, jid);
        };
        this.#read(acc, jid).then(
            (pins) => {
                this.put(acc, jid, pins);
                done();
            },
            done,
        );
    }

    /** Take a chat's list as tacky answered or told it. */
    protected put(acc: string, jid: string, raw: unknown): void {
        const list = Array.isArray(raw) ? (raw as P[]).map((p) => ({ ...p, timestamp: Number(p.timestamp) || 0, at: Number(p.at) || 0 })) : [];
        const k = accChatKey(acc, jid);
        // A read again that found what is held already: nothing to draw.
        if (same(this.#lists.get(k), list)) return;
        this.#lists.set(k, list);
        // Rows no longer pinned are no longer wanted.
        const kept = new Set(list.map((p) => rowKey(acc, jid, pinKey(p))));
        for (const r of [...this.#rows.keys(), ...this.#fetching]) {
            if (r.startsWith(k + '\n') && !kept.has(r)) {
                this.#rows.delete(r);
                this.#fetching.delete(r);
            }
        }
        this.changed();
    }
}

/** The account's own pins (see the head of this file). */
export class Pins extends PinLists<PinnedMessage> {
    constructor(store: Store) {
        super(store, 'PinnedMessages', (acc, jid) => store.api.chatPinnedMessages(acc, jid));
    }

    async pin(acc: string, jid: string, k: MsgKey): Promise<void> {
        this.put(acc, jid, await this.store.api.chatPinMessage(acc, jid, k));
    }

    async unpin(acc: string, jid: string, k: MsgKey): Promise<void> {
        this.put(acc, jid, await this.store.api.chatUnpinMessage(acc, jid, k));
    }
}

function same(a: readonly PinLike[] | undefined, b: readonly PinLike[]): boolean {
    return (
        !!a &&
        a.length === b.length &&
        a.every((p, i) => {
            const q = b[i]!;
            return p.id === q.id && p.timestamp === q.timestamp && (p.message_id ?? '') === (q.message_id ?? '') && p.at === q.at && p.by === q.by && !!p.own === !!q.own;
        })
    );
}

/**
 * The key of the row a pin names on this device (`message_id`, else its
 * stamp as a key); '' while the message is not stored here.
 */
export function pinKey(p: PinLike): MsgKey {
    return keyOf({ id: p.message_id, timestamp: Number(p.timestamp) || 0 });
}

function has(list: readonly PinLike[], k: MsgKey): boolean {
    return !!k && list.some((p) => pinKey(p) === k);
}

function rowKey(acc: string, jid: string, k: MsgKey): string {
    return `${acc}\n${jid}\n${k}`;
}

export function pins(store: Store): Pins {
    return store.feature('pins', (s) => new Pins(s));
}
