import type { Args, JsonValue } from '../frames.js';
import type { Message } from '../model.js';
import { mockHandler, type MockContext } from './handlers.js';

/*
 * Group calls as far as the invite row goes (state/group-calls.ts): Join,
 * Decline and Leave change the `call_invite` row as libtacky does, and the
 * row comes again as `message <Edited>`. No legs, no media.
 */

function chatOf(args: Record<string, unknown>): string {
    return String(args.chat ?? '').replace(/\?join$/, '');
}

type InviteContent = { type: string; room?: string; state?: string; active?: boolean; live?: boolean };

function invite(ctx: MockContext, chat: string, ts: unknown): Message {
    const row = (ctx.history[chat] ?? []).find((m) => m.timestamp === Number(ts) && m.content?.type === 'call_invite');
    if (!row) throw new Error('item-not-found: no call invite there');
    return row;
}

function change(ctx: MockContext, chat: string, row: Message, patch: Partial<InviteContent>): void {
    row.content = { ...(row.content as unknown as InviteContent), ...patch } as unknown as Message['content'];
    ctx.emit('message', 'Edited', { acc: ctx.acc, jid: chat, timestamp: row.timestamp, message: row as unknown as JsonValue });
}

mockHandler('groupcall.join', (args, ctx) => {
    // The user's yes to a Muji call's <Warning> unsealed: the refused leg
    // (the last participant's) comes up unencrypted, and the call says so.
    const ours = args.jid ? mockCalls(ctx).get(String(args.jid)) : undefined;
    // The mid-call yes (in_call): refused, as libtacky does, once the call is gone.
    if (!ours && args.in_call === true) throw new Error('{TACKY GROUPCALL NOT_IN_CALL} join: not in the call');
    if (ours && args.allow_clear === true) {
        ours.unencrypted = true;
        ctx.emit('groupcall', 'State', groupState(ours));
        return null;
    }
    // A call held in a group chat with no invite (XEP-0272 §3), joined by the room's JID.
    const held = !args.chat && args.jid ? roomCalls(ctx).get(String(args.jid).toLowerCase()) : undefined;
    if (held) {
        const jid = String(args.jid).toLowerCase();
        held.joined = true;
        held.count += 1;
        ctx.emit('groupcall', 'Changed', roomChanged(ctx, jid, held));
        const call: MockGroupCall = { acc: ctx.acc, jid, chat: jid, kind: '', n: held.count - 1, camera: false, since: Date.now() * 1000 };
        mockCalls(ctx).set(jid, call);
        ctx.emit('groupcall', 'State', groupState(call));
        return jid;
    }
    const chat = chatOf(args);
    const row = invite(ctx, chat, args.timestamp);
    const c = row.content as unknown as InviteContent;
    if (c.live === false) {
        change(ctx, chat, row, { state: 'ended' });
        throw new Error('item-not-found: the call is over');
    }
    change(ctx, chat, row, { state: 'joined', active: true, live: true });
    // In the call, as libtacky tells it: the room's call moves (<Changed>) and ours is live (<State>).
    const jid = (c.room ?? '').toLowerCase();
    const room = roomCalls(ctx).get(jid);
    if (room && !room.joined) {
        room.joined = true;
        room.count += 1;
        ctx.emit('groupcall', 'Changed', roomChanged(ctx, jid, room));
    }
    if (jid && !mockCalls(ctx).has(jid)) {
        const call: MockGroupCall = { acc: ctx.acc, jid, chat, kind: '', n: Math.max(1, (room?.count ?? 2) - 1), camera: false, since: Date.now() * 1000 };
        mockCalls(ctx).set(jid, call);
        ctx.emit('groupcall', 'State', groupState(call));
    }
    return c.room ?? '';
});

mockHandler('groupcall.decline', (args, ctx) => {
    const chat = chatOf(args);
    change(ctx, chat, invite(ctx, chat, args.timestamp), { state: 'declined' });
    return null;
});

