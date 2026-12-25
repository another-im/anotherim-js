import { wireBool } from '../protocol/coerce.js';
import { chatAcc, roomOf, type ChatEntry } from '../protocol/model.js';
import { ENDS_KEY } from './local-keys.js';
import type { Store } from './store.js';
import { bookmarks, type RoomBookmark } from './bookmarks.js';
import { isQuiet, roomNotifyMode, type RoomNotifyMode } from './mute.js';
import { localJson, localSetJson } from './local.js';

/**
 * A room's notification level and its pin, mirrored into the room's
 * XEP-0402 bookmark so other clients of the account follow them: the level as XEP-0492 Chat
 * Notification Settings (`bookmarks set_notification`, the unscoped
 * setting every client applies), the pin as XEP-0469 Bookmark Pinning
 * (`bookmarks pin`). Our own sealed nodes stay the source: `https://ns.another.im/mute/0`
 * for 1:1 chats and for a mute's end, `https://ns.another.im/chatpins/0` for 1:1 pins
 * and the pin order. This only copies a room's plain state out, and takes
 * another client's change back in.
 *
 * Out, on the user's own change here (never on a row that moved because
 * another device or the read-back changed it, so nothing echoes):
 *
 * - Mute… silencing everything, for a time or not: `never`;
 * - Mentions only (the menu entry, or the mute sheet's "Mentions only"
 *   for a time): `on-mention`;
 * - Unmute: the level libtacky put the room back to;
 * - Every message: `always`. Written, not removed: with no setting
 *   XEP-0492 has a public room on `on-mention` and a private one on
 *   `always`, so neither level survives a removal everywhere.
 *
 * XEP-0492 has no end. A timed one is written as its level now, and when
 * its end comes this app writes the level the room went back to -- only
 * while it runs: the end is kept on this device, and a start after it
 * writes it then. Until then other clients see the room as it was set.
 *
 * In, from `bookmarks <Changed>` (Bookmarks re-reads the rows): a level or
 * pin that differs from what this session last saw in the bookmark is
 * another client's change, the newest, and is taken into the app's own
 * state (`chats mute`, `notify set`; `chatlist pin`,
 * `unpin`) unless the row already agrees -- after a short wait, so the
 * same change from another of our devices through our own nodes lands
 * first and is not overwritten by a cruder copy of it (a timed mute read
 * back as one with no end). `unspecified` (no setting) is taken as no
 * opinion and changes nothing, so a client that drops the extension does
 * not reset a mute. The first read of an account's bookmarks in a session
 * only notes what they say: what changed while the app was closed cannot
 * be told from a choice this app made and is left as it is. A room that
 * another client bookmarks while we are online (`<Changed>` with `add`) is
 * no such case: a pin it comes with is taken.
 *
 * A room with no bookmark gets none for this: its level and pin stay in
 * our own nodes alone, and are written to the bookmark at their next
 * change once there is one. Rows are the main window's; a window beside
 * it writes its own changes but does not read back (`watch`).
 */

export type Level = 'always' | 'on-mention' | 'never';

/** How long a change read back waits for our own nodes to bring the same change. */
export const SETTLE_MS = 2000;


/** The XEP-0492 level a room's mode alerts on; null for none known. */
export function levelOf(mode: RoomNotifyMode | null): Level | null {
    switch (mode) {
        case 'every':
            return 'always';
        case 'mentions':
        case 'mentions-until':
            return 'on-mention';
        case 'muted':
        case 'muted-until':
            return 'never';
        default:
            return null;
    }
}

interface Seen {
    notification: string;
    pinned: boolean;
}

interface End {
    at: number;
    /** The level the room goes back to, when its row has not said yet. */
    back: Level;
}

export class RoomMirror {
    #store: Store;
    #settleMs: number;
    /** acc -> room -> the bookmark's level and pin as last read or written. */
    #seen = new Map<string, Map<string, Seen>>();
    /** acc\u001froom -> a bookmark `<Changed>` said was added, not in a read yet. */
    #added = new Set<string>();
    /** acc\u001froom -> a timed level's end. */
    #ends = new Map<string, End>();
    #timers = new Map<string, ReturnType<typeof setTimeout>>();
    #watching = false;

    constructor(store: Store, settleMs = SETTLE_MS) {
        this.#store = store;
        this.#settleMs = settleMs;
    }

    // -- out -----------------------------------------------------------------

