import type { JsonValue } from '../protocol/frames.js';
import type { Store } from './store.js';
import { showText, type Show } from './peer-presence.js';

/**
 * Who we are on an account, for the chat list's header (ChatListHeader.qml's
 * `AccountWatch`): our nickname, and our own presence -- the show and the
 * status text `presence own` reports, kept fresh from `presence <Own>`.
 *
 * The header's second line is the status text while connected, else the
 * show in words ("Online" for a plain available), and the caller draws the
 * connection's words instead while the link is down (accounts.ts).
 */

export interface OwnIdentity {
    /** The nickname (XEP-0172), '' until known or when none is set. */
    nick: string;
    /** Our vCard's full name or nickname, '' until known or when none is published. */
    vcardName: string;
    show: Show;
    status: string;
}

const NONE: OwnIdentity = { nick: '', vcardName: '', show: 'available', status: '' };

type Listener = () => void;

function asShow(v: unknown): Show {
    const s = String(v ?? '');
    return s === 'chat' || s === 'away' || s === 'xa' || s === 'dnd' ? s : 'available';
}

export class OwnPresence {
    #store: Store;
    #byAcc = new Map<string, OwnIdentity>();
    #asked = new Set<string>();
    #listeners = new Set<Listener>();

    constructor(store: Store) {
        this.#store = store;
        store.backend.on('presence', 'Own', (args) => {
            const acc = String(args.acc ?? '');
            if (!acc) return;
            this.#set(acc, { ...this.of(acc), show: asShow(args.show), status: String(args.status ?? '') });
        });
        store.backend.on('nick', 'Changed', (args) => {
            // Our own nick moved (AccountSettings saved one): ask again.
            const acc = String(args.acc ?? '');
            if (acc && String(args.jid ?? acc) === acc) void this.#readNick(acc);
        });
        store.backend.on('vcard', 'Update', (args) => {
            // Our own vCard was republished (the profile screen's name, a
            // photo): the name is read again where the nick does not stand
            // in for it. Tacky emits the event bare on some paths, so one
            // without an account refreshes every account asked so far.
            const acc = String(args.acc ?? '');
            for (const a of acc ? [acc] : this.#asked) {
                if (!this.of(a).nick) void this.#readVcard(a);
            }
        });
    }

    subscribe(fn: Listener): () => void {
        this.#listeners.add(fn);
        return () => this.#listeners.delete(fn);
    }

    /** What is known for an account; asks on the first call. */
    of(acc: string): OwnIdentity {
        if (acc && !this.#asked.has(acc)) {
            this.#asked.add(acc);
            void this.#readNick(acc);
            void this.#readPresence(acc);
        }
        return this.#byAcc.get(acc) ?? NONE;
    }

    /** The header's second line while connected: the status, else the show in words. */
    line(acc: string): string {
        const me = this.of(acc);
        return me.status || showText(me.show);
    }

    /**
     * The header's first line, as ChatListHeader.qml picks it: the nick,
     * else the vCard's name, else '' and the caller shows the JID.
     */
    name(acc: string): string {
        const me = this.of(acc);
        return me.nick || me.vcardName;
    }

    /**
     * Set our presence (PresencePopover.qml's Set): shown at once, and the
     * backend's `<Own>` confirms or corrects it. A refusal puts the previous
     * presence back, so the header does not claim what the sheet's error
     * says was not set (review 2026-09-28, M3) -- unless an `<Own>` moved
     * it meanwhile, which is the backend's word and stands.
     */
    async set(acc: string, show: Show, status: string): Promise<void> {
        const text = status.trim();
        const before = this.of(acc);
        const shown = { ...before, show, status: text };
        this.#set(acc, shown);
        try {
            await this.#store.api.presenceSet(acc, show, text);
        } catch (err) {
            const now = this.#byAcc.get(acc);
            if (now && now.show === shown.show && now.status === shown.status) {
                this.#set(acc, { ...now, show: before.show, status: before.status });
            }
            throw err;
        }
    }

    async #readNick(acc: string): Promise<void> {
        try {
            const nick = await this.#store.api.nickGet(acc, acc);
            this.#set(acc, { ...this.of(acc), nick: String(nick ?? '') });
        } catch {
            // No nick module, or not connected yet: the JID stands.
        }
        if (!this.of(acc).nick) await this.#readVcard(acc);
    }

    async #readVcard(acc: string): Promise<void> {
        try {
            const v = await this.#store.api.vcardFetch(acc, acc);
            this.#set(acc, { ...this.of(acc), vcardName: v.fn || v.nickname || '' });
        } catch {
            // No vCard published, or the module missing: the JID stands.
        }
    }

    async #readPresence(acc: string): Promise<void> {
        try {
            const own = await this.#store.backend.request<Record<string, JsonValue>>('presence', 'own', { acc });
            if (own) this.#set(acc, { ...this.of(acc), show: asShow(own.show), status: String(own.status ?? '') });
        } catch {
            // An older backend without `presence own`: a plain "Online".
        }
    }

    #set(acc: string, next: OwnIdentity): void {
        this.#byAcc.set(acc, next);
        for (const fn of this.#listeners) fn();
    }
}

export function ownPresence(store: Store): OwnPresence {
    return store.feature('own-presence', (s) => new OwnPresence(s));
}
