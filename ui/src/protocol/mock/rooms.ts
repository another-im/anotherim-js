import type { JsonValue } from '../frames.js';
import type { ChatEntry, Message, Occupant } from '../model.js';
import { findMockHandler, mockHandler, mockStartup, type MockContext } from './handlers.js';
import { AVATARS, nowUs } from './fixtures.js';

/*
 * The MUC service's side of the world: what `conference.another.im` lists
 * when asked (disco#items, in the service's own order, with the occupant
 * counts some services put in the name), and the nick tacky joins with.
 */

const LISTED: Record<string, Array<{ jid: string; name: string; occupants: number }>> = {
    'conference.another.im': [
        { jid: 'discuss@conference.another.im', name: 'Discuss another.im', occupants: 31 },
        { jid: 'tacky@conference.another.im', name: 'tacky', occupants: 4 },
        { jid: 'pond@conference.another.im', name: 'The duck pond', occupants: 12 },
        { jid: 'tcl@conference.another.im', name: 'Tcl 9 and friends', occupants: 0 },
        { jid: 'quiet@conference.another.im', name: '', occupants: 1 },
    ],
    // The Telegram gateway's chats and channels: a room service of the own server (people.ts).
    'telegram.example.org': [
        { jid: '-1001003307527@telegram.example.org', name: 'Telegram Info', occupants: 0 },
        { jid: '-1001004325579@telegram.example.org', name: 'Tallinn cyclists', occupants: 0 },
    ],
    // Another server's rooms, for Join room's "Rooms on another server":
    // example.org lists its room service in its disco#items (people.ts).
    'conference.example.org': [
        { jid: 'lobby@conference.example.org', name: 'Example lobby', occupants: 7 },
        { jid: 'club@conference.example.org', name: 'The club', occupants: 3 },
    ],
};

/** A room that wants a password (`club`, password `duck`): a join without it fails not-authorized. */
export const MOCK_PASSWORD_ROOM = 'club@conference.example.org';
export const MOCK_ROOM_PASSWORD = 'duck';

/** Another server's room service, as its domain's disco#items name it. */
export const MOCK_OTHER_DOMAIN = 'example.org';
export const MOCK_OTHER_SERVICE = 'conference.example.org';

mockHandler('muc.discover_rooms', (args) => {
    const service = String(args.jid ?? '');
    const rooms = LISTED[service];
    if (!rooms) throw new Error(`remote-server-not-found: ${service}`);
    return rooms as unknown as JsonValue;
});

mockHandler('bookmarks.default_nick', (_args, ctx) => ctx.acc.split('@')[0] ?? 'me');

/*
 * Who is in the rooms, and what the account may do about them. The account
 * is the owner and a moderator of `tacky`, so every verb of the room menu and
 * the occupant menu has someone to be tried on; its caps against each
 * occupant are worked out the way tacky's `WithCaps` does, relative to that.
 */

const ME = 'ann';

type Row = Omit<Occupant, 'caps'>;

/** A room of the mock: its subject, who is in it, and who belongs to it and is not (`away`, `muc people`'s absent). */
export interface MockRoom {
    subject: string;
    occupants: Row[];
    away?: Row[];
    /** A MUX room's members `mux participants` alone tells of, not `muc people`: its lists have them too. */
    members?: Row[];
    /** The ban list (`muc get_list -what outcasts`): bare JIDs, each with the ban's reason. */
    outcasts?: Array<{ jid: string; reason?: string }>;
    /** Its MUC/Sub subscribers (`mucsub subscribers`); a JID '' where the room names one by nick alone. */
    subscribers?: Array<{ jid: string; nick: string }>;
}

/** The rooms' members by room; showcase.ts puts its own rooms here. */
export const MOCK_ROOMS: Record<string, MockRoom> = {
    'tacky@conference.another.im': {
        subject: 'Tacky in the browser -- stage 5 is the crux',
        occupants: [
            { nick: 'ann', jid: 'ann@another.im', role: 'moderator', affiliation: 'owner', show: '', status: '' },
            {
                nick: 'pavel',
                jid: 'pavel@another.im',
                role: 'moderator',
                affiliation: 'admin',
                show: '',
                status: 'Reviewing the storage crate',
                hats: [{ uri: 'urn:uuid:5b0e1c6e-hat-release', title: 'Release captain', hue: 210 }],
            },
            { nick: 'mira', jid: 'mira@example.org', role: 'participant', affiliation: 'member', show: 'away', status: 'At the pond' },
            { nick: 'Kalev', role: 'participant', affiliation: 'none', show: 'dnd', status: '' },
            { nick: 'reed', jid: 'reed@example.net', role: 'visitor', affiliation: 'none', show: 'xa', status: 'lurking' },
            { nick: 'bot', role: 'participant', affiliation: 'none', show: 'chat', status: '' },
        ],
        // Members and subscribers not in the room now, who can be
        // mentioned all the same: a
        // member, an admin seen leaving two days ago, a member who also
        // follows the room by MUC/Sub, a subscriber the room names by nick
        // alone, one known only from the room's messages.
        away: [
            { nick: 'ilmar', jid: 'ilmar@another.im', role: 'none', affiliation: 'member', show: '', status: '', occupant_id: 'occ-ilmar' },
            { nick: 'kadri', jid: 'kadri@example.org', role: 'none', affiliation: 'member', show: '', status: '', subscribed: true },
            { nick: 'lena', role: 'none', affiliation: 'none', show: '', status: '', sender: true },
            { nick: 'oskar', role: 'none', affiliation: 'none', show: '', status: '', subscribed: true },
            {
                nick: 'Tiiu',
                jid: 'tiiu@example.org',
                role: 'none',
                affiliation: 'admin',
                show: '',
                status: '',
                hats: [{ uri: 'urn:uuid:5b0e1c6e-hat-docs', title: 'Docs', hue: 40 }],
                left: Math.floor(Date.now() / 1000) - 2 * 86_400 - 3600,
            },
        ],
        outcasts: [{ jid: 'spam@bad.example', reason: 'Spam links' }],
        // oskar from `away`, and mira, who is in the room and subscribed as well.
        subscribers: [
            { jid: '', nick: 'oskar' },
            { jid: 'kadri@example.org', nick: 'kadri' },
            { jid: 'mira@example.org', nick: 'mira' },
        ],
    },
    '-1001234567@telegram.example.org': {
        subject: 'Sunday ride: Raadi at ten',
        occupants: [
            { nick: 'ann', jid: 'ann@another.im', role: 'participant', affiliation: 'member', show: '', status: '' },
            { nick: 'Mari Kask', jid: '100200300@telegram.example.org', role: 'participant', affiliation: 'member', show: '', status: '' },
            { nick: 'Jaan', jid: '100200301@telegram.example.org', role: 'moderator', affiliation: 'owner', show: '', status: '' },
        ],
    },
};

/**
 * A Telegram group through a gateway: a room at the gateway's own
 * domain. libtacky's groups branch says of such a
 * room `room_status` eligible 0 with the reason `gateway`, and refuses
 * `set_enabled -value 1` (`OMEMO ROOM_NOT_ELIGIBLE gateway`); the mock does
 * the same. It is not in the chat list until `anotherim.backend.notify('mock',
 * 'gateway_room', {})` brings it (the smoke test's), so the other screens keep
 * their rows.
 */
export const MOCK_GATEWAY_ROOM = '-1001234567@telegram.example.org';
const GATEWAY_DOMAINS = ['telegram.example.org'];

/** Whether a room is at a gateway's domain (a Telegram group): no OMEMO there. */
export function mockGatewayRoom(room: string): boolean {
    return GATEWAY_DOMAINS.includes(room.split('/')[0]!.split('@')[1] ?? '');
}

