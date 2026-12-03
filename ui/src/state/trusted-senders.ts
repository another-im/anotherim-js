import type { Store } from './store.js';
import { onStoreOpen } from './store.js';
import type { SenderRef } from '../protocol/api.js';
import type { TrustedSender } from '../protocol/generated/api.js';
import { sameChat } from '../protocol/model.js';
import { bareJid } from '../views/jid.js';
import { trace } from '../trace.js';
import { Observable } from './observable.js';
import { syncStore, type SyncValue } from './sync.js';

/**
 * "Always download from": the people whose files the user wants to come by
 * themselves as a mutual contact's do, per account. The list names people,
 * never servers, and works on its own: with "Auto-download from contacts"
 * off their files still come (`attachments.ts`), under the same size cap
 * and mobile-data rule.
 *
 * Kept in the account's sync store (`sync.ts`, libtacky's sync/0: sealed to
 * the account's own devices, merged per key, last writer wins), one key per
 * person, so two devices adding different people keep both and a removal
 * (the store's delete) reaches every device:
 *
 * - `autodl/<bare JID>` -- a person by their real JID, wherever it is known
 *   (a one-to-one chat, a room that shows it);
 * - `autodl/<room bare JID>/<occupant id>` -- a room's occupant whose JID
 *   the room hides, by the XEP-0421 occupant id that room vouches for:
 *   trusted in that room alone, under any nick. Never by nick.
 *
 * The value is `{"nick", "at"}`: the name they had when trusted, for the
 * list to show, and when (ms), for its order.
 *
 * libtacky's own list (`file trust_sender`, 1.3.0-beta6 on) is what builds
 * before kept: moved here at each `sync <Synced>`, then emptied there,
 * so its gate no longer admits anyone this list does not show.
 */
export const TRUST_PREFIX = 'autodl/';

interface Value {
    nick?: string;
    at?: number;
}

export class TrustedSenders extends Observable {
    #store: Store;
    /** Accounts whose libtacky list is being moved now. */
    #moving = new Set<string>();

