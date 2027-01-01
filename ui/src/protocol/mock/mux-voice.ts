import type { JsonValue } from '../frames.js';
import { MOCK_MEDIA_DOWN, MOCK_MEDIA_LOST, mockMatrixCall, mockMatrixWatch } from './group-calls.js';
import { findMockHandler, mockHandler, type MockContext } from './handlers.js';
import { mockVoiceChannel } from './mux.js';
import { mockGuestNick } from './guests.js';

/*
 * The MUX world's voice channels as libtacky's muxvoice route answers
 * them (the service's mux-voice-0): `another`'s Voice (three in it:
 * Pavel with his camera, Mira muted, Kalev sharing his screen) and Stage
 * (a stage: Oksana a speaker, Liis with her hand up). `muxvoice channel`
 * reads the #info form, `watch` the occupancy, `groupcall join` on a voice
 * channel puts the account in (a <State> joining then live, kind
 * muxvoice, e2ee none), and every change after it -- our microphone,
 * camera, screen, deafen, hand, a moderator's action, a leave -- comes as a
 * new <State> (idle while we are out) as libtacky sends it.
 *
 *     anotherim.backend.notify('mock', 'voiceMoved', { jid: 'another.voice@mux.another.im', to: 'another.stage@mux.another.im' })
 *
 * moves us as a moderator would (<Moved>, then the join of `to`).
 *
 * A shared screen is watched only when asked (libtacky's opt-in streams):
 * `groupcall watch_stream` says <StreamWatch> watching 1 with the screen's
 * stream, and only then does the participant's row carry `screen`; it says
 * 0 when we stop watching, the sharer stops or leaves, or we leave.
 *
 *     anotherim.backend.notify('mock', 'voiceShare', { jid: 'another.voice@mux.another.im', nick: 'pavel', enabled: true })
 *
 * starts or stops someone's share (<ScreenShare>).
 */

interface Row {
    occupant_id: string;
    nick: string;
    self_mute: boolean;
    self_deaf: boolean;
    /** Ours: the microphone as it was before the deafen, which the undeafen brings back. */
    muted_before_deaf?: boolean;
    server_mute: boolean;
    server_mute_by: string;
    server_mute_camera: boolean;
    server_mute_screen: boolean;
    server_deaf: boolean;
    server_deaf_by: string;
    camera: boolean;
    screen: boolean;
    hand: boolean;
    hand_since: number;
    speaker: boolean;
    since: number;
}

interface Channel {
    jid: string;
    stage: boolean;
    /** The options `mux update_channel -voice_*` changed (cameras, screens); absent as made. */
    video?: boolean;
    screen?: boolean;
    rows: Row[];
    /** We are in its call. */
    joined: boolean;
    /** When we joined it (µs). */
    since?: number;
    /** The occupant ids whose screen we watch. */
    watching?: Set<string>;
    /** The occupant ids we muted for ourselves (`set_listen`): State `listen_off`, cleared when the call ends. */
    listenOff?: Set<string>;
    /** At its limit of people: a join is refused (`mock.voiceFull`). */
    full?: boolean;
}

const SELF = 'occ-ann';

function row(occupant_id: string, nick: string, over: Partial<Row> = {}): Row {
    return {
        occupant_id,
        nick,
        self_mute: false,
        self_deaf: false,
        server_mute: false,
        server_mute_by: '',
        server_mute_camera: false,
        server_mute_screen: false,
        server_deaf: false,
        server_deaf_by: '',
        camera: false,
        screen: false,
        hand: false,
        hand_since: 0,
        speaker: false,
        since: Date.UTC(2026, 10, 22, 12) * 1000,
        ...over,
    };
}

