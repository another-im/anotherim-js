import type { Store } from './store.js';
import type { Message } from '../protocol/model.js';
import { Observable } from './observable.js';
import { eventKey, keyOf, type MsgKey } from '../protocol/message-key.js';
import { accChatKey, dropAccount, onAccountRemoved } from './per-account.js';
import { syncStore, type SyncValue } from './sync.js';
import { isSecretChatJid } from './secret-chat.js';
import { isMainWindow } from './windows.js';
import { MIRROR, refusedForGood, Still, unpinsApart } from './workspace-pins.js';
import {
    ChatPins, idsOf, LIST_PREFIX as PREFIX, MSG_PREFIX, msgEntryKey, msgEntryValue, parseMsgEntry, storedOf,
    type MsgEntries, type MsgEntry, type MsgWrites, type StoredPin,
} from './message-pins.js';

/**
 * Pinned messages, the account's own, kept in the account's sync store
 * (state/sync.ts), an entry each (state/message-pins.ts), and so on every
 * device of the account; nothing is told to the chat. The list of before,
 * `pins/<chat>` ([{id, at, also}] in pin order, `at` in seconds), is kept
 * beside them for the versions through 0.11-rc2 and what those change in it
 * taken in (`#reconcile`). A pin names its
 * message by the ids every device finds it by (`pinIds`): the server's
 * stanza-id first, then its origin-id and our own send id (`also`); in a
 * room by the room's stanza-id alone, else our own id. Each chat's list is
 * read on first use and kept current by the store's `<Changed>`, here or
 * from another device; each pin is looked up in the local store by its ids
 * (`message goto_reply`), 0 for one not stored here.
 *
 * The stamp each pin carries is that lookup's at the time, so a list kept
 * here goes stale whenever what an id names moves without the ids changing:
 * the chat's history cleared (the pins stay, naming rows that are gone), a
 * pending send confirmed at the server's stamp, a row moved to its archived
 * stamp or expired, or the pinned message arriving after the pin (told by
 * its ids). The bar would then show "A message further up" for a row no
 * longer at that stamp, until its cross asked again. So those events, and
 * opening the chat, read the chat's list again; the old one stays meanwhile.
 *
 * The pinned rows themselves, for the bar's words, are kept here too:
 * read among the rows the chat had loaded, a pin older than that window,
 * or one the window let go after a jump to it, would say "A message
 * further up". A row not loaded is read from the store by its stamp
 * (`message goto` -source local -limit 1: the store's nearest row and nothing
 * either side, never the archive), a loaded one is remembered as drawn, and
 * each is kept per (account, chat, row key -- `pinKey`, the pin's
 * `message_id`) until its pin goes, its chat is cleared, or it is removed;
 * an edit or a retraction is written into it. `null` is a pin the store has
 * no row for, the one case for "further up".
 *
 * A secret chat's (OTR, Telegram) pins never go to the store, which every
 * device of the account reads: they are kept in this installation's own
 * settings (`SECRET_PINS`, in the encrypted store), as its drafts are. A
 * store entry of one (libtacky 1.3.0-rc7's move, or an older beta of this
 * app, put them there) is taken here once when this device has none of
 * its own, then deleted from the store.
 */

/** The installation setting holding the secret chats' pins: JSON {"acc\u001fjid": [{id, at, also}]}. */
export const SECRET_PINS = 'secret_pins';

/** What both kinds of pin carry (OwnPin, SharedPin). */
export interface PinLike {
    id: string;
    at: number;
    timestamp: number;
    message_id?: string;
    by?: string;
    own?: boolean;
}

/**
 * One kind of pin per chat, read on first use and kept current by its event
 * and by the message events that move what a pin names: the account's own
 * (`Pins`) and the shared ones (state/shared-pins.ts). `read` answers a
 * chat's list; `event` is the `chats` event that tells it whole; `chatOf`
 * maps the event's chat to the key the lists are kept under (a room's
 * shared pins are told under `room?join`).
 */
export class PinLists<P extends PinLike> extends Observable {
    protected readonly store: Store;
    #read: (acc: string, jid: string) => Promise<P[]>;
    #lists = new Map<string, P[]>();
    #reading = new Set<string>();
    /** Chats being read again, and whether another read is wanted after the one out. */
    #refreshing = new Map<string, boolean>();
    /** The pinned rows by `acc\njid\nkey`; null where the store has none. */
    #rows = new Map<string, Message | null>();
    #fetching = new Set<string>();