mockHandler('mock.gateway_room', (_args, ctx) => {
    const had = ctx.chats.find((c) => c.jid === MOCK_GATEWAY_ROOM);
    if (had) return null;
    const chat: ChatEntry = {
        jid: MOCK_GATEWAY_ROOM,
        name: 'Tartu cyclists',
        source: 'bookmarks',
        room_state: 'joined',
        groupchat: true,
        autojoin: true,
        last_activity: nowUs() - 3 * 3600 * 1_000_000,
        unread: 0,
        unread_mentions: 0,
        approved: true,
        groups: [],
    };
    ctx.chats.push(chat);
    ctx.emit('chatlist', 'Item', { acc: ctx.acc, item: chat as unknown as JsonValue });
    return null;
});

/**
 * The members of a mock room OMEMO would encrypt to (its owners, admins and
 * members' real JIDs, sorted), or null for a room it cannot be used in: the
 * mock's own rooms are taken to be members-only and non-anonymous, any
 * other room joined in the mock to be open to anyone.
 */
export function mockRoomMembers(room: string): string[] | null {
    const r = MOCK_ROOMS[room];
    if (!r) return null;
    return r.occupants
        .filter((o) => !!o.jid && ['owner', 'admin', 'member'].includes(o.affiliation ?? ''))
        .map((o) => o.jid!)
        .sort();
}

function roomsOf(ctx: MockContext): Record<string, MockRoom> {
    let rooms = ctx.state.get('rooms') as Record<string, MockRoom> | undefined;
    if (!rooms) {
        rooms = structuredClone(MOCK_ROOMS);
        ctx.state.set('rooms', rooms);
    }
    return rooms;
}

function room(ctx: MockContext, jid: string) {
    return roomsOf(ctx)[jid.replace(/\?join$/, '')];
}

/** A room another corner of the mock hosts (mock/mux.ts's channels): its members pane and hats as this file's own rooms have them. */
export function mockAddRoom(ctx: MockContext, jid: string, r: MockRoom): void {
    const rooms = roomsOf(ctx);
    if (!rooms[jid]) rooms[jid] = r;
}

/** Who belongs to a room as its bans and standings now have it: whether `user` is banned, the row of `members` it has, and whether the room keeps such rows at all. */
export function mockStanding(ctx: MockContext, jid: string, user: string): { banned: boolean; kept: boolean; member?: Row } {
    const r = room(ctx, jid);
    const member = r?.members?.find((m) => m.jid === user);
    return { banned: !!r?.outcasts?.some((b) => b.jid === user), kept: !!r?.members, ...(member ? { member } : {}) };
}

/** The occupant rows of a room the mock hosts, to change in place (mock/big-room.ts's join); null for one it does not host. */
export function mockRoomOccupants(ctx: MockContext, jid: string): Row[] | null {
    return room(ctx, jid)?.occupants ?? null;
}

/**
 * A room joined by its bookmark that the mock has no people for (an
 * invitation's, one typed in): the room as the service would have it then,
 * with us in it as a participant, so `is_joined`, `people` and the rest
 * answer as for a room we are in. A room the mock knows is left as it is.
 */
export function mockJoinedRoom(ctx: MockContext, jid: string): void {
    const bare = bareRoom(jid);
    if (room(ctx, bare)) return;
    mockAddRoom(ctx, bare, { subject: '', occupants: [{ nick: ME, jid: ctx.acc, role: 'participant', affiliation: 'none', show: '', status: '' }] });
}

/**
 * The members of a room another corner of the mock hosts (mockAddRoom): a
 * MUX channel's, which is an OMEMO room (members-only, non-anonymous,
 * 2026-11-28). Null for a room it does not host.
 */
export function mockAddedRoomMembers(ctx: MockContext, jid: string): string[] | null {
    const r = room(ctx, jid);
    if (!r) return null;
    return r.occupants
        .filter((o) => !!o.jid && ['owner', 'admin', 'member'].includes(o.affiliation ?? ''))
        .map((o) => o.jid!)
        .sort();
}

/**
 * What we may do to this one (`muc.tcl` WithCaps / OccupantCaps), from our
 * own standing in the room, `mine` (ann owns `tacky`, so there it is an
 * owner-moderator's): a moderator's role verbs (XEP-0045 §8), an admin's
 * membership and bans of those below them (§9), an owner's every
 * affiliation (§10). A plain participant or member may do none of it.
 */
export function withCaps(o: Row, mine?: Row): Occupant {
    const self = o.nick === ME;
    const affiliation = o.affiliation ?? 'none';
    const owner = (mine?.affiliation ?? 'owner') === 'owner';
    const admin = owner || mine?.affiliation === 'admin';
    const moderator = (mine?.role ?? 'moderator') === 'moderator';
    // Those an admin who is no owner may not touch: the admins and owners.
    const below = owner || (affiliation !== 'admin' && affiliation !== 'owner');
    const other = !self && affiliation !== 'owner';
    const real = !self && !!o.jid;
    return {
        ...o,
        caps: {
            kick: moderator && other && affiliation !== 'admin',
            ban: admin && below && other && real,
            make_moderator: admin && !self && o.role !== 'moderator',
            revoke_moderator: admin && !self && o.role === 'moderator' && affiliation !== 'admin' && affiliation !== 'owner',
            grant_voice: moderator && !self && o.role === 'visitor',
            revoke_voice: moderator && !self && o.role === 'participant',
            grant_membership: admin && real && affiliation === 'none',
            revoke_membership: admin && real && affiliation === 'member',
            make_member: owner && real && (affiliation === 'admin' || affiliation === 'owner'),
            make_admin: owner && real && affiliation !== 'admin',
            make_owner: owner && real && affiliation !== 'owner',
            unsubscribe: false,
        },
    };
}

/** Our own row in a room the mock hosts, whose standing the caps above are worked out from. */
function ownRow(ctx: MockContext, jid: string): Row | undefined {
    return room(ctx, jid)?.occupants.find((x) => x.nick === ME);
}

/**
 * What the owner may do to someone absent (`muc.tcl` AbsentCaps): the
 * affiliation verbs by their real JID, no role verb, and Unsubscribe for a
 * subscriber the room names by JID, where the room does MUC/Sub and we
 * moderate it (a moderator's role, an admin's or owner's affiliation).
 */
export function absentCaps(o: Row, mine: Row | undefined, mucsub: boolean): Occupant['caps'] {
    const caps = withCaps({ ...o, role: 'none' }, mine).caps;
    const real = !!o.jid;
    const owner = (mine?.affiliation ?? 'owner') === 'owner';
    const admin = owner || mine?.affiliation === 'admin';
    return {
        ...caps,
        kick: false,
        make_moderator: false,
        revoke_moderator: false,
        grant_voice: false,
        revoke_voice: false,
        ban: admin && real && o.affiliation !== 'owner' && (owner || o.affiliation !== 'admin'),
        unsubscribe: mucsub && (admin || (mine?.role ?? 'moderator') === 'moderator') && real && !!o.subscribed,
    };
}

/** The one room whose disco#info names MUC/Sub (and hats): tacky. */
function mucsubRoom(bare: string): boolean {
    return bare === 'tacky@conference.another.im';
}

function joined(ctx: MockContext, jid: string): boolean {
    const bare = jid.replace(/\?join$/, '');
    const chat = ctx.chats.find((c) => c.groupchat && c.jid.replace(/\?join$/, '') === bare);
    return !!chat && chat.room_state !== 'idle' && !!room(ctx, bare);
}

mockHandler('muc.is_joined', (_args, ctx) => joined(ctx, ctx.jid));
mockHandler('muc.my_nick', (_args, ctx) => (joined(ctx, ctx.jid) ? ME : ''));
/** Our own role and affiliation in a room we are in (ann owns `tacky`), '' elsewhere: tacky's `muc my_role` / `my_affiliation`. */
export function mockOwnOccupant(ctx: MockContext, jid: string): { role?: string; affiliation?: string } | undefined {
    return joined(ctx, jid) ? room(ctx, jid)?.occupants.find((o) => o.nick === ME) : undefined;
}
mockHandler('muc.my_role', (_args, ctx) => mockOwnOccupant(ctx, ctx.jid)?.role ?? '');
mockHandler('muc.my_affiliation', (_args, ctx) => mockOwnOccupant(ctx, ctx.jid)?.affiliation ?? '');
mockHandler('muc.get_subject', (_args, ctx) => (joined(ctx, ctx.jid) ? (room(ctx, ctx.jid)?.subject ?? '') : ''));
mockHandler('muc.occupants', (_args, ctx) =>
    joined(ctx, ctx.jid) ? ((room(ctx, ctx.jid)?.occupants ?? []).map((o) => withCaps(o, ownRow(ctx, ctx.jid))) as unknown as JsonValue) : [],
);

