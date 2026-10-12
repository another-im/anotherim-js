import type { Store } from './store.js';
import { Observable } from './observable.js';
import { systemLock, type SystemLock, type SystemLockKind } from './system-lock.js';
import { t } from '../i18n/index.js';

/** On ('1') or off: the system's lock asked for at start and after time away. */
const ON_KEY = 'app_lock_system';
const TIMEOUT_KEY = 'app_lock_timeout';

/*
 * The app's own PIN that came before (a PBKDF2 hash with its failure count
 * and retry time, in the setting table). A six-digit PIN hashed beside the
 * data is a million guesses away for anyone holding a copy of the store,
 * whatever waits the app makes, so it is wiped wherever it is found, and the
 * system's lock takes its place where the device has one.
 */
const OLD_KEYS = ['app_lock_pin', 'app_lock_biometrics', 'app_lock_failures', 'app_lock_retry_at'] as const;

export const DEFAULT_TIMEOUT = 300;

const now = () => Math.floor(Date.now() / 1000);

/**
 * The app lock: the system's "confirm it's you" (`state/system-lock.ts`) in
 * front of the app at startup and again after time away. The phone or the
 * computer counts the tries and makes the waits; the app keeps no secret, so
 * the lock is a gate over the screen and not a key -- the bytes on disk are
 * the store's encryption's business.
 *
 * Where the device has no lock to ask for (Linux, a browser, a phone with no
 * screen lock) there is no gate: a lock that cannot be lifted would only
 * shut the owner out, and anyone at such a device is in already.
 *
 * "Time away" is the page being hidden (`visibilitychange`): the browser's
 * nearest thing to the app leaving the foreground. The prompt itself may hide
 * the page on a phone, so nothing is counted while it is up.
 */
export class AppLock extends Observable {
    #store: Store;
    #system: SystemLock | null;
    #available: boolean | null = null;
    #on = false;
    #timeout = DEFAULT_TIMEOUT;
    #error = '';
    #known = false;
    #locked = false;
    /** The startup lock happens once per page, when the stored switch first comes to light. */
    #startupDone = false;
    #hiddenAt = 0;
    #asking = false;
    /** The gate went down since the prompt was last put up by itself. */
    #promptDue = false;

    /** A test's system lock; else this device's is looked up at each `refresh`. */
    #given: boolean;

