import { vi } from 'vitest';

/*
 * Stand-ins for the media APIs the composer's record button reaches
 * (`state/voice-recorder.ts`), for the views1 coverage tests: a stream that
 * is only its tracks, a MediaRecorder that records nothing but says it did,
 * and getUserMedia answering at once or when the test says.
 */

export interface FakeTrack {
    kind: 'audio' | 'video';
    stop: ReturnType<typeof vi.fn>;
}

export class FakeStream {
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

export class FakeRecorder extends EventTarget {
    static isTypeSupported = (t: string) => t.startsWith('audio/webm') || t.startsWith('video/mp4');
    state: 'inactive' | 'recording' = 'inactive';
    mimeType: string;
    constructor(
        readonly stream: FakeStream,
        readonly opts?: MediaRecorderOptions,
    ) {
        super();
        this.mimeType = opts?.mimeType ?? 'audio/webm';
    }
    start() {
        this.state = 'recording';
    }
    stop() {
        this.state = 'inactive';
        const e = new Event('dataavailable') as Event & { data: Blob };
        e.data = new Blob([new Uint8Array(64)], { type: this.mimeType });
        this.dispatchEvent(e);
        this.dispatchEvent(new Event('stop'));
    }
}

export interface Media {
    asked: MediaStreamConstraints[];
    tracks: FakeTrack[];
    /** Set by `held`: lets the pending getUserMedia answer. */
    release?: () => void;
}

/** The media APIs, getUserMedia answering at once, or (`held`) only on `media.release()`. */
export function stubMedia(opts: { held?: boolean } = {}): Media {
    const media: Media = { asked: [], tracks: [] };
    vi.stubGlobal('MediaRecorder', FakeRecorder);
    vi.stubGlobal('MediaStream', FakeStream);
    Object.defineProperty(window, 'isSecureContext', { value: true, configurable: true });
    Object.defineProperty(navigator, 'mediaDevices', {
        configurable: true,
        value: {
            getUserMedia: async (c: MediaStreamConstraints) => {
                media.asked.push(c);
                if (opts.held) await new Promise<void>((r) => (media.release = r));
                const tracks: FakeTrack[] = [
                    { kind: 'audio', stop: vi.fn() },
                    ...(c.video ? [{ kind: 'video' as const, stop: vi.fn() }] : []),
                ];
                media.tracks.push(...tracks);
                return new FakeStream(tracks);
            },
        },
    });
    return media;
}

/** An AudioContext whose analyser hears a steady `amplitude`, for the level ring. */
export function stubAudioLevel(amplitude: number) {
    class FakeAudioContext {
        createAnalyser() {
            return {
                fftSize: 0,
                getFloatTimeDomainData(buf: Float32Array) {
                    buf.fill(amplitude);
                },
            };
        }
        createMediaStreamSource() {
            return { connect() {} };
        }
        close() {
            return Promise.resolve();
        }
    }
    vi.stubGlobal('AudioContext', FakeAudioContext);
}

/** A pointer event of `type` at `at`, the first button. */
export function pointer(target: Element, type: string, at: { x?: number; y?: number } = {}) {
    target.dispatchEvent(
        new PointerEvent(type, { bubbles: true, cancelable: true, button: 0, pointerId: 1, clientX: at.x ?? 0, clientY: at.y ?? 0 }),
    );
}
