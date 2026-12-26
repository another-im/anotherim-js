// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { deviceLoginFromUri } from '../src/protocol/xmpp-uri.js';
import { SITE_TIMEOUT_MS, Site, parseSite, site, siteLogin } from '../src/state/site.js';
import { Store } from '../src/state/store.js';
import { Registration } from '../src/state/registration.js';
import { guest } from '../src/state/guest.js';
import { WEB_APPS, guestServer } from '../src/state/guest-link.js';
import { conversationsImport } from '../src/state/conversations-import.js';
import { oauthSignIn } from '../src/state/oauth-signin.js';
import type { AimSignInCard } from '../src/views/signin-card.js';
import '../src/views/signin-card.js';
import { fakeBackend } from './fake-transport.js';
import { WAIT } from './timing.js';

const A = { domain: 'chat.example.org', websocket: 'wss://chat.example.org:5443/ws' };
const B = { domain: 'second.example', websocket: 'wss://ws.second.example/xmpp' };

let info: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
    info = vi.spyOn(console, 'info').mockImplementation(() => undefined);
});
afterEach(() => {
    site.use([]);
    document.body.replaceChildren();
    vi.unstubAllEnvs();
    vi.useRealTimers();
    vi.restoreAllMocks();
});

const answer = (body: string, status = 200, type = 'application/json') => vi.fn(async () => new Response(body, { status, headers: { 'content-type': type } })) as unknown as typeof fetch;

describe('the list a site.json holds', () => {
    it('is its two fields, unknown ones ignored, names in lower case, a domain once', () => {
        expect(parseSite(JSON.stringify([{ ...A, domain: 'Chat.Example.org', extra: 1 }, B, { ...B, websocket: 'wss://other.example/' }]))).toEqual([A, B]);
    });

    it('takes wss alone, and ws on localhost', () => {
        const first = (websocket: unknown) => () => parseSite(JSON.stringify([{ domain: 'chat.example.org', websocket }]));
        expect(first('ws://localhost:5280/ws')()).toEqual([{ domain: 'chat.example.org', websocket: 'ws://localhost:5280/ws' }]);
        for (const bad of ['ws://chat.example.org/ws', 'ws://localhost.example.org/ws', 'https://chat.example.org/ws', 'javascript:alert(1)', 'wss://', 'wss://a:b@chat.example.org/ws', 'wss://chat.example.org/ws#x', 'wss://chat.example.org/a b', '/ws', '', 5, null]) {
            expect(first(bad), String(bad)).toThrow('its first entry is not valid');
        }
    });

    it('takes valid names alone: a bad later entry is left out, a bad first one costs the file', () => {
        const names = ['<b>x</b>', 'a b.example', 'ann@chat.example.org', 'chat.example.org/x', '', `${'a.'.repeat(130)}org`, 7, undefined];
        for (const domain of names) {
            expect(parseSite(JSON.stringify([A, { ...B, domain }])), String(domain)).toEqual([A]);
            expect(() => parseSite(JSON.stringify([{ ...B, domain }, A])), String(domain)).toThrow();
        }
        expect(parseSite(JSON.stringify([A, null, 'x', [], B]))).toEqual([A, B]);
    });

    it('is no more than twenty entries, and nothing of a file that is none', () => {
        const many = Array.from({ length: 50 }, (_, i) => ({ ...A, domain: `d${i}.example` }));
        expect(parseSite(JSON.stringify(many))).toHaveLength(20);
        for (const text of ['<!doctype html><html></html>', '', '{}', '[]', 'null', '"x"', JSON.stringify(A), `[${' '.repeat(70_000)}]`]) expect(() => parseSite(text), text.slice(0, 20)).toThrow();
    });
});

