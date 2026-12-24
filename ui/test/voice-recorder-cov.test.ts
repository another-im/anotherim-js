// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
const ogg = vi.hoisted(() => ({ broken: false }));
vi.mock('../src/state/ogg-opus.js', async (importOriginal) => {
    const real = await importOriginal<typeof import('../src/state/ogg-opus.js')>();
    return {
        ...real,
        // A rewrite that trips over the bytes, where the test asks for one.
        webmToOggOpus: (b: Uint8Array) => {
            if (ogg.broken) throw new RangeError('offset is outside the bounds of the DataView');
            return real.webmToOggOpus(b);
        },
    };
});

import { MEDIA_TIMEOUT_MS } from '../src/state/media-errors.js';
import { VoiceRecorder, asOggOpus, canRecordVideo, recorderErrorText } from '../src/state/voice-recorder.js';

/*
 * The recorder past what voice.test.ts and voice-video-notes.test.ts walk:
 * the level ring from the microphone, the camera's square drawn frame by
 * frame, a canvas or a <video> that refuses, a recorder already stopped by
 * itself, an engine that throws when asked what it records, and a note
 * that cannot be read or rewritten.
 */

interface FakeTrack {
    kind: 'audio' | 'video';
    stop: ReturnType<typeof vi.fn>;
}
const track = (kind: 'audio' | 'video'): FakeTrack => ({ kind, stop: vi.fn() });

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
    static isTypeSupported = (t: string) => t.startsWith('audio/webm') || t.startsWith('video/mp4');
    static last: FakeRecorder | null = null;
    state: 'inactive' | 'recording' = 'inactive';
    mimeType: string;
    constructor(
        readonly stream: FakeStream,
        readonly opts?: MediaRecorderOptions,
    ) {
        super();
        this.mimeType = opts?.mimeType ?? 'audio/webm';
        FakeRecorder.last = this;
    }
    start() {
        this.state = 'recording';
    }
    stop() {
        this.state = 'inactive';
        this.data();
        this.dispatchEvent(new Event('stop'));
    }
    /** A chunk of recording, as the engine hands one over. */
    data(bytes = new Uint8Array(64)) {
        const e = new Event('dataavailable') as Event & { data: Blob };
        e.data = new Blob([bytes], { type: this.mimeType });
        this.dispatchEvent(e);
    }
}

function stubMedia() {
    vi.stubGlobal('MediaRecorder', FakeRecorder);
    vi.stubGlobal('MediaStream', FakeStream);
    Object.defineProperty(window, 'isSecureContext', { value: true, configurable: true });
    Object.defineProperty(navigator, 'mediaDevices', {
        configurable: true,
        value: { getUserMedia: async (c: MediaStreamConstraints) => new FakeStream([track('audio'), ...(c.video ? [track('video')] : [])]) },
    });
}

/** An AudioContext whose analyser hears a constant `level` of signal. */
function stubAudio(level: number) {
    const closed = vi.fn(async () => undefined);
    class Ctx {
        createAnalyser() {
            return {
                fftSize: 0,
                getFloatTimeDomainData: (buf: Float32Array) => buf.fill(level),
            };
        }
        createMediaStreamSource() {
            return { connect: () => undefined };
        }
        close = closed;
    }
    vi.stubGlobal('AudioContext', Ctx);
    return closed;
}

afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    FakeRecorder.last = null;
});

