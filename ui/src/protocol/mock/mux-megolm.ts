import type { JsonValue } from '../frames.js';
import type { ChatEntry, Message } from '../model.js';
import type { MuxChannel } from '../mux.js';
import { MUX_NS } from '../mux.js';
import { MM_NS, type MegolmChannel, type MegolmMember } from '../mux-megolm.js';
import { findMockHandler, mockHandler, type MockContext } from './handlers.js';
import { nowUs } from './fixtures.js';
import { MATRIX_GATEWAY, MATRIX_OWN, matrixWorld } from './matrix.js';
import { MUX_ROOM, MUX_SERVICE, mockAddRequiringChannel, mockMuxChannel } from './mux.js';

/*
 * Megolm channels of MUX rooms as libtacky 1.3.0-rc7 has them (the MG
 * design §3.3; protocol/mux-megolm.ts names them): the service
 * `mux.another.im` has https://ns.another.im/mux-megolm/0 once its gateway
 * is said to be on, a new channel requiring it gets its Matrix room at
 * matrix.another.im (`megolm`, `matrix_jid`, `matrix_room`, `matrix_alias`)
 * and that room's row under the MUX room (`mux_megolm`, `mux_channel`, an
 * encrypted Matrix room of mock/matrix.ts), and `megolm_invite`,
 * `megolm_remove`, `megolm_members` keep the channel's Matrix guests.
 * Nothing of it is on until
 *
 *     anotherim.backend.notify('mock', 'megolm', { gateway: true, device: true, channel: true, elsewhere: false })
 *
 * `gateway` the service's feature, `device` this device's Matrix device
 * (own_keys' device_id), `channel` the channel `secure` of `another` with
 * Bob of matrix.org as a guest and Carol invited, `elsewhere` a second
 * channel whose room is on another Matrix server (unsupported here).
 */

export const MEGOLM_CHANNEL = 'another.secure@mux.another.im';
export const MEGOLM_ROOM_JID = `#another.secure%another.im@${MATRIX_GATEWAY}`;
export const MEGOLM_ELSEWHERE = 'another.far@mux.another.im';

interface MegolmWorld {
    gateway: boolean;
    device: boolean;
    /** The Matrix room's members by channel. */
    members: Map<string, MegolmMember[]>;
}

function mw(ctx: Pick<MockContext, 'state'>): MegolmWorld {
    let w = ctx.state.get('megolm') as MegolmWorld | undefined;
    if (!w) {
        w = { gateway: false, device: true, members: new Map() };
        ctx.state.set('megolm', w);
    }
    return w;
}

const low = (j: string) => j.replace(/\?join$/, '').toLowerCase();

/** A channel's Matrix room, as the service's item names it. */
function roomFor(channel: string, server = 'another.im'): Required<Pick<MegolmChannel, 'megolm' | 'matrix_jid' | 'matrix_room' | 'matrix_alias'>> {
    const local = channel.split('@')[0]!;
    return {
        megolm: true,
        matrix_jid: `#${local}%${server}@${MATRIX_GATEWAY}`,
        matrix_room: `!${local.replace(/\W/g, '')}Room:${server}`,
        matrix_alias: `#${local}:${server}`,
    };
}

/** The Matrix room's row under its MUX room, and the room in mock/matrix.ts's world. */
function roomRow(ctx: MockContext, room: string, c: MegolmChannel, last?: Message): ChatEntry {
    const m = low(c.matrix_jid!);
    const world = matrixWorld(ctx);
    if (!world.rooms.has(m)) world.rooms.set(m, { encrypted: true, direct: false, members: [MATRIX_OWN] });
    const had = ctx.chats.find((x) => low(x.jid) === m);
    if (had) return had;
    const row: ChatEntry = {
        jid: m,
        name: `Another IM · ${c.name ?? ''}`,
        source: 'free',
        groupchat: true,
        room_state: 'joined',
        autojoin: false,
        last_activity: last?.timestamp ?? nowUs(),
        ...(last ? { last_message: last } : {}),
        unread: 0,
        unread_mentions: 0,
        approved: true,
        groups: [],
        pinned: 0,
        mux_room: room,
        mux_channel: low(c.jid),
        mux_megolm: true,
        mux_kind: 'text',
        ...(c.category ? { mux_category: c.category } : {}),
        matrix: { encrypted: true, trust: 'unverified' },
    };
    ctx.chats.push(row);
    mw(ctx).members.set(low(c.jid), [{ user: MATRIX_OWN, membership: 'join', local: true }]);
    return row;
}

// The service's disco#info once its gateway is on: MUX and Megolm channels (before, as the rest of the mock has it).
const discoInfo = findMockHandler('disco.info');
mockHandler('disco.info', (args, ctx) => {
    if (mw(ctx).gateway && String(args.jid ?? '').toLowerCase() === MUX_SERVICE)
        return { identities: [{ category: 'conference', type: 'text', name: 'MUX' }], features: [MUX_NS, MM_NS] } as unknown as JsonValue;
    return discoInfo!(args, ctx);
});

// This device's Matrix device: none while `device` is off (a build without tacky::olm).
const ownKeys = findMockHandler('matrix.own_keys');
mockHandler('matrix.own_keys', (args, ctx) => {
    const k = ownKeys!(args, ctx) as Record<string, JsonValue>;
    return (mw(ctx).device ? k : { ...k, device_id: '', mxid: '' }) as unknown as JsonValue;
});

