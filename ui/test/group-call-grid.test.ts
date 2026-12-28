// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import type { JsonValue, OutboundFrame } from '../src/protocol/frames.js';
import type { MediaEngine } from '../src/protocol/model.js';
import type { TackyApi } from '../src/protocol/api.js';
import { Store } from '../src/state/store.js';
import { Calls } from '../src/state/calls.js';
import { GroupCallGrid, gridKey, gridLayout, groupCallGrid, screenTileId, participantsOf } from '../src/state/group-call-grid.js';
import { useFrameSource } from '../src/protocol/video-frames.js';
import { shownNick, type AimGroupCallView } from '../src/views/group-call-view.js';
import { AimCallTile } from '../src/views/call-tile.js';
import '../src/views/calls.js';
import { FakeTransport, flush } from './fake-transport.js';
import { waitUntil } from './timing.js';

/*
 * The group call's grid (state/group-call-grid.ts, views/group-call-view.ts,
 * views/call-tile.ts): Muji and MatrixRTC calls from `groupcall <State>`,
 * the layout for 1..N tiles and narrow screens, the buttons' requests, and
 * tiles that keep their picture's element through every render.
 */

const ACC = 'ann@example.test';
const ROOM = 'team@conference.example.test';

class BootTransport extends FakeTransport {
    /** What `groupcall list` answers: the calls libtacky holds. */
    calls_: JsonValue = [{ jid: ROOM, chat: ROOM, count: 3, hosted: false, mode: 'mesh', video: true }];
    /** What `calls status` answers. */
    status_: JsonValue = '';
    /** Requests refused, by `module.method`, with libtacky's words. */
    refuse = new Map<string, string | [string, Record<string, JsonValue>]>();
    constructor(private readonly engine: MediaEngine) {
        super();
    }
    override send(frame: OutboundFrame) {
        super.send(frame);
        const [module, method, , token] = frame as [string, string, Record<string, JsonValue>, number | undefined];
        if (token === undefined) return;
        const answers: Record<string, JsonValue> = {
            'storage.status': 'plaintext',
            'audio.engine': this.engine,
            'account.list': [ACC],
            'audio.enumerate_devices': { capture: [], playback: [] },
            'video.enumerate_cameras': [
                { id: '/dev/video0', name: 'Front', facing: 1 },
                { id: '/dev/video1', name: 'Back', facing: 2 },
            ],
            'audio.get_volume': 0.8,
            'chatlist.get': [{ jid: 'pavel@example.test', name: 'Pavel', source: 'roster', last_activity: 1 }],
            'groupcall.list': this.calls_,
            'calls.status': this.status_,
        };
        const key = `${module}.${method}`;
        const refuse = this.refuse.get(key);
        if (refuse) {
            queueMicrotask(() => this.deliver(typeof refuse === 'string' ? ['error', token, refuse] : ['error', token, ...refuse]));
            return;
        }
        const value = key in answers ? answers[key]! : key.endsWith('.list') || key.endsWith('.get') ? [] : '';
        queueMicrotask(() => this.deliver(['result', token, value]));
    }
}

async function booted(engine: MediaEngine = 'native') {
    const transport = new BootTransport(engine);
    const backend = new Backend(transport, { timeoutMs: 1000 });
    const store = new Store(backend);
    await backend.start();
    await store.begin();
    return { transport, store };
}

function state(extra: Record<string, JsonValue> = {}): Record<string, JsonValue> {
    return {
        acc: ACC,
        jid: ROOM,
        chat: ROOM,
        phase: 'live',
        count: 3,
        hosted: false,
        video: true,
        camera: true,
        since: 1_700_000_000_000_000,
        reason: '',
        warning: '',
        preview: { name: 'self-frames' },
        participants: [
            { nick: 'Pavel', jid: 'pavel@example.test', joined: true, leg: 'active', video: true, stream: 'pavel-frames', encryption: 'omemo', reason: '', warning: '' },
            { nick: 'Mira', jid: '', joined: true, leg: 'connecting', video: false, stream: '', reason: '', warning: '' },
            { nick: 'Late', jid: '', joined: false, leg: 'expected', video: false, stream: '', reason: '', warning: '' },
        ],
        ...extra,
    };
}

afterEach(() => {
    document.body.replaceChildren();
    useFrameSource(async () => 'gone');
    vi.unstubAllGlobals();
});

describe('participantsOf', () => {
    it('keeps joined participants, their stream, video, shield and leg sid', () => {
        const sids = new Map([['Pavel', 'sid-p']]);
        const list = participantsOf(state().participants, sids);
        expect(list.map((p) => [p.nick, p.stream, p.video, p.encrypted, p.sid])).toEqual([
            ['Pavel', 'pavel-frames', true, true, 'sid-p'],
            ['Mira', '', false, false, ''],
        ]);
    });

    it('takes their microphone and camera muted (libtacky 1.3), off when unsaid', () => {
        const list = participantsOf([
            { nick: 'A', joined: true, video: true, stream: 's', audio_muted: true, video_muted: true },
            { nick: 'B', joined: true, video: true, stream: 't' },
        ], new Map());
        expect(list.map((p) => [p.nick, p.audioMuted, p.videoMuted])).toEqual([
            ['A', true, true],
            ['B', false, false],
        ]);
    });

    // review13 APP-3: the shield follows the sealing device's trust, as the 1:1 call does; a MatrixRTC key is never "trusted".
    it('trusts a Muji leg only for a trusted OMEMO device, a MatrixRTC participant never', () => {
        const list = participantsOf([
            { nick: 'A', joined: true, encryption: 'omemo', trust: 'trusted' },
            { nick: 'B', joined: true, encryption: 'omemo', trust: 'undecided' },
            { nick: '@c:m.org', joined: true, encrypted: true },
        ], new Map());
        expect(list.map((p) => [p.nick, p.encrypted, p.trusted])).toEqual([
            ['A', true, true],
            ['B', true, false],
            ['@c:m.org', true, false],
        ]);
    });

    it('takes a MatrixRTC participant’s encrypted', () => {
        const list = participantsOf([{ nick: '@a:m.org', jid: 'a@gw', joined: true, encrypted: true, video: true, stream: 'TR_1' }], new Map());
        expect(list[0]).toMatchObject({ nick: '@a:m.org', encrypted: true, stream: 'TR_1', leg: '' });
        expect(participantsOf(undefined, new Map())).toEqual([]);
    });
});

describe('shownNick', () => {
    it('a Matrix user id by its local part, a nick as it is', () => {
        expect(shownNick('@mira:matrix.example')).toBe('mira');
        expect(shownNick('Mira')).toBe('Mira');
        expect(shownNick('@odd')).toBe('@odd');
    });
});

describe('gridLayout', () => {
    const ids = (n: number) => Array.from({ length: n }, (_, i) => `p${i}`);

    it('one tile alone fills the screen', () => {
        expect(gridLayout(['a'], 900, 600)).toEqual({ mode: 'grid', cols: 1, rows: 1, main: '' });
    });

    it('picks the columns whose tiles come out biggest', () => {
        expect(gridLayout(ids(2), 1200, 600)).toMatchObject({ mode: 'grid', cols: 2, rows: 1 });
        expect(gridLayout(ids(4), 960, 600)).toMatchObject({ mode: 'grid', cols: 2, rows: 2 });
        expect(gridLayout(ids(6), 1200, 600)).toMatchObject({ mode: 'grid', cols: 3, rows: 2 });
        expect(gridLayout(ids(9), 1200, 700)).toMatchObject({ mode: 'grid', cols: 3, rows: 3 });
        // Tall and narrow-ish (but past a phone): more rows than columns.
        expect(gridLayout(ids(4), 640, 1000)).toMatchObject({ mode: 'grid', cols: 1, rows: 4 });
    });

    it('a narrow screen is one big tile and the strip, the first one big', () => {
        expect(gridLayout(ids(3), 360, 640)).toEqual({ mode: 'focus', cols: 1, rows: 1, main: 'p0' });
    });

    it('a tapped tile goes big anywhere; one no longer there is forgotten', () => {
        expect(gridLayout(ids(4), 1200, 700, 'p2')).toMatchObject({ mode: 'focus', main: 'p2' });
        expect(gridLayout(ids(4), 1200, 700, 'gone')).toMatchObject({ mode: 'grid' });
        expect(gridLayout(ids(3), 360, 640, 'p1')).toMatchObject({ mode: 'focus', main: 'p1' });
    });
});

