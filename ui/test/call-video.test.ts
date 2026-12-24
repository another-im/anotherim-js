import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import { TackyApi } from '../src/protocol/api.js';
import type { InboundFrame, JsonValue, OutboundFrame } from '../src/protocol/frames.js';
import type { Transport } from '../src/protocol/transport.js';
import { Calls, type Call } from '../src/state/calls.js';
import { newVideoTransceivers, videoSender } from '../src/state/call-video.js';

/*
 * Video into and out of a running call where the page holds the peer
 * connection (#80, #81): the page's half of libtacky 1.2.0-beta4's mid-call
 * renegotiation (CONTRACT-video.md) and the screen share. A fake peer
 * connection with transceivers, so the renegotiation's steps -- the track
 * added, the second offer, the peer's answer, `<Renegotiated>` -- and the
 * `replaceTrack`s of the screen share can be watched.
 */

class FakeTrack {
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
    /** The browser's own "Stop sharing". */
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
        this.tracks.push(t);
    }
    removeTrack(t: FakeTrack) {
        this.tracks = this.tracks.filter((x) => x !== t);
    }
}

class FakeSender {
    replaced: Array<FakeTrack | null> = [];
    constructor(public track: FakeTrack | null) {}
    async replaceTrack(t: FakeTrack | null) {
        this.replaced.push(t);
        this.track = t;
    }
}

class FakeTransceiver {
    currentDirection: RTCRtpTransceiverDirection | null = null;
    readonly sender: FakeSender;
    readonly receiver: { track: { kind: string } };
    constructor(
        kind: 'audio' | 'video',
        public direction: RTCRtpTransceiverDirection,
        track: FakeTrack | null,
    ) {
        this.sender = new FakeSender(track);
        this.receiver = { track: { kind } };
    }
}

class FakePeerConnection {
    static made: FakePeerConnection[] = [];
    log: Array<[string, unknown]> = [];
    localDescription: RTCSessionDescriptionInit | null = null;
    signalingState: RTCSignalingState = 'stable';
    connectionState: RTCPeerConnectionState = 'new';
    transceivers: FakeTransceiver[] = [];
    onicecandidate: unknown = null;
    onconnectionstatechange: unknown = null;
    ontrack: ((e: { track: FakeTrack }) => void) | null = null;
    ondatachannel: unknown = null;
    constructor() {
        FakePeerConnection.made.push(this);
    }
    addTrack(track: FakeTrack) {
        this.log.push(['addTrack', track]);
        this.transceivers.push(new FakeTransceiver(track.kind, 'sendrecv', track));
    }
    getTransceivers() {
        return this.transceivers;
    }
    getSenders() {
        return this.transceivers.map((t) => t.sender);
    }
    async createOffer() {
        this.log.push(['createOffer', undefined]);
        return { type: 'offer' as const, sdp: `v=0\r\no=offer-${this.calls('createOffer').length}\r\n` };
    }
    async createAnswer() {
        this.log.push(['createAnswer', this.transceivers.map((t) => t.direction)]);
        return { type: 'answer' as const, sdp: 'v=0\r\no=answer\r\n' };
    }
    async setLocalDescription(d: RTCSessionDescriptionInit) {
        this.log.push(['setLocalDescription', d.type]);
        this.localDescription = d;
        this.signalingState = d.type === 'offer' ? 'have-local-offer' : 'stable';
        if (d.type === 'answer') this.#settle();
    }
    async setRemoteDescription(d: RTCSessionDescriptionInit) {
        this.log.push(['setRemoteDescription', d.type]);
        this.signalingState = d.type === 'offer' ? 'have-remote-offer' : 'stable';
        // A video m-line the peer brought: the browser's new transceiver, receive only.
        const videos = (d.sdp ?? '').split('m=video').length - 1;
        while (d.type === 'offer' && this.transceivers.filter((t) => t.receiver.track.kind === 'video').length < videos) {
            this.transceivers.push(new FakeTransceiver('video', 'recvonly', null));
            this.ontrack?.({ track: new FakeTrack('video', 'peer-camera') });
        }
        if (d.type === 'answer') {
            // Our video m-lines the answer turned down (port 0): the browser stops their transceivers.
            const live = videos;
            this.transceivers
                .filter((t) => t.receiver.track.kind === 'video' && t.currentDirection !== 'stopped')
                .slice(live)
                .forEach((t) => {
                    t.direction = 'stopped';
                    t.currentDirection = 'stopped';
                });
            this.#settle();
        }
    }
    async addIceCandidate() {}
    close() {
        this.log.push(['close', undefined]);
    }
    #settle() {
        for (const t of this.transceivers) if (t.currentDirection !== 'stopped') t.currentDirection = t.direction;
    }
    calls(name: string) {
        return this.log.filter(([n]) => n === name).map(([, a]) => a);
    }
}

