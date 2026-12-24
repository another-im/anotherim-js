import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import { TackyApi } from '../src/protocol/api.js';
import type { JsonValue, OutboundFrame } from '../src/protocol/frames.js';
import type { MediaEngine } from '../src/protocol/model.js';
import { CallDevices, callDevices, type BrowserDevices } from '../src/state/call-devices.js';
import { Calls, MEDIA_TIMEOUT_MS, NOTICE_MS, mediaErrorText, noticeFor, type Call } from '../src/state/calls.js';
import { Store } from '../src/state/store.js';
import { FakeTransport, fakeBackend, flush } from './fake-transport.js';

/*
 * The device pickers' controller against the frames `AudioDevices.cpp` and
 * `CameraDevices.cpp` send, and the call engine's parts that came with them:
 * the chat notice for a call that never started, "Call again", the local end
 * on reject/hangup, and a picked device reaching a live call.
 */

const ACC = 'ann@example.test';

/** Frames sent as [module, method, args, token?], without the token's value. */
function frames(t: FakeTransport): Array<[string, string, unknown, boolean]> {
    return t.sent.map((f: OutboundFrame) => [f[0], f[1], f[2], f[3] !== undefined]);
}

async function native() {
    const { transport, backend } = await fakeBackend();
    const api = new TackyApi(backend);
    const captureVolumes: number[] = [];
    const d = new CallDevices(backend, api, { engine: () => 'native', onCaptureVolume: (v) => captureVolumes.push(v) });
    return { transport, backend, api, d, captureVolumes };
}

