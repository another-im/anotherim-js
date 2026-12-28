import type { JsonValue } from '../frames.js';
import type { ChatEntry } from '../model.js';
import type { MuxChannel, MuxDefaultRule, MuxInvite, MuxOverwrite, MuxRoom, MuxSubscription } from '../mux.js';
import { CLEAR_NS } from '../requires.js';
import { HAT_ADMIN, HAT_EVERYONE, HAT_MEMBER, HAT_MODERATOR, HAT_OWNER, MUX_DEFAULT_SUBSCRIPTIONS } from '../mux.js';
import { findMockHandler, mockHandler, mockWorld, type MockContext } from './handlers.js';
import { nowUs } from './fixtures.js';
import { mockAddRoom, mockStanding } from './rooms.js';
import {
    GUEST_CLOSED,
    GUEST_CLOSED_TOKEN,
    GUEST_FULL,
    GUEST_FULL_TOKEN,
    GUEST_MEETING,
    GUEST_MEETING_TOKEN,
    GUEST_NOANON,
    GUEST_NOANON_TOKEN,
    GUEST_NOLOBBY,
    GUEST_NOLOBBY_TOKEN,
    GUEST_NOTES,
    GUEST_NOTES_TOKEN,
    GUEST_POWFAIL,
    GUEST_POWFAIL_TOKEN,
    GUEST_REMOTE,
    GUEST_REMOTE_TOKEN,
    GUEST_SLOWPOW,
    GUEST_SLOWPOW_TOKEN,
    MUX_REMOTE_ROOM,
    mockAnonymous,
} from './guests.js';

/*
 * A MUX service as the component answers (the MUX design §2-§5,
 * mux-0/mux-perm-0): `mux.another.im` beside the server, where the mock
 * account may create rooms, with three public rooms -- `another` (open,
 * five channels, one of them announcements and two voice (Voice, and Stage, a stage)), `tcl9` (knock)
 * and `pond` (invite only; the link below gets in). The account joins
 * what it is let into, as a member, and owns what it makes; nothing is
 * joined until asked, or until `anotherim.backend.notify('mock',
 * 'mux_room', {})` (the smoke test's) makes the account an owner of
 * `another` with its channels in the list.
 */

export const MUX_SERVICE = 'mux.another.im';
export const MUX_ROOM = 'another@mux.another.im';
/** `another`'s voice channel with a chat (mux-voice-0 §12); its Stage has none. */
export const MUX_VOICE = 'another.voice@mux.another.im';
/** The link `pond` is entered by: `xmpp:pond@mux.another.im?join;password=<this>`. */
export const MUX_TOKEN = 'Zk3vQm9xT1bR4yW8nA2cEg';

const ALL = 'view read-history send react attach send-polls pin mention-everyone change-topic invite manage-messages kick ban timeout manage-room manage-channels manage-hats view-jids change-nick connect speak video share-screen request-to-speak mute-members move-members'.split(' ');
const MEMBER = 'view read-history send react attach send-polls change-nick invite connect speak video share-screen request-to-speak'.split(' ');
const ADMIN = [...MEMBER, 'manage-messages', 'pin', 'mention-everyone', 'change-topic', 'kick', 'timeout', 'ban', 'manage-channels', 'manage-hats', 'view-jids', 'mute-members', 'move-members'];

interface World {
    rooms: Map<string, MockMuxRoom>;
    tokens: Map<string, { room: string; scope?: string; uses: number; counter: number; expire: number; label: string; id: string; grant: string }>;
    seq: number;
}

interface MockMuxRoom {
    info: MuxRoom;
    channels: MuxChannel[];
    /** Our affiliation, '' while not a member. */
    me: '' | 'owner' | 'admin' | 'member';
    overwrites: Map<string, { version: number; list: MuxOverwrite[] }>;
    knocked?: boolean;
    /** The room config's `guests` (guests.md G3): false refuses a guest `forbidden`. */
    guests?: boolean;
    /** At its occupant limit: a join is refused `service-unavailable`. */
    full?: boolean;
    /** Its rules of default subscriptions (mux-0 §8.2) and their version. */
    rules?: { version: number; list: MuxDefaultRule[] };
    /** Our subscriptions by channel, once one was asked for or set. */
    subs?: Map<string, MuxSubscription>;
    /** Its voice channels whose chat is off (`voice-chat` 0, mux-voice-0 §12; `another`'s Stage); every other has one. */
    chatOff?: Set<string>;
    /** Rights our hats lost in a channel (`mock.mux_rights`), and rights its service never heard of. */
    lost?: Map<string, string[]>;
    /** How often `mock.mux_rights` changed them: the version moves with it. */
    turns?: number;
    unknown?: string[];
    /** Its service tells no rights at all: libtacky's empty answer. */
    mute?: boolean;
    /** What its `<joined/>` names beside the lobby at every join (a gateway's lively topics), and what `mux summary` says of its channels. */
    named?: MuxSubscription[];
    unread?: Map<string, { unread: number; mentions: number }>;
    /** Made here (`mux create`): its one member is us until someone joins. */
    created?: boolean;
}

function channel(jid: string, name: string, position: number, category: string, kind: MuxChannel['kind'] = 'text'): MuxChannel {
    return { jid, name, kind, position, category, privacy: 'inherit' };
}

function world(ctx: MockContext): World {
    let w = ctx.state.get('mux') as World | undefined;
    if (w) return w;
    const rooms = new Map<string, MockMuxRoom>();
    rooms.set(MUX_ROOM, {
        info: { jid: MUX_ROOM, name: 'Another IM', description: 'The app, the library and the server', join_model: 'open', public: true, members: 42, online: 7, invite_create: 'members' },
        channels: [
            channel(MUX_ROOM, 'general', 0, 'Text'),
            channel('another.dev@mux.another.im', 'dev', 10, 'Text'),
            channel('another.releases@mux.another.im', 'releases', 20, 'Text'),
            channel('another.voice@mux.another.im', 'Voice', 30, 'Voice', 'voice'),
            channel('another.stage@mux.another.im', 'Stage', 40, 'Voice', 'voice'),
        ],
        chatOff: new Set(['another.stage@mux.another.im']),
        me: '',
        overwrites: new Map([
            [
                'another.releases@mux.another.im',
                {
                    version: 3,
                    list: [
                        { hat: HAT_EVERYONE, deny: ['send'] },
                        { hat: HAT_MODERATOR, allow: ['send'] },
                    ],
                },
            ],
        ]),
    });
    rooms.set('tcl9@mux.another.im', {
        info: { jid: 'tcl9@mux.another.im', name: 'Tcl 9', description: 'Ask before you join', join_model: 'knock', public: true, members: 12, online: 2 },
        channels: [channel('tcl9@mux.another.im', 'general', 0, '')],
        me: '',
        overwrites: new Map(),
    });
    rooms.set('pond@mux.another.im', {
        info: { jid: 'pond@mux.another.im', name: 'The duck pond', description: 'Invited friends', join_model: 'invite', public: false, members: 5, online: 1 },
        channels: [channel('pond@mux.another.im', 'general', 0, ''), channel('pond.photos@mux.another.im', 'photos', 10, '')],
        me: '',
        overwrites: new Map(),
    });
    // The rooms a guest link opens (mock/guests.ts): a meeting (the lobby and one voice channel), one closed to guests, a full one, one on a server without ANONYMOUS.
    const meeting = (jid: string, name: string, over: Partial<MockMuxRoom> = {}): MockMuxRoom => ({
        info: { jid, name, description: '', join_model: 'invite', public: false, members: 3, online: 3 },
        channels: [channel(jid, 'chat', 0, ''), channel(jid.replace('@', '.meeting@'), 'Meeting', 10, '', 'voice')],
        me: '',
        overwrites: new Map(),
        guests: true,
        ...over,
    });
    rooms.set(GUEST_MEETING, meeting(GUEST_MEETING, 'Daily standup'));
    // A team's room with an OMEMO channel `notes` (no category) above the lobby (category Text): the first text channel in its order is not the lobby.
    rooms.set(
        GUEST_NOTES,
        meeting(GUEST_NOTES, 'Crew', {
            channels: [
                channel(GUEST_NOTES, 'lobby', 0, 'Text'),
                channel(GUEST_NOTES.replace('@', '.notes@'), 'notes', 5, ''),
                channel(GUEST_NOTES.replace('@', '.meeting@'), 'Meeting', 10, 'Voice', 'voice'),
            ],
        }),
    );
    // A room whose lobby everyone but its members' hats is kept out of: a guest sees its OMEMO channel and its voice channel only.
    rooms.set(
        GUEST_NOLOBBY,
        meeting(GUEST_NOLOBBY, 'Backstage', {
            channels: [
                channel(GUEST_NOLOBBY, 'lobby', 0, ''),
                channel(GUEST_NOLOBBY.replace('@', '.notes@'), 'notes', 5, ''),
                channel(GUEST_NOLOBBY.replace('@', '.meeting@'), 'Meeting', 10, '', 'voice'),
            ],
            overwrites: new Map([[GUEST_NOLOBBY, { version: 2, list: [{ hat: HAT_EVERYONE, deny: ['view'] }] }]]),
        }),
    );
    rooms.set(GUEST_CLOSED, meeting(GUEST_CLOSED, 'Board meeting', { guests: false }));
    rooms.set(GUEST_FULL, meeting(GUEST_FULL, 'All hands', { full: true }));
    rooms.set(GUEST_NOANON, meeting(GUEST_NOANON, 'Town hall'));
    rooms.set(GUEST_SLOWPOW, meeting(GUEST_SLOWPOW, 'Lab sync'));
    rooms.set(GUEST_POWFAIL, meeting(GUEST_POWFAIL, 'Study group'));
    rooms.set(GUEST_REMOTE, meeting(GUEST_REMOTE, 'Neighbours meetup'));
    // Another server's room that takes guests, open, not listed: joined by name.
    rooms.set(MUX_REMOTE_ROOM, {
        info: { jid: MUX_REMOTE_ROOM, name: 'The lounge', description: 'On another server', join_model: 'open', public: false, members: 9, online: 2, invite_create: 'members' },
        channels: [channel(MUX_REMOTE_ROOM, 'general', 0, '')],
        me: '',
        overwrites: new Map(),
        guests: true,
    });
    const guestToken = (room: string, id: string) => ({ room, uses: 0, counter: 0, expire: Date.UTC(2026, 11, 31) * 1000, label: 'meeting', id, grant: 'member' });
    w = {
        rooms,
        tokens: new Map([
            [MUX_TOKEN, { room: 'pond@mux.another.im', uses: 0, counter: 5, expire: Date.UTC(2026, 11, 31) * 1000, label: 'friends', id: 'inv-1', grant: 'member' }],
            [GUEST_MEETING_TOKEN, guestToken(GUEST_MEETING, 'inv-meet')],
            [GUEST_NOTES_TOKEN, guestToken(GUEST_NOTES, 'inv-notes')],
            [GUEST_NOLOBBY_TOKEN, guestToken(GUEST_NOLOBBY, 'inv-nolobby')],
            [GUEST_CLOSED_TOKEN, guestToken(GUEST_CLOSED, 'inv-closed')],
            [GUEST_FULL_TOKEN, guestToken(GUEST_FULL, 'inv-full')],
            [GUEST_NOANON_TOKEN, guestToken(GUEST_NOANON, 'inv-noanon')],
            [GUEST_SLOWPOW_TOKEN, guestToken(GUEST_SLOWPOW, 'inv-slowpow')],
            [GUEST_POWFAIL_TOKEN, guestToken(GUEST_POWFAIL, 'inv-powfail')],
            [GUEST_REMOTE_TOKEN, guestToken(GUEST_REMOTE, 'inv-remote')],
        ]),
        seq: 1,
    };
    ctx.state.set('mux', w);
    return w;
}