const GROUP_RANK: Record<string, number> = { moderator: 0, participant: 1, visitor: 2, other: 3 };

/**
 * `muc people` as libtacky answers it: those here by group and nick, each
 * with key, occupant, present, self and group; then the absent (the room's
 * `away`, and those given an affiliation while out of it) by name.
 */
mockHandler('muc.people', (_args, ctx) => {
    const bare = bareRoom(ctx.jid);
    const r = room(ctx, bare);
    if (!r || !joined(ctx, bare)) return { list: 'none', groups: {}, me: { request_voice: false, destroy: false }, people: [] } as unknown as JsonValue;
    const here = r.occupants.map((o) => {
        const role = o.role ?? '';
        const group = ['moderator', 'participant', 'visitor'].includes(role) ? role : 'other';
        return { ...withCaps(o, ownRow(ctx, bare)), jid: o.jid ?? '', key: o.jid || `nick:${o.nick}`, occupant: `${bare}/${o.nick}`, present: true, self: o.nick === ME, group };
    });
    here.sort((a, b) => GROUP_RANK[a.group]! - GROUP_RANK[b.group]! || a.nick.toLowerCase().localeCompare(b.nick.toLowerCase()));
    const seen = new Set(here.map((p) => p.jid).filter(Boolean));
    const away: Row[] = [...(r.away ?? [])];
    for (const [jid, affiliation] of absent(ctx, bare)) {
        if (!seen.has(jid) && !away.some((a) => a.jid === jid) && ['owner', 'admin', 'member'].includes(affiliation)) {
            away.push({ nick: '', jid, role: 'none', affiliation, show: '', status: '' });
        }
    }
    const gone = away
        .filter((a) => !(a.jid && seen.has(a.jid)) && !here.some((p) => p.nick === a.nick && !a.jid))
        .map((a) => ({
            ...a,
            jid: a.jid ?? '',
            caps: absentCaps(a, ownRow(ctx, bare), mucsubRoom(bare)),
            key: a.jid || (a.occupant_id ? `occ:${a.occupant_id}` : `nick:${a.nick}`),
            occupant: '',
            present: false,
            self: false,
            group: 'absent',
            role: 'none',
        }))
        .sort((a, b) => (a.nick || a.jid).toLowerCase().localeCompare((b.nick || b.jid).toLowerCase()));
    const people = [...here, ...gone];
    const groups: Record<string, number> = {};
    for (const p of people) groups[p.group] = (groups[p.group] ?? 0) + 1;
    return { list: 'complete', groups, me: { request_voice: false, destroy: true }, people } as unknown as JsonValue;
});

/** Tell the page about one row, as a presence would, and that the people moved. */
function presence(ctx: MockContext, jid: string, o: Row): void {
    ctx.emit('muc', 'Presence', { acc: ctx.acc, jid, nick: o.nick, occupant: withCaps(o, ownRow(ctx, jid)) as unknown as JsonValue });
    ctx.emit('muc', 'PeopleChanged', { acc: ctx.acc, jid });
}

function gone(ctx: MockContext, jid: string, nick: string): void {
    const r = room(ctx, jid);
    if (!r) return;
    r.occupants = r.occupants.filter((o) => o.nick !== nick);
    ctx.emit('muc', 'Unavailable', { acc: ctx.acc, jid, nick, reason: '', codes: [] });
    ctx.emit('muc', 'PeopleChanged', { acc: ctx.acc, jid });
}

/*
 * XEP-0317 hats (libtacky's `muc hats` and the rest): the tacky room has
 * them; ann owns it, so every command is hers to run.
 */
interface MockHats {
    defined: Array<{ uri: string; title: string; hue?: number }>;
}

function hatsOf(ctx: MockContext, jid: string): MockHats {
    const key = `hats:${bareRoom(jid)}`;
    let h = ctx.state.get(key) as MockHats | undefined;
    if (!h) {
        h = {
            defined: [
                { uri: 'urn:uuid:5b0e1c6e-hat-release', title: 'Release captain', hue: 210 },
                { uri: 'urn:uuid:5b0e1c6e-hat-docs', title: 'Docs', hue: 40 },
            ],
        };
        ctx.state.set(key, h);
    }
    return h;
}

function hatRoom(ctx: MockContext): MockRoom {
    const r = room(ctx, ctx.jid);
    if (!r) throw new Error('item-not-found');
    return r;
}

mockHandler('muc.hats', (_args, ctx) => {
    hatRoom(ctx);
    return hatsOf(ctx, ctx.jid).defined as unknown as JsonValue;
});

mockHandler('muc.assigned_hats', (_args, ctx) => {
    const r = hatRoom(ctx);
    const out: Array<{ jid: string; uri: string; title: string; hue?: number }> = [];
    for (const o of [...r.occupants, ...(r.away ?? [])]) {
        if (!o.jid) continue;
        for (const h of o.hats ?? []) out.push({ jid: o.jid, ...h });
    }
    return out as unknown as JsonValue;
});

mockHandler('muc.create_hat', (args, ctx) => {
    const r = hatRoom(ctx);
    const h = hatsOf(ctx, ctx.jid);
    const uri = String(args.uri ?? '');
    const title = String(args.title ?? '');
    if (!uri || !title) throw new Error('bad-request');
    const hat = { uri, title, ...(typeof args.hue === 'number' ? { hue: args.hue } : {}) };
    const at = h.defined.findIndex((x) => x.uri === uri);
    h.defined = at < 0 ? [...h.defined, hat] : h.defined.map((x) => (x.uri === uri ? hat : x));
    // XEP-0317 3.2: a hat changed under its URI is shown anew on whoever wears it.
    for (const o of [...r.occupants, ...(r.away ?? [])]) {
        if (!o.hats?.some((x) => x.uri === uri)) continue;
        o.hats = o.hats.map((x) => (x.uri === uri ? hat : x));
        if (r.occupants.includes(o)) ctx.later(() => presence(ctx, bareRoom(ctx.jid), o), 100);
    }
    return '';
});

mockHandler('muc.destroy_hat', (args, ctx) => {
    const r = hatRoom(ctx);
    const uri = String(args.uri ?? '');
    const h = hatsOf(ctx, ctx.jid);
    h.defined = h.defined.filter((x) => x.uri !== uri);
    for (const o of [...r.occupants, ...(r.away ?? [])]) {
        if (o.hats?.some((x) => x.uri === uri)) {
            o.hats = o.hats.filter((x) => x.uri !== uri);
            if (r.occupants.includes(o)) ctx.later(() => presence(ctx, bareRoom(ctx.jid), o), 100);
        }
    }
    return '';
});

function wearHat(ctx: MockContext, args: Record<string, unknown>, on: boolean): string {
    const r = hatRoom(ctx);
    const user = String(args.user ?? '').split('/')[0]!;
    const uri = String(args.uri ?? '');
    const hat = hatsOf(ctx, ctx.jid).defined.find((x) => x.uri === uri);
    if (!hat) throw new Error('item-not-found');
    const o = [...r.occupants, ...(r.away ?? [])].find((x) => x.jid === user);
    if (!o) throw new Error('item-not-found');
    const rest = (o.hats ?? []).filter((x) => x.uri !== uri);
    o.hats = on ? [...rest, hat] : rest;
    if (r.occupants.includes(o)) ctx.later(() => presence(ctx, bareRoom(ctx.jid), o), 100);
    else ctx.later(() => ctx.emit('muc', 'PeopleChanged', { acc: ctx.acc, jid: bareRoom(ctx.jid) }), 100);
    return '';
}

