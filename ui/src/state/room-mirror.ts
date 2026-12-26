import { wireBool } from '../protocol/coerce.js';
import { chatAcc, roomOf, type ChatEntry } from '../protocol/model.js';
import { ENDS_KEY, ROOM_PINS_KEY } from './local-keys.js';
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
 * In, the level: from `bookmarks <Changed>` (Bookmarks re-reads the rows),
 * one that differs from what this session last saw in the bookmark is
 * another client's change, the newest, and is taken into the app's own
 * state (`chats mute`, `notify set`) unless the row already agrees -- after
 * a short wait, so the same change from another of our devices through our
 * own nodes lands first and is not overwritten by a cruder copy of it (a
 * timed mute read back as one with no end). `unspecified` (no setting) is
 * taken as no opinion and changes nothing, so a client that drops the
 * extension does not reset a mute. The first read of an account's bookmarks
 * in a session only notes the levels: what changed while the app was closed
 * cannot be told from a choice this app made and is left as it is.
 *
 * In, the pin (issue #311): the rooms whose bookmark's pin the chat list
 * has had are kept on this device (ROOM_PINS_KEY), over restarts, and each
 * read of the bookmarks is held against them:
 *
 * - pinned, not among them: another client's pin, whenever it was made, is
 *   taken (`chatlist pin`);
 * - pinned, among them, the row not pinned: unpinned in our list since, and
 *   the bookmark did not follow (refused, or by a client that writes none):
 *   that choice stands;
 * - not pinned, among them: another client's unpin, taken when it is told of
 *   that room while we run (`<Changed>` `update`). Found so in a whole list
 *   it is only noted: a pin may be gone from there because a client or a
 *   server rewrote the bookmarks without it, and a pin is not lost for that;
 * - not pinned, not among them: nothing. So a device without the record
 *   (its first run, an update from a version before it) never unpins.
 *
 * A pin made or taken away here is in libtacky's row of the bookmark at
 * once, sent or not, and an unsent one is laid over what the server says.
 * Before a pin is moved the bookmarks are the server's of this connection
 * (asked for again when no whole read was told) and the account's sync
 * store, which has our own devices' pins and their order, is read. On a
 * device with no record yet the wait is longer (FIRST_WAITS): the store is
 * sealed to a new device by our others only once they see it, some five
 * seconds after its sign-in, and a pin made here before that would be the
 * newer one and take the chat's place in their order.
 *
 * A room with no bookmark gets none for this: its level and pin stay in
 * our own nodes alone, and are written to the bookmark at their next
 * change once there is one. Rows are the main window's; a window beside
 * it writes its own changes but does not read back (`watch`).
 */

export type Level = 'always' | 'on-mention' | 'never';

/** How long a change read back waits for our own nodes to bring the same change. */
export const SETTLE_MS = 2000;
/** How many such waits before a device's first look at an account's bookmark pins. */
export const FIRST_WAITS = 10;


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

interface End {
    at: number;
    /** The level the room goes back to, when its row has not said yet. */
    back: Level;
}

export class RoomMirror {
    #store: Store;
    #settleMs: number;
    /** acc -> room -> the bookmark's level as last read or written. */
    #seen = new Map<string, Map<string, string>>();
    /** The accounts whose bookmarks were read whole from the server on this connection. */
    #fresh = new Set<string>();
    /** The accounts whose bookmarks' pins are being compared (`#comparePins`). */
    #comparing = new Set<string>();
    /** Those with a change that came meanwhile. */
    #again = new Set<string>();
    /** acc -> what its last comparing left apart: not looked at again for that alone, until something is told. */
    #left = new Map<string, string>();
    /** The accounts being removed: nothing of theirs is kept any more. */
    #leaving = new Set<string>();
    /** acc\u001froom -> its bookmark was told changed on its own, not in a whole list. */
    #told = new Set<string>();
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
            this.#store.api.wire.bookmarks.pin({ acc, jid: room, pinned: pinned ? 1 : 0 }).catch(() => {
                // Refused: the bookmark goes back to what it was, which is no other
                // client's change; the choice made here stands in the list.
                this.#joined(acc, room, !pinned);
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
        this.#note(acc, room, level);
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

    /** Forget the timed levels' ends of `acc`, or all of them, and keep nothing more: it is being removed. */
    forget(acc?: string): void {
        for (const a of acc === undefined ? Object.keys(this.#store.state.connState) : [acc]) {
            this.#leaving.add(a);
            this.#left.delete(a);
        }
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
            const acc = String(args.acc ?? '');
            const room = roomOf(String(args.jid ?? ''));
            this.#left.delete(acc);
            // `clear`: the server's list, whole, in place of the one here.
            // A read asked for before it may still answer with the old one.
            if (args.action === 'clear')
                void bm.refresh(acc).then(() => {
                    this.#fresh.add(acc);
                    this.#scan();
                });
            else if (args.action === 'update') this.#told.add(key(acc, room));
            else if (args.action === 'remove') this.#joined(acc, room, false);
        });
        // What was left apart for want of a row is looked at again as the rows come.
        let chats = this.#store.state.chats;
        this.#store.subscribe((s) => {
            if (s.chats === chats) return;
            chats = s.chats;
            if (this.#left.size) this.#scan();
        });
        this.#store.backend.on('sync', 'Synced', (args) => {
            this.#left.delete(String(args.acc ?? ''));
            this.#scan();
        });
        const ask = (acc: string) => {
            this.#left.delete(acc);
            this.#fresh.delete(acc);
            this.#leaving.delete(acc);
            bm.list(acc);
            for (const k of this.#ends.keys()) if (k.startsWith(`${acc}\u001f`)) this.#arm(k);
        };
        this.#store.onConnected(ask);
        for (const [acc, state] of Object.entries(this.#store.state.connState)) if (state === 'connected') ask(acc);
        this.#scan();
    }

    #note(acc: string, room: string, level: string): void {
        const rooms = this.#seen.get(acc);
        if (rooms?.has(room)) rooms.set(room, level);
    }

    #scan(): void {
        const bm = bookmarks(this.#store);
        for (const acc of new Set([...this.#seen.keys(), ...Object.keys(this.#store.state.connState)])) {
            const rows = bm.peek(acc);
            if (!rows) continue;
            const was = this.#seen.get(acc);
            this.#seen.set(acc, new Map(rows.map((b) => [b.jid, b.notification])));
            for (const b of rows) {
                const before = was?.get(b.jid);
                if (before !== undefined && before !== b.notification && b.notification !== 'unspecified') this.#later(acc, b.jid);
            }
            if (!bm.answered(acc)) continue;
            const first = !this.#pins(acc);
            const pins = this.#fresh.has(acc) ? this.#pins(acc) : null;
            for (const room of pins ?? []) if (!rows.some((b) => b.jid === room)) this.#joined(acc, room, false);
            const apart = this.#pinsApart(acc);
            if (apart.length) {
                if (this.#left.get(acc) !== this.#apartText(acc, apart)) void this.#comparePins(acc, first);
            }
            else if (first && this.#fresh.has(acc)) this.#keepPins(acc, new Set());
        }
    }

    // -- the pin

    /** The rooms of `acc` whose bookmark's pin the chat list has had; null before this device's first look. */
    #pins(acc: string): Set<string> | null {
        const rooms = (localJson(ROOM_PINS_KEY) as Record<string, unknown> | null)?.[acc];
        return Array.isArray(rooms) ? new Set(rooms.map(String)) : null;
    }

    #keepPins(acc: string, rooms: Set<string>): void {
        if (this.#leaving.has(acc)) return;
        localSetJson(ROOM_PINS_KEY, { ...(localJson(ROOM_PINS_KEY) as Record<string, unknown> | null), [acc]: [...rooms] });
    }

    /** The room's bookmark is dealt with as pinned, or as not. */
    #joined(acc: string, room: string, pinned: boolean): void {
        this.#told.delete(key(acc, room));
        const rooms = this.#pins(acc) ?? new Set();
        if (rooms.has(room) === pinned) return;
        if (pinned) rooms.add(room);
        else rooms.delete(room);
        this.#keepPins(acc, rooms);
    }

    /** The bookmarks whose pin is another than last dealt with and not the row's; one the row agrees with is noted. */
    #pinsApart(acc: string): RoomBookmark[] {
        const pins = this.#pins(acc);
        return (bookmarks(this.#store).peek(acc) ?? []).filter((b) => {
            if ((pins?.has(b.jid) ?? false) === b.pinned) {
                this.#told.delete(key(acc, b.jid));
                return false;
            }
            const row = this.#row(acc, b.jid);
            if (!row || (row.pinned ?? 0) > 0 !== b.pinned) return true;
            this.#joined(acc, b.jid, b.pinned);
            return false;
        });
    }

    /** What is apart, and how the chat list has it. */
    #apartText(acc: string, apart: readonly RoomBookmark[]): string {
        return JSON.stringify(apart.map((b) => [b.jid, b.pinned, this.#row(acc, b.jid)?.pinned ?? null]));
    }

    async #comparePins(acc: string, first: boolean): Promise<void> {
        const on = () => this.#store.state.connState[acc] === 'connected';
        if (this.#comparing.has(acc)) this.#again.add(acc);
        if (this.#comparing.has(acc) || !on()) return;
        this.#comparing.add(acc);
        // The round itself reads the bookmarks, which tells of a change: one that settled nothing is not followed by another.
        let looked = false;
        try {
            await new Promise((r) => setTimeout(r, this.#settleMs * (first ? FIRST_WAITS : 1)));
            if (!on() || !this.#pinsApart(acc).length) return;
            const wire = this.#store.api.wire;
            // Still being read: `<Synced>` scans again.
            const sync = await wire.sync.status<{ state?: string }>({ acc });
            if (sync.state === 'reading' || sync.state === 'offline') return;
            if (!this.#fresh.has(acc)) {
                await wire.bookmarks.request({ acc });
                await bookmarks(this.#store).refresh(acc);
                this.#fresh.add(acc);
            } else await bookmarks(this.#store).refresh(acc);
            if (!on()) return;
            looked = true;
            for (const b of this.#pinsApart(acc)) {
                const row = this.#row(acc, b.jid);
                if (!row) continue;
                const args = { acc, jid: row.jid };
                if (b.pinned) await wire.chatlist.pin(args);
                else if (this.#told.has(key(acc, b.jid))) await wire.chatlist.unpin(args);
                this.#joined(acc, b.jid, b.pinned);
            }
        } catch {
            // Compared again at the next change or connect.
        } finally {
            this.#comparing.delete(acc);
            const apart = looked ? this.#pinsApart(acc) : [];
            if (apart.length && !this.#leaving.has(acc)) this.#left.set(acc, this.#apartText(acc, apart));
            if (this.#again.delete(acc)) this.#scan();
        }
    }

    // -- the level

    #later(acc: string, room: string): void {
        setTimeout(() => this.#adoptLevel(acc, room), this.#settleMs);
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
}

function key(acc: string, room: string): string {
    return `${acc}\u001f${room}`;
}

export function roomMirror(store: Store): RoomMirror {
    return store.feature('room-mirror', (s) => new RoomMirror(s));
}
