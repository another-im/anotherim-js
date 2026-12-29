/**
 * Recording a voice note or a video note (a "circle") in the page:
 * `VoiceRecorder.cpp`'s job, with the browser's MediaRecorder where the Qt
 * client has the backend's recorder.
 *
 * The microphone and the camera are opened the way a call opens them: the
 * devices picked for calls (`call-devices.ts`, where the page owns the media)
 * go into `getUserMedia` as an ideal, so an unplugged one falls back to the
 * default, and a refusal is worded by `mediaErrorText` as a call's is. On
 * Android the WebView's permission request is the shell's to answer: wry's
 * chrome client asks for RECORD_AUDIO (and CAMERA) at run time, and the
 * manifest declares both.
 *
 * The container is chosen at run time from what this engine records:
 *
 * - a voice note: Opus wherever the engine records it, as Conversations
 *   and Telegram send one -- Ogg Opus
 *   (Firefox), then WebM Opus (Chromium: WebView2, Android's WebView,
 *   Chrome; WebKitGTK; Safari from 18.4), rewritten as Ogg Opus once it
 *   stops (`asOggOpus`), then Opus in MP4, and MP4 AAC only where no Opus
 *   records at all (WKWebView before macOS 15.4). Conversations (Android's
 *   MediaPlayer), Dino (GStreamer) and this app play Ogg Opus -- a WKWebView
 *   that plays no Ogg gets the same packets as WebM (`<aim-voice-note>`);
 *   Monal, Siskin and AVAudioPlayer (the iOS app) play no Ogg, which is
 *   the price of Opus;
 * - a video note: MP4 H.264 + AAC, then WebM VP9/VP8 + Opus.
 *
 * A video note is square, 384 pixels a side, whatever shape the camera
 * gives: the camera's picture is cropped to its middle square on a canvas
 * and the canvas is what is recorded (where an engine cannot capture a
 * canvas, the camera's own picture is, and the round player crops it). It
 * stops at a minute, as Telegram's do.
 *
 * The camera can be switched while a video note records (`flip`, the
 * composer's Switch camera over the circle; asked in discuss@ on 2026-12-02):
 * the other side's camera, front to back and back -- by the side, not by the
 * list, since a phone may have more than one on a side (a Galaxy S25 has two
 * of each, and switching by the list took its front camera to its other
 * front one). A phone opens one camera at a time (Android refused the second
 * while the first was open), so the one in use is let go first, and one that
 * will not open gives the old one back. Where the camera says no side (a
 * computer's), the next one listed, round again (`nextCamera`, a call's). The
 * recording goes on: what is recorded is the canvas, so the new camera is
 * drawn into the same square and the microphone's track is never touched;
 * the square keeps the last picture for the moment the switch takes. Only where the
 * canvas is recorded: an engine that records the camera's own picture would
 * have to start the take again, and offers no switch.
 *
 * "Offered" is not "records": WebKitGTK says yes to Ogg Opus from
 * isTypeSupported and then throws NotSupportedError from start() (its
 * recorder writes WebM and MP4 only), and says yes to everything when
 * GStreamer lacks the transcodebin it records through. So each offered type
 * is tried in turn, in the order above, until one starts, and when none does
 * the reason is the system's, in words.
 *
 * The screen stays on from the start of a recording to its end, whatever
 * ends it -- sent, cancelled, the engine stopping, the phone's lock, the
 * composer going away (`keep-screen-on.ts`): a phone that timed its screen
 * out would lock and cut the note off (`halt`: it ends there, and waits for
 * Send or Cancel; it is never sent by itself).
 *
 * The level (0..1) is the RMS of the microphone signal, for the ring around
 * the button -- `media <RecordLevel>`'s role in the Qt client.
 */
import { t } from '../i18n/index.js';
import { holdScreenOn } from './keep-screen-on.js';
import { nextCamera } from './call-devices.js';
import { bounded, mediaErrorText, stopStream } from './media-errors.js';
import { sniffContainer, webmToOggOpus } from './ogg-opus.js';

export type NoteKind = 'voice' | 'video';

export interface Recording {
    blob: Blob;
    durationMs: number;
    /** A video note's size in pixels when it was squared here; absent otherwise. */
    width?: number;
    height?: number;
}

/** The devices to ask for; `""` for the system's default. */
export interface NoteDevices {
    capture: string;
    camera: string;
}

export const AUDIO_TYPES = [
    'audio/ogg;codecs=opus',
    'audio/webm;codecs=opus',
    'audio/mp4;codecs=opus',
    'audio/mp4;codecs=mp4a.40.2',
    'audio/mp4',
    'audio/webm',
];