mockHandler('muc.assign_hat', (args, ctx) => wearHat(ctx, args, true));
mockHandler('muc.unassign_hat', (args, ctx) => wearHat(ctx, args, false));

function find(ctx: MockContext, args: Record<string, unknown>): Row {
    const o = room(ctx, ctx.jid)?.occupants.find((x) => x.nick === args.nick || (!!args.target && x.jid === args.target));
    if (!o) throw new Error('item-not-found');
    return o;
}

/** The room's refusal of a verb our standing does not give (a participant's kick, a member's ban). */
function mayOnly(ctx: MockContext, ok: (mine: Row) => boolean): void {
    const mine = ownRow(ctx, ctx.jid);
    if (mine && !ok(mine)) throw new Error('forbidden: you may not do that in this room');
}

mockHandler('muc.kick', (args, ctx) => {
    mayOnly(ctx, (m) => m.role === 'moderator');
    const o = find(ctx, args);
    if (o.affiliation === 'owner') throw new Error('not-allowed: an owner cannot be kicked');
    ctx.later(() => gone(ctx, ctx.jid, o.nick), 200);
    return '';
});

mockHandler('muc.role', (args, ctx) => {
    // Voice is a moderator's to give; moderation an admin's or owner's (XEP-0045 §8.6, §9.6).
    const moderation = args.role === 'moderator' || (args.role === 'participant' && find(ctx, args).role === 'moderator');
    mayOnly(ctx, (m) => (moderation ? m.affiliation === 'owner' || m.affiliation === 'admin' : m.role === 'moderator'));
    const o = find(ctx, args);
    o.role = String(args.role ?? o.role);
    ctx.later(() => presence(ctx, ctx.jid, o), 200);
    return '';
});

/*
 * The affiliations of people not in the room (an invitee made a member, say),
 * kept per room beside its occupants' own.
 */
function absent(ctx: MockContext, jid: string): Map<string, string> {
    const key = `affiliations:${jid.replace(/\?join$/, '')}`;
    let m = ctx.state.get(key) as Map<string, string> | undefined;
    if (!m) {
        m = new Map();
        ctx.state.set(key, m);
    }
    return m;
}

/** What a mock room says it is: its own rooms members-only and non-anonymous (mockRoomMembers), until its owner says otherwise. */
mockHandler('muc.room_info', (_args, ctx) => {
    const r = room(ctx, ctx.jid);
    const cfg = r ? configs(ctx).get(bareRoom(ctx.jid)) : undefined;
    const members_only = !!r && (cfg ? configValue(cfg, 'muc#roomconfig_membersonly') === '1' : true);
    const non_anonymous = !!r && (cfg ? configValue(cfg, 'muc#roomconfig_whois') === 'anyone' : true);
    const features = mucsubRoom(bareRoom(ctx.jid)) ? [...(ctx.state.get('noHats') ? [] : ['urn:xmpp:hats:0']), 'urn:xmpp:mucsub:0'] : [];
    const on = (v: string, dflt: boolean) => (cfg ? configValue(cfg, v) === '1' : dflt);
    return {
        jid: ctx.jid,
        fetched: !!r,
        members_only,
        non_anonymous,
        public: !!r && on('muc#roomconfig_publicroom', true),
        moderated: !!r && on('muc#roomconfig_moderatedroom', false),
        persistent: !!r && on('muc#roomconfig_persistentroom', true),
        password_protected: !!r && on('muc#roomconfig_passwordprotectedroom', false),
        features,
    } as unknown as JsonValue;
});

/** The smoke test's room without hats: the tacky room's disco#info names no urn:xmpp:hats:0 from now on (an older server, enable_hats off). */
mockHandler('mock.room_no_hats', (_args, ctx) => {
    ctx.state.set('noHats', true);
    return null;
});

/*
 * The owner's configuration form (XEP-0045 §10.2), as ejabberd 26.09's
 * mod_muc sends it: FORM_TYPE, the registry's fields with its labels and a
 * few of its own (public_list, allow_private_messages_from_visitors). Only
 * a room whose owner the account is answers it (ann owns `tacky`); any
 * other refuses as a room does, forbidden. A submit takes the answers into
 * the room's form, the name into its chat list row, and is refused, as
 * not-acceptable, for a password-protected room with no password.
 */
interface MockField {
    var: string;
    type: string;
    label: string;
    value: string[];
    options?: Array<{ label: string; value: string }>;
    required?: boolean;
    desc?: string;
}

const opts = (...pairs: Array<[string, string]>) => pairs.map(([value, label]) => ({ value, label }));

function ejabberdForm(name: string): MockField[] {
    return [
        { var: 'FORM_TYPE', type: 'hidden', label: '', value: ['http://jabber.org/protocol/muc#roomconfig'] },
        { var: 'muc#roomconfig_roomname', type: 'text-single', label: 'Room title', value: [name] },
        { var: 'muc#roomconfig_roomdesc', type: 'text-single', label: 'Room description', value: ['Where libtacky and its clients are worked on'] },
        { var: 'muc#roomconfig_lang', type: 'text-single', label: 'Natural Language for Room Discussions', value: ['en'] },
        { var: 'muc#roomconfig_persistentroom', type: 'boolean', label: 'Make room persistent', value: ['1'] },
        { var: 'muc#roomconfig_publicroom', type: 'boolean', label: 'Make room public searchable', value: ['1'] },
        { var: 'public_list', type: 'boolean', label: 'Make participants list public', value: ['1'] },
        { var: 'muc#roomconfig_passwordprotectedroom', type: 'boolean', label: 'Make room password protected', value: ['0'] },
        { var: 'muc#roomconfig_roomsecret', type: 'text-private', label: 'Password', value: [] },
        {
            var: 'muc#roomconfig_maxusers',
            type: 'list-single',
            label: 'Maximum Number of Occupants',
            value: ['200'],
            options: opts(['5', '5'], ['10', '10'], ['20', '20'], ['30', '30'], ['50', '50'], ['100', '100'], ['200', '200']),
        },
        {
            var: 'muc#roomconfig_whois',
            type: 'list-single',
            label: 'Present real Jabber IDs to',
            value: ['anyone'],
            options: opts(['moderators', 'moderators only'], ['anyone', 'anyone']),
        },
        {
            var: 'muc#roomconfig_presencebroadcast',
            type: 'list-multi',
            label: 'Roles for which Presence is Broadcasted',
            value: ['moderator', 'participant', 'visitor'],
            options: opts(['moderator', 'Moderator'], ['participant', 'Participant'], ['visitor', 'Visitor']),
        },
        { var: 'muc#roomconfig_membersonly', type: 'boolean', label: 'Make room members-only', value: ['1'] },
        // Off, as the room's disco#info says it (muc#roomconfig_moderatedroom read by `room_info`, unmoderated until its owner says otherwise).
        { var: 'muc#roomconfig_moderatedroom', type: 'boolean', label: 'Make room moderated', value: ['0'] },
        { var: 'muc#roomconfig_members_by_default', type: 'boolean', label: 'Default users as participants', value: ['1'] },
        { var: 'muc#roomconfig_changesubject', type: 'boolean', label: 'Allow users to change the subject', value: ['0'] },
        {
            var: 'muc#roomconfig_allowpm',
            type: 'list-single',
            label: 'Allow users to send private messages',
            value: ['anyone'],
            options: opts(['anyone', 'Anyone'], ['participants', 'Anyone with Voice'], ['moderators', 'Moderators Only'], ['none', 'Nobody']),
        },
        { var: 'muc#roomconfig_allowinvites', type: 'boolean', label: 'Allow users to send invites', value: ['0'] },
        { var: 'muc#roomconfig_allowvoicerequests', type: 'boolean', label: 'Allow visitors to send voice requests', value: ['1'] },
        {
            var: 'muc#roomconfig_voicerequestmininterval',
            type: 'text-single',
            label: 'Minimum interval between voice requests (in seconds)',
            value: ['1800'],
        },
        { var: 'muc#roomconfig_allow_subscription', type: 'boolean', label: 'Allow subscription', value: ['0'] },
        { var: 'muc#roomconfig_mam', type: 'boolean', label: 'Enable message archiving', value: ['1'] },
    ];
}

