// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { VoiceRecorder, otherSide } from '../src/state/voice-recorder.js';

/*
 * Switching the camera while a video note records (VoiceRecorder.flip,
 * the composer's Switch camera over the circle): the other side's camera,
 * the recording going on with the same microphone, the old camera let go
 * before the new one opens (a phone opens one at a time), the preview
 * mirrored only for a front camera; nothing offered with one camera, or
 * where the camera's own picture is recorded.
 */

interface FakeTrack {
    kind: 'audio' | 'video';
    live: boolean;
    stop: ReturnType<typeof vi.fn>;
    getSettings: () => { deviceId?: string; facingMode?: string };
}

const FRONT = 'cam-front';
const BACK = 'cam-back';
// A Galaxy S25 lists four: front, back, a second back, a second front.
const FRONT2 = 'cam-front-wide';
const BACK2 = 'cam-back-wide';
// A computer's camera says no side.
const WEBCAM = 'cam-usb';
const WEBCAM2 = 'cam-usb-2';
const FACING: Record<string, string> = { [FRONT]: 'user', [BACK]: 'environment', [FRONT2]: 'user', [BACK2]: 'environment' };

const track = (kind: 'audio' | 'video', deviceId = ''): FakeTrack => {
    const t: FakeTrack = {
        kind,
        live: true,
        stop: vi.fn(() => void (t.live = false)),
        getSettings: () => (kind === 'video' ? { deviceId, ...(FACING[deviceId] ? { facingMode: FACING[deviceId] } : {}) } : {}),
    };
    return t;
};

class FakeStream {
    constructor(readonly tracks: FakeTrack[] = []) {}
    getTracks() {
        return this.tracks;
    }
    getAudioTracks() {
        return this.tracks.filter((t) => t.kind === 'audio');
    }
    getVideoTracks() {
        return this.tracks.filter((t) => t.kind === 'video');
    }
}

class FakeRecorder extends EventTarget {
    static isTypeSupported = (t: string) => t.startsWith('video/mp4');
    static last: FakeRecorder | null = null;
    state: 'inactive' | 'recording' = 'inactive';
    mimeType: string;
    constructor(
        readonly stream: FakeStream,
        opts?: MediaRecorderOptions,
    ) {
        super();
        this.mimeType = opts?.mimeType ?? 'video/mp4';
        FakeRecorder.last = this;
    }
    start() {
        this.state = 'recording';
    }
    stop() {
        this.state = 'inactive';
        this.dispatchEvent(new Event('stop'));
    }
}

/**
 * The media, as a phone has it: `cameras` listed, the first opened at the
 * start; a camera asked for by its id or by its side (the first listed on
 * that side) opens, but never while another camera is still open -- Android
 * refuses the second. `refuse` names a camera that will not open; `hold`
 * keeps the next camera's opening pending until `release`.
 */
function stubMedia(cameras: string[], opts: { refuse?: string; hold?: boolean } = {}) {
    vi.stubGlobal('MediaRecorder', FakeRecorder);
    vi.stubGlobal('MediaStream', FakeStream);
    vi.stubGlobal('AudioContext', undefined);
    Object.defineProperty(window, 'isSecureContext', { value: true, configurable: true });
    const opened: FakeStream[] = [];
    let release: () => void = () => undefined;
    const busy = () => opened.some((s) => s.getVideoTracks().some((t) => t.live));
    const getUserMedia = vi.fn(async (c: MediaStreamConstraints) => {
        const v = c.video as MediaTrackConstraints | boolean | undefined;
        if (typeof v === 'object' && !c.audio) {
            const id = v.deviceId && typeof v.deviceId === 'object' ? (v.deviceId as { exact: string }).exact : '';
            const side = v.facingMode && typeof v.facingMode === 'object' ? (v.facingMode as { exact: string }).exact : '';
            const pick = id || (side ? cameras.find((d) => FACING[d] === side) : cameras[0]) || '';
            if (!pick) throw Object.assign(new Error('none'), { name: 'OverconstrainedError' });
            if (busy() || pick === opts.refuse) throw Object.assign(new Error('busy'), { name: 'NotReadableError' });
            if (opts.hold) await new Promise<void>((r) => (release = r));
            const s = new FakeStream([track('video', pick)]);
            opened.push(s);
            return s;
        }
        const s = new FakeStream([track('audio'), ...(v ? [track('video', cameras[0] ?? '')] : [])]);
        opened.push(s);
        return s;
    });
    Object.defineProperty(navigator, 'mediaDevices', {
        configurable: true,
        value: {
            getUserMedia,
            enumerateDevices: async () => [
                { kind: 'audioinput', deviceId: 'mic' },
                ...cameras.map((deviceId) => ({ kind: 'videoinput', deviceId })),
            ],
        },
    });
    return { getUserMedia, opened, release: () => release() };
}

