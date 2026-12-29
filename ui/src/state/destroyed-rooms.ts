import type { JsonValue } from '../protocol/frames.js';
import { roomOf } from '../protocol/model.js';
import { Observable } from './observable.js';
import { strangersWords } from './strangers-words.js';
import type { Store } from './store.js';

/**
 * A room that is no more: destroyed while we were in it, by us or another
 * owner (`muc <Destroyed>`, XEP-0045 10.9, with the alternate venue its
 * owner named), or found gone when libtacky went to join it by itself
 * (`muc <Gone>`: an autojoin bookmark left behind by a
 * destroy; the pinned libtacky may not send it, and then only `<Destroyed>`
 * marks a room). libtacky does not join it on its own -- it
 * clears the bookmark's autojoin on a destroy, and joining it would make it
 * again, empty -- so the room's chat says so over the composer and offers
 * Remove and, where named, the new room (views/room-gate.ts), and the row
 * menu and the header say "This room was destroyed". Kept for the session: a join that gets in (the user's own,
 * which makes the room anew) clears it.
 */
export interface DestroyedRoom {
    /** The room its owner pointed to (the destroy's `jid`), '' for none. */
    altRoom: string;
    /** The destroy's reason, '' for none. */
    reason: string;
}

const key = (acc: string, jid: string) => `${acc}\n${roomOf(jid).toLowerCase()}`;
const str = (v: JsonValue | undefined) => (typeof v === 'string' ? v : '');

export class DestroyedRooms extends Observable {
    #rows = new Map<string, DestroyedRoom>();

    constructor(store: Store) {
        super();
        store.backend.on('muc', 'Destroyed', (a) =>
            this.#mark(str(a.acc), str(a.jid), { altRoom: roomOf(str(a.altRoom)), reason: strangersWords(str(a.reason)) }),
        );
        store.backend.on('muc', 'Gone', (a) => this.#mark(str(a.acc), str(a.jid), { altRoom: '', reason: '' }));
        store.backend.on('muc', 'Joined', (a) => this.forget(str(a.acc), str(a.jid)));
    }

    /** The room's end, if it is destroyed; its chat JID or its bare JID. */
    get(acc: string, jid: string): DestroyedRoom | undefined {
        return acc && jid ? this.#rows.get(key(acc, jid)) : undefined;
    }

    forget(acc: string, jid: string): void {
        if (this.#rows.delete(key(acc, jid))) this.changed();
    }

    #mark(acc: string, jid: string, row: DestroyedRoom): void {
        if (!acc || !jid) return;
        // A <Gone> after a <Destroyed> keeps the venue the destroy named.
        const before = this.#rows.get(key(acc, jid));
        this.#rows.set(key(acc, jid), before && !row.altRoom ? before : row);
        this.changed();
    }
}

export function destroyedRooms(store: Store): DestroyedRooms {
    return store.feature('destroyed-rooms', (s) => new DestroyedRooms(s));
}
