import type { JsonValue } from '../protocol/frames.js';
import type { Store } from './store.js';
import { showText, type Show } from './peer-presence.js';
import { joinStatus, tackyEmoji } from './one-status.js';
import { accountsState } from './accounts.js';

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
    /** Our vCard's NICKNAME alone, '' until known or when it has none. */
    vcardNick?: string;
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
        // A session that came up is asked again (Store.onConnected's rule):
        // a first read that found no client, or the client before a tier
        // switch, left the header on a plain "Online" that libtacky, which
        // emits `<Own>` only when the presence is set, would never correct.
        store.onConnected((acc) => {
            if (this.#asked.has(acc)) void this.#readPresence(acc);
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

    /** What is known for an account, without asking (the header asked already). */
    known(acc: string): OwnIdentity {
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
     * Set our presence and our one status (the Set status sheet): shown at
     * once, and the backend's `<Own>` confirms or corrects it. The status
     * -- an emoji, a text, or both -- goes out as the account's one status
     * (libtacky's `status set`: our XEP-0107 mood, <undefined/> with the
     * line "EMOJI TEXT"), not as this device's own <status/>: a mood is one
     * per account and reaches a contact's client whichever of our devices
     * set it, while a presence status is per device, and a contact looking
     * at four of our devices saw whichever status arrived last (the user,
     * 2026-10-13: "if contact uses 4 clients then statuses randomly
     * disappear as clients override each other"). Tacky mirrors it into
     * every device's <status/> for the clients that read only presence
     * (Gajim, Conversations, Monal, Movim, converse.js), and our other
     * devices learn it from the PEP notification; `<Own>` says so. Neither
     * emoji nor text takes a status standing back. A server that will not take
     * the mood (no PEP) gets the line the old way, as this device's
     * explicit status. A refusal puts the previous presence back, so the
     * header does not claim what the sheet's error says was not set
     * (review 2026-09-28, M3) -- unless an `<Own>` moved it meanwhile,
     * which is the backend's word and stands.
     */
    async set(acc: string, show: Show, text: string, emoji = ''): Promise<void> {
        const e = emoji.trim();
        const tx = text.trim();
        // Nothing to take back when no status stands: no empty <mood/> goes out.
        const had = this.of(acc).status !== '';
        await this.#shown(acc, { show, status: joinStatus(e, tx) }, () => this.#publish(acc, show, e, tx, had));
    }

    /** The show alone (the tray's Status menu): the status text stays as it is, on this device and the others. */
    async setShow(acc: string, show: Show): Promise<void> {
        await this.#shown(acc, { show }, () => this.#store.api.presenceShow(acc, show));
    }

    /**
     * Show `next` at once, send it, and put the previous presence back when
     * the send fails. An account Disconnect took offline is connected first
     * (accounts.ts `reconnect`): setting a status ends its offline spell. A
     * disabled one is not: Enable is Settings'.
     */
    async #shown(acc: string, next: Partial<Pick<OwnIdentity, 'show' | 'status'>>, send: () => Promise<unknown>): Promise<void> {
        const accounts = accountsState(this.#store);
        if (accounts.disconnected(acc)) await accounts.reconnect(acc);
        const before = this.of(acc);
        const shown = { ...before, ...next };
        this.#set(acc, shown);
        try {
            await send();
        } catch (err) {
            const now = this.#byAcc.get(acc);
            if (now && now.show === shown.show && now.status === shown.status) {
                this.#set(acc, { ...now, show: before.show, status: before.status });
            }
            throw err;
        }
    }

    /** The one status first (our mood), then the show with the status following it. */
    async #publish(acc: string, show: Show, emoji: string, text: string, had: boolean): Promise<void> {
        const api = this.#store.api;
        try {
            // A keycap libtacky will not take as -emoji goes in the text: the same line.
            if (emoji && !tackyEmoji(emoji)) await api.statusSet(acc, '', joinStatus(emoji, text));
            else if (emoji || text) await api.statusSet(acc, emoji, text);
            else if (had) await api.statusClear(acc);
        } catch {
            // The server took no mood (no PEP, or it refused): the line is
            // this device's own status, as it was before 0.5.2.
            await api.presenceSet(acc, show, joinStatus(emoji, text));
            return;
        }
        await api.presenceSet(acc, show);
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
            this.#set(acc, { ...this.of(acc), vcardName: v.fn || v.nickname || '', vcardNick: v.nickname || '' });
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

/**
 * Our nick for a contact request (`roster add` `nick`): XEP-0172 §4.1 has a
 * subscription request carry the preferred nickname, which the other side
 * cannot read from our PEP before it approves (the protocol audit PA2 M8:
 * Conversations, Gajim, Dino and Monal showed a bare address on the card).
 * The nick, else the vCard's NICKNAME, as libtacky's own default has it
 * (roster.tcl), else the vCard's full name; nothing while none is known
 * (RV18 L5: the full name came before the NICKNAME).
 */
export function requestNick(store: Store, acc: string): { nick: string } | Record<string, never> {
    const me = ownPresence(store).known(acc);
    const nick = (me.nick || me.vcardNick || me.vcardName).trim();
    return nick ? { nick } : {};
}
