import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Store } from '../src/state/store.js';
import { buildConfig } from '../src/build-config.js';
import { waitUntil } from './timing.js';
import {
    authorizeUrl,
    isAllowedBroker,
    loopbackHost,
    pageRedirectUri,
    PENDING_KEY,
    pkceChallenge,
    randomUrlSafe,
    readCallback,
    readToken,
    redirectHost,
    SsoLogin,
    tokenBody,
    uiLocale,
    type PendingSignIn,
    type SsoAccount,
    type SsoHost,
} from '../src/state/sso.js';
import { NO_ADDRESS } from '../src/state/route.js';
import { fakeBackend, flush } from './fake-transport.js';

const BROKER = 'https://sso.example.ee';
const saved = { ...buildConfig };

beforeEach(() => {
    buildConfig.brokerUrl = BROKER;
    buildConfig.clientId = 'another-im-qt';
});

afterEach(() => {
    Object.assign(buildConfig, saved);
});

describe('the pieces the contract fixes', () => {
    it('makes state and verifier of the lengths the broker checks', () => {
        const state = randomUrlSafe(16);
        const verifier = randomUrlSafe(32);
        // 22 and 43 characters of base64url, no padding (docs/sso-broker.md).
        expect(state).toMatch(/^[A-Za-z0-9_-]{22}$/);
        expect(verifier).toMatch(/^[A-Za-z0-9_-]{43}$/);
        expect(randomUrlSafe(16)).not.toBe(state);
    });

    it('computes the S256 challenge of RFC 7636 appendix B', async () => {
        expect(await pkceChallenge('dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk')).toBe(
            'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM',
        );
    });

    it('asks GovSSO in et, ru or en', () => {
        expect(uiLocale('et-EE')).toBe('et');
        expect(uiLocale('ru')).toBe('ru');
        expect(uiLocale('en-GB')).toBe('en');
        expect(uiLocale('fi-FI')).toBe('en');
        expect(uiLocale('')).toBe('en');
    });

    it('writes the authorize URL with the parameters in SsoLogin order', () => {
        const url = authorizeUrl(BROKER, {
            clientId: 'another-im-qt',
            redirectUri: 'http://127.0.0.1:43123/callback',
            state: 'S'.repeat(22),
            challenge: 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM',
            locale: 'et',
        });
        expect(url).toBe(
            'https://sso.example.ee/v1/authorize?client_id=another-im-qt&response_type=code' +
                '&redirect_uri=http%3A%2F%2F127.0.0.1%3A43123%2Fcallback&state=SSSSSSSSSSSSSSSSSSSSSS' +
                '&code_challenge=E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM&code_challenge_method=S256&ui_locales=et',
        );
    });

    it('reads a redirect back only when it carries our state', () => {
        const base = 'http://127.0.0.1:1/callback';
        expect(readCallback(`${base}?code=c0de&state=ours`, 'ours')).toEqual({ code: 'c0de' });
        expect(readCallback(`${base}?code=c0de&state=theirs`, 'ours')).toBeNull();
        expect(readCallback(`${base}?code=c0de`, 'ours')).toBeNull();
        expect(readCallback(`${base}?state=ours`, 'ours')).toBeNull();
        expect(readCallback(`${base}?code=c0de&state=`, '')).toBeNull();
        expect(readCallback('not a url', 'ours')).toBeNull();
        // The broker's error, in its own words when it gave some.
        expect(
            readCallback(`${base}?error=access_denied&error_description=the+sign-in+took+too+long&state=ours`, 'ours'),
        ).toEqual({ error: 'the sign-in took too long' });
        expect(readCallback(`${base}?error=user_cancel&state=ours`, 'ours')).toEqual({ error: 'user_cancel' });
        // A web redirect URI has a query of its own, which the broker appends to.
        expect(readCallback('https://chat.example.ee/?sso=callback&code=c&state=ours', 'ours')).toEqual({ code: 'c' });
    });

    it('writes the token body field for field', () => {
        expect(
            JSON.parse(tokenBody({ clientId: 'another-im-qt', code: 'c0de', verifier: 'v'.repeat(43), redirectUri: 'r' })),
        ).toEqual({
            grant_type: 'authorization_code',
            client_id: 'another-im-qt',
            code: 'c0de',
            code_verifier: 'v'.repeat(43),
            redirect_uri: 'r',
        });
        expect(Object.keys(JSON.parse(tokenBody({ clientId: 'a', code: 'b', verifier: 'c', redirectUri: 'd' })))).toEqual([
            'grant_type',
            'client_id',
            'code',
            'code_verifier',
            'redirect_uri',
        ]);
    });
});

