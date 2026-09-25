import type { Store } from './store.js';
import { isMuted } from './mute.js';

/**
 * What the page mirrors into IndexedDB for the service worker (push.md
 * "Sender names", NOTIFY.md §2): the roster and chat names of the active
 * account, so a push's notice can say who wrote, and the mute list, so a
 * muted chat's push stays quiet. Written on every store change, only the
 * rows that changed; the worker reads them with no session of its own.
 */
export interface MirrorStore {
    name(acc: string, jid: string, name: string): Promise<unknown>;
    unname(acc: string, jid: string): Promise<unknown>;
    mute(acc: string, jid: string, until: string): Promise<unknown>;
    unmute(acc: string, jid: string): Promise<unknown>;
}

export class PushMirror {
    #store: Store;
    #into: MirrorStore;
    #names = new Map<string, string>();
    #mutes = new Map<string, string>();

    constructor(store: Store, into: MirrorStore) {
        this.#store = store;
        this.#into = into;
        store.subscribe(() => this.sync());
        this.sync();
    }

    /** Write what changed since the last pass; returns the number of writes. */
    sync(): number {
        const acc = this.#store.state.activeAccount;
        if (!acc) return 0;
        let writes = 0;
        const seen = new Map<string, string>();
        for (const r of this.#store.state.roster) if (r.name) seen.set(r.jid, r.name);
        for (const c of this.#store.state.chats) if (c.name && !seen.has(c.jid)) seen.set(c.jid.replace(/\?join$/, ''), c.name);
        for (const [jid, name] of seen) {
            const k = `${acc}\n${jid}`;
            if (this.#names.get(k) === name) continue;
            this.#names.set(k, name);
            void this.#into.name(acc, jid, name).catch(() => undefined);
            writes++;
        }
        const muted = new Map<string, string>();
        for (const c of this.#store.state.chats) if (isMuted(c)) muted.set(c.jid.replace(/\?join$/, ''), c.muted_until || 'never');
        for (const [jid, until] of muted) {
            const k = `${acc}\n${jid}`;
            if (this.#mutes.get(k) === until) continue;
            this.#mutes.set(k, until);
            void this.#into.mute(acc, jid, until).catch(() => undefined);
            writes++;
        }
        for (const k of [...this.#mutes.keys()]) {
            const [a, jid] = k.split('\n') as [string, string];
            if (a !== acc || muted.has(jid)) continue;
            this.#mutes.delete(k);
            void this.#into.unmute(acc, jid).catch(() => undefined);
            writes++;
        }
        return writes;
    }
}