describe('devices where the backend owns the media', () => {
    it('asks what AudioDevices::refresh and CameraDevices::refresh ask, all at once', async () => {
        const { transport, d } = await native();
        void d.refresh();
        expect(frames(transport)).toEqual([
            ['audio', 'enumerate_devices', {}, true],
            ['audio', 'get_preferred_device', { kind: 'capture' }, true],
            ['audio', 'get_preferred_device', { kind: 'playback' }, true],
            ['audio', 'get_volume', { kind: 'capture' }, true],
            ['audio', 'get_volume', { kind: 'playback' }, true],
            ['video', 'enumerate_cameras', {}, true],
            ['video', 'get_preferred_camera', {}, true],
        ]);
    });

    it('fills the pickers from the answers, the default row left to the picker', async () => {
        const { transport, d } = await native();
        const done = d.refresh();
        transport.answer('audio', 'enumerate_devices', {
            capture: [
                { id: '', name: 'Default', default: true },
                { id: 'hw:1', name: 'USB headset', default: false },
            ],
            playback: [{ id: 'hw:2', name: 'Speakers', default: true }],
        });
        const [capDev, playDev] = transport.calls('audio', 'get_preferred_device');
        transport.deliver(['result', capDev![1]!, 'hw:1']);
        transport.deliver(['result', playDev![1]!, '']);
        const [capVol, playVol] = transport.calls('audio', 'get_volume');
        // Text, as the setting table keeps it.
        transport.deliver(['result', capVol![1]!, '0.4']);
        transport.deliver(['result', playVol![1]!, 1.0]);
        transport.answer('video', 'enumerate_cameras', [{ id: '/dev/video0', name: 'Integrated Camera', facing: 0 }]);
        transport.answer('video', 'get_preferred_camera', '');
        await done;
        expect(d.state.capture).toMatchObject({ devices: [{ id: 'hw:1', name: 'USB headset' }], id: 'hw:1', volume: 0.4 });
        expect(d.state.playback).toMatchObject({ devices: [{ id: 'hw:2', name: 'Speakers' }], id: '', volume: 1 });
        expect(d.state.camera.devices).toEqual([{ id: '/dev/video0', name: 'Integrated Camera' }]);
        expect(d.state.capture.adjustable).toBe(true);
    });

    it('keeps what it has when a read fails', async () => {
        const { transport, d } = await native();
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        const done = d.refresh();
        transport.fail('audio', 'enumerate_devices', 'unimplemented');
        for (const [, t] of transport.sent.map((f) => [f, f[3]] as const).slice(1)) transport.deliver(['result', t!, '']);
        await done;
        expect(d.state.capture.devices).toEqual([]);
        warn.mockRestore();
    });

    it('sends a pick as a notify and shows it before the event confirms it', async () => {
        const { transport, d } = await native();
        await answerAll(transport, d.refresh());
        transport.sent = [];
        d.setDevice('capture', 'hw:1');
        d.setDevice('playback', '');
        d.setDevice('camera', '/dev/video0');
        expect(frames(transport)).toEqual([
            ['audio', 'set_preferred_device', { kind: 'capture', id: 'hw:1' }, false],
            ['audio', 'set_preferred_device', { kind: 'playback', id: '' }, false],
            ['video', 'set_preferred_camera', { id: '/dev/video0' }, false],
        ]);
        expect([d.state.capture.id, d.state.camera.id]).toEqual(['hw:1', '/dev/video0']);
    });

    it('a pick made while the refresh is out is not undone by its older answers', async () => {
        const { transport, d } = await native();
        const done = d.refresh();
        d.setDevice('capture', 'hw:1');
        d.setDevice('camera', '/dev/video0');
        d.setVolume('playback', 0.5);
        transport.answer('audio', 'enumerate_devices', { capture: [], playback: [] });
        const [capDev, playDev] = transport.calls('audio', 'get_preferred_device');
        transport.deliver(['result', capDev![1]!, '']);
        transport.deliver(['result', playDev![1]!, 'hw:2']);
        const [capVol, playVol] = transport.calls('audio', 'get_volume');
        transport.deliver(['result', capVol![1]!, 0.4]);
        transport.deliver(['result', playVol![1]!, 1]);
        transport.answer('video', 'enumerate_cameras', []);
        transport.answer('video', 'get_preferred_camera', '');
        await done;
        expect([d.state.capture.id, d.state.camera.id, d.state.playback.volume]).toEqual(['hw:1', '/dev/video0', 0.5]);
        // What no pick touched is the answers'.
        expect([d.state.playback.id, d.state.capture.volume]).toEqual(['hw:2', 0.4]);
    });

    it('mutes as gain 0 and unmutes to the level it left, not to unity', async () => {
        const { transport, d, captureVolumes } = await native();
        await answerAll(transport, d.refresh());
        transport.sent = [];
        d.setVolume('capture', 0.35);
        d.setMuted('capture', true);
        d.setMuted('capture', false);
        d.setVolume('playback', 7);
        // The gain before the mute is kept while it stands (test/mute-ends-with-call.test.ts).
        expect(transport.sent.map((f) => f.slice(0, 3))).toEqual([
            ['audio', 'set_volume', { kind: 'capture', volume: 0.35 }],
            ['setting', 'set', { key: 'audio_input_muted_from', value: '0.35' }],
            ['audio', 'set_volume', { kind: 'capture', volume: 0 }],
            ['setting', 'set', { key: 'audio_input_muted_from', value: '' }],
            ['audio', 'set_volume', { kind: 'capture', volume: 0.35 }],
            // Clamped, as `AudioDevices::setVolume` qBounds it.
            ['audio', 'set_volume', { kind: 'playback', volume: 1 }],
        ]);
        expect(captureVolumes).toEqual([0.35, 0, 0.35]);
    });

    it('hears what another window picked, the camera by either spelling', async () => {
        const { transport, d } = await native();
        await answerAll(transport, d.refresh());
        transport.event('audio', 'PreferredDevice', { kind: 'playback', id: 'hw:9' });
        transport.event('audio', 'Volume', { kind: 'playback', volume: 0.2 });
        transport.event('video', '<PreferredCamera>', { id: 'test' });
        expect(d.state.playback).toMatchObject({ id: 'hw:9', volume: 0.2 });
        expect(d.state.camera.id).toBe('test');
        transport.event('video', 'PreferredCamera', { id: '' });
        expect(d.state.camera.id).toBe('');
    });
});

/** Answer every request a refresh sent, with nothing much. */
async function answerAll(transport: FakeTransport, done: Promise<void>) {
    for (const f of transport.sent) {
        if (f[3] === undefined) continue;
        const value: JsonValue = f[1] === 'enumerate_devices' ? { capture: [], playback: [] } : f[1] === 'enumerate_cameras' ? [] : '';
        transport.deliver(['result', f[3], value]);
    }
    await done;
}

// -- the browser's devices -----------------------------------------------------