const camOf = (r: VoiceRecorder) => (r.preview as unknown as FakeStream).getVideoTracks()[0]!.getSettings().deviceId;

/** A canvas that can be recorded, as Android's WebView has it. */
function stubCanvas() {
    const proto = HTMLCanvasElement.prototype as unknown as Record<string, unknown>;
    const had = 'captureStream' in proto;
    const drawn = track('video');
    proto.captureStream = () => new FakeStream([drawn]);
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation((() => ({ drawImage: vi.fn() })) as never);
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
    const shown: unknown[] = [];
    vi.spyOn(HTMLMediaElement.prototype, 'srcObject', 'set').mockImplementation((s) => void shown.push(s));
    return { drawn, shown, restore: () => (had ? undefined : delete proto.captureStream) };
}

/** Let the camera list (read after the start) come in. */
const settle = () => new Promise((r) => setTimeout(r, 0));

let restoreCanvas: () => unknown = () => undefined;

afterEach(() => {
    restoreCanvas();
    restoreCanvas = () => undefined;
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    FakeRecorder.last = null;
});

describe('otherSide', () => {
    it('is the back for a front camera, the front for a back one, none where the camera says no side', () => {
        expect(otherSide('user')).toBe('environment');
        expect(otherSide('environment')).toBe('user');
        expect(otherSide(undefined)).toBe('');
        expect(otherSide('left')).toBe('');
    });
});