function voices(ctx: MockContext): Map<string, Channel> {
    let m = ctx.state.get('muxvoice') as Map<string, Channel> | undefined;
    if (m) return m;
    m = new Map([
        [
            'another.voice@mux.another.im',
            {
                jid: 'another.voice@mux.another.im',
                stage: false,
                joined: false,
                rows: [row('occ-pavel', 'pavel', { camera: true }), row('occ-mira', 'mira', { self_mute: true }), row('occ-kalev', 'kalev', { screen: true })],
            },
        ],
        [
            'another.stage@mux.another.im',
            {
                jid: 'another.stage@mux.another.im',
                stage: true,
                joined: false,
                rows: [row('occ-oksana', 'oksana', { speaker: true }), row('occ-liis', 'liis', { hand: true, hand_since: Date.UTC(2026, 10, 22, 12, 4) * 1000 })],
            },
        ],
        [
            // The guests' meeting (mock/guests.ts): two in it already.
            'standup.meeting@mux.another.im',
            {
                jid: 'standup.meeting@mux.another.im',
                stage: false,
                joined: false,
                rows: [row('occ-pavel', 'pavel', { camera: true }), row('occ-mira', 'mira', { self_mute: true })],
            },
        ],
    ]);
    ctx.state.set('muxvoice', m);
    return m;
}

function low(jid: string): string {
    return jid.replace(/\?join$/, '').toLowerCase();
}

function channelAt(ctx: MockContext, jid: string): Channel | null {
    const k = low(jid);
    if (!mockVoiceChannel(ctx, k)) return null;
    const m = voices(ctx);
    let c = m.get(k);
    if (!c) m.set(k, (c = { jid: k, stage: false, joined: false, rows: [] }));
    return c;
}

function need(ctx: MockContext, jid: string): Channel {
    const c = channelAt(ctx, jid);
    if (!c) throw new Error('item-not-found: not a voice channel');
    return c;
}

/** A <State> of the channel's call as libtacky sends it: idle while we are out, live while in (our row then the State's `voice`). */
function state(ctx: MockContext, c: Channel, phase?: string): Record<string, JsonValue> {
    const mine = c.rows.find((r) => r.occupant_id === SELF);
    const p = phase ?? (c.joined ? 'live' : 'idle');
    const others = p === 'ended' ? [] : c.rows.filter((r) => r.occupant_id !== SELF);
    return {
        acc: ctx.acc,
        jid: c.jid,
        chat: c.jid,
        kind: 'muxvoice',
        phase: p,
        count: c.rows.length,
        hosted: false,
        video: false,
        camera: !!mine?.camera,
        screen: !!mine?.screen,
        muted: !!mine && (mine.self_mute || mine.server_mute),
        since: c.joined ? (c.since ?? 0) : 0,
        reason: '',
        warning: '',
        preview: {},
        e2ee: 'none',
        // Always there, as muxvoice.tcl's StateExtra: empty with no session of ours.
        listen_off: c.joined && p !== 'ended' ? [...(c.listenOff ?? [])] : [],
        ...(c.joined && mine && p !== 'ended' ? { voice: mine as unknown as JsonValue } : {}),
        participants: others.map((r) => ({
            nick: r.nick,
            jid: '',
            joined: true,
            leg: 'active',
            reason: '',
            warning: '',
            video: r.camera,
            stream: r.camera ? 'mock-remote-grid-0' : '',
            screen: r.screen && c.watching?.has(r.occupant_id) ? 'mock-remote-grid-2' : '',
            watching: r.screen && !!c.watching?.has(r.occupant_id),
            audio_muted: r.self_mute || r.server_mute,
            occupant_id: r.occupant_id,
            voice: r as unknown as JsonValue,
        })) as unknown as JsonValue,
    };
}

function tell(ctx: MockContext, c: Channel): void {
    ctx.emit('groupcall', 'State', state(ctx, c));
}

mockHandler('muxvoice.channel', (args, ctx) => {
    const c = need(ctx, String(args.jid ?? ''));
    const at = mockVoiceChannel(ctx, c.jid)!;
    return { room: at.room, name: at.name, transport: 'livekit', participants: c.rows.length, max: 25, video: c.video ?? true, screen: c.screen ?? true, stage: c.stage, chat: at.chat, e2ee: 'none' } as unknown as JsonValue;
});

