import type { JsonValue } from '../frames.js';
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
    const chat = chatOf(args);
    const row = invite(ctx, chat, args.timestamp);
    const c = row.content as unknown as InviteContent;
    if (c.live === false) {
        change(ctx, chat, row, { state: 'ended' });
        throw new Error('item-not-found: the call is over');
    }
    change(ctx, chat, row, { state: 'joined', active: true, live: true });
    return c.room ?? '';
});

mockHandler('groupcall.decline', (args, ctx) => {
    const chat = chatOf(args);
    change(ctx, chat, invite(ctx, chat, args.timestamp), { state: 'declined' });
    return null;
});

mockHandler('groupcall.leave', (args, ctx) => {
    const room = String(args.jid ?? '');
    const call = mockCalls(ctx).get(room);
    if (call) {
        mockCalls(ctx).delete(room);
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

type MockGroupCall = { acc: string; jid: string; chat: string; kind: string; n: number; camera: boolean; since: number; unencrypted?: boolean };

function groupState(call: MockGroupCall, phase = 'live'): Record<string, JsonValue> {
    const participants =
        phase === 'ended'
            ? []
            : MOCK_PEOPLE.slice(0, call.n).map(([nick, jid], i) => {
                  const video = i % 2 === 0;
                  const encrypted = i < call.n - 1;
                  return {
                      nick: call.kind === 'matrixrtc' ? `@${nick.toLowerCase()}:matrix.example` : nick,
                      jid,
                      joined: true,
                      leg: 'active',
                      reason: '',
                      warning: '',
                      video,
                      stream: video ? `mock-remote-grid-${i}` : '',
                      ...(call.kind === 'matrixrtc' ? { encrypted } : { encryption: encrypted ? 'omemo' : call.unencrypted ? 'clear' : 'none' }),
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
    mockCalls(ctx).set(chat, call);
    ctx.emit('groupcall', 'State', groupState(call));
    if (args.unsealed && call.kind === '' && n > 0) {
        const nick = MOCK_PEOPLE[n - 1]![0];
        ctx.emit('groupcall', 'Warning', { acc: ctx.acc, jid: chat, code: 'unsealed', nick, reason: `${nick}'s client sent its call keys without encryption` });
    }
    return chat;
});

mockHandler('groupcall.set_video', (args, ctx) => {
    const call = mockCalls(ctx).get(String(args.jid ?? ''));
    if (!call) throw new Error('item-not-found: not in that call');
    call.camera = args.on === true || args.on === 1 || args.on === '1';
    ctx.emit('groupcall', 'State', groupState(call));
    return '';
});
