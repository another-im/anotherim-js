import { androidCallbacks, callShell, type AndroidCallShell } from './android-shell.js';
import type { Call } from './calls.js';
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
 *   sound should go (the speaker switch); and a request for the microphone
 *   before a call is answered, so the system's permission dialog shows
 *   while the call still rings rather than after it connected to silence;
 *
 * - **from the shell**: `__anotherCallOpen(sid)`, a call answered on the
 *   notification or the lock-screen activity, which the page shows as it
 *   shows its own answer (the `call` sheet) -- now, or once the backend's
 *   list has brought the call after a fresh start; and
 *   `__anotherCallAudioRoute(route)`, where the sound goes, for the call
 *   view's speaker button.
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
    readonly #onRoute = new Set<(route: AudioRoute) => void>();
    /** A sid the shell asked to show before the store had the call. */
    #pendingOpen = '';
    #previous: Record<string, Call> = {};
    #permission: ((granted: boolean) => void) | null = null;

    constructor(store: Store, shell: AndroidCallShell | null = callShell()) {
        this.#store = store;
        this.#shell = shell;
        if (!shell) return;
        const cb = androidCallbacks();
        cb.__anotherCallOpen = (sid: string) => this.#open(sid);
        cb.__anotherCallAudioRoute = (route: string) => this.#setRoute(route);
        cb.__anotherCallPermission = (granted: boolean) => {
            const waiting = this.#permission;
            this.#permission = null;
            waiting?.(granted);
        };
        this.#previous = store.state.calls;
        store.subscribe((s) => this.#changed(s.calls));
        try {
            this.#route = asRoute(shell.callAudioRoute());
            const first = shell.takeCallOpen();
            if (first) this.#open(first);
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

    onRoute(fn: (route: AudioRoute) => void): () => void {
        this.#onRoute.add(fn);
        return () => void this.#onRoute.delete(fn);
    }

    /** The speaker on or off; the route the shell answers is kept. */
    setSpeaker(on: boolean): void {
        if (!this.#shell) return;
        this.#setRoute(this.#shell.callSpeaker(on));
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

    #setRoute(route: string): void {
        const r = asRoute(route);
        if (r === this.#route) return;
        this.#route = r;
        for (const fn of this.#onRoute) fn(r);
    }

    /** Show the call `sid`: now, or when the store has it. */
    #open(sid: string): void {
        if (!sid) return;
        if (this.#store.state.calls[sid]) {
            this.#pendingOpen = '';
            this.#store.ui.open('call', { sid });
        } else {
            this.#pendingOpen = sid;
        }
    }

    #changed(calls: Record<string, Call>): void {
        const shell = this.#shell;
        if (!shell) return;
        const before = this.#previous;
        this.#previous = calls;
        if (calls === before) return;
        for (const c of Object.values(calls)) {
            const was = before[c.key];
            if (!was) {
                // A call that just appeared: ringing here, or ours going
                // out. The microphone is asked for now, while there is time.
                if ((c.direction === 'incoming' && c.state === 'ringing') || (c.direction === 'outgoing' && c.state === 'calling')) {
                    void this.requestPermissions(c.video).catch(() => false);
                }
                continue;
            }
            // Ringing to connecting is this page's own accept: the shell
            // hears a call it answered itself as `Active` from the backend,
            // and never as connecting.
            if (was.direction === 'incoming' && was.state === 'ringing' && c.state === 'connecting') {
                try {
                    shell.callAccepted(c.sid);
                } catch (err) {
                    console.warn('anotherim: callAccepted failed', err);
                }
            }
        }
        if (this.#pendingOpen && calls[this.#pendingOpen]) this.#open(this.#pendingOpen);
    }
}

function asRoute(v: string): AudioRoute {
    return v === 'earpiece' || v === 'speaker' || v === 'wired' || v === 'bluetooth' ? v : '';
}

/** The page's one instance, made at boot; a null object outside the Android app. */
export function nativeCalls(store: Store): NativeCalls {
    return store.feature('native-calls', (s) => new NativeCalls(s));
}

/** Boot: make it, so the shell's callbacks are in the window from the start. */
export function installNativeCalls(store: Store, shell: AndroidCallShell | null = callShell()): NativeCalls {
    return store.feature('native-calls', (s) => new NativeCalls(s, shell));
}
