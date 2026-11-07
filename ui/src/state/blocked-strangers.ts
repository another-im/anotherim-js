import type { Store } from './store.js';
import { bareJid } from '../views/jid.js';

/** A stranger whose one-to-one messages tacky dropped, coalesced. */
export interface BlockedSender {
    /** Their bare JID. */
    jid: string;
    /** When the first and the latest of their dropped messages came, in ms. */
    first: number;
    last: number;
    /** How many were dropped since the notice was last dismissed. */
    count: number;
}

/**
 * The strangers who wrote while "Messages from strangers" is off: tacky
 * drops their one-to-one messages unread and tells `message <Blocked>` with
 * reason `stranger`. Each sender is one quiet notice over the conversation
 * list, beside the room invitations, with Add contact (the add-contact
 * sheet, prefilled) and Dismiss (gone until they write again).
 *
 * Kept per account and in memory only, from the app's start: nothing is
 * stored, and a block for any other reason is not shown. Adding the sender
 * to the roster some other way settles their notice too.
 */
export class BlockedStrangers {
    #store: Store;
    #rows = new Map<string, BlockedSender[]>();
    #listeners = new Set<() => void>();

    constructor(store: Store, now: () => number = Date.now) {
        this.#store = store;
        store.backend.on('message', 'Blocked', (args) => {
            if (String(args.reason ?? '') !== 'stranger') return;
            const acc = String(args.acc ?? '');
            const jid = bareJid(String(args.from ?? ''));
            if (!acc || !jid) return;
            this.#add(acc, jid, now());
        });
        store.backend.on('roster', 'Changed', (args) => {
            if (String(args.action ?? '') === 'remove') return;
            this.dismiss(String(args.acc ?? ''), bareJid(String(args.jid ?? '')));
        });
    }

    rows(acc: string): BlockedSender[] {
        return this.#rows.get(acc) ?? [];
    }

    subscribe(fn: () => void): () => void {
        this.#listeners.add(fn);
        return () => this.#listeners.delete(fn);
    }

    /** The add-contact sheet, prefilled with the sender's address. */
    addContact(acc: string, jid: string): void {
        this.#store.ui.open('add-contact', { acc, text: jid });
    }

    /** Drop the sender's notice until they write again. */
    dismiss(acc: string, jid: string): void {
        const rows = this.rows(acc);
        if (rows.some((r) => r.jid === jid)) this.#set(acc, rows.filter((r) => r.jid !== jid));
    }

    #add(acc: string, jid: string, at: number): void {
        const rows = this.rows(acc);
        const i = rows.findIndex((r) => r.jid === jid);
        const row = i >= 0 ? { ...rows[i]!, last: at, count: rows[i]!.count + 1 } : { jid, first: at, last: at, count: 1 };
        this.#set(acc, i >= 0 ? rows.with(i, row) : [...rows, row]);
    }

    #set(acc: string, rows: BlockedSender[]): void {
        this.#rows.set(acc, rows);
        for (const fn of [...this.#listeners]) fn();
    }
}

export function blockedStrangers(store: Store): BlockedStrangers {
    return store.feature('blocked-strangers', (s) => new BlockedStrangers(s));
}