    constructor(store: Store, event: string, read: (acc: string, jid: string) => Promise<P[]>, chatOf: (acc: string, jid: string) => string = (_a, j) => j) {
        super();
        this.store = store;
        this.#read = read;
        // The chat open now is not one opened again.
        this.#open = store.state.openChat ? accChatKey(store.state.activeAccount, store.state.openChat) : '';
        if (event) {
            store.backend.on('chats', event, (args) => {
                const acc = String(args.acc ?? '');
                const jid = String(args.jid ?? '');
                if (!acc || !jid) return;
                this.put(acc, chatOf(acc, jid), args.pins);
            });
        }
        store.onConnected((acc) => {
            for (const k of [...this.#lists.keys()]) if (k.startsWith(`${acc}\n`)) this.#lists.delete(k);
            this.changed();
        });
        const on = (name: string, stale: (list: P[], args: Record<string, unknown>) => boolean) =>
            store.backend.on('message', name, (args) => {
                const acc = String(args.acc ?? '');
                const jid = String(args.jid ?? args.chat ?? '');
                if (!acc) return;
                for (const [k, list] of this.#lists) {
                    const [a, j] = k.split('\n') as [string, string];
                    if (a === acc && (j === jid || (!jid && name === 'Cleared')) && list.length && stale(list, args)) this.#refresh(a, j);
                }
            });
        // Everything gone, the pins naming nothing here now (jid "" for every chat).
        on('Cleared', () => true);
        on('Expired', () => true);
        // A row that moved: the pin's stamp is its old one (its id stays).
        on('Confirmed', (list, a) => Number(a.newtimestamp) !== Number(a.timestamp) && has(list, eventKey(a)));
        on('Removed', (list, a) => has(list, eventKey(a)));
        // The message an unresolved pin names arriving (a pin from another
        // device, or one left by a cleared history): only that one, by its
        // ids, or every message of the chat would read the list again.
        on('New', (list, a) => {
            const m = (a.message ?? {}) as Record<string, unknown>;
            const ids = [m.server_id, m.own_id, m.origin_id].filter((x): x is string => typeof x === 'string' && x !== '');
            return ids.length > 0 && list.some((p) => !pinKey(p) && ids.includes(p.id));
        });
        // The rows kept for the bar: an edit re-sends the row, a retraction
        // leaves its tombstone, a row gone or a chat cleared is read again.
        const kept = (args: Record<string, unknown>) => ({ acc: String(args.acc ?? ''), jid: String(args.jid ?? args.chat ?? '') });
        store.backend.on('message', 'Edited', (args) => {
            const { acc, jid } = kept(args);
            const m = args.message as unknown as Message | undefined;
            const k = rowKey(acc, jid, m ? keyOf(m) : eventKey(args));
            if (m && this.#rows.get(k)) this.#keep(k, m);
        });
        store.backend.on('message', 'Retracted', (args) => {
            const { acc, jid } = kept(args);
            const k = rowKey(acc, jid, eventKey(args));
            const m = this.#rows.get(k);
            if (m) this.#keep(k, { ...m, retracted: true, content: undefined });
        });
        for (const name of ['Removed', 'Expired', 'Confirmed']) {
            store.backend.on('message', name, (args) => {
                const { acc, jid } = kept(args);
                if (name === 'Confirmed' && Number(args.newtimestamp) === Number(args.timestamp)) return;
                const row = rowKey(acc, jid, eventKey(args, name === 'Expired' ? 'message_id' : 'id'));
                // An expiry may name its row by its stanza id alone: the chat's rows are read again.
                this.#forget((k) => k === row || (name === 'Expired' && k.startsWith(accChatKey(acc, jid) + '\n')));
            });
        }
        store.backend.on('message', 'Cleared', (args) => {
            const { acc, jid } = kept(args);
            this.#forget((k) => k.startsWith(jid ? accChatKey(acc, jid) + '\n' : `${acc}\n`));
        });
        store.subscribe((s) => {
            const k = accChatKey(s.activeAccount, s.openChat);
            if (k === this.#open) return;
            this.#open = k;
            if (s.openChat && this.#lists.has(k)) this.#refresh(s.activeAccount, s.openChat);
        });
    }

    #open = '';

    /** The chat's pins in pinning order; [] until read. */
    list(acc: string, jid: string): readonly P[] {
        const k = accChatKey(acc, jid);
        const got = this.#lists.get(k);
        if (got) return got;
        if (acc && jid && !this.#reading.has(k)) {
            this.#reading.add(k);
            this.#read(acc, jid).then(
                (pins) => {
                    this.#reading.delete(k);
                    if (!this.#lists.has(k)) this.put(acc, jid, pins);
                },
                () => this.#reading.delete(k),
            );
        }
        return [];
    }

    /**
     * A pin's row as kept here: the row, `null` when the store has none,
     * `undefined` while it is being read (the read starts here, and its
     * answer tells the subscribers).
     */
    row(acc: string, jid: string, pin: PinLike): Message | null | undefined {
        const pk = pinKey(pin);
        const ts = Number(pin.timestamp) || 0;
        if (!acc || !jid || !pk || !ts) return null;
        const k = rowKey(acc, jid, pk);
        if (this.#rows.has(k)) return this.#rows.get(k);
        if (!this.#fetching.has(k)) {
            this.#fetching.add(k);
            const done = (m: Message | null) => {
                // Forgotten while out (a clearing, the pin gone): not kept.
                if (!this.#fetching.delete(k)) return;
                this.#keep(k, m);
            };
            this.store.api.messageGoto(acc, jid, ts, { limit: 1, source: 'local' }).then(
                (r) => done((r?.messages ?? []).find((m) => keyOf(m) === pk) ?? (r?.messages ?? []).find((m) => Number(m.timestamp) === ts) ?? null),
                () => done(null),
            );
        }
        return undefined;
    }

    /** A pinned row the chat has loaded, kept for when its window lets it go; tells nobody. */
    remember(acc: string, jid: string, m: Message): void {
        if (!acc || !jid || !keyOf(m)) return;
        const k = rowKey(acc, jid, keyOf(m));
        this.#fetching.delete(k);
        this.#rows.set(k, m);
    }

    #keep(k: string, m: Message | null): void {
        this.#rows.set(k, m);
        this.changed();
    }

    /** Drop the kept rows (and reads out) whose key `drop` picks. */
    #forget(drop: (k: string) => boolean): void {
        let any = false;
        for (const k of [...this.#rows.keys()]) if (drop(k)) any = this.#rows.delete(k) || any;
        for (const k of [...this.#fetching]) if (drop(k)) this.#fetching.delete(k);
        if (any) this.changed();
    }

    isPinned(acc: string, jid: string, k: MsgKey): boolean {
        return has(this.list(acc, jid), k);
    }

    /** Read the chat's list again, keeping the one held until the answer; one read at a time. */
    protected refresh(acc: string, jid: string): void {
        this.#refresh(acc, jid);
    }

    #refresh(acc: string, jid: string): void {
        const k = accChatKey(acc, jid);
        if (this.#refreshing.has(k)) {
            this.#refreshing.set(k, true);
            return;
        }
        this.#refreshing.set(k, false);
        const done = () => {
            const again = this.#refreshing.get(k);
            this.#refreshing.delete(k);
            if (again) this.#refresh(acc, jid);
        };
        this.#read(acc, jid).then(
            (pins) => {
                this.put(acc, jid, pins);
                done();
            },
            done,
        );
    }

    /** Take a chat's list as tacky answered or told it. */
    protected put(acc: string, jid: string, raw: unknown): void {
        const list = Array.isArray(raw) ? (raw as P[]).map((p) => ({ ...p, timestamp: Number(p.timestamp) || 0, at: Number(p.at) || 0 })) : [];
        const k = accChatKey(acc, jid);
        // A read again that found what is held already: nothing to draw.
        if (same(this.#lists.get(k), list)) return;
        this.#lists.set(k, list);
        // Rows no longer pinned are no longer wanted.
        const kept = new Set(list.map((p) => rowKey(acc, jid, pinKey(p))));
        for (const r of [...this.#rows.keys(), ...this.#fetching]) {
            if (r.startsWith(k + '\n') && !kept.has(r)) {
                this.#rows.delete(r);
                this.#fetching.delete(r);
            }
        }
        this.changed();
    }
}

/** One of the account's own pins as the bar draws it: the stored pin and where its message is here. */
export interface OwnPin extends PinLike {
    /** Its other ids (a 1:1 chat's origin-id, our send id). */
    also?: string[];
}

const NONE: MsgEntries = new Map();
/** As libtacky kept them: at most this many ids beside a pin's first. */
const MAX_ALSO = 4;

/** Whether a chat key is a room's (its messages named by the room's stanza-id). */
function roomKey(jid: string): boolean {
    return jid.endsWith('?join');
}

/**
 * The ids every device of the account finds message `m` of chat `jid` by,
 * the first the pin's `id`: in a room the room's stanza-id, else our own id
 * (an origin-id is the occupant's to choose, so it never names the pin);
 * elsewhere the stanza-id, the origin-id and our own id.
 */
export function pinIds(jid: string, m: Pick<Message, 'server_id' | 'origin_id' | 'own_id'>, room = roomKey(jid)): string[] {
    const ids: string[] = [];
    const add = (v: unknown) => {
        if (typeof v === 'string' && v && !ids.includes(v)) ids.push(v);
    };
    if (room) {
        add(m.server_id);
        if (!ids.length) add(m.own_id);
        return ids;
    }
    add(m.server_id);
    add(m.origin_id);
    add(m.own_id);
    return ids;
}

/** The account's own pins (see the head of this file). */
export class Pins extends PinLists<OwnPin> {
    constructor(store: Store) {
        // The reader runs only once the list is asked for, after this is made.
        // eslint-disable-next-line prefer-const
        let self: Pins | undefined;
        super(store, '', (acc, jid) => self!.#resolve(acc, jid));
        self = this;
        this.#still = new Still(store);
        this.#calm = new Still(store, 'settle');
        const sync = syncStore(store);
        sync.on(PREFIX, (acc, key, v, remote, read, was, ts) => {
            const jid = key.slice(PREFIX.length);
            // A secret chat's entry is no list of the store's: taken here (none of its own yet) and deleted.
            if (this.#secret(acc, jid)) {
                if (v) this.#adopt(acc, jid);
                return;
            }
            if (remote) this.#touch(acc, jid);
            if (remote && !read) void this.#emptied(acc, jid, v, was, ts);
            this.#moved(acc, jid, read);
        });
        sync.on(MSG_PREFIX, (acc, key, v, remote, read, was) => {
            this.#renew(acc, key, v);
            const at = key.lastIndexOf('/');
            if (at <= MSG_PREFIX.length) return;
            const jid = key.slice(MSG_PREFIX.length, at);
            this.#touch(acc, jid);
            if (read) this.#movedSoon(acc, jid);
            else this.#moved(acc, jid, read);
            if (remote && v && was) this.#stands(acc, key, v, was);
        });
        onAccountRemoved(store.backend, (acc) => {
            this.#gone.delete(acc);
            this.#entries.delete(acc);
            dropAccount(acc, this.#refused, this.#took);
        });
        // An account in step with the server, its chats listed: every chat's list is looked at once.
        const turn = () => {
            for (const acc of store.state.accounts) if (!this.#gone.has(acc) && this.#inStep(acc)) this.#all(acc);
        };
        sync.subscribe(turn);
        store.subscribe(turn);
        turn();
    }

    /** Accounts gone through once. */
    #gone = new Set<string>();
    /** acc -> chat -> its pins' entries; an account's read again after a change. */
    #entries = new Map<string, Map<string, Map<string, MsgEntry>>>();
    /** "acc\nentry key" of pins the store did not take: for good (true: tried again next session), or tried again after a while. */
    #refused = new Map<string, boolean>();
    /** When a chat's list may be written. */
    readonly #still: Still;
    /** When an unpin may be taken from an older version's list. */
    readonly #calm: Still;

    #touch(acc: string, jid: string): void {
        this.#still.touch(accChatKey(acc, jid));
        this.#calm.touch(accChatKey(acc, jid));
    }

    /** A pin made here after the list from which another device took its unpin, which had not heard of it yet: it stands. */
    #stands(acc: string, key: string, v: SyncValue, was: SyncValue): void {
        const now = parseMsgEntry(key, v);
        const mine = parseMsgEntry(key, was);
        if (now?.entry.old === undefined || mine?.entry.at == null || mine.entry.ts <= now.entry.old) return;
        void this.#take(acc, mine.jid, new Map([[mine.id, mine.entry]]));
    }

    #inStep(acc: string): boolean {
        return syncStore(this.store).synced(acc) && this.store.state.chatsListed.includes(acc);
    }

    /** One entry as the store has it now, where the account's were read: not all of them again for each. */
    #renew(acc: string, key: string, v: SyncValue | null | undefined): void {
        const chats = this.#entries.get(acc);
        const at = key.lastIndexOf('/');
        if (!chats || at <= MSG_PREFIX.length) return;
        const jid = key.slice(MSG_PREFIX.length, at);
        // A map of its own: one handed out stays as it was.
        const chat = new Map(chats.get(jid));
        const e = v ? parseMsgEntry(key, v) : null;
        if (e) chat.set(e.id, e.entry);
        else for (const id of chat.keys()) if (msgEntryKey(jid, id) === key) chat.delete(id);
        chats.set(jid, chat);
    }

    /** Chats a whole read of the store told of, looked at once each when it is through. */
    #told = new Map<string, [acc: string, jid: string]>();

    #movedSoon(acc: string, jid: string): void {
        if (!this.#told.size)
            queueMicrotask(() => {
                const all = [...this.#told.values()];
                this.#told.clear();
                for (const [a, j] of all) this.#moved(a, j, true);
            });
        this.#told.set(accChatKey(acc, jid), [acc, jid]);
    }

    #entriesOf(acc: string, jid: string): MsgEntries {
        let chats = this.#entries.get(acc);
        if (!chats) {
            chats = new Map();
            this.#entries.set(acc, chats);
            for (const [k, v] of syncStore(this.store).entries(acc, MSG_PREFIX)) {
                const e = parseMsgEntry(k, v);
                if (!e) continue;
                const chat = chats.get(e.jid) ?? new Map<string, MsgEntry>();
                chats.set(e.jid, chat.set(e.id, e.entry));
            }
        }
        const chat = chats.get(jid);
        if (!chat) return NONE;
        // Stamped anew with the same words is told to nobody.
        const sync = syncStore(this.store);
        for (const [id, e] of chat) {
            const v = sync.get(acc, msgEntryKey(jid, id));
            if (v && (v.ts || Infinity) !== e.ts) chat.set(id, { ...e, ts: v.ts || Infinity });
        }
        return chat;
    }

    #chat(acc: string, jid: string, raw: unknown = parsed(syncStore(this.store).get(acc, PREFIX + jid))): ChatPins {
        return new ChatPins(raw, this.#entriesOf(acc, jid), roomKey(jid));
    }

    /** The store's word on a chat's pins changed. */
    #moved(acc: string, jid: string, read: boolean): void {
        if (this.#gone.has(acc)) this.#reconcile(acc, jid);
        // A read waiting on the store takes it anyway; one that took these pins already has nothing new.
        const k = accChatKey(acc, jid);
        const now = this.#chat(acc, jid).pins;
        if ((read && this.#waiting.has(k)) || this.#took.get(k) === JSON.stringify(now)) return;
        // Every pin gone: at once; read again too, for a read on its way that still has them.
        if (!now.length) this.put(acc, jid, []);
        this.refresh(acc, jid);
    }

    /** Send pins' entries; rejects with the store's refusal of one. A failure that may pass is tried again, one of the person's (`said`) told to them. */
    async #send(acc: string, jid: string, writes: MsgWrites, said = false): Promise<void> {
        const sync = syncStore(this.store);
        let refused: unknown;
        await Promise.all(
            [...writes].map(async ([id, e]) => {
                const key = msgEntryKey(jid, id);
                try {
                    await sync.set(acc, key, msgEntryValue(e));
                } catch (err) {
                    const good = refusedForGood(err);
                    if (good || said) refused = err;
                    if (said) return;
                    this.#refused.set(`${acc}\n${key}`, good);
                    if (good) return;
                    const was = sync.get(acc, key)?.value;
                    setTimeout(() => {
                        if (this.store.backend.stopped) return;
                        this.#refused.delete(`${acc}\n${key}`);
                        // Changed since: that is the newer word.
                        if (sync.get(acc, key)?.value === was) void this.#take(acc, jid, new Map([[id, e]]));
                        else this.#reconcile(acc, jid);
                    }, MIRROR.retry);
                }
            }),
        );
        // Their stamps are in now.
        for (const id of writes.keys()) this.#renew(acc, msgEntryKey(jid, id), sync.get(acc, msgEntryKey(jid, id)));
        if (refused) throw refused;
    }

    /** `#send` that nobody waits on: what the store refuses stays in the list. */
    async #take(acc: string, jid: string, writes: MsgWrites): Promise<void> {
        await this.#send(acc, jid, writes).catch(() => undefined);
        this.#reconcile(acc, jid);
    }

    /**
     * An older version deletes the chat's list with the last pin it knew, and
     * does not say which. Taken in only where it had written the list before
     * it as well, so knew every pin in it. Else (our list, which may not have
     * reached it) nothing is unpinned, and the list is given back to it.
     */
    async #emptied(acc: string, jid: string, v: SyncValue | null, was: SyncValue | undefined, ts: number): Promise<void> {
        const same = await syncStore(this.store).sameWriter(acc, PREFIX + jid, v, was, ts);
        if (v || !same || !this.#mine(acc, jid)) return;
        const writes = this.#chat(acc, jid, parsed(was)).emptied(ts);
        if (writes.size) await this.#take(acc, jid, writes);
    }

    #all(acc: string): void {
        this.#gone.add(acc);
        const sync = syncStore(this.store);
        const chats = new Set<string>();
        for (const [k] of sync.entries(acc, PREFIX)) chats.add(k.slice(PREFIX.length));
        for (const [k] of sync.entries(acc, MSG_PREFIX)) if (k.lastIndexOf('/') > MSG_PREFIX.length) chats.add(k.slice(MSG_PREFIX.length, k.lastIndexOf('/')));
        for (const jid of chats) this.#reconcile(acc, jid);
    }

    /** Whether the chat's pins may be written: its account in step, no secret chat. */
    #mine(acc: string, jid: string): boolean {
        if (!this.#inStep(acc) || this.#secret(acc, jid)) return false;
        // An OTR chat's JID looks like a room's private chat's: with no row to tell, it is left alone.
        return !jid.includes('/') || this.store.state.chats.some((c) => c.jid === jid && (!c.acc || c.acc === acc));
    }

    /**
     * Take in what an older version changed in the chat's list; then, once
     * the pins have been still (MIRROR), write the list anew where the
     * entries say otherwise.
     */
    #reconcile(acc: string, jid: string, calm = false): void {
        const k = accChatKey(acc, jid);
        this.#still.arm(k, [], null);
        this.#calm.arm(k, [], null);
        if (!this.#mine(acc, jid)) return;
        const sync = syncStore(this.store);
        const held = sync.get(acc, PREFIX + jid);
        if (held && !held.ts) return;
        const refused = (id: string) => this.#refused.get(`${acc}\n${msgEntryKey(jid, id)}`);
        const chat = this.#chat(acc, jid);
        const writes = chat.plan(held?.ts ?? 0, (id) => refused(id) === undefined);
        const [unpins, pins] = unpinsApart(writes, (e) => e.at === null);
        if (pins.size || (calm && unpins.size)) {
            void this.#take(acc, jid, calm ? writes : pins);
            return;
        }
        if (unpins.size) {
            this.#calm.arm(k, [], () => this.#reconcile(acc, jid, true));
            return;
        }
        // On its way, or to be tried again: the list alone has it.
        const entries = this.#entriesOf(acc, jid);
        if ([...entries.values()].some((e) => e.ts === Infinity) || [...this.#refused].some(([key, good]) => !good && key.startsWith(`${acc}\n${MSG_PREFIX}${jid}/`))) return;
        const list = chat.mirror();
        if (!list || JSON.stringify(list) === held?.value || !isMainWindow()) return;
        this.#still.arm(k, [acc], () => {
            const now = this.#mine(acc, jid) ? this.#chat(acc, jid).mirror() : null;
            if (now) sync.put(acc, PREFIX + jid, now);
        });
    }

    /** A change made here: each pin's entry alone; the list for the older versions follows (`#reconcile`). */
    async #change(acc: string, jid: string, writes: MsgWrites): Promise<void> {
        try {
            await this.#send(acc, jid, writes, true);
        } finally {
            // What the store refused is not shown any more.
            this.#moved(acc, jid, false);
        }
    }

    /** "acc\njid" -> the stored value the last read took. */
    #took = new Map<string, string>();
    /** Chats whose read waits on the store's first read. */
    #waiting = new Set<string>();

    #stored(acc: string, jid: string): StoredPin[] {
        if (this.#secret(acc, jid)) return storedOf(secretMap(this.store.settings.get(SECRET_PINS, ''))[secretKey(acc, jid)]);
        return this.#chat(acc, jid, syncStore(this.store).json(acc, PREFIX + jid)).pins;
    }

    /** A secret chat's pins moved here from libtacky 1.2's settings (state/secret-carry.ts): its list read again. */
    secretCarried(acc: string, jid: string): void {
        this.refresh(acc, jid);
    }

    /** Whether `jid` of `acc` is a secret chat: its pins stay on this device. */
    #secret(acc: string, jid: string): boolean {
        return isSecretChatJid(this.store.state.chats, acc, jid);
    }

    #secretRead: Promise<string> | null = null;

    /** The secret chats' pins as kept here, read once a session. */
    #readSecret(): Promise<string> {
        if (!this.#secretRead) {
            this.#secretRead = this.store.settings.read(SECRET_PINS).catch((err: unknown) => {
                this.#secretRead = null;
                throw err;
            });
        }
        return this.#secretRead;
    }

    /** A secret chat's list written here (none deletes it); the chat's list read again. */
    async #writeSecret(acc: string, jid: string, list: StoredPin[] | null): Promise<void> {
        await this.#readSecret();
        const m = secretMap(this.store.settings.get(SECRET_PINS, ''));
        const k = secretKey(acc, jid);
        if (list?.length) m[k] = list;
        else delete m[k];
        this.store.settings.set(SECRET_PINS, Object.keys(m).length ? JSON.stringify(m) : '');
        this.refresh(acc, jid);
    }

    /**
     * A secret chat's entry in the store: its pins taken here when this
     * device keeps none for the chat, then the entry deleted (once the
     * account's move is done: until then the store refuses it, and the next
     * read tells it again).
     */
    async #adopt(acc: string, jid: string): Promise<void> {
        const sync = syncStore(this.store);
        const there = storedOf(sync.json(acc, PREFIX + jid));
        try {
            await this.#readSecret();
            if (there.length && !this.#stored(acc, jid).length) {
                await this.#writeSecret(acc, jid, there);
            }
            await sync.set(acc, PREFIX + jid, null);
        } catch {
            // Not now (settings not answered, the move not done): again when the entry is heard.
        }
    }

    /** The chat's stored pins, each looked up here by its ids. */
    async #resolve(acc: string, jid: string): Promise<OwnPin[]> {
        const sync = syncStore(this.store);
        if (this.#secret(acc, jid)) {
            await this.#readSecret().catch(() => '');
            if (sync.get(acc, PREFIX + jid) !== undefined) await this.#adopt(acc, jid);
            return this.#lookUp(acc, jid, this.#stored(acc, jid));
        }
        // The stored list once the store was read (or a change told it already).
        if (!sync.loaded(acc) && sync.get(acc, PREFIX + jid) === undefined && !this.#entriesOf(acc, jid).size) {
            const k = accChatKey(acc, jid);
            this.#waiting.add(k);
            await sync.load(acc).catch(() => undefined);
            this.#waiting.delete(k);
        }
        const list = this.#stored(acc, jid);
        this.#took.set(accChatKey(acc, jid), JSON.stringify(list));
        return this.#lookUp(acc, jid, list);
    }

