import type { VcardCard } from '../protocol/generated/api.js';
import type { Store } from './store.js';

/** One person asking to be a contact. */
export interface SubscriptionRequest {
    jid: string;
    /** The XEP-0172 nick the request carried. */
    nick: string;
    /** The status line the request carried: what they said when asking. */
    status: string;
    /** Their public vCard's name once it is in, else the nick. */
    name: string;
}

/**
 * The people asking to be contacts: `SubscriptionRequests.cpp`.
 *
 * A stranger may send one thing, a presence subscription request, and it
 * arrives as `roster <Subscribe>`. Nothing is re-read on reconnect -- the
 * server repeats the open ones on every login -- so this only listens. Each
 * new asker's vCard is fetched, because it is readable by anyone and lets the
 * card say who is asking, in their own published words, before anything is
 * granted.
 *
 * Kept per account, so switching accounts on the rail shows that account's
 * requests without waiting for a login that would repeat them.
 */
export class SubscriptionRequests {
    #store: Store;
    #rows = new Map<string, SubscriptionRequest[]>();
    #listeners = new Set<() => void>();

    constructor(store: Store) {
        this.#store = store;
        store.backend.on('roster', 'Subscribe', (args) => {
            const acc = String(args.acc ?? '');
            const jid = String(args.jid ?? '');
            const type = String(args.type ?? '');
            if (!acc || !jid) return;
            if (type === 'subscribe') {
                // One tacky answered itself (an invitation's token) is not a question.
                if (args.preauth === true || args.preauth === 1 || args.preauth === '1') return;
                this.#add(acc, jid, String(args.nick ?? ''), String(args.status ?? ''));
            } else if (type === 'unsubscribe' || type === 'unsubscribed') {
                // They withdrew it, or another client of ours refused it.
                this.#remove(acc, jid);
            }
        });
    }

    rows(acc: string): SubscriptionRequest[] {
        return this.#rows.get(acc) ?? [];
    }

    subscribe(fn: () => void): () => void {
        this.#listeners.add(fn);
        return () => this.#listeners.delete(fn);
    }

    /** Mutual: we let them see us, and ask to see them. */
    accept(acc: string, jid: string, name = ''): void {
        if (!jid) return;
        this.#store.backend.notify('roster', 'approve', { acc, jid });
        this.#store.backend.notify('roster', 'add', name ? { acc, jid, name } : { acc, jid });
        this.#remove(acc, jid);
    }

    /** One way: we let them see us, and ask nothing back (the contact sheet's "Share my status"). */
    share(acc: string, jid: string): void {
        if (!jid) return;
        this.#store.backend.notify('roster', 'approve', { acc, jid });
        this.#remove(acc, jid);
    }

    /** Whether `jid` is asking to see `acc`'s status, unanswered. */
    pending(acc: string, jid: string): boolean {
        return this.rows(acc).some((r) => r.jid === jid);
    }

    decline(acc: string, jid: string): void {
        if (!jid) return;
        this.#store.backend.notify('roster', 'deny', { acc, jid });
        this.#remove(acc, jid);
    }

    #add(acc: string, jid: string, nick: string, status: string): void {
        const rows = this.rows(acc);
        const at = rows.findIndex((r) => r.jid === jid);
        if (at >= 0) {
            // Asked again: the newer words replace the older ones.
            const old = rows[at]!;
            this.#set(acc, rows.with(at, { ...old, nick, status, name: old.name || nick }));
            return;
        }
        this.#set(acc, [...rows, { jid, nick, status, name: nick }]);
        void this.#fetchName(acc, jid);
    }

    #remove(acc: string, jid: string): void {
        const rows = this.rows(acc);
        if (rows.some((r) => r.jid === jid)) this.#set(acc, rows.filter((r) => r.jid !== jid));
    }

    /** `fn`, else given + family, else the vCard nickname; nothing found leaves the nick. */
    async #fetchName(acc: string, jid: string): Promise<void> {
        let v: VcardCard;
        try {
            v = await this.#store.backend.request<VcardCard>('vcard', 'fetch', { acc, jid });
        } catch {
            return;
        }
        const pick = (k: 'fn' | 'given' | 'family' | 'nickname') => (typeof v?.[k] === 'string' ? (v[k] as string) : '');
        const name = pick('fn') || `${pick('given')} ${pick('family')}`.trim() || pick('nickname');
        if (!name) return;
        const rows = this.rows(acc);
        const at = rows.findIndex((r) => r.jid === jid);
        if (at >= 0) this.#set(acc, rows.with(at, { ...rows[at]!, name }));
    }

    #set(acc: string, rows: SubscriptionRequest[]): void {
        this.#rows.set(acc, rows);
        for (const fn of [...this.#listeners]) fn();
    }
}

export function subscriptionRequests(store: Store): SubscriptionRequests {
    return store.feature('subscription-requests', (s) => new SubscriptionRequests(s));
}
