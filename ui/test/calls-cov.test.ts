import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TackyApi } from '../src/protocol/api.js';
import { Calls, DATA_LOW_MARK, type Call } from '../src/state/calls.js';
import { fakeBackend, flush, type FakeTransport } from './fake-transport.js';

/*
 * The corners of the page's half of a call and of a file's data channel:
 * the peer connection refused twice, a data channel that cannot be made,
 * bytes arriving as views and strings, a send that throws, a candidate the
 * browser rejects, a step of the queue that throws, a picked device that
 * cannot be opened, and the browser's own getUserMedia and permission
 * query where the page has none.
 */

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
    removeTrack(t: FakeTrack) {
        this.tracks = this.tracks.filter((x) => x !== t);
    }
}

class FakeChannel {
    readyState = 'open';
    bufferedAmount = 0;
    binaryType = '';
    bufferedAmountLowThreshold = 0;
    sent: unknown[] = [];
    throwOnSend = false;
    throwOnClose = false;
    onopen: (() => void) | null = null;
    onclose: (() => void) | null = null;
    onmessage: ((e: { data: unknown }) => void) | null = null;
    onbufferedamountlow: (() => void) | null = null;
    send(b: unknown) {
        if (this.throwOnSend) throw new Error('queue full');
        this.sent.push(b);
    }
    close() {
        if (this.throwOnClose) throw new Error('already closed');
        this.readyState = 'closed';
    }
}

class FakePc {
    static made: FakePc[] = [];
    channel = new FakeChannel();
    refuseChannel = false;
    rejectCandidate = false;
    failOffer = false;
    senders: Array<{ track: FakeTrack | null; replaceTrack?: (t: FakeTrack) => Promise<void> }> = [];
    connectionState = 'new';
    localDescription: { sdp: string } | null = null;
    onicecandidate: ((e: { candidate: { candidate: string; sdpMid: string | null } | null }) => void) | null = null;
    onconnectionstatechange: (() => void) | null = null;
    ontrack: unknown = null;
    ondatachannel: ((e: { channel: FakeChannel }) => void) | null = null;
    closed = false;
    constructor(readonly config: RTCConfiguration) {
        FakePc.made.push(this);
    }
    createDataChannel() {
        if (this.refuseChannel) throw new Error('SCTP off');
        return this.channel;
    }
    addTrack(track: FakeTrack) {
        this.senders.push({ track });
    }
    getSenders() {
        return this.senders;
    }
    async createOffer() {
        if (this.failOffer) throw new Error('no codecs');
        return { type: 'offer', sdp: 'v=0 offer' };
    }
    async setLocalDescription(d: { sdp: string }) {
        this.localDescription = d;
    }
    async addIceCandidate() {
        if (this.rejectCandidate) throw new Error('bad candidate');
    }
    async getStats() {
        throw new Error('no stats here');
    }
    close() {
        this.closed = true;
    }
}

let refuse = 0;
let refuseNext = false;
let mediaFails: Error | null = null;
let noAudio = false;

async function engine(deps: Partial<ConstructorParameters<typeof Calls>[2]> | null = {}) {
    const { transport, backend } = await fakeBackend();
    const api = new TackyApi(backend);
    let calls: Record<string, Call> = {};
    const eng = new Calls(
        api,
        (c) => (calls = c),
        deps === null
            ? {}
            : {
                  peerConnection: (cfg) => {
                      if (refuse > 0) {
                          refuse--;
                          throw new Error('WebRTC is off');
                      }
                      const pc = new FakePc(cfg);
                      if (refuseNext) pc.refuseChannel = true;
                      return pc as unknown as RTCPeerConnection;
                  },
                  userMedia: async (c) => {
                      if (mediaFails) throw mediaFails;
                      const s = new FakeStream();
                      if (!noAudio) s.addTrack(new FakeTrack('audio'));
                      if (c.video) s.addTrack(new FakeTrack('video'));
                      return s as unknown as MediaStream;
                  },
                  ...deps,
              },
    );
    return { transport, eng, calls: () => calls };
}

