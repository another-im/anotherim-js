import type { Store } from './store.js';
import type { JsonValue } from '../protocol/frames.js';
import { Observable } from './observable.js';
import { blocking } from './blocking.js';
import { MucRoom, memberCount, occupantIgnored } from './muc-room.js';
import { roomOf } from '../protocol/model.js';
import { tn } from '../i18n/index.js';

/*
 * What the open room's header says of it (the user, 2026-10-25: "In room we
 * may show the description or what do we have in room metadata; if no
 * description/etc we can show here count of members"): its subject, else
 * its description (disco#info muc#roominfo_description, `muc room_info`),
 * else how many are in it. One room is watched at a time -- the open one;
 * asking for another drops the last -- through its own `MucRoom`, so
 * presence and the room's <Subject/> keep it current while the chat is on
 * screen, and `muc <RoomInfo>` its description. The ignored (blocked) are
 * not counted, as the members pane sets them apart.
 */

/** What a room says of itself, for its header. */
export interface RoomAbout {
    /** XEP-0045 <subject/>; '' for none or not yet heard. */
    subject: string;
    /** muc#roominfo_description; '' for none or not yet described. */
    description: string;
    /** How many are in, not counting the ignored; null until known. */
    count: number | null;
}

/**
 * The line under a room's name: its subject, else its description, else
 * "{n} members", else its bare address. Whitespace runs are one space, so
 * a subject of several lines reads as one.
 */
export function roomSubtitle(about: RoomAbout | null, jid: string): string {
    const one = (s: string) => s.replace(/\s+/g, ' ').trim();
    const subject = one(about?.subject ?? '');
    if (subject) return subject;
    const description = one(about?.description ?? '');
    if (description) return description;
    const n = about?.count;
    if (typeof n === 'number' && n > 0) return tn('{n} member', '{n} members', n);
    return roomOf(jid);
}

export class RoomHeadcount extends Observable {
    #store: Store;
    #key = '';
    #muc: MucRoom | null = null;
    #info: { description: string; occupants: number | null } = { description: '', occupants: null };
    #off: (() => void) | null = null;
    #gen = 0;

    constructor(store: Store) {
        super();
        this.#store = store;
        blocking(store).subscribe(() => this.#muc && this.changed());
    }

    /**
     * How many are in `jid`'s room on `acc`, not counting the ignored; null
     * until the room has said (or with nobody listed, a room not joined,
     * when the room's own muc#roominfo_occupants stands in where it gave
     * one). The first ask for a room starts watching it.
     */
    count(acc: string, jid: string): number | null {
        return this.about(acc, jid)?.count ?? null;
    }

    /** The room's subject, description and headcount; null without an account or a room. */
    about(acc: string, jid: string): RoomAbout | null {
        const room = roomOf(jid);
        if (!acc || !room) return null;
        const key = `${acc} ${room}`;
        if (key !== this.#key) this.#watch(key, acc, room);
        const st = this.#muc!.state;
        let count: number | null = this.#info.occupants;
        if (st.occupants.length) {
            const list = blocking(this.#store).list(acc);
            count = memberCount(st.occupants, (o) => occupantIgnored(o, room, list));
        }
        return { subject: st.subject, description: this.#info.description, count };
    }

    /** Stop watching (the store going, a test). */
    dispose(): void {
        this.#muc?.dispose();
        this.#muc = null;
        this.#off?.();
        this.#off = null;
        this.#key = '';
        this.#gen++;
    }

    #watch(key: string, acc: string, room: string): void {
        this.dispose();
        this.#key = key;
        this.#info = { description: '', occupants: null };
        const muc = new MucRoom(this.#store, acc, room);
        this.#muc = muc;
        // It starts empty, and the refresh below empties it again: no news, and none mid-render.
        let last = 0;
        let subject = '';
        muc.subscribe((s) => {
            // Only a change of the number or the subject is news to the header.
            if (s.occupants.length === last && s.subject === subject) return;
            last = s.occupants.length;
            subject = s.subject;
            this.changed();
        });
        const gen = this.#gen;
        const take = (info: unknown) => {
            if (gen !== this.#gen || !info || typeof info !== 'object') return;
            const i = info as { fetched?: boolean; description?: string; occupants?: number | null };
            if (i.fetched === false) return;
            const description = typeof i.description === 'string' ? i.description : '';
            const occupants = typeof i.occupants === 'number' ? i.occupants : null;
            if (description === this.#info.description && occupants === this.#info.occupants) return;
            this.#info = { description, occupants };
            this.changed();
        };
        // The room describes itself on joining and after a configuration change.
        this.#off = this.#store.backend.on('muc', 'RoomInfo', (a: Record<string, JsonValue>) => {
            if (String(a.acc ?? '') === acc && String(a.jid ?? '') === room) take(a.info);
        });
        void this.#store.backend.request<unknown>('muc', 'room_info', { acc, jid: room }).then(take, () => undefined);
        blocking(this.#store).ensure(acc);
        muc.refresh();
    }
}

export function roomHeadcount(store: Store): RoomHeadcount {
    return store.feature('room-headcount', (s) => new RoomHeadcount(s));
}
