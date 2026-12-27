import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import { TackyApi } from '../src/protocol/api.js';
import type { InboundFrame, JsonValue, OutboundFrame } from '../src/protocol/frames.js';
import type { Transport } from '../src/protocol/transport.js';
import type { EncodedStreams, FrameTransformOptions } from '../src/protocol/frame-e2ee.js';
import { Calls, MEDIA_TIMEOUT_MS, screenMsid, type Call } from '../src/state/calls.js';
import { CANNOT_CALL, Store } from '../src/state/store.js';
import type { CallRow } from '../src/protocol/model.js';

/*
 * The page's half of a call, without a browser: a fake `RTCPeerConnection`
 * that records what is done to it and a fake `getUserMedia`, driven by the
 * events the backend sends and checked against the notifies it gets back.
 * The contract under test is the one `calls.tcl`'s "Media engine" block
 * states, so a change on either side that breaks it shows up here or in
 * `test_calls_remote.tcl` -- the two suites are the two ends of one seam.
 */

// -- fakes -------------------------------------------------------------------

class FakeTrack {
    enabled = true;
    stopped = false;
    contentHint = '';
    onended: (() => void) | null = null;
    static #n = 0;
    id = `track-${++FakeTrack.#n}`;
    constructor(readonly kind: 'audio' | 'video') {}
    stop() {
        this.stopped = true;
    }
}

class FakeMediaStream {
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
    removeTrack(t: FakeTrack) {
        this.tracks = this.tracks.filter((x) => x !== t);
    }
}

class FakePeerConnection {
    static made: FakePeerConnection[] = [];
    /** Every method called, in order, with its first argument. */
    log: Array<[string, unknown]> = [];
    localDescription: RTCSessionDescriptionInit | null = null;
    connectionState: RTCPeerConnectionState = 'new';
    onicecandidate: ((e: { candidate: { candidate: string; sdpMid: string | null } | null }) => void) | null = null;
    onconnectionstatechange: (() => void) | null = null;
    ontrack: ((e: { track: FakeTrack }) => void) | null = null;
    /** Set to make `setRemoteDescription` throw. */
    rejectRemote = '';
    closed = false;

    constructor(readonly config: RTCConfiguration) {
        FakePeerConnection.made.push(this);
    }
    addTrack(track: FakeTrack, stream: FakeMediaStream) {
        this.log.push(['addTrack', { track, stream }]);
    }
    /** The tracks on lines that send, for the offer's a=msid lines. */
    senders: Array<{ track: FakeTrack | null }> = [];
    addTransceiver(track: FakeTrack, init: RTCRtpTransceiverInit) {
        this.log.push(['addTransceiver', { track, direction: init.direction }]);
        const sender = { track };
        this.senders.push(sender);
        return { sender, mid: null };
    }
    /** What the browser received (an SFU subscriber's tracks), for getTransceivers. */
    receivers: Array<{ track: FakeTrack | null }> = [];
    getTransceivers() {
        return [
            ...this.senders.map((sender) => ({ sender, receiver: { track: null } })),
            ...this.receivers.map((receiver) => ({ sender: { track: null }, receiver })),
        ];
    }
    removeTrack(sender: { track: FakeTrack | null }) {
        this.log.push(['removeTrack', sender.track]);
        sender.track = null;
    }
    async createOffer(options?: RTCOfferOptions) {
        this.log.push(['createOffer', options]);
        const msids = this.senders.filter((x) => x.track).map((x) => `a=msid:S ${x.track!.id}\r\n`);
        return { type: 'offer' as const, sdp: `v=0\r\no=offer\r\n${msids.join('')}` };
    }
    async createAnswer() {
        this.log.push(['createAnswer', undefined]);
        return { type: 'answer' as const, sdp: 'v=0\r\no=answer\r\n' };
    }
    async setLocalDescription(d: RTCSessionDescriptionInit) {
        this.log.push(['setLocalDescription', d.type]);
        this.localDescription = d;
    }
    async setRemoteDescription(d: RTCSessionDescriptionInit) {
        this.log.push(['setRemoteDescription', d]);
        if (this.rejectRemote) throw new Error(this.rejectRemote);
    }
    async addIceCandidate(c: RTCIceCandidateInit) {
        this.log.push(['addIceCandidate', c]);
    }
    close() {
        this.closed = true;
        this.log.push(['close', undefined]);
    }
    async getStats() {
        return new Map([['T', { id: 'T', type: 'transport', dtlsState: 'connected' }]]);
    }
    /** The browser reporting a state. */
    state(s: RTCPeerConnectionState) {
        this.connectionState = s;
        this.onconnectionstatechange?.();
    }
    calls(name: string) {
        return this.log.filter(([n]) => n === name).map(([, a]) => a);
    }
}

/**
 * The chat list the stub answers with: whom the store may ring. Pavel has
 * a Jingle-capable client online; Nadia is on a text-only one.
 */
const CHATS: JsonValue = [
    { jid: 'pavel@example.test', name: 'Pavel', source: 'roster', last_activity: 2, callable: true },
    { jid: 'p@x', name: 'P', source: 'roster', last_activity: 1, callable: true },
    { jid: 'nadia@example.test', name: 'Nadia', source: 'roster', last_activity: 0, callable: false },
];