function info(kind: MediaDeviceKind, deviceId: string, label = ''): MediaDeviceInfo {
    return { kind, deviceId, label, groupId: '', toJSON: () => ({}) } as MediaDeviceInfo;
}

function remote(browser: Partial<BrowserDevices> = {}) {
    return fakeBackend().then(({ transport, backend }) => {
        const kept = new Map<string, string>();
        const inputs: string[] = [];
        let changed: (() => void) | null = null;
        const d = new CallDevices(backend, new TackyApi(backend), {
            engine: () => 'remote',
            onInputChange: (k) => inputs.push(k),
            browser: {
                enumerate: async () => [
                    info('audioinput', 'default', 'Default - Built-in'),
                    info('audioinput', 'mic-a', 'Built-in Microphone'),
                    info('audioinput', 'mic-b'),
                    info('audiooutput', 'spk-a', 'Headphones'),
                    info('videoinput', ''),
                    info('videoinput', 'cam-a', 'FaceTime HD'),
                ],
                canPickSpeaker: true,
                onDeviceChange: (fn) => {
                    changed = fn;
                    return () => (changed = null);
                },
                storage: { getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => void kept.set(k, v) },
                ...browser,
            },
        });
        return { transport, d, kept, inputs, change: () => changed?.() };
    });
}

describe('devices where the page owns the media', () => {
    it("lists the browser's devices, never the backend's, and names the unlabelled ones", async () => {
        const { transport, d } = await remote();
        await d.refresh();
        expect(transport.sent).toEqual([]);
        expect(d.state.capture.devices).toEqual([
            { id: 'mic-a', name: 'Built-in Microphone' },
            { id: 'mic-b', name: 'Microphone 2' },
        ]);
        expect(d.state.playback.devices).toEqual([{ id: 'spk-a', name: 'Headphones' }]);
        // An id-less entry is what a browser lists before permission.
        expect(d.state.camera.devices).toEqual([{ id: 'cam-a', name: 'FaceTime HD' }]);
        // The browser's microphone has no gain to set; the speaker does.
        expect([d.state.capture.adjustable, d.state.playback.adjustable]).toEqual([false, true]);
    });

    it('keeps the picks in this browser and hands the inputs to the next call', async () => {
        const { d, kept, inputs } = await remote();
        await d.refresh();
        d.setDevice('capture', 'mic-b');
        d.setDevice('camera', 'cam-a');
        d.setDevice('playback', 'spk-a');
        d.setVolume('playback', 0.5);
        expect(Object.fromEntries(kept)).toEqual({
            'anotherim.calls.capture': 'mic-b',
            'anotherim.calls.camera': 'cam-a',
            'anotherim.calls.playback': 'spk-a',
            'anotherim.calls.playbackVolume': '0.5',
        });
        expect(inputs).toEqual(['capture', 'camera']);
        expect(d.inputs()).toEqual({ capture: 'mic-b', camera: 'cam-a' });
        expect(d.playback()).toEqual({ volume: 0.5, sinkId: 'spk-a' });
    });

    it('reads the picks back on a new page', async () => {
        const { d, kept } = await remote();
        kept.set('anotherim.calls.capture', 'mic-a');
        kept.set('anotherim.calls.playbackVolume', '0.3');
        await d.refresh();
        expect(d.state.capture.id).toBe('mic-a');
        expect(d.state.playback.volume).toBe(0.3);
    });

    it('offers no speaker picker where setSinkId is missing (WebKitGTK)', async () => {
        const { d, kept } = await remote({ canPickSpeaker: false });
        kept.set('anotherim.calls.playback', 'spk-a');
        await d.refresh();
        expect(d.state.playback.pickable).toBe(false);
        expect(d.playback().sinkId).toBe('');
    });

    it('an enumerateDevices that never settles does not hold refresh() for ever', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        const { d } = await remote({ enumerate: () => new Promise(() => undefined) });
        vi.useFakeTimers();
        try {
            let done = false;
            void d.refresh().then(() => (done = true));
            await vi.advanceTimersByTimeAsync(MEDIA_TIMEOUT_MS);
            expect(done).toBe(true);
            expect(d.state.capture.devices).toEqual([]);
        } finally {
            vi.useRealTimers();
            warn.mockRestore();
        }
    });

    it('lists again when a device comes or goes', async () => {
        let n = 0;
        const { d, change } = await remote({ enumerate: async () => (n++ ? [info('audioinput', 'usb', 'USB')] : []) });
        await d.refresh();
        expect(d.state.capture.devices).toEqual([]);
        change();
        await flush();
        expect(d.state.capture.devices).toEqual([{ id: 'usb', name: 'USB' }]);
    });

    it('survives a page without mediaDevices or storage', async () => {
        const { d } = await remote({
            enumerate: null,
            storage: {
                getItem: () => {
                    throw new Error('SecurityError');
                },
                setItem: () => {
                    throw new Error('SecurityError');
                },
            },
        });
        await d.refresh();
        d.setDevice('capture', 'x');
        expect(d.state.capture).toMatchObject({ devices: [], id: 'x' });
    });
});

