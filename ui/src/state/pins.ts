import type { Store } from './store.js';
import type { PinnedMessage } from '../protocol/generated/api.js';
import { Observable } from './observable.js';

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
 */
export class Pins extends Observable {
    #store: Store;
    #lists = new Map<string, PinnedMessage[]>();
    #reading = new Set<string>();
    /** Chats being read again, and whether another read is wanted after the one out. */
    #refreshing = new Map<string, boolean>();

    constructor(store: Store) {
        super();
        this.#store = store;
        store.backend.on('chats', 'PinnedMessages', (args) => {
            const acc = String(args.acc ?? '');
            const jid = String(args.jid ?? '');
            if (!acc || !jid) return;
            this.#set(acc, jid, args.pins);
        });
        store.onConnected((acc) => {
            for (const k of [...this.#lists.keys()]) if (k.startsWith(`${acc}\n`)) this.#lists.delete(k);
            this.changed();
        });
        const on = (name: string, stale: (list: PinnedMessage[], args: Record<string, unknown>) => boolean) =>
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
        // A row that moved: a pin at its old stamp names it at the new one.
        on('Confirmed', (list, a) => Number(a.newtimestamp) !== Number(a.timestamp) && has(list, Number(a.timestamp)));
        on('Removed', (list, a) => has(list, Number(a.timestamp)));
        // The message an unresolved pin names arriving (a pin from another
        // device, or one left by a cleared history): only that one, by its
        // ids, or every message of the chat would read the list again.
        on('New', (list, a) => {
            const m = (a.message ?? {}) as Record<string, unknown>;
            const ids = [m.server_id, m.own_id, m.origin_id].filter((x): x is string => typeof x === 'string' && x !== '');
            return ids.length > 0 && list.some((p) => !p.timestamp && ids.includes(p.id));
        });
        store.subscribe((s) => {
            const k = key(s.activeAccount, s.openChat);
            if (k === this.#open) return;
            this.#open = k;
            if (s.openChat && this.#lists.has(k)) this.#refresh(s.activeAccount, s.openChat);
        });
    }

    #open = '';

    /** The chat's pins in pinning order; [] until read. */
    list(acc: string, jid: string): readonly PinnedMessage[] {
        const k = key(acc, jid);
        const got = this.#lists.get(k);
        if (got) return got;
        if (acc && jid && !this.#reading.has(k)) {
            this.#reading.add(k);
            this.#store.api.chatPinnedMessages(acc, jid).then(
                (pins) => {
                    this.#reading.delete(k);
                    if (!this.#lists.has(k)) this.#set(acc, jid, pins);
                },
                () => this.#reading.delete(k),
            );
        }
        return [];
    }

    isPinned(acc: string, jid: string, ts: number): boolean {
        return !!ts && this.list(acc, jid).some((p) => Number(p.timestamp) === ts);
    }

    async pin(acc: string, jid: string, ts: number): Promise<void> {
        this.#set(acc, jid, await this.#store.api.chatPinMessage(acc, jid, ts));
    }

    async unpin(acc: string, jid: string, ts: number): Promise<void> {
        this.#set(acc, jid, await this.#store.api.chatUnpinMessage(acc, jid, ts));
    }

    /** Read the chat's list again, keeping the one held until the answer; one read at a time. */
    #refresh(acc: string, jid: string): void {
        const k = key(acc, jid);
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
        this.#store.api.chatPinnedMessages(acc, jid).then(
            (pins) => {
                this.#set(acc, jid, pins);
                done();
            },
            done,
        );
    }

    #set(acc: string, jid: string, raw: unknown): void {
        const list = Array.isArray(raw) ? (raw as PinnedMessage[]).map((p) => ({ ...p, timestamp: Number(p.timestamp) || 0, at: Number(p.at) || 0 })) : [];
        const k = key(acc, jid);
        // A read again that found what is held already: nothing to draw.
        if (same(this.#lists.get(k), list)) return;
        this.#lists.set(k, list);
        this.changed();
    }
}

function same(a: readonly PinnedMessage[] | undefined, b: readonly PinnedMessage[]): boolean {
    return !!a && a.length === b.length && a.every((p, i) => p.id === b[i]!.id && p.timestamp === b[i]!.timestamp && p.at === b[i]!.at);
}

function has(list: readonly PinnedMessage[], ts: number): boolean {
    return !!ts && list.some((p) => p.timestamp === ts);
}

function key(acc: string, jid: string): string {
    return `${acc}\n${jid}`;
}

export function pins(store: Store): Pins {
    return store.feature('pins', (s) => new Pins(s));
}
