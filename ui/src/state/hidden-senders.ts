import type { Message, Occupant } from '../protocol/model.js';
import { keyOf as msgKeyOf } from '../protocol/message-key.js';
import { bareJid } from '../views/jid.js';
import { nickOf } from '../views/tint.js';
import { mentionSource } from './mentions.js';
import { Observable } from './observable.js';
import type { Store } from './store.js';
import { syncStore, type SyncStore } from './sync.js';

/**
 * "Hide messages from …" in a room: a local ignore, nothing sent to the
 * room. A hidden person's messages, the old and the new, are drawn folded
 * as a retracted one is ("Hidden message"); the bubble's menu has Show
 * (that one message, until the chat is left) and Stop hiding; a message
 * shown has Hide, which folds it again.
 *
 * Kept in the account's sync store (`sync.ts`, libtacky's sync/0), so
 * every device of the account hides the same people; one key per person
 * and room, so two devices hiding different people keep both:
 *
 * - `hide/<room>/occ:<occupant id>` -- by the XEP-0421 occupant id the
 *   room vouches for, which a nick change does not move;
 * - `hide/<room>/jid:<bare JID>` -- by the real JID, where the room shows
 *   it: beside the occupant id, which a server may change for everybody
 *   (ejabberd 26.12), and added to an entry of the id alone while the person
 *   is in the room (`learn`);
 * - `hide/<room>/nick:<nick>` -- by the nick, with neither known.
 *
 * The value is `{"nick", "at"}`: their nick when hidden, and when (ms); a
 * `jid:` key's also `"occ"`, the occupant id it stands beside.
 */
export const HIDE_PREFIX = 'hide/';

/** Who wrote a room message, as far as it is known. */
export interface Sender {
    occupantId?: string;
    jid?: string;
    nick?: string;
}

/** The store keys that could name `who` in `room` (all three kinds, those known). */
export function hideKeys(room: string, who: Sender): string[] {
    const base = roomPrefix(room);
    const out: string[] = [];
    if (who.occupantId) out.push(`${base}occ:${who.occupantId}`);
    if (who.jid) out.push(`${base}jid:${bareJid(who.jid).toLowerCase()}`);
    if (who.nick) out.push(`${base}nick:${who.nick}`);
    return out;
}

/**
 * The sender of a room message: its occupant id and nick, and the real JID
 * where the room's people (`here`) show it behind that occupant id (else
 * that nick). Our own messages and the room's notices name nobody.
 */
export function senderOf(m: Pick<Message, 'is_outgoing' | 'occupant_id' | 'from_jid' | 'nick'>, here?: readonly Occupant[]): Sender | null {
    if (m.is_outgoing) return null;
    const nick = nickOf(m.from_jid ?? '') || m.nick || '';
    const occupantId = m.occupant_id ?? '';
    if (!nick && !occupantId) return null;
    const o = here?.length ? (occupantId ? here.find((x) => x.occupant_id === occupantId) : here.find((x) => x.nick === nick)) : undefined;
    const jid = o?.jid ? bareJid(o.jid) : '';
    return { ...(occupantId ? { occupantId } : {}), ...(jid ? { jid } : {}), ...(nick ? { nick } : {}) };
}

/**
 * Whether `who` is on a room's hidden list, given its keys (`keys`): by the
 * occupant id, by the real JID, or by the nick -- the nick only for a
 * message with no occupant id, so whoever takes a hidden nick later in a
 * room that vouches for ids is not hidden by it.
 */
export function hiddenIn(keys: ReadonlySet<string>, room: string, who: Sender | null): boolean {
    if (!who || !keys.size) return false;
    const [occ, jid, nick] = [
        who.occupantId ? hideKeys(room, { occupantId: who.occupantId })[0] : '',
        who.jid ? hideKeys(room, { jid: who.jid })[0] : '',
        who.nick && !who.occupantId ? hideKeys(room, { nick: who.nick })[0] : '',
    ];
    return (!!occ && keys.has(occ)) || (!!jid && keys.has(jid)) || (!!nick && keys.has(nick));
}

interface Value {
    nick?: string;
    at?: number;
    occ?: string;
}

export class HiddenSenders extends Observable {
    #store: Store;
    /** Messages shown by Show: `acc \n room \n message key`, until the chat is left. */
    #shown = new Set<string>();
    /** The chat open when last looked (`acc \n jid`): leaving it folds what Show unfolded. */
    #open: string;

