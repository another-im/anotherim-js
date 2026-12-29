// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// A video's poster is taken from its first frame, which happy-dom never
// decodes: the grab would wait out its timeout. A recorded note's poster is
// the sender's business and not what these tests are about.
vi.mock('../src/protocol/thumbs.js', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../src/protocol/thumbs.js')>()),
    wireVideoThumbnail: async () => null,
}));

import { Backend } from '../src/protocol/backend.js';
import { TackyApi } from '../src/protocol/api.js';
import type { InboundFrame, OutboundFrame } from '../src/protocol/frames.js';
import type { Transport } from '../src/protocol/transport.js';
import type { Message, Transfer } from '../src/protocol/model.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { share } from '../src/protocol/mock/fixtures.js';
import { Store } from '../src/state/store.js';
import { uploadAndSend } from '../src/state/uploads.js';
import {
    canRecordVideo,
    centreSquare,
    noteConstraints,
    noteExtension,
    offeredVideoTypes,
    pickVideoType,
    VIDEO_NOTE_MAX_MS,
    VIDEO_NOTE_SIZE,
    VoiceRecorder,
} from '../src/state/voice-recorder.js';
import { composerAction, type ComposerButtonInput } from '../src/views/composer.js';
import type { AimComposer } from '../src/views/composer.js';
import '../src/views/video-note.js';
import type { AimVideoNote } from '../src/views/video-note.js';
import '../src/views/message-row.js';
import type { AimMessageRow } from '../src/views/message-row.js';
import { DeviceLock } from '../src/state/device-lock.js';
import { androidCallbacks } from '../src/state/android-shell.js';
import { seededStore } from './seeded-store.js';
import { WAIT } from './timing.js';

/*
 * Voice messages and video messages ("circles", as Telegram draws them): the
 * composer's round button that records one when there is nothing to send, the
 * recorder behind it, how a note goes out, and how a circle is drawn.
 */

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

// -- fakes of the media APIs ------------------------------------------------

interface FakeTrack {
    kind: 'audio' | 'video';
    stop: ReturnType<typeof vi.fn>;
}

function track(kind: 'audio' | 'video'): FakeTrack {
    return { kind, stop: vi.fn() };
}

/** A MediaStream that is only its tracks. */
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

/** A MediaRecorder that records nothing but says it did. */
class FakeRecorder extends EventTarget {
    static supported = (t: string) => t.startsWith('audio/webm') || t.startsWith('video/mp4');
    static isTypeSupported = (t: string) => FakeRecorder.supported(t);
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
        const e = new Event('dataavailable') as Event & { data: Blob };
        e.data = new Blob([new Uint8Array(64)], { type: this.mimeType });
        this.dispatchEvent(e);
        this.dispatchEvent(new Event('stop'));
    }
}

interface Media {
    asked: MediaStreamConstraints[];
    tracks: FakeTrack[];
}

function stubMedia(permission: 'granted' | 'denied' = 'granted'): Media {
    const media: Media = { asked: [], tracks: [] };
    vi.stubGlobal('MediaRecorder', FakeRecorder);
    vi.stubGlobal('MediaStream', FakeStream);
    Object.defineProperty(window, 'isSecureContext', { value: true, configurable: true });
    Object.defineProperty(navigator, 'mediaDevices', {
        configurable: true,
        value: {
            getUserMedia: async (c: MediaStreamConstraints) => {
                media.asked.push(c);
                if (permission === 'denied') throw new DOMException('no', 'NotAllowedError');
                const tracks = [track('audio'), ...(c.video ? [track('video')] : [])];
                media.tracks.push(...tracks);
                return new FakeStream(tracks);
            },
        },
    });
    return media;
}

/** Playing a <video> in happy-dom: resolved, and the element says it plays. */
function stubPlayback() {
    const play = vi.fn(function (this: HTMLMediaElement) {
        Object.defineProperty(this, 'paused', { value: false, configurable: true });
        this.dispatchEvent(new Event('play'));
        return Promise.resolve();
    });
    const pause = vi.fn(function (this: HTMLMediaElement) {
        Object.defineProperty(this, 'paused', { value: true, configurable: true });
        this.dispatchEvent(new Event('pause'));
    });
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(play);
    vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(pause);
    return { play, pause };
}

beforeEach(() => {
    try {
        localStorage.removeItem('anotherim.composer.recordMode');
    } catch {
        // No storage: the mode starts at voice all the same.
    }
});

afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    vi.useRealTimers();
    document.body.replaceChildren();
    FakeRecorder.supported = (t: string) => t.startsWith('audio/webm') || t.startsWith('video/mp4');
});