class StubTransport implements Transport {
    sent: OutboundFrame[] = [];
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
        if (token !== undefined) queueMicrotask(() => this.#onFrame?.(['result', token, null]));
    }
    emit(name: string, args: Record<string, JsonValue>) {
        this.#onFrame?.(['event', 'calls', name, args]);
    }
    /** Every frame to calls.<method>, notifies and requests alike, with the token dropped. */
    to(method: string): Array<Record<string, unknown>> {
        return this.sent.filter((f) => f[0] === 'calls' && f[1] === method).map((f) => f[2] as Record<string, unknown>);
    }
}

const ACC = 'ann@example.test';
const PEER = 'pavel@example.test';
const SID = 'tk-1';
const AUDIO_SDP = 'v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\n';
const VIDEO_SDP = `${AUDIO_SDP}m=video 9 UDP/TLS/RTP/SAVPF 96\r\n`;

let display: () => Promise<MediaStream>;
let screens: FakeTrack[] = [];
let cameras: FakeTrack[] = [];

function userMedia(c: MediaStreamConstraints): Promise<MediaStream> {
    const s = new FakeMediaStream();
    if (c.audio) s.addTrack(new FakeTrack('audio', 'mic'));
    if (c.video) {
        const cam = new FakeTrack('video', 'camera');
        cameras.push(cam);
        s.addTrack(cam);
    }
    return Promise.resolve(s as unknown as MediaStream);
}

const settle = () => new Promise((r) => setTimeout(r, 0));

/** A call that is up, audio or video, its first offer answered. */
async function upCall(video: boolean) {
    const transport = new StubTransport();
    const backend = new Backend(transport, { timeoutMs: 1000 });
    await backend.start();
    const api = new TackyApi(backend);
    let calls: Record<string, Call> = {};
    const refused: Call[] = [];
    const eng = new Calls(api, (c) => (calls = c), {
        peerConnection: () => new FakePeerConnection() as unknown as RTCPeerConnection,
        userMedia,
        displayMedia: () => display(),
    });
    eng.onVideoRefused((c) => refused.push(c));
    backend.on('calls', null, (args, _m, name) => eng.handle(name, args));
    transport.emit('Outgoing', { acc: ACC, sid: SID, to: PEER, video });
    transport.emit('MediaOpen', { acc: ACC, sid: SID, role: 'offer', video, ice_servers: [] });
    await settle();
    transport.emit('MediaRemote', { acc: ACC, sid: SID, type: 'answer', sdp: video ? VIDEO_SDP : AUDIO_SDP });
    transport.emit('Active', { acc: ACC, sid: SID });
    await settle();
    const pc = FakePeerConnection.made.at(-1)!;
    return { transport, eng, pc, call: () => calls[SID]!, refused };
}

beforeEach(() => {
    FakePeerConnection.made = [];
    screens = [];
    cameras = [];
    display = () => {
        const t = new FakeTrack('video', 'screen');
        screens.push(t);
        return Promise.resolve(new FakeMediaStream([t]) as unknown as MediaStream);
    };
    vi.stubGlobal('MediaStream', FakeMediaStream);
});

afterEach(() => vi.unstubAllGlobals());

