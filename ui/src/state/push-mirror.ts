import type { Store } from './store.js';
import { pushMute } from './mute.js';
import { chatAcc } from '../protocol/model.js';

/**
 * What the page mirrors into IndexedDB for the service worker (push.md
 * "Sender names", NOTIFY.md §2): the roster names of the account in front
 * and the chat names of every account, so a push's notice can say who wrote, and the mute list, so a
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
        const front = this.#store.state.activeAccount;
        let writes = 0;
        // Keyed `acc\njid`: the roster is the account in front's, the chat
        // rows every account's, each under its own.
        const seen = new Map<string, string>();
        if (front) for (const r of this.#store.state.roster) if (r.name) seen.set(`${front}\n${r.jid}`, r.name);
        const muted = new Map<string, string>();
        const accounts = new Set<string>(front ? [front] : []);
        for (const c of this.#store.state.chats) {
            const acc = chatAcc(c, front);
            if (!acc) continue;
            accounts.add(acc);
            const k = `${acc}\n${c.jid.replace(/\?join$/, '')}`;
            if (c.name && !seen.has(`${acc}\n${c.jid}`)) seen.set(k, c.name);
            // A room on mentions only is mirrored as muted: the worker
            // cannot tell a mention from a push, so it is shown silent, as
            // the shells show it (`pushMute`).
            const m = pushMute(c);
            if (m) muted.set(k, m.until);
        }
        for (const [k, name] of seen) {
            if (this.#names.get(k) === name) continue;
            this.#names.set(k, name);
            const [acc, jid] = k.split('\n') as [string, string];
            void this.#into.name(acc, jid, name).catch(() => undefined);
            writes++;
        }
        for (const [k, until] of muted) {
            if (this.#mutes.get(k) === until) continue;
            this.#mutes.set(k, until);
            const [acc, jid] = k.split('\n') as [string, string];
            void this.#into.mute(acc, jid, until).catch(() => undefined);
            writes++;
        }
        // Unmuted: a chat of an account the store holds rows of, no longer muted.
        for (const k of [...this.#mutes.keys()]) {
            const [acc, jid] = k.split('\n') as [string, string];
            if (!accounts.has(acc) || muted.has(k)) continue;
            this.#mutes.delete(k);
            void this.#into.unmute(acc, jid).catch(() => undefined);
            writes++;
        }
        return writes;
    }
}
