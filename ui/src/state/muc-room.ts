import type { JsonValue } from '../protocol/frames.js';
import type { Occupant, OccupantCaps } from '../protocol/model.js';
import type { Store } from './store.js';
import { roomOf } from '../protocol/model.js';
import { reason } from './reason.js';
import { t } from '../i18n/index.js';

/** The four buckets the page groups people into; `none` and '' are the same thing. */
export type OccupantGroup = 'moderator' | 'participant' | 'visitor' | 'other';

export function groupOf(role = ''): OccupantGroup {
    return role === 'moderator' || role === 'participant' || role === 'visitor' ? role : 'other';
}

const RANK: Record<OccupantGroup, number> = { moderator: 0, participant: 1, visitor: 2, other: 3 };

/**
 * Role, then nick without case -- so "alice" and "Bob" read as one list --
 * then nick exactly, so the order is total (`MucRoomModel::compare`).
 */
export function compareOccupants(a: Occupant, b: Occupant): number {
    const g = RANK[groupOf(a.role)] - RANK[groupOf(b.role)];
    if (g) return g;
    const al = a.nick.toLowerCase();
    const bl = b.nick.toLowerCase();
    if (al !== bl) return al < bl ? -1 : 1;
    return a.nick < b.nick ? -1 : a.nick > b.nick ? 1 : 0;
}

/** Whether a filter lets an occupant through: nick or real JID, without case. */
export function occupantMatches(o: Occupant, filter: string): boolean {
    const f = filter.toLowerCase();
    return !f || o.nick.toLowerCase().includes(f) || (o.jid ?? '').toLowerCase().includes(f);
}

/** True when tacky's caps let this account do anything at all to them. */
export function canModerate(caps: Partial<OccupantCaps> | undefined): boolean {
    return Object.values(caps ?? {}).some((v) => v === true);
}

/**
 * The members pane's sections, in its order (the user, 2026-10-20, after
 * Fluux's: "i do like this members list design"): the roles, then the
 * people this account blocks, dimmed at the bottom whatever their role.
 */
export type MemberSection = OccupantGroup | 'ignored';

export interface MemberSectionRows {
    section: MemberSection;
    occupants: Occupant[];
}

const SECTION_ORDER: MemberSection[] = ['moderator', 'participant', 'visitor', 'other', 'ignored'];

/**
 * Whether an occupant is someone this account blocks (XEP-0191): by the
 * real JID where the room gives it, or by the occupant's own `room/nick`
 * where that is what was blocked. A semi-anonymous room's occupant with
 * neither on the list is not.
 */
export function occupantIgnored(o: Occupant, room: string, blocked: readonly string[]): boolean {
    if (!blocked.length) return false;
    const real = (o.jid ?? '').split('/')[0]!;
    return (!!real && blocked.includes(real)) || (!!room && !!o.nick && blocked.includes(`${room}/${o.nick}`));
}

/**
 * The occupants (already in page order, `compareOccupants`) cut into the
 * pane's sections: only the non-empty ones, each keeping that order, so our
 * own row sits among the others by nick as the design has "You".
 */
export function memberSections(occupants: readonly Occupant[], ignored: (o: Occupant) => boolean): MemberSectionRows[] {
    const by = new Map<MemberSection, Occupant[]>();
    for (const o of occupants) {
        const key: MemberSection = ignored(o) ? 'ignored' : groupOf(o.role);
        const rows = by.get(key);
        if (rows) rows.push(o);
        else by.set(key, [o]);
    }
    return SECTION_ORDER.filter((k) => by.has(k)).map((section) => ({ section, occupants: by.get(section)! }));
}

/** The header's count beside the People button: everyone in the room but the ignored. */
export function memberCount(occupants: readonly Occupant[], ignored: (o: Occupant) => boolean): number {
    let n = 0;
    for (const o of occupants) if (!ignored(o)) n++;
    return n;
}

export interface RoomState {
    /** Everyone, in page order (`compareOccupants`). */
    occupants: Occupant[];
    subject: string;
    myNick: string;
    joined: boolean;
}

/**
 * One room as its details page sees it: `MucRoomModel.cpp`, made per sheet
 * and disposed with it.
 *
 * Everything is keyed by the room's bare JID -- the chat list's `?join` is
 * its mark for a room, and the muc module would find nothing under it. Four
 * reads fill it; presence keeps it current; `Joined` means ask again (tacky
 * records the join before it says so), `Left` and `Destroyed` empty it.
 *
 * Moderation goes out as requests, because the room answers by presence and
 * an error reply is the only word of a refusal; room-wide chores are
 * notifies.
 */
export class MucRoom {
    readonly room: string;
    #store: Store;
    #acc: string;
    #state: RoomState = { occupants: [], subject: '', myNick: '', joined: false };
    #listeners = new Set<(s: RoomState) => void>();
    #off: Array<() => void> = [];
    #gen = 0;
    /** Told about a moderation action the room refused: (what, why). */
    onActionFailed: (action: string, message: string) => void = () => {};

