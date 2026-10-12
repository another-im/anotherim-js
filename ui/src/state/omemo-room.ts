import type { JsonValue } from '../protocol/frames.js';
import type { OmemoMemberKeys, OmemoUnreachableMember } from '../protocol/generated/api.js';
import { roomOf } from '../protocol/model.js';
import type { Store } from './store.js';
import { t } from '../i18n/index.js';

/**
 * What OMEMO can do in one room, as the header's padlock, the room's "not
 * encrypted" line and its Encryption information window draw it: libtacky's
 * `OmemoRoomStatus` (XEP-0384 §5.7). A room can use OMEMO when it is
 * members-only and non-anonymous, and it is then on by default, as a 1:1
 * chat is (Conversations does the same); the user may switch it off, and on
 * again, only while the room is eligible.
 */
export interface OmemoRoomState {
    known: boolean;
    /** The room can use OMEMO: `reasons` is empty. */
    eligible: boolean;
    /** A message to the room goes out encrypted. */
    enabled: boolean;
    /** Why it cannot: `unknown`, `not_members_only`, `anonymous`. */
    reasons: string[];
    /**
     * The members a message is encrypted to besides our own devices, each
     * with their keys counted by trust: those needing attention first, then
     * by JID (libtacky 1.0.0-alpha10; until then bare JIDs, which still read).
     */
    members: OmemoMemberKeys[];
    /** How many of `members` need attention. */
    attention: number;
    /** Whether there is a switch to show: the room can use OMEMO, or it is on. */
    offered: boolean;
    /** `complete`, `partial`, `presence`, `pending` or `none`. */
    memberList: string;
    /** `v2`, `legacy`, or "" before a message went out. */
    profile: string;
    /** Who stopped the last send that failed closed; empty once one has gone out. */
    unreachable: OmemoUnreachableMember[];
}

const UNKNOWN: OmemoRoomState = {
    known: false,
    eligible: false,
    enabled: false,
    reasons: [],
    members: [],
    attention: 0,
    offered: false,
    memberList: 'none',
    profile: '',
    unreachable: [],
};

/** A `room_status` reply or `<RoomStatus>` payload, as the state the views read. */
export function roomStateFrom(raw: unknown): OmemoRoomState {
    const r = (raw ?? {}) as Record<string, unknown>;
    const reasons = strings(r.reasons);
    const eligible = r.eligible === undefined ? reasons.length === 0 : truthy(r.eligible);
    const members = membersFrom(r.members);
    return {
        known: true,
        eligible,
        enabled: eligible && truthy(r.enabled),
        reasons,
        members,
        attention: r.attention === undefined ? members.filter((m) => m.attention).length : Number(r.attention) || 0,
        offered: r.offered === undefined ? eligible || truthy(r.enabled) : truthy(r.offered),
        memberList: typeof r.member_list === 'string' && r.member_list ? r.member_list : 'none',
        profile: typeof r.profile === 'string' ? r.profile : '',
        unreachable: unreachableFrom(r.unreachable),
    };
}

/** `OmemoRoomStatus.members`: OmemoMemberKeys entries, or a bare JID as before 1.0.0-alpha10. */
export function membersFrom(raw: unknown): OmemoMemberKeys[] {
    if (!Array.isArray(raw)) return [];
    const n = (v: unknown) => Number(v) || 0;
    return raw
        .map((m): OmemoMemberKeys => {
            if (typeof m === 'string') {
                return { jid: m, keys: 0, trusted: 0, undecided: 0, untrusted: 0, compromised: 0, attention: false, reason: '' };
            }
            const r = (m ?? {}) as Record<string, unknown>;
            return {
                jid: String(r.jid ?? ''),
                keys: n(r.keys),
                trusted: n(r.trusted),
                undecided: n(r.undecided),
                untrusted: n(r.untrusted),
                compromised: n(r.compromised),
                attention: truthy(r.attention),
                reason: String(r.reason ?? ''),
            };
        })
        .filter((m) => m.jid);
}

export function unreachableFrom(raw: unknown): OmemoUnreachableMember[] {
    if (!Array.isArray(raw)) return [];
    return raw
        .map((m) => (m ?? {}) as Record<string, unknown>)
        .map((m) => ({ jid: String(m.jid ?? ''), reason: String(m.reason ?? '') }))
        .filter((m) => m.jid);
}

/** Why one member stopped a send (`OmemoUnreachableMember.reason`), in words. */
export function unreachableReason(reason: string): string {
    switch (reason) {
        case 'no_devices':
            return t('no device with OMEMO keys');
        case 'no_common_profile':
            return t('no OMEMO version in common with the other members');
        case 'no_usable_device':
            return t('no device that can be used: trust one of their keys');
        case 'downgrade':
            return t('their OMEMO 2 keys are missing');
        default:
            return t('no usable OMEMO keys');
    }
}

