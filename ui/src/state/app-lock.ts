import type { Store } from './store.js';
import { Observable } from './observable.js';
import { t, tn } from '../i18n/index.js';

/*
 * The setting keys, and the record format, exactly as `AppLock.cpp` has them:
 * both clients can open one profile, so a PIN set in one is the PIN of the
 * other.
 */
const PIN_KEY = 'app_lock_pin';
const TIMEOUT_KEY = 'app_lock_timeout';
const BIOMETRICS_KEY = 'app_lock_biometrics';
const FAILURES_KEY = 'app_lock_failures';
const RETRY_KEY = 'app_lock_retry_at';
const ALGORITHM = 'pbkdf2-sha256';

export const PIN_LENGTH = 6;
export const DEFAULT_TIMEOUT = 300;
export const FREE_ATTEMPTS = 3;
export const FIRST_WAIT = 30;
export const MAX_WAIT = 15 * 60;
export const ITERATIONS = 100_000;

/** "" when the code is acceptable, else why not (`AppLock::strengthProblem`). */
export function strengthProblem(pin: string): string {
    if (pin.length !== PIN_LENGTH) return t('The PIN must be {n} digits long.', { n: PIN_LENGTH });
    if (!/^[0-9]+$/.test(pin)) return t('The PIN may contain digits only.');
    /*
     * The rules behind the Eesti app's blacklist rather than the list itself
     * (000000 ... 999999, 123456), so 654321 and 012345 are caught too, and
     * runs wrap: 890123 is as guessable as 123456.
     */
    let same = true;
    let up = true;
    let down = true;
    for (let i = 1; i < pin.length; i++) {
        const prev = Number(pin[i - 1]);
        const cur = Number(pin[i]);
        if (cur !== prev) same = false;
        if (cur !== (prev + 1) % 10) up = false;
        if (cur !== (prev + 9) % 10) down = false;
    }
    if (same || up || down) return t('Please choose a less predictable PIN.');
    return '';
}

/**
 * How long to wait after this many consecutive misses, in seconds: three are
 * free, then 30 s doubling per miss, capped at 15 minutes.
 */
export function waitAfter(failures: number): number {
    if (failures < FREE_ATTEMPTS) return 0;
    let wait = FIRST_WAIT;
    for (let i = FREE_ATTEMPTS; i < failures && wait < MAX_WAIT; i++) wait *= 2;
    return Math.min(wait, MAX_WAIT);
}

/** WebCrypto, which WebKitGTK exposes only in a secure context. */
function subtle(): SubtleCrypto {
    const s = globalThis.crypto?.subtle;
    if (!s) throw new Error('This page cannot hash a PIN here: it needs a secure context (https or the desktop app).');
    return s;
}

/** Whether a PIN can be set or checked in this page at all. */
export function pinSupported(): boolean {
    return !!globalThis.crypto?.subtle;
}

async function derive(pin: string, salt: Uint8Array<ArrayBuffer>, iterations: number): Promise<Uint8Array> {
    const s = subtle();
    const key = await s.importKey('raw', new TextEncoder().encode(pin), 'PBKDF2', false, ['deriveBits']);
    const bits = await s.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, key, 256);
    return new Uint8Array(bits);
}

function toBase64(bytes: Uint8Array): string {
    let bin = '';
    for (const b of bytes) bin += String.fromCharCode(b);
    return btoa(bin);
}

function fromBase64(text: string): Uint8Array<ArrayBuffer> | null {
    try {
        const bin = atob(text);
        const out = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
        return out;
    } catch {
        return null;
    }
}

/** `pbkdf2-sha256$<iterations>$<b64 salt>$<b64 key(32)>`, as `AppLock::makeRecord`. */
export async function makeRecord(pin: string, salt: Uint8Array<ArrayBuffer>, iterations: number): Promise<string> {
    const key = await derive(pin, salt, iterations);
    return `${ALGORITHM}$${iterations}$${toBase64(salt)}$${toBase64(key)}`;
}

/**
 * Whether a PIN opens a record, as `AppLock::matchesRecord`: the shape is
 * checked first and a record under 1000 iterations is refused, then the
 * keys compared in constant time -- every byte, whatever the first
 * mismatch, so the time taken says nothing about where they diverged.
 */