describe('the camera in an audio call (#80)', () => {
    it('reads off on an audio call, and on turns the camera on as a new video content: one more offer', async () => {
        const { transport, eng, pc, call } = await upCall(false);
        expect(call()).toMatchObject({ video: false, cameraOff: true });
        eng.toggleCamera(SID);
        await settle();
        expect(pc.calls('addTrack').map((t) => (t as FakeTrack).kind)).toEqual(['audio', 'video']);
        expect(transport.to('local_description').map((d) => d.type)).toEqual(['offer', 'offer']);
        expect(call()).toMatchObject({ video: true, cameraOff: false });
        expect(call().localStream?.getVideoTracks()).toEqual([cameras[0]]);
        // The peer's content-accept, as the answer and the round's end.
        transport.emit('MediaRemote', { acc: ACC, sid: SID, type: 'answer', sdp: VIDEO_SDP });
        transport.emit('Renegotiated', { acc: ACC, sid: SID, video_local: 1, video_remote: 0 });
        await settle();
        expect(pc.calls('setRemoteDescription')).toEqual(['answer', 'answer']);
        expect(call()).toMatchObject({ video: true, cameraOff: false });
        expect(transport.to('set_mute')).toEqual([]);
        // Off again is the cheap path: the track disabled, the peer told, no third offer.
        eng.toggleCamera(SID);
        await settle();
        expect(cameras[0]!.enabled).toBe(false);
        expect(transport.to('set_mute')).toEqual([{ acc: ACC, sid: SID, media: 'video', on: 1 }]);
        expect(transport.to('local_description')).toHaveLength(2);
    });

    it('refused by the peer (a gateway that bridges sound): the camera goes off again, a word in passing, the call goes on', async () => {
        const { transport, eng, pc, call, refused } = await upCall(false);
        eng.toggleCamera(SID);
        await settle();
        transport.emit('MediaRemote', { acc: ACC, sid: SID, type: 'answer', sdp: AUDIO_SDP });
        transport.emit('Renegotiated', { acc: ACC, sid: SID, video_local: 0, video_remote: 0, rejected: 1, reason: 'content-reject' });
        await settle();
        expect(cameras[0]!.stopped).toBe(true);
        expect(call()).toMatchObject({ state: 'active', video: false, cameraOff: true, localStream: null });
        expect(refused.map((c) => c.peer)).toEqual([PEER]);
        expect(pc.calls('close')).toEqual([]);
        // The microphone is untouched.
        const mic = pc.calls('addTrack')[0] as FakeTrack;
        expect(mic.stopped).toBe(false);
        // And the button can try again.
        eng.toggleCamera(SID);
        await settle();
        expect(transport.to('local_description').map((d) => d.type)).toEqual(['offer', 'offer', 'offer']);
    });

    it('offers nothing while a call is not up yet', async () => {
        const { transport, eng, call } = await upCall(false);
        transport.emit('Warning', { acc: ACC, sid: SID, reason: 'x' });
        eng.handle('Ringing', { acc: ACC, sid: SID });
        expect(call().state).toBe('ringing');
        eng.toggleCamera(SID);
        await settle();
        expect(transport.to('local_description')).toHaveLength(1);
    });

    it('a video call keeps the old switch: the track, no offer', async () => {
        const { transport, eng, call } = await upCall(true);
        expect(call()).toMatchObject({ video: true, cameraOff: false });
        eng.toggleCamera(SID);
        eng.toggleCamera(SID);
        await settle();
        expect(transport.to('set_mute').map((a) => a.on)).toEqual([1, 0]);
        expect(transport.to('local_description')).toHaveLength(1);
        expect(cameras[0]!.enabled).toBe(true);
    });
});

describe('the peer adds video', () => {
    it('is taken, its picture shown, our camera off and the peer told so; our camera goes on later without another round', async () => {
        const { transport, eng, pc, call } = await upCall(false);
        transport.emit('MediaRemote', { acc: ACC, sid: SID, type: 'offer', sdp: VIDEO_SDP });
        await settle();
        // Accepted as sendrecv with no track, so the camera needs no second round.
        expect(pc.calls('createAnswer').at(-1)).toEqual(['sendrecv', 'sendrecv']);
        expect(transport.to('local_description').at(-1)).toMatchObject({ type: 'answer' });
        transport.emit('Renegotiated', { acc: ACC, sid: SID, video_local: 1, video_remote: 1 });
        await settle();
        expect(call()).toMatchObject({ video: true, cameraOff: true });
        expect(call().remoteStream?.getVideoTracks()).toHaveLength(1);
        expect(transport.to('set_mute')).toEqual([{ acc: ACC, sid: SID, media: 'video', on: 1 }]);
        eng.toggleCamera(SID);
        await settle();
        const sender = pc.transceivers[1]!.sender;
        expect(sender.track).toBe(cameras[0]);
        expect(call()).toMatchObject({ cameraOff: false });
        expect(call().localStream?.getVideoTracks()).toEqual([cameras[0]]);
        expect(transport.to('local_description').filter((d) => d.type === 'offer')).toHaveLength(1);
        expect(transport.to('set_mute').at(-1)).toEqual({ acc: ACC, sid: SID, media: 'video', on: 0 });
    });

    it('takes the first offer of an incoming call as before: nothing turned to sendrecv', async () => {
        const pc = new FakePeerConnection();
        pc.transceivers.push(new FakeTransceiver('video', 'recvonly', null));
        expect(newVideoTransceivers(pc as unknown as RTCPeerConnection)).toHaveLength(1);
        pc.transceivers[0]!.currentDirection = 'recvonly';
        expect(newVideoTransceivers(pc as unknown as RTCPeerConnection)).toEqual([]);
    });

    it('removed again: the call goes back to an audio call', async () => {
        const { transport, call } = await upCall(false);
        transport.emit('MediaRemote', { acc: ACC, sid: SID, type: 'offer', sdp: VIDEO_SDP });
        transport.emit('Renegotiated', { acc: ACC, sid: SID, video_local: 1, video_remote: 1 });
        await settle();
        transport.emit('MediaRemote', { acc: ACC, sid: SID, type: 'offer', sdp: AUDIO_SDP });
        transport.emit('Renegotiated', { acc: ACC, sid: SID, video_local: 0, video_remote: 0 });
        await settle();
        expect(call()).toMatchObject({ video: false, cameraOff: true, localStream: null });
        expect(call().remoteStream?.getVideoTracks()).toEqual([]);
    });
});

