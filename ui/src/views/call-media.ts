import { NativeVideo } from './native-video.js';

/**
 * Where a call is heard and seen: one set of media elements per call, made
 * once when the call appears and kept until it is dismissed, whichever view
 * is showing the call at the moment.
 *
 * The call's sheet comes and goes -- minimized to the strip at the top of
 * the window, restored from it -- and a media element drawn by the sheet's
 * template would go with it: the peer's voice would stop mid-sentence the
 * moment the sheet was put aside, and come back a second later from a new
 * element with a new buffer. So the sinks live here, outside any template:
 *
 *  - the `<audio>` that plays the peer never moves. It stays in the dock's
 *    hidden host (`<aim-call-dock>`, mounted once by the shell), which is
 *    where the speaker's volume and output are applied, so there is exactly
 *    one element playing each call wherever the call is drawn;
 *  - the two `<video>` elements -- the peer's picture, muted since the
 *    audio element has the sound, and our own camera -- are *adopted* by
 *    the view that shows them (the sheet's stage) and *parked* back in the
 *    host when it goes. Moving an element is `append` on a new parent: the
 *    element is never out of the document at a stable state, so the engine
 *    does not pause it, and `srcObject` is untouched.
 *
 * A test checks that minimizing and restoring hands back the same element
 * instances, which is the whole point.
 */

export interface CallSinks {
    sid: string;
    /** The peer's sound. Always plays, from the host; never moves. */
    audio: HTMLAudioElement;
    /** The peer's picture, muted; held by whichever view shows the call. */
    remote: HTMLVideoElement;
    /** Our own camera for the self-view, muted; mirrored by the view's CSS. */
    self: HTMLVideoElement;
    /**
     * The same two pictures from the native engine's frame streams
     * (native-video.ts): canvases that move with the videos and wear the
     * same classes, drawn only while the call names a stream.
     */
    remoteNative: NativeVideo;
    selfNative: NativeVideo;
    /**
     * Of the peer's two pictures (its screen beside its camera) the camera
     * is the large one: a tap swapped them. Kept with the call, for the view
     * that shows it next (the sheet again, the floating tile).
     */
    cameraFirst: boolean;
}

const sinks = new Map<string, CallSinks>();
let home: HTMLElement | null = null;

/**
 * The hidden host every sink rests in (the dock's). Set once the dock has
 * rendered; every sink made before that is moved in. `null` when the dock
 * goes, which leaves the elements where they are.
 */
export function mediaHome(el: HTMLElement | null): void {
    home = el;
    if (!home) return;
    for (const s of sinks.values()) {
        if (!s.audio.parentNode) home.append(s.audio);
        if (!s.remote.parentNode) home.append(s.remote);
        if (!s.self.parentNode) home.append(s.self);
        for (const c of [s.remoteNative.canvas, s.selfNative.canvas]) if (!c.parentNode) home.append(c);
    }
}

/** The sinks of one call, made on first ask. */
export function callSinks(sid: string): CallSinks {
    let s = sinks.get(sid);
    if (s) return s;
    const audio = document.createElement('audio');
    audio.autoplay = true;
    const remote = video('remote');
    const self = video('self');
    const remoteNative = new NativeVideo(canvas('remote'));
    const selfNative = new NativeVideo(canvas('self'));
    s = { sid, audio, remote, self, remoteNative, selfNative, cameraFirst: false };
    sinks.set(sid, s);
    watchSight();
    home?.append(audio, remote, self, remoteNative.canvas, selfNative.canvas);
    return s;
}

let watching = false;

/** Back in sight, every call's pictures and sound start again (resumeSinks). */
function watchSight(): void {
    if (watching || typeof document === 'undefined') return;
    watching = true;
    document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') resumeSinks();
    });
}

/**
 * The page back in sight (#211: the Android app minimized during a video
 * call and opened again): a media element the engine paused is played
 * again, and the native engine's frame streams are asked for afresh, so the
 * peer's picture moves again rather than staying on the frame it had when
 * the app went away.
 */
