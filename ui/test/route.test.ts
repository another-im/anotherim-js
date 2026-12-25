// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { ACCOUNT } from '../src/protocol/mock/fixtures.js';
import { Store } from '../src/state/store.js';
import { Registration } from '../src/state/registration.js';
import { AccountSettings, accountSettings } from '../src/state/account-settings.js';
import { AccountsState, accountsState, stateText } from '../src/state/accounts.js';
import { DIRECT, NO_ADDRESS, routeAddress, routeFields, routeKind, routeOf, routesByBrowser, webSocketOnly } from '../src/state/route.js';
import { liveRouteText, type AimAccountFields } from '../src/views/account-fields.js';
import type { AimRouteChooser } from '../src/views/route-chooser.js';
import type { AimSignInCard } from '../src/views/signin-card.js';
import { fakeBackend, flush } from './fake-transport.js';
import '../src/views/route-chooser.js';
import '../src/views/account-fields.js';
import '../src/views/signin-card.js';
import { WAIT } from './timing.js';
import { buildConfig } from '../src/build-config.js';
import { oauthSignIn } from '../src/state/oauth-signin.js';

// The desktop and Android shells choose a route and the connection by hand; the tests run as one of them.
vi.mock('../src/state/route.js', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../src/state/route.js')>()),
    routesByBrowser: vi.fn(() => false),
    webSocketOnly: vi.fn(() => false),
}));

/** The browser tab: no route, and the WebSocket alone. */
function asBrowserTab() {
    vi.mocked(routesByBrowser).mockReturnValue(true);
    vi.mocked(webSocketOnly).mockReturnValue(true);
}

afterEach(() => {
    document.body.replaceChildren();
    vi.mocked(routesByBrowser).mockReturnValue(false);
    vi.mocked(webSocketOnly).mockReturnValue(false);
});

const ACC = 'me@another.im';
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('the route on the wire', () => {
    it('reads a row: absent columns are direct, tor outranks i2p, flags as libtacky encodes them', () => {
        expect(routeOf(undefined)).toEqual(DIRECT);
        expect(routeOf({})).toEqual(DIRECT);
        expect(routeOf({ proxy: ' socks5://h:1080 ', tor: 0 })).toEqual({ proxy: 'socks5://h:1080', tor: false, i2p: false });
        expect(routeOf({ proxy: '', tor: 1 })).toEqual({ proxy: '', tor: true, i2p: false });
        expect(routeOf({ proxy: '', i2p: true })).toEqual({ proxy: '', tor: false, i2p: true });
        expect(routeOf({ tor: true, i2p: true })).toEqual({ proxy: '', tor: true, i2p: false });
    });

    it('names the choice: tor, i2p, a proxy of its own, else direct', () => {
        expect(routeKind(DIRECT)).toBe('direct');
        expect(routeKind({ proxy: '', tor: true, i2p: false })).toBe('tor');
        expect(routeKind({ proxy: 'socks5://127.0.0.1:4447', tor: false, i2p: true })).toBe('i2p');
        expect(routeKind({ proxy: 'socks5://h:1', tor: false, i2p: false })).toBe('proxy');
    });

    it('says where it goes as host:port, the scheme and the login dropped, Tor and I2P at their defaults', () => {
        expect(routeAddress(DIRECT)).toBe('');
        expect(routeAddress({ proxy: '', tor: true, i2p: false })).toBe('127.0.0.1:9050');
        expect(routeAddress({ proxy: '', tor: false, i2p: true })).toBe('127.0.0.1:4447');
        expect(routeAddress({ proxy: 'socks5://127.0.0.1:9150', tor: true, i2p: false })).toBe('127.0.0.1:9150');
        expect(routeAddress({ proxy: 'socks5://user:p@ss@proxy.example:1080', tor: false, i2p: false })).toBe('proxy.example:1080');
        expect(routeAddress({ proxy: 'socks5://[::1]:1080', tor: false, i2p: false })).toBe('[::1]:1080');
    });

    it('sends only what differs from direct', () => {
        expect(routeFields(DIRECT)).toEqual({});
        expect(routeFields({ proxy: '', tor: true, i2p: false })).toEqual({ tor: true });
        expect(routeFields({ proxy: 'socks5://h:4447', tor: false, i2p: true })).toEqual({ proxy: 'socks5://h:4447', i2p: true });
        expect(routeFields({ proxy: 'socks5://h:1', tor: false, i2p: false })).toEqual({ proxy: 'socks5://h:1' });
    });
});