/**
 * Every room's OMEMO status, keyed by the room's bare JID (the chat list's
 * `?join` cut off). Asked with `omemo room_status` on first use and kept
 * current by `<RoomStatus>`; `<Enabled>` and `<MembersUnreachable>` patch
 * it at once, ahead of the status that follows them. Nothing is drawn
 * until it is known. A read that fails leaves the room unknown, so no
 * padlock claims anything.
 */
export class OmemoRooms {
    #store: Store;
    #state = new Map<string, OmemoRoomState>();
    #reading = new Map<string, number>();
    #gen = 0;
    #listeners = new Set<() => void>();

    constructor(store: Store) {
        this.#store = store;
        const on = (name: string, fn: (acc: string, room: string, args: Record<string, JsonValue>) => void) =>
            store.backend.on('omemo', name, (args) => {
                const acc = String(args.acc ?? '');
                const room = roomOf(String(args.jid ?? ''));
                if (acc && room) fn(acc, room, args);
            });
        on('RoomStatus', (acc, room, args) => {
            this.#reading.delete(key(acc, room));
            this.#set(acc, room, roomStateFrom(args.status));
        });
        // Only for a room this already knows: <Enabled> also speaks of 1:1 chats.
        on('Enabled', (acc, room, args) => {
            const was = this.#state.get(key(acc, room));
            if (!was?.known) return;
            // On means eligible too; off may be either, and <RoomStatus> follows to say which.
            const on = truthy(args.value);
            this.#set(acc, room, { ...was, enabled: on, eligible: on || was.eligible });
        });
        on('MembersUnreachable', (acc, room, args) => {
            const was = this.#state.get(key(acc, room)) ?? { ...UNKNOWN };
            this.#set(acc, room, { ...was, unreachable: unreachableFrom(args.members) });
            if (!was.known) this.get(acc, room);
        });
        store.onConnected((acc) => {
            for (const k of [...this.#state.keys(), ...this.#reading.keys()]) {
                if (!k.startsWith(`${acc}\n`)) continue;
                this.#state.delete(k);
                this.#reading.delete(k);
            }
            this.#changed();
        });
    }

    subscribe(fn: () => void): () => void {
        this.#listeners.add(fn);
        return () => this.#listeners.delete(fn);
    }

    /** The room's status, asked for on first use; `jid` may carry the chat list's `?join`. */
    get(acc: string, jid: string): OmemoRoomState {
        const room = roomOf(jid);
        if (!acc || !room) return UNKNOWN;
        const k = key(acc, room);
        const s = this.#state.get(k);
        if (s?.known) return s;
        if (!this.#reading.has(k)) {
            const gen = ++this.#gen;
            this.#reading.set(k, gen);
            this.#store.api.omemoRoomStatus(acc, room).then(
                (st) => {
                    if (this.#reading.get(k) !== gen) return;
                    this.#reading.delete(k);
                    const now = roomStateFrom(st);
                    // An unreachable list that came while the read was out stands.
                    const was = this.#state.get(k);
                    if (was?.unreachable.length && !now.unreachable.length) now.unreachable = was.unreachable;
                    this.#set(acc, room, now);
                },
                () => undefined,
            );
        }
        return s ?? UNKNOWN;
    }

    /**
     * The user's switch (the room's Encryption information window): applied
     * at once and confirmed by `<RoomStatus>`. Turning it on is only offered
     * while the room is eligible, since tacky refuses it otherwise.
     */
    setEnabled(acc: string, jid: string, on: boolean): void {
        const room = roomOf(jid);
        const s = this.get(acc, room);
        if (on && !s.eligible) return;
        this.#reading.delete(key(acc, room));
        this.#set(acc, room, { ...s, known: true, enabled: on });
        this.#store.api.omemoSetEnabled(acc, room, on);
    }

    #set(acc: string, room: string, s: OmemoRoomState): void {
        this.#state.set(key(acc, room), s);
        this.#changed();
    }

    #changed(): void {
        for (const fn of [...this.#listeners]) fn();
    }
}

function strings(v: unknown): string[] {
    return Array.isArray(v) ? v.map((x) => String(x)).filter(Boolean) : [];
}

function truthy(v: unknown): boolean {
    return v === true || v === 1 || v === '1' || v === 'true';
}

function key(acc: string, room: string): string {
    return `${acc}\n${room}`;
}

/** The store's one `OmemoRooms`. */
export function omemoRooms(store: Store): OmemoRooms {
    return store.feature('omemo-room', (s) => new OmemoRooms(s));
}