describe('GroupCallGrid', () => {
    it('opens the grid once as we enter the call, and drops it at the end', async () => {
        const { transport, store } = await booted();
        const grid = groupCallGrid(store);
        transport.event('groupcall', 'State', state({ phase: 'joining', since: 0 }));
        await flush();
        const key = gridKey(ACC, ROOM);
        expect(store.ui.state.sheets.map((s) => [s.kind, s.props])).toEqual([['groupcall', { key }]]);
        expect(grid.call(key)).toMatchObject({ phase: 'joining', kind: 'muji', camera: true, preview: 'self-frames' });
        store.ui.close();
        transport.event('groupcall', 'State', state());
        await flush();
        // Put aside, it stays aside.
        expect(store.ui.state.sheets).toEqual([]);
        expect(grid.callOf(ACC, ROOM)?.key).toBe(key);
        transport.event('groupcall', 'State', state({ phase: 'ended', participants: [] }));
        await flush();
        expect(grid.call(key)).toBeNull();
    });

    it('a call we are not in (idle) is not drawn; a MatrixRTC call is the same grid', async () => {
        const { transport, store } = await booted();
        const grid = groupCallGrid(store);
        transport.event('groupcall', 'State', state({ phase: 'idle' }));
        await flush();
        expect(grid.call(gridKey(ACC, ROOM))).toBeNull();
        transport.event('groupcall', 'State', state({ kind: 'matrixrtc', participants: [{ nick: '@a:m.org', jid: 'a@gw', joined: true, encrypted: true, video: true, stream: 's' }] }));
        await flush();
        expect(grid.call(gridKey(ACC, ROOM))).toMatchObject({ kind: 'matrixrtc', participants: [{ nick: '@a:m.org', encrypted: true }] });
    });

    // review13 APP-19: a camera that would not open after <MediaAddVideo> is turned back off at libtacky and said.
    it('turns a MatrixRTC camera that would not open back off, and says why', async () => {
        const { transport, store } = await booted('remote');
        let fail: (acc: string, why: string) => void = () => undefined;
        vi.spyOn(store.callEngine, 'onCameraFailed').mockImplementation((fn) => {
            fail = fn;
            return () => undefined;
        });
        const grid = new GroupCallGrid(store);
        transport.event('groupcall', 'State', state({ kind: 'matrixrtc', video: true, camera: true, participants: [] }));
        await flush();
        const key = gridKey(ACC, ROOM);
        expect(grid.call(key)?.camera).toBe(true);
        transport.sent = [];
        fail(ACC, 'Permission denied');
        await flush();
        expect(grid.call(key)?.camera).toBe(false);
        expect(transport.calls('groupcall', 'set_video').map(([a]) => a)).toEqual([{ acc: ACC, jid: ROOM, on: false }]);
        expect(store.ui.state.toast).toBe('Camera failed: Permission denied');
    });

    it("the page's camera follows ours in the call, by libtacky's word where it changed, and one that did not open again is off at libtacky too", async () => {
        const { transport, store } = await booted('remote');
        const legs = vi.spyOn(store.callEngine, 'setLegsCamera').mockImplementation(() => undefined);
        let fail: (acc: string, why: string) => void = () => undefined;
        vi.spyOn(store.callEngine, 'onCameraFailed').mockImplementation((fn) => {
            fail = fn;
            return () => undefined;
        });
        const grid = new GroupCallGrid(store);
        const key = gridKey(ACC, ROOM);
        const say = async (o: Record<string, JsonValue> = {}) => {
            transport.event('groupcall', 'State', state(o));
            await flush();
        };
        await say({ kind: 'matrixrtc', video: false, camera: false, participants: [] });
        await grid.toggleCamera(key);
        // Its line on the way: libtacky's camera is off until then, which is no word to close it.
        await say({ kind: 'matrixrtc', video: false, camera: false, participants: [] });
        await say({ kind: 'matrixrtc', video: true, camera: true, participants: [] });
        await say({ kind: 'matrixrtc', video: true, camera: false, participants: [] });
        // Each change once: the store's own grid says the same beside this one.
        expect(legs.mock.calls.map(([on]) => on).filter((on, n, all) => on !== all[n - 1])).toEqual([false, true, false]);
        transport.event('groupcall', 'Left', { acc: ACC, jid: ROOM, reason: 'left' });
        await flush();
        await say();
        expect(legs).toHaveBeenLastCalledWith(true);
        transport.sent = [];
        fail(ACC, 'busy');
        await flush();
        expect(grid.call(key)?.camera).toBe(false);
        expect(transport.calls('groupcall', 'set_video').map(([a]) => a)).toEqual([{ acc: ACC, jid: ROOM, on: false }]);
    });

    it('mute is groupcall set_mute, camera is groupcall set_video, Leave leaves', async () => {
        const { transport, store } = await booted('remote');
        const grid = groupCallGrid(store);
        const legs = vi.spyOn(store.callEngine, 'setLegsMuted');
        transport.event('groupcall', 'State', state());
        transport.event('groupcall', 'PeerJoined', { acc: ACC, jid: ROOM, nick: 'Pavel', peer: 'pavel@example.test/a', sid: 'sid-p', video: true });
        await flush();
        const key = gridKey(ACC, ROOM);
        expect(grid.call(key)?.participants[0]?.sid).toBe('sid-p');
        grid.toggleMute(key);
        expect(grid.call(key)?.muted).toBe(true);
        expect(legs).toHaveBeenCalledWith(true);
        // With libtacky's groupcall set_mute (this pin) the legs are libtacky's to tell: one verb, no per-leg calls set_mute.
        expect(transport.calls('groupcall', 'set_mute').map(([a]) => a)).toEqual([{ acc: ACC, jid: ROOM, enabled: true }]);
        expect(transport.calls('calls', 'set_mute')).toEqual([]);
        void grid.toggleCamera(key);
        await flush();
        expect(transport.calls('groupcall', 'set_video').map(([a]) => a)).toEqual([{ acc: ACC, jid: ROOM, on: false }]);
        expect(grid.call(key)?.camera).toBe(false);
        void grid.leave(key);
        await flush();
        expect(transport.calls('groupcall', 'leave').map(([a]) => a)).toEqual([{ acc: ACC, jid: ROOM }]);
        transport.event('groupcall', 'PeerLeft', { acc: ACC, jid: ROOM, nick: 'Pavel', peer: '', reason: 'left the call', sid: 'sid-p' });
        transport.event('groupcall', 'Left', { acc: ACC, jid: ROOM, reason: 'left' });
        await flush();
        expect(grid.call(key)).toBeNull();
    });

    // review13 APP-20: the call is told of our mute by groupcall set_mute where libtacky has it, a MatrixRTC call's server too.
    it('mute is groupcall set_mute for Muji and MatrixRTC calls once the library has it, the page\'s track muted either way', async () => {
        for (const kind of ['muji', 'matrixrtc']) {
            const { transport, store } = await booted('remote');
            const grid = new GroupCallGrid(store);
            const legs = vi.spyOn(store.callEngine, 'setLegsMuted');
            transport.event('groupcall', 'State', state(kind === 'matrixrtc' ? { kind, participants: [{ nick: '@a:m.org', jid: 'a@gw', joined: true, encrypted: true, video: true, stream: 's' }] } : {}));
            transport.event('groupcall', 'PeerJoined', { acc: ACC, jid: ROOM, nick: 'Pavel', peer: 'pavel@example.test/a', sid: 'sid-p', video: true });
            await flush();
            const key = gridKey(ACC, ROOM);
            // Before the verb (this pin): a MatrixRTC call's server is told nothing, only the page's track goes quiet.
            grid.canSetMute = false;
            grid.toggleMute(key);
            expect(legs).toHaveBeenLastCalledWith(true);
            expect(transport.calls('groupcall', 'set_mute')).toEqual([]);
            if (kind === 'matrixrtc') expect(transport.calls('calls', 'set_mute')).toEqual([]);
            grid.toggleMute(key);
            transport.sent = [];
            grid.canSetMute = true;
            grid.toggleMute(key);
            expect(legs).toHaveBeenLastCalledWith(true);
            expect(transport.calls('groupcall', 'set_mute').map(([a]) => a)).toEqual([{ acc: ACC, jid: ROOM, enabled: true }]);
            // libtacky tells the legs itself: no second mute per leg.
            expect(transport.calls('calls', 'set_mute')).toEqual([]);
            grid.toggleMute(key);
            expect(transport.calls('groupcall', 'set_mute').map(([a]) => a).at(-1)).toEqual({ acc: ACC, jid: ROOM, enabled: false });
        }
    });

    it('keeps who speaks from <AudioLevels>, each one replacing the last; a call we are not in takes none', async () => {
        const { transport, store } = await booted();
        const grid = groupCallGrid(store);
        const key = gridKey(ACC, ROOM);
        transport.event('groupcall', 'AudioLevels', { acc: ACC, jid: ROOM, self: 0.5, levels: [{ nick: 'Pavel', jid: '', level: 0.3 }] });
        transport.event('groupcall', 'State', state());
        await flush();
        expect(grid.call(key)).toMatchObject({ levels: {}, self: -1 });
        transport.event('groupcall', 'AudioLevels', { acc: ACC, jid: ROOM, self: 0.5, levels: [{ nick: 'Pavel', jid: 'pavel@example.test', level: 0.3 }] });
        await flush();
        expect(grid.call(key)).toMatchObject({ levels: { Pavel: 0.3 }, self: 0.5 });
        transport.event('groupcall', 'State', state({ count: 4 }));
        transport.event('groupcall', 'AudioLevels', { acc: ACC, jid: ROOM, self: -1, levels: [{ nick: 'Mira', jid: '', level: 0.2 }] });
        await flush();
        expect(grid.call(key)).toMatchObject({ levels: { Mira: 0.2 }, self: -1 });
    });

    it('a MatrixRTC call joined for audio turns the camera on; a Muji one does not', async () => {
        const { transport, store } = await booted('remote');
        const grid = groupCallGrid(store);
        const key = gridKey(ACC, ROOM);
        transport.event('groupcall', 'State', state({ video: false, camera: false }));
        await flush();
        await grid.toggleCamera(key);
        expect(transport.calls('groupcall', 'set_video')).toEqual([]);
        transport.event('groupcall', 'State', state({ kind: 'matrixrtc', video: false, camera: false, participants: [] }));
        await flush();
        await grid.toggleCamera(key);
        expect(transport.calls('groupcall', 'set_video').map(([a]) => a)).toEqual([{ acc: ACC, jid: ROOM, on: true }]);
        expect(grid.call(key)).toMatchObject({ video: true, camera: true });
    });

    it('says a big Muji call may suffer, once per warning, and a full one as the join gives up (libtacky 1.3.0-rc9)', async () => {
        const { transport, store } = await booted();
        const toast = vi.spyOn(store.ui, 'toast');
        transport.event('groupcall', 'State', state());
        await flush();
        transport.event('groupcall', 'Warning', { acc: ACC, jid: ROOM, code: 'call-large', reason: 'the mesh may suffer' });
        transport.event('groupcall', 'Warning', { acc: ACC, jid: ROOM, code: 'invite-withheld', reason: 'not encrypted' });
        await flush();
        transport.event('groupcall', 'Left', { acc: ACC, jid: ROOM, reason: 'the call is full' });
        await flush();
        expect(toast.mock.calls).toEqual([
            ['A big call: sound and video may suffer', 5000],
            ['Nobody was invited: the invitation could not be encrypted', 5000],
            ['The call is full', 5000],
        ]);
    });

    it('says why a MatrixRTC call was not joined, once: the room does not let us, or it is not encrypted; our own Leave says nothing', async () => {
        const { transport, store } = await booted();
        const toast = vi.spyOn(store.ui, 'toast');
        // As libtacky fails a join: a <Warning>, the last <State>, then <Left>.
        const fail = async (reason: string, code = '', more: Record<string, JsonValue> = {}, up = false) => {
            // One that was up reads `joining` again while its media server is dialled anew.
            if (up) transport.event('groupcall', 'State', state({ kind: 'matrixrtc', phase: 'live', participants: [] }));
            transport.event('groupcall', 'State', state({ kind: 'matrixrtc', phase: 'joining', participants: [] }));
            if (reason !== 'left') transport.event('groupcall', 'Warning', { acc: ACC, jid: ROOM, kind: 'matrixrtc', reason, ...(code ? { code } : {}), ...more });
            transport.event('groupcall', 'State', state({ kind: 'matrixrtc', phase: 'ended', reason: reason === 'left' ? '' : reason, participants: [] }));
            transport.event('groupcall', 'Left', { acc: ACC, jid: ROOM, kind: 'matrixrtc', reason });
            await flush();
            const said = toast.mock.calls.map(([text]) => text);
            toast.mockClear();
            return said;
        };
        expect(await fail('the room does not let you join its calls')).toEqual(['You are not allowed to join calls here']);
        expect(await fail('the room is not encrypted', 'room-unencrypted')).toEqual(["Can't join: this chat is not encrypted"]);
        expect(await fail("the call's media could not start")).toEqual(["Could not join the call: the call's media could not start"]);
        // Refused by its media server (libtacky 1.5-rc7): LiveKit at its limit of people says HTTP 500 and no more, a browser not even that.
        const full = ['Could not join the call. It may be full, try again later.'];
        expect(await fail("the call's server dropped us (the server answered 500 Internal Server Error)", 'sfu-refused', { status: 500 })).toEqual(full);
        expect(await fail("the call's server dropped us (the browser could not open the WebSocket (1006))", 'sfu-refused')).toEqual(full);
        expect(await fail("the call's server dropped us (the server answered 429 Too Many Requests)", 'sfu-refused', { status: 429 })).toEqual(full);
        expect(await fail("the call's server dropped us (the server answered 401 Unauthorized)", 'sfu-refused', { status: 401 })).toEqual(['Could not join the call: its server refused it.']);
        // One that was up, refused as it was dialled again.
        expect(await fail("the call's server could not be reached again (the server answered 502 Bad Gateway)", 'sfu-refused', { status: 502 }, true)).toEqual(['The call was lost: its server is not reachable.']);
        // Another failure of the way there keeps its words.
        expect(await fail("the call's server dropped us (no answer within 30s)")).toEqual(["Could not join the call: the call's server dropped us (no answer within 30s)"]);
        expect(await fail('left')).toEqual([]);
        // Up already: an end is no failed join.
        transport.event('groupcall', 'State', state({ kind: 'matrixrtc', participants: [] }));
        transport.event('groupcall', 'State', state({ kind: 'matrixrtc', phase: 'ended', reason: 'the session ended', participants: [] }));
        await flush();
        expect(toast.mock.calls).toEqual([]);
    });

    it('says a MatrixRTC call left for want of a relay under "Hide my IP address" (relay-unavailable, libtacky 1.3.5)', async () => {
        const { transport, store } = await booted();
        const toast = vi.spyOn(store.ui, 'toast');
        transport.event('groupcall', 'Warning', { acc: ACC, jid: ROOM, kind: 'matrixrtc', code: 'relay-unavailable', reason: 'ice_relay_only, and the SFU lists no TURN service' });
        await flush();
        expect(toast.mock.calls).toEqual([["Can't call: your server has no relay", 5000]]);
        // A MUX voice channel's is mux-voice.ts's own (voiceWarningText), said there once, not here too.
        transport.event('groupcall', 'Warning', { acc: ACC, jid: ROOM, kind: 'muxvoice', code: 'relay-unavailable', reason: 'ice_relay_only, and the SFU lists no TURN service' });
        await flush();
        expect(toast.mock.calls.filter(([w]) => w === "Can't call: your server has no relay")).toHaveLength(2);
    });

    it("says a track the call's server did not take, whichever the call's kind, never the server's words", async () => {
        const { transport, store } = await booted();
        for (const [kind, track, words] of [
            ['matrixrtc', 'microphone', 'The call did not take your microphone'],
            ['muxvoice', 'camera', 'The call did not take your camera or screen'],
        ]) {
            transport.event('groupcall', 'Warning', { acc: ACC, jid: ROOM, kind, code: 'track-refused', track, reason: 'LIMIT_EXCEEDED' } as never);
            expect(store.ui.state.toast).toBe(words);
        }
    });

    it('native: the self-view goes with <VideoPreviewEnded> or an empty preview and comes back with the next; a camera that did not open is said (libtacky 1.5)', async () => {
        const { transport, store } = await booted();
        const grid = groupCallGrid(store);
        const k = gridKey(ACC, ROOM);
        const toast = vi.spyOn(store.ui, 'toast');
        transport.event('groupcall', 'State', state({ preview: {} }));
        transport.event('groupcall', 'PeerJoined', { acc: ACC, jid: ROOM, nick: 'Mira', sid: 'leg-9' });
        transport.event('calls', 'VideoPreview', { acc: ACC, sid: 'leg-9', name: '/c/a.sock' });
        expect(grid.previewOf(grid.call(k)!)).toBe('/c/a.sock');
        transport.event('calls', 'VideoPreviewEnded', { acc: ACC, sid: 'leg-9' });
        expect(grid.previewOf(grid.call(k)!)).toBe('');
        transport.event('groupcall', 'State', state({ preview: { name: '/c/b.sock' }, camera: true }));
        expect(grid.previewOf(grid.call(k)!)).toBe('/c/b.sock');
        transport.event('groupcall', 'State', state({ preview: {}, camera: false }));
        expect(grid.previewOf(grid.call(k)!)).toBe('');
        transport.event('groupcall', 'Warning', { acc: ACC, jid: ROOM, kind: 'muji', reason: 'camera: no such device' });
        expect(toast.mock.calls).toEqual([['Camera failed: no such device', 4000]]);
    });

    it("asks before a participant's unencrypted leg (<Warning> unsealed): no means no join, Call anyway joins the call with allow_clear; one question at a time", async () => {
        const { transport, store } = await booted();
        const grid = groupCallGrid(store);
        type Ask = { type: string; title: string; confirm?: string; resolve: (ok: boolean) => void };
        const ask = () => store.ui.state.dialog as unknown as Ask | null;
        const toast = vi.spyOn(store.ui, 'toast');
        transport.event('groupcall', 'State', state());
        await flush();
        const unsealed = { acc: ACC, jid: ROOM, code: 'unsealed', nick: 'Pavel', reason: "Pavel's client sent its call keys without encryption" };
        transport.event('groupcall', 'Warning', unsealed);
        await waitUntil(() => ask()?.type === 'confirm');
        expect(ask()!.title).toBe('Call without encryption?');
        // Named, never blamed on their app (the cause may be ours), and the yes said to hold for the call.
        expect((ask() as unknown as { text: string }).text).toBe("Can't encrypt the call with Pavel. Anyone else who can't will join unencrypted too.");
        expect(ask()!.confirm).toBe('Call anyway');
        // A second leg refused while the question is up asks nothing more.
        transport.event('groupcall', 'Warning', { ...unsealed, nick: 'Mira' });
        await flush();
        ask()!.resolve(false);
        await flush();
        expect(transport.calls('groupcall', 'join')).toEqual([]);
        // The no holds for Pavel, whose app dials again every few seconds (Monocles, issue #276); Mira is asked about anew.
        transport.event('groupcall', 'Warning', unsealed);
        await flush();
        expect(ask()).toBeNull();
        transport.event('groupcall', 'Warning', { ...unsealed, nick: 'Mira' });
        await waitUntil(() => ask()?.type === 'confirm');
        ask()!.resolve(true);
        await waitUntil(() => transport.calls('groupcall', 'join').length === 1);
        expect(transport.calls('groupcall', 'join')[0]![0]).toEqual({ acc: ACC, jid: ROOM, allow_clear: true, in_call: true });
        // libtacky's words are never toasted beside the question.
        expect(toast).not.toHaveBeenCalled();
        expect(grid.call(gridKey(ACC, ROOM))!.unencrypted).toBe(false);
        transport.event('groupcall', 'State', state({ unencrypted: true }));
        await flush();
        expect(grid.call(gridKey(ACC, ROOM))!.unencrypted).toBe(true);
    });

    // Issue #276: a call of two started by Monocles had no way to be let through unencrypted.
    const two = (over: Record<string, JsonValue> = {}) => state({ participants: [{ nick: 'Pavel', jid: 'pavel@example.test', joined: true, leg: 'failed', video: false, stream: '', encryption: 'failed', reason: '', warning: '' }], ...over });
    const refusedLeg = { acc: ACC, jid: ROOM, code: 'unsealed', nick: 'Pavel', reason: 'the call with Pavel cannot be encrypted' };

    it('asks in a call of two as in one of three, and Call anyway joins with allow_clear', async () => {
        const { transport, store } = await booted();
        groupCallGrid(store);
        const toast = vi.spyOn(store.ui, 'toast');
        const ask = () => store.ui.state.dialog as unknown as { type: string; title: string; resolve: (ok: boolean) => void } | null;
        transport.event('groupcall', 'State', two());
        await flush();
        transport.event('groupcall', 'Warning', refusedLeg);
        await waitUntil(() => ask()?.type === 'confirm');
        expect(ask()!.title).toBe('Call without encryption?');
        ask()!.resolve(true);
        await waitUntil(() => transport.calls('groupcall', 'join').length === 1);
        expect(transport.calls('groupcall', 'join')[0]![0]).toEqual({ acc: ACC, jid: ROOM, allow_clear: true, in_call: true });
        expect(toast).not.toHaveBeenCalled();
    });

    it('a refused leg with nobody left in the call is only said, and a yes after they left joins nothing', async () => {
        const { transport, store } = await booted();
        groupCallGrid(store);
        const toast = vi.spyOn(store.ui, 'toast');
        const ask = () => store.ui.state.dialog as unknown as { type: string; resolve: (ok: boolean) => void } | null;
        transport.event('groupcall', 'State', two({ participants: [] }));
        await flush();
        transport.event('groupcall', 'Warning', refusedLeg);
        await flush();
        expect(ask()).toBeNull();
        expect(toast.mock.calls).toEqual([["Can't encrypt the call with Pavel", 5000]]);
        // Dino leaves once its leg is refused, here under the question.
        transport.event('groupcall', 'State', two());
        transport.event('groupcall', 'Warning', refusedLeg);
        await waitUntil(() => ask()?.type === 'confirm');
        transport.event('groupcall', 'State', two({ participants: [] }));
        await flush();
        ask()!.resolve(true);
        await waitUntil(() => transport.calls('groupcall', 'list').length === 1);
        await flush();
        expect(transport.calls('groupcall', 'join')).toEqual([]);
    });

    it('sends no allow_clear when the call ended under the question (FR13 A6): libtacky lists it no more, or the page holds another call', async () => {
        const { transport, store } = await booted();
        groupCallGrid(store);
        type Ask = { type: string; resolve: (ok: boolean) => void };
        const ask = () => store.ui.state.dialog as unknown as Ask | null;
        transport.event('groupcall', 'State', state());
        await flush();
        const unsealed = { acc: ACC, jid: ROOM, code: 'unsealed', nick: 'Pavel', reason: 'the call with Pavel cannot be encrypted' };
        transport.event('groupcall', 'Warning', unsealed);
        await waitUntil(() => ask()?.type === 'confirm');
        // libtacky left the call; its <Left> has not reached the page.
        transport.calls_ = [];
        ask()!.resolve(true);
        await waitUntil(() => transport.calls('groupcall', 'list').length === 1);
        await flush();
        expect(transport.calls('groupcall', 'join')).toEqual([]);
        // Listed, but the page now holds a later call in the room (joined anew): not the one asked about.
        transport.calls_ = [{ jid: ROOM, chat: ROOM, count: 3, hosted: false, mode: 'mesh', video: true }];
        transport.event('groupcall', 'Warning', unsealed);
        await waitUntil(() => ask()?.type === 'confirm');
        transport.event('groupcall', 'State', state({ since: 1_700_000_100_000_000 }));
        await flush();
        ask()!.resolve(true);
        await waitUntil(() => transport.calls('groupcall', 'list').length === 2);
        await flush();
        expect(transport.calls('groupcall', 'join')).toEqual([]);
    });

    it.each([['{TACKY GROUPCALL NOT_IN_CALL} join: not in the call'], [['звонок окончен', { code: 'TACKY GROUPCALL NOT_IN_CALL' }] as [string, Record<string, JsonValue>]]])("says nothing when libtacky refuses the yes because the call ended (in_call): %s", async (refusal) => {
        const { transport, store } = await booted();
        groupCallGrid(store);
        type Ask = { type: string; resolve: (ok: boolean) => void };
        const ask = () => store.ui.state.dialog as unknown as Ask | null;
        const toast = vi.spyOn(store.ui, 'toast');
        transport.refuse.set('groupcall.join', refusal);
        transport.event('groupcall', 'State', state());
        await flush();
        transport.event('groupcall', 'Warning', { acc: ACC, jid: ROOM, code: 'unsealed', nick: 'Pavel', reason: 'the call with Pavel cannot be encrypted' });
        await waitUntil(() => ask()?.type === 'confirm');
        ask()!.resolve(true);
        await waitUntil(() => transport.calls('groupcall', 'join').length === 1);
        await flush();
        await flush();
        expect(toast).not.toHaveBeenCalled();
    });

    it('a leg’s own self-view stands in where the call has none', async () => {
        const { transport, store } = await booted();
        const grid = groupCallGrid(store);
        transport.event('groupcall', 'State', state({ preview: {} }));
        transport.event('groupcall', 'PeerJoined', { acc: ACC, jid: ROOM, nick: 'Pavel', peer: 'p@x/a', sid: 'sid-p', video: true });
        transport.event('calls', 'VideoPreview', { acc: ACC, sid: 'sid-p', direction: 'preview', name: 'leg-self' });
        await flush();
        expect(grid.previewOf(grid.call(gridKey(ACC, ROOM))!)).toBe('leg-self');
    });
});

