import type { Store } from './store.js';
import type { TackyApi } from '../protocol/api.js';
import { Observable, errorText } from './observable.js';
import { androidCallbacks, androidShell, type AndroidShell } from './android-shell.js';
import { loopbackHost, type SsoHost } from './sso.js';
import { oauthUnsupported } from './signin-methods.js';
import { APP_NAME } from '../build-config.js';
import { t } from '../i18n/index.js';
import { DIRECT, routeFields, type Route } from './route.js';

/**
 * Signing in on the server's own page (OAuth), the sign-in screen's default
 * way in: the address here, the password on the server's page in the
 * browser. libtacky does the protocol (`account oauth_begin`: XEP-0493's
 * code flow on Prosody, ejabberd's own page and X-OAUTH2; `oauth_finish
 * -url` with the URL the browser came back to, which it checks and trades
 * for the account's tokens, adding and enabling the account). The way back
 * is the broker sign-in's host (`state/sso.ts`): the apps' loopback on the
 * desktop, and on Android the private scheme `im.another.messenger:/oauth`
 * the activity hands over. A browser tab, an installed app as well, goes
 * to the page in this same window and finishes on the next load (`resume`;
 * the user, 2026-11-30: no window of its own for the sign-in). `popupHost`
 * still knows the popup way, unused by the app.
 */

export type OAuthStage = 'idle' | 'asking' | 'browser' | 'finishing' | 'done' | 'error' | 'unsupported';

/**
 * What OAuth needs of a browser-return host: the broker's, without the token
 * POST. `expect` hears the flow and the account beside the state; a host
 * whose sign-in comes back on the next load hands it over in `takeBack`.
 */
export type OAuthHost = Pick<SsoHost, 'prepare' | 'open' | 'show' | 'cancel'> & {
    expect?(state: string, flow?: string, acc?: string, pending?: string): Promise<void>;
    takeBack?(): RedirectBack | null;
};

/** ejabberd's client id for us (anotherim-server's OAuth guard allows it with these redirects). */
export const OAUTH_CLIENT_ID = 'anotherim';

/** The Android app's redirect (MainActivity.OAUTH_REDIRECT). */
export const ANDROID_REDIRECT = 'im.another.messenger:/oauth';

/** The Android app: the page through `openLink`, the redirect from the activity (`takeOAuthRedirect`). */
export function androidSchemeHost(shell: Pick<AndroidShell, 'openLink' | 'takeOAuthRedirect'>): OAuthHost {
    let settle: ((url: string | null) => void) | null = null;
    const show = async (url: string) => {
        const answer = shell.openLink?.(url) ?? 'error:';
        if (answer.startsWith('error:')) throw new Error(answer.slice(6) || 'no browser');
    };
    return {
        prepare: async () => ANDROID_REDIRECT,
        async open(url) {
            const back = new Promise<string | null>((resolve) => {
                settle = resolve;
                androidCallbacks().__anotherOAuthRedirect = () => {
                    const got = shell.takeOAuthRedirect?.() ?? '';
                    if (got) resolve(got);
                };
            });
            await show(url);
            return back;
        },
        show,
        cancel() {
            delete androidCallbacks().__anotherOAuthRedirect;
            settle?.(null);
            settle = null;
        },
    };
}

/**
 * The page a browser tab's sign-in comes back to: `public/oauth/callback.html`,
 * served at this path by the web image's nginx, tools/serve.py and the dev
 * server. It posts its own URL to the window that opened it and closes; with
 * no opener it hands the URL over in this origin's storage (`REDIRECT_BACK_KEY`).
 */
export const POPUP_CALLBACK_PATH = '/oauth/callback';

/** What the page keeps of a sign-in under way, for the callback page (callback.js reads it too). */
export const REDIRECT_PENDING_KEY = 'anotherim.oauth.pending';
/** Where the callback page leaves the URL it came back to, when it has no opener. */
export const REDIRECT_BACK_KEY = 'anotherim.oauth.back';
/** A sign-in older than this is not finished from storage (callback.js has the same). */
export const REDIRECT_TTL_MS = 15 * 60_000;

/**
 * A sign-in under way, as kept in storage: the account, the state libtacky
 * made, the flow, `redirect` when this window itself went to the page (and
 * `app`, the path it comes back to) or `popup`, when it started, and, for
 * the redirect, libtacky's `oauth_pending` (the sign-in
 * itself, the PKCE verifier with it, for oauth_finish on the next load).
 */
export type RedirectPending = { acc: string; state: string; flow: string; mode: 'redirect' | 'popup'; app: string; at: number; oauth_pending?: string };

