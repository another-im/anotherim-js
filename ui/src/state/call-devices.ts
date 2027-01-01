import type { Backend } from '../protocol/backend.js';
import type { TackyApi } from '../protocol/api.js';
import type { JsonValue } from '../protocol/frames.js';
import type { AudioDevice, CallRow, CameraDevice, MediaEngine } from '../protocol/model.js';
import type { Store } from './store.js';
import { t } from '../i18n/index.js';
import { callOver, ringingAtUs } from './calls.js';
import { bounded } from './media-errors.js';
import { wireStr } from '../protocol/coerce.js';

/**
 * The microphone, the speaker and the camera: which one, and how loud.
 *
 * Who owns them depends on who owns the media, which is the one fork in the
 * calls code (`calls.ts`):
 *
 * - **native** -- the backend does the media, so the devices are its devices
 *   and this is `AudioDevices.cpp` and `CameraDevices.cpp` over the pipe:
 *   `audio enumerate_devices/get_preferred_device/get_volume` to read,
 *   `set_preferred_device/set_volume` to write, `<PreferredDevice>`/`<Volume>`
 *   and `video <PreferredCamera>` to hear what another window picked. They
 *   are process-wide in tacky, so one pick applies to every live call on
 *   every account and outlives the call it was made in.
 * - **remote** -- the page holds the peer connection, so the devices are the
 *   browser's: `navigator.mediaDevices.enumerateDevices()` lists them, the
 *   chosen id goes into the next `getUserMedia` (and onto a live call, see
 *   `Calls.swapInput`), and the speaker is `HTMLMediaElement.setSinkId`.
 *   The backend's `audio` prefs would name devices of a process that never
 *   opens one, so the picks are kept in this browser instead.
 *
 * What neither engine has is a mute: as in `AudioDevices::setCaptureMuted`,
 * mute is gain 0 and unmute returns to the last level that was not 0, so a
 * reader who was running quiet does not come back at full volume. The one
 * exception is the remote microphone, where the browser offers no gain -- a
 * `GainNode` in front of the track would be one, and one more thing for
 * WebKitGTK's partial WebAudio to get wrong -- so there it stays the track's
 * `enabled` flag, per call, as before.
 */

export type DeviceKind = 'capture' | 'playback' | 'camera';

export interface DeviceOption {
    id: string;
    name: string;
    /** A camera's side, where it is known: `user` faces us, `environment` away. */
    facing?: CameraFacing;
}

export type CameraFacing = 'user' | 'environment';

/** One endpoint as the picker draws it. */
export interface Endpoint {
    /** Real devices only; "System default" (`""`) is the picker's own first entry. */
    devices: DeviceOption[];
    /** The chosen device, `""` for the system default. */
    id: string;
    /** Linear gain, 0..1. */
    volume: number;
    /** False where this side cannot choose a device (a browser without `setSinkId`). */
    pickable: boolean;
    /** False where there is no gain to set (the browser's microphone). */
    adjustable: boolean;
}

export interface DevicesState {
    engine: MediaEngine | '';
    capture: Endpoint;
    playback: Endpoint;
    camera: Endpoint;
}

/** The browser APIs the remote half reaches for, so a test can hand it fakes. */
export interface BrowserDevices {
    /** `null` where there is no `mediaDevices` at all (an insecure context). */
    enumerate: (() => Promise<MediaDeviceInfo[]>) | null;
    /** Whether the page can send its sound to a chosen output. */
    canPickSpeaker: boolean;
    /** Plugged, unplugged, or newly labelled; returns the unsubscribe. */
    onDeviceChange: (fn: () => void) => () => void;
    /** Where the remote picks are kept; null where storage is refused. */
    storage: Pick<Storage, 'getItem' | 'setItem'> | null;
}

export interface CallDevicesHooks {
    engine: () => MediaEngine | '';
    /** A remote input changed: put it on the calls that are up. */
    onInputChange?: (kind: 'capture' | 'camera') => void;
    /** The native microphone's gain moved, so every call's mute button follows it. */
    onCaptureVolume?: (volume: number) => void;
    /** Whether libtacky surely holds no call at all: a mute found then was left by a run that ended in one. */
    noCalls?: () => Promise<boolean>;
    browser?: Partial<BrowserDevices>;
}

