import type { Store } from './store.js';
import type { Push } from './push.js';
import type { RoomMirror } from './room-mirror.js';
import { forgetLocal } from './local-keys.js';
import { Observable } from './observable.js';
import { t } from '../i18n/index.js';
import { DIRECT, routeKind, routeOf, sameRoute, type Route, type RouteKind } from './route.js';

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
 *
 * Each account's route (proxy, Tor, I2P; `state/route.ts`) is read from its
 * row (`account get`) as the list is read and as an account is added, once
 * per account at a time, and set by the account page when it saves one, so
 * the rail can say "connected via Tor" as `AccountsModel::routeOf` lets
 * AccountRail.qml say "via proxy".
 */
export class AccountsState extends Observable {
    #store: Store;
    #enabled = new Set<string>();
    #enabledKnown = false;
    #conn = new Map<string, string>();
    /** The accounts whose own archive catch-up is walking (LIVENESS.md §4). */
    #catchingUp = new Set<string>();
    #routes = new Map<string, Route>();
    /** Accounts whose row is being read, so a burst of Added and a refresh ask once. */
    #routeAsked = new Set<string>();
    /**
     * Accounts `account <Removed>` named, until the store's list, re-read
     * after it, no longer has them: a list drawn in between leaves them out
     * rather than drawing them "disabled" (#48). Added again, they are back.
     */
    #removed = new Set<string>();

