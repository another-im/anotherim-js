import type { JsonValue } from '../protocol/frames.js';
import type { OmemoMemberKeys, OmemoUnreachableMember } from '../protocol/generated/api.js';
import { roomOf, sameChat, type ChatEntry, type Message } from '../protocol/model.js';
import { isClearChannel, isLobby } from '../protocol/mux.js';
import type { Store } from './store.js';
import { t } from '../i18n/index.js';
import { mailChats } from './chatmail.js';
import { omemoChats } from './omemo-chat.js';
import { gatewayChats, type GatewayChat } from './gateway-chat.js';
import { wireBool } from '../protocol/coerce.js';
import { Observable } from './observable.js';
import { accChatKey, dropAccount, onAccountRemoved } from './per-account.js';
import { buildProtocols } from './build-protocols.js';

/**
 * What OMEMO can do in one room, as the header's padlock, the room's "not
 * encrypted" line and its Encryption information window draw it: libtacky's
 * `OmemoRoomStatus` (XEP-0384 §5.7). A room can use OMEMO when it is
 * members-only and non-anonymous, and it is then on by default, as a 1:1
 * chat is (Conversations does the same); the user may switch it off, and on
 * again, only while the room is eligible.
 */
/**
 * One member's keys, and whether the member is a guest of a MUX channel
 * (libtacky's `guest`, from the service's mark: an anonymous account whose
 * fresh keys are encrypted to without asking, never one needing action).
 */
export type MemberKeys = OmemoMemberKeys;

export interface OmemoRoomState {
    /**
     * The room has not said yet what it is (the reason `unknown`: this device
     * has not heard it), so nothing is known of its encryption (`known` false,
     * whatever `enabled` libtacky gives with it): what is written waits.
     */
    waiting: boolean;
    /**
     * The user switched encryption off here, and the room has not said yet
     * what it is: his switch stands meanwhile (`known`, not `enabled`), as
     * libtacky writes there in the clear at once.
     */
    off: boolean;
    known: boolean;
    /**
     * A MUX channel other than its lobby (libtacky's `channel`): always
     * encrypted, nothing to switch off.
     */
    channel: boolean;
    /** The room can use OMEMO: `reasons` is empty. */
    eligible: boolean;
    /** A message to the room goes out encrypted. */
    enabled: boolean;
    /**
     * On although the room can no longer use OMEMO: messages were encrypted
     * here before (libtacky's `chat_state` reason `room_was_encrypted`), so
     * what is written fails until the user turns encryption off.
     */
    held: boolean;
    /** Why it cannot: `unknown`, `not_members_only`, `anonymous`. */
    reasons: string[];
    /**
     * The members a message is encrypted to besides our own devices, each
     * with their keys counted by trust: those needing attention first, then
     * by JID (an older libtacky's bare JIDs still read).
     */
    members: MemberKeys[];
    /** How many of `members` need attention. */
    attention: number;
    /** Whether there is a switch to show: the room can use OMEMO, or it is on. */
    offered: boolean;
    /** `complete`, `partial`, `presence`, `pending` or `none`. */
    memberList: string;
    /** `v2`, `legacy`, or "" before a message went out. */
    profile: string;
    /**
     * The members the last send could not be encrypted to; empty once one
     * reached everyone.
     */
    unreachable: OmemoUnreachableMember[];
    /**
     * Whether that send went to the other members all the same (libtacky's
     * `unreachable_sent`, `<MembersUnreachable> -sent`): true,
     * they alone did not get it and its row says so; false, they stopped it.
     */
    unreachableSent: boolean;
}

const UNKNOWN: OmemoRoomState = {
    known: false,
    waiting: false,
    off: false,
    channel: false,
    eligible: false,
    enabled: false,
    held: false,
    reasons: [],
    members: [],
    attention: 0,
    offered: false,
    memberList: 'none',
    profile: '',
    unreachable: [],
    unreachableSent: false,
};

/** A Delta Chat group (state/chatmail.ts): always encrypted, by no device list of OMEMO's, nothing to switch. */
const BY_CHATMAIL: OmemoRoomState = { ...UNKNOWN, known: true, channel: true, enabled: true, reasons: ['chatmail'] };

/** A build without OMEMO: no room has it. */
const NOT_BUILT: OmemoRoomState = { ...UNKNOWN, known: true };

