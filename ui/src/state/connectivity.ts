import { routeHold } from './route-hold.js';
import type { Store } from './store.js';
import { Observable } from './observable.js';
import { accountsState, type AccountsState } from './accounts.js';
import { t } from '../i18n/index.js';
import { signInProtocolError } from './sign-in-protocol.js';

function bare(jid: string): string {
    const slash = jid.indexOf('/');
    return (slash < 0 ? jid : jid.slice(0, slash)).toLowerCase();
}

/**
 * What the list's notice says (connection-notice.ts, under the list's header) when an account is not simply online: the
 * one summary the shell shows for every account together, as
 * `ConnectionNotice.qml` shows it in the Qt client.
 *
 * The rail already has a dot and a word per account; this is the louder
 * version for what the user must act on or know. A reconnect -- waiting
 * for its next try or still connecting -- says nothing here: the rail's dot
 * carries it, and the session retries on its own. No network says nothing
 * here either: the dot and its word say it, and
 * the network's return ends it (LIVENESS.md §9).
 *
 * What is left is a sign-in that was refused, and one a linked device cannot
 * make on this network (`token-waits`), though it goes on trying. A disabled
 * account has nothing to say: Disconnect in the account menu (accounts.ts
 * `disconnect`) is the user's own offline mode, and that menu's Reconnect
 * ends it.
 */
/**
 * `auth-error`: refused, and over until something changes. `token-waits`
 * (`conn <ConnError>` code TOKEN_UNUSABLE, libtacky 1.5): a device linked by a
 * code reached only the server's WebSocket, which cannot take its token; the
 * session goes on trying the XMPP ports, and the password would do meanwhile.
 */
export type TroubleKind = 'auth-error' | 'token-waits';

