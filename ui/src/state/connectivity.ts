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
 * version for what the user must act on or know. A reconnect -- waiting
 * for its next try or still connecting -- says nothing here (the user,
 * 2026-11-22: "please remove 'reconnecting' alert box"): the rail's dot
 * carries it, and the session retries on its own.
 *
 * Priority when several accounts have something to say: one the host has
 * told there is no network (`offline`: quiet, no retry -- the network's
 * return is what ends it, LIVENESS.md §9), then a sign-in that was
 * refused. A disabled account has nothing to say: Disconnect in the
 * account menu (accounts.ts `disconnect`) is the user's own offline mode,
 * and that menu's Reconnect ends it.
 */
export type TroubleKind = 'offline' | 'auth-error';

export interface Trouble {
    kind: TroubleKind;
    /** The account the bubble is about. */
    acc: string;
    /** How many accounts have something to say, this one included. */
    count: number;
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

export class Connectivity extends Observable {
    #store: Store;
    #accounts: AccountsState;
    #error = new Map<string, string>();
    /** The accounts that have reported a state. */
    #seen = new Set<string>();
    /** Accounts whose last sign-in was refused (<AuthError>), until the next attempt. */
    #refused = new Set<string>();
    /** Those of them that can only be linked again (`relink`). */
    #relink = new Set<string>();
    /** Those of them where libtacky stopped over sessions replacing this one. */
    #replaced = new Set<string>();

    constructor(store: Store) {
        super();
        this.#store = store;
        this.#accounts = accountsState(store);
        this.#accounts.subscribe(() => this.changed());
        const { backend } = store;
        backend.on('conn', 'State', (a) => {
            const acc = String(a.acc ?? '');
            const state = String(a.state ?? '');
            this.#seen.add(acc);
            // A new attempt of any kind supersedes a refusal; the
            // `disconnected` that follows an <AuthError> does not.
            if (state !== 'disconnected' && state !== 'suspended') {
                this.#refused.delete(acc);
                this.#relink.delete(acc);
                this.#replaced.delete(acc);
            }
            if (state === 'connected') this.#error.delete(acc);
            this.changed();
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
                    this.#seen.add(acc);
                }
                this.changed();
            });
        }
        backend.on('account', 'Removed', (a) => {
            const acc = String(a.acc ?? '');
            this.#error.delete(acc);
            this.#seen.delete(acc);
            this.#refused.delete(acc);
            this.#relink.delete(acc);
            this.#replaced.delete(acc);
            this.changed();
        });
    }

    /** How many accounts have reported a state at all; the bubble names the account past one. */
    get accountsSeen(): number {
        return this.#seen.size;
    }

    /** What the bubble shows, or null for nothing. */
    get trouble(): Trouble | null {
        let offline: string | null = null;
        let refused: string | null = null;
        let count = 0;
        for (const acc of this.#seen) {
            if (!this.#accounts.enabled(acc)) continue;
            const state = this.#accounts.connState(acc);
            if (state === 'offline') {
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
        const pick = (kind: TroubleKind, acc: string): Trouble => ({
            kind,
            acc,
            count,
            error: this.#error.get(acc) ?? '',
            relink: kind === 'auth-error' && this.#relink.has(acc),
            replaced: kind === 'auth-error' && this.#replaced.has(acc),
        });
        if (offline) return pick('offline', offline);
        if (refused) return pick('auth-error', refused);
        return null;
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
        this.changed();
    }
}

export function connectivity(store: Store): Connectivity {
    return store.feature('connectivity', (s) => new Connectivity(s));
}
