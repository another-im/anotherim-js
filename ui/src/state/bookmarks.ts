import type { JsonValue } from '../protocol/frames.js';
import { chatAcc, roomOf, type ChatEntry } from '../protocol/model.js';
import type { Store } from './store.js';
import { chatActions, inRoom } from './chat-actions.js';
import { wireBool } from '../protocol/coerce.js';
import { Observable } from './observable.js';
import { byShownName } from './order.js';
import { dropAccount, onAccountRemoved } from './per-account.js';
import { joiningHere, leavingHere } from './rooms-in.js';

/**
 * One bookmarked room (XEP-0402), as `bookmarks get` answers it: the
 * bookmark itself and the room's join state tacky derives for it
 * (bookmarks.tcl RoomState: joined, joining, error, disconnected, idle).
 */
export interface RoomBookmark {
    jid: string;
    name: string;
    nick: string;
    password: string;
    autojoin: boolean;
    /** `joined`, `joining`, `error`, `disconnected` or `idle`. */
    state: string;
    /** Why a join failed, in the server's words; '' otherwise. */
    reason: string;
    /**
     * Its XEP-0492 level as this client applies it (`always`, `on-mention`,
     * `never`, or `unspecified` for none), and whether XEP-0469 pins it:
     * what state/room-mirror.ts writes and reads back.
     */
    notification: string;
    pinned: boolean;
    /** A MUX room's: the channels the user shows in the chat list as rows of their own (state/mux.ts setListed). */
    listed: string[];
}

export function bookmarkOf(v: JsonValue): RoomBookmark {
    const m = (v && typeof v === 'object' && !Array.isArray(v) ? v : {}) as Record<string, JsonValue>;
    return {
        jid: roomOf(String(m.jid ?? '')),
        name: String(m.name ?? ''),
        nick: String(m.nick ?? ''),
        password: String(m.password ?? ''),
        autojoin: wireBool(m.autojoin),
        state: String(m.room_state ?? m.state ?? ''),
        reason: String(m.room_reason ?? m.reason ?? ''),
        notification: String(m.notification ?? '') || 'unspecified',
        pinned: wireBool(m.pinned),
        listed: Array.isArray(m.listed) ? m.listed.map((j) => roomOf(String(j))).filter(Boolean) : [],
    };
}

/** The room's line under its name: whether we are in it, and whether it is joined on connect. */
export function bookmarkJoined(b: Pick<RoomBookmark, 'state'>): boolean {
    return b.state === 'joined';
}

/**
 * Every account's bookmarks, read with `bookmarks get` when first asked for
 * and again on `bookmarks <Changed>`; a `<RoomState>` moves one row's join
 * state in place. The Contacts window and New chat read
 * it; the chat list keeps its own rows (only the rooms it lists).
 *
 * A bookmark's XEP-0492 notification level and XEP-0469 pin are read
 * with it: the app keeps a room's level and pin in its own state
 * (state/mute.ts, the chat list's pins) and mirrors them into the bookmark,
 * taking another client's change back (state/room-mirror.ts).
 */
export class Bookmarks extends Observable {
    #store: Store;
    #byAcc = new Map<string, RoomBookmark[]>();
    #inflight = new Map<string, Promise<void>>();
    #again = new Set<string>();
    /** The accounts whose bookmarks a read answered: a failed read is no "none". */
    #answered = new Set<string>();

