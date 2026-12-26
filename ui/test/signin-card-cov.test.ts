// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { Store } from '../src/state/store.js';
import { buildConfig } from '../src/build-config.js';
import { oauthSignIn } from '../src/state/oauth-signin.js';
import type { AimSignInCard } from '../src/views/signin-card.js';
import '../src/views/signin-card.js';
import { fakeBackend, flush } from './fake-transport.js';
import { seededStore } from './seeded-store.js';
import { until } from './views2-cov-helpers.js';

// The connection by hand is the shells'; these tests run as one, as signin-card.test.ts does.
vi.mock('../src/state/route.js', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../src/state/route.js')>()),
    webSocketOnly: () => false,
}));

/*
 * The sign-in card's refusals and its quieter ways: an address that is no
 * account (for the server's page and for the password), a server with no
 * way back from its page, a connection that cannot be made, the keyboard
 * on Create an account, the default provider picked back, a server preset
 * by the host, and Create an account on a server that hands out none, or
 * with answers left out.
 */

const saved = { ...buildConfig };
afterEach(() => {
    Object.assign(buildConfig, saved);
    document.body.replaceChildren();
    vi.unstubAllGlobals();
});

async function freshStore() {
    const backend = new Backend(new MockTransport({ autoScript: false, accounts: [] }), { timeoutMs: 2000 });
    const store = new Store(backend);
    await backend.start();
    await store.begin();
    return { backend, store };
}

/** The desktop's or the phone's, where a route can be chosen; the page's own fetch of it is the browser's. */
const inShell = () => vi.stubGlobal('__TAURI_INTERNALS__', {});

async function mount(store: Store | null, set: (el: AimSignInCard) => void = () => {}) {
    const el = document.createElement('aim-signin-card') as AimSignInCard;
    el.store = store;
    el.sources = ['xmpp'];
    set(el);
    document.body.append(el);
    await el.updateComplete;
    return el;
}

const root = (el: AimSignInCard) => el.shadowRoot!;

async function type(el: AimSignInCard, selector: string, value: string) {
    const input = root(el).querySelector<HTMLInputElement>(selector)!;
    input.value = value;
    input.dispatchEvent(new Event('input'));
    await el.updateComplete;
}

const submit = (el: AimSignInCard) => root(el).querySelector<HTMLFormElement>('form.oauth-form')!.dispatchEvent(new Event('submit', { cancelable: true }));

describe('an address that is no account', () => {
    it("on the server's page: says what an address looks like, and a dotted name is a name at the provider", async () => {
        const { backend, store } = await freshStore();
        buildConfig.auth = { ...buildConfig.auth, password: true };
        oauthSignIn(store, { prepare: async () => 'http://127.0.0.1:1/cb', expect: async () => undefined, open: async () => null, show: async () => undefined, cancel: () => undefined });
        const el = await mount(store);
        await type(el, '#address', 'a@b@c');
        submit(el);
        await el.updateComplete;
        expect(root(el).textContent).toContain('That is not an address. It looks like name@another.im.');
        expect(el.stage).toBe('menu');
        await type(el, '#address', 'pond.example');
        submit(el);
        await el.updateComplete;
        expect(root(el).textContent).not.toContain('That is not an address');
        await until(() => oauthSignIn(store).account === 'pond.example@another.im');
        expect(oauthSignIn(store).account).toBe('pond.example@another.im');
        await backend.stop();
    });

    it('for the password: a broken address is refused and nothing is signed in; a dotted name signs in at the provider', async () => {
        const { backend, store } = await freshStore();
        const signIn = vi.spyOn(store, 'signIn');
        const el = await mount(store);
        root(el).querySelector<HTMLButtonElement>('.use-password')!.click();
        await el.updateComplete;
        await type(el, '#address', 'a@b@c');
        await type(el, '#pw', 'hoot');
        submit(el);
        await el.updateComplete;
        expect(root(el).textContent).toContain('That is not an address.');
        expect(signIn).not.toHaveBeenCalled();
        await type(el, '#address', 'pond.example');
        submit(el);
        await el.updateComplete;
        expect(signIn).toHaveBeenCalledTimes(1);
        expect(signIn.mock.calls[0]![0]).toBe('pond.example@another.im');
        expect(signIn.mock.calls[0]![1]).toBe('hoot');
        await backend.stop();
    });
});

