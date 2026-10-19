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

/** Seconds after which a prompt that never answered is let go of when the page comes back. */
const ABANDONED = 60;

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
    /** When the prompt went up (s), to let go of one that never answered. */
    #askedAt = 0;
    /** The gate went down since the prompt was last put up by itself. */
    #promptDue = false;
    /** Down for a call answered over the phone's lock screen, whatever the switch says. */
    #forced = false;
    /** The storage gate's presence prompt answered and its unlock is out (`expectGrant`). */
    #grantPending = false;
    /** The person's last key, tap or pointer move on the page (s). */
    #activeAt = now();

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

    /**
     * Whether the device has a lock to ask for: false only when the system
     * said none is set up; null until it answered, or when it could not be
     * asked -- which is not "none", so a lock switched on stays on.
     */
    get available(): boolean | null {
        return this.#available;
    }

    /** The switch, as stored. */
    get on(): boolean {
        return this.#on;
    }

    /**
     * The lock guards the app here: switched on, on a device that has not
     * said it has no lock. One that could not be asked keeps the gate down,
     * with Unlock trying the prompt, rather than opening by an error.
     */
    get active(): boolean {
        return this.#on && this.#available !== false;
    }

    /** The gate is down: only while the lock is active, or forced on a device with a lock to lift it. */
    get locked(): boolean {
        return this.#locked && (this.active || (this.#forced && this.#available !== false));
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
        this.#available = this.#system
            ? await this.#system.available().catch((err: unknown) => {
                  console.warn('anotherim: the system lock could not be asked whether it is there', err);
                  return null;
              })
            : false;
        // Only a stored value counts: a text, not empty.
        const stored = (v: unknown) => typeof v === 'string' && v !== '';
        const hadPin = stored(old[0]);
        // The old PIN goes once the system has answered either way; not on an
        // error, which says nothing about what can take its place.
        if (this.#available !== null) {
            OLD_KEYS.forEach((k, i) => {
                if (stored(old[i])) this.#store.settings.set(k, '');
            });
        }
        if (hadPin && on !== '1' && this.#available === true) {
            // Whoever had a PIN keeps a lock: the system's.
            this.#store.settings.set(ON_KEY, '1');
            this.#apply(ON_KEY, '1', true);
        } else {
            this.#apply(ON_KEY, on ?? '', true);
            // No lock to put in its place: said once, not left to be found.
            if (hadPin && this.#available === false) void this.#pinGone();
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
        if (ok) {
            this.#forced = false;
            this.#setLocked(false);
        }
        return ok;
    }

    /**
     * The messages were just opened by the presence key (the split-vault
     * design, 2026-10-20): the storage gate's prompt -- Touch ID, Windows
     * Hello, BiometricPrompt -- was the person proving it is them, so the
     * app lock takes that answer as its own and does not put the same prompt
     * up a second time. Lifts a gate that is down, forced one included, and
     * settles the start's lock before the stored switch comes to light (the
     * gate calls this before the store opens, while `refresh` runs after).
     * The lock after time away is untouched: it comes back as before.
     */
    grantFromStore(): void {
        this.#grantPending = false;
        this.#startupDone = true;
        this.#forced = false;
        this.#promptDue = false;
        this.#hiddenAt = 0;
        this.#activeAt = now();
        this.#setError('');
        this.#setLocked(false);
    }

    /**
     * The presence prompt said yes and the unlock it opens is on its way
     * (the review of 2026-10-20, finding 1): marked before the request is
     * sent, because the backend's `<Unlocked>` comes before its reply -- on
     * Android before the bridge even answers -- and the store opening runs
     * `refresh`, whose stored switch would put the start's lock down and
     * its own prompt up before `grantFromStore` lands. While it is out the
     * start's lock waits; `grantFromStore` settles it, `dropGrant` lets it
     * fall as it would have.
     */
    expectGrant(): void {
        this.#grantPending = true;
    }

    /**
     * The unlock the presence prompt was for did not happen: the start's
     * lock is what it would have been, down if the stored switch already
     * came to light meanwhile.
     */
    dropGrant(): void {
        if (!this.#grantPending) return;
        this.#grantPending = false;
        if (this.#known && this.#on && !this.#startupDone) {
            this.#startupDone = true;
            this.#setLocked(true);
        }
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
        if (on && this.#available === false) return false;
        if (this.#available !== false) {
            const ok = await this.#ask(on ? t('Turn on the app lock') : t('Turn off the app lock'));
            if (!ok) return false;
            // It answered as the owner: there is a lock.
            this.#available = true;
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

    /**
     * A call was answered while the phone was locked, so the app shows over
     * the lock screen (the 2026-10-13 review): the gate goes down at once,
     * whatever the timeout and even with the switch off, as long as the
     * device has a lock to lift it with. The call itself stays in reach from
     * its notification.
     */
    lockOverLockScreen(): void {
        if (this.#available === false) return;
        this.#forced = true;
        this.lock();
    }

    /**
     * The page went out of sight. Counted even while a prompt is up (it may
     * be the person leaving with it up), but no lock then: the prompt may be
     * what hid the page, and its answer settles it (`#ask`).
     */
    suspended(): void {
        if (!this.#hiddenAt) this.#hiddenAt = now();
        if (!this.#asking && this.active && this.#timeout === 0) this.lock();
    }

    /** The page came back: locked if it was away long enough, unless a prompt is still to answer for it. */
    resumed(): void {
        if (this.#asking) {
            // A prompt that never answered (a shell that lost it) is let go of,
            // so Unlock can ask again; one still up is left to answer.
            if (now() - this.#askedAt >= ABANDONED) this.#letGo();
            else return;
        }
        this.#away();
    }

    /** The person touched the page: a key, a tap, the pointer. */
    activity(): void {
        this.#activeAt = now();
    }

    /**
     * A window left in sight with nobody at it relocks as one put away does
     * (the 2026-10-13 review: "time away" was only the page being hidden):
     * the shell's tick asks, and the timeout counts from the last activity.
     * Not for "lock on leaving" (0) or "only at start" (-1), nor while a
     * prompt is up.
     */
    idle(): void {
        if (this.#asking || !this.active || this.locked || this.#timeout <= 0) return;
        if (now() - this.#activeAt >= this.#timeout) this.lock();
    }

    /** Lock if the page was out of sight for the timeout, and start counting afresh. */
    #away(): void {
        const since = this.#hiddenAt;
        this.#hiddenAt = 0;
        if (!since || !this.active || this.#timeout < 0) return;
        if (now() - since >= this.#timeout) this.lock();
    }

    #letGo(): void {
        this.#asking = false;
        this.changed();
    }

    /** The old PIN removed with nothing in its place: said once. */
    async #pinGone(): Promise<void> {
        await this.#store.ui.confirm({
            title: t('Your PIN is gone'),
            text: t("another.im no longer keeps a PIN of its own; the app lock is the device's lock, and this device has none another.im can ask for. Lock your device's screen instead."),
            confirm: t('OK'),
        });
    }

    async #ask(reason: string): Promise<boolean> {
        if (this.#asking || !this.#system) return false;
        this.#asking = true;
        this.#askedAt = now();
        this.#setError('');
        this.changed();
        let answer: string;
        try {
            answer = await this.#system.ask(reason);
        } catch (err) {
            answer = `error:${err instanceof Error ? err.message : String(err)}`;
        }
        this.#asking = false;
        if (answer === '') {
            // Whatever hid the page while the prompt was up was the prompt.
            this.#hiddenAt = 0;
            this.#activeAt = now();
            this.changed();
            return true;
        }
        // Not the owner, and the page went away meanwhile: the person may
        // have left with the prompt up, so the time away counts -- at once
        // for "lock on leaving", else when the page is seen again.
        if (this.#hiddenAt) {
            if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
                if (this.active && this.#timeout === 0) this.lock();
            } else {
                this.#away();
            }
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
                // reader turned on just now is not that, nor a start whose
                // presence prompt has just answered for it (`expectGrant`).
                if (fromStore && on && !this.#startupDone && !this.#grantPending) {
                    this.#startupDone = true;
                    this.#setLocked(true);
                }
                if (!on && !this.#forced) this.#locked = false;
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
