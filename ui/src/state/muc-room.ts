import { strangersWords } from './strangers-words.js';
import type { JsonValue } from '../protocol/frames.js';
import type { Occupant, OccupantCaps } from '../protocol/model.js';
import type { Store } from './store.js';
import type { Backend } from '../protocol/backend.js';
import { chatAcc, roomOf } from '../protocol/model.js';
import { reason, refusalLine } from './reason.js';
import type { Bookmarks } from './bookmarks.js';
import { t } from '../i18n/index.js';
import type { Mux } from './mux.js';
import { Stateful } from './observable.js';
import { matchesQuery } from './order.js';
import { isNickCharsRefusal, nickCharsRefusal } from './nick-chars.js';
import { voiceRequests } from './voice-requests.js';
import { personNameOf } from './person-name.js';
import { notePhase } from '../long-tasks.js';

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
    return matchesQuery(filter.toLowerCase(), o.nick, o.jid);
}

/**
 * Whether an occupant is this account: the one under our nick,
 * and any other device of ours in the room under a nick of its own (the one
 * it had before a name change here) -- by its real JID where the room gives
 * it, else by the XEP-0421 occupant id, which the room stamps from the bare
 * JID, matching our own row's.
 */
export function isOwnOccupant(o: Occupant, acc: string, myNick: string, me?: Occupant): boolean {
    if (myNick && o.nick === myNick) return true;
    const real = (o.jid ?? '').split('/')[0]!.toLowerCase();
    if (real && acc && real === acc.split('/')[0]!.toLowerCase()) return true;
    return !!me?.occupant_id && o.occupant_id === me.occupant_id;
}

/** True when tacky's caps let this account do anything at all to them. */
export function canModerate(caps: Partial<OccupantCaps> | undefined): boolean {
    return Object.values(caps ?? {}).some((v) => v === true);
}

/**
 * The members pane's sections, in its order (after Fluux's): the roles,
 * then those who belong to the room and are not in it (Fluux's "Offline
 * members"), then the people this account blocks, dimmed at the bottom
 * whatever their role.
 */
export type MemberSection = OccupantGroup | 'offline' | 'ignored';

export interface MemberSectionRows {
    section: MemberSection;
    occupants: Occupant[];
}

