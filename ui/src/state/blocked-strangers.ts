import type { Store } from './store.js';
import { bareJid } from '../views/jid.js';
import { Observable } from './observable.js';
import { openRoom } from './bookmarks.js';
import { t } from '../i18n/index.js';
import { dropAccount, onAccountRemoved } from './per-account.js';
import { identifyAddress, isRoom } from './identify.js';
import type { AddressIdentity } from '../protocol/generated/api.js';

/** What a sender turned out to be, once asked (`roster identify`). */
export interface SenderKind {
    /** A room or channel (MUC or MUX): what it dropped was its invitation, and it is joined, not added. */
    room: boolean;
    /** The name its disco#info gave ('' for none). */
    name: string;
}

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
 *
 * Bounded: the senders are chosen by whoever writes,
 * and a spam wave from throwaway accounts is one new JID per stanza. Each is
 * kept by JID, so a stanza costs the same however many wrote before, and at
 * most MAX_BLOCKED_SENDERS per account: past that, the sender who wrote
 * least recently is dismissed as Dismiss would -- their messages were never
 * kept, and a word from them again brings the notice back.
 */
export class BlockedStrangers extends Observable {
    #store: Store;
    /** acc -> bare JID -> sender, in the order they first wrote. */
    #senders = new Map<string, Map<string, BlockedSender>>();
    /** acc -> `rows` as last handed out, made again only after a change. */
    #rows = new Map<string, BlockedSender[]>();
    /** acc -> bare JID -> what the sender is, or null while it is asked. */
    #kinds = new Map<string, Map<string, SenderKind | null>>();

    constructor(store: Store, now: () => number = Date.now) {
        super();
        this.#store = store;
        onAccountRemoved(store.backend, (acc) => {
            if (dropAccount(acc, this.#senders, this.#rows, this.#kinds)) this.changed();
        });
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
        let rows = this.#rows.get(acc);
        if (!rows) {
            rows = [...(this.#senders.get(acc)?.values() ?? [])];
            this.#rows.set(acc, rows);
        }
        return rows;
    }

    /**
     * What the sender is: a room or channel (a mediated invitation from a
     * room we do not know, naming no contact, is dropped by the same rule
     * as a stranger's message, told as the room's <Blocked>) or someone to
     * add. Asked once per sender, the first time a notice is drawn, never
     * when the message comes (a spam wave asks nothing): undefined until the
     * answer, which tells the subscribers.
     */
    kind(acc: string, jid: string): SenderKind | undefined {
        let kinds = this.#kinds.get(acc);
        if (!kinds) this.#kinds.set(acc, (kinds = new Map()));
        if (kinds.has(jid)) return kinds.get(jid) ?? undefined;
        kinds.set(jid, null);
        void identifyAddress(this.#store, acc, jid).then((id: AddressIdentity) => {
            const now = this.#kinds.get(acc);
            if (!now?.has(jid)) return;
            now.set(jid, { room: isRoom(id), name: id.name ?? '' });
            this.#changed(acc);
        });
        return undefined;
    }

    /**
     * The notice's button: a room is joined (and its notice goes), anyone
     * else goes to the add-contact sheet, prefilled with their address. A
     * press before the answer came asks first, with the wait in a toast.
     */
    async addContact(acc: string, jid: string): Promise<void> {
        let k = this.#kinds.get(acc)?.get(jid) ?? undefined;
        if (!k) {
            const id = await this.#store.ui.toastWhile(t('Checking…'), identifyAddress(this.#store, acc, jid));
            k = { room: isRoom(id), name: id.name ?? '' };
            const kinds = this.#kinds.get(acc);
            if (kinds?.has(jid)) kinds.set(jid, k);
        }
        if (k.room) {
            this.dismiss(acc, jid);
            await openRoom(this.#store, acc, jid);
            return;
        }
        this.#store.ui.open('add-contact', { acc, text: jid });
    }

    /** Drop the sender's notice until they write again. */
    dismiss(acc: string, jid: string): void {
        this.#kinds.get(acc)?.delete(jid);
        if (this.#senders.get(acc)?.delete(jid)) this.#changed(acc);
    }

    #add(acc: string, jid: string, at: number): void {
        let senders = this.#senders.get(acc);
        if (!senders) this.#senders.set(acc, (senders = new Map()));
        const old = senders.get(jid);
        senders.set(jid, old ? { ...old, last: at, count: old.count + 1 } : { jid, first: at, last: at, count: 1 });
        if (senders.size > MAX_BLOCKED_SENDERS) {
            // One over: the sender quiet the longest goes, never the one just in.
            let quiet: BlockedSender | undefined;
            for (const r of senders.values()) if (r.jid !== jid && (!quiet || r.last < quiet.last)) quiet = r;
            if (quiet) senders.delete(quiet.jid);
        }
        this.#changed(acc);
    }

    #changed(acc: string): void {
        this.#rows.delete(acc);
        this.changed();
    }
}

/** The most strangers' notices kept per account. */
export const MAX_BLOCKED_SENDERS = 50;

export function blockedStrangers(store: Store): BlockedStrangers {
    return store.feature('blocked-strangers', (s) => new BlockedStrangers(s));
}