    /**
     * Before a room is muted here: the level it is on made its own (the same
     * level, so nothing alerts otherwise). A room with none of its own has
     * none again after a mute (libtacky 1.5) and follows its bookmark, which
     * says `never` by then, from `level` below: it would stay silent past
     * Unmute and past a timed mute's end.
     */
    hold(acc: string, jid: string): void {
        const room = this.#room(acc, jid);
        const row = room ? this.#row(acc, room) : undefined;
        const known = bookmarks(this.#store);
        if (!row || row.muted_until === 'never' || (known.peek(acc) !== undefined && !known.find(acc, room))) return;
        const mode = roomNotifyMode(row);
        if (mode === 'mentions') this.#store.api.chatMentionsOnly(acc, row.jid);
        else if (mode === 'every' && isQuiet(row)) this.#store.api.chatNotifyQuiet(acc, row.jid);
        else if (mode === 'every') this.#store.api.chatNotifyAll(acc, row.jid);
    }

    /**
     * The user set a chat's level here, told before the app's own state is
     * set: libtacky notes the bookmark a level was chosen over (`notify get`
     * `bookmark_newer`). `until`: seconds from now for a timed one; `back`
     * then names the level it returns to.
     */
    level(acc: string, jid: string, level: Level, until?: number | 'never'): void {
        const room = this.#room(acc, jid);
        if (!room) return;
        const k = key(acc, room);
        this.#clearEnd(k);
        if (typeof until === 'number') {
            const row = this.#row(acc, room);
            const before = levelOf(roomNotifyMode(row));
            // A room on mentions only for a time goes back to what it was
            // before; anything else timed goes back to mentions only or
            // to every message, as the row said.
            const back: Level = before === 'always' ? 'always' : 'on-mention';
            this.#setEnd(k, { at: Date.now() + until * 1000, back });
        }
        void this.#write(acc, room, level);
    }

    /**
     * The user unmuted a chat here (`chats unmute`, sent before this): a
     * room is back on the level it had before the mute, which libtacky
     * alone knows, so it is asked.
     */
    unmuted(acc: string, jid: string): void {
        const room = this.#room(acc, jid);
        if (!room) return;
        this.#clearEnd(key(acc, room));
        const chat = `${room}?join`;
        this.#store.api.wire.notify.get({ acc, chat }).then(
            (p) => {
                const level = !wireBool(p.muted) ? 'always' : wireBool(p.mentions) ? 'on-mention' : 'never';
                // Silent by its bookmark alone (another device's mute of a room with no
                // level of its own): the user asked for the room back, on a room's default.
                if (level === 'never' && p.source === 'bookmark') {
                    void this.#write(acc, room, 'on-mention');
                    this.#store.api.chatMentionsOnly(acc, chat);
                } else void this.#write(acc, room, level);
            },
            () => undefined,
        );
    }

