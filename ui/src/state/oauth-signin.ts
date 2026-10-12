import type { Store } from './store.js';
import type { TackyApi } from '../protocol/api.js';
import { Observable, errorText } from './observable.js';
import { androidCallbacks, androidShell, type AndroidShell } from './android-shell.js';
import { loopbackHost, type SsoHost } from './sso.js';
import { oauthUnsupported } from './signin-methods.js';
import { APP_NAME } from '../edition.js';

/**
 * Signing in on the server's own page (OAuth), the sign-in screen's default
 * way in: the address here, the password on the server's page in the
 * browser. libtacky does the protocol (`account oauth_begin`: XEP-0493's
 * code flow on Prosody, ejabberd's own page and X-OAUTH2; `oauth_finish
 * -url` with the URL the browser came back to, which it checks and trades
 * for the account's tokens, adding and enabling the account). The way back
 * is the broker sign-in's host (`state/sso.ts`): the apps' loopback on the
 * desktop, and on Android the private scheme `im.another.messenger:/oauth`
 * the activity hands over. A browser tab has neither: it signs in with the
 * password instead.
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

    /** `host` null: no way back from the browser here (a browser tab). */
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

    /** Whether there is a way back from the browser here (not in a browser tab). */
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
            const begun = await this.#api.accountOauthBegin({ acc, client_name: APP_NAME, client_id: OAUTH_CLIENT_ID, redirect_uri: redirect });
            if (run !== this.#run) return;
            await host.expect?.(begun.state);
            this.#url = begun.url;
            this.#set('browser');
            const back = await host.open(begun.url);
            if (back === null || run !== this.#run) return;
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
    if (shell?.takeOAuthRedirect && shell.openLink) return androidSchemeHost(shell);
    return '__TAURI_INTERNALS__' in globalThis ? loopbackHost(store.api) : null;
}