// -- the engine ---------------------------------------------------------------

class Track {
    enabled = true;
    stopped = false;
    constructor(readonly kind: 'audio' | 'video', readonly label = '') {}
    stop() {
        this.stopped = true;
    }
}

class Stream {
    tracks: Track[] = [];
    getTracks() {
        return this.tracks;
    }
    getAudioTracks() {
        return this.tracks.filter((t) => t.kind === 'audio');
    }
    getVideoTracks() {
        return this.tracks.filter((t) => t.kind === 'video');
    }
    addTrack(t: Track) {
        this.tracks.push(t);
    }
    removeTrack(t: Track) {
        this.tracks = this.tracks.filter((x) => x !== t);
    }
}

class Sender {
    replaced: Track[] = [];
    constructor(public track: Track) {}
    async replaceTrack(t: Track) {
        this.replaced.push(t);
        this.track = t;
    }
}

class Pc {
    static made: Pc[] = [];
    senders: Sender[] = [];
    localDescription: RTCSessionDescriptionInit | null = null;
    connectionState = 'new';
    onicecandidate = null;
    onconnectionstatechange = null;
    ontrack = null;
    closed = false;
    /** Leave out to stand for a browser without `getSenders`. */
    withSenders = true;
    constructor() {
        Pc.made.push(this);
    }
    addTrack(t: Track) {
        this.senders.push(new Sender(t));
    }
    getSenders() {
        return this.senders;
    }
    async createOffer() {
        return { type: 'offer' as const, sdp: 'v=0\r\n' };
    }
    async setLocalDescription(d: RTCSessionDescriptionInit) {
        this.localDescription = d;
    }
    close() {
        this.closed = true;
    }
}