describe('<aim-group-call-view>', () => {
    async function view(engine: MediaEngine = 'native') {
        const w = await booted(engine);
        useFrameSource(() => new Promise(() => undefined));
        w.transport.event('groupcall', 'State', state());
        await flush();
        const el = document.createElement('aim-group-call-view') as AimGroupCallView;
        el.store = w.store;
        el.key = gridKey(ACC, ROOM);
        document.body.append(el);
        await el.updateComplete;
        return { ...w, el };
    }
    const tiles = (el: AimGroupCallView) => [...el.shadowRoot!.querySelectorAll('aim-call-tile')] as AimCallTile[];

    it("shows the camera a MatrixRTC call's member turned on after joining with sound alone, and hides it as it goes off", async () => {
        const { el, transport } = await view();
        const they = async (extra: Record<string, JsonValue>) => {
            const vera = { nick: '@vera:mx.example', jid: 'vera%mx.example@matrix.example', joined: true, leg: 'active', video: false, stream: '', video_muted: false, occupant_id: '@vera:mx.example|D', ...extra };
            transport.event('groupcall', 'State', state({ kind: 'matrixrtc', participants: [vera] }));
            await flush();
            await el.updateComplete;
            return tiles(el)[0]!;
        };
        expect((await they({})).video).toBe(false);
        const on = await they({ stream: 'vera-frames' });
        expect([on.video, on.stream]).toEqual([true, 'vera-frames']);
        expect((await they({ stream: 'vera-frames', video_muted: true })).video).toBe(false);
    });

    it('draws a tile per participant and ours, with their pictures, marks and the buttons', async () => {
        const { el } = await view();
        const list = tiles(el);
        expect(list.map((t) => [t.dataset.tile, t.name, t.stream, t.video, t.encrypted])).toEqual([
            ['Pavel', 'Pavel', 'pavel-frames', true, true],
            ['Mira', 'Mira', '', false, false],
            ['self', 'You', 'self-frames', true, false],
        ]);
        await Promise.all(list.map((t) => t.updateComplete));
        expect(list[0]!.native.name).toBe('pavel-frames');
        expect(list[1]!.shadowRoot!.querySelector('[data-mark="camera-off"]')).not.toBeNull();
        expect(list[1]!.shadowRoot!.querySelector('aim-avatar')).not.toBeNull();
        // Pavel's leg is sealed by a device nobody decided about (no `trust`): the unchecked shield, not the trusted one.
        const mark = list[0]!.shadowRoot!.querySelector('[data-mark="encrypted"]')!;
        expect(mark.getAttribute('data-trust')).toBe('unchecked');
        expect(mark.getAttribute('aria-label')).toBe('Encrypted, not verified');
        expect(mark.querySelector('svg.shield')!.getAttribute('data-trust')).toBe('unchecked');
        const actions = [...el.shadowRoot!.querySelectorAll('.controls button')].map((b) => b.getAttribute('data-action'));
        expect(actions).toEqual(['camera', 'mute', 'flip-camera', 'leave']);
    });

    it('rings who speaks, ours too unless muted; crosses their microphone and camera when they turned them off', async () => {
        const { el, transport } = await view();
        transport.event('groupcall', 'State', state({
            participants: [
                { nick: 'Pavel', jid: 'pavel@example.test', joined: true, leg: 'active', video: true, stream: 'pavel-frames', audio_muted: true, video_muted: true, reason: '', warning: '' },
                { nick: 'Mira', jid: '', joined: true, leg: 'active', video: false, stream: '', reason: '', warning: '' },
            ],
        }));
        transport.event('groupcall', 'AudioLevels', { acc: ACC, jid: ROOM, self: 0.4, levels: [{ nick: 'Mira', jid: '', level: 0.6 }, { nick: 'Pavel', jid: '', level: 0.01 }] });
        await flush();
        await el.updateComplete;
        const [pavel, mira, self] = tiles(el);
        await Promise.all([pavel, mira, self].map((t) => t!.updateComplete));
        expect([pavel!.speaking, mira!.speaking, self!.speaking]).toEqual([false, true, true]);
        expect(mira!.hasAttribute('speaking')).toBe(true);
        expect(pavel!.shadowRoot!.querySelector('[data-mark="muted"]')).not.toBeNull();
        expect(pavel!.shadowRoot!.querySelector('[data-mark="camera-off"]')).not.toBeNull();
        expect(pavel!.video).toBe(false);
        expect(mira!.shadowRoot!.querySelector('[data-mark="muted"]')).toBeNull();
        (el.shadowRoot!.querySelector('[data-action="mute"]') as HTMLElement).click();
        await el.updateComplete;
        await self!.updateComplete;
        expect(self!.speaking).toBe(false);
    });

    it('asks about the one refused, by the name their chat has, and a yes after they left joins nothing though others stay', async () => {
        const { transport, store } = await booted();
        groupCallGrid(store);
        const ask = () => store.ui.state.dialog as unknown as { type: string; text: string; resolve: (ok: boolean) => void } | null;
        const p = (nick: string, jid: string, leg: string) => ({ nick, jid, joined: true, leg, video: false, stream: '', reason: '', warning: '' });
        const mira = p('b77e', 'mira@example.test', 'active');
        transport.event('chatlist', 'Item', { acc: ACC, jid: 'pavel@example.test', item: { jid: 'pavel@example.test', name: 'Pavel K', groupchat: false, unread: 0, last_activity: 1 } });
        await waitUntil(() => store.state.chats.some((c) => c.jid === 'pavel@example.test'));
        transport.event('groupcall', 'State', state({ participants: [p('3fa9', 'pavel@example.test', 'failed'), mira] }));
        transport.event('groupcall', 'Warning', { acc: ACC, jid: ROOM, code: 'unsealed', nick: '3fa9', reason: 'the call with 3fa9 cannot be encrypted' });
        await waitUntil(() => ask()?.type === 'confirm');
        expect(ask()!.text).toContain('Pavel K');
        expect(ask()!.text).not.toContain('3fa9');
        transport.event('groupcall', 'State', state({ participants: [mira] }));
        await flush();
        ask()!.resolve(true);
        await waitUntil(() => transport.calls('groupcall', 'list').length === 1);
        transport.answer('groupcall', 'list', [{ acc: ACC, jid: ROOM, kind: 'muji' }]);
        await flush();
        await flush();
        expect(transport.calls('groupcall', 'join')).toHaveLength(0);
    });

    // Issue #276: a leg refused for want of encryption looked connected, the clock running.
    it('says a leg with no media is not connected, and runs no clock until one is up', async () => {
        const { el, transport } = await view();
        const status = () => el.shadowRoot!.querySelector('.status')!.textContent;
        const down = async () => {
            await el.updateComplete;
            await Promise.all(tiles(el).map((t) => t.updateComplete));
            return tiles(el).map((t) => t.shadowRoot!.querySelector('[data-mark="down"]')?.textContent ?? '');
        };
        const leg = (nick: string, how: string) => ({ nick, jid: '', joined: true, leg: how, video: false, stream: '', reason: '', warning: '' });
        const legs = async (...l: ReturnType<typeof leg>[]) => {
            transport.event('groupcall', 'State', state({ participants: l }));
            await flush();
            return down();
        };
        expect(await legs(leg('Pavel', 'failed'))).toEqual(['Not connected', '']);
        expect(status()).toBe('Not connected');
        expect(await legs(leg('Pavel', 'failed'), leg('Mira', 'expected'))).toEqual(['Not connected', 'Connecting…', '']);
        expect(status()).toBe('Connecting…');
        expect(await legs(leg('Pavel', 'failed'), leg('Mira', 'active'))).toEqual(['Not connected', '', '']);
        expect(status()).toMatch(/^[\d:]+$/);
        // Alone in the call, waiting for others: as before.
        await legs();
        expect(status()).toMatch(/^[\d:]+$/);
    });

    it('a MatrixRTC call joined for audio has the camera button', async () => {
        const { el, transport } = await view();
        transport.event('groupcall', 'State', state({ kind: 'matrixrtc', video: false, camera: false }));
        await flush();
        await el.updateComplete;
        const actions = [...el.shadowRoot!.querySelectorAll('.controls button')].map((b) => b.getAttribute('data-action'));
        // Deafen too since libtacky 1.3.0-rc11 (groupcall set_deafen).
        expect(actions).toEqual(['camera', 'mute', 'deafen', 'leave']);
    });

    it("a MatrixRTC call's shared screen shows only once watched (libtacky 1.3.0-rc11): Watch, watch_stream by occupant id, the stream, Stop watching", async () => {
        const { el, transport, store } = await view();
        const sharer = { nick: '@bob:m.org', jid: 'bob@gw', occupant_id: '@bob:m.org|DEV1', joined: true, video: false, stream: '' };
        transport.event('groupcall', 'State', state({ kind: 'matrixrtc', video: false, camera: false, participants: [sharer] }));
        // Who shares comes as <ScreenShare>; the screen itself only once watched.
        transport.event('groupcall', 'ScreenShare', { acc: ACC, jid: ROOM, kind: 'matrixrtc', nick: '@bob:m.org', peer: 'bob@gw', self: false, sid: '@bob:m.org:DEV1', enabled: true });
        await flush();
        await el.updateComplete;
        const watch = () => el.shadowRoot!.querySelector<HTMLButtonElement>('.shares button[data-action]');
        expect(watch()?.getAttribute('data-action')).toBe('watch');
        watch()!.click();
        await flush();
        expect(transport.calls('groupcall', 'watch_stream').at(-1)![0]).toMatchObject({ acc: ACC, jid: ROOM, occupant_id: '@bob:m.org|DEV1', enabled: true });
        transport.event('groupcall', 'StreamWatch', { acc: ACC, jid: ROOM, kind: 'matrixrtc', nick: '@bob:m.org', occupant_id: '@bob:m.org|DEV1', stream: 'bob-screen', watching: true });
        await flush();
        await el.updateComplete;
        expect(groupCallGrid(store).call(gridKey(ACC, ROOM))!.participants[0]).toMatchObject({ sharing: true, watching: true, screen: 'bob-screen' });
        expect(watch()?.getAttribute('data-action')).toBe('unwatch');
        // Watched, the screen comes up on the big tile, as a voice channel's does (issue #253 K109).
        const tile = el.shadowRoot!.querySelector<AimCallTile>('aim-call-tile[data-tile="@bob:m.org"]')!;
        expect(tile.focused).toBe(true);
    });

    it.each([
        ['watch_stream: not-sharing: bob shares no screen', 'No longer sharing'],
        [['экрана нет', { code: 'TACKY GROUPCALL NOT_SHARING' }] as [string, Record<string, JsonValue>], 'No longer sharing'],
        [['Нельзя', { condition: 'forbidden', type: 'auth' }] as [string, Record<string, JsonValue>], 'Not allowed (Нельзя)'],
    ])('a screen that cannot be watched says why: %s', async (refusal, said) => {
        const { el, transport, store } = await view();
        transport.refuse.set('groupcall.watch_stream', refusal);
        const sharer = { nick: '@bob:m.org', jid: 'bob@gw', occupant_id: '@bob:m.org|DEV1', joined: true, video: false, stream: '' };
        transport.event('groupcall', 'State', state({ kind: 'matrixrtc', video: false, camera: false, participants: [sharer] }));
        transport.event('groupcall', 'ScreenShare', { acc: ACC, jid: ROOM, kind: 'matrixrtc', nick: '@bob:m.org', peer: 'bob@gw', self: false, sid: '@bob:m.org:DEV1', enabled: true });
        await flush();
        await el.updateComplete;
        el.shadowRoot!.querySelector<HTMLButtonElement>('.shares button[data-action]')!.click();
        await waitUntil(() => !!store.ui.state.toast);
        expect(store.ui.state.toast).toBe(said);
    });

    it('a Muji participant\'s screen beside their camera (libtacky 1.5.0) is a tile of its own, unasked, focused as it comes', async () => {
        const { el, transport } = await view();
        const say = async (over: Record<string, JsonValue>) => {
            transport.event('groupcall', 'State', state({ participants: [{ nick: 'Bob', jid: 'bob@x', joined: true, video: true, stream: 'bob-cam', ...over }] as never }));
            await flush();
            await el.updateComplete;
        };
        await say({ screen: 'bob-screen' });
        expect(tiles(el).map((x) => [x.dataset.tile, x.stream])).toEqual([
            [screenTileId('Bob'), 'bob-screen'],
            ['Bob', 'bob-cam'],
            ['self', 'self-frames'],
        ]);
        expect(tiles(el).find((x) => x.focused)?.dataset.tile).toBe(screenTileId('Bob'));
        expect(el.shadowRoot!.querySelector('.shares')).toBeNull();
        await say({});
        expect(tiles(el).map((x) => x.dataset.tile)).toEqual(['Bob', 'self']);
    });

    describe('camera and screen together in a call through a server (calls status screen_with_camera, libtacky 1.5.0-beta2)', () => {
        const bob = (over: Record<string, JsonValue> = {}) => ({ nick: '@bob:m.org', jid: 'bob@gw', occupant_id: '@bob:m.org|DEV1', joined: true, video: true, stream: 'bob-cam', screen: 'bob-screen', watching: true, ...over });
        async function sfu(both: boolean) {
            const v = await view();
            const say = async (over: Record<string, JsonValue> = {}) => {
                v.transport.event('groupcall', 'State', state({ kind: 'matrixrtc', participants: [bob()] as never, ...over }));
                await flush();
                await v.el.updateComplete;
            };
            v.transport.status_ = { media: { backend: 'webrtc' }, backends: {}, screen: true, ...(both ? { screen_with_camera: true } : {}) } as never;
            // The view's own call is a Muji one: over, and ours begins.
            await say({ phase: 'ended' });
            await say();
            await flush();
            await v.el.updateComplete;
            const actions = () => [...v.el.shadowRoot!.querySelectorAll('.controls button')].map((b) => b.getAttribute('data-action'));
            return { ...v, say, actions, main: () => tiles(v.el).find((x) => x.focused)?.dataset.tile };
        }

        it('without it nothing changes: no Share screen in a MatrixRTC call, and a watched screen is its sharer\'s one picture', async () => {
            const { el, say, actions } = await sfu(false);
            await say({ screen: true, screen_preview: { name: 'my-screen' } });
            expect(actions()).not.toContain('screen');
            expect(tiles(el).map((x) => [x.dataset.tile, x.stream])).toEqual([
                ['@bob:m.org', 'bob-screen'],
                ['self', 'self-frames'],
            ]);
        });

        it('with it their camera and screen are two tiles, the screen the larger, and one again when a side ends', async () => {
            const { el, say, main } = await sfu(true);
            const screen = screenTileId('@bob:m.org|DEV1');
            expect(tiles(el).map((x) => [x.dataset.tile, x.stream])).toEqual([
                [screen, 'bob-screen'],
                ['@bob:m.org', 'bob-cam'],
                ['self', 'self-frames'],
            ]);
            expect(main()).toBe(screen);
            await say({ participants: [bob({ video: false, stream: '' })] as never });
            expect(tiles(el).map((x) => [x.dataset.tile, x.stream])).toEqual([
                ['@bob:m.org', 'bob-screen'],
                ['self', 'self-frames'],
            ]);
            expect(main()).toBe('@bob:m.org');
            await say({ participants: [bob({ screen: '', watching: false })] as never });
            expect(tiles(el).map((x) => x.stream)).toEqual(['bob-cam', 'self-frames']);
        });

        it('with it our screen has a tile of its own beside our mirrored camera, and either is turned without the other', async () => {
            const { el, transport, store, say, actions } = await sfu(true);
            expect(actions()).toContain('screen');
            const press = async (what: string) => {
                el.shadowRoot!.querySelector<HTMLButtonElement>(`.controls [data-action=${what}]`)!.click();
                await flush();
                await flush();
            };
            const call = () => groupCallGrid(store).call(gridKey(ACC, ROOM))!;
            await press('screen');
            expect(transport.calls('groupcall', 'set_screen_share').at(-1)![0]).toMatchObject({ acc: ACC, jid: ROOM, enabled: true });
            expect(call()).toMatchObject({ screen: true, camera: true });
            await say({ screen: true, screen_preview: { name: 'my-screen' } });
            const mine = () => tiles(el).slice(-2).map((x) => [x.name, x.stream, x.video, x.mirror]);
            expect(mine()).toEqual([
                ['Your screen', 'my-screen', true, false],
                ['You', 'self-frames', true, true],
            ]);
            await press('camera');
            expect(transport.calls('groupcall', 'set_video').at(-1)![0]).toMatchObject({ on: false });
            expect(call()).toMatchObject({ screen: true, camera: false });
            expect(transport.calls('groupcall', 'set_screen_share')).toHaveLength(1);
            await say({ screen: false, camera: false });
            expect(tiles(el).map((x) => x.name)).not.toContain('Your screen');
        });
    });

    it('a MatrixRTC member is muted for us alone from their tile\'s menu (groupcall set_listen by occupant id), the State\'s listen_off saying it', async () => {
        const { el, transport, store } = await view();
        const bob = { nick: '@bob:m.org', jid: 'bob@gw', occupant_id: '@bob:m.org|DEV1', joined: true, video: false, stream: '' };
        transport.event('groupcall', 'State', state({ kind: 'matrixrtc', video: false, camera: false, participants: [bob] }));
        await flush();
        await el.updateComplete;
        const tile = () => el.shadowRoot!.querySelector<AimCallTile>('aim-call-tile[data-tile="@bob:m.org"]')!;
        expect(tile().hasAttribute('menu')).toBe(true);
        tile().dispatchEvent(new CustomEvent('tile-menu', { detail: { x: 5, y: 5, top: 0 } }));
        expect(store.ui.state.menu!.items.map((i) => i.label)).toEqual(['Mute for me']);
        store.ui.state.menu!.items[0]!.run!();
        await flush();
        expect(transport.calls('groupcall', 'set_listen').at(-1)![0]).toEqual({ acc: ACC, jid: ROOM, occupant_id: '@bob:m.org|DEV1', enabled: false });
        await el.updateComplete;
        expect(tile().offForMe).toBe(true);
        // What libtacky holds wins: its State says nobody is off.
        transport.event('groupcall', 'State', state({ kind: 'matrixrtc', video: false, camera: false, participants: [bob], listen_off: [] }));
        await flush();
        await el.updateComplete;
        expect(tile().offForMe).toBe(false);
        transport.event('groupcall', 'State', state({ kind: 'matrixrtc', video: false, camera: false, participants: [bob], listen_off: ['@bob:m.org|DEV1'] }));
        await flush();
        await el.updateComplete;
        tile().dispatchEvent(new CustomEvent('tile-menu', { detail: { x: 5, y: 5, top: 0 } }));
        store.ui.state.menu!.items.find((i) => i.label === 'Unmute for me')!.run!();
        await flush();
        expect(transport.calls('groupcall', 'set_listen').at(-1)![0]).toEqual({ acc: ACC, jid: ROOM, occupant_id: '@bob:m.org|DEV1', enabled: true });
    });

    it('a MatrixRTC call deafens through groupcall set_deafen, its State saying it', async () => {
        const { el, transport, store } = await view();
        transport.event('groupcall', 'State', state({ kind: 'matrixrtc', video: false, camera: false, participants: [] }));
        await flush();
        await el.updateComplete;
        el.shadowRoot!.querySelector<HTMLButtonElement>('[data-action="deafen"]')!.click();
        await flush();
        expect(transport.calls('groupcall', 'set_deafen').at(-1)![0]).toEqual({ acc: ACC, jid: ROOM, enabled: true });
        expect(groupCallGrid(store).call(gridKey(ACC, ROOM))!.deafened).toBe(true);
        transport.event('groupcall', 'State', state({ kind: 'matrixrtc', video: false, camera: false, participants: [], deafened: false }));
        await flush();
        expect(groupCallGrid(store).call(gridKey(ACC, ROOM))!.deafened).toBe(false);
    });

    it('a new snapshot re-renders no tile whose participant did not change, and keeps its canvas', async () => {
        const { el, transport } = await view();
        const before = tiles(el);
        const canvas = before[0]!.native.canvas;
        const spy = vi.spyOn(before[0]!, 'render');
        transport.event('groupcall', 'State', state({ count: 4 }));
        await flush();
        await el.updateComplete;
        await before[0]!.updateComplete;
        expect(tiles(el)[0]).toBe(before[0]);
        expect(spy).not.toHaveBeenCalled();
        expect(before[0]!.native.canvas).toBe(canvas);
        expect(before[0]!.shadowRoot!.contains(canvas)).toBe(true);
    });

    it('a tap makes a tile big over the strip, a second tap brings the grid back', async () => {
        const { el } = await view();
        const area = () => el.shadowRoot!.querySelector('.area') as HTMLElement;
        expect(area().dataset.mode).toBe('grid');
        tiles(el)[1]!.click();
        await el.updateComplete;
        expect(area().dataset.mode).toBe('focus');
        expect(el.shadowRoot!.querySelector('.main aim-call-tile')?.getAttribute('data-tile')).toBe('Mira');
        expect([...el.shadowRoot!.querySelectorAll('.strip aim-call-tile')].map((t) => t.getAttribute('data-tile'))).toEqual(['Pavel', 'self']);
        (el.shadowRoot!.querySelector('.main aim-call-tile') as HTMLElement).click();
        await el.updateComplete;
        expect(area().dataset.mode).toBe('grid');
    });

    it('the mute button marks our tile and the camera button turns the camera', async () => {
        const { el, transport } = await view();
        (el.shadowRoot!.querySelector('[data-action="mute"]') as HTMLElement).click();
        await el.updateComplete;
        const self = tiles(el).find((t) => t.self)!;
        await self.updateComplete;
        expect(self.muted).toBe(true);
        expect(self.shadowRoot!.querySelector('[data-mark="muted"]')).not.toBeNull();
        (el.shadowRoot!.querySelector('[data-action="camera"]') as HTMLElement).click();
        await flush();
        expect(transport.calls('groupcall', 'set_video').map(([a]) => a.on)).toEqual([false]);
    });

    // Issue #274: our tile a mirror for the front camera only, flipping with Switch camera.
    it('mirrors our own tile for a front camera, not a back one, and flips with the camera', async () => {
        const { el } = await view();
        const self = () => tiles(el).find((t) => t.self)!;
        const flip = () => (el.shadowRoot!.querySelector('[data-action="flip-camera"]') as HTMLElement).click();
        await self().updateComplete;
        // The default camera, its side unknown: a mirror.
        expect(self().mirror).toBe(true);
        expect(self().hasAttribute('mirror')).toBe(true);
        flip();
        await el.updateComplete;
        expect(self().mirror).toBe(true);
        flip();
        await el.updateComplete;
        await self().updateComplete;
        expect(self().mirror).toBe(false);
        expect(self().hasAttribute('mirror')).toBe(false);
        flip();
        await el.updateComplete;
        expect(self().mirror).toBe(true);
        // Nobody else's tile is ever turned.
        expect(tiles(el).filter((t) => !t.self).some((t) => t.mirror)).toBe(false);
        const css = ([(self().constructor as typeof AimCallTile).styles].flat(3) as Array<{ cssText: string }>).map((s) => s.cssText).join('');
        expect(css).toMatch(/:host\(\[mirror\]\) \.pic \{[\s\S]*?transform: scaleX\(-1\);/);
        expect(css).not.toMatch(/:host\(\[self\]\) \.pic \{[^}]*scaleX/);
    });

    it('marks a Muji call the user let go unencrypted, and no other', async () => {
        const { el, transport } = await view();
        expect(el.shadowRoot!.querySelector('[data-testid="groupcall-e2ee"]')).toBeNull();
        transport.event('groupcall', 'State', state({ unencrypted: true }));
        await flush();
        await el.updateComplete;
        const mark = el.shadowRoot!.querySelector('[data-testid="groupcall-e2ee"]')!;
        expect(mark.getAttribute('data-unencrypted')).toBe('1');
        expect(mark.textContent!.trim()).toBe('Unencrypted');
    });

    it('closes its sheet when the call is over', async () => {
        const { el, transport } = await view();
        const closed = vi.fn();
        el.addEventListener('close', closed);
        transport.event('groupcall', 'State', state({ phase: 'ended', participants: [] }));
        await flush();
        await el.updateComplete;
        expect(closed).toHaveBeenCalled();
    });
});

describe('Calls: a group call’s legs in the page', () => {
    class FakeTrack {
        enabled = true;
        readyState = 'live';
        constructor(
            readonly kind: 'audio' | 'video',
            readonly id: string,
        ) {}
        stop() {}
    }
    const Base = MediaStream as unknown as new () => object;
    class FakeStream extends Base {
        tracks: FakeTrack[];
        constructor(tracks: FakeTrack[] = []) {
            super();
            this.tracks = [...tracks];
        }
        addTrack = (t: FakeTrack) => void this.tracks.push(t);
        getTracks = () => this.tracks;
        getAudioTracks = () => this.tracks.filter((t) => t.kind === 'audio');
        getVideoTracks = () => this.tracks.filter((t) => t.kind === 'video');
    }
    class FakePc {
        static last: FakePc | null = null;
        ontrack: ((e: { track: FakeTrack }) => void) | null = null;
        onicecandidate: unknown = null;
        onconnectionstatechange: unknown = null;
        ondatachannel: unknown = null;
        constructor() {
            FakePc.last = this;
        }
        addTrack() {}
        async createOffer() {
            return { type: 'offer', sdp: '' };
        }
        async setLocalDescription() {}
        close() {}
    }

    it('finds a leg’s stream, a track by id and our camera; mutes every leg and hears them change', async () => {
        vi.stubGlobal('MediaStream', FakeStream);
        const api = new Proxy({}, { get: () => () => Promise.resolve(null) }) as unknown as TackyApi;
        const mic = new FakeTrack('audio', 'mic');
        const cam = new FakeTrack('video', 'cam');
        const eng = new Calls(api, () => undefined, {
            peerConnection: () => new FakePc() as unknown as RTCPeerConnection,
            userMedia: () => Promise.resolve(new FakeStream([mic, cam]) as unknown as MediaStream),
            legAudio: () => undefined,
        });
        const changed = vi.fn();
        eng.onLegs(changed);
        eng.setLegsMuted(true);
        eng.handle('MediaOpen', { acc: 'a@x', sid: 'leg-1', role: 'answer', video: true, ice_servers: [] });
        await new Promise((r) => setTimeout(r, 0));
        // Opened while muted: its microphone starts off.
        expect(mic.enabled).toBe(false);
        expect(eng.legLocalVideo()).not.toBeNull();
        const theirs = new FakeTrack('video', 'TR_9');
        FakePc.last!.ontrack?.({ track: theirs });
        expect(changed).toHaveBeenCalled();
        expect((eng.legStream('a@x', 'leg-1') as unknown as FakeStream).tracks).toContain(theirs);
        const one = eng.legTrack('TR_9');
        expect((one as unknown as FakeStream).tracks).toEqual([theirs]);
        expect(eng.legTrack('TR_9')).toBe(one);
        expect(eng.legTrack('nope')).toBeNull();
        eng.setLegsMuted(false);
        expect(mic.enabled).toBe(true);
        eng.setLegsCamera(false);
        expect(cam.enabled).toBe(false);
        changed.mockClear();
        eng.handle('MediaClose', { acc: 'a@x', sid: 'leg-1' });
        expect(changed).toHaveBeenCalled();
        expect(eng.legStream('a@x', 'leg-1')).toBeNull();
    });

    /** A remote-engine store whose page engine captures `mic`, and a grid on it. */
    async function pageCall(mic: FakeTrack) {
        vi.stubGlobal('MediaStream', FakeStream);
        vi.stubGlobal('RTCPeerConnection', FakePc);
        vi.stubGlobal('navigator', { ...navigator, mediaDevices: { getUserMedia: () => Promise.resolve(new FakeStream([mic])) } });
        const { transport, store } = await booted('remote');
        return { transport, store, grid: new GroupCallGrid(store) };
    }

    it('a new group call starts with the page microphone on after the last one left it muted', async () => {
        const mic = new FakeTrack('audio', 'mic');
        const { transport, store, grid } = await pageCall(mic);
        transport.event('groupcall', 'State', state({ participants: [] }));
        await flush();
        grid.toggleMute(gridKey(ACC, ROOM));
        transport.event('groupcall', 'Left', { acc: ACC, jid: ROOM, reason: 'left' });
        const other = 'other@conference.example.test';
        transport.event('groupcall', 'State', state({ jid: other, chat: other, participants: [] }));
        await flush();
        expect(grid.call(gridKey(ACC, other))?.muted).toBe(false);
        store.callEngine.handle('MediaOpen', { acc: ACC, sid: 'leg-2', role: 'answer', video: false, ice_servers: [] });
        await new Promise((r) => setTimeout(r, 0));
        expect(mic.enabled).toBe(true);
    });

    it('a voice channel that starts muted starts with the page microphone off', async () => {
        const mic = new FakeTrack('audio', 'mic');
        const { transport, store, grid } = await pageCall(mic);
        transport.event('groupcall', 'State', state({ kind: 'muxvoice', muted: true, participants: [] }));
        await flush();
        expect(grid.call(gridKey(ACC, ROOM))?.muted).toBe(true);
        store.callEngine.handle('MediaOpen', { acc: ACC, sid: 'leg-v', role: 'answer', video: false, ice_servers: [] });
        await new Promise((r) => setTimeout(r, 0));
        expect(mic.enabled).toBe(false);
    });
});