describe('switching the camera while a video note records', () => {
    it('opens the other side\'s camera into the same recording: the microphone kept, the old camera let go, the preview unmirrored for the back camera', async () => {
        const media = stubMedia([FRONT, BACK]);
        const canvas = stubCanvas();
        restoreCanvas = canvas.restore;
        const r = new VoiceRecorder({ kind: 'video' });
        const told = vi.fn();
        r.onCamera = told;
        await r.start();
        await settle();
        expect(r.canFlip).toBe(true);
        expect(told).toHaveBeenCalledTimes(1);
        expect(r.mirrored).toBe(true);

        const recorded = FakeRecorder.last!.stream;
        const before = r.preview as unknown as FakeStream;
        const mic = before.getAudioTracks()[0]!;
        const front = before.getVideoTracks()[0]!;

        expect(await r.flip()).toBe(true);
        const after = r.preview as unknown as FakeStream;
        expect(after.getVideoTracks()[0]!.getSettings().deviceId).toBe(BACK);
        expect(after.getAudioTracks()).toEqual([mic]);
        expect(front.stop).toHaveBeenCalled();
        expect(mic.stop).not.toHaveBeenCalled();
        // The same recorder, recording the same canvas.
        expect(FakeRecorder.last!.stream).toBe(recorded);
        expect(FakeRecorder.last!.state).toBe('recording');
        // The camera element now draws the back camera.
        expect(canvas.shown.at(-1)).toBe(after);
        expect(r.mirrored).toBe(false);
        expect(told).toHaveBeenCalledTimes(2);
        // Only the camera was asked for, never the microphone again.
        expect(media.getUserMedia.mock.calls.at(-1)![0]).toMatchObject({ audio: false, video: { facingMode: { exact: 'environment' } } });

        // And back to the front one.
        expect(await r.flip()).toBe(true);
        expect((r.preview as unknown as FakeStream).getVideoTracks()[0]!.getSettings().deviceId).toBe(FRONT);
        expect(r.mirrored).toBe(true);
        r.cancel();
    });

    it('offers nothing with one camera', async () => {
        stubMedia([FRONT]);
        restoreCanvas = stubCanvas().restore;
        const r = new VoiceRecorder({ kind: 'video' });
        await r.start();
        await settle();
        expect(r.canFlip).toBe(false);
        expect(await r.flip()).toBe(false);
        r.cancel();
    });

    it('offers nothing where the camera’s own picture is recorded (no canvas to record)', async () => {
        stubMedia([FRONT, BACK]);
        const r = new VoiceRecorder({ kind: 'video' });
        await r.start();
        await settle();
        expect(r.canFlip).toBe(false);
        r.cancel();
    });

    it('gives the camera that was back when the other will not open, the note going on', async () => {
        const media = stubMedia([FRONT, BACK], { refuse: BACK });
        restoreCanvas = stubCanvas().restore;
        const r = new VoiceRecorder({ kind: 'video' });
        const told = vi.fn();
        r.onCamera = told;
        await r.start();
        await settle();
        const mic = (r.preview as unknown as FakeStream).getAudioTracks()[0]!;
        expect(await r.flip()).toBe(false);
        expect(camOf(r)).toBe(FRONT);
        expect(media.getUserMedia.mock.calls.at(-1)![0]).toMatchObject({ audio: false, video: { deviceId: { exact: FRONT } } });
        expect((r.preview as unknown as FakeStream).getAudioTracks()).toEqual([mic]);
        expect(r.mirrored).toBe(true);
        expect(FakeRecorder.last!.state).toBe('recording');
        r.cancel();
    });

    it('goes front to back and back on a phone that lists two of each, front ones first', async () => {
        stubMedia([FRONT, BACK, BACK2, FRONT2]);
        restoreCanvas = stubCanvas().restore;
        const r = new VoiceRecorder({ kind: 'video' });
        await r.start();
        await settle();
        expect(camOf(r)).toBe(FRONT);
        expect(await r.flip()).toBe(true);
        expect(camOf(r)).toBe(BACK);
        expect(await r.flip()).toBe(true);
        expect(camOf(r)).toBe(FRONT);
        r.cancel();
    });

    it('lets the camera in use go before the next opens, as a phone needs', async () => {
        const media = stubMedia([FRONT2, FRONT, BACK]);
        restoreCanvas = stubCanvas().restore;
        const r = new VoiceRecorder({ kind: 'video' });
        await r.start();
        await settle();
        const first = (r.preview as unknown as FakeStream).getVideoTracks()[0]!;
        expect(await r.flip()).toBe(true);
        expect(first.live).toBe(false);
        // Only one camera open at any time.
        expect(media.opened.flatMap((s) => s.getVideoTracks()).filter((t) => t.live)).toHaveLength(1);
        expect(camOf(r)).toBe(BACK);
        r.cancel();
    });

    it('takes the next one listed where the cameras say no side (a computer)', async () => {
        const media = stubMedia([WEBCAM, WEBCAM2]);
        restoreCanvas = stubCanvas().restore;
        const r = new VoiceRecorder({ kind: 'video' });
        await r.start();
        await settle();
        expect(await r.flip()).toBe(true);
        expect(camOf(r)).toBe(WEBCAM2);
        expect(media.getUserMedia.mock.calls.at(-1)![0]).toMatchObject({ video: { deviceId: { exact: WEBCAM2 } } });
        expect(await r.flip()).toBe(true);
        expect(camOf(r)).toBe(WEBCAM);
        r.cancel();
    });

    it('lets the new camera go when the note ended while it was opening, and takes one switch at a time', async () => {
        const media = stubMedia([FRONT, BACK], { hold: true });
        restoreCanvas = stubCanvas().restore;
        const r = new VoiceRecorder({ kind: 'video' });
        await r.start();
        await settle();
        const flipping = r.flip();
        // A second press while the first is opening: nothing more asked.
        expect(await r.flip()).toBe(false);
        r.cancel();
        await settle();
        media.release();
        expect(await flipping).toBe(false);
        const late = media.opened.at(-1)!;
        expect(late.getVideoTracks()[0]!.getSettings().deviceId).toBe(BACK);
        expect(late.getVideoTracks()[0]!.stop).toHaveBeenCalled();
    });

    it('offers nothing for a voice note', async () => {
        stubMedia([FRONT, BACK]);
        const r = new VoiceRecorder({ kind: 'voice' });
        await r.start();
        await settle();
        expect(r.canFlip).toBe(false);
        expect(r.preview).toBeNull();
        r.cancel();
    });
});
