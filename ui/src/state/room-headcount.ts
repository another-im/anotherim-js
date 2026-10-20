import type { Store } from './store.js';
import { Observable } from './observable.js';
import { blocking } from './blocking.js';
import { MucRoom, memberCount, occupantIgnored } from './muc-room.js';
import { roomOf } from '../protocol/model.js';

/*
 * The count beside a room's People button (the user, 2026-10-20, after
 * Fluux's header: the people icon with "7" beside it). One room is watched
 * at a time -- the open one; asking for another drops the last -- through
 * its own `MucRoom`, so presence keeps the number current while the chat is
 * on screen. The ignored (blocked) are not counted, as the members pane
 * sets them apart.
 */
export class RoomHeadcount extends Observable {
    #store: Store;
    #key = '';
    #muc: MucRoom | null = null;

    constructor(store: Store) {
        super();
        this.#store = store;
        blocking(store).subscribe(() => this.#muc && this.changed());
    }

    /**
     * How many are in `jid`'s room on `acc`, not counting the ignored; null
     * until the room has said (or with nobody listed, a room not joined).
     * The first ask for a room starts watching it.
     */
    count(acc: string, jid: string): number | null {
        const room = roomOf(jid);
        if (!acc || !room) return null;
        const key = `${acc} ${room}`;
        if (key !== this.#key) this.#watch(key, acc, room);
        const st = this.#muc!.state;
        if (!st.occupants.length) return null;
        const list = blocking(this.#store).list(acc);
        return memberCount(st.occupants, (o) => occupantIgnored(o, room, list));
    }

    /** Stop watching (the store going, a test). */
    dispose(): void {
        this.#muc?.dispose();
        this.#muc = null;
        this.#key = '';
    }

    #watch(key: string, acc: string, room: string): void {
        this.#muc?.dispose();
        this.#key = key;
        const muc = new MucRoom(this.#store, acc, room);
        this.#muc = muc;
        // It starts empty, and the refresh below empties it again: no news, and none mid-render.
        let last = 0;
        muc.subscribe((s) => {
            // Only a change of the number is news to the header.
            if (s.occupants.length === last) return;
            last = s.occupants.length;
            this.changed();
        });
        blocking(this.#store).ensure(acc);
        muc.refresh();
    }
}

export function roomHeadcount(store: Store): RoomHeadcount {
    return store.feature('room-headcount', (s) => new RoomHeadcount(s));
}