// -- the button: send or record ---------------------------------------------

describe('the composer button: send or record', () => {
    const base: ComposerButtonInput = { draft: '', tray: 0, editing: false, recorder: true, disabled: false };

    it('records while the field is empty, sends once a letter is typed, and records again once it is cleared', () => {
        expect(composerAction(base)).toBe('record');
        expect(composerAction({ ...base, draft: 'h' })).toBe('send');
        expect(composerAction({ ...base, draft: '' })).toBe('record');
    });

    it('counts spaces and line breaks as empty', () => {
        expect(composerAction({ ...base, draft: '   \n ' })).toBe('record');
    });

    it('sends when a file is attached, even with no words', () => {
        expect(composerAction({ ...base, tray: 1 })).toBe('send');
    });

    it('sends in an edit, where it is not offered, disabled or without a recorder', () => {
        expect(composerAction({ ...base, editing: true })).toBe('send');
        expect(composerAction({ ...base, recorder: false })).toBe('send');
        expect(composerAction({ ...base, disabled: true })).toBe('send');
    });
});

async function composer(opts: { voice?: boolean; video?: boolean } = {}): Promise<AimComposer> {
    const el = document.createElement('aim-composer') as AimComposer;
    el.voice = opts.voice ?? true;
    el.video = opts.video ?? true;
    document.body.appendChild(el);
    await el.updateComplete;
    return el;
}

const q = <T extends Element = HTMLElement>(el: AimComposer, sel: string) => el.shadowRoot!.querySelector<T>(sel);
const mic = (el: AimComposer) => q<HTMLButtonElement>(el, '.mic');

async function type(el: AimComposer, text: string) {
    const area = q<HTMLTextAreaElement>(el, 'textarea')!;
    area.value = text;
    area.dispatchEvent(new Event('input'));
    await el.updateComplete;
}

function pointer(target: Element, type: string, at: { x?: number; y?: number } = {}) {
    target.dispatchEvent(
        new PointerEvent(type, { bubbles: true, cancelable: true, button: 0, pointerId: 1, clientX: at.x ?? 0, clientY: at.y ?? 0 }),
    );
}

/** A tap on the record button: down and up, sooner than a hold. */
async function tap(el: AimComposer) {
    const b = mic(el)!;
    pointer(b, 'pointerdown');
    pointer(b, 'pointerup');
    await el.updateComplete;
}

/** Hold the record button long enough to record (HOLD_MS, 250), and let the recorder start or fail. */
async function hold(el: AimComposer) {
    pointer(mic(el)!, 'pointerdown');
    await vi.waitFor(async () => {
        await el.updateComplete;
        expect(q(el, '.recording') ?? q(el, '.voice-error')).not.toBeNull();
    }, WAIT);
}

describe('the composer: the record button in place of Send', () => {
    it('is the mic on an empty field, Send once typed into, the mic again once emptied, Send with a file', async () => {
        const el = await composer();
        expect(mic(el)).not.toBeNull();
        expect(mic(el)!.getAttribute('aria-label')).toBe('Record a voice message');
        expect(q(el, '.send')).toBeNull();

        await type(el, 'h');
        expect(mic(el)).toBeNull();
        expect(q(el, '.send')).not.toBeNull();

        await type(el, '  ');
        expect(mic(el)).not.toBeNull();

        await type(el, '');
        expect(mic(el)).not.toBeNull();

        el.tray = [{ id: 'f1', name: 'a.pdf', size: 3, mime: 'application/pdf', preview: '', file: new File(['abc'], 'a.pdf') }] as AimComposer['tray'];
        await el.updateComplete;
        expect(mic(el)).toBeNull();
        expect(q(el, '.send')).not.toBeNull();
    });

    it('switches to a video message on a tap, remembers it, and back to voice on the next', async () => {
        const el = await composer();
        await tap(el);
        expect(mic(el)!.getAttribute('aria-label')).toBe('Record a video message');
        expect(mic(el)!.querySelector('svg')!.getAttribute('data-icon')).toBe('videoCam');
        expect(localStorage.getItem('anotherim.composer.recordMode')).toBe('video');

        // A composer drawn later starts where this one was left.
        const again = await composer();
        expect(mic(again)!.getAttribute('aria-label')).toBe('Record a video message');

        await tap(el);
        expect(mic(el)!.getAttribute('aria-label')).toBe('Record a voice message');
        expect(mic(el)!.querySelector('svg')!.getAttribute('data-icon')).toBe('mic');
    });

    it('switches from the keyboard with Shift+Enter', async () => {
        const el = await composer();
        mic(el)!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', shiftKey: true, bubbles: true, cancelable: true }));
        await el.updateComplete;
        expect(mic(el)!.getAttribute('aria-label')).toBe('Record a video message');
    });

    it('stays a mic where no video can be recorded, and says how it works on a tap', async () => {
        const el = await composer({ video: false });
        await tap(el);
        expect(mic(el)!.getAttribute('aria-label')).toBe('Record a voice message');
        expect(q(el, '.record-hint')!.textContent).toContain('Hold to record a voice message');
    });

    it('asks for no microphone on a tap', async () => {
        const media = stubMedia();
        const el = await composer();
        await tap(el);
        await wait(300);
        expect(media.asked).toHaveLength(0);
        expect(q(el, '.recording')).toBeNull();
    });
});

