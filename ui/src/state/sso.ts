import type { Store } from './store.js';
import type { TackyApi } from '../protocol/api.js';
import { Observable } from './observable.js';
import { androidShell } from './android-shell.js';
import { validJid } from './signin-methods.js';
import { buildConfig } from '../build-config.js';
import { t } from '../i18n/index.js';
import { DIRECT, routeKind, routeProxy, type Route } from './route.js';

/**
 * Signing in via the organisation's SSO broker: `backend/SsoLogin.{h,cpp}`.
 *
 * The page never speaks OpenID Connect to GovSSO. GovSSO registers
 * confidential clients, whose secret must sit on a server, so -- like the
 * Estonian state app with its `authenticator` -- this talks to our own broker
 * (anotherim-desktop `docs/sso-broker.md`, the contract), which does the GovSSO
 * half and hands back an XMPP account. The shape is RFC 8252's: a browser,
 * PKCE S256 and a redirect back. What differs from Qt is only where the
 * redirect lands, which is the host's business (`SsoHost` below):
 *
 * - **the desktop shell** listens on 127.0.0.1 for one request, exactly as
 *   `SsoLogin::openLoopback` does, and opens the system browser;
 * - **a browser tab** is its own redirect URI: it goes to the broker and
 *   comes back to itself with `?sso=callback&code=…&state=…`, the verifier
 *   kept in sessionStorage across the trip.
 *
 * What comes back is a JID and a password the broker set on the account, so
 * from `signedIn` on it is an ordinary account. The credential type is
 * carried so a bearer token can replace it without touching this flow.
 */

export type SsoStage = 'idle' | 'browser' | 'exchanging' | 'done' | 'error';

/** What the broker said about the person, for the profile screen (D6). */
export interface SsoProfile {
    display_name: string;
    given_name: string;
    family_name: string;
    /** Only where the deployment has a photo source: base64 bytes and their type. */
    photo?: { type: string; data: string };
}

/** The broker's answer: an account to add. */
export interface SsoAccount {
    jid: string;
    secret: string;
    /** `password` today; whoever adds the account decides what else it could be. */
    type: string;
    profile: SsoProfile;
}

/** One sign-in in flight: what the redirect back is checked and finished with. */
export interface PendingSignIn {
    state: string;
    verifier: string;
    redirectUri: string;
    broker: string;
    clientId: string;
}

/**
 * Where the browser comes back to, and how the token is fetched. Two
 * implementations, `loopbackHost` for the desktop shell and `redirectHost`
 * for a browser tab; a test brings its own.
 */
export interface SsoHost {
    /**
     * Get ready to be called back and say at which URI. The loopback host
     * binds its port here, which is why the URI is not known before.
     * `broker` is the one this sign-in goes to.
     */
    prepare(state: string, broker: string): Promise<string>;
    /**
     * The state, for a host that was prepared before it was known: an OAuth
     * sign-in (`state/oauth-signin.ts`) listens with "" because libtacky
     * makes the state and wants the redirect first.
     */
    expect?(state: string): Promise<void>;
    /**
     * Send the person to `url`. Resolves with the URL the browser came back
     * to, or null when the answer will arrive some other way -- the redirect
     * host navigates away and finishes in `SsoLogin.resume` on the next load.
     */
    open(url: string, pending?: PendingSignIn): Promise<string | null>;
    /**
     * Open the same page again, for a browser that never opened or opened
     * somewhere else. Only where the page stays behind: the loopback host.
     */
    show?(url: string): Promise<void>;
    /** Stop listening; a sign-in abandoned leaves no port open. */
    cancel(): void;
    /** POST a JSON body by `route` and never past it, answering the status and the body as text. */
    post(url: string, body: string, route?: Route): Promise<{ status: number; text: string }>;
}

// -- the pieces the contract fixes --------------------------------------------

const SETTING = 'sso_broker_url';
const WS_SETTING = 'sso_websocket_url';

