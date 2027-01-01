import type { Store } from './store.js';
import { onStoreOpen } from './store.js';
import type { SenderRef } from '../protocol/api.js';
import type { TrustedSender } from '../protocol/generated/api.js';
import { listsRoom, roomOf, sameChat } from '../protocol/model.js';
import { bareJid } from '../views/jid.js';
import { buildProtocols } from './build-protocols.js';
import { Observable } from './observable.js';
import { onAccountRemoved } from './per-account.js';
import { syncStore, type SyncValue } from './sync.js';

/**
 * "Always download from": the people whose files the user wants to come by
 * themselves as a mutual contact's do, per account. The list names people,
 * never servers, and works on its own: with "Auto-download from contacts"
 * off their files still come (`attachments.ts`), under the same size cap
 * and mobile-data rule.
 *
 * The list is libtacky's own (`file trusted_senders`, `trust_sender`,
 * `untrust_sender`, `<TrustedSenders>`): synced in the store's verified
 * tier, one entry per person, so a device of the account the user has not
 * verified can neither add anyone nor take anyone off (issue #305). A person
 * is kept by their real JID wherever it is known; a room's occupant whose
 * JID the room hides by the XEP-0421 occupant id that room vouches for:
 * trusted in that room alone, under any nick. Never by nick.
 *
 * 0.9 and 0.10 kept the list under `shared` (`autodl/<bare JID>`,
 * `autodl/<room>/<occupant id>`: {"nick", "at"}), which any device signed in
 * with the password writes. Nothing there tells who wrote an entry (its
 * `dev` is the writer's own word), so none is obeyed or moved by itself:
 * `older` names them, for the user to allow again in Settings.
 */
export const OLD_PREFIX = 'autodl/';

/**
 * libtacky's word (`library version`'s `features`) that a channel's own posts
 * can be trusted and taken off the list again. One without it (1.5-rc9 and
 * before) refuses a room's JID for both.
 */
export const TRUST_ROOM_VOICE = 'trust_room_voice';

interface Value {
    nick?: string;
    at?: number;
}

export class TrustedSenders extends Observable {
    #store: Store;
    #lists = new Map<string, TrustedSender[]>();
    #reading = new Map<string, Promise<void>>();

    constructor(store: Store) {
        super();
        this.#store = store;
        syncStore(store).on(OLD_PREFIX, () => this.changed());
        store.backend.on('file', 'TrustedSenders', (args) => {
            const acc = String(args.acc ?? '');
            if (acc && Array.isArray(args.senders)) this.#take(acc, args.senders as unknown as TrustedSender[]);
        });
        onAccountRemoved(store.backend, (acc) => {
            this.#lists.delete(acc);
            this.changed();
        });
    }