/** A `room_status` reply or `<RoomStatus>` payload, as the state the views read. */
export function roomStateFrom(raw: unknown): OmemoRoomState {
    const r = (raw ?? {}) as Record<string, unknown>;
    const reasons = strings(r.reasons);
    const eligible = r.eligible === undefined ? reasons.length === 0 : wireBool(r.eligible);
    const members = membersFrom(r.members);
    const channel = wireBool(r.channel);
    // A room that has not said what it is ("unknown") is neither encrypted nor refused yet: what is written waits.
    // A gateway's room is that before it says a word (`gateway`): never encrypted.
    const waiting = !channel && reasons.includes('unknown') && !reasons.includes('gateway');
    const held = !eligible && !channel && wireBool(r.enabled) && !waiting;
    return {
        known: !waiting,
        waiting,
        off: false,
        channel,
        eligible,
        // A MUX channel is on by libtacky's word alone, whatever the room says of itself just now.
        enabled: (eligible || held || channel) && wireBool(r.enabled),
        held,
        reasons,
        members,
        // A guest's fresh device never needs action (lane OM G2).
        attention: members.filter((m) => m.attention && !m.guest).length,
        offered: r.offered === undefined ? eligible || wireBool(r.enabled) : wireBool(r.offered),
        memberList: typeof r.member_list === 'string' && r.member_list ? r.member_list : 'none',
        profile: typeof r.profile === 'string' ? r.profile : '',
        unreachable: unreachableFrom(r.unreachable),
        unreachableSent: wireBool(r.unreachable_sent),
    };
}

/**
 * Why OMEMO can never work in the room as it is now, as one short line, or
 * '' when it can or that is not known yet: a room anyone can join, or one
 * that hides its members' addresses (XEP-0384 §5.6 needs muc_membersonly
 * and muc_nonanonymous). Such a room has no encryption switch anywhere. A
 * MUX channel is the component's to say (always encrypted), a gateway's
 * room has its own words.
 */
export function roomOmemoImpossible(s: OmemoRoomState): string {
    // A MUX channel made without encryption, for good (libtacky 1.5).
    if (s.known && s.reasons.includes('clear_channel')) return t('This channel was made without end-to-end encryption');
    if (!s.known || s.channel || s.reasons.includes('gateway')) return '';
    if (s.reasons.includes('not_members_only')) return t('Anyone can join: end-to-end encryption is impossible here');
    if (s.reasons.includes('anonymous')) return t("Members' addresses are hidden: end-to-end encryption is impossible here");
    return '';
}

/**
 * Whether the room's encryption may be switched (the padlock's selector):
 * known, offered by libtacky (eligible, or on), and not a room OMEMO can
 * never work in, whatever a stale patch says.
 */
export function roomSwitchable(s: OmemoRoomState): boolean {
    return s.known && !s.channel && s.offered && (s.held || ((s.enabled || s.eligible) && !roomOmemoImpossible(s)));
}

/** What a room that was encrypted and can no longer be says (`held`), in one line. */
export function roomHeldLine(): string {
    return t('This room can no longer be encrypted, so nothing is sent');
}

/** What a room we are in, or on our way into, says while it has not answered (`waiting`), in one line. */
export function roomWaitingLine(): string {
    return t('Waiting for the room to answer…');
}