export function resumeSinks(): void {
    for (const s of sinks.values()) {
        for (const el of [s.audio, s.remote, s.self]) {
            if (el.srcObject && el.paused) void el.play()?.catch(() => undefined);
        }
        s.remoteNative.restart();
        s.selfNative.restart();
    }
}

/** `playsinline` keeps iOS from going full-screen; muted, since the audio element has the sound. */
function video(cls: string): HTMLVideoElement {
    const v = document.createElement('video');
    v.className = cls;
    v.autoplay = true;
    v.muted = true;
    v.setAttribute('muted', '');
    v.setAttribute('playsinline', '');
    return v;
}

function canvas(cls: string): HTMLCanvasElement {
    const c = document.createElement('canvas');
    c.className = `${cls} native`;
    c.hidden = true;
    return c;
}

/** The native engine's frame streams onto the canvases ('' stops one). */
export function feedNative(sid: string, remote: string, self: string): void {
    const s = callSinks(sid);
    s.remoteNative.play(remote);
    s.selfNative.play(self);
}

/** The streams onto the sinks, only where they changed: setting `srcObject` again restarts playback. */
export function feedSinks(sid: string, remote: MediaStream | null, local: MediaStream | null): void {
    const s = callSinks(sid);
    // The audio element plays the audio tracks the stream had when it was
    // set: one added later (an SFU call's participant who came after us,
    // into the same MediaStream) stays silent in Chromium until the stream
    // is set again (tools/e2e-web-voice's second browser shows it).
    const heard = remote ? remote.getAudioTracks().map((t) => t.id).join(' ') : '';
    if (s.audio.srcObject !== remote || s.audio.dataset.tracks !== heard) {
        s.audio.srcObject = null;
        s.audio.srcObject = remote;
        s.audio.dataset.tracks = heard;
    }
    if (s.remote.srcObject !== remote) s.remote.srcObject = remote;
    if (s.self.srcObject !== local) s.self.srcObject = local;
}

/** The two videos into a view's own container (the sheet's stage). */
export function adoptVideo(sid: string, container: HTMLElement): CallSinks {
    const s = callSinks(sid);
    for (const el of [s.remote, s.remoteNative.canvas, s.self, s.selfNative.canvas]) {
        if (el.parentNode !== container) container.append(el);
    }
    return s;
}

/** The two videos back into the host, when the view that held them goes. */
export function parkVideo(sid: string): void {
    const s = sinks.get(sid);
    if (!s) return;
    for (const el of [s.remote, s.self, s.remoteNative.canvas, s.selfNative.canvas]) {
        if (!home) el.remove();
        else if (el.parentNode !== home) home.append(el);
    }
}

/** The call is gone: the elements are stopped and dropped. */
export function releaseSinks(sid: string): void {
    const s = sinks.get(sid);
    if (!s) return;
    sinks.delete(sid);
    for (const el of [s.audio, s.remote, s.self]) {
        el.srcObject = null;
        el.remove();
    }
    s.remoteNative.stop();
    s.selfNative.stop();
    s.remoteNative.canvas.remove();
    s.selfNative.canvas.remove();
}

/** For a test: every call that has sinks. */
export function sinkSids(): string[] {
    return [...sinks.keys()];
}

/**
 * The speaker's volume and output onto every element playing a peer.
 * `setSinkId` is feature-detected: WebKitGTK has none, and there the picker
 * is not offered either, so the id is always `""`.
 */
export function applyPlayback(playback: { volume: number; sinkId: string }): void {
    for (const s of sinks.values()) {
        const el = s.audio;
        if (el.volume !== playback.volume) el.volume = playback.volume;
        const sinkable = el as HTMLMediaElement & { sinkId?: string; setSinkId?: (id: string) => Promise<void> };
        if (typeof sinkable.setSinkId === 'function' && (sinkable.sinkId ?? '') !== playback.sinkId) {
            sinkable.setSinkId(playback.sinkId).catch((err: unknown) => console.warn('anotherim: setSinkId refused:', err));
        }
    }
}