    /** The account's list as it is now; whoever is new on it has the open chat's waiting pictures judged again. */
    #take(acc: string, list: TrustedSender[]): void {
        const was = this.#lists.get(acc);
        this.#lists.set(acc, list);
        this.changed();
        if (list.some((e) => !was?.some((w) => same(w, e)))) this.#store.rejudgeAttachments();
    }

    /** The account's list as known now, in the order trusted; [] before it is read (which this starts). */
    list(acc: string): TrustedSender[] {
        if (!acc) return [];
        if (!this.known(acc)) void this.read(acc);
        return this.#lists.get(acc) ?? [];
    }

    /** Whether the account's list has been read. */
    known(acc: string): boolean {
        return this.#lists.has(acc);
    }

    /** The account's list, read first when it is not yet; [] when it cannot be. */
    async read(acc: string): Promise<TrustedSender[]> {
        if (!this.known(acc)) {
            let out = this.#reading.get(acc);
            if (!out) {
                out = this.#store.api
                    .fileTrustedSenders(acc)
                    // An event that came meanwhile is newer than the answer.
                    .then((got) => void (this.known(acc) || this.#take(acc, got)))
                    .catch(() => undefined)
                    .finally(() => this.#reading.delete(acc));
                this.#reading.set(acc, out);
            }
            await out;
        }
        return this.#lists.get(acc) ?? [];
    }

    /**
     * Whether `who` is on the account's list as it is known: the bare JID
     * listed, or the room's occupant id listed for that room.
     */
    trusts(acc: string, who: SenderRef): boolean {
        return this.#entries(acc, who).length > 0;
    }

    /** The entries that name `who`: by JID, and by occupant id. */
    #entries(acc: string, who: SenderRef): TrustedSender[] {
        const keys = keysOf(who);
        return (this.#lists.get(acc) ?? []).filter((e) => keys.includes(keyOf(refOf(e))));
    }

    /** Whether anyone is on the account's list as it is known: none, and no file needs asking about. */
    any(acc: string): boolean {
        return !!this.#lists.get(acc)?.length;
    }

    /** Whether a bare JID is trusted, the list read first when it is not yet. */
    async trustsJid(acc: string, jid: string): Promise<boolean> {
        await this.read(acc);
        return this.trusts(acc, { jid });
    }

    /**
     * Whom a trust in `who` is kept for, or null where none can be: a JID, or
     * a room's occupant id. An occupant whose JID is a room's is that room
     * speaking: a gateway's channel, whose posts are its own (issue #350), by
     * the occupant id where the library can; no other room.
     */
    kept(acc: string, who: SenderRef): SenderRef | null {
        const byId = who.room && who.occupantId ? { room: who.room, occupantId: who.occupantId } : null;
        const voice = buildProtocols(this.#store).feature(TRUST_ROOM_VOICE);
        if (!who.jid) return byId && (voice || !this.#isChannel(acc, byId.room)) ? byId : null;
        const jid = bareJid(who.jid);
        const itself = jid.toLowerCase() === bareJid(who.room ?? '').toLowerCase();
        if (!itself && !listsRoom(this.#store.state.chats, acc, jid)) return { jid };
        return voice && this.#isChannel(acc, jid) ? byId : null;
    }

    #isChannel(acc: string, room: string): boolean {
        return this.#store.state.chats.some((c) => c.channel === true && sameChat({ acc: c.acc, jid: roomOf(c.jid) }, acc, bareJid(room)));
    }

    /**
     * Trust `who`, or no longer. Kept by the real JID where it is known,
     * else by the room's occupant id; a removal takes both entries, so an
     * occupant trusted by id before the room showed their JID goes too, and
     * an older version's entry with them.
     */
    async setTrusted(acc: string, who: SenderRef, on: boolean, nick = ''): Promise<void> {
        await this.read(acc);
        const { api } = this.#store;
        if (on) {
            const kept = this.kept(acc, who);
            if (!kept) throw new Error('nobody to trust');
            if (this.trusts(acc, who)) return;
            this.#take(acc, await api.fileTrustSender(acc, kept, nick));
            return;
        }
        for (const e of this.#entries(acc, who)) this.#take(acc, await api.fileUntrustSender(acc, refOf(e)));
        await this.dropOlder(acc, who);
    }

    /** Whom an older version trusted and this list does not, in the order trusted: shown, never obeyed. */
    older(acc: string): TrustedSender[] {
        if (!acc || !this.known(acc)) return [];
        return syncStore(this.#store)
            .entries(acc, OLD_PREFIX)
            .map(([k, v]) => entryOf(k, v))
            .filter((e): e is TrustedSender & { at: number } => e !== null && !this.trusts(acc, refOf(e)))
            .sort((a, b) => a.at - b.at)
            .map(({ at: _at, ...e }) => e);
    }

    /** Take an older version's entry for `who` away. */
    async dropOlder(acc: string, who: SenderRef): Promise<void> {
        const sync = syncStore(this.#store);
        await Promise.all(keysOf(who).filter((k) => sync.get(acc, k)).map((k) => sync.set(acc, k, null)));
    }
}

/** The person an entry names. */
export function refOf(e: TrustedSender): SenderRef {
    return e.jid ? { jid: e.jid } : { room: e.room, occupantId: e.occupant_id };
}

const same = (a: TrustedSender, b: TrustedSender) => keyOf(refOf(a)) === keyOf(refOf(b));

/** The keys that could name `who`: by JID, and by room and occupant id. */
function keysOf(who: SenderRef): string[] {
    return [who.jid ? keyOf({ jid: who.jid }) : '', who.room && who.occupantId ? keyOf({ room: who.room, occupantId: who.occupantId }) : ''].filter(Boolean);
}

/** One key per person, as 0.10 wrote them in the store: by bare JID, else by room and occupant id. */
export function keyOf(who: SenderRef): string {
    if (who.jid) return OLD_PREFIX + bareJid(who.jid).toLowerCase();
    return `${OLD_PREFIX}${bareJid(who.room ?? '').toLowerCase()}/${who.occupantId ?? ''}`;
}

/** A person an older version kept, by its key and value; null for a key that names nobody. */
function entryOf(key: string, v: SyncValue): (TrustedSender & { at: number }) | null {
    const rest = key.slice(OLD_PREFIX.length);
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

/** Made with the store, so a change made on another device is heard from the start. */
onStoreOpen((store) => {
    trustedSenders(store);
    store.useTrustTest((from, occupantId) => isTrusted(store, from, occupantId));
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
    const room = listsRoom(store.state.chats, acc, bare);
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