const notifies = (t: FakeTransport, method: string) => t.calls('calls', method).map(([a]) => a);

const ACC = 'ann@example.test';
const SERVERS = [{ urls: 'stun:stun.example.test' }];

beforeEach(() => {
    FakePc.made = [];
    refuse = 0;
    refuseNext = false;
    mediaFails = null;
    noAudio = false;
    vi.stubGlobal('MediaStream', FakeStream);
});
afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

describe("a file's data channel", () => {
    it('tells the backend the transfer failed when no peer connection can be made, with or without servers', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        const { transport, eng } = await engine();
        refuse = 2;
        eng.handle('MediaOpen', { acc: ACC, sid: 'f1', data: true, role: 'offer', ice_servers: SERVERS as never });
        expect(notifies(transport, 'media_failed')).toEqual([{ acc: ACC, sid: 'f1', reason: 'peer connection unavailable: WebRTC is off' }]);
        expect(FakePc.made).toHaveLength(0);

        // Only the servers refused: it goes on without them, and says so in the console.
        refuse = 1;
        eng.handle('MediaOpen', { acc: ACC, sid: 'f2', data: true, role: 'offer', ice_servers: SERVERS as never });
        expect(FakePc.made).toHaveLength(1);
        expect(FakePc.made[0]!.config.iceServers).toEqual([]);
        expect(warn).toHaveBeenCalledWith(expect.stringContaining('transferring without them'), 'WebRTC is off', '1 server (stun:stun.example.test)');
    });

    it('never says a TURN server\'s username or credential in the console (AUD-J B-3)', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        const { eng } = await engine();
        refuse = 1;
        const turn = [
            { urls: ['turn:turn.example.test:3478?transport=udp', 'turns:turn.example.test:5349'], username: '1767000000:ann', credential: 'S3CRET-CRED' },
            { urls: 'stun:[2001:db8::1]:3478' },
        ];
        eng.handle('MediaOpen', { acc: ACC, sid: 'f3', data: true, role: 'offer', ice_servers: turn as never });
        expect(warn).toHaveBeenCalledWith(expect.stringContaining('without them'), 'WebRTC is off', '2 servers (turn:turn.example.test, turns:turn.example.test, stun:[2001:db8::1])');
        expect(JSON.stringify(warn.mock.calls)).not.toMatch(/S3CRET|1767000000|ann|3478|transport/);
    });

    it('fails the transfer when the channel cannot be made, closing the pc', async () => {
        const { transport, eng } = await engine();
        refuseNext = true;
        eng.handle('MediaOpen', { acc: ACC, sid: 'f1', data: true, role: 'offer', ice_servers: [] });
        expect(notifies(transport, 'media_failed')).toEqual([{ acc: ACC, sid: 'f1', reason: 'data channel unavailable: SCTP off' }]);
        expect(FakePc.made[0]!.closed).toBe(true);
    });

    it("carries the peer's bytes whatever shape they come in, and the pc's candidates and states", async () => {
        const { transport, eng } = await engine();
        eng.handle('MediaOpen', { acc: ACC, sid: 'f1', data: true, role: 'answer', ice_servers: [] });
        const pc = FakePc.made[0]!;
        const ch = new FakeChannel();
        pc.ondatachannel!({ channel: ch });
        expect(ch.binaryType).toBe('arraybuffer');
        expect(ch.bufferedAmountLowThreshold).toBe(DATA_LOW_MARK);
        ch.onopen!();
        expect(notifies(transport, 'data_state')).toEqual([{ acc: ACC, sid: 'f1', state: 'open' }]);

        ch.onmessage!({ data: new Uint8Array([1, 2, 3]).subarray(1) });
        ch.onmessage!({ data: 'hi' });
        ch.onmessage!({ data: 42 });
        expect(notifies(transport, 'data_message').map((a) => a.b64)).toEqual(['AgM=', 'aGk=', '']);

        pc.onicecandidate!({ candidate: null });
        pc.onicecandidate!({ candidate: { candidate: 'candidate:1 1 udp 1 1.2.3.4 5 typ host', sdpMid: null } });
        expect(notifies(transport, 'local_candidate')).toEqual([{ acc: ACC, sid: 'f1', candidate: 'candidate:1 1 udp 1 1.2.3.4 5 typ host', mid: '' }]);
        pc.connectionState = 'connected';
        pc.onconnectionstatechange!();
        expect(notifies(transport, 'media_state')).toEqual([{ acc: ACC, sid: 'f1', state: 'connected' }]);

        // The peer's channel closing is told; ours closing (MediaDataClose) is the backend's own.
        ch.onclose!();
        expect(notifies(transport, 'data_state').at(-1)).toEqual({ acc: ACC, sid: 'f1', state: 'closed' });
        eng.handle('MediaDataClose', { acc: ACC, sid: 'f1' });
        expect(ch.readyState).toBe('closed');
    });

    it('drops a chunk the channel will not take, and reports no low for it', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        const { transport, eng } = await engine();
        eng.handle('MediaOpen', { acc: ACC, sid: 'f1', data: true, role: 'offer', ice_servers: [] });
        const ch = FakePc.made[0]!.channel;
        ch.throwOnSend = true;
        eng.handle('MediaData', { acc: ACC, sid: 'f1', b64: 'AQID' });
        await flush();
        expect(warn).toHaveBeenCalledWith('anotherim: data channel send failed', 'queue full');
        expect(notifies(transport, 'data_low')).toEqual([]);
    });

    it('closes cleanly even when its channel throws on close', async () => {
        const { transport, eng } = await engine();
        eng.handle('MediaOpen', { acc: ACC, sid: 'f1', data: true, role: 'offer', ice_servers: [] });
        const pc = FakePc.made[0]!;
        pc.channel.throwOnClose = true;
        eng.handle('MediaClose', { acc: ACC, sid: 'f1' });
        expect(pc.closed).toBe(true);
        // A chunk after the close has nowhere to go.
        eng.handle('MediaData', { acc: ACC, sid: 'f1', b64: 'AQID' });
        expect(pc.channel.sent).toEqual([]);
        expect(notifies(transport, 'data_state')).toEqual([]);
    });
});

