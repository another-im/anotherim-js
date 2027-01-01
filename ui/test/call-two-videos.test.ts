import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import { TackyApi } from '../src/protocol/api.js';
import type { InboundFrame, JsonValue, OutboundFrame } from '../src/protocol/frames.js';
import type { MediaEngine } from '../src/protocol/model.js';
import type { Transport } from '../src/protocol/transport.js';
import { Calls, type Call } from '../src/state/calls.js';
import { knownExtensions, markedScreens, ownFrames, ownPicture, peerScreenVideo, refusal, sameNumbers, withinOffer, withOurLines } from '../src/state/call-video.js';
import { snapshotOf } from '../src/state/call-window.js';

/*
 * Camera and screen at the same time in a one-to-one call (libtacky 1.5.0,
 * issue #101 there: docs/modules/calls.md "Camera and screen at the same
 * time"), on the page's peer connection and on the native engine. The
 * events and their order are calls.tcl's; the fake peer connection has the
 * parts of a browser's that matter here: a line's mid, a transceiver of its
 * own for a track, a line an answer rejects, and what Chromium does at a
 * rollback of our offer: every picture it receives stands still for good.
 */

class FakeTrack {
    static n = 0;
    readonly id = `t${++FakeTrack.n}`;
    enabled = true;
    stopped = false;
    contentHint = '';
    onended: (() => void) | null = null;
    constructor(
        readonly kind: 'audio' | 'video',
        readonly label: string = kind,
    ) {}
    stop() {
        this.stopped = true;
    }
    end() {
        this.stopped = true;
        this.onended?.();
    }
}

class FakeMediaStream {
    tracks: FakeTrack[];
    constructor(tracks: FakeTrack[] = []) {
        this.tracks = [...tracks];
    }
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
        if (!this.tracks.includes(t)) this.tracks.push(t);
    }
    removeTrack(t: FakeTrack) {
        this.tracks = this.tracks.filter((x) => x !== t);
    }
}

interface FakeTransceiver {
    mid: string | null;
    direction: RTCRtpTransceiverDirection;
    currentDirection: RTCRtpTransceiverDirection | null;
    sender: { track: FakeTrack | null; replaceTrack(t: FakeTrack | null): Promise<void> };
    receiver: { track: FakeTrack };
    /** Made by addTrack: the only kind a peer's offered line may take over. */
    byTrack: boolean;
    stop(): void;
}

class FakePeerConnection {
    static made: FakePeerConnection[] = [];
    /** Firefox: the ids in its description are its own. */
    static ownIds = false;
    localDescription: RTCSessionDescriptionInit | null = null;
    currentLocalDescription: RTCSessionDescriptionInit | null = null;
    currentRemoteDescription: RTCSessionDescriptionInit | null = null;
    /** A rollback came over a picture the pc receives. */
    frozen = false;
    signalingState: RTCSignalingState = 'stable';
    connectionState: RTCPeerConnectionState = 'new';
    lines: FakeTransceiver[] = [];
    #mids = 0;
    #theirs: RTCSessionDescriptionInit | null = null;
    /** The mids given to the offer that is not answered yet. */
    #offered: FakeTransceiver[] = [];
    onicecandidate: unknown = null;
    onconnectionstatechange: unknown = null;
    ontrack: ((e: { track: FakeTrack; transceiver: FakeTransceiver }) => void) | null = null;
    ondatachannel: unknown = null;
    constructor() {
        FakePeerConnection.made.push(this);
    }
    #line(kind: 'audio' | 'video', direction: RTCRtpTransceiverDirection, track: FakeTrack | null, byTrack: boolean, label = ''): FakeTransceiver {
        const tr: FakeTransceiver = {
            mid: null,
            direction,
            currentDirection: null,
            sender: {
                track,
                async replaceTrack(t) {
                    this.track = t;
                },
            },
            receiver: { track: new FakeTrack(kind, label) },
            byTrack,
            stop() {
                this.direction = 'stopped';
                this.currentDirection = 'stopped';
            },
        };
        this.lines.push(tr);
        return tr;
    }
    addTrack(track: FakeTrack) {
        // As a browser's: any line of the kind that never sent takes it.
        const free = this.lines.find((l) => l.receiver.track.kind === track.kind && !l.sender.track && l.direction !== 'stopped');
        if (free) {
            free.sender.track = track;
            free.direction = 'sendrecv';
            return free.sender;
        }
        return this.#line(track.kind, 'sendrecv', track, true).sender;
    }
    addTransceiver(track: FakeTrack, init: RTCRtpTransceiverInit) {
        return this.#line(track.kind, init.direction!, track, false);
    }
    removeTrack(sender: unknown) {
        const l = this.lines.find((x) => x.sender === sender)!;
        l.sender.track = null;
        l.direction = l.direction === 'sendrecv' ? 'recvonly' : 'inactive';
    }
    getTransceivers() {
        return this.lines;
    }
    getSenders() {
        return this.lines.map((t) => t.sender);
    }
    rolledBack = 0;
    offerOptions: Array<RTCOfferOptions | undefined> = [];
    async createOffer(options?: RTCOfferOptions) {
        this.offerOptions.push(options);
        let sdp = 'v=0\r\n';
        this.#offered = [];
        for (const l of this.lines) {
            if (l.direction === 'stopped') continue;
            if (l.mid === null) {
                l.mid = `m${this.#mids++}`;
                this.#offered.push(l);
            }
            sdp += `m=${l.receiver.track.kind} 9 UDP/TLS/RTP/SAVPF 96\r\na=mid:${l.mid}\r\na=${l.direction}\r\n${l.sender.track ? `a=msid:- ${FakePeerConnection.ownIds ? `{${l.mid}-x}` : l.sender.track.id}\r\n` : ''}`;
        }
        return { type: 'offer' as const, sdp };
    }
    async createAnswer() {
        return { type: 'answer' as const, sdp: `v=0\r\n${this.lines.map((l) => `a=${l.mid}:${l.direction}\r\n`).join('')}` };
    }
    async setLocalDescription(d: RTCSessionDescriptionInit) {
        if (d.type === 'rollback') {
            this.localDescription = this.currentLocalDescription;
            this.signalingState = 'stable';
            for (const l of this.#offered) l.mid = null;
            this.#offered = [];
            this.rolledBack++;
            return;
        }
        this.localDescription = d;
        this.signalingState = d.type === 'offer' ? 'have-local-offer' : 'stable';
        if (d.type !== 'answer') return;
        this.currentLocalDescription = d;
        this.currentRemoteDescription = this.#theirs;
        this.#settle();
    }
    async setRemoteDescription(d: RTCSessionDescriptionInit) {
        if (d.type === 'answer') {
            this.signalingState = 'stable';
            this.#offered = [];
            this.currentLocalDescription = this.localDescription;
            this.currentRemoteDescription = d;
            for (const m of (d.sdp ?? '').matchAll(/^m=\w+ 0 [^\n]*(?:\n(?!m=)[^\n]*)*?\na=mid:(\S+)/gm)) this.lines.find((l) => l.mid === m[1])?.stop();
            this.lines = this.lines.filter((l) => l.direction !== 'stopped');
            this.#settle();
            return;
        }
        this.#theirs = d;
        // The browser's implicit rollback: the lines of our offer have no mid again.
        if (this.signalingState === 'have-local-offer') {
            this.frozen = true;
            for (const l of this.#offered) l.mid = null;
        }
        this.#offered = [];
        const count = (sdp?: string) => (sdp ?? '').match(/^m=/gm)?.length ?? 0;
        if (count(d.sdp) < count(this.currentLocalDescription?.sdp)) throw new Error("The order of m-lines in subsequent offer doesn't match order from previous offer/answer.");
        this.signalingState = 'have-remote-offer';
        for (const section of (d.sdp ?? '').split(/\r\n(?=m=)/).slice(1)) {
            const mid = /a=mid:(\S+)/.exec(section)![1]!;
            const port = /^m=(\w+) (\d+)/.exec(section)!;
            const known = this.lines.find((l) => l.mid === mid);
            if (known) {
                if (port[2] === '0') known.stop();
                continue;
            }
            if (port[2] === '0') continue;
            const kind = port[1] as 'audio' | 'video';
            const dir = /a=(sendrecv|sendonly|recvonly|inactive)/.exec(section)![1];
            const line =
                (dir !== 'sendonly' ? this.lines.find((l) => l.mid === null && l.byTrack && l.receiver.track.kind === kind && l.direction !== 'stopped') : undefined) ??
                this.#line(kind, 'recvonly', null, false, mid);
            line.mid = mid;
            this.ontrack?.({ track: line.receiver.track, transceiver: line });
        }
    }
    async addIceCandidate() {}
    /** Sound received. */
    packets = 0;
    /** When the peer last reported on ours. */
    report = 0;
    async getStats() {
        return new Map<string, object>([
            ['in', { type: 'inbound-rtp', kind: 'audio', packetsReceived: this.packets }],
            ['rr', { type: 'remote-inbound-rtp', kind: 'audio', timestamp: this.report }],
        ]);
    }
    close() {}
    #settle() {
        for (const l of this.lines) if (l.currentDirection !== 'stopped' && l.mid !== null) l.currentDirection = l.direction;
    }
}

