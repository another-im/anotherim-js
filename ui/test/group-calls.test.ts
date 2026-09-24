import { describe, expect, it } from 'vitest';
import type { JsonValue } from '../src/protocol/frames.js';
import { Store } from '../src/state/store.js';
import { Calls, type GroupMediaEvent } from '../src/state/calls.js';
import { TackyApi } from '../src/protocol/api.js';
import {
    GroupCalls,
    groupCallable,
    groupCalls,
    readTrack,
    ringsForVoice,
    tileLayout,
    voiceAlertText,
    voiceOf,
    voiceRowText,
} from '../src/state/group-calls.js';
import { fakeBackend, flush } from './fake-transport.js';

/*
 * The group-call state (GROUPCALLS.md §2.3) against the fake transport: the
 * `groupcall` events become entries, `list` and `participants` reconcile
 * them, the verbs send the module's frames, and the four rules of §2.4/§3.1
 * hold at their boundaries. No media: the fake backend here is frames only.
 */

const ACC = 'ann@example.test';
const ROOM = 'team@channels.example.test';

/** A store on the fake transport; `open` answers `storage status` so the store opens and its hooks run. */
async function setup(open = false) {
    const { transport, backend } = await fakeBackend();
    const store = new Store(backend);
    void store.begin();
    if (open) {
        transport.answer('storage', 'status', 'plaintext');
        await flush();
    }
    transport.sent = [];
    const gc = groupCalls(store);
    const failed: string[] = [];
    const available: string[] = [];
    const settled: string[] = [];
    gc.onFailed = (_acc, jid, text) => failed.push(`${jid}: ${text}`);
    gc.onAvailable = (c) => available.push(`${c.jid} ${c.participants}`);
    gc.onSettled = (_acc, jid) => settled.push(jid);
    return { transport, store, gc, failed, available, settled };
}

describe('the rules', () => {
    it('groupCallable: a non-anonymous channel, a room known to be non-anonymous, nothing else', () => {
        expect(groupCallable('muc3', 'none', false)).toBe(true);
        expect(groupCallable('muc3', 'semi', true)).toBe(false);
        expect(groupCallable('muc3', undefined, true)).toBe(false);
        expect(groupCallable('muc', 'none', true)).toBe(true);
        expect(groupCallable('muc', 'none', false)).toBe(false);
        expect(groupCallable('chat', 'none', true)).toBe(false);
        expect(groupCallable(undefined, 'none', true)).toBe(false);
    });

    it('ringsForVoice: a text channel of at most five known members rings; larger, unknown or voice does not', () => {
        expect(ringsForVoice('text', 1)).toBe(true);
        expect(ringsForVoice('text', 5)).toBe(true);
        expect(ringsForVoice('text', 6)).toBe(false);
        expect(ringsForVoice('text', 0)).toBe(false);
        expect(ringsForVoice(undefined, 3)).toBe(true);
        expect(ringsForVoice('voice', 2)).toBe(false);
        expect(ringsForVoice('voice', 0)).toBe(false);
    });

    it('tileLayout: large to two, grid to four, list from five', () => {
        expect([1, 2, 3, 4, 5, 6].map(tileLayout)).toEqual(['large', 'large', 'grid', 'grid', 'list', 'list']);
    });

    it('voiceRowText: the count, or the kind of a quiet voice channel, or nothing', () => {
        expect(voiceRowText(0, 'text')).toBe('');
        expect(voiceRowText(0, 'voice')).toBe('Voice channel');
        expect(voiceRowText(1, 'text')).toBe('1 in voice');
        expect(voiceRowText(3, 'voice')).toBe('3 in voice');
        expect(voiceRowText(0)).toBe('');
        expect(voiceAlertText('Team', 2)).toEqual({ title: 'Voice in Team', body: '2 in voice' });
    });

    it('reads the chat-list voice fields defensively', () => {
        expect(voiceOf({ voice: 'voice', voice_count: 2 })).toEqual({ kind: 'voice', count: 2 });
        expect(voiceOf({})).toEqual({ kind: 'text', count: 0 });
        expect(voiceOf(null)).toEqual({ kind: 'text', count: 0 });
        expect(voiceOf({ voice: 'text', voice_count: '3' as unknown as number })).toEqual({ kind: 'text', count: 3 });
    });

    it('reads the stream from <VideoTrack> as a map, or inline when it is absent', () => {
        expect(readTrack({ stream: { name: '/frames/a.sock', id: 'v1', mid: '1', direction: 'recvonly' } })).toEqual({
            name: '/frames/a.sock',
            id: 'v1',
            mid: '1',
            direction: 'recvonly',
        });
        expect(readTrack({ name: '/frames/b.sock', id: 'v2' })).toEqual({ name: '/frames/b.sock', id: 'v2' });
        expect(readTrack({})).toEqual({});
    });
});

