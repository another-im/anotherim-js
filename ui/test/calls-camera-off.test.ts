import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import { TackyApi } from '../src/protocol/api.js';
import type { InboundFrame, JsonValue, OutboundFrame } from '../src/protocol/frames.js';
import type { Transport } from '../src/protocol/transport.js';
import { Calls, type Call } from '../src/state/calls.js';

/*
 * The camera where the page holds it: off lets the device go (its track
 * stopped, not only disabled), on opens the same one again onto the same
 * sender. `open()` is every camera track not stopped, whoever holds it.
 */

const ACC = 'me@example.org';
const PEER = 'bob@example.org';
const SID = 'tk-1';
const OFF_MS = 400;

const made: Track[] = [];
class Track {
    enabled = true;
    readyState: 'live' | 'ended' = 'live';
    onended: unknown = null;
    readonly id = `t${made.length}`;
    constructor(
        readonly kind: 'audio' | 'video',
        readonly settings: { deviceId?: string; facingMode?: string } = {},
        readonly what = 'device',
    ) {
        made.push(this);
    }
    stop() {
        this.readyState = 'ended';
    }
    getSettings = () => this.settings;
}
class Stream {
    constructor(public tracks: Track[] = []) {}
    getTracks = () => [...this.tracks];
    getAudioTracks = () => this.tracks.filter((t) => t.kind === 'audio');
    getVideoTracks = () => this.tracks.filter((t) => t.kind === 'video');
    addTrack = (t: Track) => void (this.tracks.includes(t) || this.tracks.push(t));
    removeTrack = (t: Track) => void (this.tracks = this.tracks.filter((x) => x !== t));
}
const open = () => made.filter((t) => t.kind === 'video' && t.what === 'device' && t.readyState === 'live');

class Line {
    mid: string | null = null;
    currentDirection: string | null = null;
    sender: { track: Track | null; replaceTrack: (t: Track | null) => Promise<void> };
    receiver: { track: Track };
    constructor(
        kind: 'audio' | 'video',
        public direction: string,
        track: Track | null,
    ) {
        this.receiver = { track: new Track(kind, {}, 'received') };
        this.sender = {
            track,
            replaceTrack: async (t) => {
                if (refuseReplace && t) throw new Error('no');
                this.sender.track = t;
            },
        };
    }
}
let refuseReplace = false;
class Pc {
    static made: Pc[] = [];
    signalingState = 'stable';
    connectionState = 'new';
    localDescription: RTCSessionDescriptionInit | null = null;
    lines: Line[] = [];
    offers = 0;
    constructor() {
        Pc.made.push(this);
    }
    addTrack(t: Track) {
        const l = new Line(t.kind, 'sendrecv', t);
        this.lines.push(l);
        return l.sender;
    }
    addTransceiver(t: Track | 'audio' | 'video', init: { direction: string }) {
        const l = new Line(typeof t === 'string' ? t : t.kind, init.direction, typeof t === 'string' ? null : t);
        this.lines.push(l);
        return l;
    }
    getTransceivers = () => this.lines;
    getSenders = () => this.lines.map((l) => l.sender);
    async createOffer() {
        this.offers++;
        return { type: 'offer' as const, sdp: `v=0\r\n${this.lines.map((l) => `m=${l.receiver.track.kind} ${l.direction}\r\n`).join('')}` };
    }
    async createAnswer() {
        return { type: 'answer' as const, sdp: `v=0\r\n${this.lines.map((l) => `m=${l.receiver.track.kind} ${l.direction}\r\n`).join('')}` };
    }
    async setLocalDescription(d: RTCSessionDescriptionInit) {
        this.localDescription = d;
        this.signalingState = d.type === 'offer' ? 'have-local-offer' : 'stable';
    }
    async setRemoteDescription(d: RTCSessionDescriptionInit) {
        // The peer's first offer has video: a line of its own where addTrack made none.
        if (d.type === 'offer' && !this.lines.some((l) => l.receiver.track.kind === 'video')) this.lines.push(new Line('video', 'recvonly', null));
        this.signalingState = d.type === 'offer' ? 'have-remote-offer' : 'stable';
    }
    close() {}
}
class StubTransport implements Transport {
    onframe: ((frame: InboundFrame) => void) | null = null;
    sent: OutboundFrame[] = [];
    async start() {}
    async stop() {}
    send(frame: OutboundFrame): void {
        this.sent.push(frame);
        if (frame[3] !== undefined) queueMicrotask(() => this.onframe?.(['result', frame[3]!, '']));
    }
    to = (name: string) => this.sent.filter((f) => f[1] === name).map((f) => f[2] as Record<string, JsonValue>);
    muted = () => this.to('set_mute').filter((a) => a.media === 'video').map((a) => Number(a.enabled ?? a.on ?? a.muted));
}