describe('the call engine', () => {
    let asked: MediaStreamConstraints[];
    let deny: { name: string; message: string } | null;
    let permission: PermissionState | '';

    beforeEach(() => {
        Pc.made = [];
        asked = [];
        deny = null;
        permission = '';
        vi.stubGlobal('MediaStream', Stream);
    });
    afterEach(() => {
        vi.unstubAllGlobals();
        vi.useRealTimers();
    });

    async function engine() {
        const { transport, backend } = await fakeBackend();
        let calls: Record<string, Call> = {};
        let notices: Record<string, string> = {};
        const eng = new Calls(new TackyApi(backend), (c) => (calls = c), {
            peerConnection: () => new Pc() as unknown as RTCPeerConnection,
            userMedia: async (c) => {
                asked.push(c);
                if (deny) throw Object.assign(new Error(deny.message), { name: deny.name });
                const s = new Stream();
                if (c.audio) s.addTrack(new Track('audio', JSON.stringify(c.audio)));
                if (c.video) s.addTrack(new Track('video', JSON.stringify(c.video)));
                return s as unknown as MediaStream;
            },
            micPermission: async () => permission,
        });
        eng.onNotices((n) => (notices = n));
        backend.on('calls', null, (args, _m, name) => eng.handle(name, args));
        return { transport, eng, calls: () => calls, notices: () => notices };
    }

    it('shows the start error in that chat for six seconds', async () => {
        vi.useFakeTimers();
        const { transport, eng, notices } = await engine();
        const placed = eng.place(ACC, 'pavel@example.test', false, false);
        await vi.advanceTimersByTimeAsync(0);
        transport.fail('calls', 'start', 'not connected');
        await expect(placed).resolves.toBeNull();
        expect(noticeFor(notices(), ACC, 'pavel@example.test')).toBe('not connected');
        expect(noticeFor(notices(), ACC, 'other@example.test')).toBe('');
        await vi.advanceTimersByTimeAsync(NOTICE_MS - 1);
        expect(noticeFor(notices(), ACC, 'pavel@example.test')).toBe('not connected');
        await vi.advanceTimersByTimeAsync(1);
        expect(notices()).toEqual({});
    });

    it('can be tapped away before then', async () => {
        const { eng, notices } = await engine();
        eng.notice(ACC, 'p@x', 'nope');
        eng.dismissNotice(ACC, 'p@x');
        expect(notices()).toEqual({});
    });

    it('does not ring anyone when the browser has already refused the microphone', async () => {
        const { transport, eng, notices } = await engine();
        permission = 'denied';
        await expect(eng.place(ACC, 'pavel@example.test', false, true)).resolves.toBeNull();
        expect(transport.sent).toEqual([]);
        expect(noticeFor(notices(), ACC, 'pavel@example.test')).toBe('Microphone access is off for another.im.');
    });

    it('asks only when the page owns the media', async () => {
        const { transport, eng } = await engine();
        permission = 'denied';
        void eng.place(ACC, 'pavel@example.test', false, false);
        await flush();
        expect(transport.calls('calls', 'start')).toHaveLength(1);
    });

    it('turns a refused microphone into words on the card', async () => {
        const { transport, eng } = await engine();
        transport.event('calls', 'Outgoing', { acc: ACC, sid: 's1', to: 'p@x' });
        deny = { name: 'NotAllowedError', message: 'The request is not allowed by the user agent' };
        transport.event('calls', 'MediaOpen', { acc: ACC, sid: 's1', role: 'offer', video: false, ice_servers: [] });
        await flush();
        expect(transport.calls('calls', 'media_failed')[0]?.[0]).toEqual({
            acc: ACC,
            sid: 's1',
            reason: 'Microphone access is off for another.im.',
        });
        void eng;
    });

    it('says the other refusals plainly too', () => {
        expect(mediaErrorText({ name: 'NotAllowedError' }, true)).toBe('Camera or microphone access is off for another.im.');
        expect(mediaErrorText({ name: 'NotFoundError' }, false)).toBe('No microphone was found.');
        expect(mediaErrorText({ name: 'NotReadableError' }, true)).toBe('The camera or microphone is in use by another application.');
        expect(mediaErrorText({ name: 'NoMediaDevices' }, false)).toContain('HTTPS');
        expect(mediaErrorText(new Error('boom'), false)).toBe('microphone unavailable: boom');
    });

    it('asks getUserMedia for the picked devices, as ideals', async () => {
        const { transport, eng } = await engine();
        eng.useInputs(() => ({ capture: 'mic-b', camera: 'cam-a' }));
        transport.event('calls', 'Outgoing', { acc: ACC, sid: 's1', to: 'p@x' });
        transport.event('calls', 'MediaOpen', { acc: ACC, sid: 's1', role: 'offer', video: true, ice_servers: [] });
        await flush();
        expect(asked).toEqual([{ audio: { deviceId: 'mic-b' }, video: { facingMode: 'user', deviceId: 'cam-a' } }]);
    });

    it('asks for plain defaults when nothing was picked', async () => {
        const { transport } = await engine();
        transport.event('calls', 'Outgoing', { acc: ACC, sid: 's1', to: 'p@x' });
        transport.event('calls', 'MediaOpen', { acc: ACC, sid: 's1', role: 'offer', video: false, ice_servers: [] });
        await flush();
        expect(asked).toEqual([{ audio: true, video: false }]);
    });

    it('puts a newly picked microphone on the live call without renegotiating', async () => {
        const { transport, eng, calls } = await engine();
        let mic = '';
        eng.useInputs(() => ({ capture: mic, camera: '' }));
        transport.event('calls', 'Outgoing', { acc: ACC, sid: 's1', to: 'p@x' });
        transport.event('calls', 'MediaOpen', { acc: ACC, sid: 's1', role: 'offer', video: false, ice_servers: [] });
        await flush();
        eng.setMuted('s1', true);
        const pc = Pc.made[0]!;
        const old = pc.senders[0]!.track;
        mic = 'usb';
        eng.swapInput('capture');
        await flush();
        expect(asked.at(-1)).toEqual({ audio: { deviceId: 'usb' }, video: false });
        const fresh = pc.senders[0]!.track;
        expect(fresh).not.toBe(old);
        expect(old.stopped).toBe(true);
        // Still muted: the new track takes the call's state.
        expect(fresh.enabled).toBe(false);
        expect(transport.calls('calls', 'local_description')).toHaveLength(1);
        expect(calls()['s1']?.warning).toBe('');
    });

    it('says the pick waits for the next call where the sender cannot swap', async () => {
        const { transport, eng, calls } = await engine();
        transport.event('calls', 'Outgoing', { acc: ACC, sid: 's1', to: 'p@x' });
        transport.event('calls', 'MediaOpen', { acc: ACC, sid: 's1', role: 'offer', video: false, ice_servers: [] });
        await flush();
        (Pc.made[0] as unknown as { getSenders?: unknown }).getSenders = undefined;
        eng.swapInput('capture');
        await flush();
        expect(calls()['s1']?.warning).toBe('The new device is used from the next call.');
    });

    it('ends the card on reject and hangup without waiting for <Ended>', async () => {
        const { transport, eng, calls } = await engine();
        transport.event('calls', 'Incoming', { acc: ACC, sid: 'in', from: 'p@x', video: false });
        eng.reject('in');
        expect(calls()['in']?.state).toBe('ended');
        transport.event('calls', 'Outgoing', { acc: ACC, sid: 'out', to: 'q@x' });
        transport.event('calls', 'MediaOpen', { acc: ACC, sid: 'out', role: 'offer', video: false, ice_servers: [] });
        await flush();
        eng.hangup('out');
        expect(calls()['out']?.state).toBe('ended');
        expect(Pc.made[0]!.closed).toBe(true);
        // A failure that came first is not overwritten.
        transport.event('calls', 'Outgoing', { acc: ACC, sid: 'f', to: 'r@x' });
        transport.event('calls', 'Failed', { acc: ACC, sid: 'f', reason: 'x' });
        eng.hangup('f');
        expect(calls()['f']?.state).toBe('failed');
    });

    it('calls again from the same account, and the old card goes', async () => {
        const { transport, eng, calls } = await engine();
        transport.event('calls', 'Outgoing', { acc: 'other@example.test', sid: 'old', to: 'p@x' });
        transport.event('calls', 'Failed', { acc: 'other@example.test', sid: 'old', reason: 'busy' });
        (calls()['old'] as Call).video = true;
        void eng.again('old', false, true);
        await flush();
        expect(calls()['old']).toBeUndefined();
        // Video again if it was video, as the call-log row's "Call again" does.
        expect(transport.calls('calls', 'start')[0]?.[0]).toEqual({ acc: 'other@example.test', to: 'p@x', video: 1 });
        transport.event('calls', 'Failed', { acc: 'other@example.test', sid: 'tk-x', reason: '' });
        transport.event('calls', 'Outgoing', { acc: ACC, sid: 'v', to: 'q@x' });
        transport.event('calls', 'Failed', { acc: ACC, sid: 'v', reason: '' });
        (calls()['v'] as Call).video = true;
        // ...but not where the page cannot carry it.
        void eng.again('v', false, false);
        await flush();
        expect(transport.calls('calls', 'start')[1]?.[0]).toEqual({ acc: ACC, to: 'q@x', video: 0 });
    });

    it('does not call again from a card that is still up', async () => {
        const { transport, eng } = await engine();
        transport.event('calls', 'Outgoing', { acc: ACC, sid: 'live', to: 'p@x' });
        await expect(eng.again('live', false, true)).resolves.toBeNull();
        expect(transport.calls('calls', 'start')).toEqual([]);
    });

    it('follows the native microphone gain on every card', async () => {
        const { transport, eng, calls } = await engine();
        transport.event('calls', 'Outgoing', { acc: ACC, sid: 'a', to: 'p@x' });
        transport.event('calls', 'Outgoing', { acc: ACC, sid: 'b', to: 'q@x' });
        eng.markMuted(true);
        expect([calls()['a']?.muted, calls()['b']?.muted]).toEqual([true, true]);
    });
});

