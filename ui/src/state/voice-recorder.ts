/**
 * Recording a voice note in the page: `VoiceRecorder.cpp`'s job, with the
 * browser's MediaRecorder where the Qt client has the backend's recorder.
 *
 * The container is whatever the engine records best, in this order: Ogg Opus
 * (Firefox), WebM Opus (Chromium, WebKitGTK), MP4 AAC (WKWebView on macOS,
 * Safari). The note goes out as a file with its type, as any client does;
 * which of them a reader can play is their engine's business, and every
 * engine plays at least the one it records.
 *
 * "Offered" is not "records": WebKitGTK says yes to Ogg Opus from
 * isTypeSupported and then throws NotSupportedError from start() (its
 * recorder writes WebM and MP4 only), and says yes to everything when
 * GStreamer lacks the transcodebin it records through. So each offered type
 * is tried in turn until one starts, and when none does the reason is the
 * system's, in words.
 *
 * The level (0..1) is the RMS of the microphone signal, for the ring around
 * the button -- `media <RecordLevel>`'s role in the Qt client.
 */
import { t } from '../i18n/index.js';

export interface Recording {
    blob: Blob;
    durationMs: number;
}

const TYPES = ['audio/ogg;codecs=opus', 'audio/webm;codecs=opus', 'audio/mp4;codecs=mp4a.40.2', 'audio/mp4', 'audio/webm'];

/** Where recording can happen at all: a secure context with both APIs. */
export function canRecord(): boolean {
    return (
        typeof window !== 'undefined' &&
        window.isSecureContext &&
        typeof MediaRecorder !== 'undefined' &&
        !!navigator.mediaDevices?.getUserMedia
    );
}

export function pickType(isSupported: (t: string) => boolean = (t) => MediaRecorder.isTypeSupported(t)): string {
    return TYPES.find((t) => isSupported(t)) ?? '';
}

/** Every type the engine offers, in the order they are tried. */
export function offeredTypes(isSupported: (t: string) => boolean = (t) => MediaRecorder.isTypeSupported(t)): string[] {
    return TYPES.filter((t) => isSupported(t));
}

export class VoiceRecorder {
    #recorder: MediaRecorder | null = null;
    #stream: MediaStream | null = null;
    #chunks: Blob[] = [];
    #started = 0;
    #audio: AudioContext | null = null;
    #levelTimer: ReturnType<typeof setInterval> | undefined;
    #stopped: ((r: Recording | null) => void) | null = null;

    /** Level updates while recording, 0..1, about fifteen a second. */
    onLevel: (level: number) => void = () => {};

    get recording(): boolean {
        return this.#recorder !== null;
    }

    /** Ask for the microphone and start; rejects with a readable reason. */
    async start(): Promise<void> {
        if (this.#recorder) return;
        try {
            this.#stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        } catch (err) {
            throw new Error(
                err instanceof DOMException && err.name === 'NotAllowedError'
                    ? t('Microphone access is off for another.im.')
                    : t('No microphone could be opened.'),
            );
        }
        const offered = offeredTypes();
        // None offered at all: the engine's own default, as it chooses.
        const tries: Array<string | undefined> = offered.length ? offered : [undefined];
        this.#chunks = [];
        for (const type of tries) {
            let rec: MediaRecorder | null = null;
            try {
                rec = new MediaRecorder(this.#stream, type ? { mimeType: type } : undefined);
                rec.addEventListener('dataavailable', (e) => {
                    if (e.data.size) this.#chunks.push(e.data);
                });
                rec.addEventListener('stop', () => this.#finish());
                this.#recorder = rec;
                rec.start(250);
                break;
            } catch {
                // Offered and refused: the next one.
                this.#recorder = null;
                this.#chunks = [];
            }
        }
        if (!this.#recorder) {
            this.#teardown();
            throw new Error(t('This system cannot record voice messages.'));
        }
        this.#started = performance.now();
        this.#meter(this.#stream);
    }

    /** Stop and hand back the note; null when it was too short to be one. */
    stop(): Promise<Recording | null> {
        return this.#end(false);
    }

    /** Stop and throw the note away. */
    cancel(): void {
        void this.#end(true);
    }

    #end(discard: boolean): Promise<Recording | null> {
        const rec = this.#recorder;
        if (!rec) return Promise.resolve(null);
        return new Promise((resolve) => {
            this.#stopped = discard ? () => resolve(null) : resolve;
            if (rec.state !== 'inactive') rec.stop();
            else this.#finish();
        });
    }

    #finish() {
        const durationMs = Math.round(performance.now() - this.#started);
        const type = this.#recorder?.mimeType || this.#chunks[0]?.type || 'audio/webm';
        const blob = new Blob(this.#chunks, { type: type.split(';')[0] });
        this.#teardown();
        const done = this.#stopped;
        this.#stopped = null;
        // Under half a second is a tap on the button, not a note.
        done?.(durationMs >= 500 && blob.size ? { blob, durationMs } : null);
    }

    #meter(stream: MediaStream) {
        const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
        if (!Ctx) return;
        try {
            this.#audio = new Ctx();
            const analyser = this.#audio.createAnalyser();
            analyser.fftSize = 512;
            this.#audio.createMediaStreamSource(stream).connect(analyser);
            const buf = new Float32Array(analyser.fftSize);
            this.#levelTimer = setInterval(() => {
                analyser.getFloatTimeDomainData(buf);
                let sum = 0;
                for (const v of buf) sum += v * v;
                this.onLevel(Math.min(1, Math.sqrt(sum / buf.length) * 4));
            }, 66);
        } catch {
            // No level ring is not a reason to refuse the recording.
        }
    }

    #teardown() {
        clearInterval(this.#levelTimer);
        void this.#audio?.close().catch(() => {});
        this.#audio = null;
        for (const t of this.#stream?.getTracks() ?? []) t.stop();
        this.#stream = null;
        this.#recorder = null;
        this.#chunks = [];
    }
}