export const VIDEO_TYPES = [
    'video/mp4;codecs=avc1.42E01E,mp4a.40.2',
    'video/mp4;codecs=avc1,mp4a.40.2',
    'video/mp4;codecs=avc1',
    'video/mp4',
    'video/webm;codecs=vp9,opus',
    'video/webm;codecs=vp8,opus',
    'video/webm',
];

/** A video note's side in pixels, and its longest run. */
export const VIDEO_NOTE_SIZE = 384;
export const VIDEO_NOTE_MAX_MS = 60_000;

/** Under this a press is a tap on the button, not a note. */
export const MIN_NOTE_MS = 500;

/** Where recording can happen at all: a secure context with both APIs. */
export function canRecord(): boolean {
    return (
        typeof window !== 'undefined' &&
        window.isSecureContext &&
        typeof MediaRecorder !== 'undefined' &&
        !!navigator.mediaDevices?.getUserMedia
    );
}

/** Whether a video note can be recorded: a recorder that takes some video container. */
export function canRecordVideo(): boolean {
    if (!canRecord()) return false;
    try {
        return pickVideoType() !== '';
    } catch {
        return false;
    }
}

function supported(t: string): boolean {
    return (
        typeof MediaRecorder !== 'undefined' &&
        typeof MediaRecorder.isTypeSupported === 'function' &&
        MediaRecorder.isTypeSupported(t)
    );
}

/** The video note's container: the first of `VIDEO_TYPES` this engine records. */
export function pickVideoType(isSupported: (t: string) => boolean = supported): string {
    return VIDEO_TYPES.find((t) => isSupported(t)) ?? '';
}

/** The file name extension for a recorded blob's type. */
export function noteExtension(type: string): string {
    const t = type.toLowerCase();
    if (t.startsWith('video/')) return /mp4|quicktime/.test(t) ? 'mp4' : 'webm';
    if (/ogg/.test(t)) return 'ogg';
    if (/mp4|aac|m4a/.test(t)) return 'm4a';
    return 'webm';
}

/** What `getUserMedia` is asked for: the call's devices, as ideals. */
export function noteConstraints(kind: NoteKind, devices: NoteDevices = { capture: '', camera: '' }): MediaStreamConstraints {
    const audio: MediaTrackConstraints | boolean = devices.capture ? { deviceId: devices.capture } : true;
    if (kind === 'voice') return { audio, video: false };
    const video: MediaTrackConstraints = {
        facingMode: 'user',
        width: { ideal: 640 },
        height: { ideal: 640 },
        aspectRatio: { ideal: 1 },
        ...(devices.camera ? { deviceId: devices.camera } : {}),
    };
    return { audio, video };
}

/** The middle square of a w x h picture, as `drawImage`'s source rectangle. */
export function centreSquare(w: number, h: number): { sx: number; sy: number; side: number } {
    const side = Math.max(0, Math.min(w, h));
    return { sx: Math.max(0, (w - side) / 2), sy: Math.max(0, (h - side) / 2), side };
}

/**
 * Why the recorder itself would not start, the microphone already open.
 * WebKitGTK says yes to `isTypeSupported` and then refuses to record when
 * GStreamer has no encoding pipeline for it (gst-plugins-bad's
 * `transcodebin`): that is this system's limit, not a device's.
 */
export function recorderErrorText(err: unknown, video: boolean): string {
    const name = err && typeof err === 'object' && 'name' in err ? String((err as { name: unknown }).name) : '';
    if (name === 'NotSupportedError') {
        return video ? t('This system cannot record video messages.') : t('This system cannot record voice messages.');
    }
    return mediaErrorText(err, video);
}

/**
 * A recorded voice note as it is sent: WebM Opus rewritten as Ogg Opus
 * (`ogg-opus.ts`), and the type the bytes show rather than the one the
 * recorder named, which an engine may get wrong. Anything that cannot be
 * read or rewritten goes as it came.
 */
export async function asOggOpus(blob: Blob): Promise<Blob> {
    let bytes: Uint8Array<ArrayBuffer>;
    try {
        bytes = new Uint8Array(await blob.arrayBuffer());
    } catch {
        return blob;
    }
    const container = sniffContainer(bytes);
    if (container === 'webm') {
        let ogg: Uint8Array<ArrayBuffer> | null = null;
        try {
            ogg = webmToOggOpus(bytes);
        } catch {
            ogg = null;
        }
        if (ogg) return new Blob([ogg], { type: 'audio/ogg' });
    }
    const sniffed = container === 'ogg' ? 'audio/ogg' : container === 'webm' ? 'audio/webm' : container === 'mp4' ? 'audio/mp4' : '';
    return sniffed && sniffed !== blob.type ? new Blob([bytes], { type: sniffed }) : blob;
}