describe('a server with no way back from its page', () => {
    it('offers the password field straight away', async () => {
        const { backend, store } = await freshStore();
        buildConfig.auth = { ...buildConfig.auth, password: true };
        oauthSignIn(store, null);
        const el = await mount(store);
        expect(oauthSignIn(store).available).toBe(false);
        expect(root(el).querySelector('#pw')).not.toBeNull();
        expect(root(el).querySelector('.oauth-go')).toBeNull();
        await backend.stop();
    });
});

describe('a sign-in whose server cannot be reached', () => {
    it('puts up the banner that says so', async () => {
        const { transport, backend } = await fakeBackend();
        const store = new Store(backend);
        const el = await mount(store);
        root(el).querySelector<HTMLButtonElement>('.use-password')!.click();
        await el.updateComplete;
        const failed: string[] = [];
        el.addEventListener('sign-in-failed', (e) => failed.push((e as CustomEvent<{ error: string }>).detail.error));
        await type(el, '#address', 'owl');
        await type(el, '#pw', 'hoot');
        submit(el);
        await flush();
        transport.event('conn', 'ConnError', { acc: 'owl@another.im', reason: 'dns' });
        await flush();
        await el.updateComplete;
        expect(failed).toEqual(['The server could not be reached. Check the server name and your connection.']);
        expect(root(el).querySelector('.banner')!.textContent).toContain('could not be reached');
        await backend.stop();
    });
});

describe('the provider', () => {
    it('picks the default back after another server was typed', async () => {
        const el = await mount(null);
        root(el).querySelector<HTMLButtonElement>('.change-provider')!.click();
        await el.updateComplete;
        await type(el, '#server-name', 'pond.example');
        expect(el.chosenServer).toBe('pond.example');
        const dflt = root(el).querySelector<HTMLInputElement>('.pick-default')!;
        dflt.checked = true;
        dflt.dispatchEvent(new Event('change'));
        await el.updateComplete;
        expect(el.chosenServer).toBe('another.im');
        expect(root(el).querySelector<HTMLInputElement>('.pick-other')!.checked).toBe(false);
    });

    it('a server preset by the host is the one chosen: the default as the default, another as typed', async () => {
        const ours = await mount(null, (el) => (el.presetServer = ' Another.IM '));
        expect(ours.chosenServer).toBe('another.im');
        document.body.replaceChildren();
        const theirs = await mount(null, (el) => (el.presetServer = 'Pond.Example'));
        expect(theirs.chosenServer).toBe('pond.example');
    });
});