function low(jid: string): string {
    return jid.replace(/\?join$/, '').toLowerCase();
}

function roomAt(ctx: MockContext, jid: string): MockMuxRoom {
    const r = world(ctx).rooms.get(low(jid));
    if (!r) throw new Error('item-not-found');
    return r;
}

/** The room a channel JID belongs to (never by its address: by the room's list). */
function roomOfChannel(ctx: MockContext, jid: string): [string, MockMuxRoom] {
    for (const [k, r] of world(ctx).rooms) if (r.channels.some((c) => low(c.jid) === low(jid))) return [k, r];
    throw new Error('item-not-found');
}

function manager(r: MockMuxRoom): boolean {
    return r.me === 'owner' || r.me === 'admin';
}

/** mux-perm-0 §5, as far as the mock's presets go: the base by affiliation, the channel's hat overwrites for everyone and moderators. */
function permsIn(r: MockMuxRoom, jid: string): string[] {
    if (r.mute) return [];
    const lost = r.lost?.get(low(jid));
    const gone = new Set([...(lost?.length ? [...lost, 'administrator'] : []), ...(r.unknown ?? [])]);
    return heldIn(r, jid).filter((p) => !gone.has(p));
}

function heldIn(r: MockMuxRoom, jid: string): string[] {
    if (r.me === 'owner') return [...ALL, 'administrator'];
    let base = new Set(r.me === 'admin' ? ADMIN : r.me === 'member' ? MEMBER : []);
    const o = r.overwrites.get(low(jid));
    if (o && r.me !== '') {
        const hats = r.me === 'admin' ? [HAT_EVERYONE, HAT_MODERATOR, HAT_ADMIN] : [HAT_EVERYONE];
        for (const e of o.list.filter((x) => x.hat === HAT_EVERYONE)) for (const p of e.deny ?? []) base.delete(p);
        for (const e of o.list.filter((x) => x.hat && hats.includes(x.hat) && x.hat !== HAT_EVERYONE)) for (const p of e.allow ?? []) base.add(p);
        if (!base.has('view')) base = new Set();
    }
    return [...base];
}

function perms(r: MockMuxRoom, jid: string) {
    return { version: r.mute ? '' : `p-${(r.overwrites.get(low(jid))?.version ?? 1) + (r.turns ?? 0)}`, allow: permsIn(r, jid) };
}

function info(r: MockMuxRoom): MuxRoom {
    return {
        ...r.info,
        is_room: true,
        channels: r.channels.length,
        token_invite: true,
        // The room config's `guests`: the service's default (1 for a public room or a meeting) where the mock names none.
        guests: r.guests ?? r.info.public === true,
        features: ['https://ns.another.im/mux/0', MUX_DEFAULT_SUBSCRIPTIONS, 'urn:xmpp:spaces:0', 'urn:xmpp:hats:0'],
        // Ours, as the room's <permissions/> for us tell libtacky.
        member: r.me !== '',
        affiliation: r.me,
        hats: [],
    };
}

/** A join refused as libtacky tells it: `<JoinRefused>` with the conditions, then the error words. */
function refuse(ctx: MockContext, room: string, condition: string, app: string, text: string): never {
    ctx.emit('mux', 'JoinRefused', { acc: ctx.acc, room, condition, app, text });
    throw new Error(text);
}

/** `<PermissionsChanged>` as libtacky reports ours in a room or channel. */
function permsEvent(ctx: MockContext, room: string, r: MockMuxRoom, channel: string): void {
    const p = perms(r, channel);
    ctx.emit('mux', 'PermissionsChanged', { acc: ctx.acc, room, channel, allow: p.allow, version: p.version, until: 0 });
}

/** A channel's chat row, made for its bookmark to find (mock/contacts.ts `bookmarks.item`) and carrying its room. */
function channelRow(ctx: MockContext, room: string, r: MockMuxRoom, c: MuxChannel): ChatEntry {
    const had = ctx.chats.find((x) => x.groupchat && low(x.jid) === low(c.jid));
    if (had) return had;
    const row: ChatEntry = {
        jid: c.jid,
        name: `${r.info.name ?? room} · ${c.name ?? ''}`,
        source: 'bookmarks',
        groupchat: true,
        autojoin: false,
        last_activity: nowUs(),
        unread: 0,
        unread_mentions: 0,
        approved: true,
        groups: [],
        pinned: 0,
        mux_room: room,
        mux_kind: c.kind ?? 'text',
        ...(c.category ? { mux_category: c.category } : {}),
        ...(c.requires?.length ? { requires: [...c.requires] } : {}),
        ...(c.encryption ? { mux_encryption: c.encryption } : {}),
    };
    ctx.chats.push(row);
    // Its members pane and hats as a room of mock/rooms.ts.
    mockAddRoom(ctx, low(c.jid), {
        subject: '',
        occupants: [
            { nick: 'ann', jid: 'ann@another.im', role: r.me === 'member' ? 'participant' : 'moderator', affiliation: r.me || 'none', show: '', status: '' },
            // Pavel admins the world's rooms; a room made here has us alone.
            ...(r.created ? [] : [{ nick: 'pavel', jid: 'pavel@another.im', role: 'moderator', affiliation: 'admin', show: '', status: '' }]),
        ],
        // The members `mux participants` lists beside them, so Manage members has them, and can put them out.
        ...(r.created
            ? {}
            : {
                  members: [
                      ['mira', 'mira@example.org'],
                      ['bob', 'bob@work.example'],
                      ['lena', 'lena@example.org'],
                  ].map(([nick, jid]) => ({ nick: nick!, jid: jid!, role: 'none', affiliation: 'member', show: '', status: '' })),
              }),
    });
    return row;
}