// -- the store ----------------------------------------------------------------

/** Answers what `Store.begin` asks, with the engine the test wants. */
class BootTransport extends FakeTransport {
    constructor(private readonly engine: MediaEngine) {
        super();
    }
    override send(frame: OutboundFrame) {
        super.send(frame);
        const [module, method, args, token] = frame as [string, string, Record<string, JsonValue>, number | undefined];
        if (token === undefined) return;
        const answers: Record<string, JsonValue> = {
            'storage.status': 'plaintext',
            'audio.engine': this.engine,
            'account.list': [ACC],
            'setting.get': '',
            'audio.enumerate_devices': { capture: [], playback: [] },
            'video.enumerate_cameras': [],
            'audio.get_volume': 1,
            // Whom the store may ring: the list says the peer can take a call.
            'chatlist.get': [{ jid: 'pavel@example.test', name: 'Pavel', source: 'roster', last_activity: 1, callable: true }],
        };
        const key = `${module}.${method}`;
        if (key === 'calls.start') {
            this.event('calls', 'Outgoing', { acc: args.acc!, sid: 'tk-1', to: args.to! });
            queueMicrotask(() => this.deliver(['result', token, 'tk-1']));
            return;
        }
        const value = key in answers ? answers[key]! : key.endsWith('.get') || key.endsWith('.list') ? [] : '';
        queueMicrotask(() => this.deliver(['result', token, value]));
    }
}