const SECTION_ORDER: MemberSection[] = ['moderator', 'participant', 'visitor', 'other', 'offline', 'ignored'];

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
 * The occupants (already in page order, `compareOccupants`) and the absent
 * (in libtacky's order, by name) cut into the pane's sections: only the
 * non-empty ones, each keeping that order, so our own row sits among the
 * others by nick as the design has "You".
 */
export function memberSections(
    occupants: readonly Occupant[],
    ignored: (o: Occupant) => boolean,
    absent: readonly Occupant[] = [],
): MemberSectionRows[] {
    const by = new Map<MemberSection, Occupant[]>();
    for (const o of [...occupants, ...absent]) {
        const key: MemberSection = ignored(o) ? 'ignored' : o.present === false ? 'offline' : groupOf(o.role);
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

/** Whether someone absent belongs to the room: an owner, an admin or a member, or a MUC/Sub subscriber. */
export function absentBelongs(o: Pick<Occupant, 'affiliation' | 'subscribed'>): boolean {
    return o.affiliation === 'owner' || o.affiliation === 'admin' || o.affiliation === 'member' || o.subscribed === true;
}

/** How many of a room's members are in it now, how many can be reached now, and how many it has. */
export interface MemberTotals {
    online: number;
    /**
     * Who can be reached and mentioned now (the owner, 2026-12-06): those
     * here, any role, and the MUC/Sub subscribers who are not, as the room
     * sends them its messages while they are away. An absent member without
     * a subscription is not.
     */
    active: number;
    total: number;
}

/**
 * The header's and the members pane's count: everyone here (`online`),
 * those plus the absent subscribers (`active`), and those plus the absent
 * who belong to the room (`total`: owners, admins, members, subscribers;
 * not one known only from their messages), each person once by real JID or
 * occupant id (`personIds`), else `muc people`'s key; the ignored not
 * counted. The total does not move when a member comes online or goes.
 */
export function memberTotals(occupants: readonly Occupant[], absent: readonly Occupant[], ignored: (o: Occupant) => boolean): MemberTotals {
    const seen = new Set<string>();
    const ids = (o: Occupant) => {
        const out = personIds(o);
        if (!out.some((k) => k.startsWith('j:')) && o.key) out.push(`k:${o.key}`);
        return out;
    };
    let online = 0;
    for (const o of occupants) {
        if (ignored(o)) continue;
        const ks = ids(o);
        // One person in the room from two devices under two nicks is one.
        if (ks.length && ks.some((k) => seen.has(k))) continue;
        for (const k of ks) seen.add(k);
        online++;
    }
    let active = online;
    let total = online;
    // Subscribers first, so one listed twice -- subscribed under one nick, a bare member under another -- is reachable.
    const rest = absent.filter((o) => !ignored(o) && absentBelongs(o));
    rest.sort((a, b) => Number(b.subscribed === true) - Number(a.subscribed === true));
    for (const o of rest) {
        const ks = ids(o);
        if (ks.some((k) => seen.has(k))) continue;
        for (const k of ks) seen.add(k);
        total++;
        if (o.subscribed === true) active++;
    }
    return { online, active, total };
}

/**
 * What makes a row of `muc people` one person (issue 74): their real bare
 * JID where the room shows it (`j:`), the occupant id the room vouches for
 * (`o:`; libtacky sends one only from a room that does). A row with
 * neither is nobody else's.
 */
export function personIds(o: Pick<Occupant, 'jid' | 'occupant_id'>): string[] {
    const out: string[] = [];
    const real = (o.jid ?? '').split('/')[0]!.trim().toLowerCase();
    if (real) out.push(`j:${real}`);
    if (o.occupant_id) out.push(`o:${o.occupant_id}`);
    return out;
}

/**
 * The absent without anyone who is here (issue 74): a MUC/Sub subscriber
 * keeps the nick they subscribed with when they change theirs in the
 * room, so the room lists them absent under the old one beside the
 * occupant under the new. One with the same real JID or occupant id as
 * someone here is that one, and only the occupant's row stays; the rest
 * are left as they are.
 */
export function withoutPresent(occupants: readonly Occupant[], absent: readonly Occupant[]): Occupant[] {
    const here = new Set<string>();
    for (const o of occupants) for (const k of personIds(o)) here.add(k);
    if (!here.size) return absent as Occupant[];
    const out = absent.filter((o) => !personIds(o).some((k) => here.has(k)));
    return out.length === absent.length ? (absent as Occupant[]) : out;
}

/** What `MucRoom.inviteAll` did: invitations sent, memberships granted, grants refused. */
export interface InviteOutcome {
    sent: string[];
    granted: string[];
    failed: Array<{ jid: string; message: string }>;
}

/**
 * `MucRoom.inviteAll` for a room no page has open (a room-invite link): the
 * people read once, then the same rule -- a known member gets the direct
 * invitation, only someone the room must admit goes through the room.
 */
export async function inviteOnce(store: Store, acc: string, room: string, targets: readonly string[], why = ''): Promise<InviteOutcome> {
    const muc = new MucRoom(store, acc, room);
    try {
        await muc.readOnce();
        return await muc.inviteAll(targets, why);
    } finally {
        muc.dispose();
    }
}

/**
 * Invite `to` into `room` with ONE invitation (two would show the invitee
 * two rows, one in our chat and one in the room's): a XEP-0249 direct
 * invitation (`muc direct_invite`) from our own
 * address, with the room's `password` when there is one. It reaches the
 * invitee as ours, in our chat, and every client reads it; libtacky
 * gives it a fallback body, so the account archive keeps it for a device
 * that was away. `throughRoom` sends the XEP-0045 one through the room
 * (`muc invite`, 7.8.2) INSTEAD, for a members-only room where the invitee
 * could not be made a member first: a direct invitation grants nothing,
 * while the room makes an invitee it relays to a member (ejabberd, and
 * Prosody for an owner's or admin's) or refuses it (`<InviteFailed>`).
 */
export function sendInvite(
    backend: Backend,
    acc: string,
    room: string,
    to: string,
    opts: { reason?: string; password?: string; throughRoom?: boolean } = {},
): void {
    const why = opts.reason?.trim() ?? '';
    const said = why ? { reason: why } : {};
    if (opts.throughRoom) backend.notify('muc', 'invite', { acc, jid: room, to, ...said });
    else backend.notify('muc', 'direct_invite', { acc, jid: room, to, ...said, ...(opts.password ? { password: opts.password } : {}) });
}

/**
 * The words for a refusal of an invitation (`muc <InviteFailed>`): the
 * room's own text where it gave one (a stranger's: `strangersWords`), else its condition in short words, as
 * the app's other error toasts say theirs. A direct invitation's bounce
 * (since libtacky 1.3.0-rc7) comes from the invitee's side, its server
 * unreachable or the person not there. A condition with no words of its
 * own reads "Refused", never the bare condition.
 */
export function inviteRefusalText(error: string, text: string): string {
    // A bare condition as the text is no words of the room's.
    const said = /^[a-z]+(-[a-z]+)*$/.test(text.trim()) ? '' : strangersWords(text);
    if (said) return said;
    switch (error && error !== 'unknown' ? error : text.trim()) {
        case 'not-allowed':
        case 'forbidden':
        case 'not-authorized':
            return t('This room does not let you invite people');
        case 'item-not-found':
        case 'gone':
            return t('The room is gone');
        case 'bad-request':
        case 'jid-malformed':
            return t('That address is not valid');
        case 'remote-server-not-found':
        case 'remote-server-timeout':
            return t('Their server did not answer');
        case 'service-unavailable':
        case 'recipient-unavailable':
            return t('They cannot be reached now');
        default:
            return t('Refused');
    }
}

const watched = new WeakSet<Store>();

/**
 * A room's refusal of one of our invitations, told as a toast whatever page
 * is up (the picker is gone by the time a refusal comes back): the room's
 * name or address, whom it was for and why. Registered once per store, at
 * boot.
 */
export function watchInviteRefusals(store: Store): void {
    if (watched.has(store)) return;
    watched.add(store);
    store.backend.on('muc', 'InviteFailed', (args) => {
        const room = String(args.jid ?? '');
        const to = String(args.to ?? '');
        const row = store.state.chats.find((c) => c.groupchat && roomOf(c.jid) === room);
        const why = inviteRefusalText(String(args.error ?? ''), String(args.text ?? ''));
        // The person as the chat names them, the address only for one with no name (issue #250).
        const who = (to && personNameOf(store, String(args.acc ?? ''), to)) || to;
        store.ui.toast(t('Could not invite {who} to {room}: {why}', { who, room: row?.name || room, why }), 6000);
    });
}

const subjectsWatched = new WeakSet<Store>();

/**
 * A subject of ours the room did not take (`muc <SubjectFailed>`, 1.5.0),
 * told as a refused invitation is. The room keeps the subject it had, and
 * so do we: ours was never shown, it comes with the room's `<Subject>`.
 */
export function watchSubjectRefusals(store: Store): void {
    if (subjectsWatched.has(store)) return;
    subjectsWatched.add(store);
    store.backend.on('muc', 'SubjectFailed', (args) => {
        const room = String(args.jid ?? '');
        const row = store.state.chats.find((c) => c.groupchat && roomOf(c.jid) === room && chatAcc(c, store.state.activeAccount) === String(args.acc ?? ''));
        const why = refusalLine(String(args.error ?? ''), String(args.text ?? '')) || t('Not accepted');
        store.ui.toast(t('Could not change the subject of {room}: {why}', { room: row?.name || room, why }), 6000);
    });
}

export interface RoomState {
    /** Everyone in the room, in page order (`compareOccupants`), one row per person. */
    occupants: Occupant[];
    /** Who belongs to the room and is not in it (`muc people`'s absent), by name. */
    absent: Occupant[];
    subject: string;
    myNick: string;
    joined: boolean;
    /**
     * Whether every occupant sees every occupant's real JID (disco#info
     * muc_nonanonymous, as the room answered): false until it has said so,
     * so a real JID we hold as a moderator never goes into what all read.
     */
    showsJids?: boolean;
    /** What kind of room it is, from its disco#info (`roomKind`), read again as its configuration changes; empty until it has said. */
    kind?: string[];
    /** The room's own name, from its disco#info: what its page is titled by once the list has no row for it (issue #250). */
    name?: string;
    /** What the room says of itself (muc#roominfo_description), as it came: a stranger's words; '' for none or not yet heard. */
    description?: string;
}

/** The room's name as `muc room_info` (or `<RoomInfo>`'s `info`) gives it, '' for none. */
function roomName(info: unknown): string {
    return String((info as { name?: unknown } | null)?.name ?? '').trim();
}

/** The room's description as `muc room_info` (or `<RoomInfo>`'s `info`) gives it, '' for none. */
function roomDescription(info: unknown): string {
    const d = (info as { description?: unknown } | null)?.description;
    return typeof d === 'string' ? d : '';
}

/**
 * What kind of room `muc room_info` (or `<RoomInfo>`'s `info`) says it
 * is, one short word each, in the order Room details shows them: listed
 * or hidden, who may enter, who sees addresses (the two OMEMO in a room
 * depends on, in plain words), who may speak, whether it outlives its
 * last occupant, and a password when there is one. Empty until the room
 * has answered. libtacky reads the room again on a configuration change
 * (status 104, 170-174) and says so with `<RoomInfo>`.
 */
export function roomKind(info: unknown): string[] {
    const i = (info ?? {}) as Record<string, unknown>;
    const flag = (v: unknown) => v === true || v === 1 || v === '1';
    if (i.fetched !== undefined && !flag(i.fetched)) return [];
    if (!['public', 'members_only', 'non_anonymous', 'moderated', 'persistent'].some((k) => k in i)) return [];
    return [
        flag(i.public) ? t('Public') : t('Hidden'),
        flag(i.members_only) ? t('Members only') : t('Open to all'),
        flag(i.non_anonymous) ? t('Addresses shown') : t('Addresses hidden'),
        flag(i.moderated) ? t('Moderated') : t('Unmoderated'),
        flag(i.persistent) ? t('Persistent') : t('Temporary'),
        ...(flag(i.password_protected) ? [t('Password')] : []),
    ];
}

/** `muc room_info`'s answer (or `<RoomInfo>`'s `info`): whether the room shows real JIDs to everyone. */
export function showsRealJids(info: unknown): boolean {
    const i = (info ?? {}) as { fetched?: unknown; non_anonymous?: unknown };
    const flag = (v: unknown) => v === true || v === 1 || v === '1';
    return flag(i.non_anonymous) && (i.fetched === undefined || flag(i.fetched));
}

/**
 * How long a `PeopleChanged` waits for the next before the list is read
 * again: a join's burst, or a reconnect's, is one read.
 */
export const PEOPLE_READ_MS = 150;

/**
 * How long a presence waits for the next before the rows move: a join's
 * burst (a big public room's hundreds, 2026-12-17's freeze on Android) is
 * one sort and one redraw, not one per occupant.
 */
export const PRESENCE_BATCH_MS = 40;

function isFlag(v: unknown): boolean {
    return v === true || v === 1 || v === '1';
}

/**
 * A read without the senders, with the senders an earlier read found put
 * back: each one no longer here nor among the absent by address, occupant
 * id or (with neither) nick.
 */
function withSenders(got: { occupants: readonly Occupant[]; absent: Occupant[] }, kept: readonly Occupant[]): Occupant[] {
    const ids = new Set<string>();
    for (const o of [...got.occupants, ...got.absent]) {
        const real = (o.jid ?? '').split('/')[0]!.toLowerCase();
        if (real) ids.add(`j:${real}`);
        if (o.occupant_id) ids.add(`o:${o.occupant_id}`);
        if (o.nick) ids.add(`n:${o.nick}`);
        for (const n of o.also ?? []) ids.add(`n:${n}`);
    }
    const back = kept.filter((o) => {
        const real = (o.jid ?? '').split('/')[0]!.toLowerCase();
        return !(real && ids.has(`j:${real}`)) && !(o.occupant_id && ids.has(`o:${o.occupant_id}`)) && !(o.nick && ids.has(`n:${o.nick}`));
    });
    return back.length ? [...got.absent, ...back] : got.absent;
}

/** `muc people`'s answer split: those here in page order, the absent as given. */
export function splitPeople(answer: unknown): { occupants: Occupant[]; absent: Occupant[] } {
    const people = (answer && typeof answer === 'object' ? (answer as { people?: unknown }).people : null) ?? [];
    const occupants: Occupant[] = [];
    const absent: Occupant[] = [];
    for (const p of Array.isArray(people) ? (people as Occupant[]) : []) {
        if (!p || typeof p !== 'object') continue;
        if (p.present === false) absent.push(p);
        else occupants.push(p);
    }
    return { occupants: occupants.sort(compareOccupants), absent: withoutPresent(occupants, absent) };
}

/**
 * One room as its details page sees it: `MucRoomModel.cpp`, made per sheet
 * and disposed with it.
 *
 * Everything is keyed by the room's bare JID -- the chat list's `?join` is
 * its mark for a room, and the muc module would find nothing under it. Four
 * reads fill it, `muc people` the people: those here, one row per person,
 * and the absent (members, subscribers, recent senders). `PeopleChanged`
 * means read the people again, once per burst (`PEOPLE_READ_MS`); a
 * presence moves its row at once. A read keeps what is shown until its
 * answer replaces it, so a reconnect's leave and rejoin never empties the
 * list: libtacky holds a plain leave a few seconds and keeps a
 * lost stay's people until we are back. `Destroyed` empties it.
 *
 * Moderation goes out as requests, because the room answers by presence and
 * an error reply is the only word of a refusal; room-wide chores are
 * notifies.
 */
export class MucRoom extends Stateful<RoomState> {
    readonly room: string;
    #store: Store;
    #acc: string;
    #off: Array<() => void> = [];
    #gen = 0;
    #peopleGen = 0;
    #peopleTimer: ReturnType<typeof setTimeout> | undefined;
    /**
     * The archive's recent senders, which libtacky finds by scanning the
     * room's last rows (the @ picker's room): asked once when `readSenders`
     * says so, not with every burst's read, which keeps the rows that read
     * gave.
     */
    #sendersDue = false;
    #senderRows: Occupant[] = [];
    /** Told about a moderation action the room refused: (what, why). */
    onActionFailed: (action: string, message: string) => void = () => {};
    /** Our nick change on its way (`changeNick`), and the nick it leaves; '' when none is. */
    #nickTo = '';
    #nickFrom = '';

    constructor(store: Store, acc: string, jid: string) {
        super({ occupants: [], absent: [], subject: '', myNick: '', joined: false });
        this.#store = store;
        this.#acc = acc;
        this.room = roomOf(jid);
        const mine = (args: Record<string, JsonValue>) =>
            String(args.acc ?? '') === this.#acc && String(args.jid ?? '') === this.room;
        const on = (name: string, fn: (args: Record<string, JsonValue>) => void) =>
            this.#off.push(
                store.backend.on('muc', name, (args) => {
                    if (!mine(args)) return;
                    // What came before this event lands before it does
                    // (PeopleChanged, told after every presence, only asks
                    // for a read later).
                    if (name !== 'Presence' && name !== 'PeopleChanged') this.flushPresences();
                    fn(args);
                }),
            );
        on('Presence', (a) => {
            const occ = (a.occupant ?? {}) as unknown as Occupant;
            this.#queuePresence({ ...occ, nick: occ.nick || String(a.nick ?? '') });
        });
        // A leave is libtacky's to time (a plain one waits out a flap): the
        // row goes with the next read, which PeopleChanged asks for.
        on('PeopleChanged', () => this.#readPeopleSoon());
        on('NickChanged', (a) => {
            // The new nick arrives as its own presence; this only retires the
            // old row, and takes our own nick with it when the change was ours.
            if (a.self === true || a.self === 1 || a.self === '1') {
                this.patch({ myNick: String(a.newNick ?? '') });
                this.#nickTo = '';
            }
            this.#drop(String(a.oldNick ?? ''));
        });
        // Our nick change refused: said, and the bookmark back on the nick we keep.
        on('Error', (a) => this.#nickRefused(String(a.error ?? ''), String(a.stanza ?? '')));
        on('Joined', () => this.refresh());
        on('Left', () => {
            // Our nick is ours only while in (`my_nick` says '' outside): without
            // it no row is ours, so no card or menu reads as if we were still in
            // (issue #253). The people stay for the next read; Joined asks again.
            this.patch({ joined: false, myNick: '' });
            this.#readPeopleSoon();
        });
        on('Destroyed', () => this.#clear());
        on('Subject', (a) => this.patch({ subject: String(a.subject ?? '') }));
        on('RoomInfo', (a) => this.patch({ showsJids: showsRealJids(a.info), kind: roomKind(a.info), name: roomName(a.info), description: roomDescription(a.info) }));
        this.#off.push(store.onConnected((acc) => acc === this.#acc && this.refresh()));
    }

    /** Our own row, if the room lists us. */
    get me(): Occupant | undefined {
        const nick = this.state.myNick;
        return nick ? this.state.occupants.find((o) => o.nick === nick) : undefined;
    }

    /** `room@muc/nick`: whom an occupant's avatar is asked for. '' without a nick. */
    occupantJid(nick: string): string {
        return nick ? `${this.room}/${nick}` : '';
    }

    groupCounts(): Record<OccupantGroup, number> {
        const counts: Record<OccupantGroup, number> = { moderator: 0, participant: 0, visitor: 0, other: 0 };
        for (const o of this.state.occupants) counts[groupOf(o.role)]++;
        return counts;
    }

    dispose(): void {
        for (const fn of this.#off) fn();
        this.#off = [];
        this.dropListeners();
        this.#gen++;
        clearTimeout(this.#peopleTimer);
        this.#peopleTimer = undefined;
        clearTimeout(this.#presenceTimer);
        this.#presenceTimer = undefined;
        this.#presences.clear();
    }

    /**
     * Read the room afresh. What is shown stays until the answers replace
     * it: an older read's answer that comes after is dropped.
     */
    refresh(opts: { senders?: boolean } = {}): void {
        if (opts.senders) this.#sendersDue = true;
        this.#gen++;
        clearTimeout(this.#peopleTimer);
        this.#peopleTimer = undefined;
        if (!this.#acc || !this.room) return;
        const gen = this.#gen;
        const args = { acc: this.#acc, jid: this.room };
        const ask = <T>(method: string, apply: (v: T) => void) =>
            // As the answer comes: an event right behind it is newer.
            this.#store.backend
                .taken(this.#store.backend.request<T>('muc', method, args), (v) => {
                    if (gen === this.#gen) apply(v);
                })
                .catch(() => undefined);
        this.#readPeople();
        void ask<string>('get_subject', (v) => this.patch({ subject: String(v ?? '') }));
        void ask<string>('my_nick', (v) => this.patch({ myNick: String(v ?? '') }));
        void ask<boolean>('is_joined', (v) => this.patch({ joined: v === true || (v as unknown) === 1 }));
        void ask<unknown>('room_info', (v) => this.patch({ showsJids: showsRealJids(v), kind: roomKind(v), name: roomName(v), description: roomDescription(v) }));
    }

    /**
     * Read the people with the archive's recent senders now (the @ picker
     * opened): one scan of the room's archive; the reads after it keep the
     * senders it found until the next ask.
     */
    readSenders(): void {
        if (!this.#acc || !this.room) return;
        this.#sendersDue = true;
        clearTimeout(this.#peopleTimer);
        this.#peopleTimer = undefined;
        this.#readPeople();
    }

    // -- moderation: requests, refused by an error reply -----------------

    /** Whether the room is a MUX room or one of its channels: its row says so, or the room's channel list. */
    #isMux(): boolean {
        const k = roomOf(this.room).toLowerCase();
        const st = this.#store.state;
        const row = st.chats.find((c) => c.groupchat && roomOf(c.jid).toLowerCase() === k && (c.acc || st.activeAccount) === this.#acc);
        if (row?.mux_room) return true;
        const m = this.#store.peekFeature<Mux>('mux');
        if (!m) return false;
        if (m.channel(this.#acc, k, k)) return true;
        const shape = /^([^.@/]+)\.[^.@/]+@([^@/]+)$/.exec(k);
        return !!shape && !!m.channel(this.#acc, `${shape[1]}@${shape[2]}`, k);
    }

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
    setAffiliation(target: string, affiliation: 'owner' | 'admin' | 'member' | 'outcast' | 'none', why = ''): void {
        // Always the bare JID (XEP-0045 9.1, 9.3): a resource gets jid-malformed from Prosody.
        const bare = target.split('/')[0]!;
        // Read again once done: an absent person's new standing shows without waiting for the room's word.
        if (bare) this.#action(t('Affiliation change'), 'affiliation', { target: bare, affiliation, ...(why ? { reason: why } : {}) }, () => this.#readPeopleSoon());
    }

    /**
     * Take a subscriber's MUC/Sub subscription away (ejabberd's `<unsubscribe
     * jid/>` from a moderator, `mucsub unsubscribe_user`), by their bare JID.
     */
    unsubscribeUser(target: string): void {
        const bare = target.split('/')[0]!;
        if (!bare || !this.#acc || !this.room) return;
        this.#store.backend
            .request('mucsub', 'unsubscribe_user', { acc: this.#acc, jid: this.room, user_jid: bare })
            .then(() => this.#readPeopleSoon())
            .catch((err: unknown) => this.onActionFailed(t('Unsubscribe'), reason(err)));
    }

    destroyRoom(why = ''): void {
        this.#action(t('Delete room'), 'destroy_room', why ? { reason: why } : {});
    }

    // -- room chores: notifies -------------------------------------------

    /** One invitation: direct, or through the room instead when `throughRoom` (`sendInvite`). */
    invite(to: string, why = '', throughRoom = false): void {
        if (!to || !this.#acc || !this.room) return;
        // The bookmarks as read (a type import only: bookmarks.ts reaches store.ts, which reaches here).
        const password = this.#store.peekFeature<Bookmarks>('bookmarks')?.find(this.#acc, this.room)?.password ?? '';
        sendInvite(this.#store.backend, this.#acc, this.room, to, { reason: why, password, throughRoom });
    }

    /**
     * Invite everyone of `targets` (bare JIDs), with `why` when given, one
     * invitation each (`sendInvite`): the member grant where the room needs
     * one and a XEP-0249 direct invitation (never a direct and a relayed
     * one for the same person).
     *
     * Into a members-only room an owner's or admin's invitation is also the
     * invitee's membership, which is what an owner expects of it: this sets
     * it first with the standard admin request (`muc affiliation` member,
     * XEP-0045 9.3), then sends the direct invitation, which the invitee
     * answers from our chat. Only for someone on none of the affiliation
     * lists: an admin is not demoted to member nor a ban lifted by an
     * invitation. Whoever is still not known to be a member afterwards --
     * we are no owner or admin, the lists cannot be read, the grant was
     * refused (`failed`), or they are banned -- is invited through the room
     * instead (XEP-0045 7.8.2, `muc invite`), the one invitation that can
     * still let them in: the room makes them a member or says no, as `muc
     * <InviteFailed>` (`watchInviteRefusals`). An open room gets the direct
     * one alone. A room whose kind cannot be read is taken for members-only.
     */
    async inviteAll(targets: readonly string[], why = ''): Promise<InviteOutcome> {
        const out: InviteOutcome = { sent: [], granted: [], failed: [] };
        const all = [...new Set(targets.map((j) => j.trim()).filter(Boolean))];
        if (!this.#acc || !this.room || !all.length) return out;
        // A MUX room or channel (mux-0) is no XEP-0045 room to grant or
        // relay through: only a token of it lets anyone in, which libtacky's
        // direct invitation makes and carries.
        if (this.#isMux()) {
            for (const jid of all) {
                this.invite(jid, why, false);
                out.sent.push(jid);
            }
            return out;
        }
        const args = { acc: this.#acc, jid: this.room };
        const backend = this.#store.backend;
        const mine = this.me?.affiliation;
        const info = await backend.request<{ members_only?: boolean }>('muc', 'room_info', args).catch(() => null);
        const membersOnly = info?.members_only !== false;
        // Who the room already counts as a member (owners and admins too):
        // first whom the people read says it does, so an invitee who is one
        // gets the direct invitation and no mediated one the room may refuse
        // (ejabberd refuses a member's mediated invitation with not-allowed
        // unless the room allows members to invite, while a member can join
        // anyway).
        const members = new Set<string>();
        for (const o of [...this.state.occupants, ...this.state.absent]) {
            const real = (o.jid ?? '').split('/')[0]!.toLowerCase();
            if (real && (o.affiliation === 'owner' || o.affiliation === 'admin' || o.affiliation === 'member')) members.add(real);
        }
        if (membersOnly && info && mine !== 'owner' && mine !== 'admin') {
            // No grant is ours to make; the lists a member may read (a
            // non-anonymous room's) still say who needs no mediated one.
            const lists = await Promise.all(
                ['owners', 'admins', 'members'].map((what) =>
                    backend.request<Array<{ jid?: string }>>('muc', 'get_list', { ...args, what }).catch(() => null),
                ),
            );
            for (const l of lists) for (const i of Array.isArray(l) ? l : []) members.add(String(i.jid ?? '').split('/')[0]!.toLowerCase());
        }
        if (membersOnly && info && (mine === 'owner' || mine === 'admin')) {
            const lists = await Promise.all(
                ['owners', 'admins', 'members', 'outcasts'].map((what) =>
                    backend.request<Array<{ jid?: string }>>('muc', 'get_list', { ...args, what }).catch(() => null),
                ),
            );
            if (lists.every((l) => Array.isArray(l))) {
                const bare = (l: Array<{ jid?: string }> | null) => l!.map((i) => String(i.jid ?? '').split('/')[0]!.toLowerCase());
                const listed = new Set(lists.flatMap(bare));
                for (const j of lists.slice(0, 3).flatMap(bare)) members.add(j);
                for (const jid of all.filter((j) => !listed.has(j.toLowerCase()))) {
                    try {
                        await backend.request('muc', 'affiliation', { ...args, target: jid, affiliation: 'member' });
                        out.granted.push(jid);
                        members.add(jid.toLowerCase());
                    } catch (err) {
                        out.failed.push({ jid, message: reason(err) });
                    }
                }
            }
        }
        for (const jid of all) {
            this.invite(jid, why, membersOnly && !members.has(jid.toLowerCase()));
            out.sent.push(jid);
        }
        return out;
    }

    /**
     * The people and our own nick read once, awaited: what `inviteAll`
     * decides by, for a room no page has open (`inviteOnce`).
     */
    async readOnce(): Promise<void> {
        if (!this.#acc || !this.room) return;
        const gen = this.#gen;
        const args = { acc: this.#acc, jid: this.room };
        const backend = this.#store.backend;
        const [people, nick] = await Promise.all([
            backend.request<unknown>('muc', 'people', args).catch(() => null),
            backend.request<string>('muc', 'my_nick', args).catch(() => ''),
        ]);
        if (gen !== this.#gen) return;
        this.patch({ ...(people ? splitPeople(people) : {}), myNick: String(nick ?? '') });
    }

    setSubject(body: string): void {
        this.#notify('muc', 'subject', { body });
    }

    /** Ask for voice; the room's composer and the You card say Asked for a while (state/voice-requests.ts). */
    requestVoice(): void {
        voiceRequests(this.#store).ask(this.#acc, this.room);
    }

    /**
     * Kept in the bookmark, so the next join uses it too. A refusal (a nick
     * in use, characters the server's stringprep refuses: state/nick-chars.ts)
     * is told, and the bookmark goes back to the nick the room still has.
     */
    changeNick(nick: string): void {
        if (!nick) return;
        this.#nickTo = nick;
        this.#nickFrom = this.state.myNick;
        this.#notify('bookmarks', 'nick', { nick });
    }

    #nickRefused(condition: string, stanza: string): void {
        const nick = this.#nickTo;
        this.#nickTo = '';
        if (!nick || !this.state.joined) return;
        const why =
            condition === 'conflict'
                ? t('Someone in this room already uses your nickname.')
                : isNickCharsRefusal(condition, stanza, nick)
                  ? nickCharsRefusal(nick)
                  : t('The room does not take this nickname.');
        this.#store.ui.toast(why, 6000);
        if (this.#nickFrom) this.#notify('bookmarks', 'item', { nick: this.#nickFrom });
    }

    #action(label: string, method: string, extra: Record<string, JsonValue>, done?: () => void): void {
        if (!this.#acc || !this.room) return;
        this.#store.backend
            .request('muc', method, { acc: this.#acc, jid: this.room, ...extra })
            .then(() => done?.())
            .catch((err: unknown) => this.onActionFailed(label, reason(err)));
    }

    #notify(module: string, method: string, extra: Record<string, JsonValue>): void {
        if (!this.#acc || !this.room) return;
        this.#store.backend.notify(module, method, { acc: this.#acc, jid: this.room, ...extra });
    }

    /** `muc people` once the burst is over: one read for a join's presences. */
    #readPeopleSoon(): void {
        if (this.#peopleTimer !== undefined || !this.#acc || !this.room) return;
        this.#peopleTimer = setTimeout(() => {
            this.#peopleTimer = undefined;
            this.#readPeople();
        }, PEOPLE_READ_MS);
    }

    #readPeople(): void {
        const gen = this.#gen;
        const asked = ++this.#peopleGen;
        const senders = this.#sendersDue;
        this.#sendersDue = false;
        const args = { acc: this.#acc, jid: this.room, ...(senders ? { senders: true } : {}) };
        const { backend } = this.#store;
        const read = backend.request<unknown>('muc', 'people', args);
        backend
            .taken(read, (v) => {
                if (gen !== this.#gen || asked !== this.#peopleGen) return;
                const got = splitPeople(v);
                if (senders) this.#senderRows = got.absent.filter((o) => isFlag(o.sender));
                else if (this.#senderRows.length) got.absent = withSenders(got, this.#senderRows);
                this.patch(got);
            })
            .catch(() => {
                // Not read: asked again with the next read.
                if (senders) this.#sendersDue = true;
            });
    }

    /**
     * A presence moves its row at once (a role change between groups, a new
     * show), keeping what `people` gave it (its key, other nicks); the read
     * that follows settles who is who.
     */
    /** Presences on their way to the rows (`PRESENCE_BATCH_MS`), by nick: the latest of each. */
    #presences = new Map<string, Occupant>();
    #presenceTimer: ReturnType<typeof setTimeout> | undefined;

    #queuePresence(o: Occupant): void {
        if (!o.nick) return;
        this.#presences.delete(o.nick);
        this.#presences.set(o.nick, o);
        this.#presenceTimer ??= setTimeout(() => this.flushPresences(), PRESENCE_BATCH_MS);
    }

    /** The queued presences into the rows now: one sort, one patch, for the lot. */
    flushPresences(): void {
        clearTimeout(this.#presenceTimer);
        this.#presenceTimer = undefined;
        if (!this.#presences.size) return;
        const batch = [...this.#presences.values()];
        notePhase(`room presences ${batch.length}`);
        this.#presences.clear();
        const occupants = [...this.state.occupants];
        // Each row by its nick and by the other nicks merged into it.
        const at = new Map<string, number>();
        const also = new Map<string, number>();
        occupants.forEach((x, i) => {
            at.set(x.nick, i);
            for (const n of x.also ?? []) if (!also.has(n)) also.set(n, i);
        });
        const nicks = new Set<string>();
        const reals = new Set<string>();
        const ids = new Set<string>();
        let moved = false;
        for (const o of batch) {
            const i = at.get(o.nick) ?? also.get(o.nick);
            const had = i === undefined ? undefined : occupants[i];
            if (had && had.nick !== o.nick) continue;
            // A presence carries all the hats its occupant wears (none: no
            // <hats/>), so one without takes them off (RV18 L6).
            const row: Occupant = had ? { ...had, ...o, hats: o.hats ?? [], present: true } : { ...o, present: true };
            if (i === undefined) {
                at.set(o.nick, occupants.length);
                occupants.push(row);
            } else occupants[i] = row;
            moved = true;
            // Back in: no longer among the absent.
            nicks.add(o.nick);
            const real = (o.jid ?? '').split('/')[0]!.toLowerCase();
            if (real) reals.add(real);
            if (o.occupant_id) ids.add(o.occupant_id);
        }
        if (!moved) return;
        const absent = this.state.absent.filter(
            (a) => !(a.nick && nicks.has(a.nick)) && !reals.has((a.jid ?? '').toLowerCase()) && !(a.occupant_id && ids.has(a.occupant_id)),
        );
        this.patch({ occupants: occupants.sort(compareOccupants), absent });
        this.#readPeopleSoon();
    }

    #drop(nick: string): void {
        if (!this.state.occupants.some((o) => o.nick === nick)) return;
        this.patch({ occupants: this.state.occupants.filter((o) => o.nick !== nick) });
    }

    #clear(): void {
        this.#gen++;
        clearTimeout(this.#peopleTimer);
        this.#peopleTimer = undefined;
        this.#senderRows = [];
        this.patch({ occupants: [], absent: [], subject: '', myNick: '', joined: false });
    }

}
