import type { Args, JsonValue } from '../frames.js';
import type { ChatEntry } from '../model.js';
import { mockHandler, mockStartup, type MockContext } from './handlers.js';
import { VOICE_CHANNEL } from './muc3.js';

/*
 * A fake `groupcall` module (GROUPCALLS.md §2.3) for the dev server and the
 * view tests. It is a fake and does no media: it scripts the events the real
 * module emits, in the real vocabulary and order, over one made-up room.
 *
 * The room is the mock's voice channel (`lounge@channels.another.im`,
 * mock/muc3.ts), where two people are already in voice when the account
 * connects, so the row reads "2 in voice" and the panel offers Join. Joining
 * runs `<Session joining>`, the `<Participants>` list with both peers
 * connecting, `<Security>` for each as they come up, `<Session active>`,
 * `<VideoPreview>` when video was asked for, and one `<VideoTrack>` from
 * pavel a moment later, in the 1:1 `<VideoTrack>`'s stream shape (`name`,
 * `id`) with the inline `sid`, `mid`, `direction`. mira sends a `<Warning>`
 * once. Leaving puts the room back to `available`
 * with the two of them still in. Any other non-anonymous channel joined
 * starts a session with nobody else in it; a semi-anonymous one is refused
 * with `anonymous-room`, as the module refuses it.
 *
 * `voice_count` on the room's chat-list entry follows the session, re-emitted
 * as `chatlist <Item>` the way chatlist.tcl re-emits the tail.
 */

interface FakePeer {
    jid: string;
    nick: string;
    id: string;
    state: 'connecting' | 'active' | 'failed';
    security: 'dtls' | 'omemo' | 'none';
    video: boolean;
}

interface FakeSession {
    jid: string;
    /** `available` (others in, not us), `joining`, `active`. */
    state: 'available' | 'joining' | 'active';
    peers: FakePeer[];
    video: boolean;
    muted: boolean;
    startedTs: number;
}

const PEERS: FakePeer[] = [
    { jid: 'pavel@another.im/desk', nick: 'pavel', id: 'p9d8e7f6', state: 'connecting', security: 'none', video: false },
    { jid: 'mira@example.org/phone', nick: 'mira', id: 'p3c4d5e6', state: 'connecting', security: 'none', video: false },
];

const bare = (jid: string) => jid.replace(/\?join$/, '');

function sessionsOf(ctx: MockContext): Record<string, FakeSession> {
    let all = ctx.state.get('groupcall') as Record<string, FakeSession> | undefined;
    if (!all) {
        all = {};
        ctx.state.set('groupcall', all);
    }
    return all;
}

/** Everyone in the session, ourselves included while we are in. */
function count(s: FakeSession): number {
    return s.peers.length + (s.state === 'available' ? 0 : 1);
}

function emitSession(ctx: MockContext, s: FakeSession, state: string, by = ''): void {
    ctx.emit('groupcall', 'Session', { acc: ctx.acc, jid: s.jid, state, participants: count(s), by });
    const chat = ctx.chats.find((c) => bare(c.jid) === s.jid);
    if (chat) {
        chat.voice_count = state === 'ended' || state === 'none' ? 0 : count(s);
        ctx.emit('chatlist', 'Item', { acc: ctx.acc, item: chat as unknown as JsonValue });
    }
}

function emitParticipants(ctx: MockContext, s: FakeSession): void {
    ctx.emit('groupcall', 'Participants', { acc: ctx.acc, jid: s.jid, participants: s.peers as unknown as JsonValue });
}

/** The anonymity of a channel as mock/muc3.ts holds it; a room it does not know is treated as a non-anonymous room. */
function anonymityOf(ctx: MockContext, jid: string): string {
    const channels = ctx.state.get('muc3') as Record<string, { anonymity?: string }> | undefined;
    return channels?.[jid]?.anonymity ?? 'none';
}

/**
 * The lounge's chat-list row (GROUPCALLS.md §2.4: kind muc3, `voice`
 * `voice`), added once the account connects rather than in fixtures.ts, so
 * the fixture list the tests count stays as it was; then someone is already
 * in voice there.
 */