/** Every voice note type the engine offers, in the order they are tried. */
export function offeredTypes(isSupported: (t: string) => boolean = supported): string[] {
    return AUDIO_TYPES.filter((t) => isSupported(t));
}

/** Every video note type the engine offers, in the order they are tried. */
export function offeredVideoTypes(isSupported: (t: string) => boolean = supported): string[] {
    return VIDEO_TYPES.filter((t) => isSupported(t));
}

export interface RecorderOptions {
    kind?: NoteKind;
    devices?: NoteDevices;
    /** Stop by itself after this long; 0 for no limit. A video note's default is a minute. */
    maxMs?: number;
}

export class VoiceRecorder {
    readonly kind: NoteKind;
    readonly maxMs: number;
    #devices: NoteDevices;
    #recorder: MediaRecorder | null = null;
    #stream: MediaStream | null = null;
    #recorded: MediaStream | null = null;
    #chunks: Blob[] = [];
    #started = 0;
    #audio: AudioContext | null = null;
    #levelTimer: ReturnType<typeof setInterval> | undefined;
    #drawTimer: ReturnType<typeof setInterval> | undefined;
    #limitTimer: ReturnType<typeof setTimeout> | undefined;
    #camera: HTMLVideoElement | null = null;
    #square = false;
    #stopped: ((r: Recording | null) => void) | null = null;
    #screen: (() => void) | null = null;
    /** The cameras the system lists, read once recording; one or none offers no switch. */
    #cameras: Array<{ id: string }> = [];
    #flipping = false;

    /** Level updates while recording, 0..1, about fifteen a second. */
    onLevel: (level: number) => void = () => {};

    /** The camera list was read, or the camera was switched: what `canFlip`, `preview` and `mirrored` say changed. */
    onCamera: () => void = () => {};

    /** The limit was reached; the owner decides what becomes of the note (the composer sends it). */
    onLimit: () => void = () => {};

    /** The engine ended the recording by itself (the microphone went away): `stop` still hands back what there is. */
    onEnded: () => void = () => {};

    /** That note, until `stop` or `cancel` asks. */
    #kept: Promise<Recording | null> | null = null;

    constructor(opts: RecorderOptions = {}) {
        this.kind = opts.kind ?? 'voice';
        this.maxMs = opts.maxMs ?? (this.kind === 'video' ? VIDEO_NOTE_MAX_MS : 0);
        this.#devices = opts.devices ?? { capture: '', camera: '' };
    }

    get recording(): boolean {
        return this.#recorder !== null;
    }

    /** The camera's picture while a video note records, for the round preview. */
    get preview(): MediaStream | null {
        return this.kind === 'video' ? this.#stream : null;
    }

    /** Whether the camera can be switched now: a video note recording on the canvas, with more than one camera. */
    get canFlip(): boolean {
        return this.kind === 'video' && !!this.#recorder && this.#square && this.#cameras.length > 1;
    }

    /**
     * Whether the preview is shown mirrored: a front camera shows itself so,
     * a back one does not (its track says `environment`). The note itself is
     * never mirrored.
     */
    get mirrored(): boolean {
        const cam = this.#stream?.getVideoTracks?.()[0];
        return cam?.getSettings?.().facingMode !== 'environment';
    }