/** A bookmark of a channel the world knows makes its row first, so the row says which room it is of. */
const bookmarkItem = findMockHandler('bookmarks.item');
mockHandler('bookmarks.item', (args, ctx) => {
    const jid = low(String(args.jid ?? ''));
    // An anonymous account keeps no bookmarks, so none makes a row (mock/contacts.ts).
    if (mockAnonymous(ctx.state).has(ctx.acc)) return bookmarkItem?.(args, ctx);
    for (const [k, r] of world(ctx).rooms) {
        const c = r.channels.find((x) => low(x.jid) === jid);
        // A text channel's, or a voice channel's chat (mux-voice-0 §12) where it has one.
        if (c && r.me && ((c.kind ?? 'text') === 'text' || (c.kind === 'voice' && chatOn(r, jid)))) channelRow(ctx, k, r, c);
    }
    return bookmarkItem?.(args, ctx);
});

mockHandler('mux.services', (_args, ctx) => (mockWorld.plain ? [] : [{ jid: MUX_SERVICE, name: 'Rooms', may_create: true, policy: { encrypted_lobby: lobbyWorld(ctx).on, slug_max_length: 32, invite_max_lifetime: 604800, invite_max_uses: 25, anonymous_users: '^guest-[0-9a-f]+$|^[0-9]{16,}$', web: 'https://web.another.im/' } }]) as unknown as JsonValue);

/** Another server's MUX service (`mux service`): mux.example.org names its web app, any other is none. */
mockHandler('mux.service', (args) => {
    const jid = String(args.jid ?? '').toLowerCase();
    if (jid !== 'mux.example.org') throw new Error(`${jid} is no MUX service`);
    return { jid, name: 'Example rooms', may_create: false, policy: { anonymous_users: '^guest-[0-9a-f]+$', web: 'https://web.example.org/' } } as unknown as JsonValue;
});

mockHandler('mux.rooms', (args, ctx) => {
    if (String(args.service ?? '') !== MUX_SERVICE) throw new Error('item-not-found');
    return [...world(ctx).rooms.values()]
        .filter((r) => r.info.public)
        .map((r) => ({ jid: r.info.jid, name: r.info.name, members: r.info.members })) as unknown as JsonValue;
});

mockHandler('mux.room', (args, ctx) => info(roomAt(ctx, String(args.jid ?? ''))) as unknown as JsonValue);

/**
 * A channel's disco#info, as the service answers it: the #channel form
 * with `guest-jids` (mux-0 §6, §8.1) -- 1 for an OMEMO chat (a text
 * channel but the lobby, a voice channel with its chat) of a room taking
 * guests, else 0. Every other JID is the earlier handler's.
 */
const discoInfo = findMockHandler('disco.info');
mockHandler('disco.info', (args, ctx) => {
    const jid = low(String(args.jid ?? ''));
    let found: [string, MockMuxRoom] | null = null;
    try {
        found = roomOfChannel(ctx, jid);
    } catch {
        // Not a channel of the mock's.
    }
    if (!found) return discoInfo!(args, ctx);
    const [room, r] = found;
    const c = r.channels.find((x) => low(x.jid) === jid)!;
    const kind = c.kind ?? 'text';
    const chat = kind === 'text' ? jid !== room : kind === 'voice' && !r.chatOff?.has(jid);
    const guests = r.guests ?? r.info.public === true;
    const megolm = (c.requires ?? []).some((x) => x.includes('megolm'));
    const field = (v: string, value: string[], type = 'text-single') => ({ var: v, type, label: '', required: false, value });
    return {
        identities: [{ category: 'conference', type: 'text', name: c.name ?? '' }],
        features: ['http://jabber.org/protocol/muc', 'https://ns.another.im/mux/0'],
        forms: [
            {
                type: 'result',
                fields: [
                    field('FORM_TYPE', ['https://ns.another.im/mux/0#channel'], 'hidden'),
                    field('kind', [kind], 'list-single'),
                    field('room', [room], 'jid-single'),
                    field('guest-jids', [chat && guests && !megolm ? '1' : '0'], 'boolean'),
                ],
            },
        ],
    } as unknown as JsonValue;
});

mockHandler('mux.channels', (args, ctx) => {
    const r = roomAt(ctx, String(args.room ?? ''));
    if (!r.info.public && !r.me) throw new Error('not-allowed');
    // The channels we may see: a channel without view is left out.
    return r.channels.filter((c) => !r.me || (c.kind ?? 'text') !== 'text' || permsIn(r, c.jid).includes('view')) as unknown as JsonValue;
});

mockHandler('mux.permissions', (args, ctx) => {
    const [, r] = roomOfChannel(ctx, String(args.jid ?? ''));
    if (!r.me) throw new Error('forbidden');
    return perms(r, String(args.jid)) as unknown as JsonValue;
});

/** `<catalogue/>`: every right the service knows, its label in English. */
mockHandler('mux.catalogue', (args, ctx) => {
    const r = roomAt(ctx, String(args.room ?? ''));
    if (r.mute) throw new Error('feature-not-implemented');
    return ALL.filter((id) => !r.unknown?.includes(id)).map((id) => ({ id, scope: 'channel', kinds: ['text'], label: id.replace(/-/g, ' ') })) as unknown as JsonValue;
});

/**
 * Not a backend method: `lost`, the rights a moderator takes from us in the
 * channel `jid`, told at once as the service does in our presence; `unknown`,
 * rights the service never heard of; `mute`, a service that tells none;
 * `quiet`, the change not told, as 0.4-rc4 does where our role stays.
 *
 *     anotherim.backend.notify('mock', 'mux_rights', { jid: 'another@mux.another.im', lost: ['attach', 'send-polls', 'pin'] })
 */
mockHandler('mock.mux_rights', (args, ctx) => {
    const jid = low(String(args.jid ?? MUX_ROOM));
    const [room, r] = roomOfChannel(ctx, jid);
    if (Array.isArray(args.unknown)) r.unknown = args.unknown.map(String);
    if (args.mute !== undefined) r.mute = args.mute === true;
    if (Array.isArray(args.lost)) (r.lost ??= new Map()).set(jid, args.lost.map(String));
    r.turns = (r.turns ?? 0) + 1;
    // Its sight lost: put out of it, as the service does.
    const row = ctx.chats.find((c) => c.groupchat && low(c.jid) === jid);
    if (row && row.room_state === 'joined' && !permsIn(r, jid).includes('view')) {
        row.room_state = 'disconnected';
        ctx.emit('chatlist', 'Item', { acc: ctx.acc, item: row as unknown as JsonValue });
    }
    if (args.quiet !== true) permsEvent(ctx, room, r, jid);
    return null;
});

const SLUG = /^[a-z0-9_-]{1,32}$/;

mockHandler('mux.create', (args, ctx) => {
    if (String(args.service ?? '') !== MUX_SERVICE) throw new Error('item-not-found');
    const name = String(args.name ?? '').trim();
    if (!name || name.length > 100) throw new Error('bad-request');
    const w = world(ctx);
    const slug = String(args.slug ?? '') || `r${(w.seq++).toString(36)}x${Date.now().toString(36).slice(-5)}`;
    if (!SLUG.test(slug)) throw new Error('jid-malformed: not a slug');
    const room = `${slug}@${MUX_SERVICE}`;
    if (w.rooms.has(room)) throw new Error('conflict: that address is taken');
    const template = String(args.template ?? 'private-group');
    const meeting = template === 'meeting';
    const channels = [channel(room, 'general', 0, 'Text')];
    if (meeting) channels.push(channel(`${slug}.voice@${MUX_SERVICE}`, 'Voice', 30, 'Voice', 'voice'));
    else if (template !== 'private-group') channels.push(channel(`${slug}.random@${MUX_SERVICE}`, 'random', 10, 'Text'));
    if (template === 'community') channels.push(channel(`${slug}.announcements@${MUX_SERVICE}`, 'announcements', 5, 'Text'));
    if (!meeting && template !== 'private-group') channels.push(channel(`${slug}.voice@${MUX_SERVICE}`, 'Voice', 30, 'Voice', 'voice'));
    const r: MockMuxRoom = {
        info: {
            jid: room,
            name,
            description: String(args.description ?? ''),
            join_model: (String(args.join_model ?? (meeting ? 'open' : 'invite')) as MuxRoom['join_model']) || 'invite',
            public: args.public === true,
            members: 1,
            online: 1,
            invite_create: 'members',
        },
        channels,
        me: 'owner',
        created: true,
        overwrites: new Map(),
        ...(args.guests !== undefined || meeting ? { guests: args.guests === true || (args.guests === undefined && meeting) } : {}),
    };
    if (template === 'community') {
        r.overwrites.set(`${slug}.announcements@${MUX_SERVICE}`, {
            version: 1,
            list: [
                { hat: HAT_EVERYONE, deny: ['send'] },
                { hat: HAT_MODERATOR, allow: ['send'] },
            ],
        });
    }
    w.rooms.set(room, r);
    if (!meeting) return { room, channels } as unknown as JsonValue;
    // A meeting's link (mux-0 §4.1): the policy's longest life, no bound on uses, no id on the wire.
    const token = mintToken();
    const expire = (Date.now() + 604800 * 1000) * 1000;
    w.tokens.set(token, { room, uses: 0, counter: 0, expire, label: '', id: `inv-${++w.seq}`, grant: 'member' });
    return { room, channels, invite: { token, uri: `xmpp:${room}?join;password=${token}`, expire } } as unknown as JsonValue;
});

