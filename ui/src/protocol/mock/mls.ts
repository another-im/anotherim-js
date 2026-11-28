import type { JsonValue } from '../frames.js';
import type { Message } from '../model.js';
import type { MlsChannelDevice, MlsChannelStatus } from '../mls-channel.js';
import { MLS1_NS, MLS_API, MLS_NOTICE, requiresMls } from '../mls-channel.js';
import { nowUs } from './fixtures.js';
import { mockHandler, type MockContext } from './handlers.js';
import { mockAddMlsChannel, mockMlsChannelRow, mockMuxChannel, MUX_ROOM } from './mux.js';
import { mockGatewayRoom, mockRoomMembers } from './rooms.js';

/*
 * MLS channels (https://ns.another.im/mls/1) as the app's adapter asks for
 * them (protocol/mls-channel.ts MLS_API: until libtacky's MLS-API.md the
 * verbs are this mock's own). A channel joins by external commit (the
 * first `conflicts` joins lose the epoch race, as a busy channel's would),
 * its group's devices are Ann's two, Pavel's verified phone and Mira's
 * undecided one; `unvouched` adds a device whose credential does not
 * check.
 *
 *     anotherim.backend.notify('mock', 'mls_channel', { state: 'ready' | 'none' | 'joining' | 'verifying' | 'untrusted' | 'locked' (lock: 'off' | 'regroup') | 'compromised' | 'refused' | 'removed' | 'left' | 'failed', conflicts: 0, available: true, unknown: false, paced: false })
 *
 * puts `another.core` (an MLS channel of `another`, the account its
 * owner) in the list with its history: the "since you joined" notice,
 * two rows filled in from Pavel's device, and the members' messages;
 * `unknown` adds `another.future`, a channel requiring a feature nobody
 * knows (dimmed in the list and on the room's page, never joined);
 * `paced` adds `another.ops` (in, its devices still checked) and
 * `another.keys` (still joining), as a room of many MLS channels is
 * joined at the service's rate (group info 6 a minute, commits 2 s apart).
 */

export const MLS_CHANNEL = 'another.core@mux.another.im';
export const FUTURE_CHANNEL = 'another.future@mux.another.im';
export const FUTURE_NS = 'https://ns.another.im/future/9';
/** `paced`: two more MLS channels of `another`, on their way in one after the other. */
export const OPS_CHANNEL = 'another.ops@mux.another.im';
export const KEYS_CHANNEL = 'another.keys@mux.another.im';
const OWN_FP = '05c0ffee00deadbeef0123456789abcdef0123456789abcdef0123456789abcd';
const PAVEL_FP = '05a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f';
const MIRA_FP = '05ffeeddccbbaa99887766554433221100ffeeddccbbaa998877665544332211';
const STRANGER_FP = '05bad0bad0bad0bad0bad0bad0bad0bad0bad0bad0bad0bad0bad0bad0bad0ba';
const US = 1_000_000;

interface Channel {
    status: MlsChannelStatus;
    devices: MlsChannelDevice[];
    /** Joins still to lose the epoch race. */
    conflicts: number;
}

interface World {
    available: boolean;
    channels: Map<string, Channel>;
}

function world(ctx: MockContext): World {
    let w = ctx.state.get('mls') as World | undefined;
    if (!w) ctx.state.set('mls', (w = { available: true, channels: new Map() }));
    return w;
}

function devices(acc: string): MlsChannelDevice[] {
    return [
        { jid: acc, device: 4242, fingerprint: OWN_FP, trust: 'own', verified: true, vouched: true, leaf: 0 },
        { jid: acc, device: 771003, fingerprint: '05b7e41c9d20a6f3385c71e0d94a2b6f1e8c03d75a9f4b2c6e1d8a0f37b5c9e2', trust: 'trusted', vouched: true, leaf: 1 },
        { jid: 'pavel@another.im', device: 1837462, fingerprint: PAVEL_FP, trust: 'trusted', verified: true, vouched: true, leaf: 2 },
        { jid: 'mira@example.org', device: 993311, fingerprint: MIRA_FP, trust: 'undecided', vouched: true, leaf: 3 },
    ];
}

function channelOf(ctx: MockContext, jid: string): Channel {
    const w = world(ctx);
    const k = jid.toLowerCase();
    let c = w.channels.get(k);
    if (!c) {
        // Never joined here: `off`, as libtacky's status says of a group it does not know.
        c = { status: { state: 'off' }, devices: [], conflicts: 0 };
        w.channels.set(k, c);
    }
    return c;
}