    /**
     * Switch to the other side's camera (where the camera says no side, the
     * next one listed), the recording going on. Resolves whether it switched;
     * a camera that will not open gives the one that was in use back.
     */
    async flip(): Promise<boolean> {
        const md = typeof navigator !== 'undefined' ? navigator.mediaDevices : undefined;
        const stream = this.#stream;
        const cam = this.#camera;
        if (!this.canFlip || this.#flipping || !md?.getUserMedia || !stream || !cam) return false;
        const old = stream.getVideoTracks()[0];
        const was = old?.getSettings?.() ?? {};
        const side = otherSide(was.facingMode);
        const next = side ? '' : nextCamera(this.#cameras, was.deviceId ?? '');
        if (!side && !next) return false;
        const want: MediaTrackConstraints = side ? { facingMode: { exact: side } } : { deviceId: { exact: next } };
        const open = (v: MediaTrackConstraints) =>
            bounded(md.getUserMedia({ audio: false, video: { ...v, width: { ideal: 640 }, height: { ideal: 640 }, aspectRatio: { ideal: 1 } } }), stopStream);
        this.#flipping = true;
        // One camera at a time: the one in use goes first (the square keeps
        // its last picture meanwhile).
        old?.stop();
        let fresh: MediaStream | null = null;
        let switched = false;
        try {
            fresh = await open(want);
            switched = true;
        } catch {
            // The other will not open: the one that was, so the note goes on seeing.
            if (this.#stream === stream && this.#recorder) {
                fresh = await open(was.deviceId ? { deviceId: { exact: was.deviceId } } : {}).catch(() => null);
            }
        } finally {
            this.#flipping = false;
        }
        const track = fresh?.getVideoTracks()[0];
        // Stopped meanwhile, or the same recorder no more: the camera goes again.
        if (!fresh || !track || this.#stream !== stream || !this.#recorder) {
            if (fresh) stopStream(fresh);
            return false;
        }
        // Only the camera changes: the microphone's track, which the recorder
        // holds, stays as it is.
        this.#stream = new MediaStream([track, ...stream.getAudioTracks()]);
        try {
            cam.srcObject = this.#stream;
            void cam.play()?.catch(() => undefined);
        } catch {
            // The square keeps its last picture.
        }
        this.onCamera();
        return switched;
    }

    /** Ask for the microphone (and the camera) and start; rejects with a readable reason. */
    async start(): Promise<void> {
        if (this.#recorder) return;
        const video = this.kind === 'video';
        try {
            const md = typeof navigator !== 'undefined' ? navigator.mediaDevices : undefined;
            if (!md?.getUserMedia) throw Object.assign(new Error('no mediaDevices'), { name: 'NoMediaDevices' });
            // Bounded as a call's is: a device that never opens says so and a late one is let go.
            this.#stream = await bounded(md.getUserMedia(noteConstraints(this.kind, this.#devices)), stopStream);
        } catch (err) {
            throw new Error(mediaErrorText(err, video));
        }
        this.#recorded = video ? this.#squared(this.#stream) : this.#stream;
        const offered = video ? offeredVideoTypes() : offeredTypes();
        // None offered at all: the engine's own default, as it chooses.
        const tries: Array<string | undefined> = offered.length ? offered : [undefined];
        this.#chunks = [];
        let refused: unknown = null;
        for (const type of tries) {
            const opts: MediaRecorderOptions = { ...(type ? { mimeType: type } : {}), audioBitsPerSecond: video ? 64_000 : 48_000 };
            // 500 kbit/s of 384x384 and 64 of sound: a full minute is about 4 MB,
            // under the 5 MiB autofetch cap, so a circle plays where it is seen.
            if (video) opts.videoBitsPerSecond = 500_000;
            try {
                const rec = new MediaRecorder(this.#recorded, opts);
                rec.addEventListener('dataavailable', (e) => {
                    if (e.data.size) this.#chunks.push(e.data);
                });
                rec.addEventListener('stop', () => this.#finish());
                this.#recorder = rec;
                rec.start(250);
                break;
            } catch (err) {
                // Offered and refused: the next one.
                refused = err;
                this.#recorder = null;
                this.#chunks = [];
            }
        }
        if (!this.#recorder) {
            this.#teardown();
            throw new Error(recorderErrorText(refused, video));
        }
        this.#started = performance.now();
        this.#screen = holdScreenOn();
        this.#meter(this.#stream);
        if (this.maxMs > 0) this.#limitTimer = setTimeout(() => this.onLimit(), this.maxMs);
        if (video && this.#square) void this.#listCameras();
    }

    /** The cameras, listed once the camera is open (before, an engine may hide their ids). */
    async #listCameras(): Promise<void> {
        const recorder = this.#recorder;
        let ids: string[] = [];
        try {
            const all = (await navigator.mediaDevices?.enumerateDevices?.()) ?? [];
            ids = all.filter((d) => d.kind === 'videoinput' && !!d.deviceId).map((d) => d.deviceId);
        } catch {
            return;
        }
        if (this.#recorder !== recorder || !recorder) return;
        this.#cameras = [...new Set(ids)].map((id) => ({ id }));
        if (this.#cameras.length > 1) this.onCamera();
    }

    /** Stop and hand back the note; null when it was too short to be one. */
    stop(): Promise<Recording | null> {
        return this.#end(false);
    }

    /**
     * The phone locked: the recording ends here, the microphone and the
     * camera let go at once, and the note so far waits for `stop` or
     * `cancel` as one the engine ended (`onEnded`). Its limit sends nothing
     * any more. False where nothing records yet (a device still opening).
     */
    halt(): boolean {
        const rec = this.#recorder;
        if (!rec) return this.#kept !== null;
        clearTimeout(this.#limitTimer);
        this.#limitTimer = undefined;
        if (rec.state !== 'inactive') rec.stop();
        this.#letGo();
        return true;
    }

    /** Stop and throw the note away. */
    cancel(): void {
        void this.#end(true);
    }

    #end(discard: boolean): Promise<Recording | null> {
        const rec = this.#recorder;
        if (!rec) {
            const kept = this.#kept;
            this.#kept = null;
            return discard || !kept ? Promise.resolve(null) : kept;
        }
        return new Promise((resolve) => {
            this.#stopped = discard ? () => resolve(null) : resolve;
            if (rec.state !== 'inactive') rec.stop();
            else this.#finish();
        });
    }

    #finish() {
        const elapsed = Math.round(performance.now() - this.#started);
        const durationMs = this.maxMs > 0 ? Math.min(elapsed, this.maxMs) : elapsed;
        const video = this.kind === 'video';
        const type = this.#recorder?.mimeType || this.#chunks[0]?.type || (video ? 'video/webm' : 'audio/webm');
        const blob = new Blob(this.#chunks, { type: type.split(';')[0] });
        const square = this.#square;
        this.#teardown();
        const asked = this.#stopped;
        this.#stopped = null;
        const note = (async (): Promise<Recording | null> => {
            if (!(durationMs >= MIN_NOTE_MS && blob.size)) return null;
            if (video) return square ? { blob, durationMs, width: VIDEO_NOTE_SIZE, height: VIDEO_NOTE_SIZE } : { blob, durationMs };
            return { blob: await asOggOpus(blob), durationMs };
        })();
        if (asked) {
            void note.then(asked);
            return;
        }
        this.#kept = note;
        this.onEnded();
    }

    /**
     * The camera's picture cropped to its middle square on a canvas, with
     * the microphone's track beside it; the camera's own stream where the
     * engine cannot capture a canvas.
     */
    #squared(stream: MediaStream): MediaStream {
        if (typeof document === 'undefined' || typeof MediaStream === 'undefined') return stream;
        const canvas = document.createElement('canvas');
        if (typeof (canvas as { captureStream?: unknown }).captureStream !== 'function') return stream;
        let ctx: CanvasRenderingContext2D | null = null;
        try {
            ctx = canvas.getContext('2d');
        } catch {
            return stream;
        }
        if (!ctx) return stream;
        canvas.width = VIDEO_NOTE_SIZE;
        canvas.height = VIDEO_NOTE_SIZE;
        const cam = document.createElement('video');
        cam.muted = true;
        cam.playsInline = true;
        try {
            cam.srcObject = stream;
        } catch {
            return stream;
        }
        void cam.play()?.catch(() => undefined);
        this.#camera = cam;
        const draw = ctx;
        this.#drawTimer = setInterval(() => {
            // Mid-switch the camera is let go: the square keeps its last picture.
            if (this.#flipping) return;
            const w = cam.videoWidth;
            const h = cam.videoHeight;
            if (!w || !h) return;
            const { sx, sy, side } = centreSquare(w, h);
            draw.drawImage(cam, sx, sy, side, side, 0, 0, VIDEO_NOTE_SIZE, VIDEO_NOTE_SIZE);
        }, 1000 / 30);
        const drawn = canvas.captureStream(30);
        this.#square = true;
        return new MediaStream([...drawn.getVideoTracks(), ...stream.getAudioTracks()]);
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

    /** Every track of the microphone, the camera and the canvas stopped. */
    #letGo() {
        for (const t of new Set([this.#recorded, this.#stream].flatMap((s) => s?.getTracks?.() ?? []))) t.stop();
    }

    #teardown() {
        this.#screen?.();
        this.#screen = null;
        clearInterval(this.#levelTimer);
        clearInterval(this.#drawTimer);
        clearTimeout(this.#limitTimer);
        void this.#audio?.close().catch(() => {});
        this.#audio = null;
        if (this.#camera) {
            this.#camera.pause?.();
            try {
                this.#camera.srcObject = null;
            } catch {
                // Dropped with the element.
            }
            this.#camera = null;
        }
        this.#letGo();
        this.#stream = null;
        this.#recorded = null;
        this.#recorder = null;
        this.#chunks = [];
        this.#square = false;
        this.#cameras = [];
    }
}

/** The side facing the other way: a front camera's is the back, a back one's the front; '' where the camera says no side. */
export function otherSide(facing: string | undefined): '' | 'user' | 'environment' {
    return facing === 'user' ? 'environment' : facing === 'environment' ? 'user' : '';
}