describe('a renegotiation the browser refuses', () => {
    it('is logged, not reported: the call goes on', async () => {
        const { transport, pc, call } = await upCall(false);
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        pc.setRemoteDescription = async () => {
            throw new Error('bad sdp');
        };
        transport.emit('MediaRemote', { acc: ACC, sid: SID, type: 'offer', sdp: VIDEO_SDP });
        await settle();
        expect(transport.to('media_failed')).toEqual([]);
        expect(call().state).toBe('active');
        expect(warn).toHaveBeenCalled();
        warn.mockRestore();
    });
});

describe('sharing the screen (#81)', () => {
    it('on a video call: the screen replaces the camera on the sender, the category is marked, the camera comes back when the browser stops it', async () => {
        const { transport, eng, pc, call } = await upCall(true);
        const sender = pc.transceivers[1]!.sender;
        eng.shareScreen(SID, true);
        await settle();
        const screen = screens[0]!;
        expect(sender.track).toBe(screen);
        expect(screen.contentHint).toBe('detail');
        expect(call()).toMatchObject({ screen: true });
        expect(call().localStream?.getVideoTracks()).toEqual([screen]);
        expect(transport.to('set_screen_share')).toEqual([{ acc: ACC, sid: SID, enabled: 1 }]);
        expect(transport.to('local_description')).toHaveLength(1);
        // The browser's own "Stop sharing".
        screen.end();
        await settle();
        expect(sender.track).toBe(cameras[0]);
        expect(call()).toMatchObject({ screen: false });
        expect(call().localStream?.getVideoTracks()).toEqual([cameras[0]]);
        expect(transport.to('set_screen_share').at(-1)).toEqual({ acc: ACC, sid: SID, enabled: 0 });
    });

    it('keeps the camera off as it was, and tells the peer the picture is back while the screen is on', async () => {
        const { transport, eng, pc, call } = await upCall(true);
        eng.toggleCamera(SID);
        eng.shareScreen(SID, true);
        await settle();
        expect(call()).toMatchObject({ cameraOff: true, screen: true });
        expect(transport.to('set_mute').map((a) => a.on)).toEqual([1, 0]);
        eng.shareScreen(SID, false);
        await settle();
        expect(pc.transceivers[1]!.sender.track).toBe(cameras[0]);
        expect(cameras[0]!.enabled).toBe(false);
        expect(screens[0]!.stopped).toBe(true);
        expect(transport.to('set_mute').map((a) => a.on)).toEqual([1, 0, 1]);
    });

    it('on an audio call: offered as a new video content, marked once the peer took it', async () => {
        const { transport, eng, call } = await upCall(false);
        eng.shareScreen(SID, true);
        await settle();
        expect(transport.to('local_description').map((d) => d.type)).toEqual(['offer', 'offer']);
        expect(call()).toMatchObject({ video: true, screen: true, cameraOff: true });
        expect(transport.to('set_screen_share')).toEqual([]);
        transport.emit('MediaRemote', { acc: ACC, sid: SID, type: 'answer', sdp: VIDEO_SDP });
        transport.emit('Renegotiated', { acc: ACC, sid: SID, video_local: 1, video_remote: 0 });
        await settle();
        expect(transport.to('set_screen_share')).toEqual([{ acc: ACC, sid: SID, enabled: 1 }]);
    });

    it('on an audio call the peer refuses: the screen is stopped, nothing is marked', async () => {
        const { transport, eng, call, refused } = await upCall(false);
        eng.shareScreen(SID, true);
        await settle();
        transport.emit('Renegotiated', { acc: ACC, sid: SID, video_local: 0, video_remote: 0, rejected: 1 });
        await settle();
        expect(screens[0]!.stopped).toBe(true);
        expect(call()).toMatchObject({ video: false, screen: false });
        expect(refused).toHaveLength(1);
        expect(transport.to('set_screen_share')).toEqual([]);
    });

    it('the picker closed is a no, said nowhere; another failure is said', async () => {
        const { eng, call } = await upCall(true);
        display = () => Promise.reject(Object.assign(new Error('denied'), { name: 'NotAllowedError' }));
        eng.shareScreen(SID, true);
        await settle();
        expect(call()).toMatchObject({ screen: false, warning: '' });
        display = () => Promise.reject(Object.assign(new Error('broken'), { name: 'NotReadableError' }));
        eng.shareScreen(SID, true);
        await settle();
        expect(call()).toMatchObject({ screen: false, warning: 'The screen could not be shared.' });
    });

    it('a camera picked while sharing waits in the stream; the sender keeps the screen', async () => {
        const { eng, pc, call } = await upCall(true);
        eng.shareScreen(SID, true);
        await settle();
        eng.swapInput('camera');
        await settle();
        expect(pc.transceivers[1]!.sender.track).toBe(screens[0]);
        expect(cameras[0]!.stopped).toBe(true);
        eng.shareScreen(SID, false);
        await settle();
        expect(pc.transceivers[1]!.sender.track).toBe(cameras[1]);
        expect(call().screen).toBe(false);
    });

    it('a hang-up stops the screen too', async () => {
        const { eng } = await upCall(true);
        eng.shareScreen(SID, true);
        await settle();
        eng.hangup(SID);
        expect(screens[0]!.stopped).toBe(true);
    });

    it("the peer's <ScreenShare> lays its picture out as a screen; our own echo is not the peer's", async () => {
        const { transport, call } = await upCall(true);
        transport.emit('ScreenShare', { acc: ACC, sid: SID, jid: ACC, enabled: 1 });
        expect(call().peerScreen).toBe(false);
        transport.emit('ScreenShare', { acc: ACC, sid: SID, jid: PEER, enabled: 1 });
        expect(call().peerScreen).toBe(true);
        transport.emit('ScreenShare', { acc: ACC, sid: SID, jid: PEER, enabled: 0 });
        expect(call().peerScreen).toBe(false);
    });
});

