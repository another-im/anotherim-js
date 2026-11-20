import type { Store } from './store.js';
import { Observable } from './observable.js';
import { accountsState, type AccountsState } from './accounts.js';
import { t } from '../i18n/index.js';

function bare(jid: string): string {
    const slash = jid.indexOf('/');
    return (slash < 0 ? jid : jid.slice(0, slash)).toLowerCase();
}

/**
 * What the corner bubble says when an account is not simply online: the
 * one summary the shell shows for every account together, as
 * `ConnectionNotice.qml` shows it in the Qt client.
 *
 * The rail already has a dot and a word per account; this is the louder
 * version for the moment it matters -- the connection is gone and the
 * session is counting down to its next try. The count comes from the
 * backend: `conn <State>` for `waiting` carries `retry_in` (ms, the
 * session's own backoff entry) and `attempt`, and a `pull` mid-wait
 * carries what is left. So the bubble never guesses the schedule; it
 * turns one deadline into seconds once a second.
 *
 * Priority when several accounts have something to say: a reconnect that
 * is waiting (the soonest deadline first), then one still connecting --
 * but only after it has been connecting for a moment, so the ordinary
 * start-up handshake does not flash a bubble -- then one the host has told
 * there is no network (`offline`: quiet, no countdown, no retry -- the
 * network's return is what ends it, LIVENESS.md §9), then a sign-in that
 * was refused. A disabled account has nothing to say: Disconnect in the
 * account menu (accounts.ts `disconnect`) is the user's own offline mode,
 * and that menu's Reconnect ends it.
 */
export type TroubleKind = 'reconnecting' | 'connecting' | 'offline' | 'auth-error';

export interface Trouble {
    kind: TroubleKind;
    /** The account the bubble is about. */
    acc: string;
    /** How many accounts have something to say, this one included. */
    count: number;
    /** Whole seconds until the next attempt, for `reconnecting`; 0 when due. */
    seconds: number;
    /** Consecutive failed attempts so far, as the session counts them. */
    attempt: number;
    /** The last failure's words, for the tooltip. */
    error: string;
    /**
     * For `auth-error`: the account has no password (nor OAuth) and the
     * server refused its only token, so typing nothing will fix it -- the
     * device must be linked again from a signed-in one (`conn <AuthError>`'s
     * `relink`).
     */
    relink: boolean;
    /**
     * For `auth-error`: no refusal of the credential, but libtacky giving up
     * after another session replaced this one three times within five
     * minutes (since 1.2.26, `<AuthError>` "stream error: conflict: …;
     * replaced by another session 3 times within 5 minutes: not
     * reconnecting", and `replaced` once libtacky sends the flag); it
     * connects again only when asked to (`reconnect`).
     */
    replaced: boolean;
}

/**
 * The words libtacky's `<AuthError>` carries when it stopped over sessions
 * replacing this one; they follow the stream error's own words, so they are
 * looked for anywhere in the message, not at its start.
 */
const REPLACED = 'replaced by another session';

/**
 * `conn <AuthError>` as the backend sends it after the FAST-only re-link
 * change: `relink` is true when the account holds no password or OAuth
 * token and its one token was refused; `replaced` (libtacky after 1.2.26)
 * when it stopped over sessions replacing this one. Typed here until the
 * generated API (`ConnAuthErrorEvent`) carries them after the backend bump.
 */
export type AuthErrorWithRelink = {
    acc?: string;
    message?: string;
    relink?: boolean | 0 | 1;
    replaced?: boolean | 0 | 1 | '0' | '1';
};

/** Whether an `<AuthError>` says sessions replacing this one, not a refusal: the flag when sent, else its words. */
export function isReplacedAuthError(a: AuthErrorWithRelink & { reason?: unknown }): boolean {
    // A Tcl backend's boolean may come as 1 or 0.
    if (a.replaced !== undefined && a.replaced !== null && String(a.replaced) !== '') return !!Number(a.replaced);
    return String(a.message ?? a.reason ?? '').toLowerCase().includes(REPLACED);
}

/** How long `connecting` must last before it is worth a bubble. */
export const CONNECTING_GRACE_MS = 2000;

const CONNECTING_STATES = new Set(['connecting', 'authenticating', 'binding']);

function num(v: unknown): number {
    const n = typeof v === 'number' ? v : Number(v);
    return Number.isFinite(n) ? n : 0;
}

