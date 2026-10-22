import type { JsonValue } from '../protocol/frames.js';
import { chatAcc, roomOf, type ChatEntry } from '../protocol/model.js';
import type { Store } from './store.js';
import { chatActions, inRoom } from './chat-actions.js';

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
}

const truthy = (v: JsonValue | undefined) => v === true || v === 1 || v === '1' || v === 'true';

export function bookmarkOf(v: JsonValue): RoomBookmark {
    const m = (v && typeof v === 'object' && !Array.isArray(v) ? v : {}) as Record<string, JsonValue>;
    return {
        jid: roomOf(String(m.jid ?? '')),
        name: String(m.name ?? ''),
        nick: String(m.nick ?? ''),
        password: String(m.password ?? ''),
        autojoin: truthy(m.autojoin),
        state: String(m.room_state ?? m.state ?? ''),
        reason: String(m.room_reason ?? m.reason ?? ''),
    };
}

/** The room's line under its name: whether we are in it, and whether it is joined on connect. */
export function bookmarkJoined(b: Pick<RoomBookmark, 'state'>): boolean {
    return b.state === 'joined';
}

/**
 * Every account's bookmarks, read with `bookmarks get` when first asked for
 * and again on `bookmarks <Changed>`; a `<RoomState>` moves one row's join
 * state in place. Contacts & Bookmarks, Manage bookmarks and New chat read
 * it; the chat list keeps its own rows (only the rooms it lists).
 *
 * A bookmark carries no notification setting here: a room's notifications
 * are the app's own (Mute…, Mentions only in the chat menus, state/mute.ts),
 * so XEP-0492's `get_notification`/`set_notification` are not called, and
 * a value another client stored is left as it is (the user, 2026-10-22).
 */
export class Bookmarks {
    #store: Store;
    #byAcc = new Map<string, RoomBookmark[]>();
    #reading = new Set<string>();
    #again = new Set<string>();
    #listeners = new Set<() => void>();

    constructor(store: Store) {
        this.#store = store;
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

    /** The bookmark for a room, by its bare JID or its chat JID. */
    find(acc: string, jid: string): RoomBookmark | undefined {
        const bare = roomOf(jid);
        return this.#byAcc.get(acc)?.find((b) => b.jid === bare);
    }

    subscribe(fn: () => void): () => void {
        this.#listeners.add(fn);
        return () => this.#listeners.delete(fn);
    }

    /** Read them again, once more if a change came in meanwhile. */
    async refresh(acc: string): Promise<void> {
        if (!acc) return;
        if (this.#reading.has(acc)) {
            this.#again.add(acc);
            return;
        }
        this.#reading.add(acc);
        try {
            do {
                this.#again.delete(acc);
                const v = await this.#store.api.wire.bookmarks.get<JsonValue>({ acc }).catch(() => null);
                if (Array.isArray(v)) this.#set(acc, v.map(bookmarkOf).filter((b) => b.jid).sort(byName));
                else if (!this.#byAcc.has(acc)) this.#set(acc, []);
            } while (this.#again.has(acc));
        } finally {
            this.#reading.delete(acc);
        }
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
        void this.#store.api.wire.bookmarks.remove({ acc, jid: roomOf(jid) }).catch(() => {
            // Nothing to show: the row stays and says so by staying.
        });
    }

    #set(acc: string, rows: RoomBookmark[]): void {
        this.#byAcc.set(acc, rows);
        for (const fn of [...this.#listeners]) fn();
    }
}

const byName = (a: RoomBookmark, b: RoomBookmark) => (a.name || a.jid).localeCompare(b.name || b.jid);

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