/** A voice channel's options changed (`mux update_channel -voice_*`, libtacky 1.3.0-rc9, asked by mux.ts's update_channel once allowed): kept for its #info. */
mockHandler('mock.voice_options', (args, ctx) => {
    const c = channelAt(ctx, String(args.jid ?? ''));
    if (!c) return;
    const b = (v: unknown) => v === true || v === 1 || v === '1';
    if (args.voice_stage !== undefined) c.stage = b(args.voice_stage);
    if (args.voice_video !== undefined) c.video = b(args.voice_video);
    if (args.voice_screen !== undefined) c.screen = b(args.voice_screen);
});

mockHandler('muxvoice.watch', (args, ctx) => need(ctx, String(args.jid ?? '')).rows as unknown as JsonValue);

mockHandler('muxvoice.unwatch', (args, ctx) => {
    need(ctx, String(args.jid ?? ''));
    return '';
});

function inCall(ctx: MockContext, jid: string): [Channel, Row] {
    const c = need(ctx, jid);
    const mine = c.rows.find((r) => r.occupant_id === SELF);
    if (!c.joined || !mine) throw new Error('not-allowed: not in a voice call there');
    return [c, mine];
}

/** `stood`: how our call in the channel a moderator moved us from stood (libtacky 1.5): this one begins so. */
function join(ctx: MockContext, c: Channel, stood: Partial<Row> = {}): void {
    const at = mockVoiceChannel(ctx, c.jid)!;
    if (!at.member) {
        ctx.emit('groupcall', 'Warning', { acc: ctx.acc, jid: c.jid, kind: 'muxvoice', code: 'not-member', reason: 'not a member of the room' });
        throw new Error('forbidden: not a member of the room');
    }
    // One voice channel per room: joining this one leaves the other.
    for (const o of voices(ctx).values()) if (o !== c && o.joined && mockVoiceChannel(ctx, o.jid)?.room === at.room) leave(ctx, o, 'moved');
    c.joined = true;
    c.since = Date.now() * 1000;
    if (!c.rows.some((r) => r.occupant_id === SELF)) c.rows.push(row(SELF, mockGuestNick(ctx.state, ctx.acc) || 'ann', { speaker: !c.stage || at.owner, ...stood }));
    ctx.emit('groupcall', 'State', state(ctx, c, 'joining'));
    ctx.later(() => {
        ctx.emit('groupcall', 'Joined', { acc: ctx.acc, jid: c.jid, kind: 'muxvoice' });
        tell(ctx, c);
    }, 20);
}

/** Our watching of occupant ID's screen ended (unwatched, their share or our call over): <StreamWatch> 0. */
function unwatch(ctx: MockContext, c: Channel, id: string): void {
    if (!c.watching?.delete(id)) return;
    const nick = c.rows.find((x) => x.occupant_id === id)?.nick ?? '';
    ctx.emit('groupcall', 'StreamWatch', { acc: ctx.acc, jid: c.jid, kind: 'muxvoice', nick, occupant_id: id, watching: false, stream: '' });
}

function leave(ctx: MockContext, c: Channel, reason = '', code = ''): void {
    for (const id of [...(c.watching ?? [])]) unwatch(ctx, c, id);
    c.joined = false;
    c.listenOff = undefined;
    c.rows = c.rows.filter((r) => r.occupant_id !== SELF);
    ctx.emit('groupcall', 'State', { ...state(ctx, c, 'ended'), reason, ...(code ? { code } : {}) });
    ctx.emit('groupcall', 'Left', { acc: ctx.acc, jid: c.jid, kind: 'muxvoice', reason, ...(code ? { code } : {}) });
    tell(ctx, c);
}

/*
 * A voice channel full (`on` 1) or with room again (`on` 0):
 *
 *     anotherim.backend.request('mock', 'voiceFull', { jid: 'another.voice@mux.another.im', on: 1 })
 */