describe('recording a voice note', () => {
    // B2 17a, as for calls: a getUserMedia that never settles (no device, a
    // prompt nobody answers) must not leave the record button stuck.
    it('gives up on a microphone that never opens with the plain reason, and lets a late one go', async () => {
        stubMedia();
        let resolveLate: (m: FakeStream) => void = () => undefined;
        Object.defineProperty(navigator, 'mediaDevices', {
            configurable: true,
            value: { getUserMedia: () => new Promise<FakeStream>((r) => (resolveLate = r)) },
        });
        vi.useFakeTimers();
        const rec = new VoiceRecorder();
        let why = '';
        const started = rec.start().catch((e: Error) => (why = e.message));
        await vi.advanceTimersByTimeAsync(MEDIA_TIMEOUT_MS);
        await started;
        expect(why).toBe('The microphone did not open in time.');
        expect(rec.recording).toBe(false);
        expect(FakeRecorder.last).toBeNull();
        const late = new FakeStream([track('audio')]);
        resolveLate(late);
        await vi.advanceTimersByTimeAsync(0);
        expect(late.tracks[0]!.stop).toHaveBeenCalled();
        expect(FakeRecorder.last).toBeNull();
    });

    it('reports the microphone’s level about fifteen times a second, capped at full, and closes the meter after', async () => {
        vi.useFakeTimers();
        stubMedia();
        const closed = stubAudio(0.1);
        const r = new VoiceRecorder();
        const levels: number[] = [];
        r.onLevel = (l) => levels.push(l);
        await r.start();
        vi.advanceTimersByTime(200);
        expect(levels).toHaveLength(3);
        // RMS 0.1, times four.
        expect(levels[0]).toBeCloseTo(0.4, 5);
        r.cancel();
        expect(closed).toHaveBeenCalled();

        stubAudio(1);
        const loud = new VoiceRecorder();
        const heard: number[] = [];
        loud.onLevel = (l) => heard.push(l);
        await loud.start();
        vi.advanceTimersByTime(70);
        expect(heard).toEqual([1]);
        loud.cancel();
    });

    it('records without a level ring where the audio graph cannot be built', async () => {
        stubMedia();
        vi.stubGlobal(
            'AudioContext',
            class {
                createAnalyser() {
                    throw new Error('no audio output');
                }
                close = async () => undefined;
            },
        );
        const r = new VoiceRecorder();
        await r.start();
        expect(r.recording).toBe(true);
        r.cancel();
        expect(r.recording).toBe(false);
    });

    it('a note the engine ended (its events and all) is told of and kept until it is asked for', async () => {
        stubMedia();
        vi.stubGlobal('AudioContext', undefined);
        const t0 = performance.now();
        const now = vi.spyOn(performance, 'now').mockReturnValue(t0);
        const r = new VoiceRecorder();
        r.onEnded = vi.fn();
        await r.start();
        now.mockReturnValue(t0 + 2000);
        // The microphone unplugged: the last data and `stop`, nobody having asked.
        FakeRecorder.last!.stop();
        expect(r.onEnded).toHaveBeenCalledOnce();
        now.mockReturnValue(t0 + 9000);
        const note = await r.stop();
        expect(note?.durationMs).toBe(2000);
        expect(note?.blob.size).toBeGreaterThan(0);
        expect(await r.stop()).toBeNull();
    });

    it('a recorder the engine stopped by itself still hands back its note', async () => {
        stubMedia();
        vi.stubGlobal('AudioContext', undefined);
        const t0 = performance.now();
        vi.spyOn(performance, 'now').mockReturnValueOnce(t0).mockReturnValue(t0 + 2000);
        const r = new VoiceRecorder();
        await r.start();
        const rec = FakeRecorder.last!;
        // The engine ended it (the device went away): inactive, its data already in.
        rec.data();
        rec.state = 'inactive';
        const note = await r.stop();
        expect(note?.durationMs).toBe(2000);
        expect(note?.blob.size).toBe(64);
    });
});