/** `OmemoRoomStatus.members`: OmemoMemberKeys entries, or an older libtacky's bare JID. */
export function membersFrom(raw: unknown): MemberKeys[] {
    if (!Array.isArray(raw)) return [];
    const n = (v: unknown) => Number(v) || 0;
    return raw
        .map((m): MemberKeys => {
            if (typeof m === 'string') {
                return { jid: m, keys: 0, trusted: 0, undecided: 0, untrusted: 0, compromised: 0, attention: false, reason: '', guest: false };
            }
            const r = (m ?? {}) as Record<string, unknown>;
            const guest = wireBool(r.guest);
            return {
                guest,
                jid: String(r.jid ?? ''),
                keys: n(r.keys),
                trusted: n(r.trusted),
                undecided: n(r.undecided),
                untrusted: n(r.untrusted),
                compromised: n(r.compromised),
                attention: !guest && wireBool(r.attention),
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
export class OmemoRooms extends Observable {
    #store: Store;
    #state = new Map<string, OmemoRoomState>();
    #reading = new Map<string, number>();
    /** What each room said before the connection was made anew: it stands while the room has not answered again. */
    #before = new Map<string, OmemoRoomState>();
    /** The status whose off is being asked about (`#askOff`). */
    #askingOff = new Map<string, OmemoRoomState>();
    #gen = 0;

    constructor(store: Store) {
        super();
        this.#store = store;
        onAccountRemoved(store.backend, (acc) => {
            if (dropAccount(acc, this.#state, this.#reading, this.#before, this.#askingOff)) this.changed();
        });
        // A gateway's name, for a room of its (`gatewayOf`).
        gatewayChats(store).subscribe(() => this.changed());
        mailChats(store).subscribe(() => this.changed());
        buildProtocols(store).subscribe(() => this.changed());
        const on = (name: string, fn: (acc: string, room: string, args: Record<string, JsonValue>) => void) =>
            store.backend.on('omemo', name, (args) => {
                const acc = String(args.acc ?? '');
                const room = roomOf(String(args.jid ?? ''));
                if (acc && room) fn(acc, room, args);
            });
        on('RoomStatus', (acc, room, args) => {
            this.#reading.delete(accChatKey(acc, room));
            this.#told(acc, room, args.status);
        });
        // Only for a room this already knows: <Enabled> also speaks of 1:1 chats.
        on('Enabled', (acc, room, args) => {
            const was = this.#state.get(accChatKey(acc, room));
            if (!was?.known) return;
            // On means eligible too; off may be either, and <RoomStatus> follows to say which.
            const on = wireBool(args.value);
            // A room open to anyone or anonymous is not made eligible by an <Enabled>: the <RoomStatus> after a change says so.
            if (on && !was.held && roomOmemoImpossible(was)) return;
            this.#set(acc, room, { ...was, enabled: on, off: was.off && !on, held: on && was.held, eligible: (on && !was.held) || was.eligible, offered: on || was.offered });
        });
        on('MembersUnreachable', (acc, room, args) => {
            const was = this.#state.get(accChatKey(acc, room)) ?? { ...UNKNOWN };
            this.#set(acc, room, { ...was, unreachable: unreachableFrom(args.members), unreachableSent: wireBool(args.sent) });
            if (!was.known) this.get(acc, room);
        });
        store.onConnected((acc) => {
            dropAccount(acc, this.#askingOff);
            for (const k of [...this.#state.keys(), ...this.#reading.keys()]) {
                if (!k.startsWith(`${acc}\n`)) continue;
                const s = this.#state.get(k);
                if (s?.known) this.#before.set(k, s);
                this.#state.delete(k);
                this.#reading.delete(k);
            }
            this.changed();
        });
    }

    /**
     * The room's status, asked for on first use; `jid` may carry the chat
     * list's `?join`. A gateway's room (a Telegram group at the Telegram
     * gateway) is not eligible: the gateway reads what it passes on, so
     * there is no end to encrypt to. libtacky says so (the reason
     * `gateway`), and only its word counts: the page switches no room off.
     */
    get(acc: string, jid: string): OmemoRoomState {
        const room = roomOf(jid);
        if (!acc || !room) return UNKNOWN;
        if (mailChats(this.#store).carries(acc, jid)) return BY_CHATMAIL;
        return this.#read(acc, room);
    }

    /**
     * The gateway a room goes through, or null: libtacky's reason `gateway`,
     * or its domain known for one. Named by the domain's identity when the
     * app has it (asked once, as for a 1:1), else by the domain alone.
     */
    gatewayOf(acc: string, jid: string): GatewayChat | null {
        const room = roomOf(jid);
        const s = this.get(acc, room);
        // A room encrypted here before stays that, whatever its service calls itself.
        if (!acc || !room || s.held || !s.reasons.includes('gateway')) return null;
        const domain = room.slice(room.indexOf('@') + 1);
        return gatewayChats(this.#store).want(acc, room) ?? { jid: domain, kind: '', name: '' };
    }

    /** libtacky's own word on the room, asked for on first use. */
    #read(acc: string, room: string): OmemoRoomState {
        if (buildProtocols(this.#store).lacks('omemo')) return NOT_BUILT;
        const k = accChatKey(acc, room);
        const s = this.#state.get(k);
        if (s?.known || s?.waiting) return s;
        if (!this.#reading.has(k)) {
            const gen = ++this.#gen;
            this.#reading.set(k, gen);
            this.#store.api.omemoRoomStatus(acc, room).then(
                (st) => {
                    if (this.#reading.get(k) !== gen) return;
                    this.#reading.delete(k);
                    this.#told(acc, room, st, this.#state.get(k));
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
        const s = on ? this.get(acc, room) : this.#read(acc, room);
        if (on && !s.eligible) return;
        this.#reading.delete(accChatKey(acc, room));
        this.#set(acc, room, { ...s, known: true, waiting: false, off: s.off && !on, enabled: on, held: on && s.held });
        this.#store.api.omemoSetEnabled(acc, room, on);
    }

    /** libtacky's status, read or told; an unreachable list `was` got while the read was out stands. */
    #told(acc: string, room: string, status: unknown, was?: OmemoRoomState): void {
        const now = roomStateFrom(status);
        if (was?.unreachable.length && !now.unreachable.length) {
            now.unreachable = was.unreachable;
            now.unreachableSent = was.unreachableSent;
        }
        this.#set(acc, room, now);
        if (now.waiting && !wireBool((status as { enabled?: unknown }).enabled)) this.#askOff(acc, room, now);
    }

    /**
     * A room that has not said what it is, and not on: by the user's switch,
     * or by nobody's (a libtacky before 1.4.5, a service that tells of no
     * room). `chat_state`'s `explicit` alone tells the two apart, and only
     * the user's off is shown; for anything else the room is waited for.
     */
    #askOff(acc: string, room: string, s: OmemoRoomState): void {
        const k = accChatKey(acc, room);
        this.#askingOff.set(k, s);
        this.#store.api.omemoChatState(acc, `${room}?join`).then(
            (st) => {
                if (this.#askingOff.get(k) !== s) return;
                this.#askingOff.delete(k);
                if (wireBool(st?.explicit) && !wireBool(st?.enabled)) this.#set(acc, room, { ...s, known: true, waiting: false, off: true });
            },
            () => undefined,
        );
    }

    #set(acc: string, room: string, s: OmemoRoomState): void {
        const k = accChatKey(acc, room);
        this.#askingOff.delete(k);
        const next = (s.waiting ? this.#before.get(k) : undefined) ?? s;
        const had = this.#state.get(k);
        this.#state.set(k, next);
        // Told the same again (each room several times as it is joined): nothing to draw.
        if (!had || JSON.stringify(had) !== JSON.stringify(next)) this.changed();
    }

}

/**
 * Whether `m` is a message of ours still waiting in a room that has not said
 * yet what it is, or for a contact whose devices are still being looked for
 * (state/omemo-chat.ts `looking`): libtacky's row says `omemo` already (since 1.4.5), and yet
 * it goes in the clear should the room turn out to be open, or the contact to
 * have none. Nothing is
 * claimed of its encryption (no shield, no version) until that is known.
 */
export function unheardRow(store: Store | null, acc: string, jid: string, m: Pick<Message, 'is_outgoing' | 'server_status'>): boolean {
    if (!store || !m.is_outgoing || !m.server_status || m.server_status === 'sent') return false;
    if (store.state.chats.some((c) => c.groupchat && sameChat(c, acc, jid))) return omemoRooms(store).get(acc, jid).waiting;
    return omemoChats(store).looking(acc, jid);
}

function strings(v: unknown): string[] {
    return Array.isArray(v) ? v.map((x) => String(x)).filter(Boolean) : [];
}

/** The store's one `OmemoRooms`. */
export function omemoRooms(store: Store): OmemoRooms {
    return store.feature('omemo-room', (s) => new OmemoRooms(s));
}

/**
 * Whether a MUX room or channel is marked as not encrypted (its row, the
 * composer): a channel made so, and a private room whose lobby is in the clear,
 * once it is known that we do not encrypt there all the same (mux-0 §6.4
 * rule 4: a group some of whose members do).
 */
export function isClearRoom(store: Store, acc: string, c: ChatEntry): boolean {
    if (isClearChannel(c)) return true;
    if (!c.groupchat || !isLobby(c) || c.mux_encryption !== 'none') return false;
    const s = omemoRooms(store).get(acc, c.jid);
    // Open to anyone, or its members' addresses hidden: nobody takes such a room for encrypted, and it needs no mark.
    return s.known && !s.enabled && !s.reasons.some((r) => r === 'not_members_only' || r === 'anonymous');
}