    /** Each stored pin of the chat looked up here by its ids. */
    #lookUp(acc: string, jid: string, list: readonly StoredPin[]): Promise<OwnPin[]> {
        const room = roomKey(jid);
        return Promise.all(
            list.map(async (p): Promise<OwnPin> => {
                for (const id of idsOf(p, room)) {
                    try {
                        const r = await this.store.api.messageGotoReply(acc, jid, { reply_id: id, limit: 1 });
                        const ts = Number(r?.anchor) || 0;
                        if (!ts) continue;
                        const m = (r.messages ?? []).find((x) => Number(x.timestamp) === ts);
                        return { ...p, timestamp: ts, message_id: m?.id ?? '' };
                    } catch {
                        // Not answered: as not stored here.
                    }
                }
                return { ...p, timestamp: 0, message_id: '' };
            }),
        );
    }

    /** The row a key names among those the chat has loaded (the open chat's). */
    #row(jid: string, k: MsgKey): Message | undefined {
        const s = this.store.state;
        return s.openChat === jid ? s.messages.find((m) => keyOf(m) === k) : undefined;
    }

    /** What the store has of the chat is read first, where it can be: a message pinned already is not pinned again. */
    async #stocked(acc: string, jid: string): Promise<void> {
        if (this.#secret(acc, jid)) await this.#readSecret();
        else if (!syncStore(this.store).loaded(acc)) await syncStore(this.store).load(acc);
    }

    /** Pin message `m` (or the loaded row key `m` names) at the foot of the chat's pins. */
    async pin(acc: string, jid: string, m: Message | MsgKey): Promise<void> {
        await this.#stocked(acc, jid);
        const row = typeof m === 'string' ? this.#row(jid, m) : m;
        const ids = row ? pinIds(jid, row) : [];
        if (!ids.length) throw new Error('the message has no id to pin it by');
        const list = this.#stored(acc, jid);
        const room = roomKey(jid);
        if (list.some((p) => idsOf(p, room).some((id) => ids.includes(id)))) return;
        const p: StoredPin = { id: ids[0]!, at: Math.floor(Date.now() / 1000) };
        if (ids.length > 1) p.also = ids.slice(1, 1 + MAX_ALSO);
        if (this.#secret(acc, jid)) return this.#writeSecret(acc, jid, [...list, p]);
        await this.#change(acc, jid, new Map([[p.id, { at: p.at, also: p.also ?? [] }]]));
    }

    /** Unpin message `m` (a row, or the key of a pinned or loaded row). */
    async unpin(acc: string, jid: string, m: Message | MsgKey): Promise<void> {
        await this.#stocked(acc, jid);
        const k = typeof m === 'string' ? m : keyOf(m);
        const row = typeof m === 'string' ? this.#row(jid, m) : m;
        const ids = new Set(row ? pinIds(jid, row) : []);
        // The pins this device found the row by (a pin from another device may name it by an id this one would not choose).
        const here = new Set(k ? this.list(acc, jid).filter((p) => pinKey(p) === k).map((p) => p.id) : []);
        const room = roomKey(jid);
        const before = this.#stored(acc, jid);
        const gone = before.filter((p) => here.has(p.id) || idsOf(p, room).some((id) => ids.has(id)));
        if (!gone.length) return;
        const left = (list: StoredPin[]) => list.filter((p) => !gone.some((g) => idsOf(g, room).some((id) => idsOf(p, room).includes(id))));
        if (this.#secret(acc, jid)) return this.#writeSecret(acc, jid, left(before));
        const writes: MsgWrites = new Map();
        for (const g of gone) {
            const also = new Set([...(g.also ?? []), ...ids]);
            writes.set(g.id, { at: null, also: [...also].filter((id) => id !== g.id) });
            // The same message pinned by another device under another of its ids.
            for (const [id, e] of this.#entriesOf(acc, jid)) if (e.at !== null && id !== g.id && idsOf(g, room).some((x) => idsOf({ id, also: e.also }, room).includes(x))) writes.set(id, { at: null, also: e.also });
        }
        await this.#change(acc, jid, writes);
    }
}

/** A stored value's JSON, undefined for none. */
function parsed(v: SyncValue | undefined): unknown {
    try {
        return v && (JSON.parse(v.value) as unknown);
    } catch {
        return undefined;
    }
}

function same(a: readonly PinLike[] | undefined, b: readonly PinLike[]): boolean {
    return (
        !!a &&
        a.length === b.length &&
        a.every((p, i) => {
            const q = b[i]!;
            return p.id === q.id && p.timestamp === q.timestamp && (p.message_id ?? '') === (q.message_id ?? '') && p.at === q.at && p.by === q.by && !!p.own === !!q.own;
        })
    );
}

/**
 * The key of the row a pin names on this device (`message_id`, else its
 * stamp as a key); '' while the message is not stored here.
 */
export function pinKey(p: PinLike): MsgKey {
    return keyOf({ id: p.message_id, timestamp: Number(p.timestamp) || 0 });
}

function has(list: readonly PinLike[], k: MsgKey): boolean {
    return !!k && list.some((p) => pinKey(p) === k);
}

function secretKey(acc: string, jid: string): string {
    return `${acc}\u001f${jid}`;
}

function secretMap(raw: string): Record<string, unknown> {
    if (!raw) return {};
    try {
        const o = JSON.parse(raw) as unknown;
        return o && typeof o === 'object' && !Array.isArray(o) ? (o as Record<string, unknown>) : {};
    } catch {
        return {};
    }
}

function rowKey(acc: string, jid: string, k: MsgKey): string {
    return `${acc}\n${jid}\n${k}`;
}

export function pins(store: Store): Pins {
    return store.feature('pins', (s) => new Pins(s));
}