let picked = '';
let asked: MediaStreamConstraints[] = [];
/** What the next opening does; null: at once. */
let opening: ((c: MediaStreamConstraints) => Promise<unknown>) | null = null;
const device = (c: MediaStreamConstraints) => {
    const v = c.video as { deviceId?: string | { exact: string }; facingMode?: string } | boolean | undefined;
    const id = typeof v === 'object' ? (typeof v.deviceId === 'object' ? v.deviceId.exact : v.deviceId) || 'default-cam' : '';
    return new Stream([...(c.audio ? [new Track('audio')] : []), ...(v ? [new Track('video', { deviceId: id, facingMode: id === 'back' ? 'environment' : 'user' })] : [])]);
};
const settle = async (ms = 0) => void (await vi.advanceTimersByTimeAsync(ms));
const off = () => settle(OFF_MS);

async function rig() {
    const transport = new StubTransport();
    const backend = new Backend(transport, { timeoutMs: 1000 });
    await backend.start();
    let calls: Record<string, Call> = {};
    const eng = new Calls(new TackyApi(backend), (c) => (calls = c), {
        peerConnection: () => new Pc() as unknown as RTCPeerConnection,
        userMedia: async (c) => {
            asked.push(c);
            await opening?.(c);
            return device(c) as unknown as MediaStream;
        },
        displayMedia: async () => new Stream([new Track('video', {}, 'screen')]) as unknown as MediaStream,
        legAudio: () => undefined,
    });
    eng.useEngine(() => 'remote');
    eng.useInputs(() => ({ capture: '', camera: picked }));
    const ev = (name: string, args: Record<string, JsonValue> = {}, sid = SID) => eng.handle(name, { acc: ACC, sid, ...args });
    return { eng, ev, transport, call: () => calls[SID]!, calls: () => calls };
}
async function inCall(video = true) {
    const r = await rig();
    r.ev('Outgoing', { to: PEER, video });
    r.ev('MediaOpen', { role: 'offer', video, ice_servers: [] });
    await settle();
    r.ev('MediaRemote', { type: 'answer', sdp: 'v=0\r\n' });
    r.ev('Active');
    await settle();
    r.transport.sent = [];
    asked = [];
    const pc = Pc.made.at(-1)!;
    return { ...r, pc, offers: pc.offers, sender: pc.lines.find((l) => l.receiver.track.kind === 'video')?.sender };
}

beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal('MediaStream', Stream);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    made.length = 0;
    Pc.made = [];
    picked = '';
    asked = [];
    opening = null;
    refuseReplace = false;
});
afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