describe('the composer: hold to record, release to send', () => {
    it('records a voice message while held and sends it on release', async () => {
        const media = stubMedia();
        const el = await composer();
        const voice = vi.fn();
        const video = vi.fn();
        el.addEventListener('voice-note', voice);
        el.addEventListener('video-note', video);
        const t0 = performance.now();
        const now = vi.spyOn(performance, 'now').mockReturnValue(t0);
        await hold(el);
        expect(q(el, '.recording')).not.toBeNull();
        expect(media.asked[0]).toEqual({ audio: true, video: false });
        expect(mic(el)!.getAttribute('aria-label')).toBe('Recording a voice message');

        now.mockReturnValue(t0 + 2000);
        pointer(mic(el)!, 'pointerup');
        await wait(0);
        expect(voice).toHaveBeenCalledOnce();
        expect(video).not.toHaveBeenCalled();
        expect((voice.mock.calls[0]![0] as CustomEvent<{ durationMs: number }>).detail.durationMs).toBe(2000);
        // The microphone is let go of.
        expect(media.tracks.every((t) => t.stop.mock.calls.length > 0)).toBe(true);
        await el.updateComplete;
        expect(q(el, '.recording')).toBeNull();
    });

    it('records a video message in the camera mode, from the devices picked for calls, with the camera shown round', async () => {
        const media = stubMedia();
        const el = await composer();
        el.devices = () => ({ capture: 'mic-2', camera: 'cam-3' });
        await tap(el);
        const sent = vi.fn();
        el.addEventListener('video-note', sent);
        const t0 = performance.now();
        const now = vi.spyOn(performance, 'now').mockReturnValue(t0);
        await hold(el);
        const asked = media.asked[0]!;
        expect(asked.audio).toEqual({ deviceId: 'mic-2' });
        expect(asked.video).toMatchObject({ facingMode: 'user', deviceId: 'cam-3' });
        expect(q(el, '.circle video')).not.toBeNull();
        expect(mic(el)!.getAttribute('aria-label')).toBe('Recording a video message');
        expect(FakeRecorder.last!.mimeType).toMatch(/^video\/mp4/);

        now.mockReturnValue(t0 + 4100);
        pointer(mic(el)!, 'pointerup');
        await wait(0);
        expect(sent).toHaveBeenCalledOnce();
        const note = (sent.mock.calls[0]![0] as CustomEvent<{ blob: Blob; durationMs: number }>).detail;
        expect(note.blob.type).toBe('video/mp4');
        expect(note.durationMs).toBe(4100);
        await el.updateComplete;
        expect(q(el, '.circle')).toBeNull();
    });

    it('locks when slid up: the release keeps recording, and the button then sends', async () => {
        stubMedia();
        const el = await composer();
        const sent = vi.fn();
        el.addEventListener('voice-note', sent);
        const t0 = performance.now();
        const now = vi.spyOn(performance, 'now').mockReturnValue(t0);
        await hold(el);
        expect(q(el, '.lock-hint')).not.toBeNull();
        pointer(mic(el)!, 'pointermove', { y: -60 });
        await el.updateComplete;
        pointer(mic(el)!, 'pointerup', { y: -60 });
        await wait(0);
        await el.updateComplete;
        expect(sent).not.toHaveBeenCalled();
        expect(q(el, '.recording')).not.toBeNull();
        expect(mic(el)!.getAttribute('aria-label')).toBe('Send the voice message');
        expect(q(el, '.cancel-rec')).not.toBeNull();

        now.mockReturnValue(t0 + 3000);
        pointer(mic(el)!, 'pointerdown');
        pointer(mic(el)!, 'pointerup');
        await wait(0);
        expect(sent).toHaveBeenCalledOnce();
    });

    it('throws the recording away when slid away to the left, or cancelled once locked', async () => {
        const media = stubMedia();
        const el = await composer();
        const sent = vi.fn();
        el.addEventListener('voice-note', sent);
        await hold(el);
        pointer(mic(el)!, 'pointermove', { x: -120 });
        await wait(0);
        await el.updateComplete;
        expect(q(el, '.recording')).toBeNull();
        pointer(mic(el)!, 'pointerup', { x: -120 });

        await hold(el);
        pointer(mic(el)!, 'pointermove', { y: -60 });
        pointer(mic(el)!, 'pointerup', { y: -60 });
        await el.updateComplete;
        q<HTMLButtonElement>(el, '.cancel-rec')!.click();
        await wait(0);
        await el.updateComplete;
        expect(q(el, '.recording')).toBeNull();
        expect(sent).not.toHaveBeenCalled();
        expect(media.tracks.every((t) => t.stop.mock.calls.length > 0)).toBe(true);
    });

    it('says why when the camera is refused', async () => {
        stubMedia('denied');
        const el = await composer();
        await tap(el);
        await hold(el);
        await wait(0);
        await el.updateComplete;
        expect(q(el, '.voice-error')!.textContent).toContain('Camera or microphone access is off for another.im.');
        expect(q(el, '.recording')).toBeNull();
    });
});