describe('a broker’s account', () => {
    it('is added by the route the card chose', async () => {
        const { ssoLogin, SsoLogin } = await import('../src/state/sso.js');
        let back: ((a: unknown) => void) | undefined;
        vi.spyOn(SsoLogin.prototype, 'onSignedIn').mockImplementation((fn) => ((back = fn as never), () => undefined));
        await import('../src/views/sso-signin.js');
        const transport = new MockTransport({ autoScript: false, accounts: [] });
        const backend = new Backend(transport);
        await backend.start();
        const store = new Store(backend);
        await store.begin();
        const signIn = vi.spyOn(store, 'signIn').mockImplementation(() => undefined);
        ssoLogin(store);
        vi.spyOn(SsoLogin.prototype, 'route', 'get').mockReturnValue({ proxy: '', tor: true, i2p: false });
        back!({ jid: 'owl@another.im', secret: 's', type: 'password', profile: {} });
        expect(signIn.mock.calls[0]!.slice(0, 2)).toEqual(['owl@another.im', 's']);
        expect(signIn.mock.calls[0]![3]).toEqual({ tor: true });
        vi.restoreAllMocks();
        await backend.stop();
    });
});

/** A chooser in a form, rendered. */
async function chooser(init: Partial<{ proxy: string; tor: boolean; i2p: boolean }> = {}) {
    const form = document.createElement('form');
    const el = document.createElement('aim-route-chooser');
    Object.assign(el, init);
    form.append(el);
    document.body.append(form);
    await el.updateComplete;
    const changes: unknown[] = [];
    el.addEventListener('route-change', (e) => changes.push((e as CustomEvent).detail));
    const pick = async (v: string) => {
        const select = el.querySelector<HTMLSelectElement>('select')!;
        select.value = v;
        select.dispatchEvent(new Event('change'));
        await el.updateComplete;
    };
    const type = async (sel: string, v: string) => {
        const input = el.querySelector<HTMLInputElement>(sel)!;
        input.value = v;
        input.dispatchEvent(new Event('input'));
        await el.updateComplete;
    };
    return { el, form, changes, pick, type };
}

describe('<aim-route-chooser>', () => {
    it('offers Directly, Through Tor, Through I2P and Through a SOCKS5 proxy, with no field while direct', async () => {
        const { el } = await chooser();
        expect(el.querySelector('label')!.textContent).toBe('Connect');
        expect([...el.querySelectorAll('option')].map((o) => o.textContent)).toEqual([
            'Directly',
            'Through Tor',
            'Through I2P',
            'Through a SOCKS5 proxy',
        ]);
        expect(el.querySelector('input')).toBeNull();
        expect(el.querySelector('.route-hint')).toBeNull();
        expect(el.value).toEqual(DIRECT);
    });

    it('maps each choice to the wire, the text trimmed, and keeps each choice its own text', async () => {
        const { el, changes, pick, type } = await chooser();
        await pick('tor');
        expect(el.querySelector<HTMLInputElement>('#route-tor')!.placeholder).toBe('socks5://127.0.0.1:9050');
        expect(el.querySelector('.route-field label')!.textContent).toBe("Tor's SOCKS port");
        expect(el.querySelector('.route-hint')!.textContent).toContain('Tor Browser uses 9150');
        expect(el.value).toEqual({ proxy: '', tor: true, i2p: false });
        await type('#route-tor', ' socks5://127.0.0.1:9150 ');
        expect(el.value).toEqual({ proxy: 'socks5://127.0.0.1:9150', tor: true, i2p: false });
        await pick('i2p');
        expect(el.querySelector<HTMLInputElement>('#route-i2p')!.placeholder).toBe('socks5://127.0.0.1:4447');
        expect(el.querySelector('.route-field label')!.textContent).toBe("I2P's SOCKS port");
        expect(el.querySelector('.route-hint')!.textContent).toContain('.i2p address');
        expect(el.value).toEqual({ proxy: '', tor: false, i2p: true });
        await pick('proxy');
        expect(el.querySelector<HTMLInputElement>('#route-proxy')!.placeholder).toBe('socks5://host:port');
        expect(el.querySelector('.route-hint')!.textContent).toContain('socks5://user:password@host:port');
        await type('#route-proxy', 'socks5://u:p@h:1080');
        expect(el.value).toEqual({ proxy: 'socks5://u:p@h:1080', tor: false, i2p: false });
        // Back to Tor: what was typed there is still there.
        await pick('tor');
        expect(el.querySelector<HTMLInputElement>('#route-tor')!.value).toBe(' socks5://127.0.0.1:9150 ');
        expect(el.value).toEqual({ proxy: 'socks5://127.0.0.1:9150', tor: true, i2p: false });
        await pick('direct');
        expect(el.value).toEqual(DIRECT);
        expect(changes.at(-1)).toEqual(DIRECT);
        expect(changes).toHaveLength(7);
    });

    it('a proxy with no address is never the direct route, and says what is missing once told', async () => {
        const { el, changes, pick, type } = await chooser();
        await pick('proxy');
        expect(el.value).toEqual({ proxy: NO_ADDRESS, tor: false, i2p: false });
        expect(changes.at(-1)).toEqual({ proxy: NO_ADDRESS, tor: false, i2p: false });
        expect(routeKind(el.value)).toBe('proxy');
        // Handed back by the host, the field stays empty.
        el.proxy = NO_ADDRESS;
        await el.updateComplete;
        expect(el.querySelector<HTMLInputElement>('#route-proxy')!.value).toBe('');
        expect(el.querySelector('.route-problem')).toBeNull();
        el.told = true;
        await el.updateComplete;
        expect(el.querySelector('.route-problem')!.textContent).toBe('Enter the address, as socks5://host:port.');
        await type('#route-proxy', '10.0.0.1');
        expect(el.querySelector('.route-problem')!.textContent).toBe('Write the address as socks5://host:port.');
        await type('#route-proxy', 'socks5://10.0.0.1:1080');
        expect(el.querySelector('.route-problem')).toBeNull();
        // Tor's and I2P's own address: empty is theirs by default, a wrong one is wrong there too.
        for (const kind of ['tor', 'i2p']) {
            await pick(kind);
            expect(el.querySelector('.route-problem')).toBeNull();
            await type(`#route-${kind}`, '9150');
            expect(el.querySelector('.route-problem')!.textContent).toBe('Write the address as socks5://host:port.');
        }
    });

    it('takes a route back: tor, then i2p, then a proxy of its own, else direct', async () => {
        const { el } = await chooser({ proxy: 'socks5://127.0.0.1:9150', tor: true });
        expect(el.route).toBe('tor');
        expect(el.querySelector<HTMLInputElement>('#route-tor')!.value).toBe('socks5://127.0.0.1:9150');
        el.tor = false;
        el.i2p = true;
        el.proxy = '';
        await el.updateComplete;
        expect(el.route).toBe('i2p');
        expect(el.querySelector<HTMLInputElement>('#route-i2p')!.value).toBe('');
        el.i2p = false;
        el.proxy = 'socks5://h:1080';
        await el.updateComplete;
        expect([el.route, el.querySelector<HTMLInputElement>('#route-proxy')!.value]).toEqual(['proxy', 'socks5://h:1080']);
        el.proxy = '';
        await el.updateComplete;
        expect(el.route).toBe('direct');
    });

    it('submits the form around it on Enter, and says route-submit where there is none', async () => {
        const { el, form, pick } = await chooser();
        await pick('proxy');
        const input = el.querySelector<HTMLInputElement>('#route-proxy')!;
        expect(input.form).toBe(form);
        const bare = document.createElement('aim-route-chooser');
        document.body.append(bare);
        await bare.updateComplete;
        const select = bare.querySelector<HTMLSelectElement>('select')!;
        select.value = 'tor';
        select.dispatchEvent(new Event('change'));
        await bare.updateComplete;
        let submitted = 0;
        bare.addEventListener('route-submit', () => submitted++);
        bare.querySelector<HTMLInputElement>('#route-tor')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
        expect(submitted).toBe(1);
    });
});