/** Records every frame and answers the tokened ones. */
class StubTransport implements Transport {
    sent: OutboundFrame[] = [];
    engine = 'remote';
    rows: JsonValue = [];
    #onFrame: ((f: InboundFrame) => void) | null = null;
    #sid = 0;
    /** Set to hold each `calls start` (its <Outgoing> and its reply) until `releaseStarts`. */
    holdStarts = false;
    #held: Array<() => void> = [];
    releaseStarts() {
        for (const go of this.#held.splice(0)) go();
    }

    async start(onFrame: (f: InboundFrame) => void) {
        this.#onFrame = onFrame;
    }
    async stop() {
        this.#onFrame = null;
    }
    send(frame: OutboundFrame) {
        this.sent.push(frame);
        const [module, method, args, token] = frame as [string, string, Record<string, JsonValue>, number | undefined];
        if (token === undefined) return;
        let result: JsonValue = null;
        switch (`${module}.${method}`) {
            case 'calls.start': {
                const sid = `tk-${++this.#sid}`;
                // The event precedes the reply, as it does in the backend.
                const go = () => {
                    this.emit('calls', 'Outgoing', { acc: args.acc, sid, to: args.to });
                    this.#onFrame?.(['result', token, sid]);
                };
                if (this.holdStarts) this.#held.push(go);
                else {
                    this.emit('calls', 'Outgoing', { acc: args.acc, sid, to: args.to });
                    queueMicrotask(() => this.#onFrame?.(['result', token, sid]));
                }
                return;
            }
            case 'audio.engine':
                result = this.engine;
                break;
            case 'calls.list':
                result = this.rows;
                break;
            case 'account.list':
                result = ['ann@example.test'];
                break;
            case 'storage.status':
                result = 'plaintext';
                break;
            case 'setting.get':
                result = '';
                break;
            case 'chatlist.get':
                result = CHATS;
                break;
            case 'roster.get':
                result = [];
                break;
            default:
                result = null;
        }
        queueMicrotask(() => this.#onFrame?.(['result', token, result]));
    }
    emit(module: string, name: string, args: Record<string, JsonValue>) {
        this.#onFrame?.(['event', module, name, args]);
    }
    notifies(module: string, method: string): Array<Record<string, unknown>> {
        return this.sent
            .filter((f) => f[0] === module && f[1] === method && f[3] === undefined)
            .map((f) => f[2] as Record<string, unknown>);
    }
}

// -- harness -----------------------------------------------------------------

let media: FakeMediaStream;
let denyMedia = '';
/** Set to make the peer-connection constructor throw, every time... */
let refusePc = '';
/** ...or only when the configuration names ICE servers. */
let refuseServers = '';

function userMedia(constraints: MediaStreamConstraints): Promise<MediaStream> {
    if (denyMedia) return Promise.reject(new Error(denyMedia));
    media = new FakeMediaStream();
    media.addTrack(new FakeTrack('audio'));
    if (constraints.video) media.addTrack(new FakeTrack('video'));
    return Promise.resolve(media as unknown as MediaStream);
}

async function engine() {
    const transport = new StubTransport();
    const backend = new Backend(transport, { timeoutMs: 1000 });
    await backend.start();
    const api = new TackyApi(backend);
    let calls: Record<string, Call> = {};
    const eng = new Calls(api, (c) => (calls = c), {
        peerConnection: (cfg) => {
            if (refusePc) throw new Error(refusePc);
            if (refuseServers && (cfg.iceServers?.length ?? 0) > 0) throw new Error(refuseServers);
            return new FakePeerConnection(cfg) as unknown as RTCPeerConnection;
        },
        userMedia,
    });
    backend.on('calls', null, (args, _m, name) => eng.handle(name, args));
    return { transport, api, eng, calls: () => calls, backend };
}

/** Let the engine's promise chain run down. */
const settle = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => {
    FakePeerConnection.made = [];
    denyMedia = '';
    refusePc = '';
    refuseServers = '';
    vi.stubGlobal('MediaStream', FakeMediaStream);
});

afterEach(() => vi.unstubAllGlobals());

const ACC = 'ann@example.test';
const OFFER_SDP = 'v=0\r\no=- 1 1 IN IP4 0.0.0.0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\na=mid:0\r\n';

describe('an outgoing call', () => {
    it('is a card from <Outgoing>, and rings on <Ringing>', async () => {
        const { transport, eng, calls } = await engine();
        const sid = await eng.start(ACC, 'pavel@example.test');
        expect(calls()[sid]).toMatchObject({ peer: 'pavel@example.test', direction: 'outgoing', state: 'calling' });
        expect(transport.sent[0]).toEqual(['calls', 'start', { acc: ACC, to: 'pavel@example.test', video: 0 }, 1]);
        transport.emit('calls', 'Ringing', { acc: ACC, sid });
        expect(calls()[sid]?.state).toBe('ringing');
    });

    it('opens a peer connection on <MediaOpen> and sends back an offer', async () => {
        const { transport, eng, calls } = await engine();
        const sid = await eng.start(ACC, 'pavel@example.test');
        transport.emit('calls', 'MediaOpen', {
            acc: ACC,
            sid,
            role: 'offer',
            video: false,
            ice_servers: [
                { urls: 'stun:stun.example.test:3478', username: '', credential: '' },
                { urls: 'turn:turn.example.test:3478?transport=udp', username: 'u', credential: 'p/ss=' },
            ],
        });
        await settle();
        const pc = FakePeerConnection.made[0]!;
        // Credentials only where there are some: a stun entry with empty
        // strings would be rejected by the browser.
        expect(pc.config.iceServers).toEqual([
            { urls: 'stun:stun.example.test:3478' },
            { urls: 'turn:turn.example.test:3478?transport=udp', username: 'u', credential: 'p/ss=' },
        ]);
        expect(pc.calls('addTrack')).toHaveLength(1);
        expect(pc.log.map(([n]) => n)).toEqual(['addTrack', 'createOffer', 'setLocalDescription']);
        expect(transport.notifies('calls', 'local_description')).toEqual([
            { acc: ACC, sid, sdp: 'v=0\r\no=offer\r\n', type: 'offer' },
        ]);
        expect(calls()[sid]).toMatchObject({ state: 'connecting', video: false, localStream: null });
    });

    it('trickles each candidate under its mid, and never the end marker', async () => {
        const { transport, eng } = await engine();
        const sid = await eng.start(ACC, 'pavel@example.test');
        transport.emit('calls', 'MediaOpen', { acc: ACC, sid, role: 'offer', video: false, ice_servers: [] });
        await settle();
        const pc = FakePeerConnection.made[0]!;
        pc.onicecandidate?.({ candidate: { candidate: 'candidate:1 1 udp 1 192.0.2.1 5000 typ host', sdpMid: '0' } });
        pc.onicecandidate?.({ candidate: null });
        expect(transport.notifies('calls', 'local_candidate')).toEqual([
            { acc: ACC, sid, candidate: 'candidate:1 1 udp 1 192.0.2.1 5000 typ host', mid: '0' },
        ]);
    });

    it('applies the answer without answering it', async () => {
        const { transport, eng } = await engine();
        const sid = await eng.start(ACC, 'pavel@example.test');
        transport.emit('calls', 'MediaOpen', { acc: ACC, sid, role: 'offer', video: false, ice_servers: [] });
        transport.emit('calls', 'MediaRemote', { acc: ACC, sid, type: 'answer', sdp: OFFER_SDP });
        await settle();
        const pc = FakePeerConnection.made[0]!;
        expect(pc.calls('setRemoteDescription')).toEqual([{ type: 'answer', sdp: OFFER_SDP }]);
        expect(transport.notifies('calls', 'local_description').map((n) => n.type)).toEqual(['offer']);
    });

    it('reports the connection state, and <Active> starts the clock', async () => {
        const { transport, eng, calls } = await engine();
        const sid = await eng.start(ACC, 'pavel@example.test');
        transport.emit('calls', 'MediaOpen', { acc: ACC, sid, role: 'offer', video: false, ice_servers: [] });
        await settle();
        FakePeerConnection.made[0]!.state('connecting');
        FakePeerConnection.made[0]!.state('connected');
        expect(transport.notifies('calls', 'media_state').map((n) => n.state)).toEqual(['connecting', 'connected']);
        transport.emit('calls', 'Active', { acc: ACC, sid });
        expect(calls()[sid]?.state).toBe('active');
        expect(calls()[sid]?.startedAt).toBeGreaterThan(0);
    });

    it('carries video when asked, and shows the camera as the self-view', async () => {
        const { transport, eng, calls } = await engine();
        const sid = await eng.start(ACC, 'pavel@example.test', true);
        expect(transport.sent[0]?.[2]).toMatchObject({ video: 1 });
        transport.emit('calls', 'MediaOpen', { acc: ACC, sid, role: 'offer', video: true, ice_servers: [] });
        await settle();
        expect(FakePeerConnection.made[0]!.calls('addTrack')).toHaveLength(2);
        expect(calls()[sid]?.localStream).toBe(media as unknown as MediaStream);
        expect(calls()[sid]?.video).toBe(true);
    });
});

describe('an incoming call', () => {
    async function ringing() {
        const h = await engine();
        h.transport.emit('calls', 'Incoming', { acc: ACC, sid: 'tk-in', from: 'pavel@example.test', video: true });
        return h;
    }

    it('rings with the video flag the propose carried', async () => {
        const { calls } = await ringing();
        expect(calls()['tk-in']).toMatchObject({ direction: 'incoming', state: 'ringing', video: true });
    });

    it('accept tells the backend and moves to connecting', async () => {
        const { transport, eng, calls } = await ringing();
        eng.accept('tk-in');
        expect(transport.notifies('calls', 'accept')).toEqual([{ acc: ACC, sid: 'tk-in' }]);
        expect(calls()['tk-in']?.state).toBe('connecting');
    });

    it('reject tells the backend, and <Ended> ends the card', async () => {
        const { transport, eng, calls } = await ringing();
        eng.reject('tk-in');
        expect(transport.notifies('calls', 'reject')).toEqual([{ acc: ACC, sid: 'tk-in', reason: 'decline' }]);
        transport.emit('calls', 'Ended', { acc: ACC, sid: 'tk-in' });
        expect(calls()['tk-in']?.state).toBe('ended');
    });

    it("of two calls that crossed, the dropped one's card goes at once and the other's stays (issue #279)", async () => {
        const { transport, calls } = await ringing();
        transport.emit('calls', 'Outgoing', { acc: ACC, sid: 'tk-out', to: 'pavel@another.im', video: false });
        transport.emit('calls', 'Ended', { acc: ACC, sid: 'tk-out', outcome: 'unanswered', direction: 'out', reason: 'tie-break' });
        expect(Object.keys(calls())).toEqual(['tk-in']);
        expect(calls()['tk-in']?.state).toBe('ringing');
    });

    it('answers the offer in order: devices, remote offer, candidates, answer', async () => {
        const { transport } = await ringing();
        // The three arrive in one burst, as the backend drains its buffer.
        transport.emit('calls', 'MediaOpen', { acc: ACC, sid: 'tk-in', role: 'answer', video: true, ice_servers: [] });
        transport.emit('calls', 'MediaRemote', { acc: ACC, sid: 'tk-in', type: 'offer', sdp: OFFER_SDP });
        transport.emit('calls', 'MediaCandidate', { acc: ACC, sid: 'tk-in', mid: '0', candidate: 'candidate:7 1 udp 1 192.0.2.7 7777 typ host' });
        await settle();
        const pc = FakePeerConnection.made[0]!;
        expect(pc.log.map(([n]) => n)).toEqual([
            'addTrack',
            'addTrack',
            'setRemoteDescription',
            'createAnswer',
            'setLocalDescription',
            'addIceCandidate',
        ]);
        expect(pc.calls('addIceCandidate')).toEqual([
            { candidate: 'candidate:7 1 udp 1 192.0.2.7 7777 typ host', sdpMid: '0' },
        ]);
        expect(transport.notifies('calls', 'local_description')).toEqual([
            { acc: ACC, sid: 'tk-in', sdp: 'v=0\r\no=answer\r\n', type: 'answer' },
        ]);
    });

    it('hands the remote stream to the card as tracks arrive', async () => {
        const { transport, calls } = await ringing();
        transport.emit('calls', 'MediaOpen', { acc: ACC, sid: 'tk-in', role: 'answer', video: true, ice_servers: [] });
        await settle();
        FakePeerConnection.made[0]!.ontrack?.({ track: new FakeTrack('audio') });
        const stream = calls()['tk-in']?.remoteStream as unknown as FakeMediaStream;
        expect(stream.getTracks()).toHaveLength(1);
    });
});

describe('when the page cannot do its half', () => {
    // B2 17a: a web caller with no device got the peer's proceed and never
    // sent session-initiate -- the browser's getUserMedia never settled, so
    // nothing reached the backend and the call hung at "connecting".
    it('a getUserMedia that never settles is reported as mediaFailed after MEDIA_TIMEOUT_MS', async () => {
        let late: FakeMediaStream | null = null;
        let resolveLate: (m: MediaStream) => void = () => undefined;
        const transport = new StubTransport();
        const backend = new Backend(transport, { timeoutMs: 1000 });
        await backend.start();
        const api = new TackyApi(backend);
        const eng = new Calls(api, () => undefined, {
            peerConnection: (cfg) => new FakePeerConnection(cfg) as unknown as RTCPeerConnection,
            userMedia: () => new Promise<MediaStream>((r) => (resolveLate = r)),
        });
        backend.on('calls', null, (args, _m, name) => eng.handle(name, args));
        const sid = await eng.start(ACC, 'pavel@example.test');
        vi.useFakeTimers();
        try {
            transport.emit('calls', 'MediaOpen', { acc: ACC, sid, role: 'offer', video: false, ice_servers: [] });
            await vi.advanceTimersByTimeAsync(MEDIA_TIMEOUT_MS - 1);
            expect(transport.notifies('calls', 'media_failed')).toEqual([]);
            await vi.advanceTimersByTimeAsync(1);
            expect(transport.notifies('calls', 'media_failed')).toEqual([
                { acc: ACC, sid, reason: 'The microphone did not open in time.' },
            ]);
            expect(transport.notifies('calls', 'local_description')).toEqual([]);
            // A device that turns up after all is let go, not left recording.
            late = new FakeMediaStream();
            late.addTrack(new FakeTrack('audio'));
            resolveLate(late as unknown as MediaStream);
            await vi.advanceTimersByTimeAsync(0);
            expect(late.tracks[0]!.stopped).toBe(true);
            expect(FakePeerConnection.made[0]!.log.filter(([m]) => m === 'addTrack')).toEqual([]);
        } finally {
            vi.useRealTimers();
        }
    });

    it('no device (NotFoundError) and an impossible device (OverconstrainedError) are mediaFailed with the plain reason', async () => {
        for (const [name, reason] of [
            ['NotFoundError', 'No microphone was found.'],
            ['OverconstrainedError', 'The chosen microphone is not available.'],
        ] as const) {
            const transport = new StubTransport();
            const backend = new Backend(transport, { timeoutMs: 1000 });
            await backend.start();
            const eng = new Calls(new TackyApi(backend), () => undefined, {
                peerConnection: (cfg) => new FakePeerConnection(cfg) as unknown as RTCPeerConnection,
                userMedia: () => Promise.reject(Object.assign(new Error('x'), { name })),
            });
            backend.on('calls', null, (args, _m, n) => eng.handle(n, args));
            const sid = await eng.start(ACC, 'pavel@example.test');
            transport.emit('calls', 'MediaOpen', { acc: ACC, sid, role: 'offer', video: false, ice_servers: [] });
            await settle();
            expect(transport.notifies('calls', 'media_failed')).toEqual([{ acc: ACC, sid, reason }]);
        }
    });

    it('a microphone permission query that never answers does not stop the call being placed', async () => {
        const transport = new StubTransport();
        const backend = new Backend(transport, { timeoutMs: 60_000 });
        await backend.start();
        const eng = new Calls(new TackyApi(backend), () => undefined, {
            peerConnection: (cfg) => new FakePeerConnection(cfg) as unknown as RTCPeerConnection,
            userMedia,
            micPermission: () => new Promise(() => undefined),
        });
        vi.useFakeTimers();
        try {
            let placed: string | null | undefined;
            void eng.place(ACC, 'pavel@example.test', false, true).then((s) => (placed = s));
            await vi.advanceTimersByTimeAsync(MEDIA_TIMEOUT_MS);
            expect(placed).toBeTruthy();
        } finally {
            vi.useRealTimers();
        }
    });

    it('a refused microphone is reported as mediaFailed, and no offer goes out', async () => {
        const { transport, eng } = await engine();
        denyMedia = 'Permission denied';
        const sid = await eng.start(ACC, 'pavel@example.test');
        transport.emit('calls', 'MediaOpen', { acc: ACC, sid, role: 'offer', video: false, ice_servers: [] });
        await settle();
        expect(transport.notifies('calls', 'media_failed')).toEqual([
            { acc: ACC, sid, reason: 'microphone unavailable: Permission denied' },
        ]);
        expect(transport.notifies('calls', 'local_description')).toEqual([]);
    });

    it('a browser that refuses to make a peer connection is reported, and nothing throws', async () => {
        const { transport, eng, calls } = await engine();
        refusePc = 'NS_ERROR_UNEXPECTED';
        const sid = await eng.start(ACC, 'pavel@example.test');
        transport.emit('calls', 'MediaOpen', { acc: ACC, sid, role: 'offer', video: false, ice_servers: [] });
        await settle();
        expect(transport.notifies('calls', 'media_failed')).toEqual([
            { acc: ACC, sid, reason: 'peer connection unavailable: NS_ERROR_UNEXPECTED' },
        ]);
        expect(FakePeerConnection.made).toEqual([]);
        // The card waits for the backend's <Failed>, as every other failure does.
        expect(calls()[sid]?.state).toBe('connecting');
    });

    it('an ICE server the browser objects to is dropped, and the call goes on without it', async () => {
        const { transport, eng } = await engine();
        refuseServers = 'InvalidAccessError';
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        const sid = await eng.start(ACC, 'pavel@example.test');
        transport.emit('calls', 'MediaOpen', {
            acc: ACC, sid, role: 'offer', video: false,
            ice_servers: [{ urls: 'turn:turn.example.test:3478', username: 'u', credential: 'c' }],
        });
        await settle();
        expect(transport.notifies('calls', 'media_failed')).toEqual([]);
        expect(FakePeerConnection.made).toHaveLength(1);
        expect(FakePeerConnection.made[0]!.config.iceServers).toEqual([]);
        expect(transport.notifies('calls', 'local_description')).toHaveLength(1);
        expect(warn).toHaveBeenCalledOnce();
        warn.mockRestore();
    });

    it('names the camera when video was asked for', async () => {
        const { transport, eng } = await engine();
        denyMedia = 'NotFoundError';
        const sid = await eng.start(ACC, 'pavel@example.test', true);
        transport.emit('calls', 'MediaOpen', { acc: ACC, sid, role: 'offer', video: true, ice_servers: [] });
        await settle();
        expect(transport.notifies('calls', 'media_failed')[0]?.reason).toBe('camera or microphone unavailable: NotFoundError');
    });

    it('an offer the browser rejects is reported, not swallowed', async () => {
        const { transport } = await engine();
        transport.emit('calls', 'Incoming', { acc: ACC, sid: 'tk-in', from: 'pavel@example.test', video: false });
        transport.emit('calls', 'MediaOpen', { acc: ACC, sid: 'tk-in', role: 'answer', video: false, ice_servers: [] });
        await settle();
        FakePeerConnection.made[0]!.rejectRemote = 'Failed to parse SessionDescription';
        transport.emit('calls', 'MediaRemote', { acc: ACC, sid: 'tk-in', type: 'offer', sdp: 'garbage' });
        await settle();
        expect(transport.notifies('calls', 'media_failed')).toEqual([
            { acc: ACC, sid: 'tk-in', reason: 'remote offer rejected: Failed to parse SessionDescription' },
        ]);
    });

    it('<Failed> ends the card with the reason and closes the peer connection', async () => {
        const { transport, eng, calls } = await engine();
        const sid = await eng.start(ACC, 'pavel@example.test');
        transport.emit('calls', 'MediaOpen', { acc: ACC, sid, role: 'offer', video: false, ice_servers: [] });
        await settle();
        transport.emit('calls', 'Failed', { acc: ACC, sid, reason: 'media path failed (ICE/DTLS)' });
        transport.emit('calls', 'MediaClose', { acc: ACC, sid });
        expect(calls()[sid]).toMatchObject({ state: 'failed', endedReason: 'media path failed (ICE/DTLS)' });
        expect(FakePeerConnection.made[0]!.closed).toBe(true);
    });

    it('a connected call the peer ends naming a fault is failed, with the reason, not hung up (libtacky v1.0.0-alpha8)', async () => {
        const { transport, eng, calls } = await engine();
        const sid = await eng.start(ACC, 'pavel@example.test');
        transport.emit('calls', 'MediaOpen', { acc: ACC, sid, role: 'offer', video: false, ice_servers: [] });
        await settle();
        transport.emit('calls', 'Active', { acc: ACC, sid });
        transport.emit('calls', 'Failed', { acc: ACC, sid, reason: 'the peer reported connectivity-error' });
        transport.emit('calls', 'MediaClose', { acc: ACC, sid });
        // An <Ended> behind it does not turn the failure into a hang-up.
        transport.emit('calls', 'Ended', { acc: ACC, sid });
        expect(calls()[sid]).toMatchObject({ state: 'failed', endedReason: 'the peer reported connectivity-error' });
    });
});

describe("a group call's leg", () => {
    it('plays the remote stream on a sink of its own, and lets it go on close (B2 item 8)', async () => {
        const fed: Array<[string, unknown]> = [];
        const transport = new StubTransport();
        const backend = new Backend(transport, { timeoutMs: 1000 });
        await backend.start();
        let calls: Record<string, Call> = {};
        const eng = new Calls(new TackyApi(backend), (c) => (calls = c), {
            peerConnection: (cfg) => new FakePeerConnection(cfg) as unknown as RTCPeerConnection,
            userMedia,
            legAudio: (key, remote) => fed.push([key, remote]),
        });
        backend.on('calls', null, (args, _m, name) => eng.handle(name, args));
        // A leg: no <Outgoing>/<Incoming>, straight to the page's pc.
        transport.emit('calls', 'MediaOpen', { acc: ACC, sid: 'leg-1', role: 'answer', video: false, ice_servers: [], participant: 'mira@x' });
        await settle();
        const pc = FakePeerConnection.made[0]!;
        pc.ontrack?.({ track: new FakeTrack('audio') });
        expect(calls['leg-1']).toBeUndefined();
        expect(fed).toHaveLength(1);
        expect(fed[0]![0]).toBe('leg-1');
        expect((fed[0]![1] as unknown as FakeMediaStream).getAudioTracks()).toHaveLength(1);
        transport.emit('calls', 'MediaClose', { acc: ACC, sid: 'leg-1' });
        expect(pc.closed).toBe(true);
        expect(fed[1]).toEqual(['leg-1', null]);
    });

    it('a one-to-one call keeps its card stream and never touches the leg sink', async () => {
        const fed: unknown[] = [];
        const transport = new StubTransport();
        const backend = new Backend(transport, { timeoutMs: 1000 });
        await backend.start();
        let calls: Record<string, Call> = {};
        const eng = new Calls(new TackyApi(backend), (c) => (calls = c), {
            peerConnection: (cfg) => new FakePeerConnection(cfg) as unknown as RTCPeerConnection,
            userMedia,
            legAudio: (key, remote) => fed.push([key, remote]),
        });
        backend.on('calls', null, (args, _m, name) => eng.handle(name, args));
        const sid = await eng.start(ACC, 'pavel@example.test');
        transport.emit('calls', 'MediaOpen', { acc: ACC, sid, role: 'offer', video: false, ice_servers: [] });
        await settle();
        FakePeerConnection.made[0]!.ontrack?.({ track: new FakeTrack('audio') });
        expect(calls[sid]?.remoteStream).not.toBeNull();
        transport.emit('calls', 'MediaClose', { acc: ACC, sid });
        expect(fed).toEqual([]);
    });
});


describe("an SFU call's legs (MatrixRTC, <MediaOpen> -sfu)", () => {
    /** The camera refused while set (a user who said no, no device). */
    let deny = false;
    let engine: Calls | null = null;
    async function legs() {
        const asked: MediaStreamConstraints[] = [];
        const transport = new StubTransport();
        const backend = new Backend(transport, { timeoutMs: 1000 });
        await backend.start();
        const eng = new Calls(new TackyApi(backend), () => undefined, {
            peerConnection: (cfg) => new FakePeerConnection(cfg) as unknown as RTCPeerConnection,
            userMedia: (c) => {
                asked.push(c);
                if (deny && c.video) return Promise.reject(new Error('Permission denied'));
                return userMedia(c);
            },
            legAudio: () => undefined,
        });
        engine = eng;
        backend.on('calls', null, (args, _m, name) => eng.handle(name, args));
        return { transport, asked };
    }

    it('the publisher sends our microphone and camera on sendonly lines and offers', async () => {
        const { transport, asked } = await legs();
        transport.emit('calls', 'MediaOpen', { acc: ACC, sid: 'pub', role: 'offer', video: true, ice_servers: [], sfu: 'publisher' });
        await settle();
        const pc = FakePeerConnection.made[0]!;
        expect(asked).toHaveLength(1);
        expect(pc.calls('addTrack')).toEqual([]);
        expect(pc.calls('addTransceiver').map((a) => [(a as { track: FakeTrack }).track.kind, (a as { direction: string }).direction])).toEqual([
            ['audio', 'sendonly'],
            ['video', 'sendonly'],
        ]);
        expect(transport.notifies('calls', 'local_description')).toHaveLength(1);
    });

    it('the subscriber reports each track it receives (calls media_track) with its mid', async () => {
        const { transport } = await legs();
        transport.emit('calls', 'MediaOpen', { acc: ACC, sid: 'sub', role: 'answer', video: false, ice_servers: [], sfu: 'subscriber' });
        await settle();
        const pc = FakePeerConnection.made[0]!;
        const track = Object.assign(new FakeTrack('video'), { id: 'TR_v' });
        (pc.ontrack as unknown as (e: object) => void)({ track, transceiver: { mid: '3' } });
        expect(transport.sent.filter((f) => f[0] === 'calls' && f[1] === 'media_track').map((f) => f[2])).toEqual([
            { acc: ACC, sid: 'sub', track: 'TR_v', kind: 'video', mid: '3' },
        ]);
    });

    it('the publisher asked to restart offers again under new ICE credentials with all it sends; the subscriber never does', async () => {
        const { transport } = await legs();
        for (const [sid, role, sfu] of [['pub', 'offer', 'publisher'], ['sub', 'answer', 'subscriber']]) {
            transport.emit('calls', 'MediaOpen', { acc: ACC, sid, role, video: false, ice_servers: [], sfu });
            await settle();
            transport.emit('calls', 'MediaRestartIce', { acc: ACC, sid });
            await settle();
        }
        const [pub, sub] = FakePeerConnection.made;
        expect(pub!.calls('createOffer')).toEqual([undefined, { iceRestart: true }]);
        expect(pub!.calls('addTransceiver')).toHaveLength(1);
        expect(sub!.calls('createOffer')).toEqual([]);
        expect(transport.notifies('calls', 'local_description').map((d) => [d.sid, d.type])).toEqual([
            ['pub', 'offer'],
            ['pub', 'offer'],
        ]);
    });

    it('<MediaAddVideo> puts our camera on the publisher on a sendonly line and offers again', async () => {
        const { transport, asked } = await legs();
        transport.emit('calls', 'MediaOpen', { acc: ACC, sid: 'pub', role: 'offer', video: false, ice_servers: [], sfu: 'publisher' });
        await settle();
        transport.emit('calls', 'MediaAddVideo', { acc: ACC, sid: 'pub' });
        await settle();
        const pc = FakePeerConnection.made[0]!;
        expect(asked.map((c) => Boolean(c.video))).toEqual([false, true]);
        expect(pc.calls('addTransceiver').map((a) => [(a as { track: FakeTrack }).track.kind, (a as { direction: string }).direction])).toEqual([
            ['audio', 'sendonly'],
            ['video', 'sendonly'],
        ]);
        expect(transport.notifies('calls', 'local_description').map((d) => d.type)).toEqual(['offer', 'offer']);
    });

    it('<MediaAddVideo> with a camera that will not open adds no line and tells who listens', async () => {
        const { transport } = await legs();
        transport.emit('calls', 'MediaOpen', { acc: ACC, sid: 'pub', role: 'offer', video: false, ice_servers: [], sfu: 'publisher' });
        await settle();
        const pc = FakePeerConnection.made[0]!;
        const failed: string[] = [];
        engine!.onCameraFailed((acc, why) => failed.push(`${acc}: ${why}`));
        deny = true;
        transport.emit('calls', 'MediaAddVideo', { acc: ACC, sid: 'pub' });
        await settle();
        deny = false;
        expect(failed).toEqual([`${ACC}: Permission denied`]);
        expect(pc.calls('addTransceiver').map((a) => (a as { track: FakeTrack }).track.kind)).toEqual(['audio']);
    });

    /** An engine whose frame transforms the test records (frame-e2ee.ts's attach); `can` false: a page without RTCRtpScriptTransform. */
    async function framed(can = true) {
        const transport = new StubTransport();
        const backend = new Backend(transport, { timeoutMs: 1000 });
        await backend.start();
        const attached: Array<[unknown, FrameTransformOptions]> = [];
        const eng = new Calls(new TackyApi(backend), () => undefined, {
            peerConnection: (cfg) => new FakePeerConnection(cfg) as unknown as RTCPeerConnection,
            userMedia,
            displayMedia: () => {
                const st = new FakeMediaStream();
                st.addTrack(new FakeTrack('video'));
                return Promise.resolve(st as unknown as MediaStream);
            },
            legAudio: () => undefined,
            frameTransform: (target, o) => {
                if (!can) return false;
                attached.push([target, o]);
                return true;
            },
        });
        backend.on('calls', null, (args, _m, name) => eng.handle(name, args));
        return { transport, attached };
    }

    it('<MediaFrameTransform> puts the publisher\'s lines, and those added later, through the worker\'s transform (direction 0, their kind)', async () => {
        const { transport, attached } = await framed();
        transport.emit('calls', 'MediaOpen', { acc: ACC, sid: 'pub', role: 'offer', video: false, ice_servers: [], sfu: 'publisher' });
        transport.emit('calls', 'MediaFrameTransform', { acc: ACC, sid: 'pub', fn: 17, ctx: 4096 });
        await settle();
        const pc = FakePeerConnection.made[0]!;
        // Before the first offer: nothing goes out in the clear.
        const first = attached.map(([, o]) => o);
        expect(first).toEqual([{ fn: 17, ctx: 4096, direction: 0, track: '', kind: 1 }]);
        expect(pc.log.findIndex(([m]) => m === 'createOffer')).toBeGreaterThan(-1);
        transport.emit('calls', 'MediaAddScreen', { acc: ACC, sid: 'pub' });
        await settle();
        expect(attached.map(([, o]) => [o.direction, o.kind])).toEqual([
            [0, 1],
            [0, 2],
        ]);
        // Each once: another offer attaches nothing again.
        transport.emit('calls', 'MediaAddVideo', { acc: ACC, sid: 'pub' });
        await settle();
        expect(attached).toHaveLength(3);
    });

    it('<MediaFrameTransform> on the subscriber decrypts each received track under the id it was reported by (direction 1)', async () => {
        const { transport, attached } = await framed();
        transport.emit('calls', 'MediaOpen', { acc: ACC, sid: 'sub', role: 'answer', video: false, ice_servers: [], sfu: 'subscriber' });
        await settle();
        const pc = FakePeerConnection.made[0]!;
        const a = Object.assign(new FakeTrack('audio'), { id: 'TR_a' });
        pc.receivers.push({ track: a });
        (pc.ontrack as unknown as (e: object) => void)({ track: a, transceiver: { mid: '0' } });
        expect(attached).toEqual([]);
        transport.emit('calls', 'MediaFrameTransform', { acc: ACC, sid: 'sub', fn: 9, ctx: 77 });
        const v = Object.assign(new FakeTrack('video'), { id: 'TR_v' });
        pc.receivers.push({ track: v });
        (pc.ontrack as unknown as (e: object) => void)({ track: v, transceiver: { mid: '1' } });
        expect(attached.map(([, o]) => o)).toEqual([
            { fn: 9, ctx: 77, direction: 1, track: 'TR_a', kind: 1 },
            { fn: 9, ctx: 77, direction: 1, track: 'TR_v', kind: 2 },
        ]);
    });

    it('two received tracks under one id: the later gets a name of its own, so its key never takes the place of the first one\'s', async () => {
        const { transport, attached } = await framed();
        transport.emit('calls', 'MediaOpen', { acc: ACC, sid: 'sub', role: 'answer', video: false, ice_servers: [], sfu: 'subscriber' });
        transport.emit('calls', 'MediaFrameTransform', { acc: ACC, sid: 'sub', fn: 9, ctx: 77 });
        await settle();
        const pc = FakePeerConnection.made[0]!;
        const come = (track: FakeTrack, mid: string) => (pc.ontrack as unknown as (e: object) => void)({ track, transceiver: { mid } });
        const mona = Object.assign(new FakeTrack('audio'), { id: 'TR_a' });
        const bob = Object.assign(new FakeTrack('audio'), { id: 'TR_a' });
        pc.receivers.push({ track: mona });
        come(mona, '1');
        pc.receivers.push({ track: bob });
        come(bob, '3');
        // The first one again, at a renegotiation: the name it had.
        come(mona, '1');
        expect(attached.map(([, o]) => o.track)).toEqual(['TR_a', 'TR_a/2']);
        expect(transport.sent.filter((f) => f[0] === 'calls' && f[1] === 'media_track').map((f) => [(f[2] as { track: string }).track, (f[2] as { mid: string }).mid])).toEqual([
            ['TR_a', '1'],
            ['TR_a/2', '3'],
            ['TR_a', '1'],
        ]);
    });

    it('<MediaFrameTransform> on a page that cannot attach it fails the pc (media_failed), never sends in the clear', async () => {
        const { transport } = await framed(false);
        transport.emit('calls', 'MediaOpen', { acc: ACC, sid: 'pub', role: 'offer', video: false, ice_servers: [], sfu: 'publisher' });
        await settle();
        transport.emit('calls', 'MediaFrameTransform', { acc: ACC, sid: 'pub', fn: 1, ctx: 2 });
        await settle();
        expect(transport.sent.filter((f) => f[0] === 'calls' && f[1] === 'media_failed').map((f) => (f[2] as { sid: string }).sid)).toEqual(['pub']);
    });

    /**
     * An engine whose frame transform refuses the targets REFUSE picks (by
     * the options' kind and the count of attaches so far: the microphone is
     * the first), with a screen of a picture and a sound to share.
     */
    async function refusing(refuse: (kind: number, n: number) => boolean) {
        const transport = new StubTransport();
        const backend = new Backend(transport, { timeoutMs: 1000 });
        await backend.start();
        let n = 0;
        const shown = new FakeMediaStream();
        shown.addTrack(new FakeTrack('video'));
        shown.addTrack(new FakeTrack('audio'));
        const eng = new Calls(new TackyApi(backend), () => undefined, {
            peerConnection: (cfg) => new FakePeerConnection(cfg) as unknown as RTCPeerConnection,
            userMedia,
            displayMedia: () => Promise.resolve(shown as unknown as MediaStream),
            legAudio: () => undefined,
            frameTransform: (_target, o) => !refuse(o.kind, n++),
        });
        backend.on('calls', null, (args, _m, name) => eng.handle(name, args));
        const said = { camera: [] as string[], screen: [] as string[], sound: [] as string[] };
        eng.onCameraFailed((acc, why) => said.camera.push(`${acc}:${why}`));
        eng.onScreenEnded((acc, why) => said.screen.push(`${acc}:${why}`));
        eng.onTrackNotEncrypted((acc, track) => said.sound.push(`${acc}:${track}`));
        transport.emit('calls', 'MediaOpen', { acc: ACC, sid: 'pub', role: 'offer', video: false, ice_servers: [], sfu: 'publisher', e2ee: true });
        transport.emit('calls', 'MediaFrameTransform', { acc: ACC, sid: 'pub', fn: 17, ctx: 4096 });
        await settle();
        const pc = FakePeerConnection.made[0]!;
        const failed = () => transport.sent.filter((f) => f[0] === 'calls' && f[1] === 'media_failed').map((f) => (f[2] as { reason: string }).reason);
        return { transport, eng, pc, said, shown, failed, offers: () => transport.notifies('calls', 'local_description').length };
    }

    it('a camera added to an encrypted call whose transform is refused is taken off and stopped, never offered; the call goes on (track-only)', async () => {
        const { transport, pc, said, failed, offers } = await refusing((kind) => kind === 2);
        const before = offers();
        transport.emit('calls', 'MediaAddVideo', { acc: ACC, sid: 'pub' });
        await settle();
        const cam = (pc.calls('addTransceiver')[1] as { track: FakeTrack }).track;
        expect(cam.kind).toBe('video');
        expect(pc.calls('removeTrack')).toEqual([cam]);
        expect(cam.stopped).toBe(true);
        expect(offers()).toBe(before);
        expect(failed()).toEqual(["the camera's encryption failed"]);
        expect(said.camera).toEqual([`${ACC}:encryption failed`]);
        expect(pc.closed).toBe(false);
    });

    it('a screen added to an encrypted call whose transform is refused is not shared, its sound with it; the call goes on', async () => {
        const { transport, eng, pc, said, shown, failed, offers } = await refusing((kind) => kind === 2);
        const before = offers();
        await eng.pickScreen(ACC);
        transport.emit('calls', 'MediaAddScreen', { acc: ACC, sid: 'pub', audio: true });
        await settle();
        const [video, sound] = shown.tracks as [FakeTrack, FakeTrack];
        expect(pc.calls('removeTrack')).toEqual([video]);
        expect(video.stopped && sound.stopped).toBe(true);
        expect(pc.calls('addTransceiver').map((a) => (a as { track: FakeTrack }).track)).not.toContain(sound);
        expect(offers()).toBe(before);
        expect(said.screen).toEqual([`${ACC}:encryption failed`]);
        expect(failed()).toEqual([]);
    });

    it('a screen\'s sound whose transform is refused is left out alone: the picture is offered, the sound line taken off', async () => {
        // The microphone (attach 0) takes it; the screen's sound (kind 1 after it) does not.
        const { transport, eng, pc, said, shown, failed, offers } = await refusing((kind, n) => kind === 1 && n > 0);
        const before = offers();
        await eng.pickScreen(ACC);
        transport.emit('calls', 'MediaAddScreen', { acc: ACC, sid: 'pub', audio: true });
        await settle();
        const [video, sound] = shown.tracks as [FakeTrack, FakeTrack];
        expect(pc.calls('removeTrack')).toEqual([sound]);
        expect(sound.stopped).toBe(true);
        expect(video.stopped).toBe(false);
        expect(offers()).toBe(before + 1);
        const offer = String(transport.notifies('calls', 'local_description').at(-1)!.sdp);
        expect(offer).toContain('a=msid:S screen\r\n');
        expect(offer).not.toContain('screen_audio');
        expect(said.sound).toEqual([`${ACC}:screen_audio`]);
        expect(said.screen).toEqual([]);
        expect(failed()).toEqual([]);
    });

    /**
     * An engine on a page that takes Chromium's encoded streams: what each
     * sender's and receiver's streams became (`held` until run or cleared),
     * and a way to say the worker decrypted a track.
     */
    async function streamed(open = true) {
        const transport = new StubTransport();
        const backend = new Backend(transport, { timeoutMs: 1000 });
        await backend.start();
        const opened: Array<{ target: unknown; fate: string; options?: FrameTransformOptions }> = [];
        let decrypted: (track: string) => void = () => undefined;
        const eng = new Calls(new TackyApi(backend), () => undefined, {
            peerConnection: (cfg) => new FakePeerConnection(cfg) as unknown as RTCPeerConnection,
            userMedia,
            legAudio: () => undefined,
            frameTransform: () => {
                throw new Error('no script transform where the page takes the encoded streams');
            },
            frameStreams: () => ({
                open(target) {
                    if (!open) return null;
                    const s = { readable: {}, writable: {} } as unknown as EncodedStreams;
                    opened.push({ target, fate: 'held' });
                    (s as unknown as { i: number }).i = opened.length - 1;
                    return s;
                },
                run(s, options) {
                    Object.assign(opened[(s as unknown as { i: number }).i]!, { fate: 'run', options });
                    return true;
                },
                clear(s) {
                    opened[(s as unknown as { i: number }).i]!.fate = 'clear';
                },
            }),
            onTrackDecrypted: (fn) => {
                decrypted = fn;
                return () => undefined;
            },
        });
        backend.on('calls', null, (args, _m, name) => eng.handle(name, args));
        return { transport, opened, decrypted: (t: string) => decrypted(t) };
    }

    it('encoded streams: an SFU leg\'s pc is made for them, a 1:1 call\'s is not', async () => {
        const { transport } = await streamed();
        transport.emit('calls', 'MediaOpen', { acc: ACC, sid: 'pub', role: 'offer', video: false, ice_servers: [], sfu: 'publisher' });
        transport.emit('calls', 'Outgoing', { acc: ACC, sid: 'one', to: 'p@x' });
        transport.emit('calls', 'MediaOpen', { acc: ACC, sid: 'one', role: 'offer', video: false, ice_servers: [] });
        await settle();
        const cfg = FakePeerConnection.made.map((pc) => (pc.config as { encodedInsertableStreams?: boolean }).encodedInsertableStreams ?? false);
        expect(cfg).toEqual([true, false]);
    });

    it('encoded streams: the publisher\'s microphone is held before its offer, then through the transform; nothing in the clear', async () => {
        const { transport, opened } = await streamed();
        transport.emit('calls', 'MediaOpen', { acc: ACC, sid: 'pub', role: 'offer', video: false, ice_servers: [], sfu: 'publisher' });
        await settle();
        const pc = FakePeerConnection.made[0]!;
        // Opened before the offer, nothing flowing yet.
        expect(opened.map((o) => o.fate)).toEqual(['held']);
        expect(pc.log.findIndex(([m]) => m === 'createOffer')).toBeGreaterThan(-1);
        transport.emit('calls', 'MediaFrameTransform', { acc: ACC, sid: 'pub', fn: 17, ctx: 4096 });
        expect(opened.map((o) => [o.fate, o.options])).toEqual([['run', { fn: 17, ctx: 4096, direction: 0, track: '', kind: 1 }]]);
        // A line added later goes straight through it.
        transport.emit('calls', 'MediaAddVideo', { acc: ACC, sid: 'pub' });
        await settle();
        expect(opened.map((o) => [o.fate, o.options?.kind])).toEqual([
            ['run', 1],
            ['run', 2],
        ]);
        // The answer after it changes nothing.
        transport.emit('calls', 'MediaRemote', { acc: ACC, sid: 'pub', type: 'answer', sdp: 'v=0' });
        await settle();
        expect(opened.every((o) => o.fate === 'run')).toBe(true);
    });

    it('encoded streams: a leg whose first description comes with no frame transform is a call in the clear; a transform after it fails the pc', async () => {
        const { transport, opened } = await streamed();
        transport.emit('calls', 'MediaOpen', { acc: ACC, sid: 'pub', role: 'offer', video: false, ice_servers: [], sfu: 'publisher' });
        await settle();
        transport.emit('calls', 'MediaRemote', { acc: ACC, sid: 'pub', type: 'answer', sdp: 'v=0' });
        await settle();
        expect(opened.map((o) => o.fate)).toEqual(['clear']);
        transport.emit('calls', 'MediaFrameTransform', { acc: ACC, sid: 'pub', fn: 1, ctx: 2 });
        expect(opened.map((o) => o.fate)).toEqual(['clear']);
        expect(transport.sent.filter((f) => f[0] === 'calls' && f[1] === 'media_failed').map((f) => (f[2] as { sid: string }).sid)).toEqual(['pub']);
    });

    it('encoded streams: an encrypted call\'s leg (-e2ee 1) whose first description comes with no frame transform fails the pc; nothing is let through or applied', async () => {
        const { transport, opened } = await streamed();
        transport.emit('calls', 'MediaOpen', { acc: ACC, sid: 'pub', role: 'offer', video: false, ice_servers: [], sfu: 'publisher', e2ee: true });
        await settle();
        const pc = FakePeerConnection.made[0]!;
        transport.emit('calls', 'MediaRemote', { acc: ACC, sid: 'pub', type: 'answer', sdp: 'v=0' });
        await settle();
        expect(opened.map((o) => o.fate)).toEqual(['held']);
        expect(pc.log.some(([m]) => m === 'setRemoteDescription')).toBe(false);
        expect(transport.sent.filter((f) => f[0] === 'calls' && f[1] === 'media_failed').map((f) => (f[2] as { sid: string }).sid)).toEqual(['pub']);
    });

    it('an encrypted call\'s subscriber (-e2ee 1) with no frame transform before the server\'s offer fails; its tracks are never heard', async () => {
        const { transport } = await framed();
        transport.emit('calls', 'MediaOpen', { acc: ACC, sid: 'sub', role: 'answer', video: false, ice_servers: [], sfu: 'subscriber', e2ee: true });
        await settle();
        const pc = FakePeerConnection.made[0]!;
        transport.emit('calls', 'MediaRemote', { acc: ACC, sid: 'sub', type: 'offer', sdp: 'v=0' });
        await settle();
        expect(pc.log.some(([m]) => m === 'setRemoteDescription')).toBe(false);
        const a = Object.assign(new FakeTrack('audio'), { id: 'TR_a' });
        (pc.ontrack as unknown as (e: object) => void)({ track: a, transceiver: { mid: '0' } });
        expect(a.enabled).toBe(false);
        expect(transport.sent.filter((f) => f[0] === 'calls' && f[1] === 'media_failed').map((f) => (f[2] as { sid: string }).sid)).toEqual(['sub']);
    });

    it('encoded streams: a browser that refuses them fails the pc', async () => {
        const { transport } = await streamed(false);
        transport.emit('calls', 'MediaOpen', { acc: ACC, sid: 'pub', role: 'offer', video: false, ice_servers: [], sfu: 'publisher' });
        transport.emit('calls', 'MediaFrameTransform', { acc: ACC, sid: 'pub', fn: 1, ctx: 2 });
        await settle();
        expect(transport.sent.filter((f) => f[0] === 'calls' && f[1] === 'media_failed').map((f) => (f[2] as { sid: string }).sid)).toEqual(['pub']);
    });

    it('an encrypted call\'s received track is off until the worker decrypted a frame of it, each track on its own', async () => {
        const { transport, opened, decrypted } = await streamed();
        transport.emit('calls', 'MediaOpen', { acc: ACC, sid: 'sub', role: 'answer', video: false, ice_servers: [], sfu: 'subscriber' });
        transport.emit('calls', 'MediaFrameTransform', { acc: ACC, sid: 'sub', fn: 9, ctx: 77 });
        await settle();
        transport.emit('calls', 'MediaRemote', { acc: ACC, sid: 'sub', type: 'offer', sdp: 'v=0' });
        await settle();
        const pc = FakePeerConnection.made[0]!;
        const a = Object.assign(new FakeTrack('audio'), { id: 'TR_a' });
        const b = Object.assign(new FakeTrack('audio'), { id: 'TR_b' });
        for (const t of [a, b]) {
            pc.receivers.push({ track: t });
            (pc.ontrack as unknown as (e: object) => void)({ track: t, transceiver: { mid: '0' } });
        }
        expect(opened.map((o) => [o.fate, o.options?.track, o.options?.direction])).toEqual([
            ['run', 'TR_a', 1],
            ['run', 'TR_b', 1],
        ]);
        expect([a.enabled, b.enabled]).toEqual([false, false]);
        decrypted('TR_a');
        expect([a.enabled, b.enabled]).toEqual([true, false]);
        decrypted('TR_x');
        expect(b.enabled).toBe(false);
        // The same track again (a renegotiation): not turned off again, the
        // worker says a track's first decrypted frame once.
        (pc.ontrack as unknown as (e: object) => void)({ track: a, transceiver: { mid: '0' } });
        expect(a.enabled).toBe(true);
        expect(opened).toHaveLength(2);
    });

    it('a call in the clear\'s received track is heard at once (no transform, nothing kept off)', async () => {
        const { transport, opened } = await streamed();
        transport.emit('calls', 'MediaOpen', { acc: ACC, sid: 'sub', role: 'answer', video: false, ice_servers: [], sfu: 'subscriber' });
        await settle();
        transport.emit('calls', 'MediaRemote', { acc: ACC, sid: 'sub', type: 'offer', sdp: 'v=0' });
        await settle();
        const pc = FakePeerConnection.made[0]!;
        const a = Object.assign(new FakeTrack('audio'), { id: 'TR_a' });
        pc.receivers.push({ track: a });
        (pc.ontrack as unknown as (e: object) => void)({ track: a, transceiver: { mid: '0' } });
        expect(a.enabled).toBe(true);
        expect(opened.map((o) => o.fate)).toEqual(['clear']);
    });

    it('the script transform: a received track of an encrypted call is off until decrypted too', async () => {
        const { transport, attached } = await framed();
        transport.emit('calls', 'MediaOpen', { acc: ACC, sid: 'sub', role: 'answer', video: false, ice_servers: [], sfu: 'subscriber' });
        transport.emit('calls', 'MediaFrameTransform', { acc: ACC, sid: 'sub', fn: 9, ctx: 77 });
        await settle();
        const pc = FakePeerConnection.made[0]!;
        const a = Object.assign(new FakeTrack('audio'), { id: 'TR_a' });
        pc.receivers.push({ track: a });
        (pc.ontrack as unknown as (e: object) => void)({ track: a, transceiver: { mid: '0' } });
        expect(attached).toHaveLength(1);
        expect(a.enabled).toBe(false);
    });

    /** A publisher open on an engine whose getDisplayMedia the test answers. */
    async function publisher(display: (o?: DisplayMediaStreamOptions) => Promise<MediaStream>) {
        const transport = new StubTransport();
        const backend = new Backend(transport, { timeoutMs: 1000 });
        await backend.start();
        const eng = new Calls(new TackyApi(backend), () => undefined, {
            peerConnection: (cfg) => new FakePeerConnection(cfg) as unknown as RTCPeerConnection,
            userMedia,
            displayMedia: display,
            legAudio: () => undefined,
        });
        backend.on('calls', null, (args, _m, name) => eng.handle(name, args));
        transport.emit('calls', 'MediaOpen', { acc: ACC, sid: 'pub', role: 'offer', video: false, ice_servers: [], sfu: 'publisher' });
        await settle();
        const ended: string[] = [];
        eng.onScreenEnded((acc, why) => ended.push(`${acc}:${why}`));
        return { transport, eng, pc: FakePeerConnection.made[0]!, ended };
    }

    function screen(): MediaStream {
        const s = new FakeMediaStream();
        s.addTrack(new FakeTrack('video'));
        return s as unknown as MediaStream;
    }

    it('<MediaAddScreen> asks for a screen, puts it on a sendonly line, and offers it as msid track `screen`', async () => {
        let asked = 0;
        const shown = screen();
        const { transport, pc, ended } = await publisher(() => (asked++, Promise.resolve(shown)));
        transport.emit('calls', 'MediaAddScreen', { acc: ACC, sid: 'pub' });
        await settle();
        const track = (shown as unknown as FakeMediaStream).tracks[0]!;
        expect(asked).toBe(1);
        expect(track.contentHint).toBe('detail');
        expect(pc.calls('addTransceiver').map((a) => [(a as { track: FakeTrack }).track, (a as { direction: string }).direction])).toEqual([
            [expect.objectContaining({ kind: 'audio' }), 'sendonly'],
            [track, 'sendonly'],
        ]);
        const offers = transport.notifies('calls', 'local_description');
        expect(offers.map((d) => d.type)).toEqual(['offer', 'offer']);
        expect(String(offers[1]!.sdp)).toContain('a=msid:S screen\r\n');
        expect(String(offers[1]!.sdp)).not.toContain(track.id);
        // Ended from the browser's own bar: said to whoever listens, quietly.
        track.onended?.();
        expect(ended).toEqual([`${ACC}:`]);
        // <MediaRemoveScreen>: the line off, the capture stopped, offered again.
        transport.emit('calls', 'MediaRemoveScreen', { acc: ACC, sid: 'pub' });
        await settle();
        expect(pc.calls('removeTrack')).toEqual([track]);
        expect(track.stopped).toBe(true);
        expect(transport.notifies('calls', 'local_description')).toHaveLength(3);
    });

    it('<MediaAddScreen> takes the screen the click picked (pickScreen) without asking again', async () => {
        let asked = 0;
        const { transport, eng, pc } = await publisher(() => (asked++, Promise.resolve(screen())));
        await eng.pickScreen(ACC);
        expect(asked).toBe(1);
        transport.emit('calls', 'MediaAddScreen', { acc: ACC, sid: 'pub' });
        await settle();
        expect(asked).toBe(1);
        expect(pc.calls('addTransceiver')).toHaveLength(2);
        // A second pick replaced by dropScreen stops it.
        await eng.pickScreen(ACC);
        const picked = FakePeerConnection.made.length;
        eng.dropScreen(ACC);
        expect(picked).toBe(1);
    });

    it('<MediaAddScreen> with the picker closed adds nothing and says it quietly; a failure says why', async () => {
        let fail: Error = Object.assign(new Error('closed'), { name: 'NotAllowedError' });
        const { transport, pc, ended } = await publisher(() => Promise.reject(fail));
        transport.emit('calls', 'MediaAddScreen', { acc: ACC, sid: 'pub' });
        await settle();
        fail = Object.assign(new Error('no screen here'), { name: 'NotFoundError' });
        transport.emit('calls', 'MediaAddScreen', { acc: ACC, sid: 'pub' });
        await settle();
        expect(ended).toEqual([`${ACC}:`, `${ACC}:no screen here`]);
        expect(pc.calls('addTransceiver')).toHaveLength(1);
        expect(transport.notifies('calls', 'local_description')).toHaveLength(1);
    });

    it('<MediaAddScreen> audio 1 puts the picked screen\'s sound on its own sendonly line, msid track `screen_audio`; audio 0 lets it go', async () => {
        const withSound = () => {
            const s = screen() as unknown as FakeMediaStream;
            s.addTrack(new FakeTrack('audio'));
            return s as unknown as MediaStream;
        };
        const asks: DisplayMediaStreamOptions[] = [];
        let shown = withSound();
        const { transport, eng, pc } = await publisher((o?: DisplayMediaStreamOptions) => (asks.push(o!), Promise.resolve(shown)));
        // The click asks for the sound too, and says it came.
        expect(await eng.pickScreen(ACC)).toBe(true);
        expect(asks[0]).toMatchObject({ video: true, audio: expect.anything() });
        expect(asks[0]!.audio).not.toBe(false);
        transport.emit('calls', 'MediaAddScreen', { acc: ACC, sid: 'pub', audio: true });
        await settle();
        const [video, sound] = (shown as unknown as FakeMediaStream).tracks as [FakeTrack, FakeTrack];
        expect(pc.calls('addTransceiver').map((a) => [(a as { track: FakeTrack }).track, (a as { direction: string }).direction])).toEqual([
            [expect.objectContaining({ kind: 'audio' }), 'sendonly'],
            [video, 'sendonly'],
            [sound, 'sendonly'],
        ]);
        expect(sound.stopped).toBe(false);
        const offer = String(transport.notifies('calls', 'local_description')[1]!.sdp);
        expect(offer).toContain('a=msid:S screen\r\n');
        expect(offer).toContain('a=msid:S screen_audio\r\n');
        expect(offer).not.toContain(sound.id);
        // <MediaRemoveScreen>: both lines off, both stopped.
        transport.emit('calls', 'MediaRemoveScreen', { acc: ACC, sid: 'pub' });
        await settle();
        expect(pc.calls('removeTrack')).toEqual([video, sound]);
        expect(sound.stopped).toBe(true);
        // Without audio 1 (an older libtacky announced none) the sound is not sent.
        shown = withSound();
        await eng.pickScreen(ACC);
        transport.emit('calls', 'MediaAddScreen', { acc: ACC, sid: 'pub' });
        await settle();
        const [, sound2] = (shown as unknown as FakeMediaStream).tracks as [FakeTrack, FakeTrack];
        expect(sound2.stopped).toBe(true);
        expect(pc.calls('addTransceiver')).toHaveLength(4);
    });

    it('pickScreen says no sound for a picture alone, and asks again without audio where the browser refuses the audio member (TypeError)', async () => {
        const asks: DisplayMediaStreamOptions[] = [];
        const { eng } = await publisher((o?: DisplayMediaStreamOptions) => {
            asks.push(o!);
            return asks.length === 1 ? Promise.reject(new TypeError('audio not supported')) : Promise.resolve(screen());
        });
        expect(await eng.pickScreen(ACC)).toBe(false);
        expect(asks.map((o) => o.audio === false)).toEqual([false, true]);
        // The user's no is not asked again.
        const { eng: eng2 } = await publisher(() => (asks.push({}), Promise.reject(Object.assign(new Error('closed'), { name: 'NotAllowedError' }))));
        const before = asks.length;
        await expect(eng2.pickScreen(ACC)).rejects.toMatchObject({ name: 'NotAllowedError' });
        expect(asks.length - before).toBe(1);
    });

    it("screenMsid names the screen's track `screen` in a=msid and a=ssrc msid lines only", () => {
        const sdp = 'v=0\r\na=msid:S cam1\r\na=msid:S scr9\r\na=ssrc:1 msid:S scr9\r\na=label:scr9\r\n';
        expect(screenMsid(sdp, 'scr9')).toBe('v=0\r\na=msid:S cam1\r\na=msid:S screen\r\na=ssrc:1 msid:S screen\r\na=label:scr9\r\n');
        expect(screenMsid(sdp, '')).toBe(sdp);
        const both = 'v=0\r\na=msid:S mic1\r\na=msid:S scr9\r\na=msid:S snd4\r\na=ssrc:2 msid:S snd4\r\n';
        expect(screenMsid(both, 'scr9', 'snd4')).toBe('v=0\r\na=msid:S mic1\r\na=msid:S screen\r\na=msid:S screen_audio\r\na=ssrc:2 msid:S screen_audio\r\n');
        // Firefox: the ids in its lines are no track's.
        const fox = 'v=0\r\na=msid-semantic:WMS *\r\nm=video 9 X 96\r\na=mid:1\r\na=msid:{S} {c1}\r\nm=video 9 X 96\r\na=msid:{T} {x2}\r\na=mid:12\r\na=ssrc:7 msid:{T} {x2}\r\nm=audio 9 X 111\r\na=mid:3\r\na=msid:- {x3}\r\n';
        expect(screenMsid(fox, '{scr}', '{snd}', { screen: '12', sound: '3' })).toBe(fox.replaceAll('{T} {x2}', '{T} screen').replace('- {x3}', '- screen_audio'));
        expect(screenMsid(fox, '{scr}', '', { screen: undefined, sound: undefined })).toBe(fox);
    });

    it('the subscriber asks for no device, adds no media, and answers the server\'s offers as they come', async () => {
        const { transport, asked } = await legs();
        transport.emit('calls', 'MediaOpen', { acc: ACC, sid: 'sub', role: 'answer', video: false, ice_servers: [], sfu: 'subscriber' });
        await settle();
        const pc = FakePeerConnection.made[0]!;
        transport.emit('calls', 'MediaRemote', { acc: ACC, sid: 'sub', type: 'offer', sdp: OFFER_SDP });
        await settle();
        transport.emit('calls', 'MediaRemote', { acc: ACC, sid: 'sub', type: 'offer', sdp: OFFER_SDP });
        await settle();
        expect(asked).toEqual([]);
        expect(pc.calls('addTrack')).toEqual([]);
        expect(pc.calls('addTransceiver')).toEqual([]);
        expect(pc.calls('createAnswer')).toHaveLength(2);
        expect(transport.notifies('calls', 'local_description').map((d) => d.type)).toEqual(['answer', 'answer']);
    });
});

describe("a Muji leg's audio levels (the speaking indicator)", () => {
    it('reports each leg\'s capture and loudest received level four a second, only when they changed', async () => {
        vi.useFakeTimers();
        try {
            const transport = new StubTransport();
            const backend = new Backend(transport, { timeoutMs: 1000 });
            await backend.start();
            const eng = new Calls(new TackyApi(backend), () => undefined, {
                peerConnection: (cfg) => new FakePeerConnection(cfg) as unknown as RTCPeerConnection,
                userMedia,
                legAudio: () => undefined,
            });
            backend.on('calls', null, (args, _m, name) => eng.handle(name, args));
            transport.emit('calls', 'MediaOpen', { acc: ACC, sid: 'leg-1', role: 'answer', video: false, ice_servers: [] });
            await vi.advanceTimersByTimeAsync(0);
            const pc = FakePeerConnection.made[0]!;
            let stats = [
                { id: 'm', type: 'media-source', kind: 'audio', audioLevel: 0.25 },
                { id: 'i1', type: 'inbound-rtp', kind: 'audio', audioLevel: 0.1 },
                { id: 'i2', type: 'inbound-rtp', kind: 'audio', audioLevel: 0.4 },
                { id: 'v', type: 'inbound-rtp', kind: 'video' },
            ];
            pc.getStats = async () => new Map(stats.map((r) => [r.id, r])) as never;
            pc.ontrack?.({ track: new FakeTrack('audio') });
            await vi.advanceTimersByTimeAsync(Calls.LEVEL_MS);
            await vi.advanceTimersByTimeAsync(Calls.LEVEL_MS);
            stats = [{ id: 'm', type: 'media-source', kind: 'audio', audioLevel: 0 }];
            await vi.advanceTimersByTimeAsync(Calls.LEVEL_MS);
            const said = () => transport.sent.filter((f) => f[0] === 'calls' && f[1] === 'audio_level').map((f) => f[2]);
            expect(said()).toEqual([
                { acc: ACC, sid: 'leg-1', local: 0.25, remote: 0.4 },
                { acc: ACC, sid: 'leg-1', local: 0, remote: -1 },
            ]);
            transport.emit('calls', 'MediaClose', { acc: ACC, sid: 'leg-1' });
            await vi.advanceTimersByTimeAsync(Calls.LEVEL_MS * 2);
            expect(said()).toHaveLength(2);
        } finally {
            vi.useRealTimers();
        }
    });
});

describe('closing', () => {
    it('<MediaClose> stops the devices, closes the pc, and stops reporting', async () => {
        const { transport, eng, calls } = await engine();
        const sid = await eng.start(ACC, 'pavel@example.test');
        transport.emit('calls', 'MediaOpen', { acc: ACC, sid, role: 'offer', video: false, ice_servers: [] });
        await settle();
        const pc = FakePeerConnection.made[0]!;
        transport.emit('calls', 'MediaClose', { acc: ACC, sid });
        expect(pc.closed).toBe(true);
        expect(media.getTracks().every((t) => t.stopped)).toBe(true);
        expect(calls()[sid]?.remoteStream).toBeNull();
        // A state change from a closing browser pc is not news for a dead call.
        pc.state('closed');
        expect(transport.notifies('calls', 'media_state')).toEqual([]);
    });

    it('hangup asks the backend; <Ended> after it ends the card, dismiss removes it', async () => {
        const { transport, eng, calls } = await engine();
        const sid = await eng.start(ACC, 'pavel@example.test');
        eng.hangup(sid);
        expect(transport.notifies('calls', 'hangup')).toEqual([{ acc: ACC, sid, reason: 'success' }]);
        transport.emit('calls', 'Ended', { acc: ACC, sid });
        expect(calls()[sid]?.state).toBe('ended');
        eng.dismiss(sid);
        expect(calls()[sid]).toBeUndefined();
    });

    it('one of our accounts calling another on this app: the ring does not take our call, and our hangup is ours', async () => {
        const { transport, eng, calls } = await engine();
        const OTHER = 'pavel@example.test';
        const key = await eng.start(ACC, OTHER, true);
        const sid = calls()[key]!.sid;
        // The other account rings here under the same sid, and its phone takes the call.
        transport.emit('calls', 'Incoming', { acc: OTHER, sid, from: ACC, video: true });
        transport.emit('calls', 'Ended', { acc: OTHER, sid, outcome: 'other_device' });
        transport.emit('calls', 'Active', { acc: ACC, sid });
        expect(calls()[key]).toMatchObject({ acc: ACC, sid, direction: 'outgoing', state: 'active' });
        const ring = Object.values(calls()).find((c) => c.acc === OTHER)!;
        expect(ring).toMatchObject({ sid, direction: 'incoming', state: 'ended' });
        expect(ring.key).not.toBe(key);
        eng.hangup(key);
        expect(transport.notifies('calls', 'hangup')).toEqual([{ acc: ACC, sid, reason: 'success' }]);
        eng.dismiss(ring.key);
        expect(calls()[key]?.state).toBe('ended');
    });

    it('a hangup while the permission prompt is up stops the devices it then gets', async () => {
        const { transport, eng } = await engine();
        let grant!: (s: MediaStream) => void;
        const slow = new Promise<MediaStream>((r) => (grant = r));
        const late = new FakeMediaStream();
        late.addTrack(new FakeTrack('audio'));
        const h = new Calls(eng['api' as never] as never, () => undefined, {
            peerConnection: (cfg) => new FakePeerConnection(cfg) as unknown as RTCPeerConnection,
            userMedia: () => slow,
        });
        h.handle('Outgoing', { acc: ACC, sid: 'tk-slow', to: 'p@x' });
        h.handle('MediaOpen', { acc: ACC, sid: 'tk-slow', role: 'offer', video: false, ice_servers: [] });
        h.handle('MediaClose', { acc: ACC, sid: 'tk-slow' });
        grant(late as unknown as MediaStream);
        await settle();
        expect(late.tracks[0]!.stopped).toBe(true);
        expect(FakePeerConnection.made.at(-1)!.calls('addTrack')).toEqual([]);
        void transport;
    });

    it('mute and camera are the tracks, not the backend', async () => {
        const { transport, eng, calls } = await engine();
        const sid = await eng.start(ACC, 'pavel@example.test', true);
        transport.emit('calls', 'MediaOpen', { acc: ACC, sid, role: 'offer', video: true, ice_servers: [] });
        await settle();
        const before = transport.sent.length;
        eng.setMuted(sid, true);
        eng.setCameraOff(sid, true);
        expect(media.getAudioTracks()[0]!.enabled).toBe(false);
        expect(media.getVideoTracks()[0]!.enabled).toBe(false);
        expect(calls()[sid]).toMatchObject({ muted: true, cameraOff: true });
        eng.setMuted(sid, false);
        expect(media.getAudioTracks()[0]!.enabled).toBe(true);
        expect(transport.sent.length).toBe(before);
    });
});

describe('after a reload', () => {
    it('seeds cards from calls.list in the backend vocabulary', async () => {
        const { eng, calls } = await engine();
        eng.seed(ACC, [
            { sid: 'a', peer: 'p@x', direction: 'outgoing', state: 'proposed', peer_ringing: true, video_local: false, video_remote: false },
            { sid: 'b', peer: 'q@x', direction: 'incoming', state: 'ringing', peer_ringing: false, video_local: true, video_remote: true },
            { sid: 'c', peer: 'r@x', direction: 'incoming', state: 'active', peer_ringing: false, video_local: false, video_remote: false },
            { sid: 'd', peer: 's@x', direction: 'outgoing', state: 'proceeded', peer_ringing: false, video_local: false, video_remote: false },
        ]);
        expect(Object.values(calls()).map((c) => [c.sid, c.state, c.video])).toEqual([
            ['a', 'ringing', false],
            ['b', 'ringing', true],
            ['c', 'active', false],
            ['d', 'connecting', false],
        ]);
    });

    it('a call in progress has its clock and its pictures: from the list, and from what came before the list did', async () => {
        const { eng, calls } = await engine();
        const row = { peer: 'p@x', direction: 'incoming', state: 'active', peer_ringing: false, video_local: true, video_remote: true };
        eng.seed(ACC, [{ sid: 'a', ...row, since: 1_700_000_000_000_000, video_track: 'peer-1', video_preview: 'self-1' }]);
        expect(calls().a).toMatchObject({ startedAt: 1_700_000_000_000, remoteVideoName: 'peer-1', selfVideoName: 'self-1' });
        // Told while no card was up yet: the page of a fresh start, the list still on its way.
        eng.handle('VideoTrack', { acc: ACC, sid: 'b', name: 'peer-2' });
        eng.handle('VideoPreview', { acc: ACC, sid: 'b', name: 'self-2' });
        eng.handle('Active', { acc: ACC, sid: 'b', since: 1_700_000_005_000_000 });
        expect(calls().b).toBeUndefined();
        eng.seed(ACC, [{ sid: 'b', ...row }]);
        expect(calls().b).toMatchObject({ startedAt: 1_700_000_005_000, remoteVideoName: 'peer-2', selfVideoName: 'self-2' });
        // An older backend says neither: no clock until its next <Active>, which counts from the answer.
        eng.seed(ACC, [{ sid: 'c', ...row }]);
        expect(calls().c).toMatchObject({ startedAt: 0, remoteVideoName: '' });
        eng.handle('Active', { acc: ACC, sid: 'c', since: 1_700_000_007_000_000 });
        expect(calls().c!.startedAt).toBe(1_700_000_007_000);
    });

    it('leaves a group call\'s legs out: they are the room\'s call, not a one-to-one card', async () => {
        const { eng, calls } = await engine();
        eng.seed(ACC, [
            { sid: 'leg', peer: 'mira@x', direction: 'outgoing', state: 'active', peer_ringing: false, video_local: false, video_remote: false, group: 'call-1@muc.x' },
            { sid: 'one', peer: 'p@x', direction: 'incoming', state: 'active', peer_ringing: false, video_local: false, video_remote: false, group: '' },
        ]);
        expect(Object.values(calls()).map((c) => c.sid)).toEqual(['one']);
    });

    it('seeds the verification verdict a live call already has', async () => {
        const { eng, calls } = await engine();
        eng.seed(ACC, [
            { sid: 'v', peer: 'p@x', direction: 'incoming', state: 'active', peer_ringing: false, video_local: false, video_remote: false, encryption: 'omemo', omemo_trust: 'trusted' },
            { sid: 'w', peer: 'q@x', direction: 'incoming', state: 'active', peer_ringing: false, video_local: false, video_remote: false, encryption: 'none', omemo_trust: '' },
        ]);
        expect(Object.values(calls()).map((c) => [c.sid, c.encryption, c.trust])).toEqual([
            ['v', 'omemo', 'trusted'],
            ['w', 'none', ''],
        ]);
    });
});

describe('the verification verdict', () => {
    it("starts as none and becomes omemo with the sealing device's trust on <Encryption>", async () => {
        const { transport, eng, calls } = await engine();
        const sid = await eng.start(ACC, 'pavel@example.test');
        expect(calls()[sid]).toMatchObject({ encryption: 'none', trust: '' });
        transport.emit('calls', 'Encryption', {
            acc: ACC,
            sid,
            encryption: 'omemo',
            device: 4242,
            fingerprint: 'ab'.repeat(32),
            trust: 'undecided',
        });
        expect(calls()[sid]).toMatchObject({ encryption: 'omemo', trust: 'undecided' });
        // Nothing crosses back: the backend opened the fingerprint itself.
        expect(transport.notifies('calls', 'local_description')).toEqual([]);
    });

    it('takes the emoji from <Security>, with the verdict as it stands, and from a list row', async () => {
        const { transport, eng, calls } = await engine();
        const sid = await eng.start(ACC, 'pavel@example.test');
        expect(calls()[sid]!.sas).toEqual([]);
        transport.emit('calls', 'Security', {
            acc: ACC,
            sid,
            encryption: 'none',
            device: '',
            fingerprint: '',
            trust: '',
            sas: [0, 63],
            sas_emoji: ['\u{1F436}', '\u{1F4CC}'],
            sas_names: ['Dog', 'Pin'],
            dtls_local: 'AA:BB',
            dtls_remote: 'CC:DD',
        });
        expect(calls()[sid]).toMatchObject({
            encryption: 'none',
            trust: '',
            sas: [
                { emoji: '\u{1F436}', name: 'Dog' },
                { emoji: '\u{1F4CC}', name: 'Pin' },
            ],
        });
        transport.emit('calls', 'Security', { acc: ACC, sid, encryption: 'omemo', device: 1, fingerprint: '', trust: 'trusted', sas: [1], sas_emoji: ['x'], sas_names: ['Cat'] });
        expect(calls()[sid]).toMatchObject({ encryption: 'omemo', trust: 'trusted', sas: [{ emoji: 'x', name: 'Cat' }] });

        eng.seed(ACC, [
            { sid: 'r', peer: 'p@x', direction: 'incoming', state: 'active', peer_ringing: false, video_local: false, video_remote: false, encryption: 'none', omemo_trust: '', sas: [2], sas_emoji: ['y'], sas_names: ['Lion'] },
        ]);
        expect(calls()['r']!.sas).toEqual([{ emoji: 'y', name: 'Lion' }]);
    });

    it('marks a gateway\'s SAS (no indices, no names) apart from our seven, from <Security> and from a list row', async () => {
        const { transport, eng, calls } = await engine();
        const sid = await eng.start(ACC, 'pavel@example.test');
        expect(calls()[sid]!.sasGateway).toBe(false);
        transport.emit('calls', 'Security', { acc: ACC, sid, encryption: 'none', sas: [], sas_emoji: ['a', 'b', 'c', 'd'], sas_names: ['', '', '', ''] });
        expect(calls()[sid]).toMatchObject({ sasGateway: true, sas: [{ emoji: 'a', name: '' }, { emoji: 'b', name: '' }, { emoji: 'c', name: '' }, { emoji: 'd', name: '' }] });
        transport.emit('calls', 'Security', { acc: ACC, sid, encryption: 'none', sas: [0, 63], sas_emoji: ['x', 'y'], sas_names: ['Dog', 'Pin'] });
        expect(calls()[sid]!.sasGateway).toBe(false);
        eng.seed(ACC, [
            { sid: 'g', peer: '1@tg.x', direction: 'incoming', state: 'active', peer_ringing: false, video_local: false, video_remote: false, encryption: 'none', omemo_trust: '', sas: [], sas_emoji: ['a', 'b', 'c', 'd'], sas_names: ['', '', '', ''] },
        ]);
        expect(calls()['g']!.sasGateway).toBe(true);
    });

    it('survives the state changes that follow it', async () => {
        const { transport, eng, calls } = await engine();
        const sid = await eng.start(ACC, 'pavel@example.test');
        transport.emit('calls', 'Encryption', { acc: ACC, sid, encryption: 'omemo', device: 1, fingerprint: '', trust: 'trusted' });
        transport.emit('calls', 'Active', { acc: ACC, sid });
        expect(calls()[sid]).toMatchObject({ state: 'active', encryption: 'omemo', trust: 'trusted' });
    });
});

describe('the call screen\'s inputs', () => {
    it('keeps both DTLS fingerprints from <Security>, for the debug overlay', async () => {
        const { transport, eng, calls } = await engine();
        const sid = await eng.start(ACC, 'pavel@example.test');
        expect(calls()[sid]).toMatchObject({ dtlsLocal: '', dtlsRemote: '' });
        transport.emit('calls', 'Security', { acc: ACC, sid, encryption: 'none', dtls_local: 'AA:BB', dtls_remote: 'CC:DD', sas: [], sas_emoji: [], sas_names: [] });
        expect(calls()[sid]).toMatchObject({ dtlsLocal: 'AA:BB', dtlsRemote: 'CC:DD' });
        // A later verdict without them keeps what is known.
        transport.emit('calls', 'Security', { acc: ACC, sid, encryption: 'omemo', trust: 'trusted', sas: [], sas_emoji: [], sas_names: [] });
        expect(calls()[sid]).toMatchObject({ dtlsLocal: 'AA:BB', dtlsRemote: 'CC:DD', encryption: 'omemo' });
    });

    it('is reconnecting from the backend\'s "media path interrupted" until the next <Active>, not warned', async () => {
        const { transport, eng, calls } = await engine();
        const sid = await eng.start(ACC, 'pavel@example.test');
        // Before the call is up there is nothing to reconnect.
        transport.emit('calls', 'Warning', { acc: ACC, sid, reason: 'media path interrupted' });
        expect(calls()[sid]).toMatchObject({ reconnecting: false, warning: '' });
        transport.emit('calls', 'Active', { acc: ACC, sid });
        const started = calls()[sid]!.startedAt;
        transport.emit('calls', 'Warning', { acc: ACC, sid, reason: 'media path interrupted' });
        expect(calls()[sid]).toMatchObject({ reconnecting: true, warning: '' });
        transport.emit('calls', 'Active', { acc: ACC, sid });
        expect(calls()[sid]).toMatchObject({ reconnecting: false, startedAt: started });
        // Any other warning is still a warning.
        transport.emit('calls', 'Warning', { acc: ACC, sid, reason: 'output device unavailable, using default' });
        expect(calls()[sid]).toMatchObject({ reconnecting: false, warning: 'output device unavailable, using default' });
    });

    it('sees its own peer connection drop and come back where the page holds it', async () => {
        const { transport, eng, calls } = await engine();
        const sid = await eng.start(ACC, 'pavel@example.test');
        transport.emit('calls', 'MediaOpen', { acc: ACC, sid, role: 'offer', video: false, ice_servers: [] });
        await settle();
        transport.emit('calls', 'Active', { acc: ACC, sid });
        const pc = FakePeerConnection.made[0]!;
        pc.state('disconnected');
        expect(calls()[sid]!.reconnecting).toBe(true);
        pc.state('connected');
        expect(calls()[sid]!.reconnecting).toBe(false);
    });

    it("hands out its peer connection's statistics, and nothing for a call without one", async () => {
        const { transport, eng } = await engine();
        const sid = await eng.start(ACC, 'pavel@example.test');
        expect(await eng.stats(sid)).toBeNull();
        transport.emit('calls', 'MediaOpen', { acc: ACC, sid, role: 'offer', video: false, ice_servers: [] });
        await settle();
        const report = await eng.stats(sid);
        expect([...report!.values()]).toEqual([{ id: 'T', type: 'transport', dtlsState: 'connected' }]);
        expect(await eng.stats('nope')).toBeNull();
    });
});

describe('the native engine\'s video', () => {
    it('names the frame streams <VideoTrack> and <VideoPreview> carry, and forgets them when the video or the call ends', async () => {
        const { transport, eng, calls } = await engine();
        const sid = await eng.start(ACC, 'pavel@example.test', true);
        expect(calls()[sid]).toMatchObject({ video: true, remoteVideoName: '', selfVideoName: '' });
        transport.emit('calls', 'VideoPreview', { acc: ACC, sid, direction: 'preview', name: '/c/frames/tv-01.sock' });
        transport.emit('calls', 'VideoTrack', { acc: ACC, sid, mid: 'video', direction: 'incoming', name: '/c/frames/tv-02.sock' });
        expect(calls()[sid]).toMatchObject({ remoteVideoName: '/c/frames/tv-02.sock', selfVideoName: '/c/frames/tv-01.sock' });
        // A host-rendered channel (no name) is not a stream the page can play.
        transport.emit('calls', 'VideoTrack', { acc: ACC, sid, mid: 'video', direction: 'incoming', id: 'x' });
        expect(calls()[sid]!.remoteVideoName).toBe('/c/frames/tv-02.sock');
        transport.emit('calls', 'VideoEnded', { acc: ACC, sid, mid: 'video' });
        expect(calls()[sid]).toMatchObject({ remoteVideoName: '', selfVideoName: '' });
        transport.emit('calls', 'VideoTrack', { acc: ACC, sid, mid: 'video', direction: 'incoming', name: '/c/frames/tv-03.sock' });
        transport.emit('calls', 'Ended', { acc: ACC, sid });
        expect(calls()[sid]).toMatchObject({ state: 'ended', remoteVideoName: '' });
    });

    it('a video call to a peer of an incoming video call is a video call from the start', async () => {
        const { transport, calls } = await engine();
        transport.emit('calls', 'Incoming', { acc: ACC, sid: 'in', from: 'p@x', video: true });
        expect(calls()['in']!.video).toBe(true);
    });
});

describe('the store', () => {
    it('learns the engine, and offers video only with a remote one', async () => {
        const transport = new StubTransport();
        const backend = new Backend(transport, { timeoutMs: 1000 });
        const store = new Store(backend);
        await backend.start();
        await store.begin();
        expect(store.state.mediaEngine).toBe('remote');
        store.startCall('pavel@example.test', true);
        await settle();
        expect(transport.sent.find((f) => f[1] === 'start')?.[2]).toMatchObject({ video: 1 });
    });

    // The backend's libwebrtc opens the camera and the shell serves its
    // frames (protocol/video-frames.ts), so a video call is one there too.
    it('with a native engine a video call is placed with video', async () => {
        const transport = new StubTransport();
        transport.engine = 'native';
        const backend = new Backend(transport, { timeoutMs: 1000 });
        const store = new Store(backend);
        await backend.start();
        await store.begin();
        expect(store.state.mediaEngine).toBe('native');
        store.startCall('pavel@example.test', true);
        await settle();
        expect(transport.sent.find((f) => f[1] === 'start')?.[2]).toMatchObject({ video: 1 });
    });

    // The camera action names the call by its key, which is not the sid
    // once another of our accounts holds the same sid: the backend must
    // still be told the sid.
    it('with a native engine the camera toggle sends the call\'s sid, not its key', async () => {
        const transport = new StubTransport();
        transport.engine = 'native';
        const backend = new Backend(transport, { timeoutMs: 1000 });
        const store = new Store(backend);
        await backend.start();
        await store.begin();
        const OTHER = 'pavel@example.test';
        transport.emit('calls', 'Outgoing', { acc: ACC, sid: 'tk-same', to: OTHER, video: true });
        transport.emit('calls', 'Incoming', { acc: OTHER, sid: 'tk-same', from: ACC, video: true });
        await settle();
        const ring = Object.values(store.state.calls).find((c) => c.acc === OTHER)!;
        expect(ring.key).not.toBe('tk-same');
        store.callAction(ring.key, 'camera');
        await settle();
        const sent = transport.sent.find((f) => f[1] === 'set_video');
        expect(sent?.[2]).toMatchObject({ acc: OTHER, sid: 'tk-same' });
    });

    // A peer the list says cannot take a call is not rung, from either path:
    // `startCall` (a logged call's "Call again") and the card's own "again".
    // The chat is told instead, as for a start the backend refused.
    it('refuses to ring a peer the list says cannot take a call', async () => {
        const transport = new StubTransport();
        const backend = new Backend(transport, { timeoutMs: 1000 });
        const store = new Store(backend);
        await backend.start();
        await store.begin();
        expect(store.peerCallable(ACC, 'pavel@example.test')).toBe(true);
        expect(store.peerCallable(ACC, 'nadia@example.test')).toBe(false);
        expect(store.peerCallable(ACC, 'nobody@example.test')).toBe(false);
        expect(store.peerCallable('other@example.test', 'pavel@example.test')).toBe(false);

        store.startCall('nadia@example.test');
        await settle();
        expect(transport.sent.filter((f) => f[1] === 'start')).toEqual([]);
        expect(store.state.callNotices).toEqual({ [`${ACC}\nnadia@example.test`]: CANNOT_CALL });

        // A call that ended, then the peer's entry moves to not callable.
        store.startCall('pavel@example.test');
        await settle();
        const sid = Object.keys(store.state.calls)[0]!;
        expect(sid).toBeTruthy();
        transport.emit('calls', 'Ended', { acc: ACC, sid });
        transport.emit('chatlist', 'Item', {
            acc: ACC,
            item: { jid: 'pavel@example.test', name: 'Pavel', source: 'roster', last_activity: 3, callable: false },
        });
        await Promise.resolve();
        store.callAction(sid, 'again');
        await settle();
        expect(transport.sent.filter((f) => f[1] === 'start')).toHaveLength(1);
        expect(store.state.calls[sid]?.state).toBe('ended');
        expect(store.state.callNotices[`${ACC}\npavel@example.test`]).toBe(CANNOT_CALL);
    });

    // The user, 2026-11-20: "I can't call that appears offline, however I
    // should be able to call with confirmation that it appears to be
    // offline". `callable` false with nothing of theirs online is "unknown",
    // not "no": the propose goes to the bare JID and their push rings. A
    // contact online whose devices take no call is still not rung.
    it('rings a contact who appears offline after a confirm, voice and video and Call again alike', async () => {
        const transport = new StubTransport();
        transport.engine = 'native';
        const backend = new Backend(transport, { timeoutMs: 1000 });
        const store = new Store(backend);
        await backend.start();
        await store.begin();
        const NADIA = 'nadia@example.test';
        const starts = () => transport.sent.filter((f) => f[0] === 'calls' && f[1] === 'start').map((f) => f[2] as Record<string, unknown>);
        type Ask = { type: string; title: string; confirm: string; resolve: (ok: boolean) => void };
        const ask = () => store.ui.state.dialog as unknown as Ask | null;
        // Our own account down: nothing can be placed, so no question either.
        expect(store.peerReach(ACC, NADIA)).toBe('no');
        store.startCall(NADIA);
        await settle();
        expect(ask()).toBeNull();
        expect(store.state.callNotices[`${ACC}\n${NADIA}`]).toBe(CANNOT_CALL);

        transport.emit('conn', 'State', { acc: ACC, state: 'connected' });
        await settle();
        expect(store.peerReach(ACC, NADIA)).toBe('offline');
        store.startCall(NADIA, true);
        await settle();
        expect(ask()?.type).toBe('confirm');
        expect(ask()!.title).toBe('Nadia appears to be offline. Call anyway?');
        expect(ask()!.confirm).toBe('Call');
        expect(starts()).toEqual([]);
        ask()!.resolve(false);
        await settle();
        expect(starts()).toEqual([]);

        store.startCall(NADIA, true);
        await settle();
        ask()!.resolve(true);
        await settle();
        expect(starts()).toEqual([{ acc: ACC, to: NADIA, video: 1 }]);

        // Over, and Call again on its card: asked again, then rung again.
        const sid = Object.keys(store.state.calls)[0]!;
        transport.emit('calls', 'Ended', { acc: ACC, sid });
        await settle();
        store.callAction(sid, 'again');
        await settle();
        expect(ask()?.title).toBe('Nadia appears to be offline. Call anyway?');
        expect(starts()).toHaveLength(1);
        ask()!.resolve(true);
        await settle();
        expect(starts()).toHaveLength(2);

        // Online, and still not callable: her devices take no call.
        transport.emit('chatlist', 'Item', { acc: ACC, item: { jid: NADIA, name: 'Nadia', source: 'roster', last_activity: 5, callable: false, presence: 'available' } });
        await vi.waitFor(() => expect(store.peerReach(ACC, NADIA)).toBe('no'));
        store.startCall(NADIA);
        await settle();
        expect(starts()).toHaveLength(2);
    });

    it('routes the card actions and keeps the calls in its state', async () => {
        const transport = new StubTransport();
        const backend = new Backend(transport, { timeoutMs: 1000 });
        const store = new Store(backend);
        await backend.start();
        await store.begin();
        transport.emit('calls', 'Incoming', { acc: 'ann@example.test', sid: 'tk-in', from: 'p@x', video: false });
        expect(store.state.calls['tk-in']?.state).toBe('ringing');
        store.callAction('tk-in', 'accept');
        expect(transport.notifies('calls', 'accept')).toEqual([{ acc: 'ann@example.test', sid: 'tk-in' }]);
        transport.emit('calls', 'Ended', { acc: 'ann@example.test', sid: 'tk-in' });
        store.callAction('tk-in', 'dismiss');
        expect(store.state.calls['tk-in']).toBeUndefined();
    });
});

// Issue #255: a card that is over stays over. An event the backend sent
// before our hang-up reached it -- or one for a call whose card is gone --
// must not bring it back, open media for it, or start its clock.
describe('a call that is over stays over (issue #255)', () => {
    it('<Ringing> after our hang-up leaves the card ended', async () => {
        const { transport, eng, calls } = await engine();
        const sid = await eng.start(ACC, 'pavel@example.test');
        eng.hangup(sid);
        transport.emit('calls', 'Ringing', { acc: ACC, sid });
        expect(calls()[sid]?.state).toBe('ended');
    });

    it('<Active> after our hang-up starts no clock', async () => {
        const { transport, eng, calls } = await engine();
        const sid = await eng.start(ACC, 'pavel@example.test');
        eng.hangup(sid);
        transport.emit('calls', 'Active', { acc: ACC, sid });
        expect(calls()[sid]).toMatchObject({ state: 'ended', startedAt: 0 });
    });

    it('<MediaOpen> after our hang-up opens no peer connection and takes no microphone', async () => {
        const { transport, eng, calls } = await engine();
        const sid = await eng.start(ACC, 'pavel@example.test');
        eng.hangup(sid);
        transport.emit('calls', 'MediaOpen', { acc: ACC, sid, role: 'offer', ice_servers: [] });
        transport.emit('calls', 'MediaRemote', { acc: ACC, sid, type: 'answer', sdp: OFFER_SDP });
        transport.emit('calls', 'MediaCandidate', { acc: ACC, sid, candidate: 'candidate:1 1 udp 1 192.0.2.1 9 typ host', mid: '0' });
        await settle();
        expect(calls()[sid]?.state).toBe('ended');
        expect(FakePeerConnection.made).toHaveLength(0);
        expect(transport.notifies('calls', 'local_description')).toEqual([]);
    });

    it('a declined incoming call takes no late <Active>, <PeerState>, <Warning> or <Renegotiated>', async () => {
        const { transport, eng, calls } = await engine();
        transport.emit('calls', 'Incoming', { acc: ACC, sid: 'in', from: 'p@x', video: false });
        eng.reject('in');
        const before = calls()['in'];
        transport.emit('calls', 'Active', { acc: ACC, sid: 'in' });
        transport.emit('calls', 'PeerState', { acc: ACC, sid: 'in', held: 1, audio_muted: 1, video_muted: 0 });
        transport.emit('calls', 'Warning', { acc: ACC, sid: 'in', reason: 'late' });
        transport.emit('calls', 'Renegotiated', { acc: ACC, sid: 'in', video: 1 });
        expect(calls()['in']).toBe(before);
    });

    it('takes the outcome of its <Ended>, and a late <Failed> does not turn a hung-up call into a failed one', async () => {
        const { transport, eng, calls } = await engine();
        const sid = await eng.start(ACC, 'pavel@example.test');
        eng.hangup(sid);
        transport.emit('calls', 'Failed', { acc: ACC, sid, reason: 'media path failed (ICE/DTLS)' });
        expect(calls()[sid]?.state).toBe('ended');
        transport.emit('calls', 'Ended', { acc: ACC, sid, outcome: 'unanswered' });
        expect(calls()[sid]).toMatchObject({ state: 'ended', outcome: 'unanswered' });
    });

    it('a call taken down gets no card again from a late event, nor from the backend still listing it', async () => {
        const { transport, eng, calls } = await engine();
        const sid = await eng.start(ACC, 'pavel@example.test');
        eng.hangup(sid);
        eng.dismiss(sid);
        expect(calls()[sid]).toBeUndefined();
        transport.emit('calls', 'Ringing', { acc: ACC, sid });
        transport.emit('calls', 'Outgoing', { acc: ACC, sid, to: 'pavel@example.test' });
        transport.emit('calls', 'MediaOpen', { acc: ACC, sid, role: 'offer', ice_servers: [] });
        await settle();
        expect(calls()).toEqual({});
        expect(FakePeerConnection.made).toHaveLength(0);
        const hangups = transport.notifies('calls', 'hangup').length;
        eng.seed(ACC, [{ sid, peer: 'pavel@example.test', direction: 'outgoing', state: 'proposed' } as CallRow]);
        expect(calls()).toEqual({});
        // Our hang-up did not reach it: said again.
        expect(transport.notifies('calls', 'hangup')).toHaveLength(hangups + 1);
    });

    it('an incoming call that ended failed does not ring again from a second <Incoming> of the same call', async () => {
        const { transport, eng, calls } = await engine();
        const ring = { acc: ACC, sid: 'tk-over', from: 'pavel@example.test', video: false };
        transport.emit('calls', 'Incoming', ring);
        transport.emit('calls', 'Ended', { acc: ACC, sid: 'tk-over', outcome: 'failed', direction: 'in', duration_ms: 0, video: false });
        transport.emit('calls', 'Incoming', ring);
        expect(calls()['tk-over']?.state).toBe('ended');
        eng.dismiss('tk-over');
        transport.emit('calls', 'Incoming', ring);
        expect(calls()).toEqual({});
    });

    it('is matched by account and sid: the other account\'s call under the same sid goes on', async () => {
        const { transport, eng, calls } = await engine();
        const OTHER = 'pavel@example.test';
        transport.emit('calls', 'Outgoing', { acc: ACC, sid: 'tk-same', to: OTHER });
        transport.emit('calls', 'Incoming', { acc: OTHER, sid: 'tk-same', from: ACC });
        const ring = Object.values(calls()).find((c) => c.acc === OTHER)!;
        eng.hangup('tk-same');
        eng.dismiss('tk-same');
        transport.emit('calls', 'Active', { acc: OTHER, sid: 'tk-same' });
        expect(calls()[ring.key]?.state).toBe('active');
        transport.emit('calls', 'Active', { acc: ACC, sid: 'tk-same' });
        expect(Object.values(calls()).filter((c) => c.acc === ACC)).toEqual([]);
    });
});

// Issue #255: one call at a time. Nothing in libtacky refuses a second
// outgoing call, so the store does: a start on its way, a call up with
// the same person, any other call up.
describe('one call at a time (issue #255)', () => {
    async function storeUp(engineName = 'native') {
        const transport = new StubTransport();
        transport.engine = engineName;
        const backend = new Backend(transport, { timeoutMs: 1000 });
        const store = new Store(backend);
        await backend.start();
        await store.begin();
        transport.emit('conn', 'State', { acc: ACC, state: 'connected' });
        await settle();
        const starts = () => transport.sent.filter((f) => f[0] === 'calls' && f[1] === 'start');
        type Ask = { type: string; title: string; resolve: (ok: boolean) => void };
        const ask = () => store.ui.state.dialog as unknown as Ask | null;
        return { transport, store, starts, ask };
    }

    it('Start pressed twice before the first <Outgoing> places one call', async () => {
        const { transport, store, starts } = await storeUp();
        transport.holdStarts = true;
        store.startCall('pavel@example.test');
        store.startCall('pavel@example.test');
        await settle();
        transport.releaseStarts();
        await settle();
        expect(starts()).toHaveLength(1);
        expect(Object.keys(store.state.calls)).toHaveLength(1);
    });

    it('Start with the same person while a call with them is up shows that call', async () => {
        const { transport, store, starts } = await storeUp();
        store.startCall('pavel@example.test');
        await settle();
        const key = Object.keys(store.state.calls)[0]!;
        transport.emit('calls', 'Active', { acc: ACC, sid: key });
        store.startCall('pavel@example.test');
        await settle();
        expect(starts()).toHaveLength(1);
        expect(store.ui.state.sheets.at(-1)).toMatchObject({ kind: 'call', props: { sid: key } });
    });

    it('Start with someone else while a call is up -- ringing at them too -- asks first, and ends the call on Leave', async () => {
        const { transport, store, starts, ask } = await storeUp();
        store.startCall('pavel@example.test');
        await settle();
        const first = Object.keys(store.state.calls)[0]!;
        transport.emit('calls', 'Ringing', { acc: ACC, sid: first });
        store.startCall('p@x');
        await settle();
        expect(ask()?.title).toBe('Leave the current call?');
        expect(starts()).toHaveLength(1);
        ask()!.resolve(false);
        await settle();
        expect(starts()).toHaveLength(1);
        expect(store.state.calls[first]?.state).toBe('ringing');

        store.startCall('p@x');
        await settle();
        ask()!.resolve(true);
        await settle();
        expect(transport.notifies('calls', 'hangup')).toEqual([{ acc: ACC, sid: first, reason: 'success' }]);
        expect(starts()).toHaveLength(2);
    });

    it('Answer while a call is up asks first', async () => {
        const { transport, store, ask } = await storeUp();
        store.startCall('pavel@example.test');
        await settle();
        const first = Object.keys(store.state.calls)[0]!;
        transport.emit('calls', 'Active', { acc: ACC, sid: first });
        transport.emit('calls', 'Incoming', { acc: 'other@example.test', sid: 'in', from: 'p@x' });
        await settle();
        store.callAction('in', 'accept');
        await settle();
        expect(ask()?.title).toBe('Leave the current call?');
        expect(transport.notifies('calls', 'accept')).toEqual([]);
        ask()!.resolve(true);
        await settle();
        expect(store.state.calls[first]?.state).toBe('ended');
        expect(transport.notifies('calls', 'accept')).toEqual([{ acc: 'other@example.test', sid: 'in' }]);
    });

    it('Answer while our own start is on its way asks first, and the start is hung up as its sid comes', async () => {
        const { transport, store, ask } = await storeUp();
        transport.holdStarts = true;
        store.startCall('pavel@example.test');
        await settle();
        transport.emit('calls', 'Incoming', { acc: ACC, sid: 'in', from: 'p@x' });
        store.callAction('in', 'accept');
        await settle();
        expect(ask()?.title).toBe('Leave the current call?');
        ask()!.resolve(true);
        await settle();
        expect(transport.notifies('calls', 'accept')).toEqual([{ acc: ACC, sid: 'in' }]);
        transport.releaseStarts();
        await settle();
        const ours = Object.values(store.state.calls).find((c) => c.direction === 'outgoing')!;
        expect(transport.notifies('calls', 'hangup')).toEqual([{ acc: ACC, sid: ours.sid, reason: 'success' }]);
        expect(ours.state).toBe('ended');
        expect(store.state.calls['in']?.state).toBe('connecting');
    });
});