/** base64url without padding: `QByteArray::Base64UrlEncoding | OmitTrailingEquals`. */
export function base64Url(bytes: Uint8Array): string {
    let bin = '';
    for (const b of bytes) bin += String.fromCharCode(b);
    return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** `SsoLogin::randomUrlSafe`: 16 bytes make the 22-character state, 32 the 43-character verifier. */
export function randomUrlSafe(bytes: number): string {
    const raw = new Uint8Array(bytes);
    crypto.getRandomValues(raw);
    return base64Url(raw);
}

/** RFC 7636 S256: base64url(SHA-256(verifier)), `SsoLogin::pkceChallenge`. */
export async function pkceChallenge(verifier: string): Promise<string> {
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
    return base64Url(new Uint8Array(digest));
}

/** GovSSO speaks et, en and ru; anything else falls back to en, as `SsoLogin::start` picks. */
export function uiLocale(lang: string): 'et' | 'ru' | 'en' {
    const two = lang.slice(0, 2).toLowerCase();
    return two === 'et' || two === 'ru' ? two : 'en';
}

/**
 * Whether a broker may be signed in through: https, or plain http to this
 * machine alone (`localhost` as the whole name, or a loopback address). The
 * token exchange brings the new account's password back over this URL, so
 * anything else would send it in clear -- `SsoLogin::isAllowedBroker`.
 */
export function isAllowedBroker(url: string): boolean {
    let u: URL;
    try {
        u = new URL(url.trim());
    } catch {
        return false;
    }
    if (!u.hostname) return false;
    if (u.protocol === 'https:') return true;
    if (u.protocol !== 'http:') return false;
    const host = u.hostname.toLowerCase();
    if (host === 'localhost') return true;
    if (/^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host)) return true;
    // The URL parser writes an IPv6 host in brackets and in its shortest form.
    return host === '[::1]';
}

/** A broker address as the setting holds it: trimmed, without its trailing slashes. */
export function normaliseBroker(url: string): string {
    return url.trim().replace(/\/+$/, '');
}

/** `GET <broker>/v1/authorize`, its parameters in the order `SsoLogin::start` adds them. */
export function authorizeUrl(
    broker: string,
    p: { clientId: string; redirectUri: string; state: string; challenge: string; locale: string },
): string {
    const q = new URLSearchParams();
    q.append('client_id', p.clientId);
    q.append('response_type', 'code');
    q.append('redirect_uri', p.redirectUri);
    q.append('state', p.state);
    q.append('code_challenge', p.challenge);
    q.append('code_challenge_method', 'S256');
    q.append('ui_locales', p.locale);
    return `${broker}/v1/authorize?${q.toString()}`;
}

/** What a redirect back said, or null when it is not ours (`SsoLogin::handleCallback`). */
export type Callback = { code: string } | { error: string };

export function readCallback(url: string, state: string): Callback | null {
    if (!state) return null;
    let q: URLSearchParams;
    try {
        q = new URL(url).searchParams;
    } catch {
        return null;
    }
    // A stray hit -- a favicon, an old tab, someone else's state -- moves nothing.
    if (q.get('state') !== state) return null;
    const error = q.get('error') ?? '';
    if (error) return { error: q.get('error_description') || error };
    const code = q.get('code') ?? '';
    return code ? { code } : null;
}

/** The `POST /v1/token` body, field for field as `SsoLogin::exchange` writes it. */
export function tokenBody(p: { clientId: string; code: string; verifier: string; redirectUri: string }): string {
    return JSON.stringify({
        grant_type: 'authorization_code',
        client_id: p.clientId,
        code: p.code,
        code_verifier: p.verifier,
        redirect_uri: p.redirectUri,
    });
}

/** A sign-in that failed, in the words the reader is shown. */
export class SsoError extends Error {}

/**
 * Read the broker's answer: `SsoLogin::onTokenReply`. A failure shows the
 * broker's `error_description` verbatim (the contract says so), else what
 * went wrong on the way; an answer without an account, or with an address
 * that cannot be one (no localpart, a resource: issue #310), is refused
 * rather than stored half.
 */