mockHandler('mock.voiceFull', (args, ctx) => {
    const c = channelAt(ctx, String(args.jid ?? 'another.voice@mux.another.im'));
    if (c) c.full = args.on === true || args.on === 1 || args.on === '1';
    return null;
});

const matrixMedia = findMockHandler('mock.callMedia');
mockHandler('mock.callMedia', (args, ctx) => {
    const c = channelAt(ctx, String(args.jid ?? ''));
    if (!c) return matrixMedia?.(args, ctx);
    const is = String(args.is ?? 'down');
    if (is === 'up') {
        tell(ctx, c);
        return null;
    }
    if (is === 'rejoin') {
        c.since = Date.now() * 1000;
        ctx.emit('groupcall', 'Joined', { acc: ctx.acc, jid: c.jid, chat: c.jid, kind: 'muxvoice' });
        ctx.emit('groupcall', 'State', { ...state(ctx, c, 'joining'), warning: MOCK_MEDIA_DOWN });
        return null;
    }
    const reason = is === 'lost' ? MOCK_MEDIA_LOST : MOCK_MEDIA_DOWN;
    ctx.emit('groupcall', 'Warning', { acc: ctx.acc, jid: c.jid, kind: 'muxvoice', code: 'media-down', reason });
    if (is === 'lost') leave(ctx, c, reason, 'media-down');
    else ctx.emit('groupcall', 'State', { ...state(ctx, c, 'joining'), warning: reason });
    return null;
});

const groupJoin = findMockHandler('groupcall.join');
mockHandler('groupcall.join', (args, ctx) => {
    const c = !args.chat && args.jid ? channelAt(ctx, String(args.jid)) : null;
    if (!c) return groupJoin?.(args, ctx);
    if (c.full && !c.joined) {
        // As libtacky says it: the join is answered, the refusal comes after, with no <State> of ours.
        const what = { acc: ctx.acc, jid: c.jid, kind: 'muxvoice', reason: 'The call is full' };
        ctx.later(() => {
            ctx.emit('groupcall', 'Warning', { ...what, code: 'channel-full' });
            ctx.emit('groupcall', 'Left', { ...what, chat: c.jid });
        }, 20);
        return c.jid;
    }
    join(ctx, c);
    return c.jid;
});

const groupLeave = findMockHandler('groupcall.leave');
mockHandler('groupcall.leave', (args, ctx) => {
    const c = channelAt(ctx, String(args.jid ?? ''));
    if (!c) return groupLeave?.(args, ctx);
    if (c.joined) leave(ctx, c);
    return null;
});

mockHandler('groupcall.set_mute', (args, ctx) => {
    const c = channelAt(ctx, String(args.jid ?? ''));
    if (!c) return '';
    const [, mine] = inCall(ctx, c.jid);
    const on = args.enabled === true || args.enabled === 1;
    if (!on && mine.server_mute) throw new Error('not-allowed: a moderator muted you');
    mine.self_mute = on;
    tell(ctx, c);
    return '';
});

const groupVideo = findMockHandler('groupcall.set_video');
mockHandler('groupcall.set_video', (args, ctx) => {
    const c = channelAt(ctx, String(args.jid ?? ''));
    if (!c) return groupVideo?.(args, ctx);
    const [, mine] = inCall(ctx, c.jid);
    const on = args.on === true || args.on === 1;
    if (on && mine.server_mute_camera) throw new Error('not-allowed: a moderator stopped your camera');
    mine.camera = on;
    tell(ctx, c);
    return '';
});

mockHandler('groupcall.set_screen_share', (args, ctx) => {
    const [c, mine] = inCall(ctx, String(args.jid ?? ''));
    const on = args.enabled === true || args.enabled === 1;
    if (on && mine.server_mute_screen) throw new Error('not-allowed: a moderator stopped your screen sharing');
    mine.screen = on;
    tell(ctx, c);
    return '';
});