describe('Store.signIn and the route', () => {
    it('adds the account with proxy, tor and i2p only when set, before the enable', async () => {
        const { transport, backend } = await fakeBackend();
        const store = new Store(backend);
        store.signIn('a@x.org', 'pw');
        store.signIn('b@x.org', 'pw', '', { proxy: '', tor: false, i2p: false });
        store.signIn('c@x.org', 'pw', '', { tor: true });
        store.signIn('d@x.org', 'pw', '', { proxy: ' socks5://127.0.0.1:4447 ', i2p: true });
        store.signIn('e@x.org', 'pw', '', { proxy: 'socks5://u:p@h:1080', host: 'xmpp.x.org' });
        expect(transport.calls('account', 'add').map(([a]) => a)).toEqual([
            { acc: 'a@x.org', password: 'pw' },
            { acc: 'b@x.org', password: 'pw' },
            { acc: 'c@x.org', password: 'pw', tor: true },
            { acc: 'd@x.org', password: 'pw', proxy: 'socks5://127.0.0.1:4447', i2p: true },
            { acc: 'e@x.org', password: 'pw', host: 'xmpp.x.org', proxy: 'socks5://u:p@h:1080' },
        ]);
        // Each add goes before its enable, so the first connect is on the route.
        const order = transport.sent.filter((f) => f[0] === 'account').map((f) => `${f[1]} ${(f[2] as { acc: string }).acc}`);
        expect(order.indexOf('add c@x.org')).toBeLessThan(order.indexOf('enable c@x.org'));
    });
});

describe('Registration and the route', () => {
    it('connects by the route, and keeps it for the account it makes', async () => {
        const { transport, backend } = await fakeBackend();
        const store = new Store(backend);
        const reg = new Registration(store);
        reg.start('pond.example', '', { proxy: ' socks5://127.0.0.1:9150 ', tor: true, i2p: false });
        expect(transport.calls('register', 'connect')[0]![0]).toEqual({
            token: reg.token,
            domain: 'pond.example',
            proxy: 'socks5://127.0.0.1:9150',
            tor: true,
        });
        expect(reg.route).toEqual({ proxy: 'socks5://127.0.0.1:9150', tor: true, i2p: false });
        reg.start('pond.example', '', { proxy: '', tor: false, i2p: true });
        expect(transport.calls('register', 'connect')[1]![0]).toEqual({ token: reg.token, domain: 'pond.example', i2p: true });
        reg.start('pond.example');
        expect(transport.calls('register', 'connect')[2]![0]).toEqual({ token: reg.token, domain: 'pond.example' });
        expect(reg.route).toEqual(DIRECT);
    });
});