function bareRoom(jid: string): string {
    return jid.replace(/\?join$/, '');
}

function configs(ctx: MockContext): Map<string, MockField[]> {
    let m = ctx.state.get('room-configs') as Map<string, MockField[]> | undefined;
    if (!m) {
        m = new Map();
        ctx.state.set('room-configs', m);
    }
    return m;
}

function configValue(fields: MockField[], v: string): string {
    return fields.find((f) => f.var === v)?.value[0] ?? '';
}

function ownConfig(ctx: MockContext): MockField[] {
    const jid = bareRoom(ctx.jid);
    const me = room(ctx, jid)?.occupants.find((o) => o.nick === ME);
    if (!me || me.affiliation !== 'owner' || !joined(ctx, jid)) throw new Error('You do not have permission to do that');
    let cfg = configs(ctx).get(jid);
    if (!cfg) {
        const chat = ctx.chats.find((c) => bareRoom(c.jid) === jid);
        cfg = ejabberdForm(chat?.name || jid.split('@')[0]!);
        configs(ctx).set(jid, cfg);
    }
    return cfg;
}

/*
 * The room's picture as its owner stores it (XEP-0486, `muc set_avatar`):
 * refused to anyone else, as a room refuses its vCard; then the read-back
 * `<Update>` libtacky gives, the bytes where `avatar.data` looks.
 */
mockHandler('muc.set_avatar', (args, ctx) => {
    const jid = bareRoom(ctx.jid);
    ownConfig(ctx);
    const data = String(args.data ?? '');
    if (data) AVATARS[jid] = { hash: `mock-room-${data.length.toString(16)}-${Date.now().toString(16)}`, data };
    else delete AVATARS[jid];
    const hash = AVATARS[jid]?.hash ?? '';
    ctx.later(() => ctx.emit('avatar', 'Update', { acc: ctx.acc, jid, hash }), 10);
    return '';
});

mockHandler('muc.get_config', (_args, ctx) => ({ type: 'form', title: 'Configuration of room ' + bareRoom(ctx.jid), fields: structuredClone(ownConfig(ctx)) }) as unknown as JsonValue);

mockHandler('muc.set_config', (args, ctx) => {
    const cfg = ownConfig(ctx);
    const form = (args.form ?? {}) as { type?: string; fields?: Array<{ var?: string; type?: string; value?: string[] }> };
    const sent = new Map((form.fields ?? []).filter((f) => f.var).map((f) => [f.var!, f.value ?? []]));
    if (sent.get('FORM_TYPE')?.[0] !== 'http://jabber.org/protocol/muc#roomconfig') throw new Error('The server could not read that request');
    const next = cfg.map((f) => (sent.has(f.var) ? { ...f, value: [...sent.get(f.var)!] } : f));
    if (configValue(next, 'muc#roomconfig_passwordprotectedroom') === '1' && !configValue(next, 'muc#roomconfig_roomsecret')) {
        throw new Error('The server did not accept that: a password-protected room needs a password');
    }
    configs(ctx).set(bareRoom(ctx.jid), next);
    const name = configValue(next, 'muc#roomconfig_roomname');
    const chat = ctx.chats.find((c) => bareRoom(c.jid) === bareRoom(ctx.jid));
    if (chat && name && chat.name !== name) {
        chat.name = name;
        ctx.emit('chatlist', 'Item', { acc: ctx.acc, item: chat as unknown as JsonValue });
    }
    // The room's notice of it (status 104), and the description libtacky asks again after one.
    ctx.later(() => {
        ctx.emit('muc', 'ConfigChanged', { acc: ctx.acc, jid: bareRoom(ctx.jid), codes: [104] });
        roomInfoTold(ctx, bareRoom(ctx.jid));
    }, 100);
    return '';
});

/** `<RoomInfo>`: what `room_info` answers now, as libtacky tells it on joining and after a configuration change. */
function roomInfoTold(ctx: MockContext, jid: string): void {
    const info = findMockHandler('muc.room_info')?.({ acc: ctx.acc, jid }, { ...ctx, jid });
    ctx.emit('muc', 'RoomInfo', { acc: ctx.acc, jid, info: (info ?? {}) as JsonValue });
}

/**
 * An affiliation list as libtacky's `get_list` answers it ({jid nick role
 * affiliation reason?}): the occupants' real JIDs with it, the absent
 * members (`away`) and the people given it while out of the room, and for
 * `outcasts` the ban list with its reasons.
 */
mockHandler('muc.get_list', (args, ctx) => {
    const what = String(args.what ?? '').replace(/s$/, '');
    const r = room(ctx, ctx.jid);
    if (!r) throw new Error('item-not-found');
    if (what === 'outcast') {
        const banned = (r.outcasts ?? []).map((b) => ({ jid: b.jid, affiliation: 'outcast', ...(b.reason ? { reason: b.reason } : {}) }));
        const more = [...absent(ctx, ctx.jid)].filter(([j, a]) => a === 'outcast' && !banned.some((b) => b.jid === j)).map(([jid]) => ({ jid, affiliation: what }));
        return [...banned, ...more] as unknown as JsonValue;
    }
    const here = r.occupants.filter((o) => o.jid && o.affiliation === what).map((o) => ({ jid: o.jid!, affiliation: what }));
    const gone = [...(r.away ?? []), ...(r.members ?? [])].filter((o) => o.jid && o.affiliation === what).map((o) => ({ jid: o.jid!, nick: o.nick, affiliation: what }));
    const known = new Set([...here, ...gone].map((i) => i.jid));
    const away = [...absent(ctx, ctx.jid)].filter(([j, a]) => a === what && !known.has(j)).map(([jid]) => ({ jid, affiliation: what }));
    return [...here, ...gone, ...away] as unknown as JsonValue;
});

/**
 * An affiliation set by bare JID (or an occupant's nick): a ban goes on the
 * ban list with its reason and anything else takes it off; an absent
 * member's row takes the new one (a ban, or none for a non-subscriber,
 * drops it); an occupant's comes back as their presence, a ban as their
 * leaving.
 */
mockHandler('muc.affiliation', (args, ctx) => {
    const target = String(args.target ?? '').split('/')[0]!;
    const affiliation = String(args.affiliation ?? '');
    // Membership and bans are an admin's; admin and owner an owner's (XEP-0045 §9, §10).
    mayOnly(ctx, (m) => m.affiliation === 'owner' || (m.affiliation === 'admin' && affiliation !== 'admin' && affiliation !== 'owner'));
    const r = room(ctx, ctx.jid);
    if (r && target) {
        r.outcasts = (r.outcasts ?? []).filter((b) => b.jid !== target);
        if (affiliation === 'outcast') r.outcasts.push({ jid: target, ...(args.reason ? { reason: String(args.reason) } : {}) });
        const member = r.members?.find((a) => a.jid === target);
        if (member) {
            if (affiliation === 'outcast' || affiliation === 'none') r.members = r.members!.filter((a) => a !== member);
            else member.affiliation = affiliation;
            ctx.later(() => affiliationNotice(ctx, target, affiliation), 100);
            return '';
        }
        const was = r.away?.find((a) => a.jid === target);
        if (was) {
            if (affiliation === 'outcast' || (affiliation === 'none' && !was.subscribed)) r.away = r.away!.filter((a) => a !== was);
            else was.affiliation = affiliation;
            ctx.later(() => affiliationNotice(ctx, target, affiliation), 100);
            return '';
        }
    }
    if (target && r && !r.occupants.some((x) => x.jid === target)) {
        if (affiliation === 'outcast') absent(ctx, ctx.jid).delete(target);
        else absent(ctx, ctx.jid).set(target, affiliation);
        ctx.later(() => affiliationNotice(ctx, target, affiliation), 100);
        return '';
    }
    const o = find(ctx, args);
    if (affiliation === 'outcast') {
        if (r && o.jid && !target) r.outcasts = [...(r.outcasts ?? []).filter((b) => b.jid !== o.jid), { jid: o.jid, ...(args.reason ? { reason: String(args.reason) } : {}) }];
        // The room's answer comes once the ban is in force: an affiliation
        // list read on it no longer has them, though their leaving is told after.
        o.affiliation = 'outcast';
        ctx.later(() => gone(ctx, ctx.jid, o.nick), 200);
    } else {
        o.affiliation = affiliation;
        ctx.later(() => presence(ctx, ctx.jid, o), 200);
    }
    return '';
});

