import type { Store } from './store.js';
import type { TackyApi } from '../protocol/api.js';
import type { AccountOauthFinishArgs } from '../protocol/generated/api.js';
import { Observable, errorText } from './observable.js';
import { androidCallbacks, androidShell, type AndroidShell } from './android-shell.js';
import { oauthUnsupported } from './signin-methods.js';
import { APP_NAME } from '../edition.js';
import { t } from '../i18n/index.js';

/**
 * Signing in on the server's own page (XEP-0493 OAuth), the sign-in
 * screen's default way in (the user, 2026-10-12): the person types their
 * address here and their password on the server's page in a browser; the
 * app gets a token and never sees the password.
 *
 * libtacky does the protocol (`account oauth_begin`: the authorization
 * server from the XMPP server, its RFC 8414 metadata, RFC 7591 client
 * registration, PKCE and the state; `account oauth_finish`: the code traded
 * for the tokens, the account stored without a password, added and
 * enabled). Two flows come back from `oauth_begin` (libtacky 1.0.0-beta7,
 * /data/another-im/oauth-ejabberd-findings.md): `code` (XEP-0493, Prosody's
 * mod_http_oauth2: a code and PKCE) and `implicit` (ejabberd 26.09: its own
 * page and X-OAUTH2, the access token itself in the redirect's query, the
 * JID fixed on the page). The URL the browser came back to goes to
 * `oauth_finish` whole (`url`) when it carries a token or the flow is
 * implicit; a code goes as the code and the state, which every libtacky
 * takes. ejabberd's guard (anotherim-server's mod_oauth_guard) takes the
 * client id `anotherim` with the loopback redirect, so that is the
 * `client_id` named. What is the host's is the way back from the browser
 * (`OAuthHost`):
 *
 * - **the Android app** asks for its private scheme, `im.another.messenger:/oauth`
 *   (RFC 8252 §7.1; anotherim-server's OAuth guard allows it), opens the page
 *   with `AndroidShell.openLink` and is handed the redirect by the activity
 *   (`takeOAuthRedirect`, announced as `__anotherOAuthRedirect`). A shell
 *   without that bridge uses the loopback below;
 * - **the desktop app** listens on 127.0.0.1 for one request
 *   (`src-tauri/src/sso.rs`, the broker sign-in's loopback, RFC 8252 §7.3),
 *   bound before `oauth_begin` is asked, since it wants the `redirect_uri`,
 *   and told the state once it answers (`sso_expect`). The page opens in the
 *   system browser: `sso_open` on the desktop, `AndroidShell.openLink`
 *   (an ACTION_VIEW intent) on Android;
 * - **a browser tab** cannot keep a sign-in across a redirect (the backend's
 *   half of it lives in the worker, which a navigation ends), so it asks for
 *   the out-of-band redirect (libtacky's default, `urn:ietf:wg:oauth:2.0:oob`)
 *   and opens the page in a new tab, where the server shows the code for
 *   the person to paste back here (`submitCode`).
 */

/** The `client_id` ejabberd's page is told (anotherim-server's default client); libtacky's own registration for XEP-0493. */
export const OAUTH_CLIENT_ID = 'anotherim';

/** What a redirect back said: a code, a token (implicit grant), an error, or nothing of ours. */
export type OAuthCallback = { code: string } | { token: true } | { error: string } | null;

