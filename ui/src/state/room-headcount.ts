import type { Store } from './store.js';
import type { JsonValue } from '../protocol/frames.js';
import { Observable } from './observable.js';
import { blocking } from './blocking.js';
import { MucRoom, memberTotals, occupantIgnored } from './muc-room.js';
import { roomOf, type Occupant } from '../protocol/model.js';
import { t, tn } from '../i18n/index.js';

/*
 * What the open room's header shows of it: its subject (`roomSubtitle`),
 * and on its People button who is in it now (`here`). One room is watched
 * at a time -- the open one; asking for another drops the last -- through
 * its own `MucRoom`, so presence and the room's <Subject/> keep it
 * current while the chat is on screen, and `muc <RoomInfo>` its
 * description. `count` (every member: those here and the absent who
 * belong, `memberTotals`) is a MUX channel's fallback only; a plain room
 * shows no member count (the owner, 2026-12-14). The ignored (blocked)
 * are not counted, as the members pane sets them apart.
 */

/** What a room says of itself, for its header. */
export interface RoomAbout {
    /** XEP-0045 <subject/>; '' for none or not yet heard. */
    subject: string;
    /** muc#roominfo_description; '' for none or not yet described. */
    description: string;
    /** How many members the room has, not counting the ignored; null until known. */
    count: number | null;
    /** How many of them are in it now; null or absent until known (a room only described, not read). */
    online?: number | null;
    /**
     * How many can be reached and mentioned now (`memberTotals`): those
     * here and the subscribers away; null or absent until known.
     */
    active?: number | null;
}

/**
 * The line under a room's name (the owner, 2026-12-14): its subject, one
 * line (whitespace runs are one space), else "No topic set". Never a
 * member count: who is here is the People button's, and the members
 * pane's; a count of every member is not ours to know in every room (the
 * affiliation lists are an admin's), and a count of those here read as
 * one in 0.10.0-rc2.
 */
export function roomSubtitle(about: RoomAbout | null, _jid?: string): string {
    const subject = (about?.subject ?? '').replace(/\s+/g, ' ').trim();
    return subject || t('No topic set');
}

/**
 * Who is in a room now, each person once and the ignored not counted
 * (`memberTotals`' online), from a room's `MucRoom` state: the People
 * button's number, Room details' pill and the members pane's heading
 * alike; null with nobody listed.
 */
export function hereCount(occupants: readonly Occupant[], absent: readonly Occupant[], ignored: (o: Occupant) => boolean): number | null {
    return occupants.length ? memberTotals(occupants, absent, ignored).online : null;
}

/** The People button's tooltip: "12 here"; '' with nobody known. */
export function hereTip(here: number | null): string {
    return here ? tn('{n} here', '{n} here', here) : '';
}

/**
 * The People button's tooltip, for the number on it (the owner,
 * 2026-12-06): "18 active · 24 total", or just "24 members"
 * while how many can be reached is not known; '' with no count.
 */
export function membersTip(total: number | null, active: number | null): string {
    if (!total) return '';
    if (active === null) return tn('{n} member', '{n} members', total);
    return tn('{n} active · {total} total', '{n} active · {total} total', active, { total });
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
     * How many members `jid`'s room on `acc` has (`memberTotals`), not
     * counting the ignored; null until the room has said (or with nobody
     * listed, a room not joined, when the room's own
     * muc#roominfo_occupants stands in where it gave one). The first ask
     * for a room starts watching it.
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
        let online: number | null = null;
        let active: number | null = null;
        if (st.occupants.length || st.absent.length) {
            const list = blocking(this.#store).list(acc);
            const n = memberTotals(st.occupants, st.absent, (o) => occupantIgnored(o, room, list));
            count = n.total;
            online = n.online;
            active = n.active;
        }
        return { subject: st.subject, description: this.#info.description, count, online, active };
    }

    /**
     * Who is in `jid`'s room on `acc` now (`hereCount`), for the People
     * button; before the room lists anyone, the room's own
     * muc#roominfo_occupants where it gave one. Watches the room as
     * `about` does.
     */
    here(acc: string, jid: string): number | null {
        const room = roomOf(jid);
        if (!acc || !room) return null;
        if (`${acc} ${room}` !== this.#key) this.about(acc, jid);
        const st = this.#muc!.state;
        const list = blocking(this.#store).list(acc);
        return hereCount(st.occupants, st.absent, (o) => occupantIgnored(o, room, list)) ?? this.#info.occupants;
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
        let last = '0 0 0';
        let subject = '';
        muc.subscribe((s) => {
            // Only a change of the numbers (the subscribers' among them) or the subject is news to the header.
            const n = `${s.occupants.length} ${s.absent.length} ${s.absent.filter((o) => o.subscribed === true).length}`;
            if (n === last && s.subject === subject) return;
            last = n;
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
