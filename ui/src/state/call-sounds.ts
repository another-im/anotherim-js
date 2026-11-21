import type { Call } from './calls.js';
import type { Store } from './store.js';
import { soundOn } from './notifications.js';
import { NOTIFY_SOUND } from './preferences.js';

/**
 * The call tones (the user, 2026-10-31: "no ringing tones on outgoing call
 * (and incoming too) ... for dial beeps use neutral EU phone beep"), both
 * files under ui/public/sounds made by tools/sounds/make-sounds.py and
 * looped here:
 *
 * - `ringback.wav`, the European ringing tone (425 Hz, 1 s on, 4 s off),
 *   while a call of ours goes out and has not been taken: `calling` and
 *   `ringing`;
 * - `ring.wav`, the ringtone, while a call rings at us (`ringing`,
 *   incoming);
 * - `busy.wav`, the European busy tone (425 Hz, 0.5 s on, 0.5 s off,
 *   three times), once, when a call of ours that was going out ends
 *   declined -- the peer said no, or busy (calls.tcl Finish's `declined`).
 *
 * The ringback was a pure 425 Hz sine at -20 dBFS until 2026-11-21, next
 * to silent on a laptop's speakers ("no ringback beeps when I'm calling",
 * in 0.8 too): tools/sounds/make-sounds.py now makes it at -6 dBFS with
 * its 2nd and 3rd harmonics under it.
 *
 * The rules:
 *
 * - One tone at a time, and the ringtone wins: a call ringing at us while
 *   one of ours rings out plays the ringtone alone. Any other state --
 *   `connecting` on Answer, `active`, `ended`, `failed`, the card gone --
 *   stops it, and so do Decline and Hang up, which end the card at once
 *   (`Calls.reject`, `hangup`).
 * - Only the page that owns the calls plays: the main window. A window
 *   beside it, and the call window (whose calls are the main window's,
 *   mirrored), install none, so two open pages never ring twice.
 * - The notices' Sound switch (Settings, Notifications, Sound off:
 *   `notify_sound` '0') silences both, read at once when it changes, as
 *   it silences the notice sounds (`soundOn`). Neither a chat's mute nor
 *   our own Do not disturb does -- a muted contact's call still rings, as
 *   the shells ring it (push_mutes.rs).
 * - Android rings an incoming call itself: the shell's CallStyle
 *   notification on its "Incoming calls" channel plays the system ringtone
 *   (CallNotifier.kt, FLAG_INSISTENT), or IncomingCallActivity does with
 *   notifications off; and since 2026-11-21 it plays the ringback and the
 *   busy tone too, on the voice-call stream (CallCoordinator's CallTones,
 *   CallsShell's ToneGenerator), which the page's WebView media under the
 *   self-managed Telecom call was not heard over: so there the page plays
 *   nothing (`ring: false, ringback: false`).
 * - The page going (`pagehide`) stops the tone.
 *
 * A play the engine refuses (a browser's autoplay rule before any
 * gesture) is let go quietly.
 */

export type CallTone = 'ring' | 'ringback' | '';

/** Whether a call of ours that was going out (`before`) has ended declined (`now`): the busy tone, once. */
function declinedNow(before: Record<string, Call>, now: Record<string, Call>): boolean {
    for (const [key, c] of Object.entries(now)) {
        const was = before[key];
        if (c.direction !== 'outgoing' || c.state !== 'ended' || c.outcome !== 'declined') continue;
        if (was && (was.state === 'calling' || was.state === 'ringing')) return true;
    }
    return false;
}

/** The tone the calls ask for: the ringtone over the ringback, '' for none. */
export function callTone(calls: Record<string, Call>, ring = true, ringback = true): CallTone {
    let out: CallTone = '';
    for (const c of Object.values(calls)) {
        if (c.direction === 'incoming') {
            if (ring && c.state === 'ringing') return 'ring';
        } else if (ringback && (c.state === 'calling' || c.state === 'ringing')) {
            out = 'ringback';
        }
    }
    return out;
}

/** A tone's file. */
export function callToneUrl(tone: Exclude<CallTone, ''> | 'busy'): string {
    const name = tone === 'ring' ? 'ring.wav' : tone === 'busy' ? 'busy.wav' : 'ringback.wav';
    return `${import.meta.env.BASE_URL}sounds/${name}`;
}

export class CallSounds {
    readonly #store: Pick<Store, 'state' | 'settings'>;
    readonly #ring: boolean;
    readonly #ringback: boolean;
    readonly #players = new Map<string, HTMLAudioElement>();
    #playing: CallTone = '';
    /** The calls as the last update saw them, for a decline's busy tone. */
    #seen: Record<string, Call> = {};

    constructor(store: Pick<Store, 'state' | 'subscribe' | 'settings'>, opts: { ring: boolean; ringback?: boolean }) {
        this.#store = store;
        this.#ring = opts.ring;
        this.#ringback = opts.ringback ?? true;
        store.subscribe(() => this.#update());
        store.settings.subscribe((key) => {
            if (key === NOTIFY_SOUND) this.#update();
        });
        this.#update();
    }

    /** The tone playing now, '' for none. */
    get playing(): CallTone {
        return this.#playing;
    }

    /** Silence, as the page goes. */
    stop(): void {
        this.#play('');
        try {
            this.#players.get('busy')?.pause();
        } catch {
            // Nothing playing.
        }
    }

    #update(): void {
        const calls = this.#store.state.calls;
        const on = soundOn(this.#store);
        const tone = on ? callTone(calls, this.#ring, this.#ringback) : '';
        const busy = on && this.#ringback && calls !== this.#seen && declinedNow(this.#seen, calls);
        this.#seen = calls;
        this.#play(tone);
        // The busy tone, once, unless another call rings or rings out now.
        if (busy && !tone) this.#once('busy');
    }

    #once(name: 'busy'): void {
        try {
            let audio = this.#players.get(name);
            if (!audio) {
                audio = new Audio(callToneUrl(name));
                audio.loop = false;
                this.#players.set(name, audio);
            }
            audio.currentTime = 0;
            void audio.play()?.catch(() => undefined);
        } catch {
            // No audio here.
        }
    }

    #play(tone: CallTone): void {
        if (tone === this.#playing) return;
        const before = this.#playing;
        this.#playing = tone;
        if (before) {
            const audio = this.#players.get(before);
            try {
                audio?.pause();
                if (audio) audio.currentTime = 0;
            } catch {
                // Nothing playing to stop.
            }
        }
        if (!tone) return;
        try {
            let audio = this.#players.get(tone);
            if (!audio) {
                audio = new Audio(callToneUrl(tone));
                audio.loop = true;
                this.#players.set(tone, audio);
            }
            audio.currentTime = 0;
            void audio.play()?.catch(() => undefined);
        } catch {
            // No audio here: the call goes on all the same.
        }
    }
}

/**
 * The main window's call tones (boot.ts): `ring` and `ringback` false on
 * Android, whose shell rings an incoming call and plays the caller's tones
 * itself.
 */
export function installCallSounds(
    store: Store,
    opts: { ring: boolean; ringback?: boolean },
    win: Pick<Window, 'addEventListener'> | null = typeof window !== 'undefined' ? window : null,
): CallSounds {
    return store.feature('call-sounds', (s) => {
        const sounds = new CallSounds(s, opts);
        win?.addEventListener('pagehide', () => sounds.stop());
        return sounds;
    });
}