describe('the broker answer', () => {
    const ok = {
        jid: 'k7v2m9q4x1zp@another.im',
        credential: { type: 'password', secret: 's3cret' },
        display_name: 'Mari Maasikas',
        given_name: 'Mari',
        family_name: 'Maasikas',
        photo: { type: 'image/jpeg', data: '/9j/4AAQ' },
        expires_in: 7776000,
    };

    it('gives an account and the person, and keeps no credential in the profile', () => {
        expect(readToken(200, JSON.stringify(ok))).toEqual({
            jid: 'k7v2m9q4x1zp@another.im',
            secret: 's3cret',
            type: 'password',
            profile: {
                display_name: 'Mari Maasikas',
                given_name: 'Mari',
                family_name: 'Maasikas',
                photo: { type: 'image/jpeg', data: '/9j/4AAQ' },
            },
        });
    });

    it('copes with an older broker that sends only display_name, and with no photo', () => {
        const { given_name: _g, family_name: _f, photo: _p, ...old } = ok;
        expect(readToken(200, JSON.stringify(old)).profile).toEqual({
            display_name: 'Mari Maasikas',
            given_name: '',
            family_name: '',
        });
    });

    it('refuses an answer with no account in it', () => {
        expect(() => readToken(200, JSON.stringify({ ...ok, jid: '' }))).toThrow('answered without an account');
        expect(() => readToken(200, JSON.stringify({ ...ok, credential: {} }))).toThrow('answered without an account');
        expect(() => readToken(200, 'nope')).toThrow('answered without an account');
    });

    // Issue #310.
    it.each(['  ', 'chat.example', '@chat.example', 'alice@', 'alice@chat.example/x', 'al ice@chat.example', 'a@b@chat.example'])(
        'refuses an address that cannot be an account: "%s"',
        (jid) => {
            expect(() => readToken(200, JSON.stringify({ ...ok, jid }))).toThrow('answered without an account');
        },
    );

    it('shows error_description verbatim, else the error, else the status', () => {
        expect(() => readToken(400, JSON.stringify({ error: 'invalid_grant', error_description: 'code expired' }))).toThrow(
            /^code expired$/,
        );
        expect(() => readToken(401, JSON.stringify({ error: 'invalid_client' }))).toThrow(/^invalid_client$/);
        expect(() => readToken(502, '<html>Bad gateway</html>')).toThrow('The sign-in service answered 502.');
        expect(() => readToken(0, '')).toThrow('could not be reached');
    });
});

/** A host that does what the test says, and remembers what it was asked. */
function fakeHost() {
    const log: string[] = [];
    let back: (url: string | null) => void = () => undefined;
    const posts: Array<{ url: string; body: string }> = [];
    let answer = { status: 200, text: '' };
    const host: SsoHost & { lastPending?: PendingSignIn } = {
        async prepare(state, broker) {
            log.push(`prepare ${state} ${broker}`);
            return 'http://127.0.0.1:43123/callback';
        },
        open(url, pending) {
            log.push(`open ${url}`);
            host.lastPending = pending;
            return new Promise((resolve) => (back = resolve));
        },
        cancel() {
            log.push('cancel');
        },
        async post(url, body, route) {
            posts.push({ url, body });
            log.push(`post by ${JSON.stringify(route)}`);
            return answer;
        },
    };
    return {
        host,
        log,
        posts,
        comeBack: (url: string | null) => back(url),
        answerWith: (status: number, body: unknown) => (answer = { status, text: JSON.stringify(body) }),
    };
}

/**
 * Until the sign-in has reached the fake host's `open`: start() awaits the
 * host's prepare and WebCrypto's digest first, and how many timer turns those
 * take depends on the machine's load, so a fixed number of flushes flaked.
 */