    /** The user pinned or unpinned a chat here. */
    pin(acc: string, jid: string, pinned: boolean): void {
        const room = this.#room(acc, jid);
        if (!room) return;
        void this.#withBookmark(acc, room).then((b) => {
            // libtacky sends nothing for a pin already as asked.
            if (!b) return;
            this.#note(acc, room, { pinned });
            this.#store.api.wire.bookmarks.pin({ acc, jid: room, pinned: pinned ? 1 : 0 }).catch(() => {
                // The bookmark says what it holds at the next read.
            });
        });
    }

    async #write(acc: string, room: string, level: Level): Promise<void> {
        const bm = bookmarks(this.#store);
        // At once where the bookmarks are read: ahead of the level the caller sets next.
        const b = bm.peek(acc) === undefined ? await this.#withBookmark(acc, room) : bm.find(acc, room);
        // Written even when the bookmark read here says so already: what
        // was read may be older than a change another client made since.
        if (!b) return;
        this.#note(acc, room, { notification: level });
        await this.#store.api.wire.bookmarks.set_notification({ acc, jid: room, value: level }).catch(() => {
            // As for a pin.
        });
    }

    /** The room's bookmark, read first when this account's are not yet. */
    async #withBookmark(acc: string, room: string): Promise<RoomBookmark | undefined> {
        const bm = bookmarks(this.#store);
        if (bm.peek(acc) === undefined) await bm.refresh(acc);
        return bm.find(acc, room);
    }

    /** The bare room a chat JID is, when it is one of a room's own (not a PM in it). */
    #room(acc: string, jid: string): string {
        if (jid.endsWith('?join')) return roomOf(jid);
        if (jid.includes('/')) return '';
        return this.#row(acc, jid)?.groupchat ? jid : '';
    }

    #row(acc: string, room: string): ChatEntry | undefined {
        const s = this.#store.state;
        return s.chats.find((c) => c.groupchat && roomOf(c.jid) === room && !c.jid.includes('/') && chatAcc(c, s.activeAccount) === acc);
    }

    // -- a timed level's end -------------------------------------------------

    #setEnd(k: string, end: End): void {
        this.#ends.set(k, end);
        this.#saveEnds();
        this.#arm(k);
    }

    /** Forget the timed levels' ends of `acc`, or all of them. */
    forget(acc?: string): void {
        for (const k of [...this.#ends.keys()]) {
            if (acc !== undefined && !k.startsWith(`${acc}\u001f`)) continue;
            clearTimeout(this.#timers.get(k));
            this.#timers.delete(k);
            this.#ends.delete(k);
        }
    }

    #clearEnd(k: string): void {
        clearTimeout(this.#timers.get(k));
        this.#timers.delete(k);
        if (this.#ends.delete(k)) this.#saveEnds();
    }

    #arm(k: string): void {
        const end = this.#ends.get(k);
        if (!end) return;
        clearTimeout(this.#timers.get(k));
        // Past the end by a second, so libtacky has put the room back first.
        const wait = Math.max(0, end.at - Date.now()) + 1000;
        this.#timers.set(k, setTimeout(() => this.#ended(k), Math.min(wait, 2 ** 31 - 1)));
    }

    #ended(k: string): void {
        const end = this.#ends.get(k);
        if (!end) return;
        if (end.at > Date.now()) return this.#arm(k);
        const [acc, room] = k.split('\u001f') as [string, string];
        if (this.#store.state.connState[acc] !== 'connected') {
            // Written once the account is back (`watch`'s onConnected).
            this.#timers.delete(k);
            return;
        }
        this.#clearEnd(k);
        const now = levelOf(roomNotifyMode(this.#row(acc, room)));
        // A row still timed, or not sent again yet, is the room going back.
        const back = now === 'always' || now === 'on-mention' ? now : end.back;
        void this.#write(acc, room, back);
    }

    #loadEnds(): void {
        const raw = localJson(ENDS_KEY);
        if (!raw || typeof raw !== 'object') return;
        for (const [k, v] of Object.entries(raw as Record<string, End>)) {
            if (v && typeof v.at === 'number' && (v.back === 'always' || v.back === 'on-mention')) this.#ends.set(k, v);
        }
    }

    #saveEnds(): void {
        localSetJson(ENDS_KEY, Object.fromEntries(this.#ends));
    }

    // -- in ------------------------------------------------------------------

    /** Read other clients' changes back, and keep the ends; the main window's. */
    watch(): void {
        if (this.#watching) return;
        this.#watching = true;
        this.#loadEnds();
        const bm = bookmarks(this.#store);
        bm.subscribe(() => this.#scan());
        this.#store.backend.on('bookmarks', 'Changed', (args) => {
            const k = key(String(args.acc ?? ''), roomOf(String(args.jid ?? '')));
            if (args.action === 'add') this.#added.add(k);
            else if (args.action === 'remove') this.#added.delete(k);
        });
        const ask = (acc: string) => {
            bm.list(acc);
            for (const k of this.#ends.keys()) if (k.startsWith(`${acc}\u001f`)) this.#arm(k);
        };
        this.#store.onConnected(ask);
        for (const [acc, state] of Object.entries(this.#store.state.connState)) if (state === 'connected') ask(acc);
        this.#scan();
    }

    #note(acc: string, room: string, v: Partial<Seen>): void {
        const rooms = this.#seen.get(acc);
        const was = rooms?.get(room);
        if (rooms && was) rooms.set(room, { ...was, ...v });
    }

    #scan(): void {
        const bm = bookmarks(this.#store);
        for (const acc of new Set([...this.#seen.keys(), ...Object.keys(this.#store.state.connState)])) {
            const rows = bm.peek(acc);
            if (!rows) continue;
            const first = !this.#seen.has(acc);
            const rooms = this.#seen.get(acc) ?? new Map<string, Seen>();
            this.#seen.set(acc, rooms);
            const now = new Map<string, Seen>();
            for (const b of rows) {
                const v = { notification: b.notification, pinned: b.pinned };
                now.set(b.jid, v);
                const was = rooms.get(b.jid);
                // A bookmark new to this session is noted, not taken: it may only
                // now be read. One just added brings its pin (issue #311).
                if (this.#added.delete(key(acc, b.jid)) && v.pinned && !was) this.#later(acc, b.jid, 'pin');
                if (first || !was) continue;
                if (was.notification !== v.notification && v.notification !== 'unspecified') this.#later(acc, b.jid, 'level');
                if (was.pinned !== v.pinned) this.#later(acc, b.jid, 'pin');
            }
            this.#seen.set(acc, now);
        }
    }

    #later(acc: string, room: string, what: 'level' | 'pin'): void {
        setTimeout(() => (what === 'level' ? this.#adoptLevel(acc, room) : this.#adoptPin(acc, room)), this.#settleMs);
    }

    #adoptLevel(acc: string, room: string): void {
        const b = bookmarks(this.#store).find(acc, room);
        const row = this.#row(acc, room);
        if (!b || !row) return;
        const want = b.notification;
        const mode = roomNotifyMode(row);
        if (mode === null || want === levelOf(mode)) return;
        // A timed level ours is the same choice until its end.
        this.#clearEnd(key(acc, room));
        const api = this.#store.api;
        if (want === 'never') api.chatMute(acc, row.jid, 'never');
        else if (want === 'on-mention') api.chatMentionsOnly(acc, row.jid);
        else if (want === 'always') api.chatNotifyAll(acc, row.jid);
    }

    #adoptPin(acc: string, room: string): void {
        const b = bookmarks(this.#store).find(acc, room);
        const row = this.#row(acc, room);
        if (!b || !row) return;
        if ((row.pinned ?? 0) > 0 === b.pinned) return;
        this.#store.backend.notify('chatlist', b.pinned ? 'pin' : 'unpin', { acc, jid: row.jid });
    }
}

function key(acc: string, room: string): string {
    return `${acc}\u001f${room}`;
}

export function roomMirror(store: Store): RoomMirror {
    return store.feature('room-mirror', (s) => new RoomMirror(s));
}