describe('the events', () => {
    it('<Session available> makes an entry and raises it; joining and active move it, ended clears it', async () => {
        const { transport, gc, available, settled } = await setup();
        transport.event('groupcall', 'Session', { acc: ACC, jid: ROOM, state: 'available', participants: 2, by: 'pavel@example.test/desk' });
        expect(gc.get(ACC, ROOM)).toMatchObject({ acc: ACC, jid: ROOM, state: 'available', participants: 2, by: 'pavel@example.test/desk' });
        expect(available).toEqual([`${ROOM} 2`]);
        // The count moving is not a second ring.
        transport.event('groupcall', 'Session', { acc: ACC, jid: ROOM, state: 'available', participants: 3, by: '' });
        expect(available).toHaveLength(1);
        expect(gc.get(ACC, ROOM)?.by).toBe('pavel@example.test/desk');
        transport.event('groupcall', 'Session', { acc: ACC, jid: ROOM, state: 'joining', participants: 4, by: ACC });
        expect(gc.get(ACC, ROOM)?.state).toBe('joining');
        expect(settled).toEqual([ROOM]);
        transport.event('groupcall', 'Session', { acc: ACC, jid: ROOM, state: 'active', participants: 4, by: ACC });
        expect(gc.get(ACC, ROOM)).toMatchObject({ state: 'active', participants: 4 });
        expect(gc.get(ACC, ROOM)!.startedAt).toBeGreaterThan(0);
        expect(gc.mine(ACC).map((c) => c.jid)).toEqual([ROOM]);
        transport.event('groupcall', 'Session', { acc: ACC, jid: ROOM, state: 'ended', participants: 0, by: '' });
        expect(gc.get(ACC, ROOM)).toBeUndefined();
        expect(settled).toEqual([ROOM, ROOM, ROOM]);
        // The chat's `?join` is the same room.
        transport.event('groupcall', 'Session', { acc: ACC, jid: ROOM, state: 'available', participants: 1, by: '' });
        expect(gc.get(ACC, `${ROOM}?join`)?.participants).toBe(1);
    });

    it('<Participants> is the list; <Security>, <VideoTrack>, <VideoEnded> and <VideoCapped> patch it', async () => {
        const { transport, gc } = await setup();
        transport.event('groupcall', 'Session', { acc: ACC, jid: ROOM, state: 'active', participants: 3, by: ACC });
        transport.event('groupcall', 'Participants', {
            acc: ACC,
            jid: ROOM,
            participants: [
                { jid: 'pavel@example.test/desk', nick: 'pavel', id: 'p1', state: 'connecting', security: 'none', video: 0 },
                { jid: 'mira@example.test/phone', nick: 'mira', id: 'p2', state: 'active', security: 'dtls', video: 1 },
            ],
        });
        const list = () => gc.get(ACC, ROOM)!.list;
        expect(list().map((p) => [p.nick, p.state, p.security, p.video])).toEqual([
            ['pavel', 'connecting', 'none', false],
            ['mira', 'active', 'dtls', true],
        ]);
        transport.event('groupcall', 'Security', { acc: ACC, jid: ROOM, participant: 'pavel@example.test/desk', level: 'omemo' });
        expect(list()[0]!.security).toBe('omemo');
        // The 1:1 <VideoTrack>'s stream shape...
        transport.event('groupcall', 'VideoTrack', {
            acc: ACC,
            jid: ROOM,
            participant: 'pavel@example.test/desk',
            stream: { name: '/frames/p.sock', id: 'pv' },
        });
        expect(list()[0]).toMatchObject({ video: true, track: { name: '/frames/p.sock', id: 'pv' }, stream: null });
        // ...and the inline one, for a participant the list does not name yet: a row of their own.
        transport.event('groupcall', 'VideoTrack', { acc: ACC, jid: ROOM, participant: 'late@example.test/x', name: '/frames/l.sock', id: 'lv' });
        expect(list()[2]).toMatchObject({ jid: 'late@example.test/x', video: true, track: { name: '/frames/l.sock', id: 'lv' } });
        // A fresh list keeps the track a participant still listed has.
        transport.event('groupcall', 'Participants', {
            acc: ACC,
            jid: ROOM,
            participants: [{ jid: 'pavel@example.test/desk', nick: 'pavel', id: 'p1', state: 'active', security: 'omemo', video: 1 }],
        });
        expect(list()).toHaveLength(1);
        expect(list()[0]!.track).toEqual({ name: '/frames/p.sock', id: 'pv' });
        transport.event('groupcall', 'VideoEnded', { acc: ACC, jid: ROOM, participant: 'pavel@example.test/desk' });
        expect(list()[0]).toMatchObject({ video: false, track: null, stream: null });
        gc.setVideo(ACC, ROOM, true);
        expect(gc.get(ACC, ROOM)!.video).toBe(true);
        transport.event('groupcall', 'VideoCapped', { acc: ACC, jid: ROOM });
        expect(gc.get(ACC, ROOM)).toMatchObject({ video: false, capped: 'participants' });
        transport.event('groupcall', 'Warning', { acc: ACC, jid: ROOM, participant: 'pavel@example.test/desk', reason: 'candidate rejected' });
        expect(list()[0]!.warning).toBe('candidate rejected');
    });

    it('<VideoPreview> marks our camera on for the session; <VideoCapped> says why it is off, by reason', async () => {
        const { transport, gc } = await setup();
        transport.event('groupcall', 'Session', { acc: ACC, jid: ROOM, state: 'active', participants: 2, by: ACC });
        expect(gc.get(ACC, ROOM)).toMatchObject({ preview: false, video: false, capped: '' });
        transport.event('groupcall', 'VideoPreview', { acc: ACC, jid: ROOM, direction: 'preview', name: '/frames/self.sock', id: 'self' });
        expect(gc.get(ACC, ROOM)).toMatchObject({ preview: true, video: true });
        transport.event('groupcall', 'VideoCapped', { acc: ACC, jid: ROOM, reason: 'participants' });
        expect(gc.get(ACC, ROOM)).toMatchObject({ preview: false, video: false, capped: 'participants' });
        // Asking for the camera again clears the participant cap locally; the module answers with its own word.
        gc.setVideo(ACC, ROOM, true);
        expect(gc.get(ACC, ROOM)).toMatchObject({ video: true, capped: '' });
        transport.event('groupcall', 'VideoCapped', { acc: ACC, jid: ROOM, reason: 'backend' });
        expect(gc.get(ACC, ROOM)).toMatchObject({ video: false, capped: 'backend' });
        // A backend that sends no video stays capped whatever this side asks.
        gc.setVideo(ACC, ROOM, true);
        expect(gc.get(ACC, ROOM)!.capped).toBe('backend');
        // Out of the session, nothing of ours is left.
        transport.event('groupcall', 'Session', { acc: ACC, jid: ROOM, state: 'available', participants: 1, by: '' });
        expect(gc.get(ACC, ROOM)).toMatchObject({ preview: false, video: false, capped: '', localStream: null });
    });

    it('<Failed> keeps the reason on the entry and raises it; a joining that failed is over', async () => {
        const { transport, gc, failed } = await setup();
        transport.event('groupcall', 'Session', { acc: ACC, jid: ROOM, state: 'joining', participants: 1, by: ACC });
        transport.event('groupcall', 'Failed', { acc: ACC, jid: ROOM, reason: 'anonymous-room' });
        expect(gc.get(ACC, ROOM)).toMatchObject({ state: 'none', error: 'anonymous-room' });
        expect(gc.mine(ACC)).toEqual([]);
        expect(failed).toEqual([`${ROOM}: anonymous-room`]);
        // Someone else's session that fails for us keeps the session.
        transport.event('groupcall', 'Session', { acc: ACC, jid: ROOM, state: 'available', participants: 2, by: '' });
        transport.event('groupcall', 'Failed', { acc: ACC, jid: ROOM, reason: 'full' });
        expect(gc.get(ACC, ROOM)).toMatchObject({ state: 'available', participants: 2, error: 'full' });
    });

    it('ignores events for another account, and an unknown name', async () => {
        const { transport, gc } = await setup();
        transport.event('groupcall', 'Session', { acc: 'other@example.test', jid: ROOM, state: 'available', participants: 2, by: '' });
        expect(gc.get(ACC, ROOM)).toBeUndefined();
        expect(gc.get('other@example.test', ROOM)?.state).toBe('available');
        transport.event('groupcall', 'Whatever', { acc: ACC, jid: ROOM });
        expect(gc.get(ACC, ROOM)).toBeUndefined();
    });
});