describe('AccountSettings and the route', () => {
    async function loaded(row: Record<string, unknown> = {}) {
        const { transport, backend } = await fakeBackend();
        const store = new Store(backend);
        const s = new AccountSettings(store, ACC);
        transport.answer('account', 'get', { acc: ACC, enabled: true, password: 'pw', ...row } as never);
        transport.answer('nick', 'get', 'Me');
        await flush();
        return { transport, store, s };
    }

    it('reads the route from the row, direct when the row has none', async () => {
        expect((await loaded()).s.route).toEqual(DIRECT);
        expect((await loaded({ proxy: '', tor: true })).s.route).toEqual({ proxy: '', tor: true, i2p: false });
        expect((await loaded({ proxy: 'socks5://h:4447', i2p: true })).s.route).toEqual({ proxy: 'socks5://h:4447', tor: false, i2p: true });
    });

    it('saves a changed route as one account set with proxy, tor and i2p, done when the fence answers', async () => {
        const { transport, store, s } = await loaded();
        const rail = accountsState(store);
        let saved = 0;
        s.onSaved(() => saved++);
        // Unchanged: nothing goes.
        s.save('pw', 'Me');
        expect(transport.calls('account', 'set')).toHaveLength(0);
        s.save('pw', 'Me', undefined, undefined, undefined, undefined, { proxy: ' socks5://h:1080 ', tor: false, i2p: false });
        const sets = transport.calls('account', 'set');
        expect(sets).toHaveLength(1);
        expect(sets[0]![0]).toEqual({ acc: ACC, proxy: 'socks5://h:1080', tor: false, i2p: false });
        // A request, so a refusal has somewhere to land; the get after it is the fence.
        expect(sets[0]![1]).toBeTypeOf('number');
        expect(transport.calls('account', 'get').at(-1)![0]).toEqual({ acc: ACC, field: 'proxy' });
        expect([s.saving, s.status]).toEqual([true, 'Saving']);
        transport.answer('account', 'get', 'socks5://h:1080');
        await flush();
        expect([s.saving, s.status, s.statusError, s.routeError]).toEqual([false, 'Saved', false, '']);
        expect(s.route).toEqual({ proxy: 'socks5://h:1080', tor: false, i2p: false });
        expect(saved).toBe(2);
        // The rail follows without reading the row again.
        expect(rail.routeKind(ACC)).toBe('proxy');
    });

    it("surfaces libtacky's refusal: Not saved, and the reason in full", async () => {
        const { transport, s } = await loaded();
        let saved = 0;
        s.onSaved(() => saved++);
        s.save('pw', 'Me', undefined, undefined, undefined, undefined, { proxy: 'socks5://h:1', tor: false, i2p: false });
        transport.fail('account', 'set', 'Invalid proxy: the username and the password are 255 bytes at most');
        transport.answer('account', 'get', '');
        await flush();
        expect([s.saving, s.status, s.statusError]).toEqual([false, 'Not saved', true]);
        expect(s.routeError).toBe('Invalid proxy: the username and the password are 255 bytes at most');
        expect(s.route).toEqual(DIRECT);
        expect(saved).toBe(0);
    });

    it('sends the nick first and the route last', async () => {
        const { transport, s } = await loaded();
        s.save('pw', 'New', undefined, undefined, undefined, undefined, { proxy: '', tor: true, i2p: false });
        expect(transport.calls('account', 'set')).toHaveLength(0);
        transport.answer('nick', 'set', null);
        await flush();
        expect(transport.calls('account', 'set')[0]![0]).toEqual({ acc: ACC, proxy: '', tor: true, i2p: false });
    });
});