mockHandler('mux.join', (args, ctx) => {
    const room = low(String(args.room ?? ''));
    const w = world(ctx);
    const r = roomAt(ctx, room);
    if (r.me) return { room, nick: 'ann', occupant_id: 'occ-ann', permissions: perms(r, room), subscriptions: [{ channel: room, level: 'all' }, ...(r.named ?? [])] } as unknown as JsonValue;
    const token = String(args.token ?? '');
    let scope = '';
    // A guest (an anonymous account, guests.md G3): in by a live token alone, never past a room closed to guests or full, and a member only while there.
    if (mockAnonymous(ctx.state).has(ctx.acc)) {
        const tk = w.tokens.get(token);
        if (!tk || tk.room !== room) refuse(ctx, room, 'not-authorized', '', 'The invite link is not valid');
        if (r.guests === false) refuse(ctx, room, 'forbidden', '', 'This room does not admit guests');
        if (r.full) refuse(ctx, room, 'service-unavailable', '', 'The room is full');
        const nick = String(args.nick ?? '') || mockAnonymous(ctx.state).get(ctx.acc) || 'guest';
        ctx.state.set(`guest-nick:${ctx.acc}`, nick);
        r.me = 'member';
        ctx.emit('mux', 'Joined', { acc: ctx.acc, room, nick, occupant_id: 'occ-ann' });
        permsEvent(ctx, room, r, room);
        return { room, nick, occupant_id: 'occ-ann', guest: true, permissions: perms(r, room), subscriptions: [{ channel: room, level: 'all' }] } as unknown as JsonValue;
    }
    if (r.full) refuse(ctx, room, 'service-unavailable', '', 'The room is full');
    if (token) {
        const tk = w.tokens.get(token);
        if (!tk || tk.room !== room) refuse(ctx, room, 'not-authorized', '', 'The room takes new members by invitation only');
        if (tk.counter && tk.uses >= tk.counter) refuse(ctx, room, 'not-authorized', 'expired-token', 'The invite link has expired');
        tk.uses++;
        scope = tk.scope ?? '';
        r.me = tk.grant === 'admin' ? 'admin' : 'member';
    } else if (r.info.join_model === 'open') r.me = 'member';
    else if (r.info.join_model === 'knock') {
        r.knocked = true;
        refuse(ctx, room, 'registration-required', 'approval-required', 'Your request to join was filed; an admin will decide');
    } else refuse(ctx, room, 'not-authorized', '', 'This room is joined by invitation');
    r.info.members = (r.info.members ?? 0) + 1;
    // A voice channel's chat at mentions (mux-voice-0 §12), where it has one.
    const voiceChats = r.channels.filter((c) => c.kind === 'voice' && chatOn(r, c.jid)).map((c) => ({ channel: low(c.jid), level: 'mentions' }));
    const subscriptions = [{ channel: room, level: 'all' }, ...(scope ? [{ channel: scope, level: 'all' }] : []), ...voiceChats, ...(r.named ?? [])];
    const p = perms(r, room);
    // <Joined> and our permissions before the answer, as libtacky's OnJoined tells them.
    ctx.emit('mux', 'Joined', { acc: ctx.acc, room, nick: 'ann', occupant_id: 'occ-ann' });
    permsEvent(ctx, room, r, room);
    return { room, nick: 'ann', occupant_id: 'occ-ann', permissions: p, subscriptions } as unknown as JsonValue;
});

/** What is unread by channel (`mux summary`, mux-0 §9), all of them named: none but what the room was given. */
mockHandler('mux.summary', (args, ctx) => {
    const r = roomAt(ctx, String(args.room ?? ''));
    if (!r.me) throw new Error('forbidden');
    return r.channels
        .filter((c) => (c.kind ?? 'text') === 'text')
        .map((c) => ({ channel: low(c.jid), last: '', unread: 0, mentions: 0, ...r.unread?.get(low(c.jid)) })) as unknown as JsonValue;
});

/**
 * A room that names channels at every join and counts what is unread in them:
 * `anotherim.backend.notify('mock', 'mux_named', { room, named: [{ channel, level }], unread: { JID: [n, mentions] } })`.
 */
mockHandler('mock.mux_named', (args, ctx) => {
    const r = roomAt(ctx, String(args.room ?? ''));
    if (Array.isArray(args.named)) r.named = args.named as unknown as MuxSubscription[];
    for (const [j, [n, m]] of Object.entries((args.unread ?? {}) as Record<string, [number, number]>)) (r.unread ??= new Map()).set(low(j), { unread: n, mentions: m });
    return '';
});

mockHandler('mux.leave', (args, ctx) => {
    const room = low(String(args.room ?? ''));
    const r = roomAt(ctx, room);
    if (!r.me) throw new Error('forbidden');
    if (r.me === 'owner') throw new Error('not-allowed: the room’s only owner cannot leave');
    r.me = '';
    r.info.members = Math.max(0, (r.info.members ?? 1) - 1);
    // <Left> before the answer, as libtacky's OnLeft tells it: told after it, a
    // loaded machine's late one undid the membership of a join that followed.
    ctx.emit('mux', 'Left', { acc: ctx.acc, room, reason: 'left' });
    // The room's rows out of the list, as libtacky's chat list tells them after a leave.
    for (const c of ctx.chats.filter((x) => (x.mux_room && low(x.mux_room) === room) || low(x.jid) === room)) {
        c.room_state = 'idle';
        c.autojoin = false;
        ctx.emit('chatlist', 'Item', { acc: ctx.acc, item: c as unknown as JsonValue });
    }
    return '';
});

mockHandler('mux.update_room', (args, ctx) => {
    const room = low(String(args.room ?? ''));
    const r = roomAt(ctx, room);
    if (r.me !== 'owner' && r.me !== 'admin') throw new Error('forbidden');
    let any = false;
    if ('name' in args) {
        const n = String(args.name ?? '').trim();
        if (!n || n.length > 100) throw new Error('bad-request');
        r.info.name = n;
        any = true;
        for (const c of ctx.chats.filter((x) => x.mux_room && low(x.mux_room) === room)) {
            const ch = r.channels.find((x) => low(x.jid) === low(c.jid));
            c.name = `${n} · ${ch?.name ?? ''}`;
            ctx.emit('chatlist', 'Item', { acc: ctx.acc, item: c as unknown as JsonValue });
        }
    }
    if ('description' in args) (r.info.description = String(args.description ?? '')), (any = true);
    if ('public' in args) (r.info.public = args.public === true), (any = true);
    if ('join_model' in args) (r.info.join_model = String(args.join_model) as MuxRoom['join_model']), (any = true);
    if ('guests' in args) (r.guests = args.guests === true), (any = true);
    if (!any) throw new Error('bad-request');
    ctx.later(() => ctx.emit('mux', 'RoomChanged', { acc: ctx.acc, room, gone: false }), 10);
    return '';
});

mockHandler('mux.create_channel', (args, ctx) => {
    const room = low(String(args.room ?? ''));
    const r = roomAt(ctx, room);
    if (!manager(r)) throw new Error('forbidden');
    const slug = String(args.slug ?? '');
    if (!SLUG.test(slug)) throw new Error('jid-malformed: not a slug');
    const name = String(args.name ?? '').trim() || slug;
    const jid = `${room.split('@')[0]}.${slug}@${room.split('@')[1]}`;
    if (r.channels.some((c) => low(c.jid) === jid)) throw new Error('conflict: that address is taken');
    const last = Math.max(0, ...r.channels.map((c) => c.position ?? 0));
    const c = channel(jid, name, last + 10, String(args.category ?? 'Text'), (String(args.kind ?? 'text') as MuxChannel['kind']) || 'text');
    r.channels.push(c);
    ctx.later(() => ctx.emit('mux', 'ChannelsChanged', { acc: ctx.acc, room, changed: [jid], removed: [] }), 10);
    return { room, channels: [c] } as unknown as JsonValue;
});