describe('asking for it', () => {
    it('is done once, past every cache, following nothing', async () => {
        const s = new Site();
        const get = answer(JSON.stringify([A, B]));
        const told = vi.fn();
        s.subscribe(told);
        expect(s.server).toBe('another.im');
        await Promise.all([s.ask('/site.json', get), s.ask('/site.json', get)]);
        expect(get).toHaveBeenCalledTimes(1);
        expect(get).toHaveBeenCalledWith('/site.json', expect.objectContaining({ cache: 'no-store', redirect: 'error' }));
        expect(told).toHaveBeenCalledTimes(1);
        expect(s.servers).toEqual([A.domain, B.domain]);
        expect(s.server).toBe(A.domain);
    });

    it.each(['application/json', 'Application/JSON; charset=utf-8', 'text/json', 'application/problem+json'])('is taken as %s', async (type) => {
        const s = new Site();
        await s.ask('/site.json', answer(JSON.stringify([A]), 200, type));
        expect(s.server).toBe(A.domain);
    });

    it.each([
        ['a 404', answer(JSON.stringify([A]), 404)],
        ['a page in its place', answer('<!doctype html><title>app</title>', 200, 'text/html')],
        ['the list as a page', answer(JSON.stringify([A]), 200, 'text/html; charset=utf-8')],
        ['the list as plain text', answer(JSON.stringify([A]), 200, 'text/plain')],
        ['a type that only begins as JSON', answer(JSON.stringify([A]), 200, 'application/jsonp')],
        ['no type', vi.fn(async () => new Response(new TextEncoder().encode(JSON.stringify([A])))) as unknown as typeof fetch],
        ['rubbish', answer('[{"domain":')],
        ['no network', vi.fn(async () => Promise.reject(new TypeError('Failed to fetch'))) as unknown as typeof fetch],
    ])('%s leaves all as it was, in one log line', async (_what, get) => {
        const s = new Site();
        const told = vi.fn();
        s.subscribe(told);
        await s.ask('/site.json', get);
        expect([s.server, s.servers, s.websocketFor('ann@chat.example.org')]).toEqual(['another.im', ['another.im'], '']);
        expect(told).not.toHaveBeenCalled();
        expect(info).toHaveBeenCalledTimes(1);
    });

    it.each([
        ['an answer that never comes', () => new Promise<Response>(() => undefined)],
        ['a body that never ends', async () => ({ ok: true, status: 200, headers: new Headers({ 'content-type': 'application/json' }), text: () => new Promise<string>(() => undefined) }) as unknown as Response],
    ])('%s is given up on, the request ended', async (_what, get) => {
        vi.useFakeTimers();
        const s = new Site();
        let signal: AbortSignal | undefined;
        const done = vi.fn();
        void s.ask('/site.json', ((_u: unknown, init: RequestInit) => ((signal = init.signal!), get())) as unknown as typeof fetch).then(done);
        await vi.advanceTimersByTimeAsync(SITE_TIMEOUT_MS - 1);
        expect(done).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(2);
        expect(done).toHaveBeenCalled();
        expect(signal!.aborted).toBe(true);
        expect(s.server).toBe('another.im');
        expect(info).toHaveBeenCalledTimes(1);
    });

    it('gives an address to exactly its domain', () => {
        site.use([A, B]);
        expect(site.websocketFor('ann@Chat.example.org/web')).toBe(A.websocket);
        expect(site.websocketFor('second.example')).toBe(B.websocket);
        for (const other of ['example.org', 'ann@x.chat.example.org', 'ann@another.im', '']) expect(site.websocketFor(other), other).toBe('');
    });
});

describe('the accounts it reaches', () => {
    const added = (f: Awaited<ReturnType<typeof fakeBackend>>) => f.transport.calls('account', 'add').map(([a]) => a);

    it('a new one of a listed domain; the address given goes first; another domain gets none', async () => {
        const f = await fakeBackend();
        const store = new Store(f.backend);
        site.use([A, B]);
        store.signIn('ann@chat.example.org', 'pw');
        store.signIn('bob@chat.example.org', 'pw', 'wss://typed.example/ws');
        store.signIn('cat@elsewhere.example', 'pw');
        expect(added(f).map((a) => (a as { websocket_url?: string }).websocket_url)).toEqual([A.websocket, 'wss://typed.example/ws', undefined]);
    });

    it('never one that is here already', async () => {
        const backend = new Backend(new MockTransport({ autoScript: false, accounts: ['ann@chat.example.org'] }), { timeoutMs: 2000 });
        const store = new Store(backend);
        await backend.start();
        await store.begin();
        const add = vi.spyOn(store.api, 'accountAdd').mockImplementation(() => undefined);
        site.use([A]);
        store.signIn('ann@chat.example.org', 'new password');
        expect(add.mock.calls[0]![0]).not.toHaveProperty('websocket_url');
        await backend.stop();
    });

    it('the sign-up, which hands it on to the account; a typed one goes first', async () => {
        const f = await fakeBackend();
        const reg = new Registration(new Store(f.backend));
        site.use([A]);
        reg.start('chat.example.org');
        expect(reg.url).toBe(A.websocket);
        reg.start('chat.example.org', 'wss://typed.example/ws');
        expect(reg.url).toBe('wss://typed.example/ws');
        reg.start('elsewhere.example');
        expect(reg.url).toBe('');
        reg.dispose();
    });

    it('a sign-in code that names no address; one that does keeps its own', () => {
        const uri = 'xmpp:ann%40chat.example.org?login;token=a%2Bb;ua=u;mech=HT-SHA-256-NONE;omemo=5#x';
        const login = deviceLoginFromUri(uri)!;
        expect(siteLogin(login, uri)).toEqual({ ...login, uri });
        site.use([A]);
        const got = siteLogin(login, uri);
        expect(deviceLoginFromUri(got.uri)).toEqual({ ...login, ws: A.websocket });
        expect(got.uri).toContain(';omemo=5;');
        const own = `${uri.replace('#x', '')};ws=${encodeURIComponent('wss://own.example/ws')}`;
        expect(siteLogin(deviceLoginFromUri(own)!, own).uri).toBe(own);
    });
});