/** Read the URL the browser came back to against the state we sent; null for a stray hit. */
export function readOAuthCallback(url: string, state: string): OAuthCallback {
    if (!state) return null;
    let u: URL;
    try {
        u = new URL(url);
    } catch {
        return null;
    }
    // ejabberd answers in the query; an implicit grant elsewhere may use the fragment.
    const q = new URLSearchParams(u.search);
    const f = new URLSearchParams(u.hash.replace(/^#/, ''));
    const get = (k: string) => q.get(k) ?? f.get(k) ?? '';
    if (get('state') !== state) return null;
    const error = get('error');
    if (error) return { error: get('error_description') || error };
    if (get('access_token')) return { token: true };
    const code = get('code');
    return code ? { code } : null;
}

export type OAuthStage = 'idle' | 'asking' | 'browser' | 'code' | 'finishing' | 'done' | 'error' | 'unsupported';

export interface OAuthHost {
    /** Get ready to be called back and say at which URI; '' for out-of-band (the code is pasted). */
    prepare(): Promise<string>;
    /** The state `oauth_begin` made, so the loopback knows the callback that is ours. */
    expect(state: string): Promise<void>;
    /** Send the person to `url`; the URL the browser came back to, or null when the code is pasted. */
    open(url: string): Promise<string | null>;
    /** Open the same page again, for a browser that never opened or opened somewhere else. */
    show(url: string): Promise<void>;
    /** Stop listening; a sign-in abandoned leaves no port open. */
    cancel(): void;
}

type Invoke = <T>(cmd: string, args?: Record<string, unknown>) => Promise<T>;

async function tauriInvoke(): Promise<Invoke> {
    const { invoke } = await import('@tauri-apps/api/core');
    return invoke as Invoke;
}

/**
 * The apps' loopback: the broker sign-in's commands, with the state named
 * after the bind. The page opens through Android's own opener where there
 * is one (the desktop's `xdg-open` and friends are not on a phone).
 */
export function loopbackOAuthHost(
    load: () => Promise<Invoke> = tauriInvoke,
    openLink: ((url: string) => string) | null = androidOpenLink(),
): OAuthHost {
    let loaded: Promise<Invoke> | null = null;
    const invoke = () => (loaded ??= load());
    const show = async (url: string) => {
        if (openLink) {
            const answer = openLink(url);
            if (answer.startsWith('error:')) throw new Error(answer.slice('error:'.length) || 'no browser');
            return;
        }
        await (await invoke())('sso_open', { url });
    };
    return {
        async prepare() {
            return (await invoke())<string>('sso_listen', { state: '' });
        },
        async expect(state) {
            await (await invoke())('sso_expect', { state });
        },
        async open(url) {
            await show(url);
            return (await invoke())<string>('sso_wait');
        },
        show,
        cancel() {
            void invoke()
                .then((i) => i('sso_cancel'))
                .catch(() => undefined);
        },
    };
}

function androidOpenLink(): ((url: string) => string) | null {
    const shell = androidShell();
    return shell?.openLink ? (url) => shell.openLink!(url) : null;
}

/** The Android app's private-scheme redirect (MainActivity.OAUTH_REDIRECT). */
export const ANDROID_REDIRECT = 'im.another.messenger:/oauth';

/** The Android app: the page opened by the system, the redirect handed over by the activity. */
export function androidSchemeHost(shell: Pick<AndroidShell, 'openLink' | 'takeOAuthRedirect'>): OAuthHost {
    let settle: ((url: string | null) => void) | null = null;
    const show = async (url: string) => {
        const answer = shell.openLink?.(url) ?? 'error:no opener';
        if (answer.startsWith('error:')) throw new Error(answer.slice('error:'.length) || 'no browser');
    };
    const stop = () => {
        delete androidCallbacks().__anotherOAuthRedirect;
        settle?.(null);
        settle = null;
    };
    return {
        async prepare() {
            return ANDROID_REDIRECT;
        },
        async expect() {
            // The activity hands over whatever comes back; the state is checked here.
        },
        async open(url) {
            const back = new Promise<string | null>((resolve) => {
                settle = resolve;
                androidCallbacks().__anotherOAuthRedirect = () => {
                    const got = shell.takeOAuthRedirect?.() ?? '';
                    if (got) {
                        settle = null;
                        resolve(got);
                    }
                };
            });
            await show(url);
            return back;
        },
        show,
        cancel: stop,
    };
}

/** A browser tab: the out-of-band redirect, the page in a new tab, the code pasted back. */
export function outOfBandHost(win: Pick<Window, 'open'> = window): OAuthHost {
    return {
        async prepare() {
            return '';
        },
        async expect() {
            // Nothing listens: the code comes back by hand.
        },
        async open(url) {
            win.open(url, '_blank', 'noopener,noreferrer');
            return null;
        },
        async show(url) {
            win.open(url, '_blank', 'noopener,noreferrer');
        },
        cancel() {
            // Nothing to give back.
        },
    };
}

/**
 * One OAuth sign-in at a time. `start(acc)` asks libtacky for the page and
 * opens it; the stage says where it stands: asking (oauth_begin), browser
 * (the person is on the server's page and the loopback waits), code (the
 * page shows a code to paste), finishing (oauth_finish), done (the account
 * is added and connecting: `onSignedIn`), error, or unsupported (the server
 * has no OAuth sign-in: the screen offers the password).
 */
export class OAuthSignIn extends Observable {
    #api: Pick<TackyApi, 'accountOauthBegin' | 'accountOauthFinish'>;
    #host: OAuthHost;
    #stage: OAuthStage = 'idle';
    #error = '';
    #acc = '';
    #state = '';
    #url = '';
    #flow = 'code';
    #run = 0;
    #signedIn = new Set<(jid: string) => void>();

    constructor(api: Pick<TackyApi, 'accountOauthBegin' | 'accountOauthFinish'>, host: OAuthHost) {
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

    /** The account being signed in. */
    get account(): string {
        return this.#acc;
    }

    /** The server's page, for "Open the page again". */
    get authorizeUrl(): string {
        return this.#url;
    }

    get busy(): boolean {
        return this.#stage === 'asking' || this.#stage === 'browser' || this.#stage === 'code' || this.#stage === 'finishing';
    }

    /** Called with the JID of every account an OAuth sign-in added. */
    onSignedIn(fn: (jid: string) => void): () => void {
        this.#signedIn.add(fn);
        return () => this.#signedIn.delete(fn);
    }

    async start(acc: string): Promise<void> {
        const run = ++this.#run;
        this.#host.cancel();
        this.#acc = acc;
        this.#state = '';
        this.#url = '';
        this.#error = '';
        this.#set('asking');
        let redirect: string;
        try {
            redirect = await this.#host.prepare();
        } catch {
            if (run === this.#run) this.#fail(t('Could not open a local port for the browser to come back to.'));
            return;
        }
        if (run !== this.#run) return;
        let begun: { url: string; state: string; flow?: string };
        try {
            begun = await this.#api.accountOauthBegin({
                acc,
                client_name: APP_NAME,
                ...({ client_id: OAUTH_CLIENT_ID } as object),
                ...(redirect ? { redirect_uri: redirect } : {}),
            });
        } catch (err) {
            if (run !== this.#run) return;
            const why = errorText(err);
            this.#host.cancel();
            this.#error = why;
            this.#set(oauthUnsupported(why) ? 'unsupported' : 'error');
            return;
        }
        if (run !== this.#run) return;
        this.#flow = begun.flow ?? 'code';
        if (this.#flow === 'implicit' && !redirect) {
            // ejabberd's page sends the token to the redirect, which a tab
            // with no loopback cannot catch: the password is the way here.
            this.#error = t('This server’s sign-in page cannot hand the sign-in back to a browser tab.');
            this.#set('unsupported');
            return;
        }
        this.#state = begun.state;
        this.#url = begun.url;
        try {
            await this.#host.expect(begun.state);
        } catch (err) {
            if (run === this.#run) this.#fail(errorText(err));
            return;
        }
        if (run !== this.#run) return;
        this.#set(redirect ? 'browser' : 'code');
        let back: string | null;
        try {
            back = await this.#host.open(begun.url);
        } catch (err) {
            if (run === this.#run && this.busy) this.#fail(errorText(err));
            return;
        }
        if (back !== null && run === this.#run) await this.handleCallback(back);
    }

    /** The redirect back; false when it is not ours, and then nothing moves. */
    async handleCallback(url: string): Promise<boolean> {
        if (this.#stage !== 'browser' || !this.#state) return false;
        const got = readOAuthCallback(url, this.#state);
        if (!got) return false;
        if ('error' in got) {
            this.#fail(got.error);
            return true;
        }
        // A token, or ejabberd's flow: the whole URL (libtacky 1.0.0-beta7);
        // a code: the code and the state, which every libtacky takes.
        await this.#finish('code' in got && this.#flow !== 'implicit' ? { code: got.code } : { url });
        return true;
    }

    /** The code the server's page showed, pasted (the out-of-band redirect). */
    async submitCode(code: string): Promise<void> {
        const c = code.trim();
        if (this.#stage !== 'code' || !c) return;
        await this.#finish({ code: c });
    }

    reopen(): void {
        if (this.#url && (this.#stage === 'browser' || this.#stage === 'code')) void this.#host.show(this.#url).catch(() => undefined);
    }

    cancel(): void {
        this.#run++;
        this.#host.cancel();
        this.#state = '';
        this.#error = '';
        this.#set('idle');
    }

    async #finish(back: { code: string } | { url: string }): Promise<void> {
        const run = this.#run;
        const state = this.#state;
        // Spent either way: a code is good for one trade.
        this.#state = '';
        this.#host.cancel();
        this.#set('finishing');
        let jid: string;
        try {
            const args = 'url' in back ? ({ acc: this.#acc, url: back.url } as unknown as AccountOauthFinishArgs) : { acc: this.#acc, code: back.code, state };
            jid = await this.#api.accountOauthFinish(args);
        } catch (err) {
            if (run === this.#run) this.#fail(errorText(err));
            return;
        }
        if (run !== this.#run) return;
        this.#set('done');
        for (const fn of [...this.#signedIn]) fn(jid || this.#acc);
    }

    #fail(error: string): void {
        this.#host.cancel();
        this.#error = error;
        this.#set('error');
    }

    #set(stage: OAuthStage): void {
        this.#stage = stage;
        this.changed();
    }
}

/** The page's OAuth sign-in, made on first use with the host this page runs in. */
export function oauthSignIn(store: Store, host?: OAuthHost): OAuthSignIn {
    return store.feature('oauth-signin', (s) => new OAuthSignIn(s.api, host ?? defaultHost()));
}

function defaultHost(): OAuthHost {
    const shell = androidShell();
    if (shell?.takeOAuthRedirect && shell.openLink) return androidSchemeHost(shell);
    return '__TAURI_INTERNALS__' in globalThis ? loopbackOAuthHost() : outOfBandHost();
}