describe('a one-to-one call', () => {
    it('off lets the device go, black first; on opens the same one onto the same sender, with no offer', async () => {
        const r = await inCall();
        const first = r.sender!.track!;
        expect(r.call().localStream).not.toBeNull();
        r.eng.toggleCamera(SID);
        expect(first).toMatchObject({ enabled: false, readyState: 'live' });
        expect(r.transport.muted()).toHaveLength(1);
        await off();
        expect(open()).toEqual([]);
        expect(r.sender!.track).toBeNull();
        expect(r.call()).toMatchObject({ cameraOff: true, video: true, localStream: null });
        r.eng.toggleCamera(SID);
        // The peer hears of it once there is a picture.
        expect(r.transport.muted()).toHaveLength(1);
        await settle();
        expect(r.transport.muted()).toHaveLength(2);
        expect(open()).toHaveLength(1);
        expect(r.sender!.track).toBe(open()[0]);
        expect(asked).toEqual([{ audio: false, video: { deviceId: { exact: 'default-cam' }, facingMode: 'user' } }]);
        expect(r.call().localStream!.getVideoTracks()).toEqual(open());
        expect(r.pc.offers).toBe(r.offers);
        // The microphone was not touched.
        expect(made.filter((t) => t.kind === 'audio' && t.what === 'device')).toHaveLength(1);
        r.ev('MediaClose');
        expect(open()).toEqual([]);
    });

    it('off and on again at once keeps the track; an odd number of presses ends off', async () => {
        const r = await inCall();
        const first = r.sender!.track;
        for (let i = 0; i < 4; i++) r.eng.toggleCamera(SID);
        await off();
        expect(r.sender!.track).toBe(first);
        expect(first).toMatchObject({ enabled: true, readyState: 'live' });
        expect(asked).toEqual([]);
        for (let i = 0; i < 3; i++) r.eng.toggleCamera(SID);
        await off();
        expect(open()).toEqual([]);
    });

    it.each(['off again', 'the call over'])('%s while it opens: what comes is stopped', async (what) => {
        const r = await inCall();
        r.eng.toggleCamera(SID);
        await off();
        let go!: () => void;
        opening = () => new Promise<void>((ok) => (go = ok));
        r.eng.toggleCamera(SID);
        await settle();
        if (what === 'off again') r.eng.toggleCamera(SID);
        else r.ev('MediaClose');
        await off();
        go();
        await off();
        expect(open()).toEqual([]);
        expect(r.sender!.track).toBeNull();
    });

    it('not opening again is said, the camera stays off, the call goes on, and the next press takes any camera', async () => {
        const r = await inCall();
        r.eng.toggleCamera(SID);
        await off();
        r.transport.sent = [];
        opening = async () => Promise.reject(Object.assign(new Error('x'), { name: 'OverconstrainedError' }));
        r.eng.toggleCamera(SID);
        await settle();
        expect(r.call()).toMatchObject({ state: 'active', cameraOff: true, warning: 'The chosen camera or microphone is not available.' });
        expect(r.transport.muted()).toEqual([]);
        opening = null;
        r.eng.toggleCamera(SID);
        await settle();
        expect(asked.at(-1)).toEqual({ audio: false, video: { facingMode: 'user' } });
        expect(open()).toHaveLength(1);
        expect(r.call().warning).toBe('');
        // A sender that will not take it leaves none open either.
        r.eng.toggleCamera(SID);
        await off();
        refuseReplace = true;
        r.eng.toggleCamera(SID);
        await settle();
        expect(open()).toEqual([]);
        expect(r.call().cameraOff).toBe(true);
    });

    it('a camera switched while off opens nothing until it goes on, then the new one', async () => {
        const r = await inCall();
        r.eng.toggleCamera(SID);
        // Still black: not swapped either.
        picked = 'back';
        r.eng.swapInput('camera');
        await off();
        r.eng.swapInput('camera');
        await off();
        expect(asked).toEqual([]);
        expect(open()).toEqual([]);
        r.eng.toggleCamera(SID);
        await settle();
        expect(open()[0]!.settings.deviceId).toBe('back');
        r.eng.toggleCamera(SID);
        await off();
        r.eng.toggleCamera(SID);
        await settle();
        // The back one again, not the front the first asking prefers.
        expect(asked.at(-1)!.video).toEqual({ deviceId: { exact: 'back' }, facingMode: 'environment' });
    });

    it('off while another is being switched to', async () => {
        const r = await inCall();
        let go!: () => void;
        opening = () => new Promise<void>((ok) => (go = ok));
        r.eng.swapInput('camera');
        await settle();
        r.eng.toggleCamera(SID);
        await off();
        go();
        await off();
        expect(open()).toEqual([]);
    });

    it('with the screen in its place: off lets it go, on brings it back for when the share ends', async () => {
        const r = await inCall();
        r.eng.shareScreen(SID, true);
        await settle();
        const screen = r.sender!.track!;
        r.eng.toggleCamera(SID);
        await off();
        expect(open()).toEqual([]);
        expect(r.sender!.track).toBe(screen);
        expect(r.call().localStream!.getVideoTracks()).toEqual([screen]);
        r.eng.toggleCamera(SID);
        await settle();
        expect(open()).toHaveLength(1);
        expect(r.sender!.track).toBe(screen);
        r.eng.shareScreen(SID, false);
        await settle();
        expect(r.sender!.track).toBe(open()[0]);
        // And off for good while shared.
        r.eng.shareScreen(SID, true);
        await settle();
        r.eng.toggleCamera(SID);
        await off();
        r.eng.shareScreen(SID, false);
        await settle();
        expect(r.sender!.track).toBeNull();
        expect(r.call()).toMatchObject({ cameraOff: true, localStream: null });
    });

    it('added to a voice call: pressed twice while it opens leaves nothing open and offers nothing', async () => {
        const r = await inCall(false);
        let go!: () => void;
        opening = () => new Promise<void>((ok) => (go = ok));
        r.eng.toggleCamera(SID);
        await settle();
        r.eng.toggleCamera(SID);
        go();
        await off();
        expect(open()).toEqual([]);
        expect(r.pc.offers).toBe(r.offers);
        opening = null;
        r.eng.toggleCamera(SID);
        await settle();
        expect(r.pc.offers).toBe(r.offers + 1);
        // Off before the peer answered, refused then: none left either way.
        r.eng.toggleCamera(SID);
        await off();
        expect(open()).toEqual([]);
        r.eng.toggleCamera(SID);
        await settle();
        expect(open()).toHaveLength(1);
        r.ev('Renegotiated', { rejected: 1, video_local: 0, video_remote: 0 });
        await settle();
        expect(open()).toEqual([]);
        expect(r.call()).toMatchObject({ video: false, cameraOff: true });
    });

    it.each(['offer', 'answer'])('turned off while it rang (%s): the line is there, no camera was opened, and on needs no offer', async (role) => {
        const r = await rig();
        if (role === 'offer') r.ev('Outgoing', { to: PEER, video: true });
        else r.ev('Incoming', { from: PEER, video: true });
        r.eng.toggleCamera(SID);
        r.ev('MediaOpen', { role, video: true, ice_servers: [] });
        if (role === 'answer') r.ev('MediaRemote', { type: 'offer', sdp: 'v=0\r\n' });
        await settle();
        expect(asked).toEqual([{ audio: true, video: false }]);
        const pc = Pc.made.at(-1)!;
        expect(pc.localDescription!.sdp).toContain('m=video sendrecv');
        if (role === 'offer') r.ev('MediaRemote', { type: 'answer', sdp: 'v=0\r\n' });
        r.ev('Active');
        await settle();
        const offers = pc.offers;
        r.eng.toggleCamera(SID);
        await settle();
        expect(pc.lines.find((l) => l.receiver.track.kind === 'video')!.sender.track).toBe(open()[0]);
        expect(open()).toHaveLength(1);
        expect(pc.offers).toBe(offers);
    });

    it('one call\'s camera off leaves another\'s', async () => {
        const r = await inCall();
        r.ev('Outgoing', { to: 'eve@example.org', video: true }, 'tk-2');
        r.ev('MediaOpen', { role: 'offer', video: true, ice_servers: [] }, 'tk-2');
        await settle();
        expect(open()).toHaveLength(2);
        r.eng.toggleCamera(SID);
        await off();
        expect(open()).toHaveLength(1);
        expect(r.calls()['tk-2']!.localStream!.getVideoTracks()).toEqual(open());
    });
});