function counts(c: Channel): Partial<MlsChannelStatus> {
    return {
        devices: c.devices.length,
        people: new Set(c.devices.map((d) => d.jid)).size,
        unvouched: c.devices.filter((d) => !d.vouched).length,
    };
}

function tell(ctx: MockContext, jid: string, c: Channel): void {
    ctx.emit(MLS_API.module, MLS_API.event, { acc: ctx.acc, jid, ...(c.status as unknown as Record<string, JsonValue>) });
}

function row(over: Partial<Message> & Pick<Message, 'timestamp' | 'is_outgoing'>): Message {
    return { edited: false, edited_ts: 0, retracted: false, reply_to_ts: 0, reactions: {}, ...over };
}

/** `who`: libtacky's `by` (the service's occupant id), `nick` and `own` of an `enabled`/`disabled` notice. */
function notice(ctx: MockContext, jid: string, kind: string, timestamp = nowUs(), who: { by?: string; nick?: string; own?: boolean } = {}): Message {
    const m = row({ timestamp, is_outgoing: false, from_jid: '', content: { type: MLS_NOTICE, kind, by: who.by ?? '', nick: who.nick ?? '', own: who.own ?? false, body: kind } });
    (ctx.history[jid] ??= []).push(m);
    ctx.emit('message', 'New', { acc: ctx.acc, jid, message: m as unknown as JsonValue });
    return m;
}

function said(jid: string, nick: string, fp: string, body: string, timestamp: number, filled = 0): Message {
    return row({
        timestamp,
        is_outgoing: nick === 'ann',
        ...(nick === 'ann' ? { server_status: '' } : {}),
        nick,
        from_jid: `${jid}/${nick}`,
        content: { type: 'text', body },
        encryption: 'mls',
        sender_fp: fp,
        ...(filled ? { transferred_from: filled } : {}),
    });
}

/** In the group: its devices, the history since joining, the join's notice. */
function joined(ctx: MockContext, jid: string, c: Channel, history = false): void {
    c.devices = devices(ctx.acc);
    const now = nowUs();
    c.status = { state: 'ready', epoch: 18, joined_at: now - 3600 * US, history_from_members: true, authenticator: '7f3a9c2e41b80d65ee19a4c7302f58bd', lock: '', untrusted: 0, ...counts(c) };
    const r = mockMlsChannelRow(ctx, jid);
    if (history) {
        ctx.history[jid] = [
            said(jid, 'pavel', PAVEL_FP, 'Keys for the release box are in the usual place.', now - 5 * 3600 * US, 1837462),
            said(jid, 'mira', MIRA_FP, 'Got them, thanks.', now - 4 * 3600 * US, 1837462),
        ];
        notice(ctx, jid, 'joined', now - 3600 * US);
        ctx.history[jid]!.push(
            said(jid, 'pavel', PAVEL_FP, 'Welcome, Ann. This channel is end-to-end encrypted.', now - 50 * 60 * US),
            said(jid, 'ann', OWN_FP, 'Thanks! I see the older messages too.', now - 45 * 60 * US),
            said(jid, 'mira', MIRA_FP, 'They came from Pavel’s phone.', now - 40 * 60 * US),
        );
    } else notice(ctx, jid, 'joined');
    if (r) {
        r.last_activity = now;
        ctx.emit('chatlist', 'Item', { acc: ctx.acc, item: r as unknown as JsonValue });
    }
}

mockHandler(`${MLS_API.module}.${MLS_API.available}`, (_args, ctx) => world(ctx).available);

mockHandler(`${MLS_API.module}.${MLS_API.status}`, (args, ctx) => channelOf(ctx, String(args.jid ?? '')).status as unknown as JsonValue);

mockHandler(`${MLS_API.module}.${MLS_API.members}`, (args, ctx) => {
    const c = channelOf(ctx, String(args.jid ?? ''));
    return (['ready', 'compromised', 'untrusted', 'locked'].includes(c.status.state) ? c.devices : []) as unknown as JsonValue;
});

mockHandler(`${MLS_API.module}.${MLS_API.join}`, (args, ctx) => {
    const jid = String(args.jid ?? '').toLowerCase();
    if (!world(ctx).available) throw new Error('not_available');
    if (!requiresMls(mockMuxChannel(ctx, jid))) throw new Error('feature-not-implemented');
    const c = channelOf(ctx, jid);
    if (c.conflicts > 0) {
        c.conflicts--;
        throw new Error('conflict: the epoch moved');
    }
    joined(ctx, jid, c);
    ctx.later(() => tell(ctx, jid, c), 10);
    return '';
});