mockHandler('groupcall.leave', (args, ctx) => {
    const room = String(args.jid ?? '');
    const held = roomCalls(ctx).get(room.toLowerCase());
    if (held?.joined) {
        held.joined = false;
        held.count = Math.max(0, held.count - 1);
        ctx.emit('groupcall', 'Changed', roomChanged(ctx, room.toLowerCase(), held));
    }
    const call = mockCalls(ctx).get(room);
    if (call) {
        mockCalls(ctx).delete(room);
        for (const leg of legs(call)) {
            const left: Record<string, JsonValue> = { ...leg, reason: 'left' };
            delete left.video;
            ctx.emit('groupcall', 'PeerLeft', left);
        }
        ctx.emit('groupcall', 'State', groupState(call, 'ended'));
        ctx.emit('groupcall', 'Left', { acc: call.acc, jid: room, reason: 'left' });
    }
    for (const [chat, rows] of Object.entries(ctx.history)) {
        for (const row of rows) {
            const c = row.content as unknown as InviteContent | undefined;
            if (c?.type === 'call_invite' && c.room === room && c.active) change(ctx, chat, row, { active: false });
        }
    }
    return null;
});

/*
 * Not a backend method: a group call we are in, drawn by its grid
 * (state/group-call-grid.ts), for the smoke screens and the console --
 * `groupcall <State>` live with `n` participants (6 by default), every
 * other one's camera off, their pictures and our self-view the mock's frame
 * streams (video-frames.ts), each one's media encrypted but the last's.
 *
 *     anotherim.backend.notify('mock', 'groupCall', { chat: 'tacky@conference.another.im', n: 6, kind: 'matrixrtc' })
 *
 * `set_video` and `leave` answer it as libtacky does: a new <State>, then
 * `ended` and <Left>. `unsealed: 1` (a Muji call): the last one's leg is
 * refused, their app sending its call keys in the clear (<Warning>
 * unsealed), until `join` with `allow_clear` lets it go unencrypted.
 */
const MOCK_PEOPLE: Array<[string, string]> = [
    ['Pavel', 'pavel@another.im'],
    ['Mira', 'mira@example.org'],
    ['Kalev', 'kalev@another.im'],
    ['Liis', 'liis@example.org'],
    ['Oksana', 'oksana@another.im'],
    ['Tõnu', 'tonu@example.org'],
    ['Ines', 'ines@example.org'],
    ['Dmytro', 'dmytro@another.im'],
    ['Sofia', 'sofia@example.org'],
];

/** A Muji call's legs as `groupcall <PeerJoined>` names them; a MatrixRTC call has none (its server is the one peer). */
function legs(call: MockGroupCall): Array<Record<string, JsonValue>> {
    if (call.kind) return [];
    return MOCK_PEOPLE.slice(0, call.n).map(([nick, peer], i) => ({ acc: call.acc, jid: call.jid, kind: '', nick, peer, sid: `tk-mock-leg-${i + 1}`, video: i % 2 === 0 }));
}

type MockGroupCall = { acc: string; jid: string; chat: string; kind: string; n: number; camera: boolean; since: number; unencrypted?: boolean; unsealed?: boolean; share?: number; watching?: boolean; deafened?: boolean; listenOff?: string[] };