mockHandler('mux.delete_channel', (args, ctx) => {
    const jid = low(String(args.jid ?? ''));
    const [room, r] = roomOfChannel(ctx, jid);
    if (!manager(r)) throw new Error('forbidden');
    if (jid === room) throw new Error('not-allowed: the lobby is the room');
    r.channels = r.channels.filter((c) => low(c.jid) !== jid);
    ctx.later(() => ctx.emit('mux', 'ChannelsChanged', { acc: ctx.acc, room, changed: [], removed: [jid] }), 10);
    return '';
});

/** A manager changes a channel (`mux update_channel`): its name, place or category; its row and the room's list follow. */
mockHandler('mux.update_channel', (args, ctx) => {
    const jid = low(String(args.jid ?? ''));
    const [room, r] = roomOfChannel(ctx, jid);
    if (!manager(r)) throw new Error('forbidden');
    const c = r.channels.find((x) => low(x.jid) === jid)!;
    findMockHandler('mock.voice_options')?.(args, ctx);
    // A voice channel's chat on or off (mux-voice-0 §12): off, everyone in it is put out (its row no longer joined).
    if (args.voice_chat !== undefined) {
        if (c.kind !== 'voice') throw new Error('bad-request: not a voice channel');
        const on = args.voice_chat === true || args.voice_chat === 1;
        const off = (r.chatOff ??= new Set());
        if (on) off.delete(jid);
        else off.add(jid);
        const row = ctx.chats.find((x) => x.groupchat && low(x.jid) === jid);
        if (row && !on && row.room_state === 'joined') {
            row.room_state = 'idle';
            ctx.emit('chatlist', 'Item', { acc: ctx.acc, item: row as unknown as JsonValue });
        }
    }
    if (args.name !== undefined) c.name = String(args.name);
    if (args.position !== undefined) c.position = Number(args.position);
    if (args.category !== undefined) {
        c.category = String(args.category);
        const row = ctx.chats.find((x) => x.groupchat && low(x.jid) === jid);
        if (row) {
            row.mux_category = c.category;
            ctx.emit('chatlist', 'Item', { acc: ctx.acc, item: row as unknown as JsonValue });
        }
    }
    ctx.later(() => ctx.emit('mux', 'ChannelsChanged', { acc: ctx.acc, room, changed: [c.jid], removed: [] }), 10);
    return '';
});

mockHandler('mux.overwrites', (args, ctx) => {
    const jid = low(String(args.channel ?? ''));
    const [, r] = roomOfChannel(ctx, jid);
    if (!manager(r)) throw new Error('forbidden');
    const o = r.overwrites.get(jid) ?? { version: 1, list: [] };
    return { version: `p-${o.version}`, overwrites: o.list } as unknown as JsonValue;
});

mockHandler('mux.set_overwrites', (args, ctx) => {
    const jid = low(String(args.channel ?? ''));
    const [room, r] = roomOfChannel(ctx, jid);
    if (!manager(r)) throw new Error('forbidden');
    const o = r.overwrites.get(jid) ?? { version: 1, list: [] };
    if (String(args.version ?? '') !== `p-${o.version}`) throw new Error('conflict: changed meanwhile');
    const entries = (Array.isArray(args.overwrites) ? args.overwrites : []) as unknown as MuxOverwrite[];
    let list = [...o.list];
    for (const e of entries) {
        if (!!e.hat === !!e.jid) throw new Error('bad-request');
        list = list.filter((x) => (e.hat ? x.hat !== e.hat : x.jid !== e.jid));
        if (e.allow?.length || e.deny?.length) list.push({ ...(e.hat ? { hat: e.hat } : { jid: e.jid }), allow: e.allow ?? [], deny: e.deny ?? [] });
    }
    r.overwrites.set(jid, { version: o.version + 1, list });
    ctx.later(() => permsEvent(ctx, room, r, jid), 10);
    return { version: `p-${o.version + 1}`, overwrites: list } as unknown as JsonValue;
});