type Listener = (s: DevicesState) => void;

const KEYS = {
    capture: 'anotherim.calls.capture',
    playback: 'anotherim.calls.playback',
    camera: 'anotherim.calls.camera',
    playbackVolume: 'anotherim.calls.playbackVolume',
} as const;

/**
 * The microphone's gain before a mute, in libtacky's settings for as long
 * as the mute stands: the mute is that gain at 0, which libtacky keeps, so
 * it outlives its call and a crash. With this it is told from a 0 the
 * person set by the slider, and put back exactly. The Android shell's Mute
 * keeps it too (CallsShell.kt).
 */
export const MUTED_FROM = 'audio_input_muted_from';

export class CallDevices {
    #state: DevicesState;
    #listeners = new Set<Listener>();
    /** Where an unmute returns to, per kind (`m_captureUnmuted`). */
    #unmuted: Record<'capture' | 'playback', number> = { capture: 1, playback: 1 };
    #browser: BrowserDevices;
    #stopWatching: (() => void) | undefined;
    /**
     * Every native refresh and every pick (ours, or the backend's event)
     * takes the next number, and each device and volume keeps the number of
     * its last pick: an answer to a read that went out before it says what
     * was there before, and does not put it back until the event does.
     */
    #gen = 0;
    /** The gain our mute took (`MUTED_FROM`), 0 for none known here. */
    #mutedFrom = 0;
    /** Each mute and each gain set takes the next number: a restore that waited past one is off. */
    #muteSeq = 0;
    #pickedAt = new Map<string, number>();