describe("a group call's legs", () => {
    async function legs(...sids: string[]) {
        const r = await rig();
        const add = async (sid: string, args: Record<string, JsonValue> = {}) => {
            r.ev('MediaOpen', { role: 'offer', video: true, ice_servers: [], ...args }, sid);
            await settle();
        };
        for (const s of sids) await add(s);
        return { ...r, add };
    }

    it('off lets every leg\'s camera go, on opens them, and one that comes while it is off opens none', async () => {
        const r = await legs('l1', 'l2');
        expect(open()).toHaveLength(2);
        expect(r.eng.legLocalVideo()).not.toBeNull();
        r.eng.setLegsCamera(false);
        await off();
        expect(open()).toEqual([]);
        expect(r.eng.legLocalVideo()).toBeNull();
        asked = [];
        await r.add('l3');
        expect(asked).toEqual([{ audio: true, video: false }]);
        const offers = Pc.made.map((p) => p.offers);
        r.eng.setLegsCamera(true);
        await settle();
        expect(open()).toHaveLength(3);
        expect(Pc.made.map((p) => p.offers)).toEqual(offers);
        for (const l of ['l1', 'l2', 'l3']) r.ev('MediaClose', {}, l);
        expect(open()).toEqual([]);
    });

    it('not opening again is told once, for the grid to turn it off', async () => {
        const r = await legs('l1', 'l2');
        r.eng.setLegsCamera(false);
        await off();
        const failed = vi.fn();
        r.eng.onCameraFailed(failed);
        opening = async () => Promise.reject(Object.assign(new Error('x'), { name: 'NotReadableError' }));
        r.eng.setLegsCamera(true);
        await settle();
        expect(failed.mock.calls).toEqual([[ACC, 'The camera or microphone is in use by another application.']]);
        expect(open()).toEqual([]);
    });

    it('an SFU call\'s publisher the same; joined for sound it waits for <MediaAddVideo>, and off meanwhile is off', async () => {
        const r = await legs();
        await r.add('pub', { sfu: 'publisher' });
        r.eng.setLegsCamera(false);
        await off();
        expect(open()).toEqual([]);
        r.eng.setLegsCamera(true);
        await settle();
        expect(open()).toHaveLength(1);
        r.ev('MediaClose', {}, 'pub');
        await r.add('voice', { sfu: 'publisher', video: false });
        r.eng.setLegsCamera(true);
        await settle();
        expect(open()).toEqual([]);
        r.ev('MediaAddVideo', {}, 'voice');
        r.eng.setLegsCamera(false);
        await off();
        expect(open()).toEqual([]);
        r.eng.setLegsCamera(true);
        await settle();
        expect(open()).toHaveLength(1);
    });

    it('an SFU call come back to with the camera off opens none: a blank track names the line, and the camera goes on it when turned on', async () => {
        const blank = () => new Track('video', {}, 'blank');
        vi.stubGlobal('document', { createElement: () => ({ getContext: () => null, captureStream: () => new Stream([blank()]) }) });
        try {
            const r = await legs();
            r.eng.setLegsCamera(false);
            asked = [];
            await r.add('pub', { sfu: 'publisher' });
            expect(asked).toEqual([{ audio: true, video: false }]);
            expect(open()).toEqual([]);
            const pc = Pc.made.at(-1)!;
            expect(pc.lines.map((l) => [l.receiver.track.kind, l.direction, l.sender.track?.what ?? null])).toEqual([
                ['audio', 'sendonly', 'device'],
                ['video', 'sendonly', null],
            ]);
            expect(made.filter((t) => t.what === 'blank').map((t) => t.readyState)).toEqual(['ended']);
            r.eng.setLegsCamera(true);
            await settle();
            expect(open()).toHaveLength(1);
            expect(pc.lines[1]!.sender.track).toBe(open()[0]);
            expect(pc.offers).toBe(1);
        } finally {
            vi.unstubAllGlobals();
        }
    });

    it('a microphone switched while muted stays muted', async () => {
        const r = await legs('l1');
        r.eng.setLegsMuted(true);
        r.eng.swapInput('capture');
        await settle();
        const mic = made.filter((t) => t.kind === 'audio' && t.what === 'device' && t.readyState === 'live');
        expect(mic.map((t) => t.enabled)).toEqual([false]);
    });
});