describe('the rail and the route', () => {
    it('says via Tor, via I2P or via proxy on the way up and connected, and leaves failures alone', () => {
        expect(stateText('connected', true, true, 'tor')).toBe('connected via Tor');
        expect(stateText('connecting', true, true, 'tor')).toBe('connecting via Tor…');
        expect(stateText('waiting', true, true, 'i2p')).toBe('reconnecting via I2P…');
        expect(stateText('authenticating', true, true, 'proxy')).toBe('signing in via proxy…');
        expect(stateText('binding', true, true, 'proxy')).toBe('signing in via proxy…');
        expect(stateText('connected', true, true, 'direct')).toBe('connected');
        expect(stateText('conn-error', true, true, 'tor')).toBe('connection failed');
        expect(stateText('connected', false, true, 'tor')).toBe('disabled');
        expect(stateText('connected', true, false, 'proxy')).toBe('checking…');
    });

    it('reads each account’s route from its row on refresh and on Added, once at a time', async () => {
        const { transport, backend } = await fakeBackend();
        const store = new Store(backend);
        const a = new AccountsState(store);
        const lists = transport.calls('account', 'list');
        transport.deliver(['result', lists[0]![1]!, [ACC]]);
        transport.deliver(['result', lists[1]![1]!, [ACC]]);
        await flush();
        expect(transport.calls('account', 'get').map(([x]) => x)).toEqual([{ acc: ACC }]);
        // An Added while the read is out asks nothing more.
        transport.event('account', 'Added', { acc: ACC });
        expect(transport.calls('account', 'get')).toHaveLength(1);
        transport.answer('account', 'get', { acc: ACC, enabled: true, proxy: '', tor: true });
        await flush();
        transport.event('conn', 'State', { acc: ACC, state: 'connecting' });
        expect(a.route(ACC)).toEqual({ proxy: '', tor: true, i2p: false });
        expect(a.label(ACC)).toBe('connecting via Tor…');
        transport.event('account', 'Added', { acc: 'new@x.org' });
        expect(transport.calls('account', 'get').at(-1)![0]).toEqual({ acc: 'new@x.org' });
        transport.answer('account', 'get', { acc: 'new@x.org', enabled: true, proxy: 'socks5://127.0.0.1:4447', i2p: true });
        await flush();
        expect(a.routeKind('new@x.org')).toBe('i2p');
    });

    it('words the live route on the account page', () => {
        expect(liveRouteText('tor', '127.0.0.1:9050', true)).toBe('Connected through Tor at 127.0.0.1:9050.');
        expect(liveRouteText('tor', '127.0.0.1:9050', false)).toBe('Connecting through Tor at 127.0.0.1:9050…');
        expect(liveRouteText('i2p', '127.0.0.1:4447', true)).toBe('Connected through I2P at 127.0.0.1:4447.');
        expect(liveRouteText('proxy', '127.0.0.1:1080', true)).toBe('Connected through 127.0.0.1:1080.');
        expect(liveRouteText('proxy', '127.0.0.1:1080', false)).toBe('Connecting through 127.0.0.1:1080…');
    });
});

/** The mock, opened. */
async function mockStore(accounts?: string[]) {
    const backend = new Backend(new MockTransport({ autoScript: false, ...(accounts ? { accounts } : {}) }), { timeoutMs: 2000 });
    await backend.start();
    const store = new Store(backend);
    await store.begin();
    return { backend, store };
}