describe("a call's peer connection", () => {
    it('fails the call when the pc is refused with and without the servers', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        const { transport, eng } = await engine();
        eng.handle('Incoming', { acc: ACC, sid: 'c1', from: 'p@x' });
        refuse = 2;
        eng.handle('MediaOpen', { acc: ACC, sid: 'c1', role: 'answer', ice_servers: SERVERS as never });
        expect(notifies(transport, 'media_failed')).toEqual([{ acc: ACC, sid: 'c1', reason: 'peer connection unavailable: WebRTC is off' }]);
        expect(warn).not.toHaveBeenCalled();
    });

    it('under relay_only (Hide my IP address) opens with the relay policy and never retries without it', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        const { transport, eng } = await engine();
        const TURN = [{ urls: 'turn:turn.example.test:3478?transport=udp', username: 'u', credential: 'p' }];
        eng.handle('Incoming', { acc: ACC, sid: 'c1', from: 'p@x' });
        eng.handle('MediaOpen', { acc: ACC, sid: 'c1', role: 'answer', ice_servers: TURN as never, relay_only: true });
        expect(FakePc.made[0]!.config).toEqual({ iceServers: TURN, iceTransportPolicy: 'relay' });
        // A file's pc too.
        eng.handle('MediaOpen', { acc: ACC, sid: 'f1', data: true, role: 'offer', ice_servers: TURN as never, relay_only: true });
        expect(FakePc.made[1]!.config.iceTransportPolicy).toBe('relay');
        // The constructor refusing the servers: the call fails rather than
        // gather every address without them.
        eng.handle('Incoming', { acc: ACC, sid: 'c2', from: 'p@x' });
        refuse = 1;
        eng.handle('MediaOpen', { acc: ACC, sid: 'c2', role: 'answer', ice_servers: TURN as never, relay_only: true });
        expect(FakePc.made).toHaveLength(2);
        expect(notifies(transport, 'media_failed')).toEqual([{ acc: ACC, sid: 'c2', reason: 'peer connection unavailable: WebRTC is off' }]);
        expect(warn).not.toHaveBeenCalled();
        // Without relay_only the policy is the browser's own.
        eng.handle('Incoming', { acc: ACC, sid: 'c3', from: 'p@x' });
        eng.handle('MediaOpen', { acc: ACC, sid: 'c3', role: 'answer', ice_servers: TURN as never });
        expect(FakePc.made[2]!.config).toEqual({ iceServers: TURN });
    });

    it('goes on past a candidate the browser rejects', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        const { transport, eng } = await engine();
        eng.handle('Incoming', { acc: ACC, sid: 'c1', from: 'p@x' });
        eng.handle('MediaOpen', { acc: ACC, sid: 'c1', role: 'answer', ice_servers: [] });
        FakePc.made[0]!.rejectCandidate = true;
        eng.handle('MediaCandidate', { acc: ACC, sid: 'c1', candidate: 'candidate:x', mid: '0' });
        await flush();
        expect(warn).toHaveBeenCalledWith('anotherim: candidate rejected', 'bad candidate');
        expect(notifies(transport, 'media_failed')).toEqual([]);
    });

    it('logs a step of its queue that throws, and the next still runs', async () => {
        const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
        const { transport, eng } = await engine();
        eng.handle('Outgoing', { acc: ACC, sid: 'c1', to: 'p@x' });
        eng.handle('MediaOpen', { acc: ACC, sid: 'c1', role: 'offer', ice_servers: [] });
        FakePc.made[0]!.failOffer = true;
        await flush();
        expect(error).toHaveBeenCalledWith('anotherim: call media step failed', 'no codecs');
        eng.handle('MediaCandidate', { acc: ACC, sid: 'c1', candidate: 'candidate:x', mid: '0' });
        await flush();
        expect(notifies(transport, 'local_description')).toEqual([]);
    });

    it('has no stats where the browser refuses them, and for a call with none', async () => {
        const { eng } = await engine();
        eng.handle('Incoming', { acc: ACC, sid: 'c1', from: 'p@x' });
        expect(await eng.stats('c1')).toBeNull();
        eng.handle('MediaOpen', { acc: ACC, sid: 'c1', role: 'answer', ice_servers: [] });
        expect(await eng.stats('c1')).toBeNull();
        expect(eng.calls.c1?.state).toBe('connecting');
    });

    it('says on the card when a newly picked microphone cannot be opened, and keeps the call', async () => {
        const { eng, calls } = await engine();
        eng.handle('Incoming', { acc: ACC, sid: 'c1', from: 'p@x' });
        eng.handle('MediaOpen', { acc: ACC, sid: 'c1', role: 'answer', ice_servers: [] });
        await flush();
        const pc = FakePc.made[0]!;
        pc.senders[0]!.replaceTrack = async () => undefined;
        mediaFails = Object.assign(new Error('busy'), { name: 'NotReadableError' });
        eng.swapInput('capture');
        await flush();
        expect(calls().c1?.warning).toBe('The microphone is in use by another application.');
        expect(pc.closed).toBe(false);
    });

    it('keeps the old microphone when the new pick brings no audio track, and lets the new stream go', async () => {
        const { eng } = await engine();
        eng.handle('Incoming', { acc: ACC, sid: 'c1', from: 'p@x' });
        eng.handle('MediaOpen', { acc: ACC, sid: 'c1', role: 'answer', ice_servers: [] });
        await flush();
        const pc = FakePc.made[0]!;
        const replaced: FakeTrack[] = [];
        const old = pc.senders[0]!.track!;
        pc.senders[0]!.replaceTrack = async (t) => void replaced.push(t);
        noAudio = true;
        eng.swapInput('capture');
        await flush();
        expect(replaced).toEqual([]);
        expect(old.stopped).toBe(false);
    });

    it('closes every pc on release, the cards staying', async () => {
        const { eng, calls } = await engine();
        eng.handle('Incoming', { acc: ACC, sid: 'c1', from: 'p@x' });
        eng.handle('MediaOpen', { acc: ACC, sid: 'c1', role: 'answer', ice_servers: [] });
        eng.handle('MediaOpen', { acc: ACC, sid: 'f1', data: true, role: 'offer', ice_servers: [] });
        eng.release();
        expect(FakePc.made.every((p) => p.closed)).toBe(true);
        expect(calls().c1?.peer).toBe('p@x');
    });

    it('says the call is not encrypted when the backend says so', async () => {
        const { eng, calls } = await engine();
        eng.handle('Incoming', { acc: ACC, sid: 'c1', from: 'p@x' });
        eng.handle('Encryption', { acc: ACC, sid: 'c1', encryption: 'omemo', trust: 'trusted' });
        expect(calls().c1).toMatchObject({ encryption: 'omemo', trust: 'trusted' });
        eng.handle('Encryption', { acc: ACC, sid: 'c1', encryption: 'dtls' });
        expect(calls().c1).toMatchObject({ encryption: 'none', trust: '' });
        // An event the page has no use for changes nothing.
        const before = calls();
        eng.handle('Something', { acc: ACC, sid: 'c1' });
        expect(calls()).toBe(before);
    });
});