mockStartup((ctx) => {
    const all = sessionsOf(ctx);
    if (all[VOICE_CHANNEL]) return;
    if (!ctx.chats.some((c) => bare(c.jid) === VOICE_CHANNEL)) {
        const chat: ChatEntry = {
            jid: VOICE_CHANNEL,
            name: 'Lounge',
            source: 'bookmarks',
            kind: 'muc3',
            room_state: 'joined',
            groupchat: true,
            autojoin: true,
            last_activity: Date.now() * 1000 - 30 * 3_600_000_000,
            unread: 0,
            unread_mentions: 0,
            approved: true,
            groups: [],
            pinned: 0,
            voice: 'voice',
            voice_count: 0,
        };
        ctx.chats.push(chat);
        ctx.emit('chatlist', 'Item', { acc: ctx.acc, item: chat as unknown as JsonValue });
    }
    const s: FakeSession = {
        jid: VOICE_CHANNEL,
        state: 'available',
        peers: structuredClone(PEERS).map((p) => ({ ...p, state: 'active' as const, security: 'dtls' as const })),
        video: false,
        muted: false,
        startedTs: Math.floor(Date.now() / 1000) - 240,
    };
    all[VOICE_CHANNEL] = s;
    emitSession(ctx, s, 'available', PEERS[0]!.jid);
});

mockHandler('groupcall.join', (args: Args, ctx: MockContext) => {
    const jid = bare(ctx.jid);
    if (!jid) throw new Error('bad-request: no room');
    if (anonymityOf(ctx, jid) === 'semi') {
        ctx.later(() => ctx.emit('groupcall', 'Failed', { acc: ctx.acc, jid, reason: 'anonymous-room' }), 10);
        throw new Error('anonymous-room: a semi-anonymous room hides the addresses a group call needs');
    }
    const all = sessionsOf(ctx);
    const video = args.video === 1 || args.video === '1' || args.video === true;
    let s = all[jid];
    if (s && s.state !== 'available') throw new Error('conflict: already in this room’s voice session');
    if (!s) {
        s = { jid, state: 'joining', peers: [], video, muted: false, startedTs: 0 };
        all[jid] = s;
    } else {
        s.state = 'joining';
        s.video = video;
        s.muted = false;
        for (const p of s.peers) {
            p.state = 'connecting';
            p.security = 'none';
            p.video = false;
        }
    }
    const fresh = s;
    emitSession(ctx, fresh, 'joining', ctx.acc);
    emitParticipants(ctx, fresh);
    // One pair at a time, as the mesh comes up: security, then active.
    fresh.peers.forEach((p, i) => {
        ctx.later(() => {
            if (all[jid] !== fresh || fresh.state === 'available') return;
            p.security = i === 0 ? 'omemo' : 'dtls';
            ctx.emit('groupcall', 'Security', { acc: ctx.acc, jid, participant: p.jid, level: p.security });
            p.state = 'active';
            emitParticipants(ctx, fresh);
        }, 300 + i * 250);
    });
    ctx.later(
        () => {
            if (all[jid] !== fresh || fresh.state !== 'joining') return;
            fresh.state = 'active';
            fresh.startedTs = Math.floor(Date.now() / 1000);
            emitSession(ctx, fresh, 'active', ctx.acc);
            // The own camera, once per session, as groupcall.tcl announces it.
            if (fresh.video) {
                ctx.emit('groupcall', 'VideoPreview', {
                    acc: ctx.acc,
                    jid,
                    direction: 'preview',
                    stream: { name: '/frames/mock-preview.sock', id: 'mock-preview' },
                    name: '/frames/mock-preview.sock',
                    id: 'mock-preview',
                });
            }
            const mira = fresh.peers[1];
            if (mira) ctx.emit('groupcall', 'Warning', { acc: ctx.acc, jid, participant: mira.jid, reason: 'candidate rejected; trying the others' });
        },
        400 + fresh.peers.length * 250,
    );
    // pavel turns his camera on, in the 1:1 <VideoTrack>'s stream shape.
    const pavel = fresh.peers[0];
    if (pavel) {
        ctx.later(() => {
            if (all[jid] !== fresh || fresh.state !== 'active') return;
            pavel.video = true;
            ctx.emit('groupcall', 'VideoTrack', {
                acc: ctx.acc,
                jid,
                participant: pavel.jid,
                stream: { name: '/frames/mock-pavel.sock', id: 'mock-pavel-video' },
                sid: 'mock-pair-pavel',
                mid: 'video',
                direction: 'incoming',
                name: '/frames/mock-pavel.sock',
                id: 'mock-pavel-video',
            });
        }, 2500);
    }
    return '';
});

