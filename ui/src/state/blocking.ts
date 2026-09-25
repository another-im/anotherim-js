import type { Store } from './store.js';

/**
 * XEP-0191 from the client's side (NOTIFY.md §4). tacky's `blocking` module
 * keeps the list, answers the server's pushes and says whether the server
 * has ever confirmed the feature; this holds a copy per account for the
 * menus and the row marks, refreshed from `blocking <Changed>`, and sends
 * the verbs. A server without the feature hides the whole surface.
 */

type Listener = () => void;

export class Blocking {
    #store: Store;
    #supported = new Map<string, boolean>();
    #lists = new Map<string, string[]>();
    #loading = new Set<string>();
    #loadedAt = new Map<string, number>();
    #listeners = new Set<Listener>();

    constructor(store: Store) {
        this.#store = store;
        const onChanged = (args: Record<string, unknown>) => {
            const acc = typeof args.acc === 'string' ? args.acc : '';
            if (!acc) return;
            this.#supported.set(acc, true);
            this.#lists.set(acc, jids(args.list));
            this.#emit();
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

    subscribe(fn: Listener): () => void {
        this.#listeners.add(fn);
        return () => this.#listeners.delete(fn);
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
        } catch {
            if (!this.#supported.has(acc)) this.#supported.set(acc, false);
        } finally {
            this.#loading.delete(acc);
            this.#loadedAt.set(acc, Date.now());
        }
        this.#emit();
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

    /** Optimistic: the row reads blocked at once; tacky's `<Changed>` confirms or reverts. */
    block(acc: string, jid: string): void {
        const bare = jid.split('/')[0]!;
        if (!this.isBlocked(acc, bare)) this.#lists.set(acc, [...this.list(acc), bare]);
        this.#store.api.block(acc, [bare]);
        this.#emit();
    }

    unblock(acc: string, jid: string): void {
        const bare = jid.split('/')[0]!;
        this.#lists.set(
            acc,
            this.list(acc).filter((j) => j !== bare),
        );
        this.#store.api.unblock(acc, [bare]);
        this.#emit();
    }

    #emit(): void {
        for (const fn of [...this.#listeners]) fn();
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