/** A redirect back, read from storage on the next load: what it is checked and finished with. */
export type RedirectBack = { pending: RedirectPending | null; url: string };

/** What the popup host needs of the tab's window. */
export type PopupWindow = Pick<Window, 'open' | 'addEventListener' | 'removeEventListener'> & {
    location: { origin: string; pathname?: string; assign?(url: string): void };
    sessionStorage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
    localStorage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
    matchMedia?: (query: string) => { matches: boolean };
    navigator?: Partial<Navigator> & { standalone?: boolean };
};

/**
 * An app added to the home screen (`display: standalone`): on iOS a popup
 * from it opens apart from it, with its own storage and no opener, and the
 * sign-in can never come back. Safari's own flag beside the media query.
 */
export function isStandalone(win: Pick<PopupWindow, 'matchMedia' | 'navigator'>): boolean {
    try {
        if (win.navigator?.standalone === true) return true;
        return !!win.matchMedia?.('(display-mode: standalone)').matches;
    } catch {
        return false;
    }
}

type Stores = Pick<PopupWindow, 'sessionStorage' | 'localStorage'>;

/** Both storages, either of which may be missing or throw (private mode). */
function keep(win: Stores, key: string, value: string | null): void {
    for (const s of [win.sessionStorage, win.localStorage]) {
        try {
            if (value === null) s?.removeItem(key);
            else s?.setItem(key, value);
        } catch {
            // Not kept there.
        }
    }
}

function kept(win: Stores, key: string): string | null {
    for (const s of [win.sessionStorage, win.localStorage]) {
        try {
            const v = s?.getItem(key);
            if (v) return v;
        } catch {
            // Not readable there.
        }
    }
    return null;
}

function readPending(raw: string | null): RedirectPending | null {
    if (!raw) return null;
    try {
        const p = JSON.parse(raw) as Partial<RedirectPending>;
        if (typeof p.acc !== 'string' || typeof p.state !== 'string' || !p.state || typeof p.at !== 'number') return null;
        return {
            acc: p.acc,
            state: p.state,
            flow: String(p.flow ?? ''),
            mode: p.mode === 'redirect' ? 'redirect' : 'popup',
            app: String(p.app ?? '/'),
            at: p.at,
            oauth_pending: typeof p.oauth_pending === 'string' ? p.oauth_pending : '',
        };
    } catch {
        return null;
    }
}

/** The state a redirect back carries, in its query (ejabberd) or its fragment. */
function stateIn(url: URL): string {
    return url.searchParams.get('state') ?? new URLSearchParams(url.hash.slice(1)).get('state') ?? '';
}

/**
 * A browser tab: the server's page in a popup, back at this origin's
 * callback page. The popup is opened blank in `prepare`, while the click
 * that started the sign-in is still running (`start` calls it before its
 * first await): one opened once oauth_begin has answered would be blocked.
 * `open` sends it to the page and takes only a message from this origin,
 * from that popup, naming the callback and the state libtacky made
 * (`oauth_finish` checks the state too), or the same URL left in storage by
 * a callback page that lost its opener. A popup the user closes is a cancel.
 *
 * An installed app (`isStandalone`), and a tab whose popup was blocked, go
 * to the page in this same window instead, and come back to the callback
 * page, which sends them on to the app with the URL in storage; the next
 * load finishes there (`OAuthSignIn.resume`), handing libtacky back the
 * sign-in it began (`oauth_pending`, kept with the rest), in either flow.
 */