describe('the verbs', () => {
    it('join is a request with the module’s args, and resolves empty when accepted', async () => {
        const { transport, gc } = await setup();
        const p = gc.join(ACC, `${ROOM}?join`, true);
        const [args, token] = transport.calls('groupcall', 'join').at(-1)!;
        expect(args).toEqual({ acc: ACC, jid: ROOM, video: 1 });
        expect(token).toBeDefined();
        transport.answer('groupcall', 'join', '');
        await expect(p).resolves.toBe('');
        // Joining until the backend's <Session> says otherwise, with the video asked for.
        expect(gc.get(ACC, ROOM)).toMatchObject({ state: 'joining', video: true, error: '' });
        const q = gc.join(ACC, ROOM);
        expect(transport.calls('groupcall', 'join').at(-1)![0]).toEqual({ acc: ACC, jid: ROOM });
        transport.answer('groupcall', 'join', '');
        await q;
    });

    it('a refused join surfaces the backend’s words on the entry and through onFailed', async () => {
        const { transport, gc, failed } = await setup();
        const p = gc.join(ACC, ROOM);
        transport.fail('groupcall', 'join', 'anonymous-room: the room hides addresses');
        await expect(p).resolves.toBe('anonymous-room: the room hides addresses');
        expect(gc.get(ACC, ROOM)).toMatchObject({ state: 'none', error: 'anonymous-room: the room hides addresses' });
        expect(failed).toEqual([`${ROOM}: anonymous-room: the room hides addresses`]);
    });

    it('leave is a notify and clears the entry; setVideo and setMuted are notifies with value 0|1', async () => {
        const { transport, gc } = await setup();
        transport.event('groupcall', 'Session', { acc: ACC, jid: ROOM, state: 'active', participants: 2, by: ACC });
        gc.setMuted(ACC, ROOM, true);
        gc.setVideo(ACC, ROOM, true);
        gc.setVideo(ACC, `${ROOM}?join`, false);
        gc.setMuted(ACC, ROOM, false);
        expect(transport.sent.filter((f) => f[0] === 'groupcall').map((f) => [f[1], f[2], f[3]])).toEqual([
            ['setMuted', { acc: ACC, jid: ROOM, value: 1 }, undefined],
            ['setVideo', { acc: ACC, jid: ROOM, value: 1 }, undefined],
            ['setVideo', { acc: ACC, jid: ROOM, value: 0 }, undefined],
            ['setMuted', { acc: ACC, jid: ROOM, value: 0 }, undefined],
        ]);
        expect(gc.get(ACC, ROOM)).toMatchObject({ muted: false, video: false });
        gc.leave(ACC, `${ROOM}?join`);
        expect(transport.calls('groupcall', 'leave')).toEqual([[{ acc: ACC, jid: ROOM }, undefined]]);
        expect(gc.get(ACC, ROOM)).toBeUndefined();
        // Nothing is sent for a room with no session.
        gc.leave(ACC, ROOM);
        gc.setMuted(ACC, ROOM, true);
        expect(transport.calls('groupcall', 'leave')).toHaveLength(1);
        expect(transport.calls('groupcall', 'setMuted')).toHaveLength(2);
    });

    it('ignore takes the ring down without a frame, and a fresh available rings again', async () => {
        const { transport, gc, settled } = await setup();
        transport.event('groupcall', 'Session', { acc: ACC, jid: ROOM, state: 'available', participants: 2, by: '' });
        const rings = () => gc.ringing(() => 3, () => 'text').map((c) => c.jid);
        expect(rings()).toEqual([ROOM]);
        expect(gc.ringing(() => 6, () => 'text')).toEqual([]);
        expect(gc.ringing(() => 3, () => 'voice')).toEqual([]);
        gc.ignore(ACC, ROOM);
        expect(rings()).toEqual([]);
        expect(settled).toEqual([ROOM]);
        expect(transport.sent.filter((f) => f[0] === 'groupcall')).toEqual([]);
        transport.event('groupcall', 'Session', { acc: ACC, jid: ROOM, state: 'available', participants: 3, by: '' });
        expect(rings()).toEqual([]);
        transport.event('groupcall', 'Session', { acc: ACC, jid: ROOM, state: 'ended', participants: 0, by: '' });
        transport.event('groupcall', 'Session', { acc: ACC, jid: ROOM, state: 'available', participants: 1, by: '' });
        expect(rings()).toEqual([ROOM]);
    });
});