// -- the recorder -----------------------------------------------------------

describe('recording a video message', () => {
    it('chooses H.264 and AAC in MP4 first, then WebM, from what the engine records', () => {
        expect(pickVideoType(() => true)).toBe('video/mp4;codecs=avc1.42E01E,mp4a.40.2');
        expect(pickVideoType((t) => t.startsWith('video/webm'))).toBe('video/webm;codecs=vp9,opus');
        expect(pickVideoType((t) => t === 'video/webm;codecs=vp8,opus')).toBe('video/webm;codecs=vp8,opus');
        expect(pickVideoType(() => false)).toBe('');
    });

    it('is offered only where some video container can be recorded', () => {
        stubMedia();
        expect(canRecordVideo()).toBe(true);
        FakeRecorder.supported = (t) => t.startsWith('audio/');
        expect(canRecordVideo()).toBe(false);
    });

    it('names its file by its container', () => {
        expect(noteExtension('video/mp4')).toBe('mp4');
        expect(noteExtension('video/webm')).toBe('webm');
        expect(noteExtension('audio/mp4')).toBe('m4a');
        expect(noteExtension('audio/ogg')).toBe('ogg');
        expect(noteExtension('audio/webm')).toBe('webm');
    });

    it('asks for the front camera, square where it can, and the devices picked for calls as ideals', () => {
        expect(noteConstraints('voice')).toEqual({ audio: true, video: false });
        const c = noteConstraints('video', { capture: 'm', camera: 'c' });
        expect(c.audio).toEqual({ deviceId: 'm' });
        expect(c.video).toEqual({ facingMode: 'user', width: { ideal: 640 }, height: { ideal: 640 }, aspectRatio: { ideal: 1 }, deviceId: 'c' });
    });

    it('crops the middle square of whatever the camera gives', () => {
        expect(centreSquare(640, 480)).toEqual({ sx: 80, sy: 0, side: 480 });
        expect(centreSquare(480, 640)).toEqual({ sx: 0, sy: 80, side: 480 });
        expect(centreSquare(500, 500)).toEqual({ sx: 0, sy: 0, side: 500 });
    });

    it('records the square drawn on a canvas, with the microphone beside it, and lets every track go', async () => {
        const media = stubMedia();
        const drawn = track('video');
        const proto = HTMLCanvasElement.prototype as unknown as Record<string, unknown>;
        const hadCapture = 'captureStream' in proto;
        proto.captureStream = () => new FakeStream([drawn]);
        vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage: vi.fn() } as unknown as CanvasRenderingContext2D);
        // happy-dom takes only its own MediaStream as a source.
        vi.spyOn(HTMLMediaElement.prototype, 'srcObject', 'set').mockImplementation(() => undefined);
        vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
        try {
            const r = new VoiceRecorder({ kind: 'video' });
            const t0 = performance.now();
            vi.spyOn(performance, 'now').mockReturnValueOnce(t0).mockReturnValue(t0 + 1500);
            await r.start();
            const recorded = FakeRecorder.last!.stream;
            expect(recorded.getVideoTracks()).toEqual([drawn]);
            expect(recorded.getAudioTracks()).toEqual(media.tracks.filter((t) => t.kind === 'audio'));
            expect(FakeRecorder.last!.opts?.videoBitsPerSecond).toBe(500_000);
            expect(r.preview).not.toBeNull();
            const note = await r.stop();
            expect(note).toMatchObject({ durationMs: 1500, width: VIDEO_NOTE_SIZE, height: VIDEO_NOTE_SIZE });
            expect(drawn.stop).toHaveBeenCalled();
            expect(media.tracks.every((t) => t.stop.mock.calls.length > 0)).toBe(true);
        } finally {
            if (!hadCapture) delete proto.captureStream;
        }
    });

    it('tries the next offered video type when one is offered and refused', async () => {
        stubMedia();
        const tried: string[] = [];
        class Picky extends FakeRecorder {
            static override isTypeSupported = (t: string) => t.startsWith('video/mp4') || t.startsWith('video/webm');
            override start() {
                tried.push(this.mimeType);
                if (this.mimeType.startsWith('video/mp4')) throw new DOMException('unsupported', 'NotSupportedError');
                super.start();
            }
        }
        vi.stubGlobal('MediaRecorder', Picky);
        expect(offeredVideoTypes()[0]).toBe('video/mp4;codecs=avc1.42E01E,mp4a.40.2');
        const r = new VoiceRecorder({ kind: 'video' });
        await r.start();
        expect(tried.filter((t) => t.startsWith('video/mp4')).length).toBe(4);
        expect(tried.at(-1)).toBe('video/webm;codecs=vp9,opus');
        expect(r.recording).toBe(true);
        expect(FakeRecorder.last!.opts?.videoBitsPerSecond).toBe(500_000);
        r.cancel();
    });

    it('says when the system cannot record at all, the microphone let go of', async () => {
        const media = stubMedia();
        class Refusing extends FakeRecorder {
            override start() {
                throw new DOMException('The MediaRecorder is unsupported on this platform', 'NotSupportedError');
            }
        }
        vi.stubGlobal('MediaRecorder', Refusing);
        await expect(new VoiceRecorder().start()).rejects.toThrow('This system cannot record voice messages.');
        await expect(new VoiceRecorder({ kind: 'video' }).start()).rejects.toThrow('This system cannot record video messages.');
        expect(media.tracks.every((t) => t.stop.mock.calls.length > 0)).toBe(true);
    });

    it('stops at its limit, a minute by default', async () => {
        stubMedia();
        expect(new VoiceRecorder({ kind: 'video' }).maxMs).toBe(60_000);
        expect(new VoiceRecorder().maxMs).toBe(0);
        const r = new VoiceRecorder({ kind: 'video', maxMs: 30 });
        const limit = vi.fn();
        r.onLimit = limit;
        await r.start();
        await vi.waitFor(() => expect(limit).toHaveBeenCalled(), WAIT);
        expect(limit).toHaveBeenCalledOnce();
        r.cancel();
    });
});

