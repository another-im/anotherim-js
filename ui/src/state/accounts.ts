import type { Store } from './store.js';
import type { Push } from './push.js';
import type { RoomLeft } from './room-left.js';
import type { RoomMirror } from './room-mirror.js';
import { consentedBots } from './webapp-consent.js';
import { accountFiles } from './account-files.js';
import { forgetLocal } from './local-keys.js';
import { Observable } from './observable.js';
import { t } from '../i18n/index.js';
import { refusedAs } from './reason.js';
import { routeHold } from './route-hold.js';
import { DIRECT, routeKind, routeOf, sameRoute, type Route, type RouteKind } from './route.js';
import { signInProtocolError } from './sign-in-protocol.js';

/** How long an account's removal waits for `omemo retire`. */
const RETIRE_MS = 10_000;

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
    /** The last refusal's `code` when it was the sign-in protocol's (SASL2_REQUIRED, SASL2_ONLY, DOWNGRADE_REFUSED, CERT_PINNED_ONLY), by account. */
    #protocolRefusal = new Map<string, { code: string }>();
    /** Accounts whose row is being read, so a burst of Added and a refresh ask once. */
    #routeAsked = new Set<string>();
    /** The accounts whose row was read. */
    #routeRead = new Set<string>();
    /** Those whose row could not be. */
    #routeFailed = new Set<string>();
    /**
     * Accounts `account <Removed>` named, until the store's list, re-read
     * after it, no longer has them: a list drawn in between leaves them out
     * rather than drawing them "disabled". Added again, they are back.
     */
    #removed = new Set<string>();
    /** Accounts `account disconnect` holds off the network for this run. */
    #disconnected = new Set<string>();

    constructor(store: Store) {
        super();
        this.#store = store;
        const { backend } = store;
        backend.on('account', 'Enabled', (a) => this.#setEnabled(String(a.acc ?? ''), true));
        backend.on('account', 'Disabled', (a) => {
            this.#setDisconnected(String(a.acc ?? ''), false);
            this.#setEnabled(String(a.acc ?? ''), false);
        });
        backend.on('account', 'Disconnected', (a) => this.#setDisconnected(String(a.acc ?? ''), true));
        backend.on('account', 'Connected', (a) => this.#setDisconnected(String(a.acc ?? ''), false));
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
            this.#routeRead.delete(acc);
            this.#routeFailed.delete(acc);
            this.#protocolRefusal.delete(acc);
            this.changed();
        });
        backend.on('conn', 'State', (a) => {
            if (a.state === 'connected') this.#protocolRefusal.delete(String(a.acc ?? ''));
            this.#setConn(String(a.acc ?? ''), String(a.state ?? ''));
        });
        backend.on('conn', 'AuthError', (a) => {
            const acc = String(a.acc ?? '');
            const code = { code: String(a.code ?? '') };
            if (signInProtocolError(code)) this.#protocolRefusal.set(acc, code);
            else this.#protocolRefusal.delete(acc);
            this.#setConn(acc, 'auth-error');
        });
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
        // As the answer comes: an <Enabled> right behind it is newer.
        this.#store.backend
            .taken(api.accountListEnabled(), (jids) => {
                this.#enabled = new Set(jids);
                this.#enabledKnown = true;
                this.changed();
            })
            .catch(() => undefined);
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

    /** Whether the account is turned off; asked of libtacky while the set is not read. One that cannot be read counts as off. */
    off(acc: string): boolean | Promise<boolean> {
        if (this.#enabledKnown) return !this.#enabled.has(acc);
        return this.#store.api.accountListEnabled().then(
            (jids) => !jids.includes(acc),
            () => true,
        );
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

    /**
     * The last refusal in words when it was the sign-in protocol's (the
     * server has no SASL2, or nothing but it), naming where the switch is;
     * "" for any other refusal.
     */
    signInProtocolProblem(acc: string, place: 'account' | 'signin' = 'account'): string {
        const r = this.#protocolRefusal.get(acc);
        return r ? signInProtocolError(r, place) : '';
    }

    /** The last sign-in was stopped because the connection may be tampered with (DOWNGRADE_REFUSED), and none got through since. */
    signInStopped(acc: string): boolean {
        return this.#protocolRefusal.get(acc)?.code === 'DOWNGRADE_REFUSED' && ['auth-error', 'disconnected', ''].includes(this.connState(acc));
    }

    /** The account's route as last read or saved; direct until its row is read. */
    route(acc: string): Route {
        return this.#routes.get(acc) ?? DIRECT;
    }

    /** The route's choice, for the words beside the badge. */
    routeKind(acc: string): RouteKind {
        return routeKind(this.route(acc));
    }

    /**
     * The route one more account starts on (views/signin-card.ts): who sends
     * an account here through Tor, I2P or a proxy does not mean the next to
     * connect directly unasked. The front account's, else the first that has
     * one; null while an account's is not read yet.
     */
    usualRoute(): Route | null {
        const { accounts, accountsKnown, activeAccount } = this.#store.state;
        if (!accountsKnown || accounts.some((acc) => !this.#routeRead.has(acc))) return null;
        const routed = [activeAccount, ...accounts].find((acc) => acc && this.routeKind(acc) !== 'direct');
        return routed ? this.route(routed) : DIRECT;
    }

    /** An account's row could not be read, so `usualRoute` stays unknown until `readRoutes`. */
    get routeUnread(): boolean {
        return this.#store.state.accounts.some((acc) => this.#routeFailed.has(acc) && !this.#routeRead.has(acc));
    }

    /** Read again the rows that could not be. */
    readRoutes(): void {
        const again = [...this.#routeFailed];
        this.#routeFailed.clear();
        for (const acc of again) this.#readRoute(acc);
        this.changed();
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

    /** Connect the account from now on; one that waits for its route is asked about first (state/route-hold.ts). */
    enable(acc: string): void {
        void routeHold(this.#store).enable(acc);
    }

    /**
     * Disable the account (Settings, the rail's Disable…): kept across
     * restarts, it connects only once it is enabled again (Settings,
     * Accounts); no Reconnect is offered meanwhile.
     */
    disable(acc: string): void {
        this.#store.api.accountDisable(acc);
    }

    /**
     * Whether Disconnect took `acc` off the network for this run (libtacky's
     * `account disconnect`): enabled still, connected again by
     * Reconnect or the next start.
     */
    disconnected(acc: string): boolean {
        return this.#disconnected.has(acc);
    }

    /**
     * Disconnect (the account menu, the rail's account, the tray's
     * Offline), not disable: libtacky's `account disconnect` closes the stream now --
     * the push targets disabled on the server first, so it stops waking
     * this device -- and dials nothing until Reconnect (or Set status), but
     * keeps nothing: the next start connects it. Its picture stays, greyed.
     */
    disconnect(acc: string): void {
        this.#setDisconnected(acc, true);
        void this.#store.api.wire.account.disconnect({ acc }).catch(() => this.#setDisconnected(acc, false));
    }

    /**
     * Connect a disconnected account again (Reconnect, Set status) with
     * `account connect`: resolves true once it is connected, false when `ms`
     * passed first or the account is disabled (libtacky refuses it: Enable
     * is Settings'). An account connected already resolves at once.
     */
    reconnect(acc: string, ms = 20_000): Promise<boolean> {
        if (this.known(acc) && !this.enabled(acc)) return Promise.resolve(false);
        if (this.connState(acc) === 'connected' && !this.disconnected(acc)) return Promise.resolve(true);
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
            this.#setDisconnected(acc, false);
            this.#store.api.wire.account.connect({ acc }).catch(() => {
                clearTimeout(timer);
                off();
                resolve(false);
            });
        });
    }

    #setDisconnected(acc: string, on: boolean): void {
        if (this.#disconnected.has(acc) === on) return;
        if (on) this.#disconnected.add(acc);
        else this.#disconnected.delete(acc);
        this.changed();
    }

    /**
     * Log out: `remove`, and a word when this device could not be taken off
     * the account's OMEMO lists, having no session to ask it on.
     */
    logOut(acc: string): void {
        if (!this.#removing.has(acc) && !this.#hasSession(acc)) this.#stillListed(acc);
        this.remove(acc);
    }

    #hasSession(acc: string): boolean {
        return this.enabled(acc) && this.connState(acc) === 'connected';
    }

    #stillListed(acc: string): void {
        this.#store.ui.toast(t("This device may still be on {acc}'s encryption list", { acc }), 6000);
    }

    /** The accounts whose removal waits for the server (`remove`). */
    #removing = new Set<string>();

    /**
     * Drops the account and its local cache; the rail follows `account <Removed>`.
     * Its push registration is withdrawn first, while the session can still
     * send the disable, so the server stops pushing for an account this
     * device no longer has; and this device is taken off the account's OMEMO
     * lists (`#retire`), so contacts stop encrypting to it. What it leaves
     * readable outside the store goes after it (account-files.ts).
     */
    remove(acc: string): void {
        if (this.#removing.has(acc)) return;
        // What the page keeps of it outside the store goes too.
        this.#store.peekFeature<RoomMirror>('room-mirror')?.forget(acc);
        this.#store.peekFeature<RoomLeft>('room-left')?.forget(acc);
        // The web apps it let open: their pages' storage on this device (state/webapps.ts).
        const bots = consentedBots(acc);
        if (bots.length) void import('./webapps.js').then(({ webapps }) => webapps(this.#store).forgetAccount(acc, bots));
        forgetLocal(acc);
        const push = this.#store.peekFeature<Push>('push');
        this.#store.dropUploadsOf(acc);
        const retired = this.#retire(acc);
        const files = accountFiles(this.#store);
        const noted = files.before(acc);
        const go = () => {
            this.#store.api.accountRemove(acc);
            void files.after(acc);
        };
        if (!push && !retired && !noted) {
            go();
            return;
        }
        this.#removing.add(acc);
        void Promise.allSettled([push?.forget(acc), retired, noted]).then(() => {
            this.#removing.delete(acc);
            go();
        });
    }

    /**
     * `omemo retire` before the account goes: undefined with no session to
     * send it on. What failed is said, and the account is removed all the
     * same, as when the server has not answered in RETIRE_MS.
     */
    #retire(acc: string): Promise<void> | undefined {
        if (!this.#hasSession(acc)) return undefined;
        return new Promise((done) => {
            let over = false;
            const end = (ok: boolean) => {
                if (over) return;
                over = true;
                clearTimeout(timer);
                if (!ok) this.#stillListed(acc);
                done();
            };
            const timer = setTimeout(() => end(false), RETIRE_MS);
            this.#store.api.wire.omemo.retire({ acc }).then(
                (r) => end(!!r?.ok),
                // No OMEMO identity here: on no list. libtacky says the same of a link just lost, which is no such word.
                (err: unknown) => end(this.#hasSession(acc) && refusedAs(err, { code: /^(OMEMO NOT_READY|TACKY NOT_IMPLEMENTED)$/, text: /OMEMO is not ready|not implemented/ })),
            );
        });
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
                this.#routeFailed.delete(acc);
                this.setRoute(acc, routeOf(row));
                if (this.#routeRead.has(acc)) return;
                this.#routeRead.add(acc);
                this.changed();
            },
            () => {
                this.#routeAsked.delete(acc);
                if (this.#routeRead.has(acc)) return;
                this.#routeFailed.add(acc);
                this.changed();
            },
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
            return t('signing in…');
        case 'binding':
            return t('signing in…');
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
                    return t('signing in via Tor…');
                case 'binding':
                    return t('signing in via Tor…');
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
                    return t('signing in via I2P…');
                case 'binding':
                    return t('signing in via I2P…');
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
                    return t('signing in via proxy…');
                case 'binding':
                    return t('signing in via proxy…');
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