describe("the browser's own media, where the page was given none", () => {
    it('fails the call in words when there is no mediaDevices (plain http)', async () => {
        vi.stubGlobal('navigator', {});
        const { transport, eng } = await engine({ peerConnection: (cfg) => new FakePc(cfg) as unknown as RTCPeerConnection, userMedia: undefined });
        eng.handle('Incoming', { acc: ACC, sid: 'c1', from: 'p@x' });
        eng.handle('MediaOpen', { acc: ACC, sid: 'c1', role: 'answer', ice_servers: [] });
        await flush();
        expect(notifies(transport, 'media_failed')).toEqual([
            { acc: ACC, sid: 'c1', reason: 'This page cannot reach the microphone: it is not served over HTTPS.' },
        ]);
    });

    it("uses the browser's getUserMedia when there is one", async () => {
        const stream = new FakeStream();
        stream.addTrack(new FakeTrack('audio'));
        const getUserMedia = vi.fn(async () => stream);
        vi.stubGlobal('navigator', { mediaDevices: { getUserMedia } });
        const { eng } = await engine({ peerConnection: (cfg) => new FakePc(cfg) as unknown as RTCPeerConnection, userMedia: undefined });
        eng.handle('Incoming', { acc: ACC, sid: 'c1', from: 'p@x' });
        eng.handle('MediaOpen', { acc: ACC, sid: 'c1', role: 'answer', ice_servers: [] });
        await flush();
        expect(getUserMedia).toHaveBeenCalledTimes(1);
        expect(FakePc.made[0]!.senders.map((s) => s.track)).toEqual(stream.tracks);
    });

    it('does not ring when the browser has the microphone denied, and rings when it cannot tell', async () => {
        vi.stubGlobal('navigator', { permissions: { query: async () => ({ state: 'denied' }) } });
        const { transport, eng } = await engine();
        expect(await eng.place(ACC, 'p@x', false, true)).toBeNull();
        expect(transport.calls('calls', 'start')).toEqual([]);

        // A browser that does not know the permission's name throws: no answer, so it rings.
        vi.stubGlobal('navigator', {
            permissions: {
                query: async () => {
                    throw new TypeError('microphone is not a PermissionName');
                },
            },
        });
        const placed = eng.place(ACC, 'p@x', false, true);
        await flush();
        expect(transport.calls('calls', 'start')).toHaveLength(1);
        transport.answer('calls', 'start', 'sid-1');
        expect(await placed).toBe('sid-1');

        // And one with no permissions API at all.
        vi.stubGlobal('navigator', {});
        const again = eng.place(ACC, 'p@x', false, true);
        await flush();
        expect(transport.calls('calls', 'start')).toHaveLength(2);
        transport.answer('calls', 'start', 'sid-2');
        expect(await again).toBe('sid-2');
    });
});