/** 128 bits as 22 base64url characters, as the service mints them. */
function mintToken(): string {
    const bytes = crypto.getRandomValues(new Uint8Array(16));
    return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

mockHandler('mux.invite', (args, ctx) => {
    const room = low(String(args.room ?? ''));
    const r = roomAt(ctx, room);
    if (!r.me) throw new Error('forbidden');
    if (args.grant === 'admin' && r.me !== 'owner') throw new Error('forbidden');
    const w = world(ctx);
    const token = mintToken();
    const id = `inv-${++w.seq}`;
    const secs = Math.min(Number(args.expire ?? 0) || 604800, 2592000);
    const expire = (Date.now() + secs * 1000) * 1000;
    const uri = `xmpp:${room}?join;password=${token}`;
    w.tokens.set(token, {
        room,
        ...(args.channel ? { scope: low(String(args.channel)) } : {}),
        uses: 0,
        counter: Number(args.uses ?? 0) || 0,
        expire,
        label: String(args.label ?? ''),
        id,
        grant: String(args.grant ?? 'member'),
    });
    return { id, token, uri, expire, delay: secs, counter: Number(args.uses ?? 0) || 0, uses: 0 } satisfies MuxInvite as unknown as JsonValue;
});

mockHandler('mux.invites', (args, ctx) => {
    const room = low(String(args.room ?? ''));
    roomAt(ctx, room);
    return [...world(ctx).tokens.values()]
        .filter((t) => t.room === room)
        // As the service lists them: `counter` the uses left (uses_left beside it from libtacky), none for an unbounded link.
        .map((t) => ({
            id: t.id,
            label: t.label,
            uses: t.uses,
            counter: t.counter ? Math.max(0, t.counter - t.uses) : 0,
            ...(t.counter ? { uses_left: Math.max(0, t.counter - t.uses) } : {}),
            expire: t.expire,
            grant: t.grant,
            ...(t.scope ? { scope: t.scope } : {}),
        })) as unknown as JsonValue;
});

mockHandler('mux.revoke_invite', (args, ctx) => {
    const w = world(ctx);
    // By id, or by its token (a meeting's first link has no id), as `<revoke>TOKEN</revoke>`.
    const token = String(args.token ?? '').replace(/^.*[?;]password=/, '');
    for (const [k, t] of w.tokens) if ((args.id && t.id === String(args.id)) || (token && k === decodeURIComponent(token))) w.tokens.delete(k);
    return '';
});

mockHandler('mux.preview', (args, ctx) => {
    const room = low(String(args.room ?? ''));
    const tk = world(ctx).tokens.get(String(args.token ?? ''));
    if (!tk || tk.room !== room) throw new Error('not-authorized');
    if (tk.counter && tk.uses >= tk.counter) throw new Error('not-authorized: expired-token');
    const r = roomAt(ctx, room);
    return {
        name: r.info.name,
        description: r.info.description,
        members: r.info.members,
        online: r.info.online,
        inviter: 'pavel',
        scope: tk.scope ?? room,
        expire: tk.expire,
        guests: r.guests ?? r.info.public === true,
    } as unknown as JsonValue;
});

mockHandler('mux.destroy', (args, ctx) => {
    const room = low(String(args.room ?? ''));
    const r = roomAt(ctx, room);
    if (r.me !== 'owner') throw new Error('forbidden');
    world(ctx).rooms.delete(room);
    for (const c of ctx.chats.filter((x) => x.mux_room && low(x.mux_room) === room)) {
        ctx.chats.splice(ctx.chats.indexOf(c), 1);
        ctx.emit('chatlist', 'Remove', { acc: ctx.acc, jid: c.jid });
    }
    return '';
});

/**
 * The smoke test's room: the account owns `another`, its three text
 * channels joined, one unread in dev; `unjoined` (channel JIDs) leaves
 * those out, channels of the room never joined; `listed` (channel JIDs)
 * shows those in the chat list as rows of their own; `voice_chat` joins
 * Voice's chat too (three unread, a mention among them).
 */
mockHandler('mock.mux_room', (args, ctx) => {
    const r = world(ctx).rooms.get(MUX_ROOM)!;
    r.me = 'owner';
    const out = new Set(Array.isArray(args.unjoined) ? args.unjoined.map((j) => low(String(j))) : []);
    for (const c of r.channels.filter((x) => (x.kind ?? 'text') === 'text' && !out.has(low(x.jid)))) {
        const row = channelRow(ctx, MUX_ROOM, r, c);
        row.room_state = 'joined';
        row.autojoin = true;
        // dev's two unread are messages, so a reader there reads them (`chats view`).
        if (c.name === 'dev') {
            row.unread = 2;
            if (!ctx.history[row.jid]?.length) {
                // Just after the lobby's row was made, so the room's row shows dev's newest as its preview.
                const at = row.last_activity + 1;
                ctx.history[row.jid] = ['Build is green.', 'Tagging after lunch.'].map((body, i) => ({
                    timestamp: at + i,
                    is_outgoing: false,
                    nick: 'mira',
                    from_jid: `${row.jid}/mira`,
                    content: { type: 'text', body },
                    edited: false,
                    edited_ts: 0,
                    retracted: false,
                    reply_to_ts: 0,
                    reactions: {},
                }));
            }
            row.last_message = ctx.history[row.jid]!.at(-1) as ChatEntry['last_message'];
        }
        ctx.emit('chatlist', 'Item', { acc: ctx.acc, item: row as unknown as JsonValue });
    }
    // `voice_chat`: Voice's chat (mux-voice-0 §12) joined too, on mentions as every room starts, three unread, one a mention.
    if (args.voice_chat) {
        const c = r.channels.find((x) => low(x.jid) === MUX_VOICE)!;
        const row = channelRow(ctx, MUX_ROOM, r, c);
        row.room_state = 'joined';
        row.autojoin = true;
        row.notify = 'mentions';
        row.muted = 1;
        row.unread = 3;
        row.unread_mentions = 1;
        if (!ctx.history[row.jid]?.length) {
            const at = row.last_activity + 2;
            ctx.history[row.jid] = [
                ['kalev', 'Screen is up.'],
                ['mira', 'Can you hear me?'],
                ['pavel', 'ann: the link is in the lobby.'],
            ].map(([nick, body], i) => ({
                timestamp: at + i,
                is_outgoing: false,
                nick: nick!,
                from_jid: `${row.jid}/${nick}`,
                content: { type: 'text', body: body! },
                edited: false,
                edited_ts: 0,
                retracted: false,
                reply_to_ts: 0,
                reactions: {},
            }));
        }
        row.last_message = ctx.history[row.jid]!.at(-1) as ChatEntry['last_message'];
        ctx.emit('chatlist', 'Item', { acc: ctx.acc, item: row as unknown as JsonValue });
    }
    // `listed`: the channels shown in the chat list, as the room's bookmark would name them.
    if (Array.isArray(args.listed)) void findMockHandler('bookmarks.set_listed')?.({ jid: MUX_ROOM, channels: args.listed.map(String) }, ctx);
    return null;
});

/** The owner's room of 2026-12-03 (the sidebar round): Lobby, test, a Megolm voice channel, Moderation and Voice. */
export const MUX_SIDEBAR = 'lovesyou@mux.another.im';

/**
 * The room page as the owner saw it on 2026-12-03 (the sidebar round,
 * against Mattermost's): `lovesyou`, ours, invite only; its Lobby and
 * `test` joined, `megolm` a voice channel in Megolm mode, `moderation`
 * under Moderation (one unread, members-only by its hats) and `voice`
 * under Voice. Bob gets a one-to-one chat beside Pavel's and Mira's, so
 * three members have one.
 */
mockHandler('mock.mux_sidebar', (_args, ctx) => {
    const w = world(ctx);
    if (!w.rooms.has(MUX_SIDEBAR))
        w.rooms.set(MUX_SIDEBAR, {
            info: { jid: MUX_SIDEBAR, name: 'lovesyou', description: '', join_model: 'invite', public: false, members: 6, online: 3, invite_create: 'members' },
            channels: [
                channel(MUX_SIDEBAR, 'Lobby', 0, ''),
                channel('lovesyou.test@mux.another.im', 'test', 10, ''),
                { ...channel('lovesyou.megolm@mux.another.im', 'megolm', 20, '', 'voice'), requires: ['https://ns.another.im/megolm/0'] },
                { ...channel('lovesyou.moderation@mux.another.im', 'moderation', 30, 'Moderation'), privacy: 'hats' },
                channel('lovesyou.voice@mux.another.im', 'voice', 40, 'Voice', 'voice'),
            ],
            me: 'owner',
            overwrites: new Map(),
        });
    const r = w.rooms.get(MUX_SIDEBAR)!;
    for (const c of r.channels.filter((x) => (x.kind ?? 'text') === 'text')) {
        const row = channelRow(ctx, MUX_SIDEBAR, r, c);
        row.room_state = 'joined';
        row.autojoin = true;
        if (c.name === 'moderation') row.unread = 1;
        ctx.emit('chatlist', 'Item', { acc: ctx.acc, item: row as unknown as JsonValue });
    }
    if (!ctx.chats.some((x) => x.jid === 'bob@work.example')) {
        const at = nowUs() - 40 * 60 * 1_000_000;
        const msg = { timestamp: at, is_outgoing: false, from_jid: 'bob@work.example', content: { type: 'text', body: 'See you at the standup.' }, edited: false, edited_ts: 0, retracted: false, reply_to_ts: 0, reactions: {} };
        ctx.history['bob@work.example'] = [msg as never];
        const row: ChatEntry = {
            jid: 'bob@work.example',
            name: 'Bob',
            source: 'roster',
            subscription: 'both',
            groupchat: false,
            autojoin: false,
            last_activity: at,
            last_message: msg as never,
            unread: 0,
            unread_mentions: 0,
            approved: true,
            groups: [],
            pinned: 0,
        };
        ctx.chats.push(row);
        ctx.emit('chatlist', 'Item', { acc: ctx.acc, item: row as unknown as JsonValue });
    }
    return null;
});

/**
 * A room's members (`mux participants`, mux-0 §3.5): us by our affiliation,
 * then pavel (admin), mira (a moderator's hat and the room's "Core team"),
 * bob and lena (members, lena a "Translator", both offline) and a guest;
 * highest hat first, then by nick, as the component orders them. A room we
 * are not in refuses. `max` and `after` page them.
 */
mockHandler('mux.participants', (args, ctx) => {
    const room = low(String(args.room ?? ''));
    const r = roomAt(ctx, room);
    if (!r.me) throw new Error('forbidden');
    const core = { uri: `urn:uuid:${room}-hat-core`, title: 'Core team', hue: 200 };
    const all = [
        { occupant_id: 'occ-ann', nick: 'ann', affiliation: r.me, jid: 'ann@another.im', online: true, hats: r.me === 'owner' ? [{ uri: HAT_OWNER, title: 'Owner' }] : [] },
        { occupant_id: 'occ-pavel', nick: 'pavel', affiliation: 'admin', jid: 'pavel@another.im', online: true, hats: [{ uri: HAT_ADMIN, title: 'Admin' }, core] },
        { occupant_id: 'occ-mira', nick: 'mira', affiliation: 'member', jid: 'mira@example.org', online: true, hats: [{ uri: HAT_MODERATOR, title: 'Moderator' }, core] },
        { occupant_id: 'occ-bob', nick: 'bob', affiliation: 'member', jid: 'bob@work.example', online: false, hats: [{ uri: HAT_MEMBER, title: 'Member' }] },
        { occupant_id: 'occ-lena', nick: 'lena', affiliation: 'member', jid: 'lena@example.org', online: false, hats: [{ uri: `urn:uuid:${room}-hat-tr`, title: 'Translator', hue: 40 }] },
        { occupant_id: 'occ-guest', nick: 'Visitor 7f3a', affiliation: 'none', online: true, hats: [] },
    ];
    // A room just made has no one in it but us, as its `members` 1 says.
    if (r.created) all.splice(1);
    // Banned, put out or given another standing since (`muc affiliation`): as the room has them now.
    const now = all.flatMap((p) => {
        if (!p.jid) return [p];
        const { banned, kept, member } = mockStanding(ctx, room, p.jid);
        if (banned || (kept && !member && p.affiliation === 'member' && p.jid !== ctx.acc)) return [];
        return member ? [{ ...p, affiliation: member.affiliation ?? p.affiliation }] : [p];
    });
    all.splice(0, all.length, ...now);
    // The search (`query`): what the nick starts with, as the component does.
    const q = String(args.query ?? '').toLowerCase();
    if (q) all.splice(0, all.length, ...all.filter((p) => p.nick.toLowerCase().startsWith(q)));
    const max = Number(args.max ?? 0) || all.length;
    const from = args.after ? all.findIndex((p) => p.occupant_id === String(args.after)) + 1 : 0;
    const page = all.slice(from, from + max);
    return { participants: page, count: all.length, ...(page.length ? { first: page[0]!.occupant_id, last: page.at(-1)!.occupant_id } : {}), version: 'm-1' } as unknown as JsonValue;
});

/** The support desk of the smoke test and the category rules' tests: its tickets under New, In progress and Archive. */
export const MUX_DESK = 'desk@mux.another.im';

/**
 * The smoke test's support desk: the account owns `desk`, its lobby
 * joined, three ticket channels under New, In progress and Archive never
 * joined (a workspace's category rule joins them). `{ move, category }`
 * moves a ticket to another category, as an agent of the desk would
 * (`mux update_channel`): the room's list and the ticket's row follow,
 * as libtacky's channel notifications make them.
 */
mockHandler('mock.mux_desk', (args, ctx) => {
    const w = world(ctx);
    let r = w.rooms.get(MUX_DESK);
    if (!r) {
        r = {
            info: { jid: MUX_DESK, name: 'Support desk', description: 'One channel a ticket', join_model: 'invite', public: false, members: 4, online: 2 },
            channels: [
                channel(MUX_DESK, 'general', 0, ''),
                channel('desk.t101@mux.another.im', 'Login fails', 10, 'New'),
                channel('desk.t102@mux.another.im', 'No sound in calls', 20, 'In progress'),
                channel('desk.t103@mux.another.im', 'Typo on the site', 30, 'Archive'),
            ],
            me: 'owner',
            overwrites: new Map(),
        };
        w.rooms.set(MUX_DESK, r);
        const lobby = channelRow(ctx, MUX_DESK, r, r.channels[0]!);
        lobby.room_state = 'joined';
        lobby.autojoin = true;
        ctx.emit('chatlist', 'Item', { acc: ctx.acc, item: lobby as unknown as JsonValue });
    }
    const move = low(String(args.move ?? ''));
    const c = move ? r.channels.find((x) => low(x.jid) === move) : undefined;
    if (c) {
        c.category = String(args.category ?? '');
        const row = ctx.chats.find((x) => x.groupchat && low(x.jid) === move);
        if (row) {
            row.mux_category = c.category;
            ctx.emit('chatlist', 'Item', { acc: ctx.acc, item: row as unknown as JsonValue });
        }
        ctx.emit('mux', 'ChannelsChanged', { acc: ctx.acc, room: MUX_DESK, changed: [c.jid], removed: [] });
    }
    return null;
});

/** A voice channel of the world (for mock/mux-voice.ts): its room, its name and whether we are a member there; null for none. */
export function mockVoiceChannel(
    ctx: MockContext,
    jid: string,
): { room: string; name: string; member: boolean; owner: boolean; chat: boolean; others: Array<{ jid: string; name: string }> } | null {
    for (const [k, r] of world(ctx).rooms) {
        const c = r.channels.find((x) => low(x.jid) === low(jid) && x.kind === 'voice');
        if (c)
            return {
                room: k,
                name: c.name ?? '',
                member: r.me !== '',
                owner: r.me === 'owner' || r.me === 'admin',
                chat: chatOn(r, c.jid),
                others: r.channels.filter((x) => x.kind === 'voice' && x !== c).map((x) => ({ jid: low(x.jid), name: x.name ?? '' })),
            };
    }
    return null;
}

/**
 * Add a channel requiring `requires` to `another`: the account owns the room.
 *
 *     anotherim.backend.notify('mock', 'requires_channel', { jid: 'another.future@mux.another.im', requires: ['https://ns.another.im/future/9'] })
 */
function mockAddRequiringChannel(ctx: MockContext, jid: string, name: string, requires: string[], position = 25): void {
    const r = world(ctx).rooms.get(MUX_ROOM)!;
    r.me = 'owner';
    if (!r.channels.some((x) => low(x.jid) === low(jid))) {
        const c = channel(jid, name, position, 'Text');
        c.requires = requires;
        r.channels.push(c);
    }
    ctx.emit('mux', 'ChannelsChanged', { acc: ctx.acc, room: MUX_ROOM, changed: [jid], removed: [] });
}

mockHandler('mock.requires_channel', (args, ctx) => {
    const jid = String(args.jid ?? 'another.future@mux.another.im');
    mockAddRequiringChannel(ctx, jid, jid.split('@')[0]!.split('.').pop()!, Array.isArray(args.requires) ? args.requires.map(String) : ['https://ns.another.im/future/9']);
    return null;
});

/** A channel of the world by its JID. */
export function mockMuxChannel(ctx: MockContext, jid: string): MuxChannel | undefined {
    for (const r of world(ctx).rooms.values()) {
        const c = r.channels.find((x) => low(x.jid) === low(jid));
        if (c) return c;
    }
    return undefined;
}

/*
 * Unencrypted channels (mux-0 §6.3, libtacky 1.5): `on` once the service
 * makes them and says so in its disco#info (another build of it refuses).
 * `makes` is what it makes instead of one asked for, for the mismatch.
 *
 *     anotherim.backend.notify('mock', 'clearChannels', { on: true, makes: 'omemo' })
 */
export function clearWorld(ctx: Pick<MockContext, 'state'>): { on: boolean; makes: string } {
    let w = ctx.state.get('clear-channels') as { on: boolean; makes: string } | undefined;
    if (!w) ctx.state.set('clear-channels', (w = { on: false, makes: 'none' }));
    return w;
}

mockHandler('mock.clearChannels', (args, ctx) => {
    const w = clearWorld(ctx);
    if (typeof args.on === 'boolean') w.on = args.on;
    w.makes = String(args.makes ?? 'none');
    return null;
});

/**
 * Not a backend method: what a room or channel of the mock says of its
 * encryption (the row's `mux_encryption`: none, omemo, unknown, unsupported).
 * `private`: for members only, their addresses known (any other is open to
 * anyone), so we encrypt there until `omemo set_enabled` says not to.
 *
 *     anotherim.backend.notify('mock', 'muxEncryption', { jid: 'another@mux.another.im', encryption: 'omemo' })
 */
mockHandler('mock.muxEncryption', (args, ctx) => {
    const row = ctx.chats.find((c) => c.groupchat && low(c.jid) === low(ctx.jid));
    if (!row) throw new Error('item-not-found');
    row.mux_encryption = String(args.encryption ?? 'omemo');
    if (args.private === true) ctx.state.set(`mux-omemo:${low(row.jid)}`, true);
    for (const r of world(ctx).rooms.values()) for (const c of r.channels) if (low(c.jid) === low(ctx.jid)) c.encryption = row.mux_encryption;
    ctx.emit('chatlist', 'Item', { acc: ctx.acc, item: row as unknown as JsonValue });
    ctx.roomStatusTold?.(low(ctx.jid));
    return null;
});

/**
 * Not a backend method: a room we encrypted in is a MUX room now in which not
 * everyone does (mux-0 §6.4 rule 4): `ask` once whether to go on encrypting,
 * or, where that is not possible any more, `required`, which holds what is
 * written until `mux lobby_choice` says clear.
 *
 *     anotherim.backend.notify('mock', 'lobbyChoice', { jid: 'another@mux.another.im', state: 'ask' })
 */
mockHandler('mock.lobbyChoice', (args, ctx) => {
    const row = ctx.chats.find((c) => c.groupchat && low(c.jid) === low(ctx.jid));
    if (!row) throw new Error('item-not-found');
    row.mux_encryption = 'none';
    row.mux_lobby_choice = String(args.state ?? 'ask');
    // We go on encrypting there, until the answer.
    ctx.state.set(`${row.mux_lobby_choice === 'required' ? 'omemo-held' : 'mux-omemo'}:${low(row.jid)}`, true);
    ctx.emit('chatlist', 'Item', { acc: ctx.acc, item: row as unknown as JsonValue });
    ctx.roomStatusTold?.(low(row.jid));
    return null;
});

mockHandler('mux.lobby_choice', (args, ctx) => {
    const row = ctx.chats.find((c) => c.groupchat && low(c.jid) === low(String(args.room ?? '')));
    const choice = String(args.choice ?? '');
    if (!['encrypt', 'clear', 'dismiss'].includes(choice)) throw new Error('mux lobby_choice: -choice is encrypt, clear or dismiss');
    if (!row) throw new Error(`mux lobby_choice: there is nothing to choose in ${String(args.room ?? '')}`);
    if (row.mux_lobby_choice === 'required' && choice !== 'clear') return 'required';
    if (choice === 'clear') {
        for (const k of ['omemo-held', 'mux-omemo']) ctx.state.delete(`${k}:${low(row.jid)}`);
        ctx.roomStatusTold?.(low(row.jid));
    }
    if (row.mux_lobby_choice) {
        delete row.mux_lobby_choice;
        ctx.emit('chatlist', 'Item', { acc: ctx.acc, item: row as unknown as JsonValue });
        ctx.emit('mux', 'LobbyChoice', { acc: ctx.acc, room: low(row.jid), state: '' });
    }
    return '';
});

/**
 * Not a backend method: whether the mock's MUX service makes encrypted
 * rooms (`on`, off until told; the services are read once, soon after the
 * start: `?enclobby` has it on from there), and what it makes in place of the encryption asked for
 * (`makes`: none, omemo, unsupported; the rest as asked).
 *
 *     anotherim.backend.notify('mock', 'encryptedLobby', { on: true, makes: 'none' })
 */
let lobbiesAtStart = false;
/** `?enclobby`: on from the start. */
export function makeEncryptedLobbies(): void {
    lobbiesAtStart = true;
}

export function lobbyWorld(ctx: Pick<MockContext, 'state'>): { on: boolean; makes: string } {
    let w = ctx.state.get('encrypted-lobby') as { on: boolean; makes: string } | undefined;
    if (!w) ctx.state.set('encrypted-lobby', (w = { on: lobbiesAtStart, makes: '' }));
    return w;
}

mockHandler('mock.encryptedLobby', (args, ctx) => {
    const w = lobbyWorld(ctx);
    if (typeof args.on === 'boolean') w.on = args.on;
    w.makes = String(args.makes ?? '');
    return null;
});

// A new room's own chat: as asked, else as such a service does by itself (mux-0 §4.1).
const createRoom = findMockHandler('mux.create');
mockHandler('mux.create', (args, ctx) => {
    const { on, makes } = lobbyWorld(ctx);
    const asked = String(args.encryption ?? '');
    if (asked === 'omemo' && !on) throw new Error('This service makes no encrypted rooms');
    const out = createRoom?.(args, ctx) as unknown as { room: string; channels: MuxChannel[]; encryption?: string };
    if (!on) return out as unknown as JsonValue;
    const kept = ['private-group', 'team'].includes(String(args.template ?? 'private-group')) && args.public !== true && args.join_model !== 'open' && !args.guests;
    const said = makes || asked || (kept ? 'omemo' : 'none');
    const lobby = roomAt(ctx, out.room).channels.find((c) => low(c.jid) === low(out.room));
    if (lobby) lobby.encryption = said;
    if (asked && said !== asked) throw new Error(`mode_mismatch\n${out.room}\n${said}`);
    return { ...out, encryption: said } as unknown as JsonValue;
});

// A new channel asked for with `requires`, or without encryption.
const createChannel = findMockHandler('mux.create_channel');
mockHandler('mux.create_channel', (args, ctx) => {
    const clear = args.encryption === 'none';
    if (clear && (args.kind ?? 'text') !== 'text') throw new Error('mux create_channel: only a text channel goes without encryption');
    if (clear && Array.isArray(args.requires) && args.requires.length) throw new Error('mux create_channel: an unencrypted channel has no other requirement');
    if (clear && !clearWorld(ctx).on) throw new Error('This service makes no unencrypted channels');
    const out = createChannel?.(args, ctx) as unknown as { channels?: MuxChannel[] } | undefined;
    const made = out?.channels?.[0];
    if (clear && made) {
        const { makes } = clearWorld(ctx);
        if (makes !== 'unknown') made.encryption = makes;
        if (makes === 'none') made.requires = [CLEAR_NS];
        else throw new Error(`mode_mismatch\n${made.jid}\n${makes}`);
    }
    if (Array.isArray(args.requires) && args.requires.length && out?.channels?.[0]) out.channels[0].requires = args.requires.map(String);
    return out as unknown as JsonValue;
});

// -- subscriptions and default rules (mux-0 §8.2) ------------------------------------

/** The hats our affiliation gives us (the mock gives no custom hat to us). */
function ourHats(r: MockMuxRoom): string[] {
    const by: Record<string, string[]> = {
        owner: [HAT_EVERYONE, HAT_MEMBER, HAT_MODERATOR, HAT_ADMIN, HAT_OWNER],
        admin: [HAT_EVERYONE, HAT_MEMBER, HAT_MODERATOR, HAT_ADMIN],
        member: [HAT_EVERYONE, HAT_MEMBER],
    };
    return by[r.me] ?? [];
}

/** Whether a voice channel of the room has its chat on (mux-voice-0 §12: on unless turned off). */
function chatOn(r: MockMuxRoom, jid: string): boolean {
    return !r.chatOff?.has(low(jid));
}

/** Our rows worked out again as the service would: our own choices kept, the rest from the rules (the lobby's baseline all). */
function reapply(r: MockMuxRoom, room: string): MuxSubscription[] {
    const subs = (r.subs ??= new Map());
    const rules = r.rules?.list ?? [];
    const hats = ourHats(r);
    const moved: MuxSubscription[] = [];
    for (const c of r.channels) {
        const k = low(c.jid);
        // A voice channel's chat (mux-voice-0 §12): `mentions` by default, no rule reaches it.
        if (c.kind === 'voice' && chatOn(r, c.jid)) {
            const had = subs.get(k);
            if (!had) subs.set(k, { channel: k, level: 'mentions', origin: 'default', hat: '' });
            continue;
        }
        if ((c.kind ?? 'text') !== 'text') continue;
        const had = subs.get(k);
        if (had?.origin === 'explicit') continue;
        let best = -1;
        let pick: MuxDefaultRule | undefined;
        for (const x of rules) {
            if (!hats.includes(x.hat) || (x.category && x.category !== (c.category ?? ''))) continue;
            const spec = (x.hat !== HAT_EVERYONE ? 2 : 0) + (x.category ? 1 : 0);
            if (spec > best) {
                best = spec;
                pick = x;
            }
        }
        const want: MuxSubscription | undefined = pick
            ? { channel: k, level: pick.level, origin: 'default', hat: pick.hat }
            : k === low(room)
              ? { channel: k, level: 'all', origin: 'default', hat: '' }
              : undefined;
        if (!want) {
            if (had) {
                subs.delete(k);
                moved.push({ channel: k, level: 'none', origin: 'default', hat: '' });
            }
            continue;
        }
        if (had && had.level === want.level && (had.hat ?? '') === (want.hat ?? '')) continue;
        subs.set(k, want);
        moved.push(want);
    }
    return moved;
}

mockHandler('mux.subscriptions', (args, ctx) => {
    const room = low(String(args.room ?? ''));
    const r = roomAt(ctx, room);
    if (!r.me) throw new Error('We are not a member of this room');
    reapply(r, room);
    return [...r.subs!.values()] as unknown as JsonValue;
});

mockHandler('mux.set_subscription', (args, ctx) => {
    const room = low(String(args.room ?? ''));
    const r = roomAt(ctx, room);
    if (!r.me) throw new Error('forbidden');
    const ch = low(String(args.channel ?? ''));
    const level = String(args.level ?? '');
    reapply(r, room);
    if (level === 'default') {
        r.subs!.delete(ch);
        reapply(r, room);
    } else r.subs!.set(ch, { channel: ch, level, origin: 'explicit', hat: '' });
    return [...r.subs!.values()] as unknown as JsonValue;
});

mockHandler('mux.default_subscriptions', (args, ctx) => {
    const r = roomAt(ctx, low(String(args.room ?? '')));
    if (!r.me) throw new Error('We are not a member of this room');
    return { version: `d-${r.rules?.version ?? 1}`, rules: r.rules?.list ?? [] } as unknown as JsonValue;
});

mockHandler('mux.set_default_subscriptions', (args, ctx) => {
    const room = low(String(args.room ?? ''));
    const r = roomAt(ctx, room);
    if (r.me !== 'owner' && r.me !== 'admin') throw new Error('We may not change this room\'s default notifications');
    const have = r.rules?.version ?? 1;
    if (args.version && String(args.version) !== `d-${have}`) throw new Error('The default notifications changed meanwhile; read them again');
    const list = (Array.isArray(args.rules) ? args.rules : []) as unknown as MuxDefaultRule[];
    r.rules = { version: have + 1, list: list.map((x) => ({ hat: x.hat, level: x.level, ...(x.category ? { category: x.category } : {}) })) };
    const moved = reapply(r, room);
    if (moved.length) ctx.later(() => ctx.emit('mux', 'SubscriptionsChanged', { acc: ctx.acc, room, subscriptions: moved as unknown as JsonValue }), 10);
    return { version: `d-${r.rules.version}`, rules: r.rules.list } as unknown as JsonValue;
});
