import type { Store } from './store.js';

/**
 * Who wrote each message in a chat, by the name tacky resolves -- room nick,
 * else roster name, else PEP nick, else the JID: the Qt client's
 * `AuthorNames`. One `author get` per chat for the whole map, then
 * `author <Changed>` for one sender at a time.
 *
 * A session coming up rebuilds a room's occupants, so what was resolved
 * against the old one is stale and `<Changed>` will not replay it: every map
 * of that account is dropped and asked again the next time it is wanted.
 */
export class AuthorNames {
    #store: Store;
    /** "acc\nchat" -> from_jid -> name */
    #names = new Map<string, Record<string, string>>();
    #asked = new Set<string>();
    #listeners = new Set<() => void>();

    constructor(store: Store) {
        this.#store = store;
        store.backend.on('author', 'Changed', (args) => {
            const k = key(String(args.acc ?? ''), String(args.chat ?? ''));
            const from = String(args.from ?? '');
            const map = this.#names.get(k);
            if (!from || !map) return;
            this.#names.set(k, { ...map, [from]: String(args.name ?? '') });
            this.#changed();
        });
        store.onConnected((acc) => {
            let dropped = false;
            for (const k of [...this.#asked]) {
                if (!k.startsWith(`${acc}\n`)) continue;
                this.#asked.delete(k);
                this.#names.delete(k);
                dropped = true;
            }
            if (dropped) this.#changed();
        });
    }

    subscribe(fn: () => void): () => void {
        this.#listeners.add(fn);
        return () => this.#listeners.delete(fn);
    }

    /** The chat's map, asked for on first use; empty until it lands. */
    names(acc: string, chat: string): Record<string, string> {
        if (!acc || !chat) return {};
        const k = key(acc, chat);
        if (!this.#asked.has(k)) {
            this.#asked.add(k);
            this.#store.api.authorGet(acc, chat).then(
                (map) => {
                    if (!this.#asked.has(k)) return;
                    this.#names.set(k, { ...(map ?? {}), ...(this.#names.get(k) ?? {}) });
                    this.#changed();
                },
                // Left as it was: the next connected edge asks again.
                () => undefined,
            );
        }
        return this.#names.get(k) ?? {};
    }

    /** The name behind a `from_jid`, the JID standing in until one is known. */
    name(acc: string, chat: string, from: string): string {
        if (!from) return '';
        return this.names(acc, chat)[from] || from;
    }

    #changed(): void {
        for (const fn of [...this.#listeners]) fn();
    }
}

function key(acc: string, chat: string): string {
    return `${acc}\n${chat}`;
}

/** The store's one `AuthorNames`. */
export function authors(store: Store): AuthorNames {
    return store.feature('authors', (s) => new AuthorNames(s));
}
