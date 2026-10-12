import type { Store } from './store.js';
import type { Push } from './push.js';
import { Observable } from './observable.js';
import { t } from '../i18n/index.js';

/**
 * What the rail says about each account: enabled or not, and what its
 * session is doing -- the half of `AccountsModel` the store's account list
 * does not carry.
 *
 * Enabled-ness needs its own query (`account list {enabled:1}`), since the
 * plain list is bare JIDs, and a connection state only ever arrives as an
 * event, so on attach every account is asked to repeat its last `State` and
 * `ConnError` (`conn pull`). Until both have answered a row is "checking",
 * not "offline": the list comes back before what those accounts are doing,
 * and "offline" would be a guess in between.
 *
 * `conn <AuthError>` and `<ConnError>` are states of their own here, as they
 * are in `AccountsModel::setConnState`: one red dot cannot say whether the
 * server is unreachable or the password was rejected.
 */
export class AccountsState extends Observable {
    #store: Store;
    #enabled = new Set<string>();
    #enabledKnown = false;
    #conn = new Map<string, string>();
    /** The accounts whose own archive catch-up is walking (LIVENESS.md §4). */
    #catchingUp = new Set<string>();

    constructor(store: Store) {
        super();
        this.#store = store;
        const { backend } = store;
        backend.on('account', 'Enabled', (a) => this.#setEnabled(String(a.acc ?? ''), true));
        backend.on('account', 'Disabled', (a) => this.#setEnabled(String(a.acc ?? ''), false));
        backend.on('account', 'Added', (a) => this.#pull(String(a.acc ?? '')));
        backend.on('account', 'Removed', (a) => {
            const acc = String(a.acc ?? '');
            this.#enabled.delete(acc);
            this.#conn.delete(acc);
            this.#catchingUp.delete(acc);
            this.changed();
        });
        backend.on('conn', 'State', (a) => this.#setConn(String(a.acc ?? ''), String(a.state ?? '')));
        backend.on('conn', 'AuthError', (a) => this.#setConn(String(a.acc ?? ''), 'auth-error'));
        backend.on('conn', 'ConnError', (a) => this.#setConn(String(a.acc ?? ''), 'conn-error'));
        // The bracket with no jid is the account's own walk; a room's carries
        // the room and is that chat's business (history.ts).
        backend.on('message', 'CatchupStarted', (a) => {
            if (String(a.jid ?? '') === '') this.#setCatchingUp(String(a.acc ?? ''), true);
        });
        backend.on('message', 'CatchupDone', (a) => {
            if (String(a.jid ?? '') === '') this.#setCatchingUp(String(a.acc ?? ''), false);
        });
        this.refresh();
    }

    /** Re-read the enabled set and ask every account for its state again. */
    refresh(): void {
        this.#enabledKnown = false;
        const { api } = this.#store;
        api.accountListEnabled().then(
            (jids) => {
                this.#enabled = new Set(jids);
                this.#enabledKnown = true;
                this.changed();
            },
            () => undefined,
        );
        api.accountList().then(
            (jids) => {
                for (const acc of jids) this.#pull(acc);
            },
            () => undefined,
        );
    }

    enabled(acc: string): boolean {
        return this.#enabled.has(acc);
    }

    /** The raw state: `conn <State>`'s word, or `auth-error`/`conn-error`; "" when none came. */
    connState(acc: string): string {
        return this.#conn.get(acc) ?? '';
    }

    /** Inside the account's own catch-up bracket: the list header's ring. */
    catchingUp(acc: string): boolean {
        return this.#catchingUp.has(acc);
    }

    /** Whether there is anything to say yet (`Account::statusKnown`). */
    known(acc: string): boolean {
        return this.#enabledKnown && (!this.#enabled.has(acc) || this.#conn.has(acc));
    }

    /** The state in words, as `AccountRail.qml`'s `stateText` has it. */
    label(acc: string): string {
        return stateText(this.connState(acc), this.enabled(acc), this.known(acc));
    }

    enable(acc: string): void {
        this.#store.api.accountEnable(acc);
    }

    disable(acc: string): void {
        this.#store.api.accountDisable(acc);
    }

    /**
     * Drops the account and its local cache; the rail follows `account <Removed>`.
     * Its push registration is withdrawn first, while the session can still
     * send the disable, so the server stops pushing for an account this
     * device no longer has.
     */
    remove(acc: string): void {
        const push = this.#store.peekFeature<Push>('push');
        if (!push) {
            this.#store.api.accountRemove(acc);
            return;
        }
        void push.forget(acc).finally(() => this.#store.api.accountRemove(acc));
    }

    #pull(acc: string): void {
        if (!acc) return;
        this.#store.api.connPull(acc, 'State');
        this.#store.api.connPull(acc, 'ConnError');
    }

    #setEnabled(acc: string, on: boolean): void {
        if (!acc) return;
        if (on) this.#enabled.add(acc);
        else this.#enabled.delete(acc);
        this.changed();
    }

    #setConn(acc: string, state: string): void {
        if (!acc || this.#conn.get(acc) === state) return;
        this.#conn.set(acc, state);
        // The walk settles with the link (message.tcl OnDisconnect).
        if (state !== 'connected') this.#catchingUp.delete(acc);
        this.changed();
    }

    #setCatchingUp(acc: string, on: boolean): void {
        if (!acc || this.#catchingUp.has(acc) === on) return;
        if (on) this.#catchingUp.add(acc);
        else this.#catchingUp.delete(acc);
        this.changed();
    }
}

/** The one rail state per store. */
export function accountsState(store: Store): AccountsState {
    return store.feature('accounts', (s) => new AccountsState(s));
}

/**
 * The words beside a badge. Spelled out for every state tacky reports, rather
 * than left to the fallback, which would put a protocol word on screen.
 */
export function stateText(state: string, enabled: boolean, known: boolean): string {
    if (!known) return t('checking…');
    if (!enabled) return t('disabled');
    switch (state) {
        case 'connected':
            return t('connected');
        case 'auth-error':
            return t('sign-in failed');
        case 'conn-error':
            return t('connection failed');
        case 'waiting':
            return t('reconnecting…');
        case 'offline':
            return t('no network');
        case 'disconnected':
        case '':
            return t('offline');
        case 'connecting':
            return t('connecting…');
        case 'authenticating':
            return t('authenticating…');
        case 'binding':
            return t('binding…');
        default:
            return state;
    }
}

/** The dot's colour class for a state: good, busy, bad or idle. */
export function stateTone(state: string, enabled: boolean, known: boolean): 'good' | 'busy' | 'bad' | 'idle' {
    if (!known || !enabled) return 'idle';
    switch (state) {
        case 'connected':
            return 'good';
        case 'auth-error':
        case 'conn-error':
            return 'bad';
        case 'disconnected':
        case 'offline':
        case '':
            return 'idle';
        default:
            return 'busy';
    }
}