describe('Create an account', () => {
    it('opens from the keyboard on its link', async () => {
        const el = await mount(null);
        const link = root(el).querySelector<HTMLElement>('.register')!;
        link.dispatchEvent(new KeyboardEvent('keydown', { key: 'x', bubbles: true }));
        await el.updateComplete;
        expect(el.stage).toBe('menu');
        link.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
        await el.updateComplete;
        expect(el.stage).toBe('register');
        document.body.replaceChildren();
        const space = await mount(null);
        root(space).querySelector<HTMLElement>('.register')!.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true }));
        await space.updateComplete;
        expect(space.stage).toBe('register');
    });

    it('on a server that hands out no accounts: its reason and Try again, which asks again', async () => {
        const { backend, store } = await freshStore();
        const el = await mount(store);
        root(el).querySelector<HTMLButtonElement>('.change-provider')!.click();
        await el.updateComplete;
        await type(el, '#server-name', 'closed.example');
        root(el).querySelector<HTMLFormElement>('form.provider')!.dispatchEvent(new Event('submit', { cancelable: true }));
        await el.updateComplete;
        const asked = vi.spyOn(store.api, 'registerConnect');
        root(el).querySelector<HTMLElement>('.register')!.click();
        await el.updateComplete;
        await until(() => !!root(el).querySelector('.register-error'), 2000);
        await el.updateComplete;
        expect(root(el).querySelector('.register-error')!.textContent).toBe('Server does not support in-band registration');
        const again = root(el).querySelector<HTMLButtonElement>('.continue')!;
        expect(again.textContent!.trim()).toBe('Try again');
        expect(asked).toHaveBeenCalledTimes(1);
        again.click();
        expect(asked).toHaveBeenCalledTimes(2);
        await backend.stop();
    });

    it('with a host for a server says it is no server name, and asks nothing', async () => {
        const { backend, store } = await freshStore();
        // The host's preset, as a link may hand one over: not a name the sign-up can ask.
        const el = await mount(store, (c) => (c.presetServer = 'myserver'));
        const asked = vi.spyOn(store.api, 'registerConnect');
        root(el).querySelector<HTMLElement>('.register')!.click();
        await el.updateComplete;
        await el.updateComplete;
        expect(root(el).querySelector('[role=alert]')?.textContent).toBe('That is not a server name.');
        expect(asked).not.toHaveBeenCalled();
        await backend.stop();
    });

    it("names the answers still to give when the server's form is sent short", async () => {
        const { backend, store } = await freshStore();
        const el = await mount(store);
        root(el).querySelector<HTMLElement>('.register')!.click();
        await el.updateComplete;
        await until(() => !!root(el).querySelector('aim-data-form'), 2000);
        await el.updateComplete;
        const form = root(el).querySelector('aim-data-form') as HTMLElement & { updateComplete: Promise<unknown> };
        await form.updateComplete;
        form.dispatchEvent(new CustomEvent('incomplete', { detail: { fields: [{ label: 'Username' }, { label: '' }] } }));
        await el.updateComplete;
        expect(root(el).querySelector('.banner')!.textContent).toBe('Fill in the required fields first: Username, a required field');
        // An answer typed clears it.
        form.dispatchEvent(new CustomEvent('answers-change', { detail: { complete: false } }));
        await el.updateComplete;
        expect(root(el).textContent).not.toContain('Still to answer');
        await backend.stop();
    });
});

