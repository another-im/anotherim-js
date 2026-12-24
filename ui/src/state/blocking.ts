import type { Store } from './store.js';
import { Observable, errorText } from './observable.js';

/**
 * XEP-0191 from the client's side (NOTIFY.md §4). tacky's `blocking` module
 * keeps the list, answers the server's pushes and says whether the server
 * has ever confirmed the feature; this holds a copy per account for the
 * menus and the row marks, refreshed from `blocking <Changed>`, and sends
 * the verbs. A server without the feature hides the whole surface.
 */

/** XEP-0377 Spam Reporting, as the server announces it in disco#info. */
export const REPORTING = 'urn:xmpp:reporting:1';

/** At most this many of a stranger's messages go with a report, the most recent. */
export const REPORT_IDS = 10;

export class Blocking extends Observable {
    #store: Store;
    #supported = new Map<string, boolean>();
    /** Whether the account's server announced XEP-0377; only a yes is kept, a no is asked again. */
    #reporting = new Map<string, boolean>();
    #lists = new Map<string, string[]>();
    #loading = new Set<string>();
    #loadedAt = new Map<string, number>();

    constructor(store: Store) {
        super();
        this.#store = store;
        const onChanged = (args: Record<string, unknown>) => {
            const acc = typeof args.acc === 'string' ? args.acc : '';
            if (!acc) return;
            this.#supported.set(acc, true);
            this.#lists.set(acc, jids(args.list));
            this.changed();
        };
        for (const name of ['Changed', '<Changed>']) store.backend.on('blocking', name, onChanged);
    }

    /**
     * Load the account's list once (the chat list asks when it draws, the
     * details and the Privacy sheet when they open); a menu only reads what
     * is there, so building one sends nothing.
     */
    ensure(acc: string): void {
        if (acc && !this.#supported.has(acc) && !this.#loading.has(acc)) void this.refresh(acc);
    }

    /** Ask tacky again; a menu or a sheet opening calls it, at most once a while. */
    async refresh(acc: string, minAgeMs = 0): Promise<void> {
        if (!acc || this.#loading.has(acc)) return;
        if (minAgeMs && Date.now() - (this.#loadedAt.get(acc) ?? 0) < minAgeMs) return;
        this.#loading.add(acc);
        try {
            const supported = await this.#store.api.blockingSupported(acc);
            this.#supported.set(acc, supported);
            if (supported) this.#lists.set(acc, jids(await this.#store.api.blockingList(acc)));
            if (supported) void this.canReport(acc);
        } catch {
            if (!this.#supported.has(acc)) this.#supported.set(acc, false);
        } finally {
            this.#loading.delete(acc);
            this.#loadedAt.set(acc, Date.now());
        }
        this.changed();
    }

    supported(acc: string): boolean {
        return this.#supported.get(acc) === true;
    }

    list(acc: string): string[] {
        return this.#lists.get(acc) ?? [];
    }

    isBlocked(acc: string, jid: string): boolean {
        const bare = jid.split('/')[0]!;
        return this.list(acc).includes(bare);
    }

    /** Optimistic: the row reads blocked at once; tacky's `<Changed>` confirms it, a refusal puts it back and says so. */
    block(acc: string, jid: string): void {
        const bare = jid.split('/')[0]!;
        const was = this.isBlocked(acc, bare);
        this.#mark(acc, bare, true);
        this.#store.api.block(acc, [bare]).catch((err: unknown) => this.#refused(acc, bare, was, err));
    }

    #mark(acc: string, bare: string, blocked: boolean): void {
        const others = this.list(acc).filter((j) => j !== bare);
        this.#lists.set(acc, blocked ? [...others, bare] : others);
        this.changed();
    }

    #refused(acc: string, bare: string, was: boolean, err: unknown): void {
        this.#mark(acc, bare, was);
        this.#store.ui.toast(errorText(err), 4000);
    }

    unblock(acc: string, jid: string): void {
        const bare = jid.split('/')[0]!;
        this.#mark(acc, bare, false);
        this.#store.api.unblock(acc, [bare]).catch((err: unknown) => this.#refused(acc, bare, true, err));
    }

    /**
     * Whether the server takes spam reports (XEP-0377: urn:xmpp:reporting:1
     * among its disco#info features, `caps server_features`), for Block…'s
     * box. libtacky would block without the report on a server that does
     * not, so the box is not offered there. A yes is kept; a no or no answer
     * is asked again next time (the features come after sign-in).
     */
    async canReport(acc: string): Promise<boolean> {
        if (!this.supported(acc)) return false;
        if (this.#reporting.get(acc)) return true;
        try {
            const f = await this.#store.backend.request<unknown>('caps', 'server_features', { acc });
            const yes = Array.isArray(f) ? f.includes(REPORTING) : typeof f === 'string' && f.split(/\s+/).includes(REPORTING);
            if (yes) this.#reporting.set(acc, true);
            return yes;
        } catch {
            return false;
        }
    }

    /**
     * Block a JID and report it to the server as spam (XEP-0377: the report
     * rides in the XEP-0191 block item; libtacky's `blocking report` with
     * reason spam, and a copy to a gateway's domain for a gateway user),
     * with the server ids of the messages it is about, nothing else: no
     * words and no permission to pass it on. The row reads blocked at once;
     * a refusal puts it back and throws.
     */
    async reportSpam(acc: string, jid: string, ids: string[] = []): Promise<void> {
        const bare = jid.split('/')[0]!;
        const was = this.isBlocked(acc, bare);
        if (!was) {
            this.#lists.set(acc, [...this.list(acc), bare]);
            this.changed();
        }
        try {
            await this.#store.backend.request('blocking', 'report', { acc, jid: bare, reason: 'spam', ...(ids.length ? { ids } : {}) });
        } catch (err) {
            if (!was) {
                this.#lists.set(
                    acc,
                    this.list(acc).filter((j) => j !== bare),
                );
                this.changed();
            }
            throw err;
        }
    }

}

function jids(v: unknown): string[] {
    if (Array.isArray(v)) return v.filter((j): j is string => typeof j === 'string');
    if (typeof v === 'string') return v.split(/\s+/).filter(Boolean);
    return [];
}

export function blocking(store: Store): Blocking {
    return store.feature('blocking', (s) => new Blocking(s));
}