    constructor(store: Store) {
        super();
        this.#store = store;
        onAccountRemoved(store.backend, (acc) => {
            if (dropAccount(acc, this.#byAcc, this.#inflight, this.#again, this.#answered)) this.changed();
        });
        store.backend.on('bookmarks', 'Changed', (args) => {
            const acc = String(args.acc ?? '');
            if (this.#byAcc.has(acc)) void this.refresh(acc);
        });
        store.backend.on('bookmarks', 'RoomState', (args) => {
            const acc = String(args.acc ?? '');
            const jid = roomOf(String(args.jid ?? ''));
            const rows = this.#byAcc.get(acc);
            const at = rows?.findIndex((b) => b.jid === jid) ?? -1;
            if (!rows || at < 0) return;
            this.#set(acc, rows.with(at, { ...rows[at]!, state: String(args.state ?? ''), reason: String(args.reason ?? '') }));
        });
        store.onConnected((acc) => this.#byAcc.has(acc) && void this.refresh(acc));
    }

    /** The account's bookmarks, by name; undefined until read once (and asks then). */
    list(acc: string): RoomBookmark[] | undefined {
        if (!this.#byAcc.has(acc)) void this.refresh(acc);
        return this.#byAcc.get(acc);
    }

    /** The account's bookmarks as read so far, without asking. */
    peek(acc: string): RoomBookmark[] | undefined {
        return this.#byAcc.get(acc);
    }

    /**
     * Whether a read of the account's bookmarks answered: `peek`'s `[]`
     * after a read that failed (the store not open yet, the client being
     * rebuilt) says nothing about which rooms there are.
     */
    answered(acc: string): boolean {
        return this.#answered.has(acc);
    }

    /** The bookmark for a room, by its bare JID or its chat JID. */
    find(acc: string, jid: string): RoomBookmark | undefined {
        const bare = roomOf(jid);
        return this.#byAcc.get(acc)?.find((b) => b.jid === bare);
    }

    /**
     * Read them again, once more if a change came in meanwhile. Asked while
     * a read is out, it answers that read's promise, which settles after
     * the read again it asked for.
     */
    refresh(acc: string): Promise<void> {
        if (!acc) return Promise.resolve();
        const out = this.#inflight.get(acc);
        if (out) {
            this.#again.add(acc);
            return out;
        }
        const read = (async () => {
            try {
                do {
                    this.#again.delete(acc);
                    const { backend, api } = this.#store;
                    // As the answer comes: a <RoomState> right behind it is newer.
                    await backend
                        .taken(api.wire.bookmarks.get<JsonValue>({ acc }), (v) => {
                            if (!Array.isArray(v)) return;
                            this.#answered.add(acc);
                            this.#set(acc, v.map(bookmarkOf).filter((b) => b.jid).sort(byShownName));
                        })
                        .catch(() => undefined);
                    if (!this.#byAcc.has(acc)) this.#set(acc, []);
                } while (this.#again.has(acc));
            } finally {
                this.#inflight.delete(acc);
            }
        })();
        this.#inflight.set(acc, read);
        return read;
    }

    // -- the edits, each through the bookmarks module ---------------------------

    /**
     * Add a bookmark or change one (`bookmarks item`): what is left out keeps
     * its stored value, and an empty password is left out for that reason.
     * Autojoin on joins the room now; turned off for a room we are in, the
     * room is left (`bookmarks leave`, which turns it off) rather than kept
     * joined until the next connect.
     */
    save(acc: string, b: { jid: string; name: string; nick: string; password: string; autojoin: boolean }, was?: RoomBookmark): void {
        const wire = this.#store.api.wire.bookmarks;
        const leaving = !!was?.autojoin && !b.autojoin;
        if (leaving) leavingHere(acc, b.jid);
        else if (b.autojoin) joiningHere(acc, b.jid);
        // A new nick in a room we are in is a nick change there too.
        if (was && b.nick && b.nick !== was.nick && bookmarkJoined(was)) wire.nick({ acc, jid: b.jid, nick: b.nick });
        void wire
            .item({
                acc,
                jid: b.jid,
                name: b.name,
                ...(b.nick ? { nick: b.nick } : {}),
                ...(b.password ? { password: b.password } : {}),
                ...(leaving ? {} : { autojoin: b.autojoin ? 1 : 0 }),
            })
            .catch(() => {
                // The row's room state says what became of it.
            });
        if (leaving) wire.leave({ acc, jid: b.jid });
    }

    /** Remove the bookmark, leaving the room first (`bookmarks remove`). */
    remove(acc: string, jid: string): void {
        leavingHere(acc, jid);
        void this.#store.api.wire.bookmarks.remove({ acc, jid: roomOf(jid) }).catch(() => {
            // Nothing to show: the row stays and says so by staying.
        });
    }

    /** Change a read bookmark here at once, ahead of the module's <Changed> (state/mux.ts setListed). */
    patch(acc: string, jid: string, fields: Partial<Pick<RoomBookmark, 'listed'>>): void {
        const rows = this.#byAcc.get(acc);
        const bare = roomOf(jid);
        const at = rows?.findIndex((b) => b.jid.toLowerCase() === bare.toLowerCase()) ?? -1;
        if (!rows || at < 0) return;
        this.#set(acc, rows.with(at, { ...rows[at]!, ...fields }));
    }

    #set(acc: string, rows: RoomBookmark[]): void {
        this.#byAcc.set(acc, rows);
        this.changed();
    }
}


export function bookmarks(store: Store): Bookmarks {
    return store.feature('bookmarks', (s) => new Bookmarks(s));
}

/** The chat list's row for a room, if it lists one (its JID is the room's `?join`, or the bare room). */
export function roomRow(store: Store, acc: string, jid: string): ChatEntry | undefined {
    const bare = roomOf(jid);
    const s = store.state;
    return s.chats.find((c) => c.groupchat && roomOf(c.jid) === bare && chatAcc(c, s.activeAccount) === acc);
}

/**
 * Open a bookmarked room: its chat at once when we are in it (or on the
 * way in), else joined first -- a bookmark with autojoin on, as the chat
 * list's Join is -- and then opened on the row the join makes.
 */
export async function openRoom(store: Store, acc: string, jid: string): Promise<void> {
    const row = roomRow(store, acc, jid);
    if (row && inRoom(row)) return store.openChat(row.jid, acc);
    chatActions(store).joinRoom(acc, roomOf(jid));
    return store.openChat(row?.jid ?? `${roomOf(jid)}?join`, acc);
}