export function readToken(status: number, text: string): SsoAccount {
    let o: Record<string, unknown> = {};
    try {
        const parsed: unknown = JSON.parse(text);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) o = parsed as Record<string, unknown>;
    } catch {
        // Not JSON: an error page from a proxy, say. The status speaks instead.
    }
    if (status < 200 || status >= 300) {
        const desc = typeof o.error_description === 'string' ? o.error_description : '';
        const code = typeof o.error === 'string' ? o.error : '';
        throw new SsoError(
            desc || code || (status ? t('The sign-in service answered {status}.', { status }) : t('The sign-in service could not be reached.')),
        );
    }
    const cred = (o.credential && typeof o.credential === 'object' ? o.credential : {}) as Record<string, unknown>;
    const jid = str(o.jid).trim();
    const secret = str(cred.secret);
    const type = str(cred.type);
    if (!validJid(jid) || !secret || !type) throw new SsoError(t('The sign-in service answered without an account.'));
    // The rest of the answer is the person; the credential is not kept here.
    const profile: SsoProfile = {
        display_name: str(o.display_name),
        given_name: str(o.given_name),
        family_name: str(o.family_name),
    };
    const photo = o.photo as Record<string, unknown> | undefined;
    if (photo && typeof photo === 'object' && str(photo.data)) profile.photo = { type: str(photo.type), data: str(photo.data) };
    return { jid, secret, type, profile };
}

// -- the hosts ------------------------------------------------------------------

type Invoke = <T>(cmd: string, args?: Record<string, unknown>) => Promise<T>;

async function tauriInvoke(): Promise<Invoke> {
    const { invoke } = await import('@tauri-apps/api/core');
    return invoke as Invoke;
}

/**
 * The app's loopback redirect (`src-tauri/src/sso.rs`), for the broker and
 * for OAuth: the shell binds 127.0.0.1 on a port of the system's choosing
 * and answers the one request that carries our state; the page opens in the
 * system browser (`sso_open`, or the Android shell's `openLink`). The token is
 * fetched by the backend (`http request`, Tacky's client over rustls with the
 * installation's certificate answers; https, or http to this machine only):
 * from `tauri://localhost` the page's own POST would be a cross-origin
 * request the broker sends no CORS headers for.
 */
export function loopbackHost(
    http: Pick<TackyApi, 'httpRequest'>,
    load: () => Promise<Invoke> = tauriInvoke,
    openLink: ((url: string) => string) | undefined = androidShell()?.openLink.bind(androidShell()),
): SsoHost {
    // Imported on first use, so a browser build never loads Tauri's API.
    let loaded: Promise<Invoke> | null = null;
    const invoke = () => (loaded ??= load());
    const show = async (url: string) => {
        const answer = openLink?.(url);
        if (answer === undefined) await (await invoke())('sso_open', { url });
        else if (answer.startsWith('error:')) throw new Error(answer.slice(6) || 'no browser');
    };
    return {
        async prepare(state) {
            return (await invoke())<string>('sso_listen', { state });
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
        async post(url, body, route = DIRECT) {
            const proxy = routeProxy(route);
            // `SsoLogin::exchange` gives the broker 30 s.
            const r = await http.httpRequest({
                method: 'POST',
                url,
                body,
                type: 'application/json',
                headers: { Accept: 'application/json' },
                timeout_ms: 30_000,
                // libtacky refuses one it cannot keep to and never sends directly instead.
                ...(proxy ? { proxy } : {}),
            });
            return { status: r.status, text: r.body };
        },
    };
}

/** Where a browser tab keeps its sign-in across the trip to the broker and back. */
export const PENDING_KEY = 'anotherim.sso.pending';

/** The query a browser tab comes back with, besides the broker's own. */
export const CALLBACK_PARAM = 'sso';

/**
 * A browser tab is its own redirect URI: this page, with `?sso=callback`.
 * The exact string has to be registered with the broker, which is what
 * docs/one-client.md tells a deployment. sessionStorage, not
 * localStorage: the trip is one tab's, and a verifier has no business
 * outliving it.
 */
export function redirectHost(win: Pick<Window, 'location' | 'sessionStorage'> = window): SsoHost {
    return {
        async prepare() {
            return pageRedirectUri(win.location);
        },
        async open(url, pending) {
            win.sessionStorage.setItem(PENDING_KEY, JSON.stringify(pending));
            win.location.assign(url);
            return null;
        },
        cancel() {
            win.sessionStorage.removeItem(PENDING_KEY);
        },
        async post(url, body, route = DIRECT) {
            // The browser goes its own way: a route it cannot keep to sends nothing.
            if (routeKind(route) !== 'direct') throw new Error(t('This browser connects directly.'));
            try {
                const r = await fetch(url, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body,
                    cache: 'no-store',
                });
                return { status: r.status, text: await r.text() };
            } catch {
                // A refused preflight looks exactly like an unreachable host.
                return { status: 0, text: '' };
            }
        },
    };
}