function groupState(call: MockGroupCall, phase = 'live'): Record<string, JsonValue> {
    const participants =
        phase === 'ended'
            ? []
            : MOCK_PEOPLE.slice(0, call.n).map(([nick, jid], i) => {
                  const video = i % 2 === 0;
                  const encrypted = i < call.n - 1;
                  // The last one's leg, refused until the user lets it go unencrypted.
                  const refused = !!call.unsealed && !encrypted && !call.unencrypted;
                  return {
                      nick: call.kind === 'matrixrtc' ? `@${nick.toLowerCase()}:matrix.example` : nick,
                      jid,
                      joined: true,
                      leg: refused ? 'failed' : 'active',
                      reason: '',
                      warning: '',
                      video,
                      stream: video && !refused ? `mock-remote-grid-${i}` : '',
                      ...(call.kind === 'matrixrtc'
                          ? {
                                encrypted,
                                occupant_id: `@${nick.toLowerCase()}:matrix.example|DEV${i + 1}`,
                                // A screen comes only once watched (libtacky 1.3.0-rc11).
                                ...(call.share === i && call.watching ? { screen: 'mock-remote-grid-0', watching: true } : {}),
                            }
                          : { encryption: encrypted ? 'omemo' : call.unencrypted ? 'clear' : refused ? 'failed' : 'none' }),
                  } as Record<string, JsonValue>;
              });
    return {
        acc: call.acc,
        jid: call.jid,
        chat: call.chat,
        ...(call.kind === 'matrixrtc' ? { kind: 'matrixrtc' } : {}),
        phase,
        count: call.n + 1,
        hosted: false,
        video: true,
        camera: call.camera,
        since: call.since,
        reason: '',
        warning: '',
        preview: call.camera ? { name: 'mock-self-grid' } : {},
        participants,
        ...(call.unencrypted ? { unencrypted: true } : {}),
        ...(call.kind === 'matrixrtc' ? { deafened: !!call.deafened, listen_off: call.listenOff ?? [] } : {}),
    };
}

function mockCalls(ctx: MockContext): Map<string, MockGroupCall> {
    let m = ctx.state.get('groupcall.calls') as Map<string, MockGroupCall> | undefined;
    if (!m) {
        m = new Map();
        ctx.state.set('groupcall.calls', m);
    }
    return m;
}

/** The calls we are in, as libtacky lists them (`groupcall list`). */
mockHandler('groupcall.list', (_args, ctx) =>
    [...mockCalls(ctx).values()].map((c) => ({ jid: c.jid, chat: c.chat, count: c.n, hosted: false, mode: c.kind === 'matrixrtc' ? 'sfu' : 'mesh', video: c.camera, ...(c.kind ? { kind: c.kind } : {}) })) as unknown as JsonValue,
);

mockHandler('mock.groupCall', (args, ctx) => {
    const chat = chatOf(args) || 'tacky@conference.another.im';
    const n = Math.max(0, Math.min(MOCK_PEOPLE.length, Number(args.n ?? 6)));
    const call: MockGroupCall = { acc: ctx.acc, jid: chat, chat, kind: String(args.kind ?? ''), n, camera: args.camera !== 0 && args.camera !== false, since: Date.now() * 1000 };
    // `share: i` (a MatrixRTC call): participant i shares a screen, told by <ScreenShare>, shown once watched.
    if (call.kind === 'matrixrtc' && args.share !== undefined && Number(args.share) < n) call.share = Number(args.share);
    if (!call.kind && args.unsealed) call.unsealed = true;
    mockCalls(ctx).set(chat, call);
    ctx.emit('groupcall', 'State', groupState(call));
    // A Muji call's legs, one per participant: the sid each one's `calls` events carry.
    for (const leg of legs(call)) ctx.emit('groupcall', 'PeerJoined', { ...leg, video: !!leg.video });
    // Who speaks: the first participant, the rest and we silent (a speaking indicator's tile).
    if (n > 0) {
        const levels = (groupState(call).participants as Array<Record<string, JsonValue>>).map((p, i) => ({ nick: p.nick!, jid: p.jid!, level: i === 0 ? 0.62 : 0 }));
        ctx.emit('groupcall', 'AudioLevels', { acc: ctx.acc, jid: chat, ...(call.kind ? { kind: call.kind } : {}), levels, self: 0 });
    }
    if (call.share !== undefined) {
        const nick = `@${MOCK_PEOPLE[call.share]![0].toLowerCase()}:matrix.example`;
        ctx.emit('groupcall', 'ScreenShare', { acc: ctx.acc, jid: chat, kind: 'matrixrtc', nick, peer: MOCK_PEOPLE[call.share]![1], self: false, sid: `${nick}:DEV${call.share + 1}`, enabled: true });
    }
    if (args.unsealed && call.kind === '' && n > 0) {
        const nick = MOCK_PEOPLE[n - 1]![0];
        ctx.emit('groupcall', 'Warning', { acc: ctx.acc, jid: chat, code: 'unsealed', nick, reason: `${nick}'s client sent its call keys without encryption` });
    }
    return chat;
});