    constructor(
        backend: Backend,
        private readonly api: TackyApi,
        private readonly hooks: CallDevicesHooks,
    ) {
        this.#browser = { ...browserDefaults(), ...hooks.browser };
        this.#state = {
            engine: '',
            capture: endpoint(),
            playback: endpoint(),
            camera: endpoint(),
        };
        // No `acc` to filter on: these are process-global, as the C++ says.
        backend.on('audio', 'PreferredDevice', (a) => this.#nativeOnly(() => this.#pickDevice(kindOf(a), wireStr(a.id))));
        backend.on('audio', 'Volume', (a) => this.#nativeOnly(() => this.#pickVolume(kindOf(a), num(a.volume, 1))));
        for (const name of ['PreferredCamera', '<PreferredCamera>']) {
            backend.on('video', name, (a) => this.#nativeOnly(() => this.#pickDevice('camera', wireStr(a.id))));
        }
    }

    get state(): DevicesState {
        return this.#state;
    }

    subscribe(fn: Listener): () => void {
        this.#listeners.add(fn);
        return () => this.#listeners.delete(fn);
    }

    /**
     * Ask again: on first use, on every `connected` (`bindBackend`'s rule),
     * and whenever the picker opens, since a browser only tells the device
     * names once a call has been given the microphone.
     */
    async refresh(): Promise<void> {
        const engine = this.hooks.engine();
        if (engine !== this.#state.engine) this.#setEngine(engine);
        if (engine === 'native') await this.#refreshNative();
        else if (engine === 'remote') await this.#refreshBrowser();
    }

    setDevice(kind: DeviceKind, id: string): void {
        if (this.#state.engine === 'native') {
            if (kind === 'camera') this.api.videoSetPreferredCamera(id);
            else this.api.audioSetPreferredDevice(kind, id);
            // The event confirms it; do not wait to redraw.
            this.#pickDevice(kind, id);
            return;
        }
        this.#store(KEYS[kind], id);
        this.#applyDevice(kind, id);
        if (kind !== 'playback') this.hooks.onInputChange?.(kind);
    }

    setVolume(kind: 'capture' | 'playback', volume: number): void {
        // Set by the person (or the mute's end): a mute that stood is over.
        if (kind === 'capture' && this.#state.engine === 'native') {
            this.#muteSeq++;
            if (this.#mutedFrom || !this.#state.capture.volume) this.api.settingSet(MUTED_FROM, '');
            this.#mutedFrom = 0;
        }
        this.#sendVolume(kind, volume);
    }

    #sendVolume(kind: 'capture' | 'playback', volume: number): void {
        const v = Math.min(1, Math.max(0, Number.isFinite(volume) ? volume : 1));
        if (this.#state.engine === 'native') {
            this.api.audioSetVolume(kind, v);
            this.#pickVolume(kind, v);
            return;
        }
        if (kind !== 'playback') return;
        this.#store(KEYS.playbackVolume, String(v));
        this.#applyVolume(kind, v);
    }

    /** Gain 0, or back to where it was (`AudioDevices::setCaptureMuted`). */
    setMuted(kind: 'capture' | 'playback', muted: boolean): void {
        if (muted && kind === 'capture' && this.#state.engine === 'native') {
            this.#muteSeq++;
            // Kept first: a crash between the two leaves no silence nobody can tell.
            if (this.#state.capture.volume > 0) {
                this.#mutedFrom = this.#unmuted.capture;
                this.api.settingSet(MUTED_FROM, String(this.#mutedFrom));
            }
            this.#sendVolume(kind, 0);
            return;
        }
        this.setVolume(kind, muted ? 0 : this.#unmuted[kind]);
    }

    /**
     * No call is left: a mute ends with its last call, the gain back where
     * it was (a mute is every call's, kept by libtacky, so the next would
     * start silent). A gain of 0 the person chose stays.
     */
    callsOver(): void {
        if (this.#state.engine !== 'native' || this.#state.capture.volume > 0) return;
        if (this.#mutedFrom) this.setVolume('capture', this.#mutedFrom);
        else void this.#endLeftMute();
    }

    /** `callsOver` where the mute is not this page's: another window's, the Android shell's, or one left from the last run (`checked`). */
    async #endLeftMute(checked?: () => Promise<boolean>): Promise<void> {
        const seq = this.#muteSeq;
        const from = num(await this.api.settingGet(MUTED_FROM).catch(() => ''), 0);
        if (!(from > 0) || seq !== this.#muteSeq) return;
        // Unmute goes there, whatever comes of the rest.
        this.#mutedFrom = from;
        this.#unmuted.capture = from;
        if (checked && !(await checked())) return;
        if (seq === this.#muteSeq && this.#state.capture.volume === 0) this.setVolume('capture', from);
    }

    /** What the next `getUserMedia` should ask for; `""` for the default. */
    inputs(): { capture: string; camera: string } {
        if (this.#state.engine !== 'remote') return { capture: '', camera: '' };
        return { capture: this.#state.capture.id, camera: this.#state.camera.id };
    }

    /**
     * What a page element playing the peer should be set to. Unity with the
     * native engine, where the gain is applied in the backend and the page
     * plays nothing.
     */
    playback(): { volume: number; sinkId: string } {
        if (this.#state.engine !== 'remote') return { volume: 1, sinkId: '' };
        return { volume: this.#state.playback.volume, sinkId: this.#state.playback.id };
    }

    // -- native --------------------------------------------------------

    async #refreshNative(): Promise<void> {
        // All at once, as `AudioDevices::refresh` fires its five tokens; each
        // one that fails leaves what is shown alone (`handleError`).
        const ask = <T>(p: Promise<T>, then: (v: T) => void) =>
            p.then(then, (err: unknown) => console.warn('anotherim: a device read did not answer:', message(err)));
        const gen = ++this.#gen;
        const unpicked = (what: string) => (this.#pickedAt.get(what) ?? 0) < gen;
        await Promise.all([
            ask(this.api.audioEnumerateDevices(), (d) => {
                this.#patchEndpoint('capture', { devices: options(d?.capture) });
                this.#patchEndpoint('playback', { devices: options(d?.playback) });
            }),
            ask(this.api.audioGetPreferredDevice('capture'), (id) => unpicked('device:capture') && this.#applyDevice('capture', wireStr(id))),
            ask(this.api.audioGetPreferredDevice('playback'), (id) => unpicked('device:playback') && this.#applyDevice('playback', wireStr(id))),
            ask(this.api.audioGetVolume('capture'), (v) => unpicked('volume:capture') && this.#applyVolume('capture', num(v, 1))),
            ask(this.api.audioGetVolume('playback'), (v) => unpicked('volume:playback') && this.#applyVolume('playback', num(v, 1))),
            ask(this.api.videoEnumerateCameras(), (cams) => this.#patchEndpoint('camera', { devices: options(cams) })),
            ask(this.api.videoGetPreferredCamera(), (id) => unpicked('device:camera') && this.#applyDevice('camera', wireStr(id))),
        ]);
        // Silent, by a mute perhaps: of a call this page came back to, or left by a run that ended in one.
        if (this.#state.capture.volume === 0 && this.hooks.noCalls) await this.#endLeftMute(this.hooks.noCalls);
    }

    // -- the browser's -------------------------------------------------

    async #refreshBrowser(): Promise<void> {
        const enumerate = this.#browser.enumerate;
        if (!enumerate) return;
        let list: MediaDeviceInfo[];
        try {
            list = await bounded(enumerate());
        } catch (err) {
            console.warn('anotherim: enumerateDevices failed:', message(err));
            return;
        }
        const by: Record<DeviceKind, DeviceOption[]> = { capture: [], playback: [], camera: [] };
        const named: Record<DeviceKind, (n: number) => string> = {
            capture: (n) => t('Microphone {n}', { n }),
            playback: (n) => t('Speaker {n}', { n }),
            camera: (n) => t('Camera {n}', { n }),
        };
        for (const d of list) {
            const kind = browserKind(d.kind);
            // Before permission a browser may list a device with no id at
            // all, which would collide with "System default"; Chromium's
            // `default` and `communications` entries are that same default
            // under another name, and the picker has its own.
            if (!kind || !d.deviceId || d.deviceId === 'default' || d.deviceId === 'communications') continue;
            // Labels are empty until the page has been given a device.
            const facing = kind === 'camera' ? browserFacing(d as BrowserCamera) : undefined;
            by[kind].push({ id: d.deviceId, name: d.label || named[kind](by[kind].length + 1), ...(facing ? { facing } : {}) });
        }
        for (const kind of ['capture', 'playback', 'camera'] as const) this.#patchEndpoint(kind, { devices: by[kind] });
    }

    #setEngine(engine: MediaEngine | ''): void {
        this.#stopWatching?.();
        this.#stopWatching = undefined;
        const remote = engine === 'remote';
        this.#state = {
            engine,
            capture: { ...this.#state.capture, pickable: true, adjustable: !remote },
            playback: { ...this.#state.playback, pickable: !remote || this.#browser.canPickSpeaker, adjustable: true },
            camera: { ...this.#state.camera, pickable: true, adjustable: false },
        };
        if (remote) {
            this.#state = {
                ...this.#state,
                capture: { ...this.#state.capture, id: this.#load(KEYS.capture) },
                playback: {
                    ...this.#state.playback,
                    id: this.#browser.canPickSpeaker ? this.#load(KEYS.playback) : '',
                    volume: num(this.#load(KEYS.playbackVolume) || '1', 1),
                },
                camera: { ...this.#state.camera, id: this.#load(KEYS.camera) },
            };
            if (this.#state.playback.volume > 0) this.#unmuted.playback = this.#state.playback.volume;
            this.#stopWatching = this.#browser.onDeviceChange(() => void this.#refreshBrowser());
        }
        this.#emit();
    }

    #nativeOnly(fn: () => void): void {
        if (this.#state.engine === 'native') fn();
    }

    #pickDevice(kind: DeviceKind | '', id: string): void {
        if (kind) this.#pickedAt.set(`device:${kind}`, ++this.#gen);
        this.#applyDevice(kind, id);
    }

    #pickVolume(kind: DeviceKind | '', volume: number): void {
        if (kind) this.#pickedAt.set(`volume:${kind}`, ++this.#gen);
        this.#applyVolume(kind, volume);
    }

    #applyDevice(kind: DeviceKind | '', id: string): void {
        if (!kind || this.#state[kind].id === id) return;
        this.#patchEndpoint(kind, { id });
    }

    #applyVolume(kind: DeviceKind | '', volume: number): void {
        if (kind !== 'capture' && kind !== 'playback') return;
        if (volume > 0) this.#unmuted[kind] = volume;
        if (this.#state[kind].volume === volume) return;
        this.#patchEndpoint(kind, { volume });
        if (kind === 'capture') this.hooks.onCaptureVolume?.(volume);
    }

    #patchEndpoint(kind: DeviceKind, part: Partial<Endpoint>): void {
        this.#state = { ...this.#state, [kind]: { ...this.#state[kind], ...part } };
        this.#emit();
    }

    #emit(): void {
        for (const fn of [...this.#listeners]) fn(this.#state);
    }

    #load(key: string): string {
        try {
            return this.#browser.storage?.getItem(key) ?? '';
        } catch {
            return '';
        }
    }

    #store(key: string, value: string): void {
        try {
            this.#browser.storage?.setItem(key, value);
        } catch {
            // A private window or blocked storage: the pick holds for this page.
        }
    }
}

/** The camera after the one in use, round again; the first when the default is in use. A call's Switch camera and a video note's (`voice-recorder.ts`). */
export function nextCamera(devices: Array<{ id: string }>, current: string): string {
    if (!devices.length) return '';
    const i = devices.findIndex((d) => d.id === current);
    return devices[(i + 1) % devices.length]!.id;
}

/**
 * The store's one `CallDevices`, made on first use and wired into the call
 * engine: the remote picks become its `getUserMedia` constraints, and a
 * native microphone at gain 0 is what "muted" means on every card.
 */
export function callDevices(store: Store): CallDevices {
    return store.feature('call-devices', (s) => {
        const engine = s.callEngine;
        const d = new CallDevices(s.backend, s.api, {
            engine: () => s.state.mediaEngine,
            onInputChange: (kind) => engine.swapInput(kind),
            onCaptureVolume: (v) => {
                engine.markMuted(v === 0, () => d.setMuted('capture', true));
                s.peekFeature<GroupCalls>('group-call-grid')?.micMuted(v === 0);
            },
            noCalls: () => noCalls(s),
        });
        engine.useInputs(() => d.inputs());
        engine.usePlayback(() => d.playback());
        s.onConnected(() => void d.refresh());
        void d.refresh();
        // A mute goes with the last call; a group call's end is told by its grid (`callsOver`).
        let on = false;
        s.subscribe(() => {
            const was = on;
            on = inCall(s);
            if (was && !on) endMute(s, d);
        });
        return d;
    });
}

/** What the group calls' grid (group-call-grid.ts, which imports this module) is asked. */
interface GroupCalls {
    keys(): string[];
    micMuted(muted: boolean): void;
}

/** Whether we are in a call of any kind, or placing one; one ringing at us is not yet. */
function inCall(store: Store): boolean {
    return Object.values(store.state.calls).some((c) => !callOver(c) && !ringingAtUs(c)) || !!store.peekFeature<GroupCalls>('group-call-grid')?.keys().length;
}

/** A call or a group call ended: the mute goes with the last one (a call window leaves that to the page it mirrors). */
export function endMute(store: Store, devices = callDevices(store)): void {
    if (!store.callsMirrored && !inCall(store)) devices.callsOver();
}

/** Whether no account holds any call, asked of libtacky: this page may not have drawn one yet. A question that fails is a no. */
async function noCalls(store: Store): Promise<boolean> {
    const { accounts, accountsKnown } = store.state;
    if (!accountsKnown || store.callsMirrored || inCall(store)) return false;
    try {
        const calls = await Promise.all(accounts.map((acc) => store.api.callsList(acc)));
        const groups = await Promise.all(accounts.map((acc) => store.backend.request('groupcall', 'list', { acc })));
        // One ringing at us is not muted yet, and is the call the mute must not reach.
        const ringing = (r: CallRow) => r.direction === 'incoming' && r.state === 'ringing';
        return !inCall(store) && calls.every((l) => Array.isArray(l) && l.every(ringing)) && groups.every((l) => Array.isArray(l) && !l.length);
    } catch {
        return false;
    }
}

function endpoint(): Endpoint {
    return { devices: [], id: '', volume: 1, pickable: true, adjustable: true };
}

function browserDefaults(): BrowserDevices {
    const md = typeof navigator !== 'undefined' ? navigator.mediaDevices : undefined;
    let storage: BrowserDevices['storage'] = null;
    try {
        storage = typeof localStorage !== 'undefined' ? localStorage : null;
    } catch {
        storage = null;
    }
    return {
        enumerate: md?.enumerateDevices ? () => md.enumerateDevices() : null,
        // WebKitGTK has no `setSinkId`, and the picker is hidden there rather
        // than offered and ignored.
        canPickSpeaker: typeof HTMLMediaElement !== 'undefined' && 'setSinkId' in HTMLMediaElement.prototype,
        onDeviceChange: (fn) => {
            if (!md?.addEventListener) return () => undefined;
            md.addEventListener('devicechange', fn);
            return () => md.removeEventListener('devicechange', fn);
        },
        storage,
    };
}

function browserKind(k: MediaDeviceKind): DeviceKind | '' {
    return k === 'audioinput' ? 'capture' : k === 'audiooutput' ? 'playback' : k === 'videoinput' ? 'camera' : '';
}

/** The backend's rows as picker entries; one with no id is the default, which the picker already has. */
function options(rows: Array<AudioDevice | CameraDevice> | undefined): DeviceOption[] {
    if (!Array.isArray(rows)) return [];
    return rows
        .filter((r) => r && r.id)
        .map((r) => {
            const facing = 'facing' in r ? cameraFacing(r.facing) : undefined;
            return { id: String(r.id), name: r.name || String(r.id), ...(facing ? { facing } : {}) };
        });
}

/** The backend's camera side (tacky-media's 0 unknown, 1 front, 2 back) in the browser's words. */
export function cameraFacing(f: number | undefined): CameraFacing | undefined {
    return f === 1 ? 'user' : f === 2 ? 'environment' : undefined;
}

/** A browser camera as `enumerateDevices` gives it: its label, and in Chromium its capabilities. */
interface BrowserCamera {
    label: string;
    getCapabilities?: () => { facingMode?: string[] };
}

/**
 * A browser camera's side: what its capabilities say (Chromium's
 * `InputDeviceInfo`), else its label's words ("Back Camera" on iOS,
 * "camera2 0, facing back" on Android); unknown otherwise.
 */
export function browserFacing(d: BrowserCamera): CameraFacing | undefined {
    let modes: string[] | undefined;
    try {
        modes = d.getCapabilities?.().facingMode;
    } catch {
        modes = undefined;
    }
    if (modes?.length === 1 && (modes[0] === 'user' || modes[0] === 'environment')) return modes[0];
    if (/\b(back|rear|environment)\b/i.test(d.label)) return 'environment';
    if (/\b(front|user)\b/i.test(d.label)) return 'user';
    return undefined;
}

/**
 * Whether our own picture shows as a mirror (issue #274), as a phone's
 * camera app shows it: a camera that faces us yes, one that faces away no,
 * a shared screen never. The side is the track's own (`facingMode`), else
 * that of the camera picked, else unknown, which is taken for a front one.
 * Only the picture on our screen turns; what the peer gets is untouched.
 */
export function selfMirror(
    c: { localStream?: MediaStream | null; screen?: boolean },
    camera: { id: string; devices: ReadonlyArray<{ id: string; facing?: CameraFacing }> },
): boolean {
    if (c.screen) return false;
    let side: string | undefined;
    try {
        side = c.localStream?.getVideoTracks?.()[0]?.getSettings?.().facingMode;
    } catch {
        side = undefined;
    }
    if (side !== 'user' && side !== 'environment') side = camera.devices.find((d) => d.id === camera.id && camera.id)?.facing;
    return side !== 'environment';
}

function kindOf(a: Record<string, JsonValue>): 'capture' | 'playback' | '' {
    const k = wireStr(a.kind);
    return k === 'capture' || k === 'playback' ? k : '';
}

/** The setting table hands volumes back as text ("0.5"), the events as numbers. */
function num(v: unknown, fallback: number): number {
    const n = typeof v === 'number' ? v : Number.parseFloat(wireStr(v));
    return Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : fallback;
}

function message(err: unknown): string {
    return err instanceof Error ? err.message : String(err);
}
