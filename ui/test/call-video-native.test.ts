import { describe, expect, it } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import { TackyApi } from '../src/protocol/api.js';
import type { InboundFrame, JsonValue, OutboundFrame } from '../src/protocol/frames.js';
import type { Transport } from '../src/protocol/transport.js';
import { Calls, type Call } from '../src/state/calls.js';

/*
 * Video into and out of a running call on the native engine (#80, #81 on
 * the desktop and Android apps): libwebrtc in the backend holds the camera,
 * the screen and the peer connection, and the page drives it with `calls
 * set_video` (libtacky 1.2.0-beta4: on an audio call a content-add, with
 * `-source screen` the portal's screen) and `set_screen_share`, and hears
 * `<Renegotiated>`, `<VideoEnded>` and our own `<ScreenShare>`. What the
 * engine can do comes from `calls status`.
 */

class StubTransport implements Transport {
    sent: OutboundFrame[] = [];
    status: JsonValue = { media: { backend: 'webrtc', fallback: false, reason: '', requested: 'webrtc' }, backends: {}, screen: true };
    /** Methods that answer an error. */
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
        const [module, method, , token] = frame as [string, string, unknown, number | undefined];
        if (token === undefined) return;
        if (this.refuse.has(method)) {
            queueMicrotask(() => this.#onFrame?.(['error', token, `${module}.${method}: no`]));
            return;
        }
        const value = module === 'calls' && method === 'status' ? this.status : null;
        queueMicrotask(() => this.#onFrame?.(['result', token, value]));
    }
    /** Every frame to calls.<method>, with the token dropped. */
    to(method: string): Array<Record<string, unknown>> {
        return this.sent.filter((f) => f[0] === 'calls' && f[1] === method).map((f) => f[2] as Record<string, unknown>);
    }
}

const ACC = 'ann@example.test';
const PEER = 'pavel@example.test';
const SID = 'tk-1';

const settle = () => new Promise((r) => setTimeout(r, 0));

async function rig(opts: { status?: JsonValue; video?: boolean; permission?: boolean; gateway?: string | null; parent?: (key: string) => Promise<string> } = {}) {
    const transport = new StubTransport();
    if (opts.status !== undefined) transport.status = opts.status;
    const backend = new Backend(transport, { timeoutMs: 1000 });
    await backend.start();
    const api = new TackyApi(backend);
    let calls: Record<string, Call> = {};
    const engine = new Calls(api, (c) => (calls = c));
    engine.useEngine(() => 'native');
    if (opts.gateway !== undefined) engine.useGateway((acc, peer) => (acc === ACC && peer === PEER ? opts.gateway! : null));
    if (opts.parent) engine.useScreenParent(opts.parent);
    const asked: boolean[] = [];
    if (opts.permission !== undefined) {
        engine.useCameraPermission(() => {
            asked.push(true);
            return Promise.resolve(opts.permission!);
        });
    }
    const refused: string[] = [];
    engine.onVideoRefused((c) => refused.push(c.peer));
    const ev = (name: string, args: Record<string, JsonValue> = {}) => engine.handle(name, { acc: ACC, sid: SID, ...args });
    ev('Outgoing', { to: PEER, video: opts.video ? 1 : 0 });
    ev('Active');
    if (opts.video) {
        ev('VideoPreview', { name: '/c/self.sock' });
        ev('VideoTrack', { mid: 'video', name: '/c/peer.sock' });
    }
    await settle();
    transport.sent = [];
    const call = () => calls[SID]!;
    return { transport, engine, ev, call, refused, asked };
}

describe('the native engine: video joins a running call', () => {
    it('asks `calls status` once: the webrtc backend adds video, `screen` says Share screen', async () => {
        const r = await rig();
        expect(r.call()).toMatchObject({ addVideo: true, canScreen: true, video: false });
        const android = await rig({ status: { media: { backend: 'webrtc' }, backends: {}, screen: false } });
        expect(android.call()).toMatchObject({ addVideo: true, canScreen: false });
        const old = await rig({ status: { media: { backend: 'datachannel' }, backends: {} } });
        expect(old.call()).toMatchObject({ addVideo: false, canScreen: false });
    });

    it('Camera on an audio call: set_video on with the camera, accepted by <Renegotiated>, off again is the mute', async () => {
        const r = await rig();
        r.engine.toggleCamera(SID);
        await settle();
        expect(r.transport.to('set_video')).toEqual([{ acc: ACC, sid: SID, on: 1, source: 'camera' }]);
        expect(r.call()).toMatchObject({ video: true, cameraOff: false });
        r.ev('VideoPreview', { name: '/c/self.sock' });
        r.ev('Renegotiated', { video_local: true, video_remote: false });
        expect(r.call()).toMatchObject({ video: true, cameraOff: false, selfVideoName: '/c/self.sock' });
        expect(r.refused).toEqual([]);
        r.engine.toggleCamera(SID);
        await settle();
        expect(r.transport.to('set_video').at(-1)).toEqual({ acc: ACC, sid: SID, on: 0 });
        expect(r.call()).toMatchObject({ video: true, cameraOff: true });
    });

    it('refused (a Telegram contact): the camera back off, the toast, the call stays audio', async () => {
        const r = await rig();
        r.engine.toggleCamera(SID);
        await settle();
        r.ev('VideoPreview', { name: '/c/self.sock' });
        // calls.tcl: the backend let the camera go (<VideoEnded>), then the verdict.
        r.ev('VideoEnded', { mid: 'video' });
        r.ev('Renegotiated', { video_local: false, video_remote: false, rejected: true, reason: 'content-reject' });
        expect(r.call()).toMatchObject({ video: false, cameraOff: true, selfVideoName: '', state: 'active' });
        expect(r.refused).toEqual([PEER]);
    });

    it('the Android app asks for the camera first; refused, nothing is sent', async () => {
        const r = await rig({ permission: false });
        r.engine.toggleCamera(SID);
        await settle();
        expect(r.asked).toEqual([true]);
        expect(r.transport.to('set_video')).toEqual([]);
        expect(r.call()).toMatchObject({ video: false, cameraOff: true });
    });

    it('the peer adds video: its picture shows, ours is off, and Camera turns it on', async () => {
        const r = await rig();
        r.ev('VideoTrack', { mid: 'video', name: '/c/peer.sock' });
        r.ev('Renegotiated', { video_local: true, video_remote: true });
        expect(r.call()).toMatchObject({ video: true, cameraOff: true, remoteVideoName: '/c/peer.sock' });
        r.engine.toggleCamera(SID);
        await settle();
        expect(r.transport.to('set_video')).toEqual([{ acc: ACC, sid: SID, on: 1, source: 'camera' }]);
        expect(r.call().cameraOff).toBe(false);
        // The peer takes its video away again: back to an audio call.
        r.ev('VideoEnded', { mid: 'video' });
        r.ev('Renegotiated', { video_local: false, video_remote: false });
        expect(r.call()).toMatchObject({ video: false, cameraOff: true, remoteVideoName: '', selfVideoName: '' });
    });

    it('a native video call keeps its camera switch as before', async () => {
        const r = await rig({ video: true });
        expect(r.call()).toMatchObject({ video: true, cameraOff: false });
        r.engine.toggleCamera(SID);
        r.engine.toggleCamera(SID);
        await settle();
        expect(r.transport.to('set_video')).toEqual([
            { acc: ACC, sid: SID, on: 0 },
            { acc: ACC, sid: SID, on: 1, source: 'camera' },
        ]);
    });
});

describe('the native engine: sharing the screen', () => {
    it('on a video call: the screen source on the content, then marked; stop puts the camera back', async () => {
        const r = await rig({ video: true });
        r.engine.shareScreen(SID, true);
        await settle();
        expect(r.transport.to('set_video')).toEqual([{ acc: ACC, sid: SID, on: 1, source: 'screen' }]);
        expect(r.transport.to('set_screen_share')).toEqual([{ acc: ACC, sid: SID, enabled: 1 }]);
        expect(r.call()).toMatchObject({ screen: true, cameraOff: false });
        r.engine.shareScreen(SID, false);
        await settle();
        expect(r.transport.to('set_screen_share').at(-1)).toEqual({ acc: ACC, sid: SID, enabled: 0 });
        expect(r.transport.to('set_video').at(-1)).toEqual({ acc: ACC, sid: SID, on: 1, source: 'camera' });
        expect(r.call().screen).toBe(false);
    });

    it('on an audio call: a video content with the screen, marked once <Renegotiated> has it; stop leaves the camera off', async () => {
        const r = await rig();
        r.engine.shareScreen(SID, true);
        await settle();
        expect(r.transport.to('set_video')).toEqual([{ acc: ACC, sid: SID, on: 1, source: 'screen' }]);
        expect(r.transport.to('set_screen_share')).toEqual([]);
        expect(r.call()).toMatchObject({ video: true, screen: true, cameraOff: true });
        r.ev('VideoPreview', { name: '/c/screen.sock' });
        r.ev('Renegotiated', { video_local: true, video_remote: false });
        await settle();
        expect(r.transport.to('set_screen_share')).toEqual([{ acc: ACC, sid: SID, enabled: 1 }]);
        expect(r.call()).toMatchObject({ video: true, screen: true, selfVideoName: '/c/screen.sock' });
        r.engine.shareScreen(SID, false);
        await settle();
        expect(r.transport.to('set_video').at(-1)).toEqual({ acc: ACC, sid: SID, on: 0 });
        // A later Camera names the camera, so the muted screen does not come back.
        r.engine.toggleCamera(SID);
        await settle();
        expect(r.transport.to('set_video').at(-1)).toEqual({ acc: ACC, sid: SID, on: 1, source: 'camera' });
    });

    it('the Camera while sharing keeps only its wish, for when the share ends', async () => {
        const r = await rig({ video: true });
        r.engine.shareScreen(SID, true);
        await settle();
        r.engine.toggleCamera(SID);
        await settle();
        expect(r.transport.to('set_video')).toHaveLength(1);
        expect(r.call()).toMatchObject({ screen: true, cameraOff: true });
        r.engine.shareScreen(SID, false);
        await settle();
        expect(r.transport.to('set_video').at(-1)).toEqual({ acc: ACC, sid: SID, on: 0 });
    });

    it('stopped by the system (the portal\'s Stop): our own <ScreenShare> enabled 0, the buttons follow, no words', async () => {
        const r = await rig({ video: true });
        r.engine.shareScreen(SID, true);
        await settle();
        r.ev('Warning', { reason: 'screen sharing ended: the screen share was stopped' });
        r.ev('ScreenShare', { jid: ACC, enabled: false });
        expect(r.call()).toMatchObject({ screen: false, cameraOff: true, warning: '' });
        // Nothing more is sent for it: libtacky muted our video and unmarked the content.
        expect(r.transport.to('set_screen_share')).toHaveLength(1);
        // The peer's own share is still its own.
        r.ev('ScreenShare', { jid: PEER, enabled: true });
        expect(r.call().peerScreen).toBe(true);
    });

    it('a peer that sealed calls before and now sends in the clear: said in short words, not libtacky\'s (unsealed, libtacky 1.3.5)', async () => {
        const r = await rig();
        r.ev('Warning', { reason: 'unsealed: pavel@example.test sealed its calls with us before and announced no OMEMO device this time (a server on the way may have removed it); compare the SAS' });
        expect(r.call()).toMatchObject({ warning: 'Encrypted before, not now: compare the emoji' });
    });

    it('a share that could not start says so', async () => {
        const r = await rig({ video: true });
        r.engine.shareScreen(SID, true);
        await settle();
        r.ev('Warning', { reason: 'screen sharing ended: libpipewire-0.3.so.0 is not installed' });
        r.ev('ScreenShare', { jid: ACC, enabled: false });
        expect(r.call()).toMatchObject({ screen: false, warning: 'The screen could not be shared.' });
    });

    it('a backend that refuses the screen undoes the button', async () => {
        const r = await rig({ video: true });
        r.transport.refuse.add('set_video');
        r.engine.shareScreen(SID, true);
        await settle();
        await settle();
        expect(r.transport.to('set_screen_share')).toEqual([]);
        expect(r.call()).toMatchObject({ screen: false, cameraOff: false, warning: 'The screen could not be shared.' });
    });

    it('no screen where `calls status` says screen 0 (Android, Windows, macOS)', async () => {
        const r = await rig({ status: { media: { backend: 'webrtc' }, backends: {}, screen: false }, video: true });
        r.engine.shareScreen(SID, true);
        await settle();
        expect(r.transport.sent).toEqual([]);
        expect(r.call().screen).toBe(false);
    });
});

describe('the native engine: a call through a gateway (#153) and the picker\'s parent (#155)', () => {
    it('a Telegram contact\'s audio call: Share screen and Camera are refused here, with why, before the portal or a content-add', async () => {
        const r = await rig({ gateway: 'Telegram' });
        r.engine.shareScreen(SID, true);
        await settle();
        expect(r.transport.sent).toEqual([]);
        expect(r.call()).toMatchObject({ video: false, screen: false, warning: 'Video cannot be added to a call through Telegram.' });
        r.engine.toggleCamera(SID);
        await settle();
        expect(r.transport.sent).toEqual([]);
        expect(r.call()).toMatchObject({ video: false, cameraOff: false });
        expect(r.refused).toEqual([]);
        expect(r.engine.noVideoReason(r.call())).toBe('Video cannot be added to a call through Telegram.');
    });

    it('a gateway with no word for its network says so plainly; a Telegram video call keeps Camera and Share screen', async () => {
        const plain = await rig({ gateway: '' });
        plain.engine.shareScreen(SID, true);
        await settle();
        expect(plain.call().warning).toBe('Video cannot be added to a call through a gateway.');
        const video = await rig({ gateway: 'Telegram', video: true });
        video.engine.shareScreen(SID, true);
        await settle();
        expect(video.transport.to('set_video')).toEqual([{ acc: ACC, sid: SID, on: 1, source: 'screen' }]);
        expect(video.call()).toMatchObject({ screen: true, warning: '' });
    });

    it('the shell\'s window for the picker goes with set_video, the camera names none', async () => {
        const keys: string[] = [];
        const r = await rig({
            video: true,
            parent: (key) => {
                keys.push(key);
                return Promise.resolve('wayland:6d0c7f3a-1');
            },
        });
        r.engine.shareScreen(SID, true);
        await settle();
        expect(keys).toEqual([SID]);
        expect(r.transport.to('set_video')).toEqual([{ acc: ACC, sid: SID, on: 1, source: 'screen', parent_window: 'wayland:6d0c7f3a-1' }]);
        r.engine.shareScreen(SID, false);
        await settle();
        expect(r.transport.to('set_video').at(-1)).toEqual({ acc: ACC, sid: SID, on: 1, source: 'camera' });
    });

    it('Share screen stopped while the shell names the window: nothing is asked, the audio call stays as it was', async () => {
        let give: (v: string) => void = () => undefined;
        const r = await rig({ parent: () => new Promise<string>((res) => (give = res)) });
        r.engine.shareScreen(SID, true);
        await settle();
        expect(r.call()).toMatchObject({ screen: true, video: true });
        r.engine.shareScreen(SID, false);
        give('x11:4a0001b');
        await settle();
        await settle();
        expect(r.transport.to('set_video')).toEqual([]);
        expect(r.call()).toMatchObject({ screen: false, video: false, cameraOff: true });
        // And the next press shares again.
        r.engine.shareScreen(SID, true);
        give('x11:4a0001b');
        await settle();
        await settle();
        expect(r.transport.to('set_video')).toEqual([{ acc: ACC, sid: SID, on: 1, source: 'screen', parent_window: 'x11:4a0001b' }]);
    });
});

describe('the native engine: the app out of sight (#211)', () => {
    const video = (r: Awaited<ReturnType<typeof rig>>) => r.transport.sent.filter((f) => f[0] === 'video').map((f) => [f[1], f[2]]);

    it('away, a video call\'s camera is turned off on purpose (the peer told); back, on again and the camera opened afresh', async () => {
        const r = await rig({ video: true, permission: true });
        r.engine.setAway(true);
        await settle();
        expect(r.transport.to('set_video')).toEqual([{ acc: ACC, sid: SID, on: 0 }]);
        expect(r.call()).toMatchObject({ video: true, cameraOff: true });
        // Away twice (hidden again) sends nothing more.
        r.engine.setAway(true);
        await settle();
        expect(r.transport.to('set_video')).toHaveLength(1);
        r.engine.setAway(false);
        await settle();
        await settle();
        await settle();
        expect(r.asked).toEqual([true]);
        expect(r.transport.to('set_video').at(-1)).toEqual({ acc: ACC, sid: SID, on: 1, source: 'camera' });
        expect(r.call().cameraOff).toBe(false);
        // The preferred camera said again: libtacky re-opens it on the call (apply_preferred_camera).
        expect(video(r)).toEqual([
            ['get_preferred_camera', {}],
            ['set_preferred_camera', { id: '' }],
        ]);
        // Back again with nothing paused: nothing.
        r.transport.sent = [];
        r.engine.setAway(false);
        await settle();
        expect(r.transport.sent).toEqual([]);
    });

    it('a camera turned off by hand stays off; an audio call and a ringing one are left alone', async () => {
        const off = await rig({ video: true, permission: true });
        off.engine.toggleCamera(SID);
        await settle();
        off.transport.sent = [];
        off.engine.setAway(true);
        off.engine.setAway(false);
        await settle();
        await settle();
        expect(off.transport.sent).toEqual([]);
        expect(off.call().cameraOff).toBe(true);
        const audio = await rig({ permission: true });
        audio.engine.setAway(true);
        audio.engine.setAway(false);
        await settle();
        expect(audio.transport.to('set_video')).toEqual([]);
    });

    it('turned on by hand while away is left as it is; the camera refused on return stays off', async () => {
        const r = await rig({ video: true, permission: true });
        r.engine.setAway(true);
        r.engine.toggleCamera(SID);
        await settle();
        r.transport.sent = [];
        r.engine.setAway(false);
        await settle();
        await settle();
        expect(r.transport.to('set_video')).toEqual([]);
        expect(r.call().cameraOff).toBe(false);
        const refused = await rig({ video: true, permission: false });
        refused.engine.setAway(true);
        await settle();
        refused.engine.setAway(false);
        await settle();
        await settle();
        expect(refused.transport.to('set_video')).toEqual([{ acc: ACC, sid: SID, on: 0 }]);
        expect(refused.call().cameraOff).toBe(true);
    });

    it('a call over while away is not brought back', async () => {
        const r = await rig({ video: true, permission: true });
        r.engine.setAway(true);
        r.ev('Ended', { outcome: 'ended' });
        await settle();
        r.transport.sent = [];
        r.engine.setAway(false);
        await settle();
        expect(r.transport.to('set_video')).toEqual([]);
    });
});