mockHandler('groupcall.set_video', (args, ctx) => {
    const call = mockCalls(ctx).get(String(args.jid ?? ''));
    if (!call) throw new Error('item-not-found: not in that call');
    const was = call.camera;
    call.camera = args.on === true || args.on === 1 || args.on === '1';
    ctx.emit('groupcall', 'State', groupState(call));
    // Our self-view for the whole call comes up with the camera (the frame stream <State>'s preview names).
    if (call.camera && !was) ctx.emit('groupcall', 'VideoPreview', { acc: call.acc, jid: call.jid, chat: call.chat, id: '', name: 'mock-self-grid' });
    return '';
});

/** What libtacky says of a call's media that is down, and of one given up for it (#208). */
export const MOCK_MEDIA_DOWN = "the call's media is not connected: the others do not hear you, and you do not hear them";
export const MOCK_MEDIA_LOST = "the call's media could not be connected";

/*
 * The media connection of a MatrixRTC call or a voice channel's (mock/mux-voice.ts)
 * we are in: lost (`is: 'down'`), its server joined anew meanwhile (`'rejoin'`: <Joined> again, a new `since`,
 * still `joining`), back (`'up'`), or given up, the call over (`'lost'`):
 *
 *     anotherim.backend.request('mock', 'callMedia', { jid: 'another.voice@mux.another.im', is: 'down' })
 */
mockHandler('mock.callMedia', (args, ctx) => {
    const call = mockMatrixCall(ctx, String(args.jid ?? ''));
    if (!call) throw new Error('item-not-found: no such call');
    const is = String(args.is ?? 'down');
    const what = { acc: call.acc, jid: call.jid, kind: 'matrixrtc' };
    if (is === 'up') {
        ctx.emit('groupcall', 'State', groupState(call));
        return null;
    }
    if (is === 'rejoin') {
        call.since = Date.now() * 1000;
        ctx.emit('groupcall', 'Joined', { ...what, chat: call.chat });
        ctx.emit('groupcall', 'State', { ...groupState(call, 'joining'), warning: MOCK_MEDIA_DOWN });
        return null;
    }
    const reason = is === 'lost' ? MOCK_MEDIA_LOST : MOCK_MEDIA_DOWN;
    ctx.emit('groupcall', 'Warning', { ...what, code: 'media-down', reason });
    if (is === 'lost') mockCalls(ctx).delete(call.jid);
    ctx.emit('groupcall', 'State', { ...groupState(call, is === 'lost' ? 'ended' : 'joining'), warning: reason, ...(is === 'lost' ? { reason, code: 'media-down' } : {}) });
    if (is === 'lost') ctx.emit('groupcall', 'Left', { ...what, chat: call.chat, reason, code: 'media-down' });
    return null;
});

/** A MatrixRTC call we are in, by its jid, for the verbs a voice channel shares with it; null for none. */
export function mockMatrixCall(ctx: MockContext, jid: string): MockGroupCall | null {
    const c = mockCalls(ctx).get(jid);
    return c && c.kind === 'matrixrtc' ? c : null;
}