    constructor(store: Store) {
        super();
        this.#store = store;
        syncStore(store).on(HIDE_PREFIX, () => this.changed());
        this.#open = openOf(store);
        store.subscribe(() => {
            const open = openOf(store);
            if (open === this.#open) return;
            this.#open = open;
            if (!this.#shown.size) return;
            this.#shown.clear();
            this.changed();
        });
    }

    /** The account's keys for `room` as known now; empty before the store is read (which this starts). */
    keys(acc: string, room: string): ReadonlySet<string> {
        if (!acc || !room) return NONE;
        const sync = syncStore(this.#store);
        // The read tells the keys it finds (`sync.on` above), and the views draw again.
        if (!sync.loaded(acc)) {
            void sync.load(acc);
            return NONE;
        }
        const list = sync.entries(acc, roomPrefix(room));
        return list.length ? new Set(list.map(([k]) => k)) : NONE;
    }

    /** Whether `who` is hidden in `room`. */
    hides(acc: string, room: string, who: Sender | null): boolean {
        return hiddenIn(this.keys(acc, room), room, who);
    }

    /** Whether a message is drawn folded: its sender hidden, and Show not pressed on it. */
    veils(acc: string, room: string, m: Message, here?: readonly Occupant[]): boolean {
        const keys = this.keys(acc, room);
        if (!keys.size || m.is_outgoing || m.retracted) return false;
        return hiddenIn(keys, room, senderOf(m, here)) && !this.shown(acc, room, m);
    }

    /** Whether Show was pressed on a message this run. */
    shown(acc: string, room: string, m: Message): boolean {
        return this.#shown.size > 0 && this.#shown.has(shownKey(acc, room, m));
    }

    /** Show one hidden message (Show on its menu); the sender stays hidden. */
    show(acc: string, room: string, m: Message): void {
        this.#shown.add(shownKey(acc, room, m));
        this.changed();
    }

    /** Fold a message Show unfolded again (Hide on its menu). */
    unshow(acc: string, room: string, m: Message): void {
        if (this.#shown.delete(shownKey(acc, room, m))) this.changed();
    }

    /** Hide `who`'s messages in `room`: by the occupant id and the real JID, those known, else the nick. */
    async hide(acc: string, room: string, who: Sender, nick = who.nick ?? ''): Promise<void> {
        const sync = syncStore(this.#store);
        if (!sync.loaded(acc)) await sync.load(acc);
        const at = Date.now();
        const { occupantId, jid } = who;
        const put = async (keys: string[], v: Value) => {
            if (keys[0] && !sync.get(acc, keys[0])) await sync.set(acc, keys[0], v);
        };
        if (!occupantId && !jid) return put(hideKeys(room, { nick: who.nick }), { nick, at });
        await Promise.all([put(hideKeys(room, { occupantId }), { nick, at }), put(hideKeys(room, { jid }), { nick, at, ...(occupantId ? { occ: occupantId } : {}) })]);
    }

    /** The real JID kept beside an occupant id hidden alone, for those of `room`'s people (`here`) the room shows both of. */
    learn(acc: string, room: string, here: readonly Occupant[]): void {
        const keys = this.keys(acc, room);
        if (!keys.size) return;
        const sync = syncStore(this.#store);
        for (const { occupant_id: occupantId, jid, nick } of here) {
            if (!occupantId || !jid) continue;
            const [occ] = hideKeys(room, { occupantId });
            const [byJid] = hideKeys(room, { jid });
            if (!keys.has(occ!) || keys.has(byJid!)) continue;
            const was = sync.json<Value>(acc, occ!);
            sync.put(acc, byJid!, { nick: was?.nick ?? nick, at: was?.at ?? Date.now(), occ: occupantId } satisfies Value);
        }
    }

    /** Stop hiding `who` in `room`: every key that names them goes, one of the pair with the other. */
    async unhide(acc: string, room: string, who: Sender): Promise<void> {
        const sync = syncStore(this.#store);
        if (!sync.loaded(acc)) await sync.load(acc);
        const gone = new Set(hideKeys(room, who));
        const byJid = hideKeys(room, { jid: who.jid })[0];
        for (const [k] of sync.entries(acc, `${roomPrefix(room)}jid:`)) {
            const occ = sync.json<Value>(acc, k)?.occ;
            if (k === byJid && occ) gone.add(hideKeys(room, { occupantId: occ })[0]!);
            else if (occ && occ === who.occupantId) gone.add(k);
        }
        await Promise.all([...gone].filter((k) => sync.get(acc, k)).map((k) => sync.set(acc, k, null)));
    }
}

const NONE: ReadonlySet<string> = new Set();

/** Where a room's keys start: `hide/<room's bare JID, lowercase>/`. */
function roomPrefix(room: string): string {
    return `${HIDE_PREFIX}${bareJid(room).toLowerCase()}/`;
}

function openOf(store: Store): string {
    const { activeAccount, openChat } = store.state;
    return `${activeAccount}\n${openChat}`;
}

function shownKey(acc: string, room: string, m: Message): string {
    return `${acc}\n${bareJid(room).toLowerCase()}\n${msgKeyOf(m)}`;
}

export function hiddenSenders(store: Store): HiddenSenders {
    return store.feature('hidden-senders', (s) => new HiddenSenders(s));
}

/** Whether anybody is hidden in `room`, as far as the sync store is read. */
export function hidesSomebody(store: Store, acc: string, room: string): boolean {
    return !!store.peekFeature?.<SyncStore>('sync')?.entries(acc, roomPrefix(room)).length;
}

/**
 * Whether a message into a room (a notice's row, a live one) is from
 * someone hidden there: such a one rings no notice and no sound. A room's
 * private message (`chat` a full JID) is not. `live`: a notice's sender
 * known by nick alone, taken as whoever holds that nick now.
 */
export function fromHidden(
    store: Store,
    acc: string,
    chat: string,
    m: Pick<Message, 'is_outgoing' | 'occupant_id' | 'from_jid' | 'nick'> & { live?: boolean },
): boolean {
    if (!acc || !chat || chat.replace(/\?join$/, '').includes('/')) return false;
    // The sync store opens with the store: none, or nobody hidden in this room, and nothing is.
    if (!hidesSomebody(store, acc, chat)) return false;
    const hidden = hiddenSenders(store);
    const here = mentionSource(store, acc, { jid: chat, groupchat: true })?.here?.() ?? [];
    hidden.learn(acc, chat, here);
    // A notice with no row to hand names its sender by nick alone: whoever holds that nick now, by their occupant id.
    const now = m.live && !m.occupant_id && m.nick ? here.find((o) => o.nick === m.nick)?.occupant_id : '';
    return hidden.hides(acc, chat, senderOf(now ? { ...m, occupant_id: now } : m, here));
}
