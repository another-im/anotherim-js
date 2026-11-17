import type { Store } from './store.js';
import type { TackyApi } from '../protocol/api.js';
import { Observable, errorText } from './observable.js';
import { androidCallbacks, androidShell, type AndroidShell } from './android-shell.js';
import { loopbackHost, type SsoHost } from './sso.js';
import { oauthUnsupported } from './signin-methods.js';
import { APP_NAME } from '../build-config.js';
import { t } from '../i18n/index.js';

/**
 * Signing in on the server's own page (OAuth), the sign-in screen's default
 * way in: the address here, the password on the server's page in the
 * browser. libtacky does the protocol (`account oauth_begin`: XEP-0493's
 * code flow on Prosody, ejabberd's own page and X-OAUTH2; `oauth_finish
 * -url` with the URL the browser came back to, which it checks and trades
 * for the account's tokens, adding and enabling the account). The way back
 * is the broker sign-in's host (`state/sso.ts`): the apps' loopback on the
 * desktop, and on Android the private scheme `im.another.messenger:/oauth`
 * the activity hands over. A browser tab opens the page in a popup that
 * comes back to this origin's callback page (`popupHost`); an installed app
 * goes there in its own window and finishes on the next load (`resume`).
 */

export type OAuthStage = 'idle' | 'asking' | 'browser' | 'finishing' | 'done' | 'error' | 'unsupported';

/**
 * What OAuth needs of a browser-return host: the broker's, without the token
 * POST. `expect` hears the flow and the account beside the state; a host
 * whose sign-in comes back on the next load hands it over in `takeBack`.
 */
export type OAuthHost = Pick<SsoHost, 'prepare' | 'open' | 'show' | 'cancel'> & {
    expect?(state: string, flow?: string, acc?: string): Promise<void>;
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
 * `app`, the path it comes back to) or `popup`, and when it started.
 */
export type RedirectPending = { acc: string; state: string; flow: string; mode: 'redirect' | 'popup'; app: string; at: number };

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
        return { acc: p.acc, state: p.state, flow: String(p.flow ?? ''), mode: p.mode === 'redirect' ? 'redirect' : 'popup', app: String(p.app ?? '/'), at: p.at };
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
 * load finishes there (`OAuthSignIn.resume`). Only ejabberd's flow (the
 * token in the redirect) survives that: the code flow's PKCE verifier is
 * libtacky's, in the worker the trip ends.
 */
export function popupHost(win: PopupWindow, pollMs = 500, standalone = isStandalone(win)): OAuthHost {
    let popup: Window | null = null;
    let state = '';
    let flow = '';
    let acc = '';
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
    const remember = (m: RedirectPending['mode']) =>
        keep(win, REDIRECT_PENDING_KEY, JSON.stringify({ acc, state, flow, mode: m, app: win.location.pathname || '/', at: Date.now() } satisfies RedirectPending));
    const forget = () => {
        keep(win, REDIRECT_PENDING_KEY, null);
        keep(win, REDIRECT_BACK_KEY, null);
    };
    return {
        async prepare() {
            close();
            state = '';
            flow = '';
            mode = standalone ? 'redirect' : 'popup';
            if (mode === 'popup') {
                popup = win.open('about:blank', '_blank', 'popup,width=520,height=720');
                if (!popup) mode = 'blocked';
            }
            return `${origin()}${POPUP_CALLBACK_PATH}`;
        },
        async expect(s, f, a) {
            state = s;
            flow = f ?? '';
            acc = a ?? '';
        },
        open(url) {
            if (mode !== 'popup') {
                if (flow !== 'implicit' || !win.location.assign) {
                    throw new Error(
                        mode === 'blocked'
                            ? t('The browser blocked the sign-in window. Allow pop-ups for this site, or sign in with your password.')
                            : t('This provider’s page cannot sign in the installed app.'),
                    );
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

/**
 * ejabberd's redirect back, checked as libtacky's oauth_finish checks it
 * (RFC 6749 §4.2.2, §10.12): the server's refusal, then the state, then a
 * bearer token whose scope holds sasl_auth. Answers the token.
 */
export function implicitToken(url: string, state: string): string {
    let back: URL;
    try {
        back = new URL(url);
    } catch {
        throw new Error(t('That sign-in could not be finished here. Start it again.'));
    }
    const got = new URLSearchParams(back.search);
    for (const [k, v] of new URLSearchParams(back.hash.slice(1))) if (!got.has(k)) got.set(k, v);
    const error = got.get('error');
    if (error) {
        const why = got.get('error_description');
        throw new Error(t('The provider refused the sign-in: {reason}', { reason: why ? `${error}: ${why}` : error }));
    }
    const token = got.get('access_token') ?? '';
    if (!state || got.get('state') !== state || !token) throw new Error(t('That sign-in could not be finished here. Start it again.'));
    if ((got.get('token_type') ?? 'bearer').toLowerCase() !== 'bearer') throw new Error(t('That sign-in could not be finished here. Start it again.'));
    const scope = got.get('scope');
    if (scope !== null && !scope.split(' ').includes('sasl_auth')) throw new Error(t('That sign-in could not be finished here. Start it again.'));
    return token;
}

/** What the sign-in asks of libtacky; the add and enable only to finish a redirect back (`resume`). */
export type OAuthApi = Pick<TackyApi, 'accountOauthBegin' | 'accountOauthFinish'> & Partial<Pick<TackyApi, 'accountAdd' | 'accountEnable'>>;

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

    async start(acc: string): Promise<void> {
        const run = ++this.#run;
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
            const begun = await this.#api.accountOauthBegin({ acc, client_name: APP_NAME, client_id: OAUTH_CLIENT_ID, redirect_uri: redirect, ...page });
            if (run !== this.#run) return;
            await host.expect?.(begun.state, begun.flow, acc);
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
     * the callback page left in storage. ejabberd's token is checked as
     * oauth_finish checks it and stored as the account's, which is added
     * and enabled as OAuthGranted does. False when nothing came back.
     */
    async resume(): Promise<boolean> {
        const host = this.#host;
        const back = host?.takeBack?.() ?? null;
        if (!back) return false;
        this.#run++;
        this.#resumed = true;
        this.#url = '';
        this.#error = '';
        this.#acc = back.pending?.acc ?? '';
        try {
            const p = back.pending;
            if (!p || !p.acc || p.flow !== 'implicit' || !this.#api.accountAdd || !this.#api.accountEnable) {
                throw new Error(t('That sign-in could not be finished here. Start it again.'));
            }
            const token = implicitToken(back.url, p.state);
            this.#set('finishing');
            this.#api.accountAdd({ acc: p.acc, oauth_token: token });
            this.#api.accountEnable(p.acc);
            this.#set('done');
            for (const fn of [...this.#signedIn]) fn(p.acc);
        } catch (err) {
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
    return typeof window !== 'undefined' && typeof window.open === 'function' ? popupHost(window) : null;
}