describe('the guest page', () => {
    it("signs guests in on the first domain, after the build's own and a known deployment's", () => {
        const at = (origin: string) => ({ location: { origin } });
        site.use([A, B]);
        expect(guestServer(at('https://chat.example.org'))).toBe('chat.example.org');
        expect(guestServer(at(new URL(WEB_APPS['another.im']!).origin))).toBe('another.im');
        vi.stubEnv('VITE_GUEST_SERVER', 'build.example');
        expect(guestServer(at('https://chat.example.org'))).toBe('build.example');
    });

    it('open before the file came, no longer calls its own room another server’s, and joins by the address', async () => {
        const f = await fakeBackend();
        const g = guest(new Store(f.backend));
        g.open({ room: 'standup@mux.chat.example.org', token: 'T' });
        expect(g.problem).toBe('foreign');
        site.use([A]);
        expect(g.problem).toBe('');
        g.setName('Ann');
        void g.join();
        await vi.waitFor(() => expect(f.transport.calls('account', 'add')).toHaveLength(1), WAIT);
        expect(f.transport.calls('account', 'add')[0]![0]).toMatchObject({ acc: 'chat.example.org', anonymous: 1, websocket_url: A.websocket });
    });
});

describe('<aim-signin-card>', () => {
    async function mount(store: Store | null = null, props: Partial<AimSignInCard> = {}) {
        const el = document.createElement('aim-signin-card');
        el.store = store;
        el.sources = ['xmpp'];
        Object.assign(el, props);
        document.body.append(el);
        await el.updateComplete;
        return el;
    }
    const q = <T extends Element = HTMLElement>(el: AimSignInCard, sel: string) => el.shadowRoot!.querySelector<T>(sel);
    const choices = (el: AimSignInCard) => [...el.shadowRoot!.querySelectorAll('.choice:not(.custom) .pname')].map((x) => x.textContent!.trim());

    it('offers the first domain once the file is in, and the others in the provider’s list', async () => {
        const el = await mount();
        expect(q(el, '.suffix')!.textContent).toBe('@another.im');
        site.use([A, B]);
        await el.updateComplete;
        expect(q(el, '.provider-name')!.textContent).toBe('chat.example.org');
        expect(q(el, '.suffix')!.textContent).toBe('@chat.example.org');
        q<HTMLButtonElement>(el, '.change-provider')!.click();
        await el.updateComplete;
        expect(choices(el)).toEqual(['chat.example.org', 'second.example']);
        const picks = el.shadowRoot!.querySelectorAll<HTMLInputElement>('.pick-default');
        expect([...picks].map((p) => p.checked)).toEqual([true, false]);
        picks[1]!.dispatchEvent(new Event('change'));
        await el.updateComplete;
        expect(el.chosenServer).toBe('second.example');
        expect(q(el, '.provider-go')!.textContent!.trim()).toBe('Use second.example');
    });

    it('leaves a server typed or named by a link as it is', async () => {
        const el = await mount();
        q<HTMLButtonElement>(el, '.change-provider')!.click();
        await el.updateComplete;
        const name = q<HTMLInputElement>(el, '#server-name')!;
        name.value = 'typed.example';
        name.dispatchEvent(new Event('focus'));
        name.dispatchEvent(new Event('input'));
        const linked = await mount(null, { presetServer: 'link.example' });
        const ours = await mount(null, { presetServer: 'another.im' });
        site.use([A]);
        await Promise.all([el.updateComplete, linked.updateComplete, ours.updateComplete]);
        expect([el.chosenServer, linked.chosenServer, ours.chosenServer]).toEqual(['typed.example', 'link.example', 'another.im']);
    });

    it('a sign-up opened before the file came asks the deployment’s server, by its address', async () => {
        const f = await fakeBackend();
        const el = await mount(new Store(f.backend), { stage: 'register' });
        await vi.waitFor(() => expect(f.transport.calls('register', 'connect')).toHaveLength(1), WAIT);
        site.use([A]);
        await vi.waitFor(() => expect(f.transport.calls('register', 'connect')).toHaveLength(2), WAIT);
        expect(f.transport.calls('register', 'connect').map(([a]) => a)).toEqual([
            expect.objectContaining({ domain: 'another.im' }),
            expect.objectContaining({ domain: 'chat.example.org', url: A.websocket }),
        ]);
        expect(f.transport.calls('register', 'cancel')).toHaveLength(1);
        expect(el.chosenServer).toBe('chat.example.org');
    });

    it.each([
        [true, 'ann@chat.example.org', [['ann@chat.example.org', { websocket_url: A.websocket }]]],
        [false, 'ann@chat.example.org', []],
        [true, 'ann@elsewhere.example', []],
    ])('an account imported from Conversations gets the address only when it is new here and of a listed domain (%s, %s)', async (created, acc, wanted) => {
        const f = await fakeBackend();
        const store = new Store(f.backend);
        vi.spyOn(conversationsImport(store), 'result', 'get').mockReturnValue({ acc, created } as never);
        const set = vi.spyOn(store.api, 'accountSet').mockImplementation(() => undefined);
        site.use([A]);
        const el = await mount(store, { stage: 'conversations' });
        q(el, 'aim-signin-conversations')!.dispatchEvent(new CustomEvent('conversations-imported', { detail: { acc }, bubbles: true, composed: true }));
        expect(set.mock.calls).toEqual(wanted);
    });

    it("gives the server's own sign-in page the address too: the deployment's for its domain, the one typed over it, none for another (libtacky 1.5)", async () => {
        const f = await fakeBackend();
        const store = new Store(f.backend);
        const host = { prepare: async () => 'https://web.example/oauth/callback', open: async () => null, cancel: () => undefined };
        const begin = vi.spyOn(store.api, 'accountOauthBegin').mockRejectedValue(new Error('timed out waiting for the server'));
        oauthSignIn(store, host as never);
        site.use([A]);
        const el = await mount(store);
        const go = async (address: string) => {
            const n = begin.mock.calls.length;
            const input = q<HTMLInputElement>(el, '#address')!;
            input.value = address;
            input.dispatchEvent(new Event('input'));
            await el.updateComplete;
            q(el, 'form.oauth-form')!.dispatchEvent(new Event('submit', { cancelable: true }));
            await vi.waitFor(() => expect(begin.mock.calls.length).toBe(n + 1), WAIT);
            await vi.waitFor(() => expect(q(el, '.banner')?.textContent).toContain('timed out'), WAIT);
            return begin.mock.calls[n]![0];
        };
        const back = async () => {
            q<HTMLButtonElement>(el, '.back')!.click();
            await el.updateComplete;
        };
        expect(await go('ann@elsewhere.example')).not.toHaveProperty('websocket_url');
        await back();
        expect(await go('ann')).toMatchObject({ acc: 'ann@chat.example.org', websocket_url: A.websocket });
        // Again, by the same.
        q<HTMLButtonElement>(el, '.oauth-retry')!.click();
        await vi.waitFor(() => expect(begin.mock.calls.length).toBe(3), WAIT);
        expect(begin.mock.calls[2]![0]).toMatchObject({ websocket_url: A.websocket });
        await vi.waitFor(() => expect(q(el, '.banner')?.textContent).toContain('timed out'), WAIT);
        await back();
        (el as unknown as { websocketUrl: string }).websocketUrl = ' wss://typed.example/ws ';
        expect(await go('ann')).toMatchObject({ websocket_url: 'wss://typed.example/ws' });
    });
});