/** Someone not in the room given an affiliation: the room says so in a notice from its bare JID (`<AffiliationChanged>`), and the people move. */
function affiliationNotice(ctx: MockContext, target: string, affiliation: string): void {
    const jid = bareRoom(ctx.jid);
    ctx.emit('muc', 'AffiliationChanged', { acc: ctx.acc, jid, target, affiliation });
    ctx.emit('muc', 'PeopleChanged', { acc: ctx.acc, jid });
}

/*
 * As libtacky does it: the room's end told once, with the venue and
 * reason the destroy named, we are out of it, and its bookmark's autojoin
 * cleared, the bookmark kept (so the row stays, idle, until Remove).
 */
mockHandler('muc.destroy_room', (args, ctx) => {
    const jid = ctx.jid.replace(/\?join$/, '');
    const altRoom = String(args.altRoom ?? '');
    const reason = String(args.reason ?? '');
    ctx.later(() => {
        const row = ctx.chats.find((c) => c.groupchat && c.jid.replace(/\?join$/, '') === jid);
        if (row) {
            row.autojoin = false;
            row.room_state = 'idle';
            ctx.emit('chatlist', 'Item', { acc: ctx.acc, item: row as unknown as JsonValue });
        }
        ctx.emit('muc', 'Destroyed', { acc: ctx.acc, jid, altRoom, reason });
    }, 200);
    return '';
});

mockHandler('muc.subject', (args, ctx) => {
    const r = room(ctx, ctx.jid);
    if (!r) return;
    r.subject = String(args.body ?? '');
    ctx.emit('muc', 'Subject', { acc: ctx.acc, jid: ctx.jid, nick: ME, subject: r.subject });
});

/*
 * A mediated invitation goes through the room, which lets its owners and
 * admins invite, and anyone else only where its configuration allows
 * (ejabberd's allowinvites, off by default): refused, the room's error
 * comes back as `<InviteFailed>`, in ejabberd's words.
 */
mockHandler('muc.invite', (args, ctx) => {
    const jid = bareRoom(ctx.jid);
    const mine = mockOwnOccupant(ctx, jid)?.affiliation ?? 'none';
    const cfg = configs(ctx).get(jid);
    if (!room(ctx, jid) || mine === 'owner' || mine === 'admin' || (cfg && configValue(cfg, 'muc#roomconfig_allowinvites') === '1')) return undefined;
    ctx.later(() => ctx.emit('muc', 'InviteFailed', { acc: ctx.acc, jid, to: String(args.to ?? ''), error: 'not-allowed', text: 'Invitations are not allowed in this conference' }), 200);
    return undefined;
});
mockHandler('muc.direct_invite', () => undefined);
mockHandler('muc.decline', () => undefined);

/*
 * A stored invite row answered (rows/room-invite-row.ts): accepting
 * bookmarks the room to join, as libtacky's `accept_invite` does, and the
 * row reads joined; declining reads declined. Each comes again as `message
 * <Edited>`.
 */
function inviteRow(ctx: MockContext, args: Record<string, unknown>): { chat: string; row: Message } {
    const chat = String(args.chat ?? '');
    const row = (ctx.history[chat] ?? []).find((m) => m.timestamp === Number(args.timestamp) && m.content?.type === 'invite');
    if (!row) throw new Error('item-not-found: no invite there');
    return { chat, row };
}

function inviteState(ctx: MockContext, chat: string, row: Message, state: string): void {
    row.content = { ...row.content, state } as Message['content'];
    ctx.emit('message', 'Edited', { acc: ctx.acc, jid: chat, timestamp: row.timestamp, message: row as unknown as JsonValue });
}

mockHandler('muc.accept_invite', (args, ctx) => {
    const { chat, row } = inviteRow(ctx, args);
    const room = String(row.content?.room ?? '');
    findMockHandler('bookmarks.item')?.({ acc: ctx.acc, jid: room, autojoin: 1 }, { ...ctx, jid: room });
    inviteState(ctx, chat, row, 'joined');
});

mockHandler('muc.decline_invite', (args, ctx) => {
    const { chat, row } = inviteRow(ctx, args);
    inviteState(ctx, chat, row, 'declined');
});

/*
 * Two invitations a while after connecting, for the room invitations card:
 * Pavel's direct one (XEP-0249) with a reason and the room's password, and
 * Mira's mediated one relayed by a room tacky does not know, which tacky
 * passes only as a request (`request` 1). Only with the timed script on, so a
 * test or a smoke screen that turned it off stays still.
 */
mockStartup((ctx) => {
    if (!ctx.scripted) return;
    ctx.later(() => {
        ctx.emit('muc', 'Invite', {
            acc: ctx.acc,
            jid: 'pond@conference.another.im',
            from: 'pavel@another.im/laptop',
            reason: 'The duck pond meets on Thursday',
            password: 'quack',
            continue: '',
            request: false,
        });
        ctx.emit('muc', 'Invite', {
            acc: ctx.acc,
            jid: 'meetup@rooms.example.org',
            from: 'mira@example.org',
            reason: '',
            password: '',
            continue: '',
            request: true,
        });
    }, 2400);
});
/*
 * Voice in a moderated room (XEP-0045 §8.6), both ends in the one account:
 * `townhall`, which `mock voice_room` brings into the list, has ann as a
 * visitor, and her `request_voice` there is noted (`mock voice_asked` says
 * whether) until `mock grant_voice` plays its moderator and gives her voice;
 * in `tacky`, which ann moderates, `mock voice_request` has a visitor (reed,
 * or the nick given) ask, and `answer_voice_request` with allow gives them
 * voice, their presence saying participant; a denial changes nothing.
 */
export const MOCK_VOICE_ROOM = 'townhall@conference.another.im';

mockHandler('mock.voice_room', (_args, ctx) => {
    mockAddRoom(ctx, MOCK_VOICE_ROOM, {
        subject: 'Questions after the talk',
        occupants: [
            { nick: 'pavel', jid: 'pavel@another.im', role: 'moderator', affiliation: 'owner', show: '', status: '' },
            { nick: 'mira', jid: 'mira@example.org', role: 'participant', affiliation: 'member', show: '', status: '' },
            { nick: ME, jid: 'ann@another.im', role: 'visitor', affiliation: 'none', show: '', status: '' },
        ],
    });
    if (ctx.chats.some((c) => c.jid === MOCK_VOICE_ROOM)) return null;
    const chat: ChatEntry = {
        jid: MOCK_VOICE_ROOM,
        name: 'Town hall',
        source: 'bookmarks',
        room_state: 'joined',
        groupchat: true,
        autojoin: true,
        last_activity: nowUs() - 2 * 3600 * 1_000_000,
        unread: 0,
        unread_mentions: 0,
        approved: true,
        groups: [],
    };
    ctx.chats.push(chat);
    ctx.emit('chatlist', 'Item', { acc: ctx.acc, item: chat as unknown as JsonValue });
    return null;
});

function voiceAsked(ctx: MockContext): Set<string> {
    let s = ctx.state.get('voiceAsked') as Set<string> | undefined;
    if (!s) ctx.state.set('voiceAsked', (s = new Set()));
    return s;
}