    constructor(store: Store, acc: string, jid: string) {
        this.#store = store;
        this.#acc = acc;
        this.room = roomOf(jid);
        const mine = (args: Record<string, JsonValue>) =>
            String(args.acc ?? '') === this.#acc && String(args.jid ?? '') === this.room;
        const on = (name: string, fn: (args: Record<string, JsonValue>) => void) =>
            this.#off.push(store.backend.on('muc', name, (args) => mine(args) && fn(args)));
        on('Presence', (a) => {
            const occ = (a.occupant ?? {}) as unknown as Occupant;
            this.#upsert({ ...occ, nick: occ.nick || String(a.nick ?? '') });
        });
        on('Unavailable', (a) => this.#drop(String(a.nick ?? '')));
        on('NickChanged', (a) => {
            // The new nick arrives as its own presence; this only retires the
            // old row, and takes our own nick with it when the change was ours.
            if (a.self === true || a.self === 1 || a.self === '1') this.#patch({ myNick: String(a.newNick ?? '') });
            this.#drop(String(a.oldNick ?? ''));
        });
        on('Joined', () => this.refresh());
        on('Left', () => this.#clear());
        on('Destroyed', () => this.#clear());
        on('Subject', (a) => this.#patch({ subject: String(a.subject ?? '') }));
        this.#off.push(store.onConnected((acc) => acc === this.#acc && this.refresh()));
    }

    get state(): RoomState {
        return this.#state;
    }

    /** Our own row, if the room lists us. */
    get me(): Occupant | undefined {
        const nick = this.#state.myNick;
        return nick ? this.#state.occupants.find((o) => o.nick === nick) : undefined;
    }

    /** `room@muc/nick`: whom an occupant's avatar is asked for. '' without a nick. */
    occupantJid(nick: string): string {
        return nick ? `${this.room}/${nick}` : '';
    }

    groupCounts(): Record<OccupantGroup, number> {
        const counts: Record<OccupantGroup, number> = { moderator: 0, participant: 0, visitor: 0, other: 0 };
        for (const o of this.#state.occupants) counts[groupOf(o.role)]++;
        return counts;
    }

    subscribe(fn: (s: RoomState) => void): () => void {
        this.#listeners.add(fn);
        return () => this.#listeners.delete(fn);
    }

    dispose(): void {
        for (const fn of this.#off) fn();
        this.#off = [];
        this.#listeners.clear();
        this.#gen++;
    }

    refresh(): void {
        this.#clear();
        if (!this.#acc || !this.room) return;
        const gen = this.#gen;
        const args = { acc: this.#acc, jid: this.room };
        const ask = <T>(method: string, apply: (v: T) => void) =>
            this.#store.backend.request<T>('muc', method, args).then(
                (v) => gen === this.#gen && apply(v),
                () => undefined,
            );
        void ask<Occupant[]>('occupants', (v) =>
            this.#patch({ occupants: [...(Array.isArray(v) ? v : [])].sort(compareOccupants) }),
        );
        void ask<string>('get_subject', (v) => this.#patch({ subject: String(v ?? '') }));
        void ask<string>('my_nick', (v) => this.#patch({ myNick: String(v ?? '') }));
        void ask<boolean>('is_joined', (v) => this.#patch({ joined: v === true || (v as unknown) === 1 }));
    }

    // -- moderation: requests, refused by an error reply -----------------

    kick(nick: string, why = ''): void {
        if (nick) this.#action(t('Kick'), 'kick', { nick, ...(why ? { reason: why } : {}) });
    }

    setRole(nick: string, role: 'moderator' | 'participant' | 'visitor', why = ''): void {
        if (nick) this.#action(t('Role change'), 'role', { nick, role, ...(why ? { reason: why } : {}) });
    }

    /**
     * Against a real JID, which a semi-anonymous room withholds -- without one
     * there is nothing to send. An affiliation outlives the nick it was set
     * on, which is what makes a ban a ban and a kick only a kick.
     */
    setAffiliation(target: string, affiliation: 'outcast' | 'member' | 'none', why = ''): void {
        if (target) this.#action(t('Affiliation change'), 'affiliation', { target, affiliation, ...(why ? { reason: why } : {}) });
    }

    destroyRoom(why = ''): void {
        this.#action(t('Destroy room'), 'destroy_room', why ? { reason: why } : {});
    }

    // -- room chores: notifies -------------------------------------------

    invite(to: string, why = ''): void {
        if (to) this.#notify('muc', 'invite', { to, ...(why ? { reason: why } : {}) });
    }

    setSubject(body: string): void {
        this.#notify('muc', 'subject', { body });
    }

    requestVoice(): void {
        this.#notify('muc', 'request_voice', {});
    }

    /** Kept in the bookmark, so the next join uses it too. */
    changeNick(nick: string): void {
        if (nick) this.#notify('bookmarks', 'nick', { nick });
    }

    #action(label: string, method: string, extra: Record<string, JsonValue>): void {
        if (!this.#acc || !this.room) return;
        this.#store.backend
            .request('muc', method, { acc: this.#acc, jid: this.room, ...extra })
            .catch((err: unknown) => this.onActionFailed(label, reason(err)));
    }

    #notify(module: string, method: string, extra: Record<string, JsonValue>): void {
        if (!this.#acc || !this.room) return;
        this.#store.backend.notify(module, method, { acc: this.#acc, jid: this.room, ...extra });
    }

    /** A role change moves a row between groups, so it is dropped by nick and placed afresh. */
    #upsert(o: Occupant): void {
        if (!o.nick) return;
        const rest = this.#state.occupants.filter((x) => x.nick !== o.nick);
        this.#patch({ occupants: [...rest, o].sort(compareOccupants) });
    }

    #drop(nick: string): void {
        if (!this.#state.occupants.some((o) => o.nick === nick)) return;
        this.#patch({ occupants: this.#state.occupants.filter((o) => o.nick !== nick) });
    }

    #clear(): void {
        this.#gen++;
        this.#patch({ occupants: [], subject: '', myNick: '', joined: false });
    }

    #patch(part: Partial<RoomState>): void {
        this.#state = { ...this.#state, ...part };
        for (const fn of [...this.#listeners]) fn(this.#state);
    }
}