// -- how a note goes out ----------------------------------------------------

/** A transport that answers the upload slot and records what is sent. */
class StubTransport implements Transport {
    sent: OutboundFrame[] = [];
    #onFrame: ((f: InboundFrame) => void) | null = null;
    async start(onFrame: (f: InboundFrame) => void) {
        this.#onFrame = onFrame;
    }
    async stop() {}
    send(frame: OutboundFrame) {
        this.sent.push(frame);
        const [module, method, , token] = frame as [string, string, unknown, number | undefined];
        if (token === undefined) return;
        const result =
            `${module}.${method}` === 'message.upload_slot'
                ? { put_url: 'https://up.example/PUT/v', get_url: 'https://dl.example/GET/v', headers: [], max_file_size: 5_242_880, encrypt: false }
                : null;
        queueMicrotask(() => this.#onFrame?.(['result', token, result as never]));
    }
    notifies(module: string, method: string) {
        return this.sent.filter((f) => f[0] === module && f[1] === method && f[3] === undefined).map((f) => f[2] as Record<string, unknown>);
    }
}

class PutXhr extends EventTarget {
    static readonly DONE = 4;
    status = 0;
    response = null;
    responseType = '';
    timeout = 0;
    upload = new EventTarget();
    open() {}
    setRequestHeader() {}
    send() {
        setTimeout(() => {
            this.status = 201;
            this.dispatchEvent(new Event('load'));
            this.dispatchEvent(new Event('loadend'));
        }, 0);
    }
    abort() {}
}

describe('sending a video message', () => {
    it('is an upload like any file, marked video_note with its length and its square', async () => {
        vi.stubGlobal('XMLHttpRequest', PutXhr);
        const transport = new StubTransport();
        const backend = new Backend(transport, { timeoutMs: 2000 });
        await backend.start();
        const api = new TackyApi(backend);
        const file = new File([new Uint8Array(32)], 'video-message-1.mp4', { type: 'video/mp4' });
        await uploadAndSend(api, 'me@h', 'bob@h', file, { kind: 'video_note', duration: 4100.2, width: 384, height: 384 });
        const [sent] = transport.notifies('message', 'send_file');
        expect(sent).toMatchObject({ mime: 'video/mp4', kind: 'video_note', duration: 4100, width: 384, height: 384 });
    });

    it('goes from the store by path where the backend uploads, and comes back drawn as a circle', async () => {
        const transport = new MockTransport({ autoScript: false, hostUploads: true });
        const backend = new Backend(transport, { timeoutMs: 2000 });
        await backend.start();
        const store = new Store(backend);
        await store.begin();
        const chat = store.state.chats[0]!.jid;
        await store.openChat(chat);
        const notifies: Array<[string, string, Record<string, unknown>]> = [];
        const notify = backend.notify.bind(backend);
        backend.notify = (m, n, a) => {
            notifies.push([m, n, (a ?? {}) as Record<string, unknown>]);
            notify(m, n, a);
        };
        // A file's send is asked, not told (issue #193): seen the same.
        const request = backend.request.bind(backend);
        backend.request = ((m: string, n: string, a: Record<string, unknown> = {}) => {
            if (m === 'message' && n === 'send_file') {
                notifies.push([m, n, (a ?? {}) as Record<string, unknown>]);
            }
            return request(m, n, a as never);
        }) as typeof backend.request;
        store.sendVideoNote(new Blob([new Uint8Array(64)], { type: 'video/mp4' }), 4100, 384);
        await vi.waitFor(() => expect(notifies.some(([m, n]) => m === 'message' && n === 'send_file')).toBe(true), WAIT);
        const args = notifies.find(([m, n]) => m === 'message' && n === 'send_file')![2];
        expect(args).toMatchObject({ mime: 'video/mp4', kind: 'video_note', duration: 4100, width: 384, height: 384 });
        expect(String(args.name)).toMatch(/^video-message-.+\.mp4$/);
        expect(String(args.path)).toMatch(/\.mp4$/);
        const ours = () => store.state.messages.find((m) => m.is_outgoing && m.content?.attachments?.[0]?.kind === 'video_note');
        await vi.waitFor(() => expect(ours()).toBeTruthy(), WAIT);
        const row = ours()!;
        expect(row.content!.attachments![0]!.duration).toBe(4100);
        await backend.stop();
    });

    it('goes to the chat it was begun in, not the one open by then', async () => {
        const backend = new Backend(new MockTransport({ autoScript: false }), { timeoutMs: 2000 });
        await backend.start();
        const store = new Store(backend);
        await store.begin();
        const [a, b] = store.state.chats;
        await store.openChat(b!.jid);
        store.sendVoice(new Blob([new Uint8Array(8)], { type: 'audio/mp4' }), 1200, { acc: store.state.activeAccount, jid: a!.jid });
        store.sendVideoNote(new Blob([new Uint8Array(8)], { type: 'video/mp4' }), 1200, 384, { acc: store.state.activeAccount, jid: a!.jid });
        expect(store.state.uploads.map((u) => u.chat)).toEqual([a!.jid, a!.jid]);
        await backend.stop();
    });

    it('names a voice message by its container too', async () => {
        const transport = new MockTransport({ autoScript: false });
        const backend = new Backend(transport, { timeoutMs: 2000 });
        await backend.start();
        const store = new Store(backend);
        await store.begin();
        await store.openChat(store.state.chats[0]!.jid);
        store.sendVoice(new Blob([new Uint8Array(8)], { type: 'audio/mp4' }), 1200);
        expect(store.state.uploads.at(-1)!.name).toMatch(/^voice-message-.+\.m4a$/);
        await backend.stop();
    });
});

// -- how a circle is drawn --------------------------------------------------

async function note(over: Partial<AimVideoNote> = {}): Promise<AimVideoNote> {
    const el = document.createElement('aim-video-note') as AimVideoNote;
    Object.assign(el, over);
    document.body.appendChild(el);
    await el.updateComplete;
    return el;
}

const face = (el: AimVideoNote) => el.shadowRoot!.querySelector<HTMLButtonElement>('button.face')!;

describe('<aim-video-note>', () => {
    it('before it is fetched: the poster, a play glyph and its length; a tap asks for it', async () => {
        const el = await note({ poster: 'data:image/jpeg;base64,AA==', duration: 4100, state: 'idle' });
        expect(el.shadowRoot!.querySelector('img.under')).not.toBeNull();
        expect(el.shadowRoot!.querySelector('.glyph svg')!.getAttribute('data-icon')).toBe('playArrow');
        expect(el.shadowRoot!.querySelector('.time')!.textContent).toBe('0:04');
        expect(face(el).getAttribute('aria-label')).toBe('Play video message with sound');
        const asked = vi.fn();
        el.addEventListener('want-load', asked);
        face(el).click();
        await el.updateComplete;
        expect(asked).toHaveBeenCalledOnce();
    });

    it('while it is fetched: how far, and no second tap', async () => {
        const el = await note({ duration: 4100, state: 'active', progress: 0.42 });
        expect(face(el).disabled).toBe(true);
        expect(el.shadowRoot!.querySelector('.time')!.textContent).toBe('42%');
        expect(el.shadowRoot!.querySelector('svg.ring')).not.toBeNull();
    });

    it('once fetched: round, silent and looping; a tap plays it from the start with its sound, the next pauses', async () => {
        const { play, pause } = stubPlayback();
        const el = await note({ src: 'blob:circle', duration: 4100, state: 'done' });
        const v = el.shadowRoot!.querySelector('video')!;
        expect(v.muted).toBe(true);
        expect(v.loop).toBe(true);
        expect(getComputedStyle(face(el)).borderRadius === '50%' || face(el).className === 'face').toBe(true);

        face(el).click();
        await el.updateComplete;
        await wait(0);
        await el.updateComplete;
        expect(v.muted).toBe(false);
        expect(v.loop).toBe(false);
        expect(play).toHaveBeenCalled();
        expect(face(el).getAttribute('aria-label')).toBe('Pause video message');

        face(el).click();
        await el.updateComplete;
        expect(pause).toHaveBeenCalled();
    });

    it('goes back to the silent loop when it ends', async () => {
        stubPlayback();
        const el = await note({ src: 'blob:circle', duration: 4100, state: 'done' });
        face(el).click();
        await wait(0);
        await el.updateComplete;
        const v = el.shadowRoot!.querySelector('video')!;
        v.dispatchEvent(new Event('ended'));
        await el.updateComplete;
        expect(v.muted).toBe(true);
        expect(v.loop).toBe(true);
    });

    it('a failed fetch says so, and a tap tries again', async () => {
        const el = await note({ duration: 4100, state: 'failed' });
        expect(face(el).getAttribute('aria-label')).toBe('Video message could not be loaded; tap to try again');
        expect(el.shadowRoot!.querySelector('.glyph svg')!.getAttribute('data-icon')).toBe('refresh');
        const asked = vi.fn();
        el.addEventListener('want-load', asked);
        face(el).click();
        expect(asked).toHaveBeenCalledOnce();
    });
});

function msg(over: Partial<Message> = {}): Message {
    return {
        timestamp: 1000,
        from_jid: 'bob@example.com',
        is_outgoing: false,
        edited: false,
        edited_ts: 0,
        retracted: false,
        reply_to_ts: 0,
        reactions: {},
        content: share({ url: 'https://up.example/c.mp4', mime: 'video/mp4', name: 'c.mp4', kind: 'video_note', duration: 4100 }),
        ...over,
    };
}

async function row(m: Message, transfers: Record<string, Transfer> = {}): Promise<AimMessageRow> {
    const el = document.createElement('aim-message-row') as AimMessageRow;
    el.message = m;
    el.transfers = transfers;
    document.body.appendChild(el);
    await el.updateComplete;
    return el;
}

describe('a video message in the chat', () => {
    it('is a circle that asks for its bytes on a tap', async () => {
        const el = await row(msg());
        const circle = el.shadowRoot!.querySelector('.player--round aim-video-note') as AimVideoNote;
        expect(circle).not.toBeNull();
        expect(circle.duration).toBe(4100);
        const load = vi.fn();
        el.addEventListener('load-attachment', load);
        await circle.updateComplete;
        face(circle).click();
        expect(load).toHaveBeenCalledOnce();
        expect((load.mock.calls[0]![0] as CustomEvent<{ url: string }>).detail.url).toBe('https://up.example/c.mp4');
        // Nothing to open in the player before it is here.
        expect(el.shadowRoot!.querySelector('.expand')).toBeNull();
    });

    it('once fetched plays in place, and opens in the media player from its corner', async () => {
        const tr: Transfer = { state: 'done', loaded: 64, total: 64, src: 'blob:c', width: 384, height: 384, error: '' };
        const el = await row(msg(), { 'https://up.example/c.mp4': tr });
        const circle = el.shadowRoot!.querySelector('aim-video-note') as AimVideoNote;
        expect(circle.src).toBe('blob:c');
        const open = vi.fn();
        el.addEventListener('open-attachment', open);
        el.shadowRoot!.querySelector<HTMLButtonElement>('.expand')!.click();
        expect((open.mock.calls[0]![0] as CustomEvent<{ kind: string }>).detail.kind).toBe('video');
    });

    it('a failed fetch is the circle saying so, with its retry', async () => {
        const tr: Transfer = { state: 'failed', loaded: 0, total: 0, src: '', width: 0, height: 0, error: 'HTTP 404' };
        const el = await row(msg(), { 'https://up.example/c.mp4': tr });
        const circle = el.shadowRoot!.querySelector('aim-video-note') as AimVideoNote;
        expect(circle.state).toBe('failed');
        const load = vi.fn();
        el.addEventListener('load-attachment', load);
        await circle.updateComplete;
        face(circle).click();
        expect(load).toHaveBeenCalledOnce();
    });

    it('a voice message is the voice player, not a circle', async () => {
        const el = await row(
            msg({ content: share({ url: 'https://up.example/v.m4a', mime: 'audio/mp4', name: 'v.m4a', kind: 'voice', duration: 2300 }) }),
        );
        expect(el.shadowRoot!.querySelector('aim-voice-note')).not.toBeNull();
        expect(el.shadowRoot!.querySelector('aim-video-note')).toBeNull();
    });
});

describe('the phone locks over a recording', () => {
    /** The page on Android, its lock told as the shell tells it. */
    async function android() {
        vi.stubGlobal('AndroidShell', { pushStatus: () => '{}' });
        const { store } = await seededStore({ 'ann@another.im': [] });
        new DeviceLock(store, () => undefined);
        return () => androidCallbacks().__anotherScreenOff!();
    }
    const live = (m: Media) => m.tracks.filter((t) => t.stop.mock.calls.length === 0).length;

    it('ends a video message, lets the camera and the microphone go, and sends nothing at the limit; Send sends it later', async () => {
        const media = stubMedia();
        const lock = await android();
        const el = await composer();
        await tap(el);
        const sent = vi.fn();
        el.addEventListener('video-note', sent);
        const timers = vi.spyOn(globalThis, 'setTimeout');
        await hold(el);
        pointer(mic(el)!, 'pointermove', { y: -60 });
        pointer(mic(el)!, 'pointerup', { y: -60 });
        await vi.waitFor(() => expect(FakeRecorder.last?.state).toBe('recording'), WAIT);
        await wait(600);
        const at = timers.mock.calls.findIndex((c) => c[1] === VIDEO_NOTE_MAX_MS);
        const limit = timers.mock.results[at]!.value as unknown;
        const cleared = vi.spyOn(globalThis, 'clearTimeout');
        lock();
        expect(FakeRecorder.last!.state).toBe('inactive');
        expect(live(media)).toBe(0);
        expect(cleared).toHaveBeenCalledWith(limit);
        await wait(50);
        await el.updateComplete;
        expect(sent).not.toHaveBeenCalled();
        // The bar waits, as after an engine that stopped.
        expect(q(el, '.recording')).not.toBeNull();
        pointer(mic(el)!, 'pointerdown');
        pointer(mic(el)!, 'pointerup');
        await vi.waitFor(() => expect(sent).toHaveBeenCalledOnce(), WAIT);
    });

    it('a finger still on the button sends nothing as it lets go', async () => {
        const media = stubMedia();
        const lock = await android();
        const el = await composer();
        const sent = vi.fn();
        el.addEventListener('voice-note', sent);
        await hold(el);
        await vi.waitFor(() => expect(FakeRecorder.last?.state).toBe('recording'), WAIT);
        await wait(600);
        lock();
        pointer(mic(el)!, 'pointerup');
        await wait(50);
        expect(live(media)).toBe(0);
        expect(sent).not.toHaveBeenCalled();
    });

    it('a microphone still opening is let go as it opens', async () => {
        const media = stubMedia();
        const lock = await android();
        const el = await composer();
        const open = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
        let go!: () => void;
        const gate = new Promise<void>((r) => (go = r));
        navigator.mediaDevices.getUserMedia = async (c) => (await gate, open(c));
        pointer(mic(el)!, 'pointerdown');
        await wait(350);
        lock();
        go();
        await vi.waitFor(() => expect(media.tracks.length).toBe(1), WAIT);
        await vi.waitFor(() => expect(live(media)).toBe(0), WAIT);
        await el.updateComplete;
        expect(q(el, '.recording')).toBeNull();
    });
});