    constructor(store: Store) {
        super();
        this.#store = store;
        const { backend } = store;
        backend.on('account', 'Enabled', (a) => this.#setEnabled(String(a.acc ?? ''), true));
        backend.on('account', 'Disabled', (a) => this.#setEnabled(String(a.acc ?? ''), false));
        backend.on('account', 'Added', (a) => {
            const acc = String(a.acc ?? '');
            if (this.#removed.delete(acc)) this.changed();
            this.#pull(acc);
            this.#readRoute(acc);
        });
        backend.on('account', 'Removed', (a) => {
            const acc = String(a.acc ?? '');
            if (acc) this.#removed.add(acc);
            this.#enabled.delete(acc);
            this.#conn.delete(acc);
            this.#catchingUp.delete(acc);
            this.#routes.delete(acc);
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
        // Made before the backend started (boot makes Delivery, which reads
        // this), those reads failed: read again once the store has its list.
        if (!store.state.accountsKnown) {
            const off = store.subscribe(() => {
                if (!store.state.accountsKnown) return;
                off();
                if (!this.#enabledKnown) this.refresh();
            });
        }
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
                for (const acc of jids) {
                    this.#pull(acc);
                    this.#readRoute(acc);
                }
            },
            () => undefined,
        );
    }

    /** The accounts of the store's list that `account <Removed>` has not named. */
    listed(accounts: readonly string[]): string[] {
        return this.#removed.size ? accounts.filter((acc) => !this.#removed.has(acc)) : [...accounts];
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

    /** The account's route as last read or saved; direct until its row is read. */
    route(acc: string): Route {
        return this.#routes.get(acc) ?? DIRECT;
    }

    /** The route's choice, for the words beside the badge. */
    routeKind(acc: string): RouteKind {
        return routeKind(this.route(acc));
    }

    /** The route the account page saved: libtacky took it, so the rail follows without a read. */
    setRoute(acc: string, route: Route): void {
        if (!acc || sameRoute(this.route(acc), route)) return;
        if (routeKind(route) === 'direct') this.#routes.delete(acc);
        else this.#routes.set(acc, route);
        this.changed();
    }

    /** The state in words, as `AccountRail.qml`'s `stateText` has it. */
    label(acc: string): string {
        return stateText(this.connState(acc), this.enabled(acc), this.known(acc), this.routeKind(acc));
    }

    enable(acc: string): void {
        this.#hold(acc, false);
        this.#store.api.accountEnable(acc);
    }

    /** Disable the account outright (Settings, the workspace rail's Disable): it leaves the rail's footer. */
    disable(acc: string): void {
        this.#hold(acc, false);
        this.#store.api.accountDisable(acc);
    }

    /**
     * Whether `acc` was taken offline by Disconnect rather than disabled:
     * the workspace rail's footer keeps drawing it, greyed, with Reconnect
     * (state/workspaces.ts). Per installation (HELD_OFFLINE).
     */
    heldOffline(acc: string): boolean {
        return heldList(this.#store.settings.get(HELD_OFFLINE, '')).includes(acc.toLowerCase());
    }

    #hold(acc: string, on: boolean): void {
        const a = acc.toLowerCase();
        const raw = this.#store.settings.get(HELD_OFFLINE, '');
        const held = heldList(raw).filter((x) => x !== a);
        if (on) held.push(a);
        const next = held.length ? JSON.stringify(held) : '';
        if (next !== raw) this.#store.settings.set(HELD_OFFLINE, next);
    }

    /**
     * The account menu's Disconnect (the user, 2026-11-01: "sets offline
     * mode for account until 'reconnect' or 'set status' will be used"):
     * the app's one offline mode, per account (the app-wide switch went on
     * 2026-11-02). Its push registration is withdrawn first, as Log out
     * withdraws it, while the session can still send it, so the server stops
     * waking this device for it; then the account is disabled, which
     * libtacky keeps across a restart. Reconnect, or Set status, enables it
     * again, and that connect registers push as every connect does.
     */
    disconnect(acc: string): void {
        this.#hold(acc, true);
        const push = this.#store.peekFeature<Push>('push');
        if (!push) {
            this.#store.api.accountDisable(acc);
            return;
        }
        void push.forget(acc).finally(() => this.#store.api.accountDisable(acc));
    }

    /**
     * Connect a disconnected account again (Reconnect, Set status):
     * resolves true once it is connected, false when `ms` passed first. An
     * account connected already resolves at once.
     */
    reconnect(acc: string, ms = 20_000): Promise<boolean> {
        if (this.enabled(acc) && this.connState(acc) === 'connected') return Promise.resolve(true);
        return new Promise((resolve) => {
            const timer = setTimeout(() => {
                off();
                resolve(false);
            }, ms);
            const off = this.#store.onConnected((a) => {
                if (a !== acc) return;
                clearTimeout(timer);
                off();
                resolve(true);
            });
            if (!this.enabled(acc)) this.enable(acc);
        });
    }

    /**
     * Drops the account and its local cache; the rail follows `account <Removed>`.
     * Its push registration is withdrawn first, while the session can still
     * send the disable, so the server stops pushing for an account this
     * device no longer has.
     */
    remove(acc: string): void {
        this.#hold(acc, false);
        // What the page keeps of it outside the store goes too (U13).
        this.#store.peekFeature<RoomMirror>('room-mirror')?.forget(acc);
        forgetLocal(acc);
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

    #readRoute(acc: string): void {
        if (!acc || this.#routeAsked.has(acc)) return;
        this.#routeAsked.add(acc);
        // A row that cannot be read leaves the route as it was: direct, or
        // what was read before.
        this.#store.api.accountGet(acc).then(
            (row) => {
                this.#routeAsked.delete(acc);
                this.setRoute(acc, routeOf(row));
            },
            () => this.#routeAsked.delete(acc),
        );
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
 * `route`: the account's (`AccountsState.routeKind`); through one, the
 * states on the way up and connected say so, as AccountRail.qml's do, and a
 * failure is left to name it.
 */
export function stateText(state: string, enabled: boolean, known: boolean, route: RouteKind = 'direct'): string {
    if (!known) return t('checking…');
    if (!enabled) return t('disabled');
    const via = routeText(state, route);
    if (via) return via;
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

/** The states said with the route, "" for the rest. */
function routeText(state: string, route: RouteKind): string {
    switch (route) {
        case 'tor':
            switch (state) {
                case 'connected':
                    return t('connected via Tor');
                case 'waiting':
                    return t('reconnecting via Tor…');
                case 'connecting':
                    return t('connecting via Tor…');
                case 'authenticating':
                    return t('authenticating via Tor…');
                case 'binding':
                    return t('binding via Tor…');
            }
            return '';
        case 'i2p':
            switch (state) {
                case 'connected':
                    return t('connected via I2P');
                case 'waiting':
                    return t('reconnecting via I2P…');
                case 'connecting':
                    return t('connecting via I2P…');
                case 'authenticating':
                    return t('authenticating via I2P…');
                case 'binding':
                    return t('binding via I2P…');
            }
            return '';
        case 'proxy':
            switch (state) {
                case 'connected':
                    return t('connected via proxy');
                case 'waiting':
                    return t('reconnecting via proxy…');
                case 'connecting':
                    return t('connecting via proxy…');
                case 'authenticating':
                    return t('authenticating via proxy…');
                case 'binding':
                    return t('binding via proxy…');
            }
            return '';
        default:
            return '';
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

/**
 * The accounts Disconnect took offline (not disabled outright), as a JSON
 * list of bare JIDs: the workspace rail's footer keeps them, greyed. Per
 * installation, not synced.
 */
export const HELD_OFFLINE = 'ws_held_offline';

function heldList(raw: string): string[] {
    try {
        const v: unknown = JSON.parse(raw || '[]');
        return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
    } catch {
        return [];
    }
}
