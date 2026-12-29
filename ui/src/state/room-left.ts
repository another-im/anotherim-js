import type { JsonValue } from '../protocol/frames.js';
import { chatAcc, isClosedChat, roomOf } from '../protocol/model.js';
import { bookmarks, bookmarkJoined, roomRow } from './bookmarks.js';
import { chatActions } from './chat-actions.js';
import { destroyedRooms } from './destroyed-rooms.js';
import { mux } from './mux.js';
import { roomFollow } from './room-follow.js';
import { leavingHere, roomIn, roomsIn, setRoomIn, setRoomsIn, type RoomIn } from './rooms-in.js';
import type { Store } from './store.js';

/**
 * A room left on another device of the account closes here too.
 *
 * What says so is the room's XEP-0402 bookmark: a leave turns its autojoin
 * off, or takes the bookmark away, and libtacky then leaves the room on
 * every device. The row stayed, though: which chats are closed is each
 * device's own (`chatlist close`). So the rooms we were in with autojoin on
 * are kept on this device (state/rooms-in.ts), over restarts, and:
 *
 * - autojoin off in the bookmark of one of them, whether told now or found
 *   in the list read at the next connect: its chat is closed;
 * - its bookmark removed, told while we run: the same, and our MUC/Sub
 *   subscription ends as with a leave here (`RoomFollow.left`), for the
 *   client that left knows nothing of it. Missing from a whole list is no
 *   leave: a client or a server may have rewritten the bookmarks;
 * - `mux <Left>` with the reason `left` and no leave of ours: the service
 *   says that another device of the account left the MUX room. Its lobby and
 *   channels are closed;
 * - autojoin on again for one closed here for that: its chat is back.
 *
 * As with any closed chat the history stays, and a new message brings it
 * back. If it is the chat on screen its pane closes and no other chat opens
 * in its place, which would mark that one read with nobody there.
 *
 * Not closed: a room the user left on this device with Leave (it says so
 * first, `leavingHere`), one destroyed (its chat says so), one still
 * followed while its bookmark stands ("Leave, keep following", and a leave
 * in another client that leaves our subscription: they look the same), and a
 * MUX room whose membership ended for any other reason. One left while this
 * device was off is among those: the service says then only that we are no
 * member.
 */

/** How long a leave is let settle: the subscription's end follows it, and a join may. */
export const SETTLE_MS = 2000;
/** How many such waits for libtacky to be out of the room itself. */
export const OUT_WAITS = 5;

const str = (v: JsonValue | undefined) => (typeof v === 'string' ? v : '');
const key = (acc: string, room: string) => `${acc}\u001f${room}`;

export class RoomLeft {
    #store: Store;
    #settleMs: number;
    #watching = false;
    /** The rooms being looked at (`#look`). */
    #looking = new Set<string>();
    /** The accounts being removed: nothing of theirs is kept any more. */
    #leaving = new Set<string>();

    constructor(store: Store, settleMs = SETTLE_MS) {
        this.#store = store;
        this.#settleMs = settleMs;
    }

