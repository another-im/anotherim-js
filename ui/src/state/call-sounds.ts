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
 *   incoming), louder than the ringback.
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
 *   notifications off; so there the page plays only the ringback
 *   (`ring: false`), which the shell has none of.
 * - The page going (`pagehide`) stops the tone.
 *
 * A play the engine refuses (a browser's autoplay rule before any
 * gesture) is let go quietly.
 */

export type CallTone = 'ring' | 'ringback' | '';

/** The tone the calls ask for: the ringtone over the ringback, '' for none. */
export function callTone(calls: Record<string, Call>, ring = true): CallTone {
    let out: CallTone = '';
    for (const c of Object.values(calls)) {
        if (c.direction === 'incoming') {
            if (ring && c.state === 'ringing') return 'ring';
        } else if (c.state === 'calling' || c.state === 'ringing') {
            out = 'ringback';
        }
    }
    return out;
}

/** A tone's file. */
export function callToneUrl(tone: Exclude<CallTone, ''>): string {
    return `${import.meta.env.BASE_URL}sounds/${tone === 'ring' ? 'ring.wav' : 'ringback.wav'}`;
}

export class CallSounds {
    readonly #store: Pick<Store, 'state' | 'settings'>;
    readonly #ring: boolean;
    readonly #players = new Map<string, HTMLAudioElement>();
    #playing: CallTone = '';

    constructor(store: Pick<Store, 'state' | 'subscribe' | 'settings'>, opts: { ring: boolean }) {
        this.#store = store;
        this.#ring = opts.ring;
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
    }

    #update(): void {
        this.#play(soundOn(this.#store) ? callTone(this.#store.state.calls, this.#ring) : '');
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
 * The main window's call tones (boot.ts): `ring` false on Android, whose
 * shell rings an incoming call itself.
 */
export function installCallSounds(
    store: Store,
    opts: { ring: boolean },
    win: Pick<Window, 'addEventListener'> | null = typeof window !== 'undefined' ? window : null,
): CallSounds {
    return store.feature('call-sounds', (s) => {
        const sounds = new CallSounds(s, opts);
        win?.addEventListener('pagehide', () => sounds.stop());
        return sounds;
    });
}
