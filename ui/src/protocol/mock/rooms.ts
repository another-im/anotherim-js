import type { JsonValue } from '../frames.js';
import type { ChatEntry, Occupant } from '../model.js';
import { mockHandler, mockStartup, type MockContext } from './handlers.js';
import { nowUs } from './fixtures.js';

/*
 * The MUC service's side of the world: what `conference.another.im` lists
 * when asked (disco#items, in the service's own order, with the occupant
 * counts some services put in the name), and the nick tacky joins with.
 */

const LISTED: Record<string, Array<{ jid: string; name: string; occupants: number }>> = {
    'conference.another.im': [
        { jid: 'tacky@conference.another.im', name: 'tacky', occupants: 4 },
        { jid: 'pond@conference.another.im', name: 'The duck pond', occupants: 12 },
        { jid: 'tcl@conference.another.im', name: 'Tcl 9 and friends', occupants: 0 },
        { jid: 'quiet@conference.another.im', name: '', occupants: 1 },
    ],
};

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

/** The rooms' members by room; showcase.ts puts its own rooms here. */
export const MOCK_ROOMS: Record<string, { subject: string; occupants: Row[] }> = {
    'tacky@conference.another.im': {
        subject: 'Tacky in the browser -- stage 5 is the crux',
        occupants: [
            { nick: 'ann', jid: 'ann@another.im', role: 'moderator', affiliation: 'owner', show: '', status: '' },
            { nick: 'pavel', jid: 'pavel@another.im', role: 'moderator', affiliation: 'admin', show: '', status: 'Reviewing the storage crate' },
            { nick: 'mira', jid: 'mira@example.org', role: 'participant', affiliation: 'member', show: 'away', status: 'At the pond' },
            { nick: 'Kalev', role: 'participant', affiliation: 'none', show: 'dnd', status: '' },
            { nick: 'reed', jid: 'reed@example.net', role: 'visitor', affiliation: 'none', show: 'xa', status: 'lurking' },
            { nick: 'bot', role: 'participant', affiliation: 'none', show: 'chat', status: '' },
        ],
    },
    '-1001234567@telegram.another.im': {
        subject: 'Sunday ride: Raadi at ten',
        occupants: [
            { nick: 'ann', jid: 'ann@another.im', role: 'participant', affiliation: 'member', show: '', status: '' },
            { nick: 'Mari Kask', jid: '100200300@telegram.another.im', role: 'participant', affiliation: 'member', show: '', status: '' },
            { nick: 'Jaan', jid: '100200301@telegram.another.im', role: 'moderator', affiliation: 'owner', show: '', status: '' },
        ],
    },
};

/**
 * A Telegram group through the server's gateway, as tackygram hosts it: a
 * room at the gateway's own domain. libtacky's groups branch says of such a
 * room `room_status` eligible 0 with the reason `gateway`, and refuses
 * `set_enabled -value 1` (`OMEMO ROOM_NOT_ELIGIBLE gateway`); the mock does
 * the same. It is not in the chat list until `anotherim.backend.notify('mock',
 * 'gateway_room', {})` brings it (the smoke test's), so the other screens keep
 * their rows.
 */
export const MOCK_GATEWAY_ROOM = '-1001234567@telegram.another.im';
const GATEWAY_DOMAINS = ['telegram.another.im'];

/** Whether a room is at a gateway's domain (a Telegram group at tackygram): no OMEMO there. */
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

function roomsOf(ctx: MockContext): Record<string, { subject: string; occupants: Row[] }> {
    let rooms = ctx.state.get('rooms') as Record<string, { subject: string; occupants: Row[] }> | undefined;
    if (!rooms) {
        rooms = structuredClone(MOCK_ROOMS);
        ctx.state.set('rooms', rooms);
    }
    return rooms;
}

function room(ctx: MockContext, jid: string) {
    return roomsOf(ctx)[jid.replace(/\?join$/, '')];
}

/** What an owner-moderator may do to this one (`muc.tcl` WithCaps, roughly). */
function withCaps(o: Row): Occupant {
    const other = o.nick !== ME && o.affiliation !== 'owner';
    const real = !!o.jid;
    return {
        ...o,
        caps: {
            kick: other,
            ban: other && real,
            make_moderator: other && o.role !== 'moderator',
            grant_voice: other && o.role === 'visitor',
            revoke_voice: other && o.role === 'participant',
            grant_membership: other && real && o.affiliation === 'none',
            revoke_membership: other && real && o.affiliation === 'member',
        },
    };
}

function joined(ctx: MockContext, jid: string): boolean {
    const bare = jid.replace(/\?join$/, '');
    const chat = ctx.chats.find((c) => c.groupchat && c.jid.replace(/\?join$/, '') === bare);
    return !!chat && chat.room_state !== 'idle' && !!room(ctx, bare);
}