/** Give a visitor voice, as the room would: their row and a presence saying participant. */
function giveVoice(ctx: MockContext, jid: string, nick: string): void {
    const o = room(ctx, jid)?.occupants.find((x) => x.nick === nick);
    if (!o || o.role !== 'visitor') return;
    o.role = 'participant';
    presence(ctx, jid, o);
}

mockHandler('muc.request_voice', (_args, ctx) => {
    if (mockOwnOccupant(ctx, ctx.jid)?.role === 'visitor') voiceAsked(ctx).add(bareRoom(ctx.jid));
    return undefined;
});
mockHandler('mock.voice_asked', (args, ctx) => voiceAsked(ctx).has(bareRoom(String(args.jid ?? MOCK_VOICE_ROOM))));
mockHandler('mock.grant_voice', (args, ctx) => {
    const jid = bareRoom(String(args.jid ?? MOCK_VOICE_ROOM));
    voiceAsked(ctx).delete(jid);
    giveVoice(ctx, jid, ME);
    return null;
});
mockHandler('mock.voice_request', (args, ctx) => {
    const jid = bareRoom(String(args.jid ?? 'tacky@conference.another.im'));
    const nick = String(args.nick ?? 'reed');
    const o = room(ctx, jid)?.occupants.find((x) => x.nick === nick);
    // The room's form names the asker's full JID (muc#jid) where it shows it; `from` sets it.
    const from = args.from === undefined ? (o?.jid ?? '') : String(args.from);
    ctx.emit('muc', 'VoiceRequest', { acc: ctx.acc, jid, nick, from });
    return null;
});
mockHandler('muc.answer_voice_request', (args, ctx) => {
    const allow = args.allow === true || args.allow === 1 || args.allow === '1' || args.allow === 'true';
    if (allow) giveVoice(ctx, bareRoom(ctx.jid), String(args.nick ?? ''));
    return undefined;
});

mockHandler('bookmarks.nick', (args, ctx) => {
    const r = room(ctx, ctx.jid);
    const me = r?.occupants.find((o) => o.nick === ME);
    if (!r || !me) return;
    // Only the page is told: the rest of the mock keeps calling us ann.
    const newNick = String(args.nick ?? '');
    ctx.emit('muc', 'NickChanged', { acc: ctx.acc, jid: ctx.jid, oldNick: ME, newNick, self: true });
    presence(ctx, ctx.jid, { ...me, nick: newNick });
});

/*
 * Making a room by joining it (XEP-0045 §10.1.1), for the pencil's New
 * private group and New public channel (state/create-room.ts): a room the
 * service has (a listed one, one of the mock's rooms, a bookmarked one) is
 * joined, anything else on conference.another.im is created with the
 * account as its owner, `muc <RoomCreated>` after `<Joined>` as tacky has
 * it, its owner form the fresh one ejabberd hands out. The mock's events go
 * out before the answer, so the creator's `is_joined` finds the 201 told.
 */
const CREATED_ON = 'conference.another.im';

/** Whether the mock's service has the room: disco#info of it answers (`probeRoom`). */
export function mockRoomExists(ctx: MockContext, jid: string): boolean {
    const bare = bareRoom(jid).toLowerCase();
    return (
        Object.values(LISTED).some((rs) => rs.some((r) => r.jid === bare)) ||
        !!roomsOf(ctx)[bare] ||
        ctx.chats.some((c) => c.groupchat && bareRoom(c.jid).toLowerCase() === bare)
    );
}

mockHandler('muc.join', (args, ctx) => {
    const jid = bareRoom(ctx.jid).toLowerCase();
    const nick = String(args.nick ?? ME);
    const fresh = !mockRoomExists(ctx, jid);
    if (fresh && !jid.endsWith(`@${CREATED_ON}`)) throw new Error('remote-server-not-found');
    const rooms = roomsOf(ctx);
    if (!rooms[jid]) {
        const me: Row = { nick: ME, jid: ctx.acc, role: fresh ? 'moderator' : 'participant', affiliation: fresh ? 'owner' : 'none', show: '', status: '' };
        rooms[jid] = { subject: '', occupants: [me] };
    }
    if (fresh) {
        const form = ejabberdForm(jid.split('@')[0]!).map((f) => {
            if (f.var === 'muc#roomconfig_roomdesc') return { ...f, value: [] };
            if (f.var === 'muc#roomconfig_membersonly') return { ...f, value: ['0'] };
            if (f.var === 'muc#roomconfig_whois') return { ...f, value: ['moderators'] };
            if (f.var === 'muc#roomconfig_allow_subscription') return { ...f, value: ['0'] };
            // A fresh room takes ejabberd's default_room_options: moderated.
            if (f.var === 'muc#roomconfig_moderatedroom') return { ...f, value: ['1'] };
            return f;
        });
        configs(ctx).set(jid, form);
    }
    let chat = ctx.chats.find((c) => c.groupchat && bareRoom(c.jid).toLowerCase() === jid);
    if (!chat) {
        chat = {
            jid: `${jid}?join`,
            name: '',
            source: 'bookmarks',
            room_state: 'joined',
            groupchat: true,
            autojoin: false,
            last_activity: nowUs(),
            unread: 0,
            unread_mentions: 0,
            approved: true,
            groups: [],
        };
        ctx.chats.push(chat);
    } else chat.room_state = 'joined';
    ctx.emit('chatlist', 'Item', { acc: ctx.acc, item: chat as unknown as JsonValue });
    ctx.emit('muc', 'Joined', { acc: ctx.acc, jid, nick });
    if (fresh) ctx.emit('muc', 'RoomCreated', { acc: ctx.acc, jid });
    ctx.later(() => roomInfoTold(ctx, jid), 50);
    return { jid, nick };
});

mockHandler('muc.leave', (_args, ctx) => {
    const jid = bareRoom(ctx.jid).toLowerCase();
    const chat = ctx.chats.find((c) => c.groupchat && bareRoom(c.jid).toLowerCase() === jid);
    if (!chat) return;
    chat.room_state = 'idle';
    ctx.emit('chatlist', 'Item', { acc: ctx.acc, item: chat as unknown as JsonValue });
    ctx.emit('muc', 'Left', { acc: ctx.acc, jid });
});

/** XEP-0045 §10.1.2: the room takes the service's defaults and opens. */
mockHandler('muc.create_instant', () => '');

/*
 * ejabberd's MucSub: every room on the mock's service speaks it, the
 * service too. A subscription is kept by room with its nick; a room
 * subscribed to that has no row gets one, as chatlist.tcl lists a
 * subscribed room (`free`, no room state of its own), and an unsubscribe
 * takes such a row away again unless it has history. `<Subscribed>`,
 * `<Unsubscribed>` and `<Changed>` as mucsub.tcl sends them.
 */
function mucsubs(ctx: MockContext): Map<string, string> {
    let subs = ctx.state.get('mucsub') as Map<string, string> | undefined;
    if (!subs) ctx.state.set('mucsub', (subs = new Map()));
    return subs;
}

const SUB_EVENTS = ['messages', 'subject', 'affiliations', 'config', 'system', 'subscribers'];

