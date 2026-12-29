import { androidCallbacks, callShell, type AndroidCallShell } from './android-shell.js';
import { type Call, callOver, ringingAtUs } from './calls.js';
import { holdScreenOn } from './keep-screen-on.js';
import { peerScreenVideo } from './call-video.js';
import { mediaErrorText } from './media-errors.js';
import { endOtherCalls } from './one-call.js';
import type { Store } from './store.js';

/**
 * The Android app's native call surface, as the page sees it
 * (docs/android-calls.md). The shell learns a call's life -- ringing here,
 * ours going out, connected, over -- from the backend itself
 * (native_calls.rs), since in the background the WebView is paused and this
 * page runs nothing; so what crosses the bridge is only what the backend
 * does not say:
 *
 * - **to the shell**: that this page answered a call itself (the sheet's or
 *   the strip's Answer), so
 *   the ringing notification goes and the ongoing one comes; which way the
 *   sound should go (the speaker switch, or a route picked: the earpiece,
 *   the speaker, a wired or a Bluetooth headset); that our microphone was
 *   muted or unmuted here, so the ongoing notification's Mute says the
 *   same (its own Mute is the backend's gain, which this page hears as
 *   `audio <Volume>` like any other); and a request for the microphone
 *   before a call is answered, so the system's permission dialog shows
 *   while the call still rings rather than after it connected to silence;
 *
 * - **from the shell**: `__anotherCallOpen(sid, acc, answered)`, a call
 *   answered on the notification or the lock-screen activity (`answered`)
 *   or tapped in the ongoing notification, which the page shows as it
 *   shows its own answer (the `call` sheet) -- now, or once the backend's
 *   list has brought the call after a fresh start. A call is its account's
 *   and its sid's (two accounts here may share a sid). One answered there
 *   keeps the one-call rule: the shell ended its own other calls, and the
 *   page ends the rest (a group call, a call it is still placing); and
 *   `__anotherCallAudioRoute(route, routes)`, where the sound goes and where
 *   it could, for the call view's speaker button and its route picker.
 *
 * - **the page's own sight**: out of sight (the app minimized, the screen
 *   off) a video call's camera is turned off on purpose, so the peer sees
 *   it off rather than our last frame frozen, and on again when the app is
 *   back (`Calls.setAway`); the pictures start again then (call-media.ts).
 *
 * - **the screen**: kept on while a video call shows a picture, ours or
 *   the peer's; its timeout would lock the phone and turn our camera off.
 *
 * Everywhere but the Android app there is no shell and this is a null
 * object: `available` is false, every method a no-op, and the web and
 * desktop call views are exactly what they were.
 */
export type AudioRoute = 'earpiece' | 'speaker' | 'wired' | 'bluetooth' | '';

export class NativeCalls {
    readonly #shell: AndroidCallShell | null;
    readonly #store: Store;
    #route: AudioRoute = '';
    #routes: AudioRoute[] = [];
    /** Whether a call of ours is muted, as last told to the shell. */
    #muted = false;
    readonly #onRoute = new Set<(route: AudioRoute) => void>();
    /** The call the shell asked to show before the store had it. */
    #pendingOpen: { sid: string; acc: string; answered: boolean } | null = null;
    #previous: Record<string, Call> = {};
    #permission: ((granted: boolean) => void) | null = null;
    /** Lets the screen time out again; null while it may. */
    #screen: (() => void) | null = null;