    /** Close what other devices leave; the main window's. */
    watch(): void {
        if (this.#watching) return;
        this.#watching = true;
        const { backend, state } = this.#store;
        const bm = bookmarks(this.#store);
        destroyedRooms(this.#store);
        bm.subscribe(() => this.#scan());
        backend.on('bookmarks', 'Changed', (a) => {
            const acc = str(a.acc);
            const room = roomOf(str(a.jid));
            if (a.action === 'remove' && roomIn(acc, room) === 'on') void this.#look(acc, room, true);
        });
        backend.on('mux', 'Left', (a) => {
            const acc = str(a.acc);
            const room = roomOf(str(a.room)).toLowerCase();
            const s = this.#store.state;
            if (a.reason === 'left' && roomIn(acc, room) !== 'left' && !this.#leaving.has(acc)) return this.#muxLeft(acc, room);
            leavingHere(acc, room);
            for (const c of s.chats) if (c.mux_room?.toLowerCase() === room && chatAcc(c, s.activeAccount) === acc) leavingHere(acc, c.jid);
        });
        const ask = (acc: string) => {
            this.#leaving.delete(acc);
            bm.list(acc);
        };
        this.#store.onConnected((acc) => {
            ask(acc);
            this.#scan();
        });
        for (const [acc, conn] of Object.entries(state.connState)) if (conn === 'connected') ask(acc);
        this.#scan();
    }

    /** `acc` is being removed, or every account: what its rooms say on the way out is not kept. */
    forget(acc?: string): void {
        for (const a of acc === undefined ? Object.keys(this.#store.state.connState) : [acc]) this.#leaving.add(a);
    }

    /** Another device left the MUX room: its rows closed, to be back with their bookmarks. */
    #muxLeft(acc: string, room: string): void {
        const { chats, activeAccount } = this.#store.state;
        const rows = chats.filter((c) => c.groupchat && chatAcc(c, activeAccount) === acc && (roomOf(c.jid).toLowerCase() === room || roomOf(c.mux_room ?? '').toLowerCase() === room));
        setRoomsIn(acc, new Map(rows.map((c) => [c.jid, isClosedChat(c) ? null : 'shut'])));
        mux(this.#store).leftElsewhere(acc, room);
        for (const c of rows) if (!isClosedChat(c)) chatActions(this.#store).close(acc, c.jid, false);
    }

    #scan(): void {
        const bm = bookmarks(this.#store);
        for (const acc of Object.keys(this.#store.state.connState)) {
            if (this.#leaving.has(acc) || !bm.answered(acc)) continue;
            // Every change of a bookmark or of a room's state comes here, and an account may have hundreds: one read, one write.
            const kept = roomsIn(acc);
            const to = new Map<string, RoomIn | null>();
            const all = bm.peek(acc) ?? [];
            const has = new Set(all.map((b) => b.jid.toLowerCase()));
            // Left here and the bookmark gone with it: that leave is over.
            for (const [room, is] of kept) if (is === 'left' && !has.has(room)) to.set(room, null);
            for (const b of all) {
                const was = kept.get(b.jid.toLowerCase());
                if (!b.autojoin) {
                    if (was === 'on') void this.#look(acc, b.jid);
                    // Our own leave is in the bookmark now: a later one is told anew.
                    else if (was === 'left') to.set(b.jid, null);
                } else if (was === 'shut') {
                    to.set(b.jid, bookmarkJoined(b) ? 'on' : null);
                    this.#store.api.wire.chatlist.reopen({ acc, jid: `${b.jid}?join` }).catch(() => undefined);
                } else if (!was && bookmarkJoined(b)) to.set(b.jid, 'on');
            }
            setRoomsIn(acc, to);
        }
    }

    /** The room reads as left on another device: closed once that holds. */
    async #look(acc: string, room: string, removed = false): Promise<void> {
        const k = key(acc, room);
        if (this.#looking.has(k)) return;
        this.#looking.add(k);
        try {
            for (let i = 0; i < OUT_WAITS; i++) {
                await new Promise((r) => setTimeout(r, this.#settleMs));
                // Not connected: the next connect's list has it.
                if (this.#leaving.has(acc) || this.#store.state.connState[acc] !== 'connected') return;
                await bookmarks(this.#store).refresh(acc);
                if (!this.#gone(acc, room, removed)) return;
                const row = roomRow(this.#store, acc, room);
                if (row?.room_state === 'joined' || row?.room_state === 'joining') continue;
                const follow = roomFollow(this.#store);
                let followed = await follow.stillFollowed(acc, room);
                // Joined again, or left here, while that was asked.
                if (!this.#gone(acc, room, removed)) return;
                // With its bookmark gone nobody keeps following it: the subscription goes too.
                if (followed && !bookmarks(this.#store).find(acc, room) && !follow.isMux(acc, room)) {
                    follow.left(acc, room);
                    followed = false;
                }
                const now = roomRow(this.#store, acc, room);
                const close = !!now && !isClosedChat(now) && !followed && !destroyedRooms(this.#store).get(acc, room);
                setRoomIn(acc, room, close ? 'shut' : null);
                if (close) chatActions(this.#store).close(acc, now.jid, false);
                return;
            }
        } finally {
            this.#looking.delete(k);
        }
    }

    /** Whether the room is one we were in whose bookmark no longer joins it. */
    #gone(acc: string, room: string, removed: boolean): boolean {
        if (this.#leaving.has(acc) || roomIn(acc, room) !== 'on') return false;
        const b = bookmarks(this.#store).find(acc, room);
        return b ? !b.autojoin : removed;
    }
}

export function roomLeft(store: Store): RoomLeft {
    return store.feature('room-left', (s) => new RoomLeft(s));
}