describe('the media from the engine', () => {
    /** The 1:1 engine's fakes, small: a pc that records, a stream with tracks. */
    class FakeTrack {
        enabled = true;
        stopped = false;
        constructor(readonly kind: 'audio' | 'video') {}
        stop() {
            this.stopped = true;
        }
    }
    class FakeStream {
        tracks: FakeTrack[] = [];
        getTracks() {
            return this.tracks;
        }
        getAudioTracks() {
            return this.tracks.filter((t) => t.kind === 'audio');
        }
        getVideoTracks() {
            return this.tracks.filter((t) => t.kind === 'video');
        }
        addTrack(t: FakeTrack) {
            this.tracks.push(t);
        }
    }
    class FakePc {
        log: string[] = [];
        ontrack: ((e: { track: FakeTrack }) => void) | null = null;
        onicecandidate: unknown = null;
        onconnectionstatechange: unknown = null;
        localDescription = null;
        addTrack() {
            this.log.push('addTrack');
        }
        async createOffer() {
            return { type: 'offer' as const, sdp: 'v=0' };
        }
        async setLocalDescription() {
            this.log.push('setLocalDescription');
        }
        close() {
            this.log.push('close');
        }
    }
    const settle = () => new Promise((r) => setTimeout(r, 0));

    it('a pair’s <MediaOpen> with room and participant files its streams under the tile, and mute is its tracks', async () => {
        const { transport, store } = await setup();
        const pcs: FakePc[] = [];
        let local: FakeStream;
        const events: GroupMediaEvent[] = [];
        const eng = new Calls(new TackyApi(store.backend), () => undefined, {
            peerConnection: () => {
                const pc = new FakePc();
                pcs.push(pc);
                return pc as unknown as RTCPeerConnection;
            },
            userMedia: async (c) => {
                local = new FakeStream();
                local.addTrack(new FakeTrack('audio'));
                if (c.video) local.addTrack(new FakeTrack('video'));
                return local as unknown as MediaStream;
            },
        });
        const OrigStream = globalThis.MediaStream;
        (globalThis as { MediaStream: unknown }).MediaStream = FakeStream;
        try {
            // A controller over this engine: its constructor takes the engine's hook.
            const gc = new GroupCalls(store, eng);
            const wired = eng.onGroupMedia;
            eng.onGroupMedia = (e) => {
                events.push(e);
                wired(e);
            };
            transport.event('groupcall', 'Session', { acc: ACC, jid: ROOM, state: 'joining', participants: 2, by: ACC });
            const peer = 'pavel@example.test/desk';
            // The pair's sid is no card of the 1:1 engine's; the room and participant say whose it is.
            eng.handle('MediaOpen', { acc: ACC, sid: 'pair-1', role: 'offer', video: true, ice_servers: [], room: ROOM, participant: peer });
            await settle();
            expect(pcs).toHaveLength(1);
            expect(pcs[0]!.log).toEqual(['addTrack', 'addTrack', 'setLocalDescription']);
            expect(transport.calls('calls', 'localDescription').at(-1)![0]).toMatchObject({ acc: ACC, sid: 'pair-1', type: 'offer' });
            // Our camera reached the room's own tile...
            expect(events.map((e) => [e.kind, e.participant])).toEqual([['local', '']]);
            expect(gc.get(ACC, ROOM)!.localStream).toBe(local! as unknown as MediaStream);
            // ...and their track reaches their tile, as a stream with video.
            pcs[0]!.ontrack!({ track: new FakeTrack('video') });
            const p = gc.get(ACC, ROOM)!.list.find((x) => x.jid === peer)!;
            expect(p.video).toBe(true);
            expect((p.stream as unknown as FakeStream).getVideoTracks()).toHaveLength(1);
            // Mute and camera are the pair's tracks, beside the module's notifies.
            gc.setMuted(ACC, ROOM, true);
            expect(local!.getAudioTracks()[0]!.enabled).toBe(false);
            expect(local!.getVideoTracks()[0]!.enabled).toBe(false);
            gc.setVideo(ACC, ROOM, true);
            expect(local!.getVideoTracks()[0]!.enabled).toBe(true);
            expect(transport.calls('groupcall', 'setMuted').at(-1)![0]).toEqual({ acc: ACC, jid: ROOM, value: 1 });
            // A pair opened later starts with the room's mute.
            eng.handle('MediaOpen', { acc: ACC, sid: 'pair-2', role: 'answer', video: false, ice_servers: [], room: ROOM, participant: 'mira@example.test/p' });
            await settle();
            expect(local!.getAudioTracks()[0]!.enabled).toBe(false);
            // The pair closing takes their stream down and leaves the tile.
            eng.handle('MediaClose', { acc: ACC, sid: 'pair-1', room: ROOM, participant: peer });
            expect(pcs[0]!.log.at(-1)).toBe('close');
            expect(gc.get(ACC, ROOM)!.list.find((x) => x.jid === peer)!.stream).toBeNull();
            expect(events.at(-1)).toMatchObject({ kind: 'closed', participant: peer });
            // A 1:1 call's <MediaOpen> names no room and reaches no group hook.
            eng.handle('Outgoing', { acc: ACC, sid: 'tk-1', to: 'p@x' });
            eng.handle('MediaOpen', { acc: ACC, sid: 'tk-1', role: 'offer', video: false, ice_servers: [] });
            await settle();
            expect(events.filter((e) => e.kind === 'local')).toHaveLength(1);
        } finally {
            (globalThis as { MediaStream: unknown }).MediaStream = OrigStream;
        }
    });
});