describe('the account page and the route', () => {
    /** The account page; `before` sets up the stored account first. */
    async function page(before?: (store: Store) => void) {
        const { backend, store } = await mockStore();
        before?.(store);
        accountsState(store);
        const el = document.createElement('aim-account-fields') as AimAccountFields;
        el.store = store;
        el.acc = ACCOUNT;
        document.body.append(el);
        // The account's row and its state read (each an answer from the mock) before the page is looked at.
        await vi.waitFor(async () => {
            expect(accountSettings(store, ACCOUNT).password).not.toBe('');
            expect(accountsState(store).known(ACCOUNT)).toBe(true);
            await el.updateComplete;
        }, WAIT);
        const root = el.shadowRoot!;
        const route = () => root.querySelector<AimRouteChooser>('aim-route-chooser')!;
        const settle = async () => {
            await route()?.updateComplete;
            await el.updateComplete;
            await wait(30);
            await el.updateComplete;
        };
        const pick = async (v: string) => {
            const select = route().querySelector<HTMLSelectElement>('select')!;
            select.value = v;
            select.dispatchEvent(new Event('change'));
            await settle();
        };
        const type = async (v: string) => {
            const input = route().querySelector<HTMLInputElement>('input')!;
            input.value = v;
            input.dispatchEvent(new Event('input'));
            await settle();
        };
        const save = async () => {
            root.querySelector<HTMLButtonElement>('button.save')!.click();
            // A route saved is an answer away (account set_route): the status says Saving until it comes.
            await vi.waitFor(() => expect(accountSettings(store, ACCOUNT).saving).toBe(false), WAIT);
            await settle();
        };
        return { backend, store, el, root, route, pick, type, save, settle };
    }

    it('draws the chooser in the Account card, notes the reconnect, refuses a bad proxy in full and saves a good one', async () => {
        const { backend, root, route, pick, type, save } = await page();
        expect(route()).not.toBeNull();
        expect(route().closest('.row.field.route')).not.toBeNull();
        expect(root.querySelector('.route-note')).toBeNull();
        expect(root.querySelector('.route-live')).toBeNull();
        await pick('proxy');
        // A proxy with no address yet is no route to save.
        expect(root.querySelector('.route-note')).toBeNull();
        await type('http://127.0.0.1:1080');
        expect(root.querySelector('.route-note')!.textContent).toBe('Saving reconnects the account, ending any call or transfer it has going.');
        // The route alone waits for nothing: it reconnects.
        expect(root.querySelector('.next-connect')).toBeNull();
        await save();
        expect(root.querySelector('.status')!.textContent).toBe('Not saved');
        expect(root.querySelector('.status')!.classList.contains('error')).toBe(true);
        expect(root.querySelector('.route-error')!.textContent).toBe('Write the address as socks5://host:port.');
        // The edit stands, to be corrected.
        expect(route().value.proxy).toBe('http://127.0.0.1:1080');
        await type('socks5://user:pw@127.0.0.1:1080');
        await save();
        expect(root.querySelector('.status')!.textContent).toBe('Saved');
        expect(root.querySelector('.route-error')).toBeNull();
        expect(root.querySelector('.route-note')).toBeNull();
        expect(route().route).toBe('proxy');
        // The live route: the login and the scheme left out.
        expect(root.querySelector('.route-live')!.textContent).toMatch(/^(Connected|Connecting) through 127\.0\.0\.1:1080/);
        await backend.stop();
    });

    it('saves no proxy without an address, nor what was changed beside it, and says what is missing', async () => {
        const { backend, store, root, pick, save } = await page();
        const set = vi.spyOn(store.api, 'accountSetRoute');
        const other = vi.spyOn(store.api, 'accountSet');
        await pick('proxy');
        const host = root.querySelector<HTMLInputElement>('#host')!;
        host.value = 'xmpp.example.org';
        host.dispatchEvent(new Event('input'));
        await save();
        expect(root.querySelector('.route-error')!.textContent).toContain('Enter the address, as socks5://host:port.');
        expect(root.querySelector('.save-row .status')!.textContent).toBe('Not saved');
        expect([set.mock.calls.length, other.mock.calls.length]).toEqual([0, 0]);
        expect(accountSettings(store, ACCOUNT).route).toEqual(DIRECT);
        await backend.stop();
    });

    it('says the live route through Tor at its default, connected', async () => {
        const { backend, store, root, pick, save, settle } = await page();
        await pick('tor');
        await save();
        expect(root.querySelector('.status')!.textContent).toBe('Saved');
        accountsState(store);
        // The mock is connected already; the rail's state is the page's word.
        await settle();
        expect(root.querySelector('.route-live')!.textContent).toBe('Connected through Tor at 127.0.0.1:9050.');
        expect(root.querySelector('.route-live')!.classList.contains('connected')).toBe(true);
        expect(accountsState(store).label(ACCOUNT)).toBe('connected via Tor');
        await backend.stop();
    });

    it('has no route in a browser tab', async () => {
        vi.mocked(routesByBrowser).mockReturnValue(true);
        const { backend, root } = await page();
        expect(root.querySelector('aim-route-chooser')).toBeNull();
        expect(root.querySelector('.route-live')).toBeNull();
        await backend.stop();
    });

    it('asks a shell for host, port and encryption, with the WebSocket URL under Advanced', async () => {
        const { backend, root } = await page();
        expect(root.querySelector('#host')).not.toBeNull();
        expect(root.querySelector('#port')).not.toBeNull();
        expect(root.querySelector('#tls')).not.toBeNull();
        expect(root.querySelector('#advanced')).not.toBeNull();
        expect(root.querySelector('#websocket-url')).toBeNull();
        await backend.stop();
    });

    it('asks a browser tab for the WebSocket URL alone, and saving keeps the stored host, port and mode', async () => {
        asBrowserTab();
        // Stored elsewhere (a shell, an import): nothing the tab can use or show.
        const { backend, store, root, save, settle } = await page((s) => s.api.accountSet(ACCOUNT, { host: 'xmpp.another.im', port: 5223, tls: 'direct' }));
        expect(root.querySelector('#host')).toBeNull();
        expect(root.querySelector('#port')).toBeNull();
        expect(root.querySelector('#tls')).toBeNull();
        expect(root.querySelector('.custom-server')).toBeNull();
        expect(root.querySelector('#advanced')).toBeNull();
        const url = root.querySelector<HTMLInputElement>('#websocket-url')!;
        expect(url).not.toBeNull();
        expect(url.closest('.row')!.textContent).toContain('Optional. Leave empty to find the address from the domain.');
        // The stored host is no edit and no error.
        expect(root.querySelector('.next-connect')).toBeNull();
        expect(root.querySelector('.status')).toBeNull();
        const set = vi.spyOn(store.api, 'accountSet');
        url.value = 'wss://another.im/xmpp-websocket';
        url.dispatchEvent(new Event('input'));
        await settle();
        expect(root.querySelector('.next-connect')).not.toBeNull();
        await save();
        expect(set).toHaveBeenCalledWith(ACCOUNT, { websocket_url: 'wss://another.im/xmpp-websocket' });
        const row = await store.api.accountGet(ACCOUNT);
        expect([row.websocket_url, row.host, row.port, row.tls]).toEqual(['wss://another.im/xmpp-websocket', 'xmpp.another.im', 5223, 'direct']);
        expect(root.querySelector('.status')!.classList.contains('error')).toBe(false);
        await backend.stop();
    });
});