export interface Trouble {
    kind: TroubleKind;
    /** The account the notice is about. */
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
     * minutes (`<AuthError>` "stream error: conflict: …;
     * replaced by another session 3 times within 5 minutes: not
     * reconnecting", and `replaced` once libtacky sends the flag); it
     * connects again only when asked to (`reconnect`).
     */
    replaced: boolean;
    /**
     * For `auth-error`: the refusal was the sign-in protocol's
     * (`conn <AuthError>` code SASL2_REQUIRED, SASL2_ONLY, DOWNGRADE_REFUSED or
     * CERT_PINNED_ONLY,
     * state/sign-in-protocol.ts), whose fix is the account's switch; "" for
     * any other.
     */
    code: string;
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
 * token and its one token was refused; `replaced`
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
    /** Accounts whose last failure was `token-waits`, through the tries that follow, until one ends another way. */
    #tokenWaits = new Set<string>();
    /** The sign-in protocol's refusal code (SASL2_REQUIRED, SASL2_ONLY, DOWNGRADE_REFUSED, CERT_PINNED_ONLY, TOKEN_UNUSABLE) of an account's last refusal. */
    #code = new Map<string, string>();
    /**
     * Refusals put away with the notice's x, by the words they had: the same
     * refusal again (a reconnect, a wake) stays away, a different one shows,
     * and the account's connecting ends it. The list header's mark brings it
     * back (`show`).
     */
    #dismissed = new Map<string, string>();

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
            if (state === 'connected') {
                this.#error.delete(acc);
                this.#code.delete(acc);
                this.#tokenWaits.delete(acc);
                this.#dismissed.delete(acc);
            }
            this.changed();
        });
        for (const name of ['ConnError', 'AuthError'] as const) {
            backend.on('conn', name, (a) => {
                const acc = String(a.acc ?? '');
                // The sign-in protocol's refusal says where its switch is.
                const why = (name === 'AuthError' && signInProtocolError(a)) || String(a.message ?? a.reason ?? a.condition ?? '');
                if (why) this.#error.set(acc, why);
                if (name === 'ConnError' && a.code === 'TOKEN_UNUSABLE') {
                    this.#tokenWaits.add(acc);
                    this.#seen.add(acc);
                } else this.#tokenWaits.delete(acc);
                if (name === 'AuthError') {
                    if (signInProtocolError(a)) this.#code.set(acc, String(a.code));
                    else this.#code.delete(acc);
                    this.#refused.add(acc);
                    // A Tcl backend's boolean may come as 1 or 0.
                    const relink = (a as AuthErrorWithRelink).relink;
                    if (relink !== undefined && !!Number(relink) && a.code !== 'DOWNGRADE_REFUSED') this.#relink.add(acc);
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
            this.#tokenWaits.delete(acc);
            this.#code.delete(acc);
            this.#dismissed.delete(acc);
            this.changed();
        });
    }

    /** How many accounts have reported a state at all; the notice names the account past one. */
    get accountsSeen(): number {
        return this.#seen.size;
    }

    /** What the list's notice shows, or null for nothing: a refusal not put away with its x. */
    get trouble(): Trouble | null {
        return this.#pick(false);
    }

    /** A refusal put away with the notice's x and still standing: the list header's mark, null for none. */
    get dismissedTrouble(): Trouble | null {
        return this.#pick(true);
    }

    #pick(dismissed: boolean): Trouble | null {
        let refused: string | null = null;
        let waits: string | null = null;
        let count = 0;
        for (const acc of this.#seen) {
            if (!this.#accounts.enabled(acc)) continue;
            const state = this.#accounts.connState(acc);
            if (state === 'auth-error' || (this.#refused.has(acc) && (state === 'disconnected' || state === ''))) {
                // tacky says <AuthError> and then `disconnected`, so the
                // state alone reads as a quiet offline; the refusal is
                // remembered until the next attempt.
                if (this.#isDismissed(acc) !== dismissed) continue;
                refused ??= acc;
                count++;
            } else if (this.#tokenWaits.has(acc) && this.#isDismissed(acc) === dismissed) {
                waits ??= acc;
                count++;
            }
        }
        // A refusal is the louder of the two.
        const acc = refused ?? waits;
        if (!acc) return null;
        return {
            kind: refused ? 'auth-error' : 'token-waits',
            acc,
            count,
            error: this.#error.get(acc) ?? '',
            relink: this.#relink.has(acc),
            replaced: this.#replaced.has(acc),
            code: this.#code.get(acc) ?? '',
        };
    }

    #isDismissed(acc: string): boolean {
        const was = this.#dismissed.get(acc);
        return was !== undefined && was === (this.#error.get(acc) ?? '');
    }

    /** Put the account's refusal away (the notice's x) until it changes or the account connects. */
    dismiss(acc: string): void {
        this.#dismissed.set(acc, this.#error.get(acc) ?? '');
        this.changed();
    }

    /** Show a refusal put away again (the list header's mark). */
    show(acc: string): void {
        if (this.#dismissed.delete(acc)) this.changed();
    }

    /**
     * Connect again after libtacky stopped over sessions replacing this one:
     * it does so only when asked, and `account enable` is that ask (the
     * account's settings again, then a connect). The stop is forgotten with
     * the attempt's first state.
     */
    reconnect(acc: string): void {
        void routeHold(this.#store).enable(acc);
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
     * backend's words, and when the code is for another account; false when
     * the question about its route (`Store.signInFromUri`) was put away.
     */
    async relink(acc: string, uri: string, linkJid: string): Promise<boolean> {
        if (bare(linkJid) !== bare(acc)) {
            throw new Error(t('That code is for {jid}, not {account}.', { jid: bare(linkJid), account: acc }));
        }
        if (!(await this.#store.signInFromUri(uri))) return false;
        this.#refused.delete(acc);
        this.#relink.delete(acc);
        this.changed();
        return true;
    }
}

export function connectivity(store: Store): Connectivity {
    return store.feature('connectivity', (s) => new Connectivity(s));
}