export async function matchesRecord(pin: string, record: string): Promise<boolean> {
    const parts = record.split('$');
    if (parts.length !== 4 || parts[0] !== ALGORITHM) return false;
    const iterations = Number(parts[1]);
    if (!/^[0-9]+$/.test(parts[1] ?? '') || iterations < 1000) return false;
    const salt = fromBase64(parts[2] ?? '');
    const want = fromBase64(parts[3] ?? '');
    if (!salt || !salt.length || !want || want.length !== 32) return false;
    const got = await derive(pin, salt, iterations);
    let diff = 0;
    for (let i = 0; i < want.length; i++) diff |= (got[i] ?? 0) ^ (want[i] ?? 0);
    return diff === 0;
}

const now = () => Math.floor(Date.now() / 1000);

/**
 * The app lock: a six-digit PIN in front of the app at startup and again
 * after time away -- the web twin of `AppLock`.
 *
 * The PIN is a gate and not a key. It protects the screen, not the bytes on
 * disk (that is the storage passphrase's business), so a salted PBKDF2 hash
 * in tacky's setting table is enough, and it follows the store's own
 * encryption. The failure count and the retry time are stored beside it, so
 * reloading the page does not reset the wait.
 *
 * "Time away" is the page being hidden (`visibilitychange`): the browser's
 * nearest thing to the app leaving the foreground. There is no biometric
 * unlock in a browser; `app_lock_biometrics` is only ever cleared here.
 */
export class AppLock extends Observable {
    #store: Store;
    #record = '';
    #timeout = DEFAULT_TIMEOUT;
    #failures = 0;
    #retryAt = 0;
    #error = '';
    #known = false;
    #locked = false;
    /** The startup lock happens once per page, when a stored PIN first comes to light. */
    #startupDone = false;
    #hiddenAt = 0;
    #checking = false;
    #tick: ReturnType<typeof setInterval> | undefined;