describe('<aim-signin-card> and the route', () => {
    async function mount(store: Store) {
        const el = document.createElement('aim-signin-card') as AimSignInCard;
        el.store = store;
        el.sources = ['xmpp'];
        document.body.append(el);
        await el.updateComplete;
        return el;
    }

    /** Provider: pick a route there, and back to the menu. */
    async function chooseRoute(el: AimSignInCard, kind: string, text = '') {
        const root = el.shadowRoot!;
        root.querySelector<HTMLButtonElement>('.change-provider')!.click();
        await el.updateComplete;
        const c = root.querySelector<AimRouteChooser>('aim-route-chooser')!;
        expect(c).not.toBeNull();
        const select = c.querySelector<HTMLSelectElement>('select')!;
        select.value = kind;
        select.dispatchEvent(new Event('change'));
        await c.updateComplete;
        await el.updateComplete;
        if (text) {
            const input = c.querySelector<HTMLInputElement>('input')!;
            input.value = text;
            input.dispatchEvent(new Event('input'));
            await el.updateComplete;
        }
        root.querySelector<HTMLFormElement>('form.provider')!.dispatchEvent(new Event('submit', { cancelable: true }));
        await el.updateComplete;
    }

    it('signs in by the route chosen on the provider screen', async () => {
        const { backend, store } = await mockStore([]);
        const signIn = vi.spyOn(store, 'signIn');
        const el = await mount(store);
        await chooseRoute(el, 'i2p');
        const root = el.shadowRoot!;
        root.querySelector<HTMLButtonElement>('.use-password')?.click();
        await el.updateComplete;
        for (const [sel, v] of [
            ['#address', 'owl'],
            ['#pw', 'hoot'],
        ]) {
            const input = root.querySelector<HTMLInputElement>(sel)!;
            input.value = v;
            input.dispatchEvent(new Event('input'));
            await el.updateComplete;
        }
        root.querySelector<HTMLFormElement>('form.oauth-form')!.dispatchEvent(new Event('submit', { cancelable: true }));
        await el.updateComplete;
        expect(signIn).toHaveBeenCalledWith('owl@another.im', 'hoot', '', { host: '', port: 0, directTls: false, i2p: true });
        await backend.stop();
    });

    it.each([
        ['proxy', '', 'Enter the address, as socks5://host:port.'],
        ['tor', '9150', 'Write the address as socks5://host:port.'],
        ['i2p', 'http://h:1', 'Write the address as socks5://host:port.'],
    ])('a half made route (%s, "%s") signs nobody in: the provider screen keeps it, and so does the card', async (kind, text, said) => {
        const { backend, store } = await mockStore([]);
        const signIn = vi.spyOn(store, 'signIn');
        const start = vi.spyOn(oauthSignIn(store), 'start').mockResolvedValue();
        const el = await mount(store);
        const root = el.shadowRoot!;
        await chooseRoute(el, kind, text);
        expect(el.stage).toBe('provider');
        const c = root.querySelector<AimRouteChooser>('aim-route-chooser')!;
        await c.updateComplete;
        expect(c.querySelector('.route-problem')!.textContent).toBe(said);
        // Back by the arrow, the choice still there: every way in refuses it.
        el.back();
        await el.updateComplete;
        const type = async (sel: string, v: string) => {
            const input = root.querySelector<HTMLInputElement>(sel)!;
            input.value = v;
            input.dispatchEvent(new Event('input'));
            await el.updateComplete;
        };
        const send = async () => {
            root.querySelector<HTMLFormElement>('form.oauth-form')!.dispatchEvent(new Event('submit', { cancelable: true }));
            await el.updateComplete;
        };
        await type('#address', 'owl');
        await send();
        expect(root.querySelector('.banner')!.textContent).toBe(said);
        root.querySelector<HTMLButtonElement>('.use-password')?.click();
        await el.updateComplete;
        await type('#address', 'owl');
        await type('#pw', 'hoot');
        await send();
        expect(root.querySelector('.banner')!.textContent).toBe(said);
        const asked = vi.spyOn(store.api.wire.register, 'connect');
        el.open('register');
        await el.updateComplete;
        await el.updateComplete;
        expect(root.querySelector('.banner')!.textContent).toBe(said);
        el.open('qr');
        await el.updateComplete;
        const got: unknown[] = [];
        el.addEventListener('qr-login', (e) => got.push(e));
        root.querySelector('aim-signin-qr')!.dispatchEvent(new CustomEvent('qr-login', { detail: {}, bubbles: true, composed: true }));
        await el.updateComplete;
        expect(root.querySelector('.banner')!.textContent).toBe(said);
        expect([signIn.mock.calls.length, start.mock.calls.length, asked.mock.calls.length, got.length]).toEqual([0, 0, 0, 0]);
        await backend.stop();
    });

    it("starts the provider's sign-in page by the route chosen, as account add would take it (libtacky 1.3.8 oauth_begin)", async () => {
        const saved = buildConfig.auth;
        buildConfig.auth = { ...saved, password: true };
        try {
            const { backend, store } = await mockStore([]);
            oauthSignIn(store, { prepare: async () => 'http://127.0.0.1:1/cb', expect: async () => undefined, open: async () => null, show: async () => undefined, cancel: () => undefined });
            const begin = vi.spyOn(store.api, 'accountOauthBegin');
            const el = await mount(store);
            await chooseRoute(el, 'tor', 'socks5://127.0.0.1:9150');
            const root = el.shadowRoot!;
            const input = root.querySelector<HTMLInputElement>('#address')!;
            input.value = 'owl';
            input.dispatchEvent(new Event('input'));
            await el.updateComplete;
            root.querySelector<HTMLFormElement>('form.oauth-form')!.dispatchEvent(new Event('submit', { cancelable: true }));
            await vi.waitFor(() => expect(begin).toHaveBeenCalled(), WAIT);
            expect(begin.mock.calls[0]![0]).toMatchObject({ acc: 'owl@another.im', proxy: 'socks5://127.0.0.1:9150', tor: true });
            expect(begin.mock.calls[0]![0]).not.toHaveProperty('i2p');
            await backend.stop();
        } finally {
            buildConfig.auth = saved;
        }
    });

    it('signs up by the route, and the new account keeps it', async () => {
        const { backend, store } = await mockStore([]);
        const connect = vi.spyOn(store.api, 'registerConnect');
        const signIn = vi.spyOn(store, 'signIn');
        const el = await mount(store);
        await chooseRoute(el, 'tor', 'socks5://127.0.0.1:9150');
        const root = el.shadowRoot!;
        root.querySelector<HTMLElement>('.register')!.click();
        await el.updateComplete;
        expect(connect.mock.calls[0]![2]).toEqual({ proxy: 'socks5://127.0.0.1:9150', tor: true });
        // The server's <Form>, a few hundred ms on in the mock.
        const form = await vi.waitFor(async () => {
            await el.updateComplete;
            const f = root.querySelector('aim-data-form') as (HTMLElement & { form: unknown; updateComplete: Promise<unknown> }) | null;
            expect(f?.form).toBeTruthy();
            await f!.updateComplete;
            return f!;
        }, WAIT);
        const set = async (name: string, value: string) => {
            const input = form.shadowRoot!.querySelector<HTMLInputElement>(`#f-${name}`)!;
            input.value = value;
            input.dispatchEvent(new Event('input'));
            await form.updateComplete;
        };
        await set('username', 'newbie');
        await set('password', 'secret');
        const tos = form.shadowRoot!.querySelector<HTMLInputElement>('#f-tos')!;
        tos.checked = true;
        tos.dispatchEvent(new Event('change'));
        await set('password-repeat', 'secret');
        form.shadowRoot!.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
        await vi.waitFor(() => expect(signIn).toHaveBeenCalled(), WAIT);
        expect(signIn).toHaveBeenCalledWith('newbie@another.im', 'secret', '', { proxy: 'socks5://127.0.0.1:9150', tor: true });
        // The account the mock now holds goes by Tor.
        const row = await store.api.accountGet('newbie@another.im');
        expect([row.proxy, row.tor]).toEqual(['socks5://127.0.0.1:9150', true]);
        await backend.stop();
    });

    it('has no route to choose in a browser tab, and asks for the WebSocket URL alone', async () => {
        asBrowserTab();
        const { backend, store } = await mockStore([]);
        const el = await mount(store);
        const root = el.shadowRoot!;
        root.querySelector<HTMLButtonElement>('.change-provider')!.click();
        await el.updateComplete;
        expect(root.querySelector('aim-route-chooser')).toBeNull();
        expect(el.chosenRoute).toEqual(DIRECT);
        root.querySelector<HTMLButtonElement>('.advanced')!.click();
        await el.updateComplete;
        for (const sel of ['#server-host', '#server-port', '.segmented', '.tls-start', '.tls-direct']) expect(root.querySelector(sel)).toBeNull();
        expect(root.querySelector('#ws')).not.toBeNull();
        expect(root.querySelector('form.provider')!.textContent).toContain('Optional. Leave empty to find the address from the domain.');
        expect(root.querySelector('form.provider')!.textContent).not.toContain('outranks the host');
        await backend.stop();
    });

    it('asks a shell for host, port, encryption and the WebSocket URL on the provider screen', async () => {
        const { backend, store } = await mockStore([]);
        const el = await mount(store);
        const root = el.shadowRoot!;
        root.querySelector<HTMLButtonElement>('.change-provider')!.click();
        await el.updateComplete;
        root.querySelector<HTMLButtonElement>('.advanced')!.click();
        await el.updateComplete;
        for (const sel of ['#server-host', '#server-port', '.tls-start', '.tls-direct', '#ws']) expect(root.querySelector(sel)).not.toBeNull();
        await backend.stop();
    });
});
