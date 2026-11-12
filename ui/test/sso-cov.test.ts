import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Store } from '../src/state/store.js';
import { buildConfig } from '../src/build-config.js';
import { PENDING_KEY, redirectHost, SsoLogin, type PendingSignIn, type SsoAccount, type SsoHost } from '../src/state/sso.js';
import { fakeBackend, flush } from './fake-transport.js';

/*
 * The organisation sign-in where it goes wrong: no WebCrypto, a broker in
 * clear, a port that cannot be opened, a browser that cannot be shown, a
 * token exchange that cannot be posted, a hook that throws; and the two
 * browser tab's fetch.
 */

const BROKER = 'https://sso.example.ee';
const saved = { ...buildConfig };

beforeEach(() => {
    buildConfig.brokerUrl = BROKER;
    buildConfig.clientId = 'another-im-js';
});

afterEach(() => {
    Object.assign(buildConfig, saved);
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

const ACCOUNT = { jid: 'k7@another.im', credential: { type: 'password', secret: 's3cret' }, display_name: 'Mari' };

function host(over: Partial<SsoHost> = {}) {
    const log: string[] = [];
    let back: (url: string | null) => void = () => undefined;
    const h: SsoHost & { lastPending?: PendingSignIn } = {
        async prepare() {
            log.push('prepare');
            return 'http://127.0.0.1:43123/callback';
        },
        open(_url, pending) {
            log.push('open');
            h.lastPending = pending;
            return new Promise((resolve) => (back = resolve));
        },
        cancel() {
            log.push('cancel');
        },
        async post() {
            return { status: 200, text: JSON.stringify(ACCOUNT) };
        },
        ...over,
    };
    return { h, log, comeBack: (url: string | null) => back(url) };
}

async function sso(h: SsoHost) {
    const { backend } = await fakeBackend();
    return new SsoLogin(new Store(backend), h);
}

async function until(cond: () => boolean) {
    for (let i = 0; i < 200 && !cond(); i++) await flush();
    expect(cond()).toBe(true);
}

describe('a sign-in that cannot begin', () => {
    it('says a secure page is needed where there is no WebCrypto', async () => {
        vi.stubGlobal('crypto', {});
        const f = host();
        const s = await sso(f.h);
        await s.start();
        expect(s.stage).toBe('error');
        expect(s.error).toBe('Signing in through your organisation needs a secure page (https).');
        expect(f.log).toEqual(['cancel']);
    });

    it('refuses a broker in clear that the build named, before any page', async () => {
        buildConfig.brokerUrl = 'http://sso.example.ee';
        const f = host();
        const s = await sso(f.h);
        await s.start();
        expect(s.error).toBe('The SSO broker http://sso.example.ee is not an https address; refusing to sign in over plain http.');
        expect(f.log).not.toContain('prepare');
    });

    it('says so when the port for the way back cannot be opened', async () => {
        const f = host({
            async prepare() {
                throw new Error('EADDRINUSE');
            },
        });
        const s = await sso(f.h);
        await s.start();
        expect(s.stage).toBe('error');
        expect(s.error).toBe('Could not open a local port for the browser to come back to.');
    });

    it('drops a port that came after the sign-in was cancelled', async () => {
        let ready: (uri: string) => void = () => undefined;
        let fail: (e: Error) => void = () => undefined;
        const f = host({
            prepare: () =>
                new Promise((res, rej) => {
                    ready = res;
                    fail = rej;
                }),
        });
        const s = await sso(f.h);
        const p = s.start();
        s.cancel();
        ready('http://127.0.0.1:1/callback');
        await p;
        expect(s.stage).toBe('idle');
        expect(f.log).not.toContain('open');
        const q = s.start();
        s.cancel();
        fail(new Error('late'));
        await q;
        expect(s.stage).toBe('idle');
        expect(s.error).toBe('');
    });

    it('shows the browser that could not be opened as the error', async () => {
        const f = host({
            async open() {
                throw new Error('no browser');
            },
        });
        const s = await sso(f.h);
        await s.start();
        expect(s.stage).toBe('error');
        expect(s.error).toBe('no browser');
        const g = host({
            open() {
                return Promise.reject('plain');
            },
        });
        const t = await sso(g.h);
        await t.start();
        expect(t.error).toBe('plain');
    });
});

describe('while the browser is out', () => {
    it('opens the same page again where the host can, and not elsewhere', async () => {
        const shown: string[] = [];
        const f = host({ show: async (url) => void shown.push(url) });
        const s = await sso(f.h);
        expect(s.canReopen).toBe(false);
        void s.start();
        await until(() => f.log.includes('open'));
        expect(s.canReopen).toBe(true);
        s.reopen();
        expect(shown).toEqual([s.authorizeUrl]);
        s.cancel();
        expect(s.canReopen).toBe(false);
        s.reopen();
        expect(shown).toHaveLength(1);

        const g = host();
        const t = await sso(g.h);
        void t.start();
        await until(() => g.log.includes('open'));
        expect(t.canReopen).toBe(false);
    });

    it('swallows a reopen the host could not do', async () => {
        const f = host({ show: () => Promise.reject(new Error('gone')) });
        const s = await sso(f.h);
        void s.start();
        await until(() => f.log.includes('open'));
        s.reopen();
        await flush();
        expect(s.stage).toBe('browser');
    });

    it('takes a refusal of what came back into its error line', async () => {
        const f = host();
        const s = await sso(f.h);
        s.refuse('This build cannot use a bearer token.');
        expect(s.stage).toBe('error');
        expect(s.error).toBe('This build cannot use a bearer token.');
        expect(f.log).toEqual(['cancel']);
    });
});

describe('the token exchange', () => {
    it('shows a post that could not be made, as an Error or as anything thrown', async () => {
        for (const [thrown, said] of [
            [new Error('connection reset'), 'connection reset'],
            ['timeout', 'timeout'],
        ] as const) {
            const f = host({
                async post() {
                    throw thrown;
                },
            });
            const s = await sso(f.h);
            const p = s.start();
            await until(() => f.log.includes('open'));
            f.comeBack(`http://127.0.0.1:43123/callback?code=c&state=${f.h.lastPending!.state}`);
            await p;
            expect(s.stage).toBe('error');
            expect(s.error).toBe(said);
        }
    });

    it('drops an answer to a sign-in cancelled while trading', async () => {
        let answer: (r: { status: number; text: string }) => void = () => undefined;
        let refuse: (e: Error) => void = () => undefined;
        const f = host({
            post: () =>
                new Promise((res, rej) => {
                    answer = res;
                    refuse = rej;
                }),
        });
        const s = await sso(f.h);
        const got: SsoAccount[] = [];
        s.onSignedIn((a) => got.push(a));
        const p = s.start();
        await until(() => f.log.includes('open'));
        f.comeBack(`http://127.0.0.1:43123/callback?code=c&state=${f.h.lastPending!.state}`);
        await until(() => s.stage === 'exchanging');
        s.cancel();
        answer({ status: 200, text: JSON.stringify(ACCOUNT) });
        await p;
        expect(s.stage).toBe('idle');
        expect(got).toEqual([]);
        // A failure after a cancel is not shown either.
        const q = s.start();
        await until(() => f.log.filter((l) => l === 'open').length === 2);
        f.comeBack(`http://127.0.0.1:43123/callback?code=c&state=${f.h.lastPending!.state}`);
        await until(() => s.stage === 'exchanging');
        s.cancel();
        refuse(new Error('late'));
        await q;
        expect(s.error).toBe('');
    });

    it('hands the account to every hook though one throws', async () => {
        const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
        const f = host();
        const s = await sso(f.h);
        const got: string[] = [];
        s.onSignedIn(() => {
            throw new Error('hook broke');
        });
        s.onSignedIn((a) => got.push(a.jid));
        const p = s.start();
        await until(() => f.log.includes('open'));
        f.comeBack(`http://127.0.0.1:43123/callback?code=c&state=${f.h.lastPending!.state}`);
        await p;
        expect(s.stage).toBe('done');
        expect(got).toEqual(['k7@another.im']);
        expect(errors).toHaveBeenCalledWith('anotherim: a sign-in hook threw', expect.any(Error));
    });
});

describe('the browser tab', () => {
    function tab(search: string, stored: string | null) {
        const store = new Map<string, string>();
        if (stored !== null) store.set(PENDING_KEY, stored);
        const replaced: string[] = [];
        return {
            replaced,
            store,
            win: {
                location: { href: `https://chat.example.ee/app${search}`, origin: 'https://chat.example.ee', pathname: '/app', assign: () => undefined },
                sessionStorage: {
                    getItem: (k: string) => store.get(k) ?? null,
                    setItem: (k: string, v: string) => void store.set(k, v),
                    removeItem: (k: string) => void store.delete(k),
                },
                history: { replaceState: (_s: unknown, _t: string, url: string) => void replaced.push(url) },
            } as never,
        };
    }

    it('refuses a return whose kept sign-in is not JSON, and takes the query off', async () => {
        const t = tab('?sso=callback&code=c&state=s&keep=1', '{not json');
        const s = await sso(host().h);
        expect(await s.resume(t.win)).toBe(true);
        expect(s.stage).toBe('error');
        expect(s.error).toBe('That sign-in could not be finished here. Start it again.');
        expect(t.replaced).toEqual(['/app?keep=1']);
        expect(t.store.has(PENDING_KEY)).toBe(false);
    });

    it('posts the token with fetch, and an unreachable broker reads as status 0', async () => {
        const calls: Array<[string, RequestInit]> = [];
        vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
            calls.push([url, init]);
            return { status: 201, text: async () => '{"ok":1}' };
        });
        const h = redirectHost(tab('', null).win);
        expect(await h.post(`${BROKER}/v1/token`, '{"code":"c"}')).toEqual({ status: 201, text: '{"ok":1}' });
        expect(calls[0]![1]).toMatchObject({ method: 'POST', body: '{"code":"c"}', cache: 'no-store' });
        vi.stubGlobal('fetch', async () => {
            throw new TypeError('Failed to fetch');
        });
        expect(await h.post(`${BROKER}/v1/token`, '{}')).toEqual({ status: 0, text: '' });
    });
});