mockHandler('groupcall.watch_stream', (args, ctx) => {
    // A MatrixRTC call's screen (libtacky 1.3.0-rc11): the group call mock's.
    const mx = mockMatrixCall(ctx, String(args.jid ?? ''));
    if (mx) return mockMatrixWatch(ctx, mx, args);
    const [c] = inCall(ctx, String(args.jid ?? ''));
    // The occupant id names the sharer exactly; a nick, the first member with it.
    const id = String(args.occupant_id ?? '');
    const nick = String(args.nick ?? '');
    const r = c.rows.find((x) => x.occupant_id !== SELF && (id ? x.occupant_id === id : x.nick === nick));
    if (!r?.screen) throw new Error('not-sharing: they share no screen');
    const on = args.enabled === true || args.enabled === 1;
    if (!on) {
        unwatch(ctx, c, r.occupant_id);
        tell(ctx, c);
        return '';
    }
    if (c.watching?.has(r.occupant_id)) return '';
    (c.watching ??= new Set()).add(r.occupant_id);
    // The subscription comes up a moment later, as the SFU's track does.
    ctx.later(() => {
        if (!c.watching?.has(r.occupant_id)) return;
        ctx.emit('groupcall', 'StreamWatch', { acc: ctx.acc, jid: c.jid, kind: 'muxvoice', nick: r.nick, occupant_id: r.occupant_id, watching: true, stream: 'mock-remote-grid-2' });
        tell(ctx, c);
    }, 20);
    return '';
});

/** Not a backend method: someone starts or stops sharing their screen (<ScreenShare>; a watched one stops being watched). */
mockHandler('mock.voiceShare', (args, ctx) => {
    const c = need(ctx, String(args.jid ?? ''));
    const r = c.rows.find((x) => x.nick === String(args.nick ?? ''));
    if (!r) throw new Error('item-not-found: not in the call');
    r.screen = args.enabled === true || args.enabled === 1;
    if (!r.screen) unwatch(ctx, c, r.occupant_id);
    ctx.emit('groupcall', 'ScreenShare', { acc: ctx.acc, jid: c.jid, kind: 'muxvoice', nick: r.nick, peer: '', sid: r.occupant_id, enabled: r.screen, self: false });
    tell(ctx, c);
    return null;
});

mockHandler('muxvoice.set_deafen', (args, ctx) => {
    const [c, mine] = inCall(ctx, String(args.jid ?? ''));
    const on = args.enabled === true || args.enabled === 1;
    // Deafened is muted too, and back as it was.
    if (on && !mine.self_deaf) (mine.muted_before_deaf = mine.self_mute), (mine.self_mute = true);
    if (!on && mine.self_deaf) (mine.self_mute = mine.muted_before_deaf ?? true), delete mine.muted_before_deaf;
    mine.self_deaf = on;
    tell(ctx, c);
    return '';
});

/** A participant muted for us alone (`muxvoice set_listen`): nothing is told, our call goes on. */
mockHandler('muxvoice.set_listen', (args, ctx) => {
    const [c] = inCall(ctx, String(args.jid ?? ''));
    const id = String(args.occupant_id ?? '');
    if (!c.rows.some((x) => x.occupant_id === id && x.occupant_id !== SELF)) throw new Error(`set_listen: no participant ${id} in ${c.jid}`);
    // Kept, and listed in the call's State (GroupcallState.listen_off); nobody else is told.
    const off = (c.listenOff ??= new Set());
    if (args.enabled === true || args.enabled === 1) off.delete(id);
    else off.add(id);
    tell(ctx, c);
    return '';
});

mockHandler('muxvoice.set_hand', (args, ctx) => {
    const [c, mine] = inCall(ctx, String(args.jid ?? ''));
    if (!c.stage) throw new Error('not-allowed: not a stage');
    mine.hand = args.raised === true || args.raised === 1;
    mine.hand_since = mine.hand ? Date.now() * 1000 : 0;
    tell(ctx, c);
    return '';
});