    constructor(store: Store) {
        super();
        this.#store = store;
        store.settings.subscribe((key, value) => this.#apply(key, value, true));
    }

    /** The stored settings have answered, so `pinSet` is a fact and not a default. */
    get known(): boolean {
        return this.#known;
    }

    get pinSet(): boolean {
        return this.#record !== '';
    }

    /** The gate is down. Only ever true while a PIN is set. */
    get locked(): boolean {
        return this.#locked;
    }

    /** Seconds away before the gate comes back: 0 at once, -1 only at start. */
    get timeoutSeconds(): number {
        return this.#timeout;
    }

    get failures(): number {
        return this.#failures;
    }

    /** Seconds until the next entry is accepted; 0 when none stands. */
    get retryAfter(): number {
        if (!this.#retryAt) return 0;
        return Math.max(0, this.#retryAt - now());
    }

    /** The last refusal, verbatim for the lock screen. */
    get error(): string {
        return this.#error;
    }

    /** A verify is being worked out (100 000 rounds take a moment). */
    get checking(): boolean {
        return this.#checking;
    }

    /**
     * Read the five keys. Nothing announces them, so whoever needs them asks
     * -- once the storage gate has cleared, since `setting` is not there to
     * answer before. A key that errors counts as answered with its default.
     */
    async refresh(): Promise<void> {
        const keys = [PIN_KEY, TIMEOUT_KEY, BIOMETRICS_KEY, FAILURES_KEY, RETRY_KEY];
        const values = await Promise.all(keys.map((k) => this.#store.settings.read(k).catch(() => '')));
        keys.forEach((k, i) => this.#apply(k, values[i] ?? '', true));
        if (!this.#known) {
            this.#known = true;
            this.changed();
        }
    }

    strengthProblem(pin: string): string {
        return strengthProblem(pin);
    }

    /**
     * Accept the code and lift the gate, or refuse it and count the miss.
     * Refused outright, and not counted, while a wait is running or another
     * code is still being checked -- guesses fired side by side would
     * otherwise all be worked out before the first miss started the wait.
     */
    async verify(pin: string): Promise<boolean> {
        if (!this.pinSet) {
            this.#setLocked(false);
            return true;
        }
        if (this.#checking) return false;
        if (this.retryAfter > 0) {
            this.#setError(t('Try again in {wait}.', { wait: seconds(this.retryAfter) }));
            return false;
        }
        this.#checking = true;
        this.changed();
        let ok = false;
        try {
            ok = await matchesRecord(pin, this.#record);
        } catch (err) {
            this.#checking = false;
            this.#setError(err instanceof Error ? err.message : String(err));
            return false;
        }
        this.#checking = false;
        if (ok) {
            if (this.#failures !== 0 || this.#retryAt !== 0) this.#setFailures(0, 0);
            this.#setError('');
            this.#setLocked(false);
            return true;
        }
        const failures = this.#failures + 1;
        const wait = waitAfter(failures);
        const retryAt = wait ? now() + wait : 0;
        this.#setFailures(failures, retryAt);
        if (retryAt) {
            this.#setError(t('Wrong PIN. Try again in {wait}.', { wait: seconds(this.retryAfter) }));
            this.#startTick();
        } else {
            this.#setError(t('Wrong PIN.'));
        }
        return false;
    }

    /** Store a new code (already checked by `strengthProblem`) and lift the gate. */
    async setPin(pin: string): Promise<void> {
        // The store echoes the write back as <Changed>; that echo is not a
        // startup, and must not lock the person standing in the setup sheet.
        this.#startupDone = true;
        const salt = crypto.getRandomValues(new Uint8Array(16));
        this.#write(PIN_KEY, await makeRecord(pin, salt, ITERATIONS));
        if (this.#failures !== 0 || this.#retryAt !== 0) this.#setFailures(0, 0);
        this.#setError('');
        this.#setLocked(false);
    }

    /** Drop the code, and the biometric permission and the failure count with it. */
    clearPin(): void {
        this.#write(PIN_KEY, '');
        this.#write(BIOMETRICS_KEY, '0');
        this.#setFailures(0, 0);
        this.#setError('');
        this.#setLocked(false);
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
        if (!this.#hiddenAt) this.#hiddenAt = now();
        if (this.pinSet && this.#timeout === 0) this.lock();
    }

    /** The page came back. */
    resumed(): void {
        const since = this.#hiddenAt;
        this.#hiddenAt = 0;
        if (!since || !this.pinSet || this.#timeout < 0) return;
        if (now() - since >= this.#timeout) this.lock();
    }

    #apply(key: string, value: string, fromStore: boolean): void {
        switch (key) {
            case PIN_KEY: {
                // `Settings.set` reports our own writes back through the same
                // listener as a stored value; `#startupDone` is what keeps
                // that echo from counting as a startup.
                this.#record = value;
                // The one-time startup lock: a stored PIN coming to light for
                // the first time in this page puts the gate down. A PIN the
                // reader set just now is not that.
                if (fromStore && this.pinSet && !this.#startupDone) {
                    this.#startupDone = true;
                    this.#locked = true;
                }
                if (!this.pinSet) this.#locked = false;
                this.changed();
                return;
            }
            case TIMEOUT_KEY: {
                const t = value === '' || !/^-?[0-9]+$/.test(value) ? DEFAULT_TIMEOUT : Number(value);
                if (t === this.#timeout) return;
                this.#timeout = t;
                this.changed();
                return;
            }
            case FAILURES_KEY: {
                const n = Number(value) || 0;
                if (n === this.#failures) return;
                this.#failures = n;
                this.changed();
                return;
            }
            case RETRY_KEY: {
                const at = Number(value) || 0;
                if (at === this.#retryAt) return;
                this.#retryAt = at;
                if (this.retryAfter > 0) this.#startTick();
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

    #setFailures(failures: number, retryAt: number): void {
        this.#write(FAILURES_KEY, String(failures));
        this.#write(RETRY_KEY, retryAt ? String(retryAt) : '');
    }

    #setLocked(locked: boolean): void {
        const next = locked && this.pinSet;
        if (next === this.#locked) return;
        this.#locked = next;
        this.changed();
    }

    #setError(error: string): void {
        if (error === this.#error) return;
        this.#error = error;
        this.changed();
    }

    /** Redraw the countdown each second, and clear the refusal when it ends. */
    #startTick(): void {
        if (this.#tick) return;
        this.#tick = setInterval(() => {
            if (this.retryAfter === 0) {
                clearInterval(this.#tick);
                this.#tick = undefined;
                this.#error = '';
            }
            this.changed();
        }, 1000);
    }
}

function seconds(n: number): string {
    return tn('{n} second', '{n} seconds', n);
}

export function appLock(store: Store): AppLock {
    return store.feature('app-lock', (s) => new AppLock(s));
}