class StubTransport implements Transport {
    sent: OutboundFrame[] = [];
    status: JsonValue = { media: { backend: 'webrtc', fallback: false, reason: '', requested: 'webrtc' }, backends: {}, screen: true };
    refuse = new Set<string>();
    #onFrame: ((f: InboundFrame) => void) | null = null;
    async start(onFrame: (f: InboundFrame) => void) {
        this.#onFrame = onFrame;
    }
    async stop() {
        this.#onFrame = null;
    }
    send(frame: OutboundFrame) {
        this.sent.push(frame);
        const token = frame[3] as number | undefined;
        if (token === undefined) return;
        const method = String(frame[1]);
        queueMicrotask(() => this.#onFrame?.(this.refuse.has(method) ? ['error', token, `${method}: no`] : ['result', token, method === 'status' ? this.status : null]));
    }
    to(method: string): Array<Record<string, unknown>> {
        return this.sent.filter((f) => f[0] === 'calls' && f[1] === method).map((f) => f[2] as Record<string, unknown>);
    }
}

const ACC = 'ann@example.test';
const PEER = 'pavel@example.test';
const SID = 'tk-1';
const settle = async () => {
    for (let i = 0; i < 3; i++) await new Promise((r) => setTimeout(r, 0));
};

let display: () => Promise<MediaStream>;
let screens: FakeTrack[] = [];
let cameras: FakeTrack[] = [];

/** One section of the peer's offer: a camera's, or its screen's as libtacky marks it. */
const camera = (mid: string) => `m=video 9 UDP/TLS/RTP/SAVPF 96\r\na=mid:${mid}\r\na=sendrecv\r\n`;
const slides = (mid: string, port = 9) => `m=video ${port} UDP/TLS/RTP/SAVPF 96\r\na=mid:${mid}\r\na=sendonly\r\na=content:slides\r\n`;
const offerOf = (...sections: string[]) => `v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\na=mid:m0\r\na=sendrecv\r\n${sections.join('')}`;

async function rig(opts: { engine?: MediaEngine; video?: boolean; both?: boolean; asked?: boolean } = {}) {
    const { engine = 'remote', video = true, both = true, asked = true } = opts;
    const transport = new StubTransport();
    const backend = new Backend(transport, { timeoutMs: 1000 });
    await backend.start();
    let calls: Record<string, Call> = {};
    const eng = new Calls(new TackyApi(backend), (c) => (calls = c), {
        peerConnection: () => new FakePeerConnection() as unknown as RTCPeerConnection,
        userMedia: async (c) => {
            const s = new FakeMediaStream();
            if (c.audio) s.addTrack(new FakeTrack('audio', 'mic'));
            if (c.video) {
                cameras.push(new FakeTrack('video', 'camera'));
                s.addTrack(cameras.at(-1)!);
            }
            return s as unknown as MediaStream;
        },
        displayMedia: () => display(),
        twoVideos: asked,
        legAudio: () => undefined,
    });
    eng.useEngine(() => engine);
    const refused: Call[] = [];
    eng.onVideoRefused((c) => refused.push(c));
    const ev = (name: string, args: Record<string, JsonValue> = {}) => eng.handle(name, { acc: ACC, sid: SID, ...args });
    ev('Outgoing', { to: PEER, video });
    if (engine === 'remote') {
        ev('MediaOpen', { role: 'offer', video, ice_servers: [] });
        await settle();
        ev('MediaRemote', { type: 'answer', sdp: 'v=0\r\n' });
    }
    ev('Active');
    if (engine === 'native' && video) {
        ev('VideoPreview', { name: '/c/self.sock', direction: 'preview' });
        ev('VideoTrack', { mid: 'video', name: '/c/peer.sock' });
    }
    await settle();
    if (both) ev('ScreenWithCamera', { enabled: 1 });
    transport.sent = [];
    const pc = FakePeerConnection.made.at(-1)!;
    /** The page's share up to the peer's yes. */
    const share = async () => {
        eng.shareScreen(SID, true);
        await settle();
        ev('ScreenShare', { jid: ACC, enabled: 1 });
        ev('MediaAddScreen');
        await settle();
    };
    /** The end of an exchange, as libtacky says it. */
    const over = async (local: boolean, remote: boolean, args: Record<string, JsonValue> = {}) => {
        ev('Renegotiated', { video_local: local, video_remote: remote, ...args });
        await settle();
    };
    return { transport, eng, pc, ev, share, over, refused, call: () => calls[SID]! };
}

beforeEach(() => {
    FakePeerConnection.made = [];
    FakePeerConnection.ownIds = false;
    screens = [];
    cameras = [];
    display = async () => {
        screens.push(new FakeTrack('video', 'screen'));
        return new FakeMediaStream([screens.at(-1)!]) as unknown as MediaStream;
    };
    vi.stubGlobal('MediaStream', FakeMediaStream);
});
afterEach(() => vi.unstubAllGlobals());

const videoOf = (s: MediaStream | null | undefined) => (s?.getVideoTracks() ?? []) as unknown as FakeTrack[];

describe('our screen beside the camera, on the page', () => {
    it('goes on a line of its own, send only, offered with its msid track `screen`; the camera stays', async () => {
        const r = await rig();
        const camLine = r.pc.lines[1]!;
        await r.share();
        expect(r.transport.to('set_screen_share')).toEqual([{ acc: ACC, sid: SID, enabled: 1 }]);
        expect(r.pc.lines[2]).toMatchObject({ direction: 'sendonly', sender: { track: screens[0] } });
        expect(camLine.sender.track).toBe(cameras[0]);
        const offer = r.transport.to('local_description');
        expect(offer.map((d) => d.type)).toEqual(['offer']);
        expect(String(offer[0]!.sdp)).toMatch(/a=mid:m2\r\na=sendonly\r\na=msid:- screen\r\n/);
        expect(r.call()).toMatchObject({ screen: true, beside: true, cameraOff: false });
        // Our self-view stays the camera, the mirror's side and all.
        expect(ownPicture(r.call())).toEqual({ stream: r.call().localStream, name: '', screen: false });
        expect(videoOf(r.call().localStream)).toEqual([cameras[0]]);
        expect(screens[0]!.contentHint).toBe('detail');
        // Nothing was said of the camera.
        expect(r.transport.to('set_mute')).toEqual([]);
    });

    it("a browser that writes ids of its own (Firefox) has the screen's line named all the same", async () => {
        FakePeerConnection.ownIds = true;
        const r = await rig();
        await r.share();
        const sdp = String(r.transport.to('local_description').at(-1)!.sdp);
        expect(sdp.match(/a=msid:.*/g)!.map((x) => x.trim()).at(-1)).toBe('a=msid:- screen');
        expect(sdp.match(/ screen\r/g)).toHaveLength(1);
    });

    it("the peer's answer reaches the pc within our offer", async () => {
        const r = await rig();
        await r.share();
        const set = vi.spyOn(r.pc, 'setRemoteDescription');
        r.ev('MediaRemote', { type: 'answer', sdp: 'v=0\r\nm=audio 9 X 111\r\na=mid:m0\r\na=extmap:2 http://x/abs-send-time\r\na=sendrecv\r\n' });
        await settle();
        expect(set.mock.calls.at(-1)![0].sdp).not.toContain('extmap');
    });

    it('stopped from the browser\'s own bar: the screen ends alone, its line off in the next offer', async () => {
        const r = await rig();
        await r.share();
        r.ev('MediaRemote', { type: 'answer', sdp: 'v=0\r\n' });
        await r.over(true, true);
        screens[0]!.end();
        expect(r.call()).toMatchObject({ screen: false, beside: false, cameraOff: false });
        expect(r.transport.to('set_screen_share').at(-1)).toEqual({ acc: ACC, sid: SID, enabled: 0 });
        r.ev('MediaRemoveScreen');
        r.ev('ScreenShare', { jid: ACC, enabled: 0 });
        await settle();
        expect(r.pc.lines[2]).toMatchObject({ direction: 'inactive', sender: { track: null } });
        expect(r.transport.to('local_description')).toHaveLength(2);
        expect(r.pc.lines[1]!.sender.track).toBe(cameras[0]);
        expect(cameras[0]!.stopped).toBe(false);
        // Shared again: a line of its own again.
        r.ev('MediaRemote', { type: 'answer', sdp: 'v=0\r\n' });
        await r.over(true, true);
        await r.share();
        expect(r.pc.lines[3]).toMatchObject({ direction: 'sendonly', sender: { track: screens[1] } });
    });

    it('the button lets the capture go at once, whatever the call is busy with', async () => {
        const r = await rig();
        await r.share();
        // The peer has not answered yet.
        r.eng.shareScreen(SID, false);
        expect(screens[0]!.stopped).toBe(true);
        expect(r.call().screen).toBe(false);
    });

    it('the picker closed is a no: nothing is asked of libtacky and nothing said; a failure is said', async () => {
        const r = await rig();
        display = () => Promise.reject(Object.assign(new Error('denied'), { name: 'NotAllowedError' }));
        await r.share();
        expect(r.transport.to('set_screen_share').filter((a) => a.enabled)).toEqual([]);
        expect(r.call()).toMatchObject({ screen: false, warning: '' });
    });

    it('from the pick on the button says the screen is captured, and stops it before libtacky asked for the line', async () => {
        const r = await rig();
        r.eng.shareScreen(SID, true);
        await settle();
        // The share waits behind another exchange: no <MediaAddScreen> yet.
        expect(r.call()).toMatchObject({ screen: true, beside: true, cameraOff: false });
        expect(screens[0]!.stopped).toBe(false);
        r.eng.shareScreen(SID, false);
        expect(screens[0]!.stopped).toBe(true);
        expect(r.call()).toMatchObject({ screen: false, beside: false, screenStream: null });
        expect(r.transport.to('set_screen_share').map((a) => a.enabled)).toEqual([1, 0]);
        // It comes late all the same: nothing is picked anew, no line is made.
        r.ev('MediaAddScreen');
        await settle();
        expect(screens).toHaveLength(1);
        expect(r.pc.lines).toHaveLength(2);
    });

    it("stopped from the browser's own bar before its line: over at libtacky too", async () => {
        const r = await rig();
        r.eng.shareScreen(SID, true);
        await settle();
        screens[0]!.end();
        expect(r.call().screen).toBe(false);
        expect(r.transport.to('set_screen_share').at(-1)).toMatchObject({ enabled: 0 });
    });

    it.each<[string, (r: Awaited<ReturnType<typeof rig>>) => void]>([
        ['<ScreenWithCamera> 0', (r) => r.ev('ScreenWithCamera', { enabled: 0 })],
        ["the refusal's warning", (r) => r.ev('Warning', { reason: 'the screen was not shared: no answer to the content-add' })],
        ['our <ScreenShare> 0 with no track taken', (r) => r.ev('ScreenShare', { jid: ACC, enabled: 0 })],
        ['the call over', (r) => r.ev('Ended', { outcome: 'ended' })],
    ])('a picked screen that is never asked for is captured no longer: %s', async (_what, over) => {
        const r = await rig();
        r.eng.shareScreen(SID, true);
        await settle();
        r.ev('ScreenShare', { jid: ACC, enabled: 1 });
        expect(screens[0]!.stopped).toBe(false);
        over(r);
        expect(screens[0]!.stopped).toBe(true);
        expect(r.call()).toMatchObject({ screen: false, beside: false });
        expect(cameras[0]!.stopped).toBe(_what === 'the call over');
    });

    it('refused outright by the backend: the capture is let go, with a word', async () => {
        const r = await rig();
        r.transport.refuse.add('set_screen_share');
        r.eng.shareScreen(SID, true);
        await settle();
        expect(screens[0]!.stopped).toBe(true);
        expect(r.call()).toMatchObject({ screen: false, beside: false, warning: 'The screen could not be shared.' });
    });

    it('turned away by the peer: the share ends with a word, the camera goes on, and the next share is the old way', async () => {
        const r = await rig();
        await r.share();
        // calls.tcl ScreenRefused, then the answer that closes the exchange.
        r.ev('MediaRemoveScreen');
        r.ev('ScreenShare', { jid: ACC, enabled: 0 });
        r.ev('ScreenWithCamera', { enabled: 0 });
        r.ev('Warning', { reason: 'the screen was not shared: the peer rejected the content (decline)' });
        r.ev('MediaRemote', { type: 'answer', sdp: 'v=0\r\n' });
        await r.over(true, true);
        expect(screens[0]!.stopped).toBe(true);
        expect(r.call()).toMatchObject({ screen: false, beside: false, cameraOff: false, video: true, warning: 'The screen could not be shared.' });
        expect(r.refused).toEqual([]);
        r.eng.shareScreen(SID, true);
        await settle();
        expect(r.pc.lines[1]!.sender.track).toBe(screens[1]);
        expect(r.call()).toMatchObject({ screen: true, beside: false });
    });

    it('in a voice call the screen goes alone, and the exchange that says "no camera" does not end it', async () => {
        const r = await rig({ video: false });
        await r.share();
        r.ev('MediaRemote', { type: 'answer', sdp: 'v=0\r\n' });
        await r.over(false, false);
        expect(screens[0]!.stopped).toBe(false);
        expect(r.call()).toMatchObject({ screen: true, beside: true, video: false, cameraOff: true });
        // With no camera on, our self-view is the screen, as ever.
        expect(ownPicture(r.call()).screen).toBe(true);
        expect(videoOf(ownPicture(r.call()).stream)).toEqual([screens[0]]);
        // The camera on meanwhile, never on the screen's line.
        r.eng.toggleCamera(SID);
        await settle();
        expect(r.pc.lines[1]!.sender.track).toBe(screens[0]);
        expect(r.pc.lines[2]!.sender.track).toBe(cameras[0]);
        await r.over(true, false);
        expect(r.call()).toMatchObject({ video: true, cameraOff: false, screen: true });
        expect(ownPicture(r.call()).screen).toBe(false);
    });

    it('the camera is turned off, on and changed alone', async () => {
        const r = await rig();
        await r.share();
        r.eng.toggleCamera(SID);
        r.eng.toggleCamera(SID);
        await settle();
        expect(r.transport.to('set_mute').map((a) => a.on)).toEqual([1, 0]);
        r.eng.swapInput('camera');
        await settle();
        expect(r.pc.lines[1]!.sender.track).toBe(cameras[1]);
        expect(r.pc.lines[2]!.sender.track).toBe(screens[0]);
        expect(screens[0]!.stopped).toBe(false);
    });

    it('a hang-up stops both', async () => {
        const r = await rig();
        await r.share();
        r.eng.hangup(SID);
        expect([screens[0]!.stopped, cameras[0]!.stopped]).toEqual([true, true]);
        expect(r.call().screenStream).toBeNull();
    });

    it('a peer that takes one video: as before, the screen in the camera\'s place', async () => {
        const r = await rig({ both: false });
        r.eng.shareScreen(SID, true);
        await settle();
        expect(r.pc.lines).toHaveLength(2);
        expect(r.pc.lines[1]!.sender.track).toBe(screens[0]);
        expect(r.transport.to('local_description')).toEqual([]);
        expect(ownPicture(r.call())).toEqual({ stream: r.call().localStream, name: '', screen: true });
    });
});

describe('the peer\'s change comes over ours, on the page', () => {
    it('our screen is offered again after it, with no second pick', async () => {
        const r = await rig();
        await r.share();
        expect(r.transport.to('local_description')).toHaveLength(1);
        // calls.tcl YieldOwnAdd: ours lost, the peer's offer follows.
        r.ev('Renegotiated', { video_local: true, video_remote: true, rejected: true, reason: "the peer's own change came first" });
        r.ev('MediaRemote', { type: 'offer', sdp: offerOf(camera('m1'), slides('s1')) });
        await settle();
        expect(r.transport.to('local_description').map((d) => d.type)).toEqual(['offer', 'answer']);
        r.ev('ScreenShare', { jid: PEER, enabled: 1, mid: 's1' });
        await r.over(true, true);
        expect(r.transport.to('local_description').map((d) => d.type)).toEqual(['offer', 'answer', 'offer']);
        expect(String(r.transport.to('local_description')[2]!.sdp)).toContain('a=msid:- screen');
        expect(screens).toHaveLength(1);
        expect(screens[0]!.stopped).toBe(false);
        // Ours gave way by an answer, not a rollback: the peer's camera is still seen.
        expect(r.pc.frozen).toBe(false);
        expect(r.call()).toMatchObject({ screen: true, cameraOff: false, peerScreenMid: 's1' });
        expect(r.refused).toEqual([]);
    });

    it('our camera too, whichever of the two is heard first', async () => {
        for (const first of ['said', 'offer']) {
            cameras = [];
            const r = await rig({ video: false });
            r.eng.toggleCamera(SID);
            await settle();
            const said = () => r.ev('Renegotiated', { video_local: false, video_remote: false, rejected: true, reason: 'x' });
            const offer = () => r.ev('MediaRemote', { type: 'offer', sdp: offerOf(slides('s1')) });
            if (first === 'said') {
                said();
                offer();
            } else {
                offer();
                await settle();
                said();
            }
            await settle();
            expect([first, r.call().cameraOff, cameras[0]!.stopped, r.refused.length, r.pc.frozen]).toEqual([first, false, false, 0, false]);
            r.ev('ScreenShare', { jid: PEER, enabled: 1, mid: 's1' });
            await r.over(false, false);
            expect(r.transport.to('local_description').map((d) => d.type)).toEqual(['offer', 'answer', 'offer']);
            r.ev('MediaRemote', { type: 'answer', sdp: 'v=0\r\n' });
            await r.over(true, false);
            expect(r.call()).toMatchObject({ video: true, cameraOff: false });
            expect(videoOf(r.call().localStream)).toEqual([cameras[0]]);
        }
    });

    it('both cameras at once in a voice call: ours goes on the line the peer\'s brought', async () => {
        const r = await rig({ video: false });
        r.eng.toggleCamera(SID);
        await settle();
        r.ev('Renegotiated', { video_local: false, video_remote: false, rejected: true, reason: "the peer's own change came first" });
        r.ev('MediaRemote', { type: 'offer', sdp: offerOf(camera('c1')) });
        await settle();
        await r.over(true, true);
        const line = r.pc.lines.find((l) => l.mid === 'c1')!;
        expect([line.direction, line.sender.track]).toEqual(['sendrecv', cameras[0]]);
        expect(r.pc.lines.filter((l) => l.receiver.track.kind === 'video')).toHaveLength(1);
        expect(r.transport.to('set_mute').at(-1)).toMatchObject({ media: 'video', on: 0 });
        expect(r.call()).toMatchObject({ video: true, cameraOff: false });
        expect(r.pc.frozen).toBe(false);
    });

    /** An answer that refuses the line `mid`, as libtacky gives an offer it did not take. */
    const no = (mid: string) => `v=0\r\nm=audio 9 X 111\r\na=mid:m0\r\na=sendrecv\r\nm=video 0 X 96\r\na=mid:${mid}\r\na=inactive\r\n`;

    it.each(['an ICE restart is under way', "the peer's own change came first"])('refused by libtacky itself (%s): the screen, stopped and taken again at once, is offered once more', async (reason) => {
        const r = await rig();
        await r.share();
        r.ev('MediaRemote', { type: 'answer', sdp: 'v=0\r\n' });
        await r.over(true, true);
        r.eng.shareScreen(SID, false);
        r.eng.shareScreen(SID, true);
        await settle();
        r.ev('MediaRemoveScreen');
        r.ev('ScreenShare', { jid: ACC, enabled: 0 });
        r.ev('ScreenShare', { jid: ACC, enabled: 1 });
        r.ev('MediaAddScreen');
        await settle();
        const line = () => r.pc.lines.find((l) => l.sender.track === screens[1] && l.direction !== 'stopped');
        // The removal's exchange first, then the new screen's offer.
        r.ev('MediaRemote', { type: 'answer', sdp: 'v=0\r\n' });
        await r.over(true, true);
        vi.useFakeTimers();
        try {
            const first = line()!;
            r.ev('MediaRemote', { type: 'answer', sdp: no(first.mid!) });
            await vi.advanceTimersByTimeAsync(0);
            const said = r.transport.to('local_description').length;
            r.ev('Renegotiated', { video_local: true, video_remote: true, rejected: true, reason });
            await vi.advanceTimersByTimeAsync(2000);
            expect(r.transport.to('local_description')).toHaveLength(said + 1);
        } finally {
            vi.useRealTimers();
        }
        expect(line()).toMatchObject({ direction: 'sendonly' });
        expect(String(r.transport.to('local_description').at(-1)!.sdp)).toContain('a=msid:- screen');
        expect(screens.map((t) => t.stopped)).toEqual([true, false]);
        expect(r.call()).toMatchObject({ screen: true, beside: true });
    });

    it("a camera so refused is offered again too, but one the peer turned away is not", async () => {
        for (const [reason, offers] of [['an ICE restart is under way', 2], ['the peer rejected the content (decline)', 1]] as const) {
            const r = await rig({ video: false });
            r.eng.toggleCamera(SID);
            await settle();
            vi.useFakeTimers();
            r.ev('MediaRemote', { type: 'answer', sdp: no('m1') });
            r.ev('Renegotiated', { video_local: false, video_remote: false, rejected: true, reason });
            await vi.advanceTimersByTimeAsync(2000);
            vi.useRealTimers();
            expect([reason, r.transport.to('local_description').length, r.call().cameraOff, r.refused.length]).toEqual([reason, offers, offers === 1, 2 - offers]);
        }
    });

    it('no line is made while the path is gone; what was pressed comes when it is back, unless taken back', async () => {
        const path = (r: Awaited<ReturnType<typeof rig>>, state: RTCPeerConnectionState) => {
            r.pc.connectionState = state;
            (r.pc.onconnectionstatechange as () => void)();
        };
        for (const both of [true, false]) {
            const r = await rig({ video: false, both });
            path(r, 'disconnected');
            r.eng.toggleCamera(SID);
            await settle();
            expect([cameras.length, r.transport.to('local_description').length]).toEqual([both ? 0 : 1, 0]);
            path(r, 'connected');
            await settle();
            expect([cameras.length, r.transport.to('local_description').length, r.call().cameraOff]).toEqual([both ? 1 : 2, 1, false]);
        }
        const r = await rig({ video: false });
        path(r, 'disconnected');
        r.eng.toggleCamera(SID);
        await r.share();
        r.eng.toggleCamera(SID);
        expect(r.transport.to('local_description')).toEqual([]);
        path(r, 'connected');
        await settle();
        const offers = r.transport.to('local_description');
        expect(offers).toHaveLength(1);
        expect(String(offers[0]!.sdp).match(/m=video/g)).toHaveLength(1);
        expect(String(offers[0]!.sdp)).toContain('a=msid:- screen');
        expect(r.call()).toMatchObject({ cameraOff: true, screen: true });
    });

    /** The pc's state said, as a browser says it. */
    const say = (r: Awaited<ReturnType<typeof rig>>, state: RTCPeerConnectionState) => {
        r.pc.connectionState = state;
        (r.pc.onconnectionstatechange as () => void)();
    };

    it('an ICE restart asked for: one offer under new credentials, the screen still named, and the answer ends the wait', async () => {
        for (const both of [true, false]) {
            const r = await rig({ both });
            if (both) {
                await r.share();
                r.ev('MediaRemote', { type: 'answer', sdp: 'v=0\r\n' });
                await r.over(true, true);
            }
            const said = r.transport.to('local_description').length;
            say(r, 'disconnected');
            r.ev('MediaRestartIce');
            await settle();
            expect(r.pc.offerOptions.at(-1)).toEqual({ iceRestart: true });
            const offers = r.transport.to('local_description').slice(said);
            expect(offers.map((o) => [o.sid, o.type])).toEqual([[SID, 'offer']]);
            expect(String(offers[0]!.sdp).includes('a=msid:- screen')).toBe(both);
            expect(r.call().reconnecting).toBe(true);
            // Checking under the new credentials is not back yet, and no line is made on it.
            say(r, 'connecting');
            r.ev('MediaRemote', { type: 'answer', sdp: 'v=0\r\n' });
            await settle();
            expect(r.call().reconnecting).toBe(true);
            say(r, 'connected');
            expect(r.call()).toMatchObject({ state: 'active', reconnecting: false });
        }
    });

    it('a camera offered as the restart is asked for gives way to it, and goes after its answer', async () => {
        const r = await rig({ video: false });
        r.eng.toggleCamera(SID);
        await settle();
        expect(r.transport.to('local_description')).toHaveLength(1);
        r.ev('MediaRestartIce');
        await settle();
        const live = (sdp: unknown) => String(sdp).match(/m=video [1-9]/g)?.length ?? 0;
        expect(r.pc.offerOptions.at(-1)).toEqual({ iceRestart: true });
        expect(r.transport.to('local_description').map((o) => live(o.sdp))).toEqual([1, 0]);
        // libtacky's word on the offer it did not take: nothing is refused by the peer.
        r.ev('Renegotiated', { video_local: false, video_remote: false, rejected: true, reason: 'an ICE restart is under way' });
        await settle();
        expect(r.transport.to('local_description')).toHaveLength(2);
        r.ev('MediaRemote', { type: 'answer', sdp: 'v=0\r\n' });
        say(r, 'connected');
        await settle();
        expect(r.transport.to('local_description').map((o) => live(o.sdp))).toEqual([1, 0, 1]);
        expect(r.call()).toMatchObject({ video: true, cameraOff: false });
        expect(r.refused).toEqual([]);
    });

    it('asked twice before an answer comes: the second is an offer of its own', async () => {
        const r = await rig();
        r.ev('MediaRestartIce');
        r.ev('MediaRestartIce');
        await settle();
        expect(r.pc.offerOptions.slice(-2)).toEqual([{ iceRestart: true }, { iceRestart: true }]);
        expect(r.transport.to('local_description')).toHaveLength(2);
    });

    it('a restart nobody answered yet is never taken back: a rollback can silence the path that came back; the camera waits for its answer', async () => {
        const r = await rig({ video: false });
        say(r, 'connected');
        say(r, 'disconnected');
        r.ev('MediaRestartIce');
        await settle();
        say(r, 'connected');
        vi.useFakeTimers();
        r.eng.toggleCamera(SID);
        await vi.advanceTimersByTimeAsync(60_000);
        expect([r.pc.rolledBack, r.transport.to('local_description').length]).toEqual([0, 1]);
        r.ev('MediaRemote', { type: 'answer', sdp: 'v=0\r\n' });
        await vi.advanceTimersByTimeAsync(6000);
        vi.useRealTimers();
        expect([r.pc.rolledBack, r.transport.to('local_description').length, r.call().cameraOff]).toEqual([0, 2, false]);
    });

    it('the pc never says connected again: libtacky hears that media comes, once a second, and Reconnecting goes', async () => {
        const r = await rig({ video: false });
        const heard = () => r.transport.to('media_received').length;
        // Before the call was up there is nothing to listen to.
        vi.useFakeTimers();
        try {
            say(r, 'connecting');
            r.pc.packets = 1;
            await vi.advanceTimersByTimeAsync(3000);
            expect(heard()).toBe(0);
            say(r, 'connected');
            r.pc.packets = 5;
            await vi.advanceTimersByTimeAsync(3000);
            expect(heard()).toBe(0);
            say(r, 'disconnected');
            say(r, 'failed');
            await vi.advanceTimersByTimeAsync(3000);
            expect([heard(), r.call().reconnecting]).toEqual([0, true]);
            for (let i = 0; i < 5; i++) {
                r.pc.packets += 50;
                await vi.advanceTimersByTimeAsync(1000);
            }
            expect([heard(), r.call().reconnecting]).toEqual([5, false]);
            expect(r.transport.to('media_received')[0]).toMatchObject({ sid: SID });
            // One silent second is a late packet, two are a gap.
            await vi.advanceTimersByTimeAsync(1000);
            expect(r.call().reconnecting).toBe(false);
            await vi.advanceTimersByTimeAsync(1000);
            expect([heard(), r.call().reconnecting]).toEqual([5, true]);
            say(r, 'connected');
            r.pc.packets += 50;
            await vi.advanceTimersByTimeAsync(3000);
            expect([heard(), r.call().reconnecting]).toEqual([5, false]);
        } finally {
            vi.useRealTimers();
        }
    });

    it('Firefox: `failed` is the end of a call that was up, for its pc never sends again; any other browser waits for the restart', async () => {
        const had0 = globalThis.navigator;
        for (const [ua, failed, states] of [
            ['Mozilla/5.0 (X11; Linux x86_64; rv:157.0) Gecko/20100101 Firefox/157.0', [{ sid: SID, reason: 'media path failed (ICE/DTLS)' }], ['connected', 'disconnected']],
            ['Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/156.0.0.0 Safari/537.36', [], ['connected', 'disconnected', 'failed']],
        ] as const) {
            vi.stubGlobal('navigator', { ...globalThis.navigator, userAgent: ua });
            try {
                const r = await rig({ video: false });
                const had = r.transport.to('media_state').length;
                for (const x of ['connected', 'disconnected', 'failed'] as const) say(r, x);
                await settle();
                expect(r.transport.to('media_failed')).toMatchObject(failed);
                expect(r.transport.to('media_failed')).toHaveLength(failed.length);
                expect(r.transport.to('media_state').slice(had).map((x) => x.state)).toEqual(states);
            } finally {
                vi.stubGlobal('navigator', had0);
            }
        }
    });

    it("the peer's offer over an unanswered restart is not met by an answer to it", async () => {
        const r = await rig({ video: false });
        r.ev('MediaRestartIce');
        await settle();
        const was = r.pc.currentLocalDescription;
        r.ev('MediaRemote', { type: 'offer', sdp: offerOf(camera('c1')) });
        await settle();
        expect(was).not.toBeNull();
        expect(r.transport.to('local_description').map((o) => o.type)).toEqual(['offer', 'answer']);
        expect(r.pc.lines.filter((l) => l.mid === 'c1')).toHaveLength(1);
    });

    it("a camera pressed while the peer's restart looks for the path waits for it", async () => {
        const r = await rig({ video: false });
        say(r, 'disconnected');
        r.ev('MediaRemote', { type: 'offer', sdp: offerOf() });
        await settle();
        say(r, 'connecting');
        r.eng.toggleCamera(SID);
        await settle();
        expect(cameras).toHaveLength(0);
        say(r, 'connected');
        await settle();
        expect(cameras).toHaveLength(1);
        expect(r.transport.to('local_description').map((o) => o.type)).toEqual(['answer', 'offer']);
    });

    it("the peer restarts before our browser says a word: Reconnecting while no sound comes, whatever the pc says", async () => {
        const r = await rig({ video: false });
        const offer = (u: string) => ({ type: 'offer', sdp: offerOf().replace('m=audio', `a=ice-ufrag:${u}\r\nm=audio`) });
        say(r, 'connected');
        r.ev('MediaRemote', offer('one'));
        await settle();
        vi.useFakeTimers();
        try {
            r.ev('MediaRemote', offer('one'));
            await vi.advanceTimersByTimeAsync(2000);
            expect(r.call().reconnecting).toBe(false);
            r.pc.packets = 7;
            r.ev('MediaRemote', offer('two'));
            await vi.advanceTimersByTimeAsync(2000);
            expect(r.call().reconnecting).toBe(true);
            await vi.advanceTimersByTimeAsync(6000);
            expect(r.call().reconnecting).toBe(true);
            r.pc.packets = 8;
            await vi.advanceTimersByTimeAsync(2000);
            expect(r.call().reconnecting).toBe(false);
            // A muted peer's reports alone say that the path is there.
            r.ev('MediaRemote', offer('three'));
            await vi.advanceTimersByTimeAsync(2000);
            expect(r.call().reconnecting).toBe(true);
            r.pc.report = 5000;
            await vi.advanceTimersByTimeAsync(40_000);
            expect([r.call().reconnecting, r.transport.to('media_failed')]).toEqual([false, []]);
            // `connected`, and nothing comes: over after 30 s, "Reconnecting…" until then.
            r.ev('MediaRemote', offer('four'));
            await vi.advanceTimersByTimeAsync(29_000);
            expect([r.call().reconnecting, r.transport.to('media_failed')]).toEqual([true, []]);
            await vi.advanceTimersByTimeAsync(2000);
            expect(r.transport.to('media_failed')).toMatchObject([{ sid: SID, reason: 'the media did not come back after an ICE restart' }]);
            r.pc.packets = 9;
            // The pc's own word: looking for the new path.
            say(r, 'connecting');
            expect(r.call().reconnecting).toBe(true);
            say(r, 'connected');
            expect(r.call().reconnecting).toBe(false);
        } finally {
            vi.useRealTimers();
        }
    });

    it('the caller: connected again after its restart and nothing comes, however late it says so, and the call ends', async () => {
        for (const comes of [true, false]) {
            const r = await rig({ video: false });
            say(r, 'connected');
            say(r, 'disconnected');
            r.ev('MediaRestartIce');
            await settle();
            vi.useFakeTimers();
            try {
                r.ev('MediaRemote', { type: 'answer', sdp: 'v=0\r\n' });
                await vi.advanceTimersByTimeAsync(5000);
                say(r, 'connected');
                await vi.advanceTimersByTimeAsync(10_000);
                expect(r.call().reconnecting).toBe(true);
                if (comes) r.pc.packets = 50;
                await vi.advanceTimersByTimeAsync(25_000);
                expect([comes, r.transport.to('media_failed').length]).toEqual([comes, comes ? 0 : 1]);
                if (comes) expect(r.call().reconnecting).toBe(false);
            } finally {
                vi.useRealTimers();
            }
        }
    });

    it('a restart the backend cannot follow is no line under the call', async () => {
        const r = await rig();
        r.ev('Warning', { reason: 'the peer restarted ICE; this media backend cannot follow' });
        expect(r.call().warning).toBe('');
    });

    it('two new lines of ours lost at once: the peer\'s offer has fewer lines than the pc, and is taken all the same', async () => {
        // A voice call: camera and screen went into one offer, the peer adds one of the two at the same moment.
        for (const theirs of ['camera', 'screen']) {
            cameras = [];
            screens = [];
            const r = await rig({ video: false });
            // Something under way holds both back, so they go together.
            r.ev('MediaRemote', { type: 'offer', sdp: offerOf(camera('x1')) });
            await settle();
            r.ev('MediaRemote', { type: 'offer', sdp: offerOf(camera('x1').replace('m=video 9', 'm=video 0')) });
            await r.over(false, false);
            r.pc.signalingState = 'have-remote-offer';
            r.eng.toggleCamera(SID);
            await r.share();
            r.pc.signalingState = 'stable';
            await r.over(false, false);
            const offers = () => r.transport.to('local_description').filter((d) => d.type === 'offer');
            expect(offers()).toHaveLength(1);
            expect([cameras.length, screens.length, r.pc.lines.filter((l) => l.sender.track?.kind === 'video').length]).toEqual([1, 1, 2]);
            const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
            r.ev('Renegotiated', { video_local: false, video_remote: false, rejected: true, reason: "the peer's own change came first" });
            r.ev('MediaRemote', { type: 'offer', sdp: offerOf(theirs === 'camera' ? camera('n1') : slides('n1')) });
            await settle();
            expect(warn).not.toHaveBeenCalled();
            warn.mockRestore();
            expect(r.transport.to('local_description').at(-1)!.type).toBe('answer');
            if (theirs === 'screen') r.ev('ScreenShare', { jid: PEER, enabled: 1, mid: 'n1' });
            await r.over(theirs === 'camera', theirs === 'camera');
            expect(offers()).toHaveLength(2);
            expect(r.pc.frozen).toBe(false);
            expect([cameras.length, screens.length, cameras[0]!.stopped, screens[0]!.stopped]).toEqual([1, 1, false, false]);
            // Both of ours go out again, the camera on the line the peer's brought where there is one.
            expect(r.pc.lines.find((l) => l.sender.track === cameras[0])!.mid === 'n1').toBe(theirs === 'camera');
            expect(r.pc.lines.find((l) => l.sender.track === screens[0])!.direction).toBe('sendonly');
            expect(r.call()).toMatchObject({ video: true, cameraOff: false, screen: true, beside: true });
        }
    });

    it('with a peer that takes one video nothing of this: the browser\'s rollback, as before', async () => {
        const r = await rig({ video: false, both: false });
        r.eng.toggleCamera(SID);
        await settle();
        const set = vi.spyOn(r.pc, 'setRemoteDescription');
        r.ev('MediaRemote', { type: 'offer', sdp: offerOf(camera('c1')) });
        await settle();
        expect(set.mock.calls.map(([d]) => d.type)).toEqual(['offer']);
        expect(r.pc.frozen).toBe(true);
    });

    it('a browser that will not have the answer is left to its rollback, and ours is made again all the same', async () => {
        const r = await rig();
        await r.share();
        const real = r.pc.setRemoteDescription.bind(r.pc);
        vi.spyOn(r.pc, 'setRemoteDescription').mockImplementation(async (d) => {
            if (d.type === 'answer') throw new Error('no');
            return real(d);
        });
        vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        r.ev('Renegotiated', { video_local: true, video_remote: true, rejected: true, reason: 'x' });
        r.ev('MediaRemote', { type: 'offer', sdp: offerOf(camera('m1'), slides('s1')) });
        await settle();
        r.ev('ScreenShare', { jid: PEER, enabled: 1, mid: 's1' });
        await r.over(true, true);
        expect(r.transport.to('local_description').map((d) => d.type)).toEqual(['offer', 'answer', 'offer']);
        expect(r.pc.lines.filter((l) => l.sender.track === screens[0])).toHaveLength(1);
        vi.restoreAllMocks();
    });

    it('a refusal that is one puts the camera back off, the screen untouched', async () => {
        const r = await rig({ video: false });
        await r.share();
        r.ev('MediaRemote', { type: 'answer', sdp: 'v=0\r\n' });
        await r.over(false, false);
        r.eng.toggleCamera(SID);
        await settle();
        r.ev('MediaRemote', { type: 'answer', sdp: 'v=0\r\n' });
        await r.over(false, false, { rejected: true, reason: 'content-reject' });
        expect(cameras[0]!.stopped).toBe(true);
        expect(r.refused).toHaveLength(1);
        expect(r.call()).toMatchObject({ cameraOff: true, screen: true, beside: true });
        expect(screens[0]!.stopped).toBe(false);
    });

    it('the camera pressed while the screen is being offered follows it', async () => {
        const r = await rig({ video: false });
        await r.share();
        r.eng.toggleCamera(SID);
        await settle();
        expect(r.transport.to('local_description')).toHaveLength(1);
        r.ev('MediaRemote', { type: 'answer', sdp: 'v=0\r\n' });
        await r.over(false, false);
        expect(r.transport.to('local_description')).toHaveLength(2);
        expect(r.call()).toMatchObject({ cameraOff: false, screen: true });
        expect(cameras[0]!.stopped).toBe(false);
    });
});

describe('the peer\'s screen beside its camera, on the page', () => {
    it('is the line `<ScreenShare>` names, whichever came first', async () => {
        for (const order of [[slides('s1'), camera('c1')], [camera('c1'), slides('s1')]]) {
            const r = await rig({ video: false });
            r.ev('MediaRemote', { type: 'offer', sdp: offerOf(...order) });
            await settle();
            // Before it is named: the camera alone, never the screen for it.
            expect(videoOf(r.call().remoteStream).map((t) => t.label)).toEqual(['c1']);
            expect(peerScreenVideo(r.call())).toBe(false);
            r.ev('ScreenShare', { jid: PEER, enabled: 1, mid: 's1' });
            await r.over(true, true);
            expect(videoOf(r.call().peerScreenStream).map((t) => t.label)).toEqual(['s1']);
            expect(videoOf(r.call().remoteStream).map((t) => t.label)).toEqual(['c1']);
            // Beside, not in the camera's place.
            expect(r.call().peerScreen).toBe(false);
            // Nothing of ours is offered on the screen's line.
            expect(r.pc.lines.find((l) => l.mid === 's1')!.direction).toBe('recvonly');
            expect(r.pc.lines.find((l) => l.mid === 'c1')!.direction).toBe('sendrecv');
        }
    });

    it('its end leaves the camera; the camera off leaves the screen', async () => {
        const r = await rig({ video: false });
        r.ev('MediaRemote', { type: 'offer', sdp: offerOf(camera('c1'), slides('s1')) });
        await settle();
        r.ev('ScreenShare', { jid: PEER, enabled: 1, mid: 's1' });
        await r.over(true, true);
        r.ev('PeerState', { audio_muted: 0, video_muted: 1, held: 0 });
        expect(peerScreenVideo(r.call())).toBe(true);
        r.ev('PeerState', { audio_muted: 0, video_muted: 0, held: 0 });
        r.ev('ScreenShare', { jid: PEER, enabled: 0, mid: 's1' });
        expect(r.call()).toMatchObject({ peerScreenMid: '', peerScreenStream: null });
        expect(videoOf(r.call().remoteStream).map((t) => t.label)).toEqual(['c1']);
        r.ev('MediaRemote', { type: 'offer', sdp: offerOf(camera('c1'), slides('s1', 0)) });
        await r.over(true, true);
        expect(r.pc.lines.find((l) => l.mid === 's1')!.direction).toBe('stopped');
    });

    it('our camera turned on in a voice call goes beside it, not on its line', async () => {
        const r = await rig({ video: false });
        r.ev('MediaRemote', { type: 'offer', sdp: offerOf(slides('s1')) });
        await settle();
        r.ev('ScreenShare', { jid: PEER, enabled: 1, mid: 's1' });
        await r.over(false, false);
        r.eng.toggleCamera(SID);
        await settle();
        expect(r.pc.lines.find((l) => l.mid === 's1')!.sender.track).toBeNull();
        expect(r.pc.lines.at(-1)).toMatchObject({ direction: 'sendrecv', sender: { track: cameras[0] } });
    });

    it('a line libtacky names with no mark on it was no camera; a marked one it never names is a picture like any other', async () => {
        const named = await rig({ video: false });
        named.ev('MediaRemote', { type: 'offer', sdp: offerOf(camera('c1'), camera('s1')) });
        await settle();
        named.ev('ScreenShare', { jid: PEER, enabled: 1, mid: 's1' });
        expect(videoOf(named.call().remoteStream).map((t) => t.label)).toEqual(['c1']);
        expect(videoOf(named.call().peerScreenStream).map((t) => t.label)).toEqual(['s1']);
        const never = await rig({ video: false });
        never.ev('MediaRemote', { type: 'offer', sdp: offerOf(slides('s1')) });
        await settle();
        await never.over(false, true);
        expect(videoOf(never.call().remoteStream).map((t) => t.label)).toEqual(['s1']);
    });

    it('not asked for (the option left out), an offer is taken exactly as before', async () => {
        const r = await rig({ video: false, both: false, asked: false });
        r.ev('MediaRemote', { type: 'offer', sdp: offerOf(slides('s1')) });
        await settle();
        expect(videoOf(r.call().remoteStream).map((t) => t.label)).toEqual(['s1']);
        expect(r.pc.lines.find((l) => l.mid === 's1')!.direction).toBe('sendrecv');
    });

    it('a group call\'s leg keeps its screen apart, by the line its participant names', async () => {
        const r = await rig();
        const leg = (name: string, args: Record<string, JsonValue>) => r.eng.handle(name, { acc: ACC, sid: 'leg-1', ...args });
        leg('MediaOpen', { role: 'offer', video: false, ice_servers: [] });
        await settle();
        leg('MediaRemote', { type: 'answer', sdp: 'v=0\r\n' });
        leg('MediaRemote', { type: 'offer', sdp: offerOf(camera('c1'), slides('s1')) });
        await settle();
        leg('ScreenShare', { jid: PEER, enabled: 1, mid: 's1' });
        expect(videoOf(r.eng.legStream(ACC, 'leg-1')).map((t) => t.label)).toEqual(['c1']);
        expect(videoOf(r.eng.legScreen(ACC, 'leg-1', 's1')).map((t) => t.label)).toEqual(['s1']);
        expect(Object.keys(r.eng.calls)).toEqual([SID]);
    });

    it('an offer of ours is refused in the peer\'s name: what stands stays, what is new is rejected', () => {
        const head = 'v=0\r\no=- 1 1 IN IP4 127.0.0.1\r\ns=-\r\nt=0 0\r\n';
        const line = (kind: string, mid: string, dir: string, setup: string, port = 9) => `m=${kind} ${port} UDP/TLS/RTP/SAVPF 96\r\na=ice-ufrag:u\r\na=setup:${setup}\r\na=mid:${mid}\r\na=${dir}\r\n`;
        const offer = `${head}a=group:BUNDLE 0 1 2 3\r\n${line('audio', '0', 'sendrecv', 'actpass')}${line('video', '1', 'sendonly', 'actpass')}${line('video', '2', 'recvonly', 'actpass')}${line('video', '3', 'sendonly', 'actpass')}`;
        // The peer's last word was an offer itself: we answered as `active`, so it is passive.
        const theirs = `${head}a=group:BUNDLE 0 1 2\r\n${line('audio', '0', 'sendrecv', 'actpass')}${line('video', '1', 'sendrecv', 'actpass')}${line('video', '2', 'sendonly', 'actpass')}`;
        const out = refusal(offer, theirs, `${head}${line('audio', '0', 'sendrecv', 'active')}`);
        expect(out).toContain('a=group:BUNDLE 0 1 2\r\n');
        const sections = out.split(/\r\n(?=m=)/).slice(1);
        expect(sections.map((x) => [/^m=\w+ (\d+)/.exec(x)![1], /a=mid:(\S+)/.exec(x)![1], /a=(sendrecv|sendonly|recvonly|inactive)/.exec(x)![1]])).toEqual([
            ['9', '0', 'sendrecv'],
            ['9', '1', 'recvonly'],
            ['9', '2', 'sendonly'],
            ['0', '3', 'inactive'],
        ]);
        expect(out.match(/a=setup:\w+/g)).toEqual(['a=setup:passive', 'a=setup:passive', 'a=setup:passive']);
        // Its last word an answer: the side it took then.
        expect(refusal(offer, theirs.replaceAll('actpass', 'active'), '')).toContain('a=setup:active');
        expect(out.endsWith('\r\n')).toBe(true);
    });

    it('the peer\'s offer has its lines where the pc has them, though ours that gave way took the place of one over before', () => {
        const at = (sdp: string) => sdp.split(/\r\n(?=m=)/).slice(1).map((x) => [/^m=\w+ (\d+)/.exec(x)![1], /a=mid:(\S+)/.exec(x)![1]].join(' '));
        const dead = (mid: string) => slides(mid, 0).replace('sendonly', 'inactive');
        // Both shared before (2 and 3, over); then both at once, and either names its new line 4.
        const theirs = offerOf(camera('1'), dead('3'), slides('4'));
        expect(at(withOurLines(theirs, offerOf(camera('1'), dead('4'))))).toEqual(['9 m0', '9 1', '9 4']);
        // Two of ours lost, one in the old place.
        expect(at(withOurLines(theirs, offerOf(camera('1'), dead('4'), dead('5'))))).toEqual(['9 m0', '9 1', '9 4', '0 5']);
        // Of two over before the other keeps its place.
        expect(at(withOurLines(offerOf(camera('1'), dead('2'), dead('3'), slides('4')), offerOf(camera('1'), dead('4'), dead('3'))))).toEqual(['9 m0', '9 1', '9 4', '0 3']);
        // Named otherwise it keeps its place, and ours is the one over; with nothing of ours lost it stays as it came.
        expect(at(withOurLines(offerOf(camera('1'), dead('3'), slides('5')), offerOf(camera('1'), dead('4'))))).toEqual(['9 m0', '9 1', '0 4', '9 5']);
        expect(withOurLines(theirs, offerOf(camera('1'), dead('3')))).toBe(theirs);
        // A line in use never moves.
        expect(at(withOurLines(offerOf(camera('1'), slides('4')), offerOf(slides('4'), camera('1'))))).toEqual(['9 m0', '9 1', '9 4']);
    });

    it("an answer names no header extension our offer has not on that line, which Firefox refuses whole", () => {
        const [mid, twcc, time] = ['a=extmap:4 urn:mid', 'a=extmap:3/recvonly http://x/twcc', 'a=extmap:2 http://x/abs-send-time'];
        const sdp = (audio: string[], video: string[]) => ['v=0', 'a=extmap-allow-mixed', 'm=audio 9 X 111', 'a=mid:0', ...audio, 'm=video 9 X 96', 'a=mid:1', ...video, 'a=sendrecv', ''].join('\r\n');
        const offer = sdp([mid!], [mid!, twcc!]);
        expect(withinOffer(sdp([mid!, time!], [time!, twcc!, mid!]), offer)).toBe(sdp([mid!], [twcc!, mid!]));
        expect(withinOffer(offer, offer)).toBe(offer);
        // The first answer of a call, and one with no offer known, are left alone.
        expect(withinOffer(offer, '')).toBe(offer);
    });

    it("the peer's offer over ours names no header extension under an id ours had for another, which Chromium refuses", () => {
        const sdp = (audio: string[], video: string[]) => ['v=0', 'm=audio 9 X 111', 'a=mid:0', ...audio, 'm=video 9 X 96', 'a=mid:1', ...video, ''].join('\r\n');
        const [level, csrc, mid, time, toffset] = ['a=extmap:1 urn:level', 'a=extmap:2/recvonly urn:csrc', 'a=extmap:3 urn:mid', 'a=extmap:2 http://x/time', 'a=extmap:4 urn:toffset'];
        const local = sdp([level!, mid!], []).replace(/m=video[^]*/, '');
        const lost = sdp([level!, mid!], [time!, mid!]);
        // Firefox: its audio line as at first, its video line with ids of its own.
        const theirs = sdp([level!, csrc!, mid!], [mid!, toffset!, 'a=extmap:2 http://x/twcc']);
        expect(knownExtensions(theirs, local, lost)).toBe(sdp([level!, mid!], [mid!, toffset!]));
        expect(knownExtensions(theirs, local, undefined)).toBe(theirs);
    });

    it('a line that stands keeps the numbers of its codecs in our next offer', () => {
        const line = (mid: string, dir: string, n: number, port = 9) => `m=video ${port} UDP/TLS/RTP/SAVPF ${n} ${n + 1}\r\na=mid:${mid}\r\na=${dir}\r\na=rtpmap:${n} VP8/90000\r\na=rtcp-fb:${n} nack pli\r\na=rtpmap:${n + 1} rtx/90000\r\na=fmtp:${n + 1} apt=${n}\r\n`;
        const sdp = (...x: string[]) => `v=0\r\n${x.join('')}`;
        // Firefox's screen (6) came with VP8 as 120; Chromium's next offer says 96, as on its camera's line.
        const local = sdp(line('1', 'sendrecv', 96), line('5', 'sendonly', 96), line('6', 'recvonly', 120));
        const offer = sdp(line('1', 'sendrecv', 96), line('7', 'sendonly', 96), line('6', 'recvonly', 96));
        expect(sameNumbers(offer, local)).toBe(sdp(line('1', 'sendrecv', 96), line('7', 'sendonly', 96), line('6', 'recvonly', 120)));
        expect(sameNumbers(local, local)).toBe(local);
        // A line over is no line in force.
        const over = sdp(line('1', 'sendrecv', 96), line('6', 'inactive', 120, 0));
        expect(sameNumbers(offer, over)).toBe(offer);
    });

    it('reads the mark by line', () => {
        expect(markedScreens(offerOf(camera('c1'), slides('s1')))).toEqual(['s1']);
        // One video for both ways is the camera's, whatever it shows.
        expect(markedScreens(offerOf(slides('s1').replace('sendonly', 'sendrecv')))).toEqual([]);
        expect(markedScreens(offerOf(slides('s1').replace('slides', 'main,slides')))).toEqual(['s1']);
    });
});

describe('the native engine', () => {
    it('shares beside the camera with set_screen_share alone, the picker over the call\'s window', async () => {
        const r = await rig({ engine: 'native' });
        r.eng.useScreenParent(async () => 'x11:42');
        r.eng.shareScreen(SID, true);
        await settle();
        expect(r.transport.to('set_screen_share')).toEqual([{ acc: ACC, sid: SID, enabled: 1, parent_window: 'x11:42' }]);
        expect(r.transport.to('set_video')).toEqual([]);
        r.ev('ScreenShare', { jid: ACC, enabled: 1 });
        r.ev('VideoPreview', { direction: 'preview', name: '/c/self-screen.sock', source: 'screen' });
        await r.over(true, true);
        // The camera keeps its self-view.
        expect(r.call()).toMatchObject({ screen: true, beside: true, cameraOff: false, selfVideoName: '/c/self.sock', selfScreenName: '/c/self-screen.sock' });
        expect(ownFrames(r.call())).toBe('/c/self.sock');
        r.eng.toggleCamera(SID);
        await settle();
        expect(r.transport.to('set_video')).toEqual([{ acc: ACC, sid: SID, on: 0 }]);
        expect(r.call()).toMatchObject({ cameraOff: true, screen: true });
        expect(ownFrames(r.call())).toBe('/c/self-screen.sock');
        r.eng.shareScreen(SID, false);
        await settle();
        expect(r.transport.to('set_screen_share').at(-1)).toEqual({ acc: ACC, sid: SID, enabled: 0 });
        // The camera is not touched.
        expect(r.transport.to('set_video')).toHaveLength(1);
        expect(r.call()).toMatchObject({ screen: false, beside: false, selfScreenName: '', cameraOff: true });
    });

    it('stopped in the portal: the screen off, the camera as it was', async () => {
        const r = await rig({ engine: 'native' });
        r.eng.shareScreen(SID, true);
        await settle();
        r.ev('ScreenShare', { jid: ACC, enabled: 1 });
        r.ev('Warning', { reason: 'screen sharing ended: the screen share was stopped' });
        r.ev('ScreenShare', { jid: ACC, enabled: 0 });
        expect(r.call()).toMatchObject({ screen: false, beside: false, cameraOff: false, warning: '' });
    });

    it.each(['native', 'remote'] as const)('stopped and shared again at once (%s): the end of the first, heard late, does not end the second', async (engine) => {
        const r = await rig({ engine });
        r.eng.shareScreen(SID, true);
        await settle();
        r.ev('ScreenShare', { jid: ACC, enabled: 1 });
        if (engine === 'remote') r.ev('MediaAddScreen');
        await settle();
        r.eng.shareScreen(SID, false);
        r.eng.shareScreen(SID, true);
        await settle();
        r.ev('ScreenShare', { jid: ACC, enabled: 0 });
        expect(r.call()).toMatchObject({ screen: true, beside: true });
        if (engine === 'remote') r.ev('MediaRemoveScreen');
        r.ev('ScreenShare', { jid: ACC, enabled: 1 });
        if (engine === 'remote') {
            r.ev('MediaAddScreen');
            await settle();
            expect(screens.map((t) => t.stopped)).toEqual([true, false]);
        }
        // The second's own end is one.
        r.ev('ScreenShare', { jid: ACC, enabled: 0 });
        expect(r.call().screen).toBe(engine === 'remote');
    });

    it('refused by the backend: the button back off, with a word', async () => {
        const r = await rig({ engine: 'native' });
        r.transport.refuse.add('set_screen_share');
        r.eng.shareScreen(SID, true);
        await settle();
        expect(r.call()).toMatchObject({ screen: false, cameraOff: false, warning: 'The screen could not be shared.' });
    });

    it('the camera pressed while the screen is being offered stays on until its own exchange', async () => {
        const r = await rig({ engine: 'native', video: false });
        r.eng.shareScreen(SID, true);
        await settle();
        r.eng.toggleCamera(SID);
        await settle();
        // The screen's exchange is over; the camera's comes after it (calls.tcl video_due).
        await r.over(false, false);
        expect(r.call()).toMatchObject({ cameraOff: false, screen: true, beside: true });
        r.ev('VideoPreview', { direction: 'preview', name: '/c/self.sock' });
        await r.over(true, false);
        expect(r.call()).toMatchObject({ cameraOff: false, video: true, screen: true });
        // The peer takes its yes back: the camera goes, the screen stays.
        await r.over(false, false);
        expect(r.call()).toMatchObject({ cameraOff: true, screen: true });
    });

    it('a camera pressed again before the peer answered is as the last press said', async () => {
        for (const presses of [2, 3]) {
            const r = await rig({ engine: 'native', video: false, both: false });
            for (let i = 0; i < presses; i++) {
                r.eng.toggleCamera(SID);
                await settle();
            }
            r.ev('VideoPreview', { direction: 'preview', name: '/c/self.sock' });
            await r.over(true, true);
            expect(r.call()).toMatchObject({ video: true, cameraOff: presses === 2 });
        }
    });

    it("the camera on while the peer's share is taken stays on, though its self-view is not back yet", async () => {
        const r = await rig({ engine: 'native' });
        r.eng.toggleCamera(SID);
        r.ev('VideoPreviewEnded');
        expect(r.call()).toMatchObject({ cameraOff: true, selfVideoName: '' });
        r.eng.toggleCamera(SID);
        await settle();
        await r.over(true, true);
        expect(r.call()).toMatchObject({ cameraOff: false, video: true });
        r.ev('VideoPreview', { direction: 'preview', name: '/c/self2.sock' });
        expect(ownFrames(r.call())).toBe('/c/self2.sock');
        // The peer's camera come into a voice call is no yes for ours.
        const v = await rig({ engine: 'native', video: false });
        v.ev('VideoTrack', { mid: 'video', name: '/c/peer.sock' });
        await v.over(true, true);
        expect(v.call()).toMatchObject({ cameraOff: true, video: true });
    });

    it.each([
        ['in a video call', true],
        ['in a voice call', false],
    ])('a camera that does not go on leaves the shared screen shared, %s', async (_name, video) => {
        const r = await rig({ engine: 'native', video });
        if (video) r.eng.toggleCamera(SID);
        r.eng.shareScreen(SID, true);
        await settle();
        r.ev('VideoPreview', { direction: 'preview', name: '/c/self-screen.sock', source: 'screen' });
        await r.over(video, video);
        r.transport.refuse.add('set_video');
        r.eng.toggleCamera(SID);
        await settle();
        expect(r.call()).toMatchObject({ cameraOff: true, screen: true, beside: true });
        // And the button still ends it.
        r.eng.shareScreen(SID, false);
        await settle();
        expect(r.transport.to('set_screen_share').at(-1)).toEqual({ acc: ACC, sid: SID, enabled: 0 });
        expect(r.call()).toMatchObject({ screen: false, beside: false });
    });

    it('the peer\'s screen has a stream of its own, told a second time once it has one', async () => {
        const r = await rig({ engine: 'native' });
        r.ev('ScreenShare', { jid: PEER, enabled: 1, mid: 's1' });
        expect(peerScreenVideo(r.call())).toBe(false);
        r.ev('ScreenShare', { jid: PEER, enabled: 1, mid: 's1', name: '/c/peer-screen.sock' });
        expect(r.call()).toMatchObject({ peerScreenMid: 's1', peerScreenName: '/c/peer-screen.sock', remoteVideoName: '/c/peer.sock', peerScreen: false });
        // A late word on another line ends nothing.
        r.ev('ScreenShare', { jid: PEER, enabled: 0, mid: 's0' });
        expect(peerScreenVideo(r.call())).toBe(true);
        r.ev('ScreenShare', { jid: PEER, enabled: 0, mid: 's1' });
        expect(r.call()).toMatchObject({ peerScreenMid: '', peerScreenName: '', remoteVideoName: '/c/peer.sock' });
    });

    it('a page that starts under a running call reads both from its row, and its window is told no streams', async () => {
        const r = await rig({ engine: 'native' });
        const row = { sid: 'tk-2', peer: PEER, direction: 'incoming', state: 'active', video_local: true, video_remote: true, screen_with_camera: true, screen: true, screen_preview: '/c/ss', peer_screen: 's1', peer_screen_track: '/c/ps' };
        r.eng.seed(ACC, [row as never]);
        const c = r.eng.calls['tk-2']!;
        expect(c).toMatchObject({ both: true, screen: true, beside: true, selfScreenName: '/c/ss', peerScreenMid: 's1', peerScreenName: '/c/ps' });
        const told = snapshotOf({ ...c, screenStream: {} as MediaStream, peerScreenStream: {} as MediaStream });
        expect(told).toMatchObject({ peerScreenName: '/c/ps', selfScreenName: '/c/ss' });
        expect(told).not.toHaveProperty('screenStream');
        expect(told).not.toHaveProperty('peerScreenStream');
    });

    it('the call over: nothing of either is left', async () => {
        const r = await rig({ engine: 'native' });
        r.ev('ScreenShare', { jid: PEER, enabled: 1, mid: 's1', name: '/c/ps' });
        r.eng.shareScreen(SID, true);
        await settle();
        r.ev('Ended', { outcome: 'ended' });
        expect(r.call()).toMatchObject({ screen: false, beside: false, both: false, peerScreenMid: '', peerScreenName: '' });
    });
});