mockHandler('mucsub.supported', (args) => String(args.jid ?? '').endsWith(CREATED_ON));
mockHandler('mucsub.subscribe', (args, ctx) => {
    const jid = bareRoom(ctx.jid).toLowerCase();
    if (!jid.endsWith(`@${CREATED_ON}`)) throw new Error('service-unavailable');
    const nick = String(args.nick ?? ME);
    mucsubs(ctx).set(jid, nick);
    if (!ctx.chats.some((c) => c.groupchat && bareRoom(c.jid).toLowerCase() === jid)) {
        const listed = Object.values(LISTED).flat().find((r) => r.jid === jid);
        const chat: ChatEntry = {
            jid: `${jid}?join`,
            name: listed?.name ?? '',
            source: 'free',
            groupchat: true,
            autojoin: false,
            last_activity: 0,
            unread: 0,
            unread_mentions: 0,
            approved: true,
            groups: [],
        };
        ctx.chats.push(chat);
        ctx.emit('chatlist', 'Item', { acc: ctx.acc, item: chat as unknown as JsonValue });
    }
    ctx.emit('mucsub', 'Subscribed', { acc: ctx.acc, jid, nick, events: SUB_EVENTS });
    ctx.emit('mucsub', 'Changed', { acc: ctx.acc, jid });
    return '';
});
/** A room whose moderator subscribed us, which nothing of ours names (libtacky 1.5): an invitation with no inviter. */
mockHandler('mock.subscribedByOther', (args, ctx) => {
    ctx.emit('muc', 'Invite', { acc: ctx.acc, jid: String(args.jid ?? 'staff@conference.another.im'), from: '', reason: '', password: '', continue: '', request: true });
    return null;
});

mockHandler('mucsub.unsubscribe', (_args, ctx) => {
    const jid = bareRoom(ctx.jid).toLowerCase();
    if (!mucsubs(ctx).delete(jid)) return '';
    const chat = ctx.chats.find((c) => c.groupchat && bareRoom(c.jid).toLowerCase() === jid);
    if (chat && chat.source === 'free' && !ctx.history[chat.jid]?.length && !chat.last_message) {
        ctx.chats.splice(ctx.chats.indexOf(chat), 1);
        ctx.emit('chatlist', 'Remove', { acc: ctx.acc, jid: chat.jid });
    }
    ctx.emit('mucsub', 'Unsubscribed', { acc: ctx.acc, jid, reason: 'requested' });
    ctx.emit('mucsub', 'Changed', { acc: ctx.acc, jid });
    return '';
});
mockHandler('mucsub.subscriptions', (_args, ctx) =>
    [...mucsubs(ctx)].map(([jid, nick]) => ({ jid, nick, events: SUB_EVENTS })) as unknown as JsonValue,
);
mockHandler('mucsub.subscribed', (_args, ctx) => mucsubs(ctx).has(bareRoom(ctx.jid).toLowerCase()));

/*
 * A moderator's view of a room's subscribers (`mucsub subscribers`, the
 * room's own list), and subscribing or unsubscribing someone else
 * (`subscribe_user`, `unsubscribe_user`, ejabberd's <unsubscribe jid/>):
 * only a room of the mock's. Unsubscribed, an absent row loses
 * "Subscriber", and goes with no affiliation left to keep it.
 */
function subscribersOf(ctx: MockContext): Array<{ jid: string; nick: string }> {
    const r = room(ctx, ctx.jid);
    if (!r) throw new Error('item-not-found');
    return (r.subscribers ??= []);
}

mockHandler('mucsub.subscribers', (_args, ctx) => subscribersOf(ctx).map((s) => ({ ...s, events: SUB_EVENTS })) as unknown as JsonValue);
mockHandler('mucsub.subscribe_user', (args, ctx) => {
    const subs = subscribersOf(ctx);
    const user = String(args.user_jid ?? '').split('/')[0]!;
    const nick = String(args.nick ?? '');
    if (!user || !nick) throw new Error('bad-request');
    const had = subs.find((s) => s.jid === user);
    if (had) had.nick = nick;
    else subs.push({ jid: user, nick });
    return '';
});
mockHandler('mucsub.unsubscribe_user', (args, ctx) => {
    const r = room(ctx, ctx.jid)!;
    const user = String(args.user_jid ?? '').split('/')[0]!;
    const subs = subscribersOf(ctx);
    const away = r.away?.find((a) => a.jid === user && a.subscribed);
    if (!subs.some((s) => s.jid === user) && !away) throw new Error('item-not-found');
    r.subscribers = subs.filter((s) => s.jid !== user);
    for (const a of r.away ?? []) if (a.jid === user) a.subscribed = false;
    if (away && (away.affiliation === 'none' || !away.affiliation)) r.away = r.away!.filter((a) => a !== away);
    ctx.later(() => ctx.emit('muc', 'PeopleChanged', { acc: ctx.acc, jid: bareRoom(ctx.jid) }), 100);
    return '';
});

// XEP-0488's invite link (libtacky's `muc join_by_link`): the room joined once with the link's token, as a
// bookmark's join would, answering the room's bare JID; the page then bookmarks it without the token.
mockHandler('muc.join_by_link', (args, ctx) => {
    const m = /^xmpp:([^?]+)\?join/i.exec(String(args.uri ?? ''));
    if (!m) throw new Error('not an invite link');
    const room = decodeURIComponent(m[1]!).toLowerCase();
    findMockHandler('bookmarks.item')?.({ acc: ctx.acc, jid: room, autojoin: 1, ...(args.nick ? { nick: args.nick } : {}) }, { ...ctx, jid: room });
    return room;
});

/**
 * Not a backend method: a members-only room's changes in who belongs as
 * libtacky files them (`muc_membership` notice rows), for the tests
 * and the WebKit smoke: four people given membership a moment apart, Mira
 * renamed and someone banned. With `mux: true`, a MUX room's events as
 * libtacky files them (no JID where the room vouches for none):
 * three joins, a guest's among them, a leave and a nick change.
 *
 *     anotherim.backend.notify('mock', 'roomMembership', { jid: 'tacky@conference.another.im' })
 *     anotherim.backend.notify('mock', 'roomMembership', { jid: 'another@mux.another.im', mux: true })
 */
mockHandler('mock.roomMembership', (args, ctx) => {
    const room = ctx.jid.replace(/\?join$/, '');
    const start = nowUs();
    const changes: Array<Partial<NonNullable<Message['content']>>> = args.mux
        ? [
              { kind: 'joined', nick: 'vera', jid: '', name: 'vera' },
              { kind: 'joined', nick: 'walt', jid: '', name: 'walt' },
              { kind: 'joined', nick: 'xena', jid: '', name: 'xena' },
              { kind: 'left', nick: 'yuri', jid: '', name: 'yuri' },
              { kind: 'renamed', nick: 'zoe', jid: '', new_nick: 'Zoya' },
          ]
        : [
              { kind: 'joined', nick: 'lena', jid: 'lena@example.org' },
              { kind: 'joined', nick: 'omar', jid: 'omar@example.org' },
              { kind: 'joined', nick: '', jid: 'pia@example.org' },
              { kind: 'joined', nick: 'quinn', jid: 'quinn@example.org' },
              { kind: 'renamed', nick: 'mira', jid: 'mira@example.org', new_nick: 'Mirabel' },
              { kind: 'banned', nick: 'troll', jid: 'troll@example.net' },
          ];
    changes.forEach((c, i) => {
        const message: Message = {
            timestamp: start + i * 1000,
            is_outgoing: false,
            edited: false,
            edited_ts: 0,
            retracted: false,
            reply_to_ts: 0,
            reactions: {},
            from_jid: '',
            content: { type: 'muc_membership', body: `${c.nick || c.jid} ${c.kind}`, ...c },
        };
        (ctx.history[room] ??= []).push(message);
        ctx.emit('message', 'New', { acc: ctx.acc, jid: room, message: message as unknown as JsonValue });
    });
    return null;
});

/*
 * Not a tacky call: an invitation to a room arrives (`muc <Invite>`, a
 * mediated one through the room, or with `direct` XEP-0249's): the
 * design room from Mira by default; `jid`, `from`, `reason`, `password`
 * as the invitation carries them.
 *
 *     anotherim.backend.notify('mock', 'roomInvite', { jid: 'design@conference.another.im', from: 'mira@example.org' })
 */
mockHandler('mock.roomInvite', (args, ctx) => {
    const jid = ctx.jid || 'design@conference.another.im';
    const from = String(args.from ?? 'mira@example.org');
    ctx.emit('muc', 'Invite', {
        acc: ctx.acc,
        jid,
        from,
        reason: String(args.reason ?? 'The redesign crew'),
        password: String(args.password ?? ''),
        continue: '',
        request: false,
    });
    return null;
});