mockHandler(`${MLS_API.module}.${MLS_API.leave}`, (args, ctx) => {
    const jid = String(args.jid ?? '').toLowerCase();
    const c = channelOf(ctx, jid);
    c.status = { ...c.status, state: 'left' };
    c.devices = [];
    notice(ctx, jid, 'left');
    ctx.later(() => tell(ctx, jid, c), 10);
    return '';
});

mockHandler(`${MLS_API.module}.${MLS_API.enable}`, (args, ctx) => {
    const jid = String(args.jid ?? '').toLowerCase();
    const ch = mockMuxChannel(ctx, jid);
    if (!ch) throw new Error('item-not-found');
    if (requiresMls(ch)) throw new Error('conflict: already MLS');
    ch.requires = [...(ch.requires ?? []), MLS1_NS];
    const c = channelOf(ctx, jid);
    joined(ctx, jid, c);
    notice(ctx, jid, 'enabled', nowUs(), { by: 'occ-ann', nick: 'ann', own: true });
    ctx.later(() => {
        ctx.emit('mux', 'ChannelsChanged', { acc: ctx.acc, room: MUX_ROOM, changed: [jid], removed: [] });
        tell(ctx, jid, c);
    }, 10);
    return '';
});

mockHandler(`${MLS_API.module}.${MLS_API.remove}`, (args, ctx) => {
    const jid = String(args.jid ?? '').toLowerCase();
    const c = channelOf(ctx, jid);
    c.devices = c.devices.filter((d) => d.leaf !== Number(args.leaf));
    c.status = { ...c.status, ...counts(c), ...(c.status.state === 'compromised' && !c.devices.some((d) => !d.vouched) ? { state: 'ready' } : {}) };
    ctx.later(() => tell(ctx, jid, c), 10);
    return '';
});

mockHandler(`${MLS_API.module}.${MLS_API.unlock}`, (args, ctx) => {
    const jid = String(args.jid ?? '').toLowerCase();
    const c = channelOf(ctx, jid);
    if (c.status.state !== 'locked') throw new Error('not_locked');
    // Off: a plaintext channel from now on; regroup: the new group joined.
    if (c.status.lock === 'off') {
        c.status = { state: 'off' };
        const ch = mockMuxChannel(ctx, jid);
        if (ch) ch.requires = (ch.requires ?? []).filter((x) => x !== MLS1_NS);
        const r = mockMlsChannelRow(ctx, jid, false);
        if (r) ctx.emit('chatlist', 'Item', { acc: ctx.acc, item: r as unknown as JsonValue });
        ctx.emit('mux', 'ChannelsChanged', { acc: ctx.acc, room: MUX_ROOM, changed: [jid], removed: [] });
    } else c.status = { ...c.status, state: 'ready', lock: '', epoch: 1 };
    ctx.later(() => tell(ctx, jid, c), 10);
    return '';
});

mockHandler(`${MLS_API.module}.${MLS_API.set}`, (args, ctx) => {
    const jid = String(args.jid ?? '').toLowerCase();
    const c = channelOf(ctx, jid);
    if ('history_from_members' in args) c.status = { ...c.status, history_from_members: args.history_from_members === true };
    ctx.later(() => tell(ctx, jid, c), 10);
    return '';
});

// A voice channel's frame keys (§12; placeholder verb until MLS-API.md names it): ready
// unless `mock mls_voice {waiting: true}` (mock/mux-voice.ts) holds them back.
mockHandler(`${MLS_API.module}.${MLS_API.voice}`, (args, ctx) => {
    const jid = String(args.jid ?? '').toLowerCase();
    if (!requiresMls(mockMuxChannel(ctx, jid))) return { jid, state: 'none', index: -1, missing: [], error: '' } as unknown as JsonValue;
    const waiting = !!ctx.state.get('mls-voice-waiting');
    // Waiting: our key is out, Pavel's has not come (partial), as a call just joined has it.
    return { jid, state: waiting ? 'partial' : 'ready', index: 0, missing: waiting ? ['occ-pavel'] : [], error: '' } as unknown as JsonValue;
});

// An invitation into an MLS channel (the only way in): a single-use token scoped to it, sent as XEP-0249 naming it.
mockHandler(`${MLS_API.module}.${MLS_API.invite}`, (args, ctx) => {
    const jid = String(args.jid ?? '').toLowerCase();
    if (!requiresMls(mockMuxChannel(ctx, jid))) throw new Error('not_mls');
    const to = String(args.to ?? '');
    if (!/^[^@\s]+@[^@\s]+$/.test(to)) throw new Error('jid-malformed');
    const sent = (ctx.state.get('mls-invites') as Array<{ jid: string; to: string }> | undefined) ?? [];
    sent.push({ jid, to });
    ctx.state.set('mls-invites', sent);
    return { id: `inv-mls-${sent.length}`, uses: 0, counter: 1, scope: jid, grant: 'member' } as unknown as JsonValue;
});