/** `<origin><path>?sso=callback`: the page, nothing of its own query kept. */
export function pageRedirectUri(loc: Pick<Location, 'origin' | 'pathname'>): string {
    return `${loc.origin}${loc.pathname}?${CALLBACK_PARAM}=callback`;
}

// -- the controller ---------------------------------------------------------------

type SignedIn = (account: SsoAccount) => void;

/**
 * One sign-in at a time, `SsoLogin`'s stages: idle, browser (the person is at
 * the broker), exchanging (the code is being traded), done, error.
 */
export class SsoLogin extends Observable {
    #store: Store;
    #host: SsoHost;
    #stage: SsoStage = 'idle';
    #error = '';
    #resumed = false;
    #broker = buildConfig.brokerUrl;
    /** Whether the `sso_broker_url` setting names a broker of its own. */
    #brokerSet = false;
    #wsUrl = '';
    #authorizeUrl = '';
    #profile: SsoProfile | null = null;
    #pending: PendingSignIn | null = null;
    #signedIn = new Set<SignedIn>();
    /** Bumped by every start and cancel, so an answer to an old one is dropped. */
    #run = 0;
    /** The way of this sign-in, what the sign-in card chose: the code goes to the broker by it, and the account made connects by it. A browser tab has none. */
    #route: Route = DIRECT;

    constructor(store: Store, host: SsoHost) {
        super();
        this.#store = store;
        this.#host = host;
        store.settings.subscribe((key, value) => {
            if (key === SETTING) this.#applyBroker(value);
            else if (key === WS_SETTING) this.#wsUrl = value.trim();
        });
    }

    get route(): Route {
        return this.#route;
    }

    get stage(): SsoStage {
        return this.#stage;
    }

    get busy(): boolean {
        return this.#stage === 'browser' || this.#stage === 'exchanging';
    }

    get error(): string {
        return this.#error;
    }

    /** A browser tab back from the broker on this load: what came of it has no card up to say it (issue #310). */
    get resumed(): boolean {
        return this.#resumed;
    }

    /** Where the broker lives: the `sso_broker_url` setting, else the build's. */
    get brokerUrl(): string {
        return this.#broker;
    }

    /**
     * The address the build compiled in (`buildConfig.brokerUrl`), so the "custom
     * broker" fold can say what it is replacing and offer it back.
     */
    get defaultBrokerUrl(): string {
        return buildConfig.brokerUrl;
    }

    /**
     * Whether there is a broker to offer at all: one the build named
     * (`buildConfig.brokerNamed`) or one the `sso_broker_url` setting holds.
     * Neither, and the organisation button is not drawn: the compiled-in
     * fallback is the example rig's, which signs nobody in.
     */
    get configured(): boolean {
        return buildConfig.brokerNamed || this.#brokerSet;
    }

    /** Whether an address typed into the fold may be signed in through; "" (the default) may. */
    brokerUrlAllowed(url: string): boolean {
        const v = normaliseBroker(url);
        return v === '' || isAllowedBroker(v);
    }

    /** The URL the browser was sent to, for "Open the sign-in page again". */
    get authorizeUrl(): string {
        return this.#authorizeUrl;
    }

    /** What the broker said about the person; set with `signedIn`, kept until the next start. */
    get profile(): SsoProfile | null {
        return this.#profile;
    }

    /**
     * The WebSocket URL an account made here is given: the setting, else the
     * build's, else none (a desktop account dials the domain over TCP).
     */
    get websocketUrl(): string {
        return this.#wsUrl || buildConfig.websocketUrl;
    }