describe('reconciling', () => {
    it('reads groupcall list, then participants for the sessions we are in, and drops what the list no longer names', async () => {
        const { transport, gc } = await setup();
        transport.event('groupcall', 'Session', { acc: ACC, jid: 'gone@channels.example.test', state: 'available', participants: 1, by: '' });
        const p = gc.reconcile(ACC);
        expect(transport.calls('groupcall', 'list').at(-1)![0]).toEqual({ acc: ACC });
        transport.answer('groupcall', 'list', [
            { jid: ROOM, state: 'active', mode: 'mesh', participants: 3, video: 1, muted: 0, started_ts: 1_700_000_000 },
            { jid: 'quiet@channels.example.test', state: 'available', mode: 'mesh', participants: 2, video: 0, muted: 0, started_ts: 0 },
        ] as JsonValue);
        await flush();
        expect(gc.get(ACC, 'gone@channels.example.test')).toBeUndefined();
        expect(gc.get(ACC, ROOM)).toMatchObject({ state: 'active', mode: 'mesh', participants: 3, video: true, muted: false, startedAt: 1_700_000_000_000 });
        expect(gc.get(ACC, 'quiet@channels.example.test')).toMatchObject({ state: 'available', participants: 2 });
        expect(transport.calls('groupcall', 'participants').map(([a]) => a)).toEqual([{ acc: ACC, jid: ROOM }]);
        transport.answer('groupcall', 'participants', [
            { jid: 'pavel@example.test/desk', nick: 'pavel', id: 'p1', state: 'active', security: 'omemo', video: 0 },
        ] as JsonValue);
        await flush();
        await p;
        expect(gc.get(ACC, ROOM)!.list.map((x) => x.nick)).toEqual(['pavel']);
    });

    it('runs on every connected, and an older backend without the module leaves the entries alone', async () => {
        const { transport, gc } = await setup(true);
        transport.event('groupcall', 'Session', { acc: ACC, jid: ROOM, state: 'available', participants: 2, by: '' });
        transport.event('conn', 'State', { acc: ACC, state: 'connected' });
        expect(transport.calls('groupcall', 'list')).toHaveLength(1);
        transport.fail('groupcall', 'list', 'unknown method groupcall.list');
        await flush();
        expect(gc.get(ACC, ROOM)?.state).toBe('available');
    });

    it('is one controller per store', async () => {
        const { store, gc } = await setup();
        expect(groupCalls(store)).toBe(gc);
        expect(gc).toBeInstanceOf(GroupCalls);
    });
});