mockHandler('groupcall.leave', (_args: Args, ctx: MockContext) => {
    const jid = bare(ctx.jid);
    const all = sessionsOf(ctx);
    const s = all[jid];
    if (!s || s.state === 'available') return;
    if (s.peers.length) {
        s.state = 'available';
        s.video = false;
        for (const p of s.peers) p.video = false;
        ctx.later(() => emitSession(ctx, s, 'available', s.peers[0]!.jid), 50);
    } else {
        delete all[jid];
        ctx.later(() => emitSession(ctx, s, 'ended', ctx.acc), 50);
    }
});

mockHandler('groupcall.setVideo', (args: Args, ctx: MockContext) => {
    const s = sessionsOf(ctx)[bare(ctx.jid)];
    if (!s || s.state === 'available') throw new Error('item-not-found: not in a voice session here');
    const on = args.value === 1 || args.value === '1' || args.value === true;
    // The cap of GROUPCALLS.md §2.1: video is offered while at most four are in.
    if (on && count(s) > 4) {
        s.video = false;
        ctx.later(() => ctx.emit('groupcall', 'VideoCapped', { acc: ctx.acc, jid: s.jid, reason: 'participants' }), 20);
        return;
    }
    s.video = on;
});

mockHandler('groupcall.setMuted', (args: Args, ctx: MockContext) => {
    const s = sessionsOf(ctx)[bare(ctx.jid)];
    if (!s || s.state === 'available') throw new Error('item-not-found: not in a voice session here');
    s.muted = args.value === 1 || args.value === '1' || args.value === true;
});

mockHandler('groupcall.list', (_args: Args, ctx: MockContext) =>
    Object.values(sessionsOf(ctx)).map((s) => ({
        jid: s.jid,
        state: s.state,
        mode: 'mesh',
        participants: count(s),
        video: s.video ? 1 : 0,
        muted: s.muted ? 1 : 0,
        started_ts: s.startedTs,
    })) as unknown as JsonValue,
);

mockHandler('groupcall.participants', (_args: Args, ctx: MockContext) => {
    const s = sessionsOf(ctx)[bare(ctx.jid)];
    if (!s) throw new Error('item-not-found: no voice session in this room');
    return s.peers.map((p) => ({ jid: p.jid, nick: p.nick, id: p.id, state: p.state, security: p.security, video: p.video ? 1 : 0 })) as unknown as JsonValue;
});

/*
 * Not a backend method: someone else starting voice in a room, on demand,
 * from the console or a test -- the ring and the banner without waiting.
 *
 *     anotherim.backend.notify('mock', 'voiceStarted', { jid: 'team@channels.another.im' })
 */
mockHandler('mock.voiceStarted', (args: Args, ctx: MockContext) => {
    const jid = bare(String(args.jid ?? VOICE_CHANNEL));
    const all = sessionsOf(ctx);
    if (all[jid]) return all[jid]!.state;
    const s: FakeSession = {
        jid,
        state: 'available',
        peers: [{ ...PEERS[0]!, state: 'active', security: 'dtls' }],
        video: false,
        muted: false,
        startedTs: Math.floor(Date.now() / 1000),
    };
    all[jid] = s;
    emitSession(ctx, s, 'available', PEERS[0]!.jid);
    return 'available';
});