// A new channel requiring the feature: refused without the gateway, else its room made and its row listed.
const createChannel = findMockHandler('mux.create_channel');
mockHandler('mux.create_channel', (args, ctx) => {
    const req = Array.isArray(args.requires) ? args.requires.map(String) : [];
    const megolm = req.includes(MM_NS);
    if (megolm && !mw(ctx).gateway) throw new Error('not-acceptable: no Matrix gateway here');
    if (megolm && String(args.kind ?? 'text') !== 'text') throw new Error('not-acceptable: a Megolm channel is a text channel');
    const out = createChannel!(args, ctx) as unknown as { room: string; channels?: MuxChannel[] };
    const c = out?.channels?.[0] as MegolmChannel | undefined;
    if (megolm && c) {
        Object.assign(c, roomFor(c.jid));
        const room = low(String(args.room ?? out.room));
        // libtacky joins the room once the MUX room lists the channel: its row comes a moment later.
        ctx.later(() => {
            const row = roomRow(ctx, room, c);
            ctx.emit('chatlist', 'Item', { acc: ctx.acc, item: row as unknown as JsonValue });
        }, 30);
    }
    return out as unknown as JsonValue;
});

function channelAt(ctx: MockContext, jid: string): MegolmChannel {
    const c = mockMuxChannel(ctx, low(jid)) as MegolmChannel | undefined;
    if (!c) throw new Error('item-not-found');
    if (!c.megolm) throw new Error('not-acceptable: That is no Megolm channel');
    return c;
}

mockHandler('mux.megolm_members', (args, ctx) => {
    const c = channelAt(ctx, String(args.channel ?? ''));
    return (mw(ctx).members.get(low(c.jid)) ?? []).map((m) => ({ ...m })) as unknown as JsonValue;
});

mockHandler('mux.megolm_invite', (args, ctx) => {
    const c = channelAt(ctx, String(args.channel ?? ''));
    const user = String(args.user ?? '').trim();
    if (!/^@[^:\s]+:\S+$/.test(user)) throw new Error('bad-request: not a Matrix user id');
    if (user === '@nobody:matrix.org') throw new Error('No such channel or Matrix user');
    const list = mw(ctx).members.get(low(c.jid)) ?? [];
    if (!list.some((m) => m.user === user)) list.push({ user, membership: 'invite', local: false });
    mw(ctx).members.set(low(c.jid), list);
    return '';
});

mockHandler('mux.megolm_remove', (args, ctx) => {
    const c = channelAt(ctx, String(args.channel ?? ''));
    const user = String(args.user ?? '');
    const list = mw(ctx).members.get(low(c.jid)) ?? [];
    const g = list.find((m) => m.user === user && !m.local);
    if (!g) throw new Error('No such Matrix guest in this channel');
    mw(ctx).members.set(
        low(c.jid),
        list.filter((m) => m !== g),
    );
    const world = matrixWorld(ctx);
    const room = world.rooms.get(low(c.matrix_jid!));
    if (room) room.members = room.members.filter((x) => x !== user);
    return '';
});

/** The smoke's and the tests' Megolm world (see the head of this file). */
mockHandler('mock.megolm', (args, ctx) => {
    const w = mw(ctx);
    if (typeof args.gateway === 'boolean') w.gateway = args.gateway;
    if (typeof args.device === 'boolean') w.device = args.device;
    if (args.channel === true) {
        mockAddRequiringChannel(ctx, MEGOLM_CHANNEL, 'secure', [MM_NS], 24);
        const c = mockMuxChannel(ctx, MEGOLM_CHANNEL) as MegolmChannel;
        Object.assign(c, roomFor(c.jid));
        const world = matrixWorld(ctx);
        const phone = (world.devices.get('@bob:matrix.org') ?? [])[0]?.ed25519 ?? '';
        const now = nowUs();
        const m = low(c.matrix_jid!);
        const said: Message = {
            timestamp: now - 60_000_000,
            is_outgoing: false,
            from_jid: `${m}/bob:matrix.org`,
            nick: 'bob:matrix.org',
            content: { type: 'text', body: 'Hello from Element.' },
            encryption: 'matrix',
            sender_fp: phone,
            edited: false,
            edited_ts: 0,
            retracted: false,
            reply_to_ts: 0,
            reactions: {},
        };
        ctx.history[m] = [said];
        const row = roomRow(ctx, MUX_ROOM, c, said);
        row.unread = 1;
        world.rooms.set(m, { encrypted: true, direct: false, members: [MATRIX_OWN, '@bob:matrix.org'] });
        w.members.set(low(c.jid), [
            { user: MATRIX_OWN, membership: 'join', local: true },
            { user: '@pavel:another.im', membership: 'join', local: true },
            { user: '@bob:matrix.org', membership: 'join', local: false },
            { user: '@carol:matrix.org', membership: 'invite', local: false },
        ]);
        ctx.emit('chatlist', 'Item', { acc: ctx.acc, item: row as unknown as JsonValue });
    }
    if (args.elsewhere === true) {
        mockAddRequiringChannel(ctx, MEGOLM_ELSEWHERE, 'far', [MM_NS], 26);
        Object.assign(mockMuxChannel(ctx, MEGOLM_ELSEWHERE)!, roomFor(MEGOLM_ELSEWHERE, 'example.org'));
    }
    ctx.emit('mux', 'ChannelsChanged', { acc: ctx.acc, room: MUX_ROOM, changed: [MEGOLM_CHANNEL], removed: [] });
    return null;
});