mockHandler('muxvoice.moderate', (args, ctx) => {
    const c = need(ctx, String(args.jid ?? ''));
    const at = mockVoiceChannel(ctx, c.jid)!;
    if (!at.owner) throw new Error('forbidden: you may not do that here');
    const id = String(args.occupant_id ?? '');
    if (id === SELF) throw new Error('not-allowed: not on yourself');
    const r = c.rows.find((x) => x.occupant_id === id);
    if (!r) throw new Error('item-not-found: not in the call');
    const value = args.value !== false && args.value !== 0;
    switch (String(args.action ?? '')) {
        case 'server_mute':
            if (args.media === 'camera') (r.server_mute_camera = value), value && (r.camera = false);
            else if (args.media === 'screen') {
                r.server_mute_screen = value;
                if (value) {
                    r.screen = false;
                    unwatch(ctx, c, r.occupant_id);
                }
            } else (r.server_mute = value), (r.server_mute_by = value ? SELF : '');
            break;
        case 'server_deaf':
            r.server_deaf = value;
            r.server_deaf_by = value ? SELF : '';
            break;
        case 'disconnect':
            unwatch(ctx, c, r.occupant_id);
            c.rows = c.rows.filter((x) => x !== r);
            break;
        case 'move': {
            const to = channelAt(ctx, String(args.to ?? ''));
            if (!to || to === c) throw new Error('bad-request: not another voice channel of the room');
            unwatch(ctx, c, r.occupant_id);
            c.rows = c.rows.filter((x) => x !== r);
            to.rows.push({ ...r, hand: false, speaker: !to.stage });
            tell(ctx, to);
            break;
        }
        case 'speaker':
            if (!c.stage) throw new Error('bad-request: not a stage');
            r.speaker = value;
            r.hand = false;
            break;
        default:
            throw new Error('bad-request');
    }
    tell(ctx, c);
    return '';
});

/** Not a backend method: a moderator moves us (<Moved>, then libtacky's join of `to`). */
mockHandler('mock.voiceMoved', (args, ctx) => {
    const from = need(ctx, String(args.jid ?? ''));
    const to = channelAt(ctx, String(args.to ?? ''));
    ctx.emit('muxvoice', 'Moved', { acc: ctx.acc, jid: from.jid, to: to?.jid ?? '', by: 'occ-pavel' });
    const mine = from.joined ? from.rows.find((r) => r.occupant_id === SELF) : undefined;
    if (from.joined) leave(ctx, from, 'moved');
    if (to) join(ctx, to, mine ? { self_mute: mine.self_mute, self_deaf: mine.self_deaf, muted_before_deaf: mine.muted_before_deaf, camera: mine.camera } : {});
    return null;
});

/*
 * Out of the room, out of its call at once, as libtacky's route does:
 * our leave or the room's destruction leaves a voice
 * call of ours there (<State> ended, <Left>) before the room's own answer.
 */
function leaveRoomVoice(ctx: MockContext, room: string): void {
    for (const c of voices(ctx).values()) if (c.joined && mockVoiceChannel(ctx, c.jid)?.room === low(room)) leave(ctx, c, 'left-room');
}

for (const method of ['mux.leave', 'mux.destroy']) {
    const before = findMockHandler(method);
    mockHandler(method, (args, ctx) => {
        const answer = before?.(args, ctx);
        leaveRoomVoice(ctx, String(args.room ?? ''));
        return answer;
    });
}

/*
 * A one-to-one call answered or placed leaves the account's voice call
 * first, as libtacky's `calls accept` and `calls start` do since 60276409
 * (the native Answer of Android's notification, Telecom or a headset goes
 * straight to the backend, past the page's question).
 */
for (const method of ['calls.accept', 'calls.start']) {
    mockHandler(`${method}:before`, (_args, ctx) => {
        for (const c of voices(ctx).values()) if (c.joined) leave(ctx, c, 'call');
    });
}