export function popupHost(win: PopupWindow, pollMs = 500, standalone = isStandalone(win)): OAuthHost {
    let popup: Window | null = null;
    let state = '';
    let flow = '';
    let acc = '';
    let carry = '';
    let mode: 'popup' | 'redirect' | 'blocked' = 'popup';
    let stop: (() => void) | null = null;
    const origin = () => win.location.origin;
    const close = () => {
        stop?.();
        stop = null;
        try {
            popup?.close();
        } catch {
            // Gone already.
        }
        popup = null;
    };
    const ours = (data: unknown): data is string => {
        if (typeof data !== 'string') return false;
        let back: URL;
        try {
            back = new URL(data);
        } catch {
            return false;
        }
        if (back.origin !== origin() || back.pathname !== POPUP_CALLBACK_PATH) return false;
        return stateIn(back) === state;
    };
    const remember = (m: RedirectPending['mode']) => {
        const p: RedirectPending = { acc, state, flow, mode: m, app: win.location.pathname || '/', at: Date.now() };
        // The verifier only where the trip needs it: a popup's tab still holds it.
        if (m === 'redirect') p.oauth_pending = carry;
        keep(win, REDIRECT_PENDING_KEY, JSON.stringify(p));
    };
    const forget = () => {
        keep(win, REDIRECT_PENDING_KEY, null);
        keep(win, REDIRECT_BACK_KEY, null);
    };
    return {
        async prepare() {
            close();
            state = '';
            flow = '';
            carry = '';
            mode = standalone ? 'redirect' : 'popup';
            if (mode === 'popup') {
                popup = win.open('about:blank', '_blank', 'popup,width=520,height=720');
                if (!popup) mode = 'blocked';
            }
            return `${origin()}${POPUP_CALLBACK_PATH}`;
        },
        async expect(s, f, a, pending) {
            state = s;
            flow = f ?? '';
            acc = a ?? '';
            carry = pending ?? '';
        },
        open(url) {
            if (mode !== 'popup') {
                // An older libtacky answers no oauth_pending: the sign-in cannot make the trip.
                if (!carry || !win.location.assign) {
                    throw new Error(t('The browser blocked the sign-in window. Allow pop-ups for this site, or sign in with your password.'));
                }
                forget();
                remember('redirect');
                win.location.assign(url);
                // The page is leaving: the sign-in finishes on the next load.
                return new Promise<string | null>(() => undefined);
            }
            const w = popup;
            if (!w || w.closed) return Promise.resolve(null);
            forget();
            remember('popup');
            return new Promise<string | null>((resolve) => {
                const finish = (back: string | null) => {
                    win.removeEventListener('message', onMessage);
                    win.removeEventListener('storage', onStorage);
                    clearInterval(timer);
                    stop = null;
                    forget();
                    resolve(back);
                };
                const onMessage = (e: MessageEvent) => {
                    if (e.origin !== origin() || e.source !== w || !ours(e.data)) return;
                    finish(e.data);
                    close();
                };
                // A callback page that lost its opener leaves the URL here.
                const onStorage = (e: StorageEvent) => {
                    if (e.key !== REDIRECT_BACK_KEY || !ours(e.newValue)) return;
                    finish(e.newValue);
                    close();
                };
                const timer = setInterval(() => {
                    if (!w.closed) return;
                    const back = kept(win, REDIRECT_BACK_KEY);
                    finish(ours(back) ? back : null);
                }, pollMs);
                stop = () => finish(null);
                win.addEventListener('message', onMessage as EventListener);
                win.addEventListener('storage', onStorage as EventListener);
                w.location.replace(url);
            });
        },
        async show() {
            popup?.focus();
        },
        cancel() {
            close();
            if (mode !== 'popup') forget();
        },
        takeBack() {
            const url = kept(win, REDIRECT_BACK_KEY);
            if (!url) return null;
            const pending = readPending(kept(win, REDIRECT_PENDING_KEY));
            forget();
            // A popup's own sign-in is finished by the tab that opened it.
            if (pending?.mode === 'popup') return null;
            return { pending: pending && Date.now() - pending.at < REDIRECT_TTL_MS ? pending : null, url };
        },
    };
}

/** What the sign-in asks of libtacky. */
export type OAuthApi = Pick<TackyApi, 'accountOauthBegin' | 'accountOauthFinish'>;

/** One sign-in at a time; `onSignedIn` hears the JID of the account it added. */
export class OAuthSignIn extends Observable {
    #api: OAuthApi;
    #host: OAuthHost | null;
    #resumed = false;
    #stage: OAuthStage = 'idle';
    #error = '';
    #acc = '';
    #url = '';
    #run = 0;
    /** The route the last start went by, for a retry. */
    #route: Route = DIRECT;
    #websocketUrl = '';
    #signedIn = new Set<(jid: string) => void>();

    /** `host` null: no way back from the browser here. */
    constructor(api: OAuthApi, host: OAuthHost | null) {
        super();
        this.#api = api;
        this.#host = host;
    }

    get stage(): OAuthStage {
        return this.#stage;
    }

    get error(): string {
        return this.#error;
    }

    get account(): string {
        return this.#acc;
    }

    /** Whether this sign-in is one a redirect back brought to this load (`resume`). */
    get resumed(): boolean {
        return this.#resumed;
    }

    /** Whether there is a way back from the browser here. */
    get available(): boolean {
        return this.#host !== null;
    }

    get busy(): boolean {
        return this.#stage === 'asking' || this.#stage === 'browser' || this.#stage === 'finishing';
    }

    onSignedIn(fn: (jid: string) => void): () => void {
        this.#signedIn.add(fn);
        return () => this.#signedIn.delete(fn);
    }