    /** `system`: a test's; else this device's, or null where there is none. */
    constructor(store: Store, system: SystemLock | null | undefined = undefined) {
        super();
        this.#store = store;
        this.#given = system !== undefined;
        this.#system = system === undefined ? systemLock() : system;
        if (!this.#system) this.#available = false;
        store.settings.subscribe((key, value) => this.#apply(key, value, true));
    }

    /** The settings and the system have answered, so `locked` is a fact and not a default. */
    get known(): boolean {
        return this.#known;
    }

    /** Which system's lock this device asks for; null when none. */
    get kind(): SystemLockKind {
        return this.#system?.kind ?? null;
    }

    /** Whether the device has a lock to ask for; null until it answered. */
    get available(): boolean | null {
        return this.#available;
    }

    /** The switch, as stored. */
    get on(): boolean {
        return this.#on;
    }

    /** The lock guards the app here: switched on, on a device that can ask. */
    get active(): boolean {
        return this.#on && this.#available === true;
    }

    /** The gate is down. Only ever true while the lock is active. */
    get locked(): boolean {
        return this.#locked && this.active;
    }

    /** Seconds away before the gate comes back: 0 at once, -1 only at start. */
    get timeoutSeconds(): number {
        return this.#timeout;
    }

    /** The system's prompt is up. */
    get asking(): boolean {
        return this.#asking;
    }

    /** Why the last prompt did not unlock, '' when it did or was cancelled. */
    get error(): string {
        return this.#error;
    }

    /**
     * Read the switch and the timeout, wipe the old PIN, and ask the system
     * whether it has a lock. Nothing announces the settings, so whoever needs
     * them asks -- once the storage gate has cleared, since `setting` is not
     * there to answer before. A key that errors counts as answered empty.
     */
    async refresh(): Promise<void> {
        const read = (k: string) => this.#store.settings.read(k).catch(() => '');
        const [on, timeout, ...old] = await Promise.all([read(ON_KEY), read(TIMEOUT_KEY), ...OLD_KEYS.map(read)]);
        // Looked up again: the shell's bridge may come after the page, as
        // state/encryption-offer.ts reads it afresh for the same reason.
        if (!this.#given) this.#system = systemLock();
        this.#available = this.#system ? await this.#system.available().catch(() => false) : false;
        const hadPin = (old[0] ?? '') !== '';
        OLD_KEYS.forEach((k, i) => {
            if ((old[i] ?? '') !== '') this.#store.settings.set(k, '');
        });
        // Whoever had a PIN keeps a lock: the system's, where there is one.
        if (hadPin && on !== '1' && this.#available) {
            this.#store.settings.set(ON_KEY, '1');
            this.#apply(ON_KEY, '1', true);
        } else {
            this.#apply(ON_KEY, on ?? '', true);
        }
        this.#apply(TIMEOUT_KEY, timeout ?? '', true);
        if (!this.#known) {
            this.#known = true;
            this.changed();
        }
    }

    /**
     * Put the system's prompt up, and lift the gate when it says it was the
     * owner. A cancel leaves the gate down without a word; anything else is
     * said on the lock screen. One prompt at a time.
     */
    async unlock(): Promise<boolean> {
        if (!this.locked) return true;
        const ok = await this.#ask(t('Unlock another.im'));
        if (ok) this.#setLocked(false);
        return ok;
    }

    /**
     * The gate's own prompt, once per lock: the lock screen calls it when it
     * comes up, so the owner meets the fingerprint and not a button.
     */
    promptOnce(): void {
        if (!this.#promptDue || !this.locked) return;
        this.#promptDue = false;
        void this.unlock();
    }

    /** Switch the lock on or off; the system's prompt first, so a switch nobody can lift is never stored. */
    async setOn(on: boolean): Promise<boolean> {
        if (on === this.#on) return true;
        if (on && !this.#available) return false;
        if (this.#available) {
            const ok = await this.#ask(on ? t('Turn on the app lock') : t('Turn off the app lock'));
            if (!ok) return false;
        }
        // The store echoes the write back as <Changed>; that echo is not a
        // startup, and must not lock the person standing in Preferences.
        this.#startupDone = true;
        this.#write(ON_KEY, on ? '1' : '');
        return true;
    }

    setTimeoutSeconds(seconds: number): void {
        this.#write(TIMEOUT_KEY, String(seconds));
    }

    lock(): void {
        this.#setError('');
        this.#setLocked(true);
    }

    /** The page went out of sight. */
    suspended(): void {
        if (this.#asking) return;
        if (!this.#hiddenAt) this.#hiddenAt = now();
        if (this.active && this.#timeout === 0) this.lock();
    }

    /** The page came back. */
    resumed(): void {
        const since = this.#hiddenAt;
        this.#hiddenAt = 0;
        if (this.#asking || !since || !this.active || this.#timeout < 0) return;
        if (now() - since >= this.#timeout) this.lock();
    }

    async #ask(reason: string): Promise<boolean> {
        if (this.#asking || !this.#system) return false;
        this.#asking = true;
        this.#setError('');
        this.changed();
        let answer: string;
        try {
            answer = await this.#system.ask(reason);
        } catch (err) {
            answer = `error:${err instanceof Error ? err.message : String(err)}`;
        }
        this.#asking = false;
        // Whatever hid the page while the prompt was up was the prompt.
        this.#hiddenAt = 0;
        if (answer === '') {
            this.changed();
            return true;
        }
        if (answer === 'cancelled' || answer === 'busy') this.changed();
        else this.#setError(answer.replace(/^error:/, '') || t('The system did not confirm it was you.'));
        return false;
    }

    #apply(key: string, value: string, fromStore: boolean): void {
        switch (key) {
            case ON_KEY: {
                const on = value === '1';
                const was = this.#on;
                this.#on = on;
                // The one-time startup lock: the switch coming to light on for
                // the first time in this page puts the gate down. A switch the
                // reader turned on just now is not that.
                if (fromStore && on && !this.#startupDone) {
                    this.#startupDone = true;
                    this.#setLocked(true);
                }
                if (!on) this.#locked = false;
                if (on !== was) this.changed();
                return;
            }
            case TIMEOUT_KEY: {
                const t = value === '' || !/^-?[0-9]+$/.test(value) ? DEFAULT_TIMEOUT : Number(value);
                if (t === this.#timeout) return;
                this.#timeout = t;
                this.changed();
                return;
            }
            default:
                return;
        }
    }

    #write(key: string, value: string): void {
        // Applied at once; <Changed> confirms, and the cache drops the echo.
        this.#store.settings.set(key, value);
        this.#apply(key, value, false);
    }

    #setLocked(locked: boolean): void {
        if (locked === this.#locked) return;
        this.#locked = locked;
        if (locked) this.#promptDue = true;
        this.changed();
    }

    #setError(error: string): void {
        if (error === this.#error) return;
        this.#error = error;
        this.changed();
    }
}

/** The store's lock; `system` stands in for the device's on first use (a test's). */
export function appLock(store: Store, system?: SystemLock | null): AppLock {
    return store.feature('app-lock', (s) => new AppLock(s, system));
}