describe('the sender the video goes out on', () => {
    it('is a live video transceiver that may send, with or without a track', () => {
        const pc = new FakePeerConnection();
        expect(videoSender(pc as unknown as RTCPeerConnection)).toBeNull();
        pc.transceivers.push(new FakeTransceiver('audio', 'sendrecv', new FakeTrack('audio')));
        pc.transceivers.push(new FakeTransceiver('video', 'recvonly', null));
        expect(videoSender(pc as unknown as RTCPeerConnection)).toBeNull();
        pc.transceivers[1]!.direction = 'sendrecv';
        expect(videoSender(pc as unknown as RTCPeerConnection)).toBe(pc.transceivers[1]!.sender);
        pc.transceivers[1]!.currentDirection = 'stopped';
        expect(videoSender(pc as unknown as RTCPeerConnection)).toBeNull();
    });
});

describe('a call hung up while a new track goes on', () => {
    it('lets the camera or the screen go: nothing else knows of it by then', async () => {
        for (const what of ['screen', 'camera'] as const) {
            const { transport, eng, pc } = await upCall(true);
            const sender = pc.getSenders().find((s) => s.track?.kind === 'video')!;
            let swapped = () => {};
            sender.replaceTrack = () => new Promise<void>((resolve) => (swapped = resolve));
            if (what === 'screen') eng.shareScreen(SID, true);
            else eng.swapInput('camera');
            await settle();
            transport.emit('Ended', { acc: ACC, sid: SID });
            swapped();
            await settle();
            const track = (what === 'screen' ? screens : cameras).at(-1)!;
            expect([what, track.stopped]).toEqual([what, true]);
        }
    });
});