describe('the route of one more account', () => {
    it('an invitation followed on the open sign-up waits for it, then goes by it with its token', async () => {
        const { el, start, tell } = await withRoute({ proxy: '', tor: true, i2p: false });
        const { accountInvites } = await import('../src/state/account-invite.js');
        el.useInvite(accountInvites(el.store!).take('xmpp:other.example?register;preauth=T0KEN')!);
        await flush();
        await el.updateComplete;
        expect(start).not.toHaveBeenCalled();
        await tell();
        expect(start.mock.calls.map((c) => c.slice(1))).toEqual([['other.example', { tor: true, preauth: 'T0KEN' }]]);
        accountInvites(el.store!).shut();
    });

    it('that cannot be read is said, with Try again, and nothing connects until it is', async () => {
        inShell();
        const { transport, store } = await seededStore({ 'ann@another.im': [] });
        const start = vi.spyOn(store.api, 'registerConnect').mockImplementation(() => undefined as never);
        const el = await mount(store, (c) => Object.assign(c, { stage: 'register', presetServer: 'pond.example' }));
        const answer = async (...reply: unknown[]) => {
            for (const f of transport.sent.splice(0)) {
                if (f[3] === undefined || f[0] !== 'account') continue;
                if (f[1] === 'list') transport.deliver(['result', f[3], ['ann@another.im']]);
                if (f[1] === 'get') transport.deliver([reply[0], f[3], ...reply.slice(1)] as never);
            }
            await flush();
            await el.updateComplete;
        };
        for (let i = 0; i < 3 && !root(el).querySelector('.route-unread'); i++) await answer('error', 'the store is busy');
        expect(root(el).querySelector('.route-unread')!.textContent).toBe('Could not read how your accounts connect.');
        expect(start).not.toHaveBeenCalled();
        root(el).querySelector<HTMLButtonElement>('.read-routes')!.click();
        await answer('result', { acc: 'ann@another.im', proxy: '', tor: true, i2p: false });
        expect(root(el).querySelector('.route-unread')).toBeNull();
        expect(start.mock.calls.map((c) => c.slice(1))).toEqual([['pond.example', { tor: true }]]);
    });

    it('a WebSocket address typed for one server does not go with an invitation to another', async () => {
        const { store } = await seededStore({ 'ann@another.im': [] });
        const start = vi.spyOn(store.api, 'registerConnect').mockImplementation(() => undefined as never);
        const el = await mount(store);
        (el as unknown as { websocketUrl: string }).websocketUrl = 'wss://typed.example/ws';
        const { accountInvites } = await import('../src/state/account-invite.js');
        accountInvites(store).take('xmpp:pond.example?register;preauth=T0KEN');
        el.open('register');
        await el.updateComplete;
        await flush();
        expect(start.mock.calls.map((c) => c.slice(1))).toEqual([['pond.example', { preauth: 'T0KEN' }]]);
        accountInvites(store).shut();
    });

    async function withRoute(route: Record<string, unknown> | null) {
        inShell();
        const { transport, store } = await seededStore({ 'ann@another.im': [] });
        const start = vi.spyOn(store.api, 'registerConnect').mockImplementation(() => undefined as never);
        const el = await mount(store, (c) => Object.assign(c, { stage: 'register', presetServer: 'pond.example' }));
        const tell = async () => {
            for (const f of transport.sent.filter((x) => x[0] === 'account' && x[1] === 'list')) if (f[3] !== undefined) transport.deliver(['result', f[3], ['ann@another.im']]);
            await flush();
            for (const f of transport.sent.filter((x) => x[0] === 'account' && x[1] === 'get')) if (f[3] !== undefined) transport.deliver(['result', f[3], { acc: 'ann@another.im', ...route }]);
            await flush();
            await el.updateComplete;
        };
        return { el, start, tell };
    }

    it('is the one the accounts here go by, and nothing connects before that is read', async () => {
        const { el, start, tell } = await withRoute({ proxy: '', tor: true, i2p: false });
        await flush();
        expect(start).not.toHaveBeenCalled();
        await tell();
        expect(el.chosenRoute).toEqual({ proxy: '', tor: true, i2p: false });
        expect(start.mock.calls.map((c) => c.slice(1))).toEqual([['pond.example', { tor: true }]]);
        expect(root(el).querySelector('.pvia')!.textContent).toBe('Through Tor');
    });

    it('is a direct one where they all connect directly', async () => {
        const { el, start, tell } = await withRoute({ proxy: '', tor: false, i2p: false });
        await tell();
        expect(start.mock.calls.map((c) => c.slice(1))).toEqual([['pond.example', {}]]);
        expect(root(el).querySelector('.pvia')!.textContent).toBe('Provider');
    });

    it('an invitation taken before it is read is asked with once it is, a password sent before is held', async () => {
        const { el, start, tell } = await withRoute({ proxy: '', tor: true, i2p: false });
        const { accountInvites } = await import('../src/state/account-invite.js');
        const kept = accountInvites(el.store!).take('xmpp:pond.example?register;preauth=T0KEN')!;
        el.useInvite(kept);
        await flush();
        expect(start).not.toHaveBeenCalled();
        el.open('menu');
        await el.updateComplete;
        const signIn = vi.spyOn(el.store!, 'signIn');
        root(el).querySelector<HTMLButtonElement>('.use-password')?.click();
        await el.updateComplete;
        await type(el, '#address', 'owl');
        await type(el, '#pw', 'secret');
        root(el).querySelector('form.oauth-form')!.dispatchEvent(new Event('submit', { cancelable: true }));
        await el.updateComplete;
        expect(signIn).not.toHaveBeenCalled();
        expect(root(el).textContent).toContain('Choose how to connect.');
        el.open('register');
        await tell();
        expect(start.mock.calls.map((c) => [c[1], c[2]])).toEqual([['pond.example', expect.objectContaining({ tor: true })]]);
    });
});