    /**
     * `route`: the proxy, Tor or I2P the sign-in card would give `account
     * add` for this account, which libtacky 1.3.8's oauth_begin takes for an
     * account not made yet (the discovery, the sign-in's HTTPS and the
     * account oauth_finish makes); left out, the last one given (a retry).
     * `websocketUrl` likewise (libtacky 1.5): the server's WebSocket, '' where
     * nobody named one.
     */
    async start(acc: string, route: Route = this.#route, websocketUrl = this.#websocketUrl): Promise<void> {
        const run = ++this.#run;
        this.#route = route;
        this.#websocketUrl = websocketUrl;
        const host = this.#host;
        this.#acc = acc;
        this.#url = '';
        this.#error = '';
        this.#resumed = false;
        if (!host) {
            this.#set('unsupported');
            return;
        }
        host.cancel();
        this.#set('asking');
        try {
            const redirect = await host.prepare('', '');
            if (run !== this.#run) return;
            // An https redirect is a page's own (a browser tab): Prosody's
            // mod_http_oauth2 takes it only on the client_uri's host.
            const page = redirect.startsWith('https://') ? { client_uri: new URL(redirect).origin } : {};
            const begun = await this.#api.accountOauthBegin({
                acc,
                client_name: APP_NAME,
                client_id: OAUTH_CLIENT_ID,
                redirect_uri: redirect,
                ...page,
                ...routeFields(route),
                ...(websocketUrl ? { websocket_url: websocketUrl } : {}),
            });
            if (run !== this.#run) return;
            await host.expect?.(begun.state, begun.flow, acc, begun.oauth_pending);
            this.#url = begun.url;
            this.#set('browser');
            const back = await host.open(begun.url);
            if (run !== this.#run) return;
            // Nothing came back: the popup was closed.
            if (back === null) {
                this.#set('idle');
                return;
            }
            this.#set('finishing');
            const jid = await this.#api.accountOauthFinish({ acc, url: back });
            if (run !== this.#run) return;
            this.#set('done');
            for (const fn of [...this.#signedIn]) fn(jid || acc);
        } catch (err) {
            if (run !== this.#run) return;
            host.cancel();
            this.#error = errorText(err);
            this.#set(this.#stage === 'asking' && oauthUnsupported(this.#error) ? 'unsupported' : 'error');
        }
    }

    /**
     * Back from the provider's page in this same window (an installed app,
     * a blocked popup): the sign-in the load before started, from the URL
     * the callback page left in storage, finished by libtacky with the
     * sign-in it answered then (`oauth_finish -oauth_pending`), which checks
     * the state, trades a code with its verifier or takes ejabberd's token,
     * and adds and enables the account. False when nothing came back.
     */
    async resume(): Promise<boolean> {
        const back = this.#host?.takeBack?.() ?? null;
        if (!back) return false;
        const run = ++this.#run;
        this.#resumed = true;
        this.#url = '';
        this.#error = '';
        const p = back.pending;
        this.#acc = p?.acc ?? '';
        try {
            if (!p?.acc || !p.oauth_pending) throw new Error(t('That sign-in could not be finished here. Start it again.'));
            this.#set('finishing');
            const jid = await this.#api.accountOauthFinish({ acc: p.acc, url: back.url, oauth_pending: p.oauth_pending });
            if (run !== this.#run) return true;
            this.#set('done');
            for (const fn of [...this.#signedIn]) fn(jid || p.acc);
        } catch (err) {
            if (run !== this.#run) return true;
            this.#error = errorText(err);
            this.#set('error');
        }
        return true;
    }

    reopen(): void {
        if (this.#url && this.#stage === 'browser') void this.#host?.show?.(this.#url).catch(() => undefined);
    }

    cancel(): void {
        this.#run++;
        this.#host?.cancel();
        this.#error = '';
        this.#set('idle');
    }

    #set(stage: OAuthStage): void {
        this.#stage = stage;
        this.changed();
    }
}

/** The page's OAuth sign-in, with the host this page runs in. */
export function oauthSignIn(store: Store, host?: OAuthHost | null): OAuthSignIn {
    return store.feature('oauth-signin', (s) => new OAuthSignIn(s.api, host !== undefined ? host : defaultHost(s)));
}

function defaultHost(store: Store): OAuthHost | null {
    const shell = androidShell();
    if (shell) return androidSchemeHost(shell);
    if ('__TAURI_INTERNALS__' in globalThis) return loopbackHost(store.api);
    // The server's page in this same tab, never a window of its own (the user, 2026-11-30): the tab
    // goes there and back, and the sign-in finishes on the next load, as an installed app's does.
    return typeof window !== 'undefined' && typeof window.open === 'function' ? popupHost(window, 500, true) : null;
}