async function opened(f: ReturnType<typeof fakeHost>): Promise<void> {
    for (let i = 0; i < 200; i++) {
        if (f.log.some((l) => l.startsWith('open '))) return;
        await flush();
    }
    throw new Error(`the sign-in never opened the browser: ${JSON.stringify(f.log)}`);
}

async function newStore() {
    const { transport, backend } = await fakeBackend();
    return { transport, store: new Store(backend) };
}

const ACCOUNT = {
    jid: 'k7v2m9q4x1zp@another.im',
    credential: { type: 'password', secret: 's3cret' },
    display_name: 'Mari Maasikas',
    given_name: 'Mari',
    family_name: 'Maasikas',
};

describe('SsoLogin', () => {
    it('sends the code by the way the sign-in was started with, whatever is chosen meanwhile', async () => {
        const { store } = await newStore();
        const f = fakeHost();
        const sso = new SsoLogin(store, f.host);
        const tor = { proxy: '', tor: true, i2p: false };
        void sso.start(tor);
        await opened(f);
        void sso.start(); // busy: no new sign-in, and no new way for this one
        await sso.handleCallback(`http://127.0.0.1:43123/callback?code=c0de&state=${f.host.lastPending!.state}`);
        expect(f.log.filter((l) => l.startsWith('post'))).toEqual([`post by ${JSON.stringify(tor)}`]);
        expect(sso.route).toEqual(tor);
    });

    it('sends nothing from a browser tab for a way it cannot go', async () => {
        const went: unknown[] = [];
        const was = globalThis.fetch;
        globalThis.fetch = (async (u: unknown) => (went.push(u), new Response('{}'))) as typeof fetch;
        try {
            await expect(redirectHost({} as never).post('https://sso.example.ee/v1/token', '{}', { proxy: 'socks5://h:1', tor: false, i2p: false })).rejects.toThrow('This browser connects directly.');
        } finally {
            globalThis.fetch = was;
        }
        expect(went).toEqual([]);
    });

    it('goes to the broker, trades the code and hands the account on', async () => {
        const { store } = await newStore();
        const f = fakeHost();
        const sso = new SsoLogin(store, f.host);
        const got: SsoAccount[] = [];
        sso.onSignedIn((a) => got.push(a));
        const started = sso.start();
        await opened(f);
        expect(sso.stage).toBe('browser');
        expect(sso.busy).toBe(true);

        const pending = f.host.lastPending!;
        // The broker goes to the host with the state: the shell posts the
        // token exchange there and nowhere else (review 2026-09-29, L8).
        expect(f.log[0]).toBe(`prepare ${pending.state} ${BROKER}`);
        const url = new URL(sso.authorizeUrl);
        expect(`${url.origin}${url.pathname}`).toBe(`${BROKER}/v1/authorize`);
        expect(Object.fromEntries(url.searchParams)).toEqual({
            client_id: 'another-im-qt',
            response_type: 'code',
            redirect_uri: 'http://127.0.0.1:43123/callback',
            state: pending.state,
            code_challenge: await pkceChallenge(pending.verifier),
            code_challenge_method: 'S256',
            ui_locales: uiLocale(typeof navigator === 'undefined' ? '' : navigator.language),
        });

        f.answerWith(200, ACCOUNT);
        f.comeBack(`http://127.0.0.1:43123/callback?code=c0de&state=${pending.state}`);
        await started;
        expect(f.posts).toEqual([
            {
                url: `${BROKER}/v1/token`,
                body: tokenBody({
                    clientId: 'another-im-qt',
                    code: 'c0de',
                    verifier: pending.verifier,
                    redirectUri: 'http://127.0.0.1:43123/callback',
                }),
            },
        ]);
        expect(sso.stage).toBe('done');
        expect(got).toHaveLength(1);
        expect(got[0]!.jid).toBe('k7v2m9q4x1zp@another.im');
        expect(got[0]!.secret).toBe('s3cret');
        expect(sso.profile?.given_name).toBe('Mari');
    });

    it('names the configured client', async () => {
        buildConfig.clientId = 'another-im-js';
        const { store } = await newStore();
        const f = fakeHost();
        const sso = new SsoLogin(store, f.host);
        void sso.start();
        await opened(f);
        expect(new URL(sso.authorizeUrl).searchParams.get('client_id')).toBe('another-im-js');
        f.answerWith(200, ACCOUNT);
        f.comeBack(`http://127.0.0.1:43123/callback?code=c&state=${f.host.lastPending!.state}`);
        await waitUntil(() => f.posts.length > 0);
        expect(JSON.parse(f.posts[0]!.body).client_id).toBe('another-im-js');
    });

    it('shows the broker error from the redirect and trades nothing', async () => {
        const { store } = await newStore();
        const f = fakeHost();
        const sso = new SsoLogin(store, f.host);
        const started = sso.start();
        await opened(f);
        f.comeBack(
            `http://127.0.0.1:43123/callback?error=access_denied&error_description=the+identity+is+below+substantial&state=${f.host.lastPending!.state}`,
        );
        await started;
        expect(sso.stage).toBe('error');
        expect(sso.error).toBe('the identity is below substantial');
        expect(f.posts).toEqual([]);
    });

    it('shows the token error and does not retry the spent code', async () => {
        const { store } = await newStore();
        const f = fakeHost();
        const sso = new SsoLogin(store, f.host);
        const started = sso.start();
        await opened(f);
        const state = f.host.lastPending!.state;
        f.answerWith(400, { error: 'invalid_grant', error_description: 'PKCE verification failed' });
        f.comeBack(`http://127.0.0.1:43123/callback?code=c0de&state=${state}`);
        await started;
        expect(sso.stage).toBe('error');
        expect(sso.error).toBe('PKCE verification failed');
        // The same redirect again finds nothing waiting for it.
        expect(await sso.handleCallback(`http://127.0.0.1:43123/callback?code=c0de&state=${state}`)).toBe(false);
        expect(f.posts).toHaveLength(1);
    });

    it('ignores a stray hit, and cancel gives the port back', async () => {
        const { store } = await newStore();
        const f = fakeHost();
        const sso = new SsoLogin(store, f.host);
        void sso.start();
        await opened(f);
        expect(await sso.handleCallback('http://127.0.0.1:43123/callback?code=c0de&state=forged')).toBe(false);
        expect(sso.stage).toBe('browser');
        sso.cancel();
        expect(sso.stage).toBe('idle');
        expect(f.log.at(-1)).toBe('cancel');
        // A late answer to the cancelled one is dropped.
        f.comeBack(`http://127.0.0.1:43123/callback?code=c0de&state=${f.host.lastPending!.state}`);
        await flush();
        expect(f.posts).toEqual([]);
        expect(sso.stage).toBe('idle');
    });

    it('follows the sso_broker_url setting, and "" means the build default', async () => {
        const { store, transport } = await newStore();
        const sso = new SsoLogin(store, fakeHost().host);
        expect(sso.brokerUrl).toBe(BROKER);
        expect(sso.defaultBrokerUrl).toBe(BROKER);
        transport.event('setting', 'Changed', { key: 'sso_broker_url', value: 'https://rig.example/ ' });
        expect(sso.brokerUrl).toBe('https://rig.example');
        expect(sso.defaultBrokerUrl).toBe(BROKER);
        transport.event('setting', 'Changed', { key: 'sso_broker_url', value: '' });
        expect(sso.brokerUrl).toBe(BROKER);
        expect(sso.setBrokerUrl('https://other.example//')).toBe(true);
        expect(transport.calls('setting', 'set').at(-1)![0]).toEqual({ key: 'sso_broker_url', value: 'https://other.example' });
        expect(sso.brokerUrl).toBe('https://other.example');
    });

    it('refuses a broker that would carry the password in clear, and writes nothing', async () => {
        const { store, transport } = await newStore();
        const sso = new SsoLogin(store, fakeHost().host);
        const writes = transport.calls('setting', 'set').length;
        expect(sso.setBrokerUrl('http://rig.example')).toBe(false);
        expect(sso.error).toMatch(/^The broker address must start with https:\/\//);
        expect(sso.brokerUrl).toBe(BROKER);
        expect(transport.calls('setting', 'set')).toHaveLength(writes);
        // Loopback over plain http is this machine's own, and allowed, as in SsoLogin::isAllowedBroker.
        expect(sso.setBrokerUrl('http://localhost:5173/mock-sso')).toBe(true);
        expect(sso.brokerUrl).toBe('http://localhost:5173/mock-sso');
        expect(sso.brokerUrlAllowed('')).toBe(true);
        expect(sso.brokerUrlAllowed('http://rig.example')).toBe(false);
    });

    it('allows https anywhere and plain http to loopback alone', () => {
        for (const ok of ['https://sso.example.ee', 'https://sso.example.ee:8443/x/', 'http://localhost', 'http://localhost:5173/mock-sso', 'http://127.0.0.1:9', 'http://127.1.2.3', 'http://[::1]:9/'])
            expect(isAllowedBroker(ok), ok).toBe(true);
        for (const no of ['http://rig.example', 'http://localhost.example', 'http://mylocalhost', 'ftp://sso.example.ee', 'sso.example.ee', '', 'https://', 'http://[::2]'])
            expect(isAllowedBroker(no), no).toBe(false);
    });
});

/** Enough of a window for the redirect host: a location, a sessionStorage, a history. */
function fakeWindow(href: string) {
    const items = new Map<string, string>();
    const assigned: string[] = [];
    const replaced: string[] = [];
    const win = {
        location: {
            get href() {
                return current;
            },
            get origin() {
                return new URL(current).origin;
            },
            get pathname() {
                return new URL(current).pathname;
            },
            assign(url: string) {
                assigned.push(url);
            },
        },
        sessionStorage: {
            getItem: (k: string) => items.get(k) ?? null,
            setItem: (k: string, v: string) => void items.set(k, v),
            removeItem: (k: string) => void items.delete(k),
        },
        history: {
            replaceState(_d: unknown, _t: string, url: string) {
                replaced.push(url);
                current = new URL(url, current).href;
            },
        },
    };
    let current = href;
    return { win: win as unknown as Window, items, assigned, replaced, go: (url: string) => (current = url) };
}

describe('the browser round trip', () => {
    it('is its own redirect URI, without its own query', () => {
        expect(pageRedirectUri({ origin: 'https://chat.example.ee', pathname: '/app/' })).toBe(
            'https://chat.example.ee/app/?sso=callback',
        );
    });

    it('keeps the verifier in sessionStorage across the redirect and finishes on the next load', async () => {
        const page = fakeWindow('https://chat.example.ee/app/?backend=worker');
        const before = await newStore();
        const leaving = new SsoLogin(before.store, redirectHost(page.win));
        await leaving.start();
        expect(leaving.stage).toBe('browser');
        expect(page.assigned).toHaveLength(1);
        const asked = new URL(page.assigned[0]!).searchParams;
        expect(asked.get('redirect_uri')).toBe('https://chat.example.ee/app/?sso=callback');
        const kept = JSON.parse(page.items.get(PENDING_KEY)!) as PendingSignIn;
        expect(kept).toEqual({
            state: asked.get('state'),
            verifier: kept.verifier,
            redirectUri: 'https://chat.example.ee/app/?sso=callback',
            broker: BROKER,
            clientId: 'another-im-qt',
        });
        expect(asked.get('code_challenge')).toBe(await pkceChallenge(kept.verifier));

        // The broker sends the tab back, and a fresh page picks it up.
        page.go(`https://chat.example.ee/app/?sso=callback&code=c0de&state=${kept.state}`);
        const after = await newStore();
        const posts: Array<{ url: string; body: string }> = [];
        const host = redirectHost(page.win);
        host.post = async (url, body) => {
            posts.push({ url, body });
            return { status: 200, text: JSON.stringify(ACCOUNT) };
        };
        const back = new SsoLogin(after.store, host);
        const got: SsoAccount[] = [];
        back.onSignedIn((a) => got.push(a));
        expect(await back.resume(page.win)).toBe(true);
        // The code leaves the address bar before it is traded, and the verifier the tab.
        expect(page.replaced).toEqual(['/app/']);
        expect(page.items.has(PENDING_KEY)).toBe(false);
        expect(posts).toEqual([
            {
                url: `${BROKER}/v1/token`,
                body: tokenBody({
                    clientId: 'another-im-qt',
                    code: 'c0de',
                    verifier: kept.verifier,
                    redirectUri: 'https://chat.example.ee/app/?sso=callback',
                }),
            },
        ]);
        expect(back.stage).toBe('done');
        expect(got.map((a) => a.jid)).toEqual(['k7v2m9q4x1zp@another.im']);
    });

    it('does nothing on an ordinary load', async () => {
        const page = fakeWindow('https://chat.example.ee/app/');
        const { store } = await newStore();
        const sso = new SsoLogin(store, redirectHost(page.win));
        expect(await sso.resume(page.win)).toBe(false);
        expect(sso.stage).toBe('idle');
        expect(page.replaced).toEqual([]);
    });

    it('refuses a return it has no sign-in for, or whose state is not the one kept', async () => {
        const page = fakeWindow('https://chat.example.ee/?sso=callback&code=c0de&state=forged');
        const { store } = await newStore();
        const sso = new SsoLogin(store, redirectHost(page.win));
        expect(await sso.resume(page.win)).toBe(true);
        expect(sso.stage).toBe('error');
        expect(page.replaced).toEqual(['/']);

        const again = fakeWindow('https://chat.example.ee/?sso=callback&code=c0de&state=forged');
        again.items.set(
            PENDING_KEY,
            JSON.stringify({ state: 'kept', verifier: 'v', redirectUri: 'https://chat.example.ee/?sso=callback', broker: BROKER, clientId: 'x' }),
        );
        const posts: string[] = [];
        const host = redirectHost(again.win);
        host.post = async (url) => {
            posts.push(url);
            return { status: 200, text: '' };
        };
        const other = new SsoLogin((await newStore()).store, host);
        expect(await other.resume(again.win)).toBe(true);
        expect(other.stage).toBe('error');
        expect(posts).toEqual([]);
    });
});

describe('the Tauri shell\'s loopback host', () => {
    it('asks the shell for the port by state alone and has the backend post the token', async () => {
        const invoked: Array<[string, unknown]> = [];
        const load = async () =>
            (async (cmd: string, args?: Record<string, unknown>) => {
                invoked.push([cmd, args]);
                return 'http://127.0.0.1:4711/callback';
            }) as <T>(cmd: string, args?: Record<string, unknown>) => Promise<T>;
        const asked: unknown[] = [];
        const http = {
            httpRequest: async (args: Record<string, unknown>) => {
                asked.push(args);
                return { status: 400, body: '{"error_description":"code expired"}', url: String(args.url) };
            },
        };
        const host = loopbackHost(http as never, load);
        expect(await host.prepare('st4te', BROKER)).toBe('http://127.0.0.1:4711/callback');
        expect(invoked).toEqual([['sso_listen', { state: 'st4te' }]]);
        const answer = await host.post(`${BROKER}/v1/token`, '{"code":"c"}');
        expect(answer).toEqual({ status: 400, text: '{"error_description":"code expired"}' });
        expect(asked).toEqual([
            {
                method: 'POST',
                url: `${BROKER}/v1/token`,
                body: '{"code":"c"}',
                type: 'application/json',
                headers: { Accept: 'application/json' },
                timeout_ms: 30_000,
            },
        ]);
        // By the way chosen: Tor and I2P where they listen when no address was given, a half-made choice as it is, for libtacky to refuse.
        asked.length = 0;
        for (const r of [{ proxy: 'socks5://u:p@h:1', tor: false, i2p: false }, { proxy: '', tor: true, i2p: false }, { proxy: 'socks5://h:9150', tor: true, i2p: false }, { proxy: '', tor: false, i2p: true }, { proxy: NO_ADDRESS, tor: false, i2p: false }])
            await host.post(`${BROKER}/v1/token`, '{"code":"c"}', r);
        expect(asked.map((a) => (a as { proxy: string }).proxy)).toEqual(['socks5://u:p@h:1', 'socks5://127.0.0.1:9050', 'socks5://h:9150', 'socks5://127.0.0.1:4447', NO_ADDRESS]);
        // No shell command carries the token exchange any more.
        expect(invoked.map(([cmd]) => cmd)).not.toContain('sso_token');
    });
});