    /** Read the two settings; `SsoLogin::refresh`, on every store open. */
    async refresh(): Promise<void> {
        const [broker, ws] = await Promise.all([
            this.#store.settings.read(SETTING).catch(() => ''),
            this.#store.settings.read(WS_SETTING).catch(() => ''),
        ]);
        this.#applyBroker(broker);
        this.#wsUrl = ws.trim();
    }

    /**
     * Point the sign-in at another deployment's broker, for good: the
     * `sso_broker_url` setting. "" puts the build's default back. An address
     * that is neither https nor loopback is refused with `error` set and
     * nothing written, and false comes back (`SsoLogin::setBrokerUrl`).
     */
    setBrokerUrl(url: string): boolean {
        const v = normaliseBroker(url);
        if (v && !isAllowedBroker(v)) {
            this.#setError(t('The broker address must start with https://, or your password goes out unprotected.'));
            return false;
        }
        this.#store.settings.set(SETTING, v);
        this.#applyBroker(v);
        return true;
    }

    /** Called with every account the broker hands back (`SsoLogin::signedIn`). */
    onSignedIn(fn: SignedIn): () => void {
        this.#signedIn.add(fn);
        return () => this.#signedIn.delete(fn);
    }

    /** Open the broker's authorize page and wait for the way back. */
    async start(route: Route = DIRECT): Promise<void> {
        if (this.busy) return;
        this.#route = route;
        const run = ++this.#run;
        this.#setError('');
        // WebCrypto exists only in a secure context; over plain http there is
        // no SHA-256 to make the challenge with, so say so rather than fail later.
        if (!globalThis.crypto?.subtle) {
            this.#fail(t('Signing in through your organisation needs a secure page (https).'));
            return;
        }
        // A broker in force from the build or an older setting never went
        // through setBrokerUrl, so it is checked here, before a page is shown.
        if (!isAllowedBroker(this.#broker)) {
            this.#fail(t('The sign-in broker {broker} must use https.', { broker: this.#broker }));
            return;
        }
        const state = randomUrlSafe(16);
        const verifier = randomUrlSafe(32);
        let redirectUri: string;
        try {
            redirectUri = await this.#host.prepare(state, this.#broker);
        } catch {
            if (run === this.#run) this.#fail(t('Could not prepare the sign-in in the browser. Try again.'));
            return;
        }
        if (run !== this.#run) return;
        const pending: PendingSignIn = { state, verifier, redirectUri, broker: this.#broker, clientId: buildConfig.clientId };
        this.#pending = pending;
        const url = authorizeUrl(this.#broker, {
            clientId: pending.clientId,
            redirectUri,
            state,
            challenge: await pkceChallenge(verifier),
            locale: uiLocale(typeof navigator === 'undefined' ? '' : navigator.language),
        });
        if (run !== this.#run) return;
        this.#authorizeUrl = url;
        this.#setStage('browser');
        let back: string | null;
        try {
            back = await this.#host.open(url, pending);
        } catch (err) {
            if (run === this.#run && this.#stage === 'browser') this.#fail(err instanceof Error ? err.message : String(err));
            return;
        }
        if (back !== null && run === this.#run) await this.handleCallback(back);
    }

    /** Whether "Open the sign-in page again" can do anything here. */
    get canReopen(): boolean {
        return this.#stage === 'browser' && !!this.#authorizeUrl && !!this.#host.show;
    }

    reopen(): void {
        if (this.canReopen) void this.#host.show?.(this.#authorizeUrl).catch(() => undefined);
    }

    /**
     * Refuse what the broker handed back -- a credential of a type this build
     * cannot use (`AppController`'s `signedIn` hook) -- in the sign-in's own
     * error line.
     */
    refuse(error: string): void {
        this.#fail(error);
    }

    cancel(): void {
        this.#run++;
        this.#host.cancel();
        this.#pending = null;
        this.#setError('');
        this.#setStage('idle');
    }

    /**
     * The redirect back. False when it is not ours (bad state, no code) -- and
     * then nothing moves, so a stray hit cannot end a real sign-in.
     */
    async handleCallback(url: string): Promise<boolean> {
        const pending = this.#pending;
        if (this.#stage !== 'browser' || !pending) return false;
        const got = readCallback(url, pending.state);
        if (!got) return false;
        if ('error' in got) {
            this.#pending = null;
            this.#fail(got.error);
            return true;
        }
        await this.#exchange(pending, got.code);
        return true;
    }

    /**
     * A browser tab back from the broker: finish what the tab before the
     * redirect started. The query is taken off the address at once, so a
     * reload cannot trade the same code twice (a failed trade spends it).
     */
    async resume(win: Pick<Window, 'location' | 'sessionStorage' | 'history'> = window): Promise<boolean> {
        const back = win.location.href;
        const here = new URL(back);
        if (here.searchParams.get(CALLBACK_PARAM) !== 'callback') return false;
        this.#resumed = true;
        const raw = win.sessionStorage.getItem(PENDING_KEY);
        win.sessionStorage.removeItem(PENDING_KEY);
        for (const k of [CALLBACK_PARAM, 'code', 'state', 'error', 'error_description', 'iss']) here.searchParams.delete(k);
        win.history.replaceState(null, '', `${here.pathname}${here.search}${here.hash}`);
        let pending: PendingSignIn | null = null;
        try {
            pending = raw ? (JSON.parse(raw) as PendingSignIn) : null;
        } catch {
            pending = null;
        }
        this.#run++;
        if (!pending?.state) {
            // Back from a sign-in this tab did not start, or one whose storage
            // was cleared on the way: nothing to check the state against.
            this.#fail(t('That sign-in could not be finished here. Start it again.'));
            return true;
        }
        this.#pending = pending;
        this.#setStage('browser');
        if (await this.handleCallback(back)) return true;
        // Ours by the query, not by the state: a stale or forged return.
        this.#pending = null;
        this.#fail(t('That sign-in could not be finished here. Start it again.'));
        return true;
    }

    async #exchange(pending: PendingSignIn, code: string): Promise<void> {
        const run = this.#run;
        this.#setStage('exchanging');
        // Spent either way: a failed trade uses the code up (the rig proved
        // it), so a retry must start over rather than send this one again.
        this.#pending = null;
        this.#host.cancel();
        let answer: { status: number; text: string };
        try {
            answer = await this.#host.post(
                `${pending.broker}/v1/token`,
                tokenBody({ clientId: pending.clientId, code, verifier: pending.verifier, redirectUri: pending.redirectUri }),
                this.#route,
            );
        } catch (err) {
            if (run === this.#run) this.#fail(err instanceof Error ? err.message : String(err));
            return;
        }
        if (run !== this.#run) return;
        let account: SsoAccount;
        try {
            account = readToken(answer.status, answer.text);
        } catch (err) {
            this.#fail(err instanceof Error ? err.message : String(err));
            return;
        }
        this.#profile = account.profile;
        this.#setStage('done');
        for (const fn of [...this.#signedIn]) {
            try {
                fn(account);
            } catch (err) {
                console.error('anotherim: a sign-in hook threw', err);
            }
        }
    }

    #applyBroker(url: string): void {
        // "" is not a value here: it means the build's default stands.
        const set = normaliseBroker(url) !== '';
        const next = normaliseBroker(url) || buildConfig.brokerUrl;
        if (next === this.#broker && set === this.#brokerSet) return;
        this.#broker = next;
        this.#brokerSet = set;
        this.changed();
    }

    #fail(error: string): void {
        this.#host.cancel();
        this.#error = error;
        this.#stage = 'error';
        this.changed();
    }

    #setError(error: string): void {
        if (this.#error === error) return;
        this.#error = error;
        this.changed();
    }

    #setStage(stage: SsoStage): void {
        if (this.#stage === stage) return;
        this.#stage = stage;
        this.changed();
    }
}

/** The page's sign-in, made on first use with the host this page runs in. */
export function ssoLogin(store: Store, host?: SsoHost): SsoLogin {
    return store.feature('sso', (s) => new SsoLogin(s, host ?? defaultHost(s)));
}

function defaultHost(store: Store): SsoHost {
    return '__TAURI_INTERNALS__' in globalThis ? loopbackHost(store.api) : redirectHost();
}

function str(v: unknown): string {
    return typeof v === 'string' ? v : '';
}
