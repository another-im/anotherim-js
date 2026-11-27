import type { Store } from './store.js';
import type { SenderRef } from '../protocol/api.js';
import type { TrustedSender } from '../protocol/generated/api.js';
import { bareJid } from '../views/jid.js';
import { trace } from '../trace.js';
import { Observable } from './observable.js';
import { dropAccount, onAccountRemoved } from './per-account.js';

/**
 * The senders the user trusts for auto-download, per account (libtacky
 * 1.3.0-beta6, `file trust_sender`; the user, 2026-11-22: "we should have
 * an option to whitelist a sender (basically we can virtually add them to
 * contacts)"). Their files and stickers come by themselves as a mutual
 * contact's do, under the same "Auto-download from mutual contacts" switch:
 * "treat as a contact for auto-download", so with the switch off nothing
 * comes, theirs neither. The list is libtacky's, synced to the account's
 * other devices on a sealed private node; here it is read once per account
 * and kept in step by `file <TrustedSenders>`.
 *
 * An entry is a bare JID wherever the JID is known (a stranger in a
 * one-to-one chat, a room's occupant whose real JID the room shows), else a
 * room's occupant by the occupant id that room vouches for -- trusted in
 * that room alone. An occupant of a room that shows neither cannot be
 * trusted (`canTrust`).
 */
export class TrustedSenders extends Observable {
    #store: Store;
    /** acc -> the list, once read. */
    #lists = new Map<string, TrustedSender[]>();
    /** acc -> the read in flight. */
    #reading = new Map<string, Promise<TrustedSender[]>>();

    constructor(store: Store) {
        super();
        this.#store = store;
        onAccountRemoved(store.backend, (acc) => {
            if (dropAccount(acc, this.#lists, this.#reading)) this.changed();
        });
        store.backend.on('file', 'TrustedSenders', (args) => {
            const acc = String(args.acc ?? '');
            if (!acc || !Array.isArray(args.senders)) return;
            this.#set(acc, (args.senders as Partial<TrustedSender>[]).map(normal));
        });
        // A list that could not be read before (the account not up yet) is
        // asked for again once it is.
        store.backend.on('conn', 'State', (args) => {
            const acc = String(args.acc ?? '');
            if (String(args.state ?? '') === 'connected' && acc && !this.#lists.has(acc) && this.watched) void this.read(acc);
        });
    }

    /** The account's list as known now; [] before it was read (which this starts). */
    list(acc: string): TrustedSender[] {
        const l = this.#lists.get(acc);
        if (l) return l;
        if (acc) void this.read(acc);
        return [];
    }

    /** Whether the account's list has been read. */
    known(acc: string): boolean {
        return this.#lists.has(acc);
    }

    /** The account's list, read from the backend when it is not known yet. */
    read(acc: string): Promise<TrustedSender[]> {
        const l = this.#lists.get(acc);
        if (l) return Promise.resolve(l);
        let p = this.#reading.get(acc);
        if (!p) {
            p = this.#store.api
                .fileTrustedSenders(acc)
                .then((list) => {
                    this.#set(acc, list);
                    return list;
                })
                .catch((err: unknown) => {
                    trace('media', 'trusted senders: not read', { error: err });
                    return [] as TrustedSender[];
                })
                .finally(() => this.#reading.delete(acc));
            this.#reading.set(acc, p);
        }
        return p;
    }

    /**
     * Whether `who` is trusted on the account's list as it is known: the
     * bare JID listed, or the room's occupant id listed for that room.
     */
    trusts(acc: string, who: SenderRef): boolean {
        return this.list(acc).some((e) => matches(e, who));
    }

    /** Whether a bare JID is trusted, the list read first when it is not known yet. */
    async trustsJid(acc: string, jid: string): Promise<boolean> {
        const bare = bareJid(jid).toLowerCase();
        return (await this.read(acc)).some((e) => e.jid !== '' && e.jid.toLowerCase() === bare);
    }

    /** Whether `who` names someone a trust can be kept for: a JID, or a room's occupant id. */
    canTrust(who: SenderRef): boolean {
        return !!(who.jid || (who.room && who.occupantId));
    }

    /** Trust `who`, or no longer; the list as the backend answers it. */
    async setTrusted(acc: string, who: SenderRef, on: boolean, nick = ''): Promise<void> {
        const list = on ? await this.#store.api.fileTrustSender(acc, who, nick) : await this.#store.api.fileUntrustSender(acc, who);
        this.#set(acc, list);
    }

    #set(acc: string, list: TrustedSender[]): void {
        this.#lists.set(acc, list);
        this.changed();
    }
}

/** Whether entry `e` names `who`: by bare JID, or by room and occupant id. */
function matches(e: TrustedSender, who: SenderRef): boolean {
    if (who.jid && e.jid !== '' && e.jid.toLowerCase() === bareJid(who.jid).toLowerCase()) return true;
    return !!(who.room && who.occupantId && e.room === bareJid(who.room) && e.occupant_id === who.occupantId);
}

function normal(r: Partial<TrustedSender>): TrustedSender {
    return { jid: String(r?.jid ?? ''), room: String(r?.room ?? ''), occupant_id: String(r?.occupant_id ?? ''), nick: String(r?.nick ?? '') };
}

export function trustedSenders(store: Store): TrustedSenders {
    return store.feature('trusted-senders', (s) => new TrustedSenders(s));
}