describe('recording a video note', () => {
    function stubCanvas(over: { getContext?: () => unknown } = {}) {
        const proto = HTMLCanvasElement.prototype as unknown as Record<string, unknown>;
        const had = 'captureStream' in proto;
        const drawn = track('video');
        proto.captureStream = () => new FakeStream([drawn]);
        const draw = vi.fn();
        vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation((over.getContext ?? (() => ({ drawImage: draw }))) as never);
        vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
        return { draw, drawn, restore: () => (had ? undefined : delete proto.captureStream) };
    }

    it('draws the middle square of the camera’s picture thirty times a second, once the camera has a picture', async () => {
        vi.useFakeTimers();
        stubMedia();
        vi.stubGlobal('AudioContext', undefined);
        const { draw, restore } = stubCanvas();
        vi.spyOn(HTMLMediaElement.prototype, 'srcObject', 'set').mockImplementation(() => undefined);
        const size = { w: 0, h: 0 };
        const proto = HTMLVideoElement.prototype;
        Object.defineProperty(proto, 'videoWidth', { configurable: true, get: () => size.w });
        Object.defineProperty(proto, 'videoHeight', { configurable: true, get: () => size.h });
        try {
            const r = new VoiceRecorder({ kind: 'video' });
            await r.start();
            // No picture yet: nothing drawn.
            vi.advanceTimersByTime(100);
            expect(draw).not.toHaveBeenCalled();
            size.w = 640;
            size.h = 480;
            vi.advanceTimersByTime(34);
            expect(draw).toHaveBeenCalled();
            expect(draw.mock.calls[0]!.slice(1, 5)).toEqual([80, 0, 480, 480]);
            r.cancel();
        } finally {
            restore();
            delete (proto as unknown as Record<string, unknown>).videoWidth;
            delete (proto as unknown as Record<string, unknown>).videoHeight;
        }
    });

    it('records the camera as it is where the canvas throws or the <video> takes no stream', async () => {
        stubMedia();
        vi.stubGlobal('AudioContext', undefined);
        const throwing = stubCanvas({
            getContext: () => {
                throw new Error('canvas blocked');
            },
        });
        try {
            const r = new VoiceRecorder({ kind: 'video' });
            await r.start();
            // The camera's own stream: its video track is the camera's.
            expect(FakeRecorder.last!.stream).toBe(r.preview);
            r.cancel();
        } finally {
            throwing.restore();
        }
        vi.restoreAllMocks();

        const ok = stubCanvas();
        vi.spyOn(HTMLMediaElement.prototype, 'srcObject', 'set').mockImplementation(() => {
            throw new TypeError('not a MediaStream');
        });
        try {
            const r = new VoiceRecorder({ kind: 'video' });
            await r.start();
            expect(FakeRecorder.last!.stream).toBe(r.preview);
            r.cancel();
        } finally {
            ok.restore();
        }
    });

    it('lets the camera go even where its element will not drop the stream', async () => {
        stubMedia();
        vi.stubGlobal('AudioContext', undefined);
        const { restore } = stubCanvas();
        let sets = 0;
        vi.spyOn(HTMLMediaElement.prototype, 'srcObject', 'set').mockImplementation(() => {
            if (++sets > 1) throw new Error('detached');
        });
        try {
            const r = new VoiceRecorder({ kind: 'video' });
            await r.start();
            const tracks = (r.preview as unknown as FakeStream).getTracks();
            r.cancel();
            await Promise.resolve();
            expect(sets).toBe(2);
            expect(tracks.every((t) => t.stop.mock.calls.length > 0)).toBe(true);
        } finally {
            restore();
        }
    });

    it('is not offered where the engine throws when asked what it records', () => {
        stubMedia();
        vi.stubGlobal(
            'MediaRecorder',
            class extends FakeRecorder {
                static override isTypeSupported = () => {
                    throw new Error('not implemented');
                };
            },
        );
        expect(canRecordVideo()).toBe(false);
    });
});

describe('a note as it is sent', () => {
    it('goes as it came when its bytes cannot be read, or its WebM cannot be rewritten', async () => {
        const unreadable = new Blob(['x'], { type: 'audio/webm' });
        vi.spyOn(unreadable, 'arrayBuffer').mockRejectedValue(new Error('gone'));
        expect(await asOggOpus(unreadable)).toBe(unreadable);

        // An EBML header and then nonsense: not rewritten, typed by its bytes.
        const broken = new Blob([new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 0xff, 0xff, 0xff, 0xff, 0xff, 0x01])], { type: 'audio/ogg' });
        const out = await asOggOpus(broken);
        expect(out.type).toBe('audio/webm');
        // A rewrite that throws is as one that gives up.
        ogg.broken = true;
        try {
            expect((await asOggOpus(broken)).type).toBe('audio/webm');
        } finally {
            ogg.broken = false;
        }
    });

    it('a recorder that will not start for another reason says the device’s words', () => {
        expect(recorderErrorText(Object.assign(new Error('x'), { name: 'NotSupportedError' }), true)).toBe('This system cannot record video messages.');
        expect(recorderErrorText(Object.assign(new Error('x'), { name: 'NotReadableError' }), false)).not.toBe('This system cannot record voice messages.');
        expect(recorderErrorText('weird', false)).toBeTruthy();
    });
});