async function booted(engine: MediaEngine) {
    const transport = new BootTransport(engine);
    const backend = new Backend(transport, { timeoutMs: 1000 });
    const store = new Store(backend);
    await backend.start();
    await store.begin();
    return { transport, store };
}

describe('the store and the devices', () => {
    it('mutes a native call as the microphone gain, and every card follows', async () => {
        const { transport, store } = await booted('native');
        store.startCall('pavel@example.test');
        await flush();
        store.callAction('tk-1', 'mute');
        expect(transport.sent.filter((f) => f[1] === 'set_volume')).toEqual([
            ['audio', 'set_volume', { kind: 'capture', volume: 0 }],
        ]);
        expect(store.state.calls['tk-1']?.muted).toBe(true);
        store.callAction('tk-1', 'mute');
        expect(transport.sent.filter((f) => f[1] === 'set_volume').at(-1)?.[2]).toEqual({ kind: 'capture', volume: 1 });
        expect(store.state.calls['tk-1']?.muted).toBe(false);
    });

    it('mutes a remote call on its track, with nothing sent', async () => {
        const { transport, store } = await booted('remote');
        store.startCall('pavel@example.test');
        await flush();
        const before = transport.sent.length;
        store.callAction('tk-1', 'mute');
        expect(transport.sent.length).toBe(before);
        expect(store.state.calls['tk-1']?.muted).toBe(true);
    });

    it('keeps a start refusal as the chat notice the view reads', async () => {
        const { transport, store } = await booted('native');
        transport.send = function (frame: OutboundFrame) {
            FakeTransport.prototype.send.call(this, frame);
            if (frame[0] === 'calls' && frame[1] === 'start') queueMicrotask(() => this.deliver(['error', frame[3]!, 'not connected']));
        };
        store.startCall('pavel@example.test');
        await flush();
        expect(noticeFor(store.state.callNotices, ACC, 'pavel@example.test')).toBe('not connected');
        store.dismissCallNotice(ACC, 'pavel@example.test');
        expect(store.state.callNotices).toEqual({});
    });

    it('opens the call view as a sheet', async () => {
        const { store } = await booted('native');
        store.startCall('pavel@example.test');
        await flush();
        store.callAction('tk-1', 'expand');
        expect(store.ui.state.sheets.map((s) => [s.kind, s.props])).toEqual([['call', { sid: 'tk-1' }]]);
    });

    it('is one controller per store, read again on connected', async () => {
        const { transport, store } = await booted('native');
        const d = callDevices(store);
        expect(callDevices(store)).toBe(d);
        const n = transport.calls('audio', 'enumerate_devices').length;
        transport.event('conn', 'State', { acc: ACC, state: 'connected' });
        expect(transport.calls('audio', 'enumerate_devices').length).toBe(n + 1);
    });
});