export class Connectivity extends Observable {
    #store: Store;
    #accounts: AccountsState;
    /** The moment the scheduled attempt is due, per waiting account. */
    #retryAt = new Map<string, number>();
    #attempt = new Map<string, number>();
    #error = new Map<string, string>();
    /** When the account's current state (or handshake) began. */
    #since = new Map<string, number>();
    #lastState = new Map<string, string>();
    /** Accounts whose last sign-in was refused (<AuthError>), until the next attempt. */
    #refused = new Set<string>();
    /** Those of them that can only be linked again (`relink`). */
    #relink = new Set<string>();
    /** Those of them where libtacky stopped over sessions replacing this one. */
    #replaced = new Set<string>();
    #timer: ReturnType<typeof setInterval> | undefined;

    constructor(store: Store) {
        super();
        this.#store = store;
        this.#accounts = accountsState(store);
        this.#accounts.subscribe(() => this.#recompute());
        // Hidden stops the tick; shown again, the bubble reads the clock
        // at once and counts on if anything is still counting.
        if (typeof document !== 'undefined') document.addEventListener('visibilitychange', () => this.#recompute());
        const { backend } = store;
        backend.on('conn', 'State', (a) => {
            const acc = String(a.acc ?? '');
            const state = String(a.state ?? '');
            const now = Date.now();
            // One handshake is one wait: connecting, authenticating and
            // binding share the moment the connect began.
            const sameHandshake = CONNECTING_STATES.has(state) && CONNECTING_STATES.has(this.#lastState.get(acc) ?? '');
            if (!sameHandshake || !this.#since.has(acc)) this.#since.set(acc, now);
            this.#lastState.set(acc, state);
            // A new attempt of any kind supersedes a refusal; the
            // `disconnected` that follows an <AuthError> does not.
            if (state !== 'disconnected' && state !== 'suspended') {
                this.#refused.delete(acc);
                this.#relink.delete(acc);
                this.#replaced.delete(acc);
            }
            if (state === 'waiting') {
                this.#retryAt.set(acc, now + num(a.retry_in));
                if (a.attempt !== undefined) this.#attempt.set(acc, num(a.attempt));
            } else {
                this.#retryAt.delete(acc);
                if (state === 'connected') {
                    this.#attempt.delete(acc);
                    this.#error.delete(acc);
                }
            }
            this.#recompute();
        });
        for (const name of ['ConnError', 'AuthError'] as const) {
            backend.on('conn', name, (a) => {
                const acc = String(a.acc ?? '');
                const why = String(a.message ?? a.reason ?? a.condition ?? '');
                if (why) this.#error.set(acc, why);
                if (name === 'AuthError') {
                    this.#refused.add(acc);
                    // A Tcl backend's boolean may come as 1 or 0.
                    const relink = (a as AuthErrorWithRelink).relink;
                    if (relink !== undefined && !!Number(relink)) this.#relink.add(acc);
                    else this.#relink.delete(acc);
                    if (isReplacedAuthError(a as AuthErrorWithRelink)) this.#replaced.add(acc);
                    else this.#replaced.delete(acc);
                    this.#since.set(acc, Date.now());
                }
                this.#recompute();
            });
        }
        backend.on('account', 'Removed', (a) => {
            const acc = String(a.acc ?? '');
            for (const m of [this.#retryAt, this.#attempt, this.#error, this.#since, this.#lastState]) m.delete(acc);
            this.#refused.delete(acc);
            this.#relink.delete(acc);
            this.#replaced.delete(acc);
            this.#recompute();
        });
    }

    /** How many accounts have reported a state at all; the bubble names the account past one. */
    get accountsSeen(): number {
        return this.#since.size;
    }

    /** What the bubble shows, or null for nothing. */
    get trouble(): Trouble | null {
        const now = Date.now();
        let waiting: { acc: string; at: number } | null = null;
        let connecting: string | null = null;
        let offline: string | null = null;
        let refused: string | null = null;
        let count = 0;
        for (const [acc, since] of this.#since) {
            if (!this.#accounts.enabled(acc)) continue;
            const state = this.#accounts.connState(acc);
            if (state === 'waiting') {
                const at = this.#retryAt.get(acc) ?? now;
                if (!waiting || at < waiting.at) waiting = { acc, at };
                count++;
            } else if (CONNECTING_STATES.has(state)) {
                const held = now - since >= CONNECTING_GRACE_MS || (this.#attempt.get(acc) ?? 0) > 0;
                if (held) {
                    connecting ??= acc;
                    count++;
                }
            } else if (state === 'offline') {
                offline ??= acc;
                count++;
            } else if (state === 'auth-error' || (this.#refused.has(acc) && (state === 'disconnected' || state === ''))) {
                // tacky says <AuthError> and then `disconnected`, so the
                // state alone reads as a quiet offline; the refusal is
                // remembered until the next attempt.
                refused ??= acc;
                count++;
            }
        }
        const pick = (kind: TroubleKind, acc: string, at = now): Trouble => ({
            kind,
            acc,
            count,
            seconds: Math.max(0, Math.ceil((at - now) / 1000)),
            attempt: this.#attempt.get(acc) ?? 0,
            error: this.#error.get(acc) ?? '',
            relink: kind === 'auth-error' && this.#relink.has(acc),
            replaced: kind === 'auth-error' && this.#replaced.has(acc),
        });
        if (waiting) return pick('reconnecting', waiting.acc, waiting.at);
        if (connecting) return pick('connecting', connecting);
        if (offline) return pick('offline', offline);
        if (refused) return pick('auth-error', refused);
        return null;
    }

    /**
     * Try now rather than at the end of the wait. `conn network_changed` is
     * the session's own "the world may have changed" entry: a scheduled
     * reconnect dials at once with the backoff reset, a live connection is
     * probed, and anything else is left alone.
     */
    retryNow(acc: string): void {
        this.#store.api.connNetworkChanged(acc);
    }

    /**
     * Connect again after libtacky stopped over sessions replacing this one:
     * it does so only when asked, and `account enable` is that ask (the
     * account's settings again, then a connect). The stop is forgotten with
     * the attempt's first state.
     */
    reconnect(acc: string): void {
        this.#store.api.accountEnable(acc);
    }

    /** Whether the account's last refusal said it can only be linked again. */
    needsRelink(acc: string): boolean {
        return this.#relink.has(acc);
    }

    /**
     * Link the device again with a code from a signed-in device (the
     * `xmpp:…?login;token=…` link): `account add_from_uri` takes the
     * account's JID again and replaces its token, and `signInFromUri`'s
     * `account enable` connects with it. The refusal is forgotten at once;
     * the connect's own states say what happens next. Rejects with the
     * backend's words, and when the code is for another account.
     */
    async relink(acc: string, uri: string, linkJid: string): Promise<void> {
        if (bare(linkJid) !== bare(acc)) {
            throw new Error(t('That code is for {jid}, not {account}.', { jid: bare(linkJid), account: acc }));
        }
        await this.#store.signInFromUri(uri);
        this.#refused.delete(acc);
        this.#relink.delete(acc);
        this.#recompute();
    }

    /**
     * Whether a second's passing can change what the bubble says: a wait
     * whose deadline is still ahead (the countdown), or a first connect
     * still inside its grace (the moment it turns into a bubble). Nothing
     * counts while the window is hidden -- a countdown nobody sees is a
     * wake-up a second for nothing on an offline laptop (review 2026-11-08
     * J5); `visibilitychange` recomputes when it shows again.
     */
    #ticking(): boolean {
        if (typeof document !== 'undefined' && document.hidden) return false;
        const now = Date.now();
        for (const [acc, since] of this.#since) {
            if (!this.#accounts.enabled(acc)) continue;
            const state = this.#accounts.connState(acc);
            if (state === 'waiting' && (this.#retryAt.get(acc) ?? 0) > now) return true;
            if (CONNECTING_STATES.has(state) && (this.#attempt.get(acc) ?? 0) === 0 && now - since < CONNECTING_GRACE_MS) {
                return true;
            }
        }
        return false;
    }

    #recompute(): void {
        const tick = this.#ticking();
        if (tick && this.#timer === undefined) {
            this.#timer = setInterval(() => this.#recompute(), 1000);
        } else if (!tick && this.#timer !== undefined) {
            clearInterval(this.#timer);
            this.#timer = undefined;
        }
        this.changed();
    }
}

export function connectivity(store: Store): Connectivity {
    return store.feature('connectivity', (s) => new Connectivity(s));
}