mockHandler('muc.is_joined', (_args, ctx) => joined(ctx, ctx.jid));
mockHandler('muc.my_nick', (_args, ctx) => (joined(ctx, ctx.jid) ? ME : ''));
mockHandler('muc.get_subject', (_args, ctx) => (joined(ctx, ctx.jid) ? (room(ctx, ctx.jid)?.subject ?? '') : ''));
mockHandler('muc.occupants', (_args, ctx) =>
    joined(ctx, ctx.jid) ? ((room(ctx, ctx.jid)?.occupants ?? []).map(withCaps) as unknown as JsonValue) : [],
);

/** Tell the page about one row, as a presence would. */
function presence(ctx: MockContext, jid: string, o: Row): void {
    ctx.emit('muc', 'Presence', { acc: ctx.acc, jid, nick: o.nick, occupant: withCaps(o) as unknown as JsonValue });
}

function gone(ctx: MockContext, jid: string, nick: string): void {
    const r = room(ctx, jid);
    if (!r) return;
    r.occupants = r.occupants.filter((o) => o.nick !== nick);
    ctx.emit('muc', 'Unavailable', { acc: ctx.acc, jid, nick, reason: '', codes: [] });
}

function find(ctx: MockContext, args: Record<string, unknown>): Row {
    const o = room(ctx, ctx.jid)?.occupants.find((x) => x.nick === args.nick || (!!args.target && x.jid === args.target));
    if (!o) throw new Error('item-not-found');
    return o;
}

mockHandler('muc.kick', (args, ctx) => {
    const o = find(ctx, args);
    if (o.affiliation === 'owner') throw new Error('not-allowed: an owner cannot be kicked');
    ctx.later(() => gone(ctx, ctx.jid, o.nick), 200);
    return '';
});

mockHandler('muc.role', (args, ctx) => {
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

/** What a mock room says it is: its own rooms members-only and non-anonymous (mockRoomMembers). */
mockHandler('muc.room_info', (_args, ctx) => {
    const r = room(ctx, ctx.jid);
    return { jid: ctx.jid, fetched: !!r, members_only: !!r, non_anonymous: !!r, features: [] } as unknown as JsonValue;
});

/** An affiliation list: the occupants' real JIDs with it, and the absent people given it. */
mockHandler('muc.get_list', (args, ctx) => {
    const what = String(args.what ?? '').replace(/s$/, '');
    const r = room(ctx, ctx.jid);
    if (!r) throw new Error('item-not-found');
    const here = r.occupants.filter((o) => o.jid && o.affiliation === what).map((o) => ({ jid: o.jid!, affiliation: what }));
    const away = [...absent(ctx, ctx.jid)].filter(([, a]) => a === what).map(([jid]) => ({ jid, affiliation: what }));
    return [...here, ...away] as unknown as JsonValue;
});

mockHandler('muc.affiliation', (args, ctx) => {
    const target = String(args.target ?? '');
    if (target && room(ctx, ctx.jid) && !room(ctx, ctx.jid)!.occupants.some((x) => x.jid === target)) {
        absent(ctx, ctx.jid).set(target, String(args.affiliation ?? ''));
        return '';
    }
    const o = find(ctx, args);
    const affiliation = String(args.affiliation ?? '');
    if (affiliation === 'outcast') {
        ctx.later(() => gone(ctx, ctx.jid, o.nick), 200);
    } else {
        o.affiliation = affiliation;
        ctx.later(() => presence(ctx, ctx.jid, o), 200);
    }
    return '';
});

mockHandler('muc.destroy_room', (_args, ctx) => {
    const jid = ctx.jid;
    ctx.later(() => ctx.emit('muc', 'Destroyed', { acc: ctx.acc, jid, altRoom: '', reason: '' }), 200);
    return '';
});

mockHandler('muc.subject', (args, ctx) => {
    const r = room(ctx, ctx.jid);
    if (!r) return;
    r.subject = String(args.body ?? '');
    ctx.emit('muc', 'Subject', { acc: ctx.acc, jid: ctx.jid, nick: ME, subject: r.subject });
});

mockHandler('muc.invite', () => undefined);
mockHandler('muc.decline', () => undefined);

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
mockHandler('muc.request_voice', () => undefined);

mockHandler('bookmarks.nick', (args, ctx) => {
    const r = room(ctx, ctx.jid);
    const me = r?.occupants.find((o) => o.nick === ME);
    if (!r || !me) return;
    // Only the page is told: the rest of the mock keeps calling us ann.
    const newNick = String(args.nick ?? '');
    ctx.emit('muc', 'NickChanged', { acc: ctx.acc, jid: ctx.jid, oldNick: ME, newNick, self: true });
    presence(ctx, ctx.jid, { ...me, nick: newNick });
});