    constructor(store: Store) {
        super();
        this.#store = store;
        const sync = syncStore(store);
        sync.on(TRUST_PREFIX, () => this.changed());
        // The store in step with the server: libtacky's old list, if any, moves in.
        store.backend.on('sync', 'Synced', (args) => {
            const acc = String(args.acc ?? '');
            if (acc) void sync.load(acc).then(() => this.#move(acc));
        });
    }

    /** The account's list as known now, in the order trusted; [] before the store is read (which this starts). */
    list(acc: string): TrustedSender[] {
        if (!acc) return [];
        const sync = syncStore(this.#store);
        if (!sync.loaded(acc)) void sync.load(acc);
        return sync
            .entries(acc, TRUST_PREFIX)
            .map(([k, v]) => entryOf(k, v))
            .filter((e): e is TrustedSender & { at: number } => e !== null)
            .sort((a, b) => a.at - b.at)
            .map(({ at: _at, ...e }) => e);
    }

    /** Whether the account's list has been read. */
    known(acc: string): boolean {
        return syncStore(this.#store).loaded(acc);
    }

    /** The account's list, the store read first when it is not yet. */
    async read(acc: string): Promise<TrustedSender[]> {
        await syncStore(this.#store).load(acc);
        return this.list(acc);
    }

    /**
     * Whether `who` is on the account's list as it is known: the bare JID
     * listed, or the room's occupant id listed for that room.
     */
    trusts(acc: string, who: SenderRef): boolean {
        const sync = syncStore(this.#store);
        if (who.jid && sync.get(acc, keyOf({ jid: who.jid }))) return true;
        return !!(who.room && who.occupantId && sync.get(acc, keyOf({ room: who.room, occupantId: who.occupantId })));
    }

    /** Whether anyone is on the account's list as it is known: none, and no file needs asking about. */
    any(acc: string): boolean {
        return syncStore(this.#store).entries(acc, TRUST_PREFIX).length > 0;
    }

    /** Whether a bare JID is trusted, the store read first when it is not yet. */
    async trustsJid(acc: string, jid: string): Promise<boolean> {
        await syncStore(this.#store).load(acc);
        return this.trusts(acc, { jid });
    }

    /** Whether `who` names someone a trust can be kept for: a JID, or a room's occupant id. */
    canTrust(who: SenderRef): boolean {
        return !!(who.jid || (who.room && who.occupantId));
    }

    /**
     * Trust `who`, or no longer. Kept by the real JID where it is known,
     * else by the room's occupant id; a removal takes both keys, so an
     * occupant trusted by id before the room showed their JID goes too.
     */
    async setTrusted(acc: string, who: SenderRef, on: boolean, nick = ''): Promise<void> {
        const sync = syncStore(this.#store);
        if (!sync.loaded(acc)) await sync.load(acc);
        const byJid = who.jid ? keyOf({ jid: who.jid }) : '';
        const byOcc = who.room && who.occupantId ? keyOf({ room: who.room, occupantId: who.occupantId }) : '';
        if (on) {
            const key = byJid || byOcc;
            if (!key) throw new Error('nobody to trust');
            if (sync.get(acc, key)) return;
            await sync.set(acc, key, { nick, at: Date.now() } satisfies Value);
            return;
        }
        await Promise.all([byJid, byOcc].filter((k) => k && sync.get(acc, k)).map((k) => sync.set(acc, k, null)));
    }

    /** libtacky's list of before, moved into the store; a backend without it has nothing to move. */
    #move(acc: string): void {
        if (this.#moving.has(acc)) return;
        this.#moving.add(acc);
        const api = this.#store.api;
        void api
            .fileTrustedSenders(acc)
            .then(async (old) => {
                if (!Array.isArray(old) || !old.length) return;
                trace('media', 'trusted senders: moving libtacky list to the sync store', { count: old.length });
                const sync = syncStore(this.#store);
                for (const e of old) {
                    const who: SenderRef = e.jid ? { jid: e.jid } : { room: e.room, occupantId: e.occupant_id };
                    if (!this.canTrust(who)) continue;
                    const key = keyOf(who);
                    if (!sync.get(acc, key)) await sync.set(acc, key, { nick: e.nick ?? '', at: Date.now() } satisfies Value);
                    await api.fileUntrustSender(acc, who);
                }
            })
            .catch((err: unknown) => trace('media', 'trusted senders: libtacky list not moved', { error: err }))
            .finally(() => this.#moving.delete(acc));
    }
}

/** The store key for `who`: by bare JID, else by room and occupant id. */
export function keyOf(who: SenderRef): string {
    if (who.jid) return TRUST_PREFIX + bareJid(who.jid).toLowerCase();
    return `${TRUST_PREFIX}${bareJid(who.room ?? '').toLowerCase()}/${who.occupantId ?? ''}`;
}

function entryOf(key: string, v: SyncValue): (TrustedSender & { at: number }) | null {
    const rest = key.slice(TRUST_PREFIX.length);
    if (!rest) return null;
    let val: Value = {};
    try {
        const parsed: unknown = JSON.parse(v.value);
        if (parsed && typeof parsed === 'object') val = parsed as Value;
    } catch {
        // A value this build cannot read still names the person.
    }
    const nick = typeof val.nick === 'string' ? val.nick : '';
    const at = typeof val.at === 'number' ? val.at : 0;
    const slash = rest.indexOf('/');
    if (slash < 0) return { jid: rest, room: '', occupant_id: '', nick, at };
    const room = rest.slice(0, slash);
    const occupant = rest.slice(slash + 1);
    return room && occupant ? { jid: '', room, occupant_id: occupant, nick, at } : null;
}

export function trustedSenders(store: Store): TrustedSenders {
    return store.feature('trusted-senders', (s) => new TrustedSenders(s));
}

/**
 * Someone trusted, here or on another device: the open chat's pictures
 * from them that waited for a tap come now (`Store.rejudgeAttachments`).
 */
onStoreOpen((store) => {
    store.useTrustTest((from, occupantId) => isTrusted(store, from, occupantId));
    syncStore(store).on(TRUST_PREFIX, (_acc, _key, value) => {
        if (value) store.rejudgeAttachments();
    });
});

/**
 * Whether `from` (as a message names its sender) is on the active
 * account's list: in a one-to-one chat by the bare JID; in a room by the
 * message's occupant id trusted in that room, or by the real JID the room
 * shows now behind that occupant id (else the nick). Never by the nick itself.
 */
export function isTrusted(store: Store, from: string, occupantId = ''): boolean | Promise<boolean> {
    const acc = store.state.activeAccount;
    if (!acc || !from) return false;
    const trust = trustedSenders(store);
    if (!trust.known(acc)) return trust.read(acc).then(() => trust.known(acc) && isTrusted(store, from, occupantId));
    if (!trust.any(acc)) return false;
    const slash = from.indexOf('/');
    const bare = slash < 0 ? from : from.slice(0, slash);
    const nick = slash < 0 ? '' : from.slice(slash + 1);
    const room = store.state.chats.some((c) => sameChat(c, acc, bare) && c.groupchat);
    if (!room) return trust.trusts(acc, { jid: bare });
    if (occupantId && trust.trusts(acc, { room: bare, occupantId })) return true;
    if (!nick && !occupantId) return false;
    return store.api
        .mucOccupants(acc, bare)
        .then((occupants) => {
            // By the message's occupant id where it has one: whoever holds the nick now may be someone else.
            const o = occupantId ? occupants.find((x) => x.occupant_id === occupantId) : occupants.find((x) => x.nick === nick);
            const real = o?.jid ? o.jid.split('/')[0]! : '';
            return !!real && trust.trusts(acc, { jid: real });
        })
        .catch(() => false);
}
