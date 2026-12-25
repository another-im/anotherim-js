import type { Store } from './store.js';
import { pushMute } from './mute.js';
import { chatAcc, roomOf } from '../protocol/model.js';
import { plainName, titleWithAddress } from './stranger-name.js';
import { Coalesced, steadySchedule } from './batch.js';

/**
 * What the page mirrors into IndexedDB for the service worker (push.md
 * "Sender names", NOTIFY.md §2): the roster names of the account in front
 * and the chat names of every account, so a push's notice can say who wrote, and the mute list, so a
 * muted chat's push stays quiet -- with whether mentions get through, so a
 * push the summary flags a mention rings in a room on mentions only. Written after store changes, only the
 * rows that changed, once per batch of changes (state/batch.ts); the worker reads them with no session of its own.
 */
export interface MirrorStore {
    name(acc: string, jid: string, name: string): Promise<unknown>;
    unname(acc: string, jid: string): Promise<unknown>;
    /** `mentions`: a mention still gets through (`pushMute`). */
    mute(acc: string, jid: string, until: string, mentions: boolean): Promise<unknown>;
    unmute(acc: string, jid: string): Promise<unknown>;
    /** Every row of an account that was removed. */
    forget(acc: string): Promise<unknown>;
}

export class PushMirror {
    #store: Store;
    #into: MirrorStore;
    #names = new Map<string, string>();
    /** The names that came from a roster: kept while their account is not in front. */
    #rosterNames = new Set<string>();
    /** `acc\njid` -> `until\nmentions` as last written. */
    #mutes = new Map<string, string>();
    /** The accounts the store listed last, once it had listed them. */
    #held: Set<string> | null = null;

    constructor(store: Store, into: MirrorStore) {
        this.#store = store;
        this.#into = into;
        // Once per batch of store changes, not once per change: each pass
        // walks the whole roster and chat list, and a catch-up changes the
        // store hundreds of times (every live row of the open chat is a
        // change) while the names and mutes it reads rarely move.
        const soon = new Coalesced(() => this.sync(), steadySchedule());
        store.subscribe(() => soon.request());
        this.sync();
    }

    /** Write what changed since the last pass; returns the number of writes. */
    sync(): number {
        const { activeAccount: front, accounts: list, accountsKnown } = this.#store.state;
        let writes = 0;
        // An account gone from the store's list was removed: its rows go too.
        if (accountsKnown) {
            const held = new Set(list);
            for (const acc of this.#held ?? []) if (!held.has(acc)) writes += this.#forget(acc);
            this.#held = held;
        }
        const gone = (acc: string) => this.#held !== null && !this.#held.has(acc);
        // Keyed `acc\njid`: the roster is the account in front's, the chat
        // rows every account's, each under its own.
        const seen = new Map<string, string>();
        const fromRoster = new Set<string>();
        if (front && !gone(front)) {
            for (const r of this.#store.state.roster) {
                if (!r.name) continue;
                seen.set(`${front}\n${r.jid}`, r.name);
                fromRoster.add(`${front}\n${r.jid}`);
            }
        }
        const muted = new Map<string, { until: string; mentions: boolean }>();
        const accounts = new Set<string>(front ? [front] : []);
        for (const c of this.#store.state.chats) {
            const acc = chatAcc(c, front);
            if (!acc || gone(acc)) continue;
            accounts.add(acc);
            const k = `${acc}\n${roomOf(c.jid)}`;
            // A stranger's chosen name goes with their address beside it (state/stranger-name.ts).
            if (c.name && !seen.has(k)) seen.set(k, plainName(this.#store, acc, c, titleWithAddress));
            // A room on mentions only is mirrored as muted with mentions
            // getting through: the worker shows a push silent unless its
            // summary flags it a mention, as the shells do (`pushMute`).
            const m = pushMute(c);
            if (m) muted.set(k, m);
        }
        for (const [k, name] of seen) {
            if (fromRoster.has(k)) this.#rosterNames.add(k);
            else this.#rosterNames.delete(k);
            if (this.#names.get(k) === name) continue;
            this.#names.set(k, name);
            const [acc, jid] = k.split('\n') as [string, string];
            void this.#into.name(acc, jid, name).catch(() => undefined);
            writes++;
        }
        // Unnamed: a name its account no longer gives -- the front's roster
        // and chats both known here, another account's chats alone.
        for (const k of [...this.#names.keys()]) {
            const [acc, jid] = k.split('\n') as [string, string];
            if (!accounts.has(acc) || seen.has(k) || (acc !== front && this.#rosterNames.has(k))) continue;
            this.#names.delete(k);
            this.#rosterNames.delete(k);
            void this.#into.unname(acc, jid).catch(() => undefined);
            writes++;
        }
        for (const [k, { until, mentions }] of muted) {
            const was = `${until}\n${mentions ? 1 : 0}`;
            if (this.#mutes.get(k) === was) continue;
            this.#mutes.set(k, was);
            const [acc, jid] = k.split('\n') as [string, string];
            void this.#into.mute(acc, jid, until, mentions).catch(() => undefined);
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

    #forget(acc: string): number {
        const mine = (k: string) => k.startsWith(`${acc}\n`);
        for (const k of [...this.#names.keys()]) if (mine(k)) this.#names.delete(k);
        for (const k of [...this.#rosterNames]) if (mine(k)) this.#rosterNames.delete(k);
        for (const k of [...this.#mutes.keys()]) if (mine(k)) this.#mutes.delete(k);
        void this.#into.forget(acc).catch(() => undefined);
        return 1;
    }
}