/** A MatrixRTC call's screen watched or no longer (groupcall watch_stream, libtacky 1.3.0-rc11). */
export function mockMatrixWatch(ctx: MockContext, call: MockGroupCall, args: Args): JsonValue {
    const i = call.share;
    const id = i === undefined ? '' : `@${MOCK_PEOPLE[i]![0].toLowerCase()}:matrix.example|DEV${i + 1}`;
    if (!id || String(args.occupant_id ?? '') !== id) throw new Error('not-sharing: they share no screen');
    call.watching = args.enabled === true || args.enabled === 1;
    ctx.later(() => {
        ctx.emit('groupcall', 'StreamWatch', { acc: call.acc, jid: call.jid, kind: 'matrixrtc', nick: id.split('|')[0]!, occupant_id: id, stream: call.watching ? 'mock-remote-grid-0' : '', watching: !!call.watching });
        ctx.emit('groupcall', 'State', groupState(call));
    }, 30);
    return '';
}

/** A MatrixRTC call deafened or no longer (groupcall set_deafen, libtacky 1.3.0-rc11). */
export function mockMatrixDeafen(ctx: MockContext, call: MockGroupCall, on: boolean): JsonValue {
    call.deafened = on;
    ctx.later(() => ctx.emit('groupcall', 'State', groupState(call)), 30);
    return '';
}


mockHandler('groupcall.set_deafen', (args, ctx) => {
    const mx = mockMatrixCall(ctx, String(args.jid ?? ''));
    if (!mx) throw new Error('item-not-found: no such call');
    return mockMatrixDeafen(ctx, mx, args.enabled === true || args.enabled === 1);
});

/** A MatrixRTC call's member muted for us alone, or heard again (groupcall set_listen, libtacky 1.3.0-rc11). */
mockHandler('groupcall.set_listen', (args, ctx) => {
    const mx = mockMatrixCall(ctx, String(args.jid ?? ''));
    if (!mx) throw new Error('item-not-found: no such call');
    const id = String(args.occupant_id ?? '');
    if (!id) throw new Error('bad-request: no occupant_id');
    const hear = args.enabled === true || args.enabled === 1;
    const off = new Set(mx.listenOff ?? []);
    if (hear) off.delete(id);
    else off.add(id);
    mx.listenOff = [...off];
    ctx.later(() => ctx.emit('groupcall', 'State', groupState(mx)), 30);
    return '';
});


/*
 * A call held in a group chat (XEP-0272 §3, Movim's and Monocles' way): its
 * participants' room presences announce it, no invite comes. libtacky
 * tells it room by room (`groupcall <Changed>`) and answers `groupcall
 * status`; `mock roomCall {jid, n}` starts one with n others in it (0 ends it).
 */
interface MockRoomCall {
    count: number;
    joined: boolean;
}

function roomCalls(ctx: MockContext): Map<string, MockRoomCall> {
    let m = ctx.state.get('groupcall.rooms') as Map<string, MockRoomCall> | undefined;
    if (!m) {
        m = new Map();
        ctx.state.set('groupcall.rooms', m);
    }
    return m;
}

function roomChanged(ctx: MockContext, jid: string, c: MockRoomCall): Record<string, JsonValue> {
    return { acc: ctx.acc, jid, chat: jid, active: c.count > 0, count: c.count, joined: c.joined };
}

mockHandler('groupcall.status', (args, ctx) => {
    const c = roomCalls(ctx).get(String(args.jid ?? '').toLowerCase());
    return { active: (c?.count ?? 0) > 0, count: c?.count ?? 0, joined: c?.joined ?? false, mode: 'mesh' };
});

mockHandler('mock.roomCall', (args, ctx) => {
    const jid = String(args.jid ?? 'tacky@conference.another.im').replace(/\?join$/, '').toLowerCase();
    const n = Math.max(0, Number(args.n ?? 1));
    const c: MockRoomCall = { count: n, joined: false };
    if (n > 0) roomCalls(ctx).set(jid, c);
    else roomCalls(ctx).delete(jid);
    ctx.emit('groupcall', 'Changed', roomChanged(ctx, jid, c));
    return jid;
});