/** The smoke's and the tests' MLS channel (see the head of this file). */
mockHandler('mock.mls_channel', (args, ctx) => {
    const w = world(ctx);
    if (typeof args.available === 'boolean') w.available = args.available;
    mockAddMlsChannel(ctx, MLS_CHANNEL, 'core');
    // A channel requiring a feature no app here knows: listed, dimmed, never joined.
    if (args.unknown === true) mockAddMlsChannel(ctx, FUTURE_CHANNEL, 'future', [FUTURE_NS], 27);
    const c = channelOf(ctx, MLS_CHANNEL);
    c.conflicts = Number(args.conflicts ?? 0) || 0;
    const state = String(args.state ?? 'ready');
    const r = mockMlsChannelRow(ctx, MLS_CHANNEL)!;
    r.autojoin = true;
    if (state === 'ready' || state === 'compromised') {
        joined(ctx, MLS_CHANNEL, c, true);
        if (state === 'compromised') {
            c.devices.push({ jid: 'mallory@example.net', device: 0, fingerprint: STRANGER_FP, trust: 'undecided', vouched: false, leaf: 4 });
            c.status = { ...c.status, ...counts(c), state: 'compromised' };
            notice(ctx, MLS_CHANNEL, 'unvouched');
        }
    } else if (state === 'removed' || state === 'left') {
        joined(ctx, MLS_CHANNEL, c, true);
        c.status = { ...c.status, state };
        c.devices = [];
        notice(ctx, MLS_CHANNEL, state);
    } else if (state === 'untrusted') {
        // Mira's new device, declined by our own trust (blind trust off): vouched, nobody reported.
        joined(ctx, MLS_CHANNEL, c, true);
        c.devices = c.devices.map((d) => (d.jid === 'mira@example.org' ? { ...d, trust: 'untrusted' } : d));
        c.status = { ...c.status, state: 'untrusted', untrusted: 1 };
    } else if (state === 'locked') {
        // The owner turned encryption off (lock off), or the group was replaced (regroup).
        joined(ctx, MLS_CHANNEL, c, true);
        const lock = String(args.lock ?? 'off');
        c.status = { ...c.status, state: 'locked', lock };
        const n = notice(ctx, MLS_CHANNEL, 'locked');
        n.content!.reason = lock;
    } else if (state === 'refused') {
        // The service's fault: a commit it should have forbidden.
        joined(ctx, MLS_CHANNEL, c, true);
        c.status = { ...c.status, state: 'compromised', error: "The channel's service accepted a commit it should have refused" };
        const n = notice(ctx, MLS_CHANNEL, 'refused');
        n.content!.reason = 'the service accepted a commit it should have refused';
    } else if (state === 'verifying') {
        // In the group, a member's key still fetched (it can take minutes): sends wait, nothing is wrong.
        joined(ctx, MLS_CHANNEL, c, true);
        c.status = { ...c.status, state: 'verifying', unvouched: 1 };
    } else if (state === 'none') {
        c.status = { state: 'none' };
    } else if (state === 'failed') {
        c.status = { state: 'failed', error: 'resource-constraint' };
    } else c.status = { state: 'joining' };
    ctx.emit('chatlist', 'Item', { acc: ctx.acc, item: r as unknown as JsonValue });
    tell(ctx, MLS_CHANNEL, c);
    if (args.paced === true)
        for (const [jid, name, st, at] of [
            [OPS_CHANNEL, 'ops', 'verifying', 26],
            [KEYS_CHANNEL, 'keys', 'joining', 28],
        ] as const) {
            mockAddMlsChannel(ctx, jid, name, [MLS1_NS], at);
            const x = channelOf(ctx, jid);
            x.status = st === 'verifying' ? { state: st, epoch: 3, unvouched: 1 } : { state: st };
            const xr = mockMlsChannelRow(ctx, jid);
            if (xr) {
                xr.autojoin = true;
                ctx.emit('chatlist', 'Item', { acc: ctx.acc, item: xr as unknown as JsonValue });
            }
            tell(ctx, jid, x);
        }
    return null;
});

/*
 * MLS beside a room (https://ns.another.im/mls/0, libtacky's `mls status`,
 * `enable`, `disable` and `<Status>`; state/mls-rooms.ts). Off in every
 * room until `enable` (a mock room with a member list: on, then ready with
 * the members' devices; any other room is refused not_private) or
 *
 *     anotherim.backend.notify('mock', 'mls_room', { jid, on: true, refuse: 'members_untrusted', jids: [...] })
 *
 * which puts a room in another member's group, as a welcome does (`on`,
 * ready, two sealed lines in its history, one of them ours), or out of it
 * (`on: false`), or on with this device not in the group yet (`ready:
 * false`, what libtacky says while it makes, awaits or repairs the group);
 * `refuse` makes the next `enable` fail with that reason.
 */