    constructor(store: Store, shell: AndroidCallShell | null = callShell()) {
        this.#store = store;
        this.#shell = shell;
        if (!shell) return;
        const cb = androidCallbacks();
        cb.__anotherCallOpen = (sid: string, acc?: string, answered?: boolean) => this.#open(sid, acc ?? '', answered === true);
        cb.__anotherCallCameraAway = (acc: string, sid: string) => store.callEngine.cameraAway(acc, sid);
        cb.__anotherCallAudioRoute = (route: string, routes?: string[]) => this.#setRoute(route, routes);
        cb.__anotherCallPermission = (granted: boolean) => {
            const waiting = this.#permission;
            this.#permission = null;
            waiting?.(granted);
        };
        this.#previous = store.state.calls;
        store.subscribe((s) => this.#changed(s.calls));
        // The camera put on a call that had none is asked for first.
        store.callEngine.useCameraPermission(() => this.requestPermissions(true));
        // Out of sight, a video call's camera is paused on purpose and comes
        // back with the app (Calls.setAway, #211).
        if (typeof document !== 'undefined') {
            document.addEventListener('visibilitychange', () => store.callEngine.setAway(document.visibilityState === 'hidden'));
        }
        try {
            this.#route = asRoute(shell.callAudioRoute());
            this.#routes = routesOf(shell.callAudioRoutes?.());
            const full = shell.takeCallOpenFull ? openOf(shell.takeCallOpenFull()) : null;
            const first = full ?? { sid: shell.takeCallOpenFull ? '' : shell.takeCallOpen(), acc: '', answered: false };
            if (first.sid) this.#open(first.sid, first.acc, first.answered);
        } catch (err) {
            console.warn('anotherim: the call shell could not be read', err);
        }
    }

    /** Whether this page runs in the Android app with its call surface. */
    get available(): boolean {
        return this.#shell !== null;
    }

    /** Where the call's sound goes, as the shell last said; '' without a shell. */
    get route(): AudioRoute {
        return this.#route;
    }

    /**
     * The routes there are to pick now, in the picker's order: the earpiece,
     * the speaker, a wired headset, a Bluetooth one. Empty without a shell
     * or with an older one, which only has the speaker switch.
     */
    get routes(): AudioRoute[] {
        return this.#routes;
    }

    onRoute(fn: (route: AudioRoute) => void): () => void {
        this.#onRoute.add(fn);
        return () => void this.#onRoute.delete(fn);
    }

    /** The speaker on or off; the route the shell answers is kept. */
    setSpeaker(on: boolean): void {
        if (!this.#shell) return;
        this.#setRoute(this.#shell.callSpeaker(on));
    }

    /** Send the sound to `route`; a shell without the picker gets the speaker switch. */
    setRoute(route: AudioRoute): void {
        const shell = this.#shell;
        if (!shell) return;
        if (shell.callSetRoute) this.#setRoute(shell.callSetRoute(route));
        else this.#setRoute(shell.callSpeaker(route === 'speaker'));
    }

    /** Ask for the microphone (and the camera): true once granted, false when refused or without a shell. */
    requestPermissions(video: boolean): Promise<boolean> {
        const shell = this.#shell;
        if (!shell) return Promise.resolve(false);
        return new Promise((resolve) => {
            this.#permission?.(false);
            this.#permission = resolve;
            shell.requestCallPermissions(video);
        });
    }

    /** Whether a ringing call may show over the lock screen; null where the question does not arise. */
    fullScreenAllowed(): boolean | null {
        if (!this.#shell) return null;
        try {
            return this.#shell.callsFullScreenAllowed();
        } catch {
            return null;
        }
    }

    /** Open the system's setting for it; whether something opened. */
    requestFullScreen(): boolean {
        if (!this.#shell) return false;
        try {
            return this.#shell.requestFullScreenCalls();
        } catch {
            return false;
        }
    }

    #setRoute(route: string, routes?: unknown): void {
        const r = asRoute(route);
        let changed = r !== this.#route;
        if (routes !== undefined || this.#shell?.callAudioRoutes) {
            const list = routes !== undefined ? routesOf(routes) : routesOf(this.#shell?.callAudioRoutes?.());
            if (list.join() !== this.#routes.join()) {
                this.#routes = list;
                changed = true;
            }
        }
        this.#route = r;
        if (!changed) return;
        for (const fn of this.#onRoute) fn(r);
    }

    /**
     * Show `acc`'s call `sid` (`acc` '' from an older shell: the card under
     * `sid`): now, or when the store has it. `answered` there: it is being
     * set up, and every other call of the page's is ended first.
     */
    #open(sid: string, acc = '', answered = false): void {
        if (!sid) return;
        const card = cardOf(this.#store.state.calls, sid, acc);
        if (!card) {
            this.#pendingOpen = { sid, acc, answered };
            return;
        }
        this.#pendingOpen = null;
        if (answered) {
            this.#store.callEngine.answered(card.key);
            void endOtherCalls(this.#store, { key: card.key });
        }
        this.#store.ui.open('call', { sid: card.key });
    }

    #holdScreen(on: boolean): void {
        if (on) this.#screen ??= holdScreenOn();
        else {
            this.#screen?.();
            this.#screen = null;
        }
    }

    #changed(calls: Record<string, Call>): void {
        const shell = this.#shell;
        if (!shell) return;
        const before = this.#previous;
        this.#previous = calls;
        if (calls === before) return;
        this.#holdScreen(Object.values(calls).some(showsVideo));
        for (const c of Object.values(calls)) {
            const was = before[c.key];
            if (!was) {
                // A call that just appeared: ringing here, or ours going
                // out. The microphone is asked for now, while there is time.
                if (ringingAtUs(c) || (c.direction === 'outgoing' && c.state === 'calling')) {
                    void this.requestPermissions(c.video).catch(() => false);
                }
                continue;
            }
            // Ringing to connecting is an accept: this page's own, which the
            // shell hears of here, or the shell's (#open), which knows it
            // already and passes over the word.
            if (ringingAtUs(was) && c.state === 'connecting') {
                try {
                    if (shell.callAcceptedOn) shell.callAcceptedOn(c.acc, c.sid);
                    else shell.callAccepted(c.sid);
                } catch (err) {
                    console.warn('anotherim: callAccepted failed', err);
                }
            }
        }
        const pending = this.#pendingOpen;
        if (pending && cardOf(calls, pending.sid, pending.acc)) this.#open(pending.sid, pending.acc, pending.answered);
        // Our mute (one gain for every call with the backend's media): the
        // ongoing notification's Mute says the same.
        const live = Object.values(calls).filter((c) => !callOver(c));
        const muted = live.length > 0 && live.every((c) => c.muted);
        if (muted !== this.#muted && (live.length > 0 || this.#muted)) {
            this.#muted = muted;
            try {
                shell.callMuted?.(muted);
            } catch (err) {
                console.warn('anotherim: callMuted failed', err);
            }
        }
    }
}

/** Whether `c` is a call of ours with a picture on it: our camera, the peer's, or its shared screen beside it. */
function showsVideo(c: Call): boolean {
    return !callOver(c) && !ringingAtUs(c) && ((c.video && (!c.cameraOff || !c.peerCameraOff)) || peerScreenVideo(c));
}

/** `acc`'s call `sid` among the cards (keyed by `callKey`, or the sid alone while no other account has it); `acc` '' takes the card under `sid`. */
function cardOf(calls: Record<string, Call>, sid: string, acc: string): Call | undefined {
    if (!acc) return calls[sid] ?? Object.values(calls).find((c) => c.sid === sid);
    return Object.values(calls).find((c) => c.acc === acc && c.sid === sid);
}

/** The shell's `takeCallOpenFull` answer, null for none or a malformed one. */
function openOf(json: string): { sid: string; acc: string; answered: boolean } | null {
    if (!json) return null;
    try {
        const o = JSON.parse(json) as Record<string, unknown>;
        return typeof o.sid === 'string' && o.sid ? { sid: o.sid, acc: typeof o.acc === 'string' ? o.acc : '', answered: o.answered === true } : null;
    } catch {
        return null;
    }
}

function asRoute(v: unknown): AudioRoute {
    return v === 'earpiece' || v === 'speaker' || v === 'wired' || v === 'bluetooth' ? v : '';
}

/** The shell's routes, as a list or comma-separated, known ones only, each once. */
export function routesOf(v: unknown): AudioRoute[] {
    const items = Array.isArray(v) ? v : typeof v === 'string' ? v.split(',') : [];
    const out: AudioRoute[] = [];
    for (const item of items) {
        const r = asRoute(typeof item === 'string' ? item.trim() : item);
        if (r && !out.includes(r)) out.push(r);
    }
    return out;
}

/** The page's one instance, made at boot; a null object outside the Android app. */
export function nativeCalls(store: Store): NativeCalls {
    return store.feature('native-calls', (s) => new NativeCalls(s));
}

/**
 * On Android the microphone is asked for before a group or voice call is
 * joined, as it is for a one-to-one call; refused, the join goes on and
 * that is said. Elsewhere nothing: the system or the browser asks.
 */
export async function askMicrophone(store: Store): Promise<void> {
    if (!callShell()) return;
    if (!(await nativeCalls(store).requestPermissions(false))) store.ui.toast(mediaErrorText({ name: 'NotAllowedError' }, false), 5000);
}

/** Boot: make it, so the shell's callbacks are in the window from the start. */
export function installNativeCalls(store: Store, shell: AndroidCallShell | null = callShell()): NativeCalls {
    return store.feature('native-calls', (s) => new NativeCalls(s, shell));
}
