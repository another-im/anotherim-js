import type { Store } from './store.js';
import type { TackyApi } from '../protocol/api.js';
import { Observable, errorText } from './observable.js';
import { androidCallbacks, androidShell, type AndroidShell } from './android-shell.js';
import { loopbackHost, type SsoHost } from './sso.js';
import { oauthUnsupported } from './signin-methods.js';
import { APP_NAME } from '../edition.js';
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
 * comes back to this origin's callback page (`popupHost`).
 */

export type OAuthStage = 'idle' | 'asking' | 'browser' | 'finishing' | 'done' | 'error' | 'unsupported';

/** What OAuth needs of a browser-return host: the broker's, without the token POST. */
export type OAuthHost = Pick<SsoHost, 'prepare' | 'expect' | 'open' | 'show' | 'cancel'>;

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
 * server. It posts its own URL to the window that opened it and closes.
 */
export const POPUP_CALLBACK_PATH = '/oauth/callback';

/** What the popup host needs of the tab's window. */
export type PopupWindow = Pick<Window, 'open' | 'addEventListener' | 'removeEventListener'> & { location: { origin: string } };

/**
 * A browser tab: the server's page in a popup, back at this origin's
 * callback page. The popup is opened blank in `prepare`, while the click
 * that started the sign-in is still running (`start` calls it before its
 * first await): one opened once oauth_begin has answered would be blocked.
 * `open` sends it to the page and takes only a message from this origin,
 * from that popup, naming the callback and the state libtacky made
 * (`oauth_finish` checks the state too). A popup the user closes is a
 * cancel; a blocked one an error, which offers the password.
 */
export function popupHost(win: PopupWindow, pollMs = 500): OAuthHost {
    let popup: Window | null = null;
    let state = '';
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
        const got = back.searchParams.get('state') ?? new URLSearchParams(back.hash.slice(1)).get('state');
        return got === state;
    };
    return {
        async prepare() {
            close();
            state = '';
            popup = win.open('about:blank', '_blank', 'popup,width=520,height=720');
            if (!popup) throw new Error(t('The browser blocked the sign-in window. Allow pop-ups for this site and try again, or sign in with your password.'));
            return `${origin()}${POPUP_CALLBACK_PATH}`;
        },
        async expect(s) {
            state = s;
        },
        open(url) {
            const w = popup;
            if (!w || w.closed) return Promise.resolve(null);
            return new Promise<string | null>((resolve) => {
                const finish = (back: string | null) => {
                    win.removeEventListener('message', onMessage);
                    clearInterval(timer);
                    stop = null;
                    resolve(back);
                };
                const onMessage = (e: MessageEvent) => {
                    if (e.origin !== origin() || e.source !== w || !ours(e.data)) return;
                    finish(e.data);
                    close();
                };
                const timer = setInterval(() => {
                    if (w.closed) finish(null);
                }, pollMs);
                stop = () => finish(null);
                win.addEventListener('message', onMessage as EventListener);
                w.location.replace(url);
            });
        },
        async show() {
            popup?.focus();
        },
        cancel: close,
    };
}

/** One sign-in at a time; `onSignedIn` hears the JID of the account it added. */
export class OAuthSignIn extends Observable {
    #api: Pick<TackyApi, 'accountOauthBegin' | 'accountOauthFinish'>;
    #host: OAuthHost | null;
    #stage: OAuthStage = 'idle';
    #error = '';
    #acc = '';
    #url = '';
    #run = 0;
    #signedIn = new Set<(jid: string) => void>();

    /** `host` null: no way back from the browser here. */
    constructor(api: Pick<TackyApi, 'accountOauthBegin' | 'accountOauthFinish'>, host: OAuthHost | null) {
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
            await host.expect?.(begun.state);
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