interface RoomMls {
    on: boolean;
    ready: boolean;
    members: number;
    people: number;
    epoch: number;
    strangers: number;
    full: boolean;
}

const ROOM_OFF: RoomMls = { on: false, ready: false, members: 0, people: 0, epoch: 0, strangers: 0, full: false };

function roomsMls(ctx: MockContext): Map<string, RoomMls> {
    let m = ctx.state.get('mls-rooms') as Map<string, RoomMls> | undefined;
    if (!m) ctx.state.set('mls-rooms', (m = new Map()));
    return m;
}

function putRoom(ctx: MockContext, jid: string, st: RoomMls): void {
    roomsMls(ctx).set(jid, st);
    ctx.emit('mls', 'Status', { acc: ctx.acc, jid, ...st } as unknown as Record<string, JsonValue>);
}

const roomOfArgs = (args: Record<string, unknown>) => String(args.jid ?? '').split('/')[0]!.replace(/\?join$/, '');

/**
 * Whether what goes to the room `jid` is sealed by MLS beside it now
 * (libtacky's `mls seals`): its files then go up encrypted whatever
 * file_never_plain says (`upload_encrypt`, `upload_slot`'s `encrypt`), and
 * our own rows there say `mls` (libtacky MlsFiles, StoredEncMode).
 */
export function mockMlsSeals(ctx: MockContext, jid: string): boolean {
    return roomsMls(ctx).get(roomOfArgs({ jid }))?.on === true;
}

mockHandler('mls.status', (args, ctx) => ({ ...(roomsMls(ctx).get(roomOfArgs(args)) ?? ROOM_OFF) }) as unknown as JsonValue);

mockHandler('mls.enable', (args, ctx) => {
    const jid = roomOfArgs(args);
    const refuse = ctx.state.get('mls-room-refuse') as { reason: string; jids: string[] } | undefined;
    if (refuse) {
        ctx.state.delete('mls-room-refuse');
        throw new Error([refuse.reason, ...refuse.jids].join('\n'));
    }
    if (!world(ctx).available) throw new Error('not_available');
    const members = mockRoomMembers(jid);
    if (!members || mockGatewayRoom(jid)) throw new Error('not_private');
    putRoom(ctx, jid, { ...ROOM_OFF, on: true });
    ctx.later(() => putRoom(ctx, jid, { ...ROOM_OFF, on: true, ready: true, members: members.length * 2 - 1, people: members.length, epoch: 1 }), 300);
    return '';
});

mockHandler('mls.disable', (args, ctx) => {
    const jid = roomOfArgs(args);
    putRoom(ctx, jid, { ...(roomsMls(ctx).get(jid) ?? ROOM_OFF), on: false });
    return '';
});

// A build with or without MLS (`mls available`), nothing else changed: anotherim.backend.notify('mock', 'mls_build', { on: false })
mockHandler('mock.mls_build', (args, ctx) => {
    world(ctx).available = args.on !== false;
    return null;
});

mockHandler('mock.mls_room', (args, ctx) => {
    const jid = roomOfArgs(args);
    if (args.refuse) {
        ctx.state.set('mls-room-refuse', { reason: String(args.refuse), jids: ((args.jids as string[] | undefined) ?? []).map(String) });
        return null;
    }
    if (args.on === false) {
        putRoom(ctx, jid, { ...ROOM_OFF });
        return null;
    }
    // On, this device not in the group yet (being made, a welcome awaited, repaired).
    if (args.ready === false) {
        putRoom(ctx, jid, { ...ROOM_OFF, on: true });
        return null;
    }
    const members = mockRoomMembers(jid) ?? [ctx.acc];
    putRoom(ctx, jid, { ...ROOM_OFF, on: true, ready: true, members: members.length + 1, people: members.length, epoch: 1 });
    // What a member sealed after this device took the welcome, and our answer.
    const now = nowUs();
    for (const m of [
        said(jid, 'pavel', PAVEL_FP, 'MLS is on here now.', now - 2 * 60 * US),
        said(jid, 'ann', OWN_FP, 'I can read it.', now - 60 * US),
    ]) {
        (ctx.history[jid] ??= []).push(m);
        ctx.emit('message', 'New', { acc: ctx.acc, jid, message: m as unknown as JsonValue });
    }
    return null;
});
