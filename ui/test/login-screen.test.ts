// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { Store } from '../src/state/store.js';
import { buildConfig } from '../src/build-config.js';
import { DEFAULT_METHOD, addressTarget, oauthUnsupported, signInMethods, type MethodsInput } from '../src/state/signin-methods.js';
import { Registration } from '../src/state/registration.js';
import { OAuthSignIn, oauthSignIn, type OAuthHost } from '../src/state/oauth-signin.js';
import { loopbackHost } from '../src/state/sso.js';
import { DesktopKey, desktopKey } from '../src/state/desktop-key.js';
import { ownDevicesToReview } from '../src/state/own-review.js';
import type { AimSignInCard } from '../src/views/signin-card.js';
import '../src/views/welcome.js';
import { WAIT } from './timing.js';
// The shell's views at load, so their store-open hooks are there before any store opens.
import '../src/views/app-shell.js';

/*
 * The sign-in screen of 2026-10-12 ("rework our login screen"): OAuth the
 * default way in, the proof of work preferred over a picture, the
 * organisation button only with a broker. (The first start's offer to
 * encrypt the store went on 2026-10-25: the store is encrypted by default,
 * test/encryption-default.test.ts.)
 */

const saved = { ...buildConfig };
afterEach(() => {
    Object.assign(buildConfig, saved);
    document.body.replaceChildren();
    try {
        localStorage.clear();
    } catch {
        // No storage in this DOM.
    }
});

const settle = (ms = 20) => new Promise((r) => setTimeout(r, ms));

async function freshStore() {
    const backend = new Backend(new MockTransport({ autoScript: false, accounts: [] }), { timeoutMs: 2000 });
    const store = new Store(backend);
    await backend.start();
    await store.begin();
    return { backend, store };
}

const ALL: MethodsInput = { password: true, modern: true, sso: true, brokerConfigured: true, backup: true, conversations: true, closable: false };

describe('the ways in', () => {
    it('lead with OAuth, the default, then the QR code, the restore, the import from Conversations, the organisation, the options and the sign-up', () => {
        expect(DEFAULT_METHOD).toBe('oauth');
        expect(signInMethods(ALL)).toEqual(['oauth', 'qr', 'restore', 'conversations', 'sso', 'options', 'register']);
    });

    it('drop the organisation button when no broker is configured', () => {
        expect(signInMethods({ ...ALL, brokerConfigured: false })).toEqual(['oauth', 'qr', 'restore', 'conversations', 'options', 'register']);
        expect(signInMethods({ ...ALL, sso: false })).not.toContain('sso');
    });

    it('leave the QR code and the restore to a fresh install, and offer the import from Conversations beside other accounts too', () => {
        expect(signInMethods({ ...ALL, closable: true })).toEqual(['oauth', 'conversations', 'sso', 'options', 'register']);
    });

    it('offer no import from Conversations in a build without backups or without the password way, or with a libtacky that has none', () => {
        expect(signInMethods({ ...ALL, backup: false })).not.toContain('conversations');
        expect(signInMethods({ ...ALL, conversations: false })).not.toContain('conversations');
        expect(signInMethods({ ...ALL, password: false })).not.toContain('conversations');
    });

    it('a build without the password way has no address field, no options and no sign-up', () => {
        expect(signInMethods({ ...ALL, password: false, modern: false })).toEqual(['restore', 'sso']);
    });
});

describe('the address field', () => {
    it('reads an address or a name at the provider, a dotted one too', () => {
        expect(addressTarget('ann@Example.ORG', 'another.im')).toEqual({ kind: 'account', jid: 'ann@example.org', domain: 'example.org' });
        expect(addressTarget(' ann ', 'another.im')).toEqual({ kind: 'account', jid: 'ann@another.im', domain: 'another.im' });
        expect(addressTarget('ann.appstore', 'another.im')).toEqual({ kind: 'account', jid: 'ann.appstore@another.im', domain: 'another.im' });
        expect(addressTarget('', 'another.im')).toEqual({ kind: 'none' });
        expect(addressTarget('a b', 'another.im')).toEqual({ kind: 'none' });
        expect(addressTarget('ann@', 'another.im')).toEqual({ kind: 'none' });
    });

    it('tells a server without OAuth from one that could not be reached', () => {
        expect(oauthUnsupported('the server offers neither OAUTHBEARER nor X-OAUTH2')).toBe(true);
        expect(oauthUnsupported("ejabberd's page was not found")).toBe(true);
        expect(oauthUnsupported('the authorization server registers no clients (RFC 7591) and none is known for it')).toBe(true);
        expect(oauthUnsupported('timed out waiting for the server')).toBe(false);
    });
});

// -- registration: the proof of work first ---------------------------------------

describe('the registration challenge', () => {
    async function askedForm(host: string) {
        const { backend, store } = await freshStore();
        const submits: Array<Record<string, unknown>> = [];
        const notify = backend.notify.bind(backend);
        vi.spyOn(backend, 'notify').mockImplementation((m, n, a) => {
            if (m === 'register' && n === 'submit') submits.push((a as { values: Record<string, unknown> }).values);
            notify(m, n, a);
        });
        const reg = new Registration(store);
        reg.start(host);
        // register connect, then the server's <Form> some 300 ms on in the mock.
        await vi.waitFor(() => expect(reg.form).toBeTruthy(), WAIT);
        return { backend, reg, submits };
    }

    it('follows <Form>: the proof of work answers where both are offered, the picture’s fields left out', async () => {
        const { backend, reg, submits } = await askedForm('another.im');
        expect(reg.challenges).toEqual(['pow', 'captcha']);
        expect(reg.challenge).toBe('pow');
        expect(reg.form!.fields.some((f) => f.var === 'ocr')).toBe(false);
        reg.submit({ username: ['newbie'], password: ['pw'], tos: ['1'] });
        await vi.waitFor(() => expect(reg.state).toBe('registered'), WAIT);
        expect(submits[0]).not.toHaveProperty('ocr');
        await backend.stop();
    });

    it('switches to the picture with register set_challenge and gets the new form', async () => {
        const { backend, reg } = await askedForm('another.im');
        reg.usePicture(true);
        await vi.waitFor(() => expect(reg.form!.fields.some((f) => f.var === 'ocr')).toBe(true), WAIT);
        expect(reg.challenge).toBe('captcha');
        reg.submit({ username: ['newbie'], password: ['pw'], ocr: ['quack'], tos: ['1'] });
        await vi.waitFor(() => expect(reg.state).toBe('registered'), WAIT);
        await backend.stop();
    });

    it('a server with the picture alone keeps it', async () => {
        const { backend, reg } = await askedForm('captcha.example');
        expect(reg.challenges).toEqual(['captcha']);
        expect(reg.form!.fields.some((f) => f.var === 'ocr')).toBe(true);
        await backend.stop();
    });
});

// -- OAuth ------------------------------------------------------------------------

/** A loopback host that records what it was asked and comes back with what the test says. */
function fakeHost(back: (url: string) => string | null): OAuthHost & { calls: string[] } {
    const calls: string[] = [];
    return {
        calls,
        prepare: async () => (calls.push('prepare'), 'http://127.0.0.1:4711/callback'),
        expect: async (state) => void calls.push(`expect ${state}`),
        open: async (url) => (calls.push('open'), back(url)),
        show: async () => void calls.push('show'),
        cancel: () => void calls.push('cancel'),
    };
}

const stateOf = (url: string) => new URL(url).searchParams.get('state') ?? '';

describe('the OAuth sign-in', () => {
    it('asks libtacky with the loopback redirect, names the state to it, and finishes with the URL the browser came back to', async () => {
        const { backend, store } = await freshStore();
        const finish = vi.spyOn(store.api, 'accountOauthFinish');
        let opened = '';
        const host = fakeHost((url) => ((opened = url), `http://127.0.0.1:4711/callback?code=c0de&state=${stateOf(url)}`));
        const o = new OAuthSignIn(store.api, host);
        const done: string[] = [];
        o.onSignedIn((jid) => done.push(jid));
        await o.start('ann@pond.example');
        expect(new URL(opened).searchParams.get('redirect_uri')).toBe('http://127.0.0.1:4711/callback');
        expect(host.calls.slice(0, 3)).toEqual(['cancel', 'prepare', `expect ${stateOf(opened)}`]);
        expect(finish.mock.calls[0]![0]).toEqual({ acc: 'ann@pond.example', url: expect.stringContaining('code=c0de') });
        expect(o.stage).toBe('done');
        expect(done).toEqual(['ann@pond.example']);
        // The mock connects the account half a second after its enable.
        await vi.waitFor(() => expect(store.state.connState['ann@pond.example']).toBe('connected'), WAIT);
        expect(store.state.accounts).toEqual(['ann@pond.example']);
        await backend.stop();
    });

    it('ejabberd: its own page, the client id its guard allows, the token in the redirect', async () => {
        const { backend, store } = await freshStore();
        let opened = '';
        const o = new OAuthSignIn(
            store.api,
            fakeHost((url) => ((opened = url), `http://127.0.0.1:4711/callback?access_token=t0k&token_type=bearer&state=${stateOf(url)}`)),
        );
        await o.start('ann@ejabberd.example');
        const u = new URL(opened);
        expect(u.pathname).toBe('/oauth/authorization_token');
        expect(u.searchParams.get('client_id')).toBe('anotherim');
        expect(u.searchParams.get('jid')).toBe('ann@ejabberd.example');
        expect(o.stage).toBe('done');
        await vi.waitFor(() => expect(store.state.connState['ann@ejabberd.example']).toBe('connected'), WAIT);
        await backend.stop();
    });

    it('says so when the server offers no OAuth, so the screen can offer the password', async () => {
        const { backend, store } = await freshStore();
        const o = new OAuthSignIn(store.api, fakeHost(() => null));
        await o.start('ann@nooauth.example');
        expect(o.stage).toBe('unsupported');
        await o.start('ann@down.example');
        expect(o.stage).toBe('error');
        // No way back from the browser: nothing to start.
        const tab = new OAuthSignIn(store.api, null);
        expect(tab.available).toBe(false);
        await backend.stop();
    });

    it('the apps listen first, name the state, open the page through Android where there is one, and wait', async () => {
        const invoked: Array<[string, unknown]> = [];
        const invoke = async <T,>(cmd: string, args?: Record<string, unknown>): Promise<T> => {
            invoked.push([cmd, args]);
            return (cmd === 'sso_listen' ? 'http://127.0.0.1:9/callback' : cmd === 'sso_wait' ? 'http://127.0.0.1:9/callback?code=1&state=s' : undefined) as T;
        };
        const links: string[] = [];
        const host = loopbackHost({ httpRequest: async () => ({ status: 200, body: '' }) } as never, async () => invoke, (url: string) => (links.push(url), 'view'));
        expect(await host.prepare('', '')).toBe('http://127.0.0.1:9/callback');
        await host.expect!('s');
        expect(await host.open('https://pond.example/authorize')).toBe('http://127.0.0.1:9/callback?code=1&state=s');
        expect(links).toEqual(['https://pond.example/authorize']);
        expect(invoked.map(([c]) => c)).toEqual(['sso_listen', 'sso_expect', 'sso_wait']);
        expect(invoked[0]![1]).toEqual({ state: '' });
        expect(invoked[1]![1]).toEqual({ state: 's' });
    });
});

describe('the sign-in card: OAuth by default', () => {
    async function card(store: Store) {
        buildConfig.auth = { ...buildConfig.auth, password: true, modern: true, sso: true };
        const el = document.createElement('aim-signin-card') as AimSignInCard;
        el.store = store;
        el.sources = ['xmpp', 'sso'];
        document.body.append(el);
        await el.updateComplete;
        return el;
    }

    async function continueWith(el: AimSignInCard, address: string) {
        const input = el.shadowRoot!.querySelector<HTMLInputElement>('#address')!;
        input.value = address;
        input.dispatchEvent(new Event('input'));
        await el.updateComplete;
        el.shadowRoot!.querySelector<HTMLFormElement>('form.oauth-form')!.dispatchEvent(new Event('submit', { cancelable: true }));
        await el.updateComplete;
    }

    it('Continue signs in on the server’s page and watches the account connect', async () => {
        const { backend, store } = await freshStore();
        oauthSignIn(store, fakeHost((url) => `http://127.0.0.1:4711/callback?code=c&state=${stateOf(url)}`));
        const el = await card(store);
        const events: string[] = [];
        for (const n of ['sign-in-pending', 'signed-in']) el.addEventListener(n, () => events.push(n));
        await continueWith(el, 'owl');
        expect(el.stage).toBe('oauth');
        // Signed in once the account connected: the mock's, half a second after the enable.
        await vi.waitFor(() => {
            expect(events).toEqual(['sign-in-pending', 'signed-in']);
            expect(store.state.accounts).toEqual(['owl@another.im']);
        }, WAIT);
        await el.updateComplete;
        await backend.stop();
    });

    it('a server without OAuth brings the password field into the menu, the address kept', async () => {
        const { backend, store } = await freshStore();
        oauthSignIn(store, fakeHost(() => null));
        const el = await card(store);
        await continueWith(el, 'owl@nooauth.example');
        await vi.waitFor(async () => {
            await el.updateComplete;
            expect(el.stage).toBe('menu');
            expect(el.shadowRoot!.querySelector('.notice-line')?.textContent).toContain('nooauth.example');
        }, WAIT);
        expect(el.shadowRoot!.querySelector<HTMLInputElement>('#address')!.value).toBe('owl@nooauth.example');
        expect(el.shadowRoot!.querySelector('#pw')).not.toBeNull();
        expect(el.shadowRoot!.querySelector('.login')).not.toBeNull();
        expect(el.shadowRoot!.querySelector('.oauth-go')).toBeNull();
        await backend.stop();
    });

    it('with no way back from the server’s page, the menu asks for the password', async () => {
        const { backend, store } = await freshStore();
        oauthSignIn(store, null);
        const el = await card(store);
        expect(el.shadowRoot!.querySelector('#pw')).not.toBeNull();
        expect(el.shadowRoot!.querySelector('.oauth-go')).toBeNull();
        await backend.stop();
    });

    it('Use address and password brings the password field in place of Continue', async () => {
        const { backend, store } = await freshStore();
        oauthSignIn(store, fakeHost(() => null));
        const el = await card(store);
        expect(el.shadowRoot!.querySelector('.oauth-go')!.textContent).toContain('Continue on another.im');
        el.shadowRoot!.querySelector<HTMLButtonElement>('.use-password')!.click();
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('#pw')).not.toBeNull();
        expect(el.shadowRoot!.querySelector('.oauth-go')).toBeNull();
        await backend.stop();
    });

    it('Change provider moves the default', async () => {
        const { backend, store } = await freshStore();
        oauthSignIn(store, fakeHost(() => null));
        const el = await card(store);
        expect(el.stage).toBe('menu');
        el.shadowRoot!.querySelector<HTMLButtonElement>('.change-provider')!.click();
        await el.updateComplete;
        expect(el.stage).toBe('provider');
        expect(el.shadowRoot!.querySelector<HTMLInputElement>('.pick-default')!.checked).toBe(true);
        const name = el.shadowRoot!.querySelector<HTMLInputElement>('#server-name')!;
        name.value = 'pond.example';
        name.dispatchEvent(new Event('input'));
        await el.updateComplete;
        el.shadowRoot!.querySelector<HTMLFormElement>('form.provider')!.dispatchEvent(new Event('submit', { cancelable: true }));
        await el.updateComplete;
        expect(el.stage).toBe('menu');
        expect(el.shadowRoot!.querySelector('.provider-name')!.textContent).toBe('pond.example');
        expect(el.shadowRoot!.querySelector('.suffix')!.textContent).toBe('@pond.example');
        await backend.stop();
    });
});

describe('the desktop’s kept device key at start', () => {
    async function lockedStore(deviceKey: string) {
        const backend = new Backend(new MockTransport({ autoScript: false, accounts: [], storageStatus: 'locked', deviceKey }), { timeoutMs: 2000 });
        const store = new Store(backend);
        await backend.start();
        await store.begin().catch(() => undefined);
        return { backend, store };
    }
    const KEY = btoa(String.fromCharCode(...new Uint8Array(32).fill(9)));

    it('opens a locked store with the key before the passphrase is asked for', async () => {
        const { backend, store } = await lockedStore(KEY);
        const dk = desktopKey(store, async () => (async (cmd: string) => (cmd === 'device_key_read' ? KEY : null)) as never);
        const opened = dk.unlockOnce();
        expect(dk.trying).toBe(true);
        expect(await opened).toBe(true);
        expect(store.state.storageStatus).toBe('unlocked');
        // Once per start.
        expect(await dk.unlockOnce()).toBe(false);
        // The store-open hooks finish before the backend goes.
        await settle(50);
        await backend.stop();
    });

    it('a key the store refuses leaves the passphrase to the gate, saying why', async () => {
        const { backend, store } = await lockedStore(KEY);
        const other = btoa(String.fromCharCode(...new Uint8Array(32).fill(1)));
        const dk = desktopKey(store, async () => (async () => other) as never);
        expect(await dk.unlockOnce()).toBe(false);
        expect(dk.error).toContain('Enter your passphrase');
        expect(store.state.storageStatus).toBe('locked');
        // The store-open hooks finish before the backend goes.
        await settle(50);
        await backend.stop();
    });

    it('nothing kept, or no desktop app: nothing tried', async () => {
        const { backend, store } = await lockedStore(KEY);
        expect(await desktopKey(store, null).unlockOnce()).toBe(false);
        expect(await new DesktopKey(store, async () => (async () => null) as never).unlockOnce()).toBe(false);
        expect(await new DesktopKey(store, null).probe()).toBe(false);
        // The store-open hooks finish before the backend goes.
        await settle(50);
        await backend.stop();
    });

    it('the gate shows its plain "Loading…" while it tries, and the store opens without a passphrase', async () => {
        const { backend, store } = await lockedStore(KEY);
        desktopKey(store, async () => (async (cmd: string) => (cmd === 'device_key_read' ? KEY : null)) as never);
        await import('../src/views/storage-gate.js');
        const gate = document.createElement('aim-storage-gate');
        gate.store = store;
        gate.status = 'locked';
        document.body.replaceChildren(gate);
        await gate.updateComplete;
        expect(gate.shadowRoot!.querySelector('.loading[role=status]')?.textContent).toContain('Loading…');
        expect(gate.shadowRoot!.querySelector('.loading .spinner')).not.toBeNull();
        expect(gate.shadowRoot!.querySelector('#pass')).toBeNull();
        await vi.waitFor(() => expect(store.state.storageStatus).toBe('unlocked'), WAIT);
        // The store-open hooks finish before the backend goes.
        await settle(50);
        await backend.stop();
    });
});

describe('own devices after a QR verification', () => {
    const row = (device: number, trust: string, verified = false, active = true) => ({
        device,
        trust,
        verified,
        active,
        fingerprint: 'ab'.repeat(32),
        label: device === 2 ? 'Laptop' : '',
        profiles: ['v2'],
        lastActive: 0,
        newFingerprint: '',
    });

    it('blind trust covers undecided own devices until one is verified; then the active undecided ones are listed', () => {
        const rows = [row(1, 'trusted', true), row(2, 'undecided'), row(3, 'untrusted'), row(4, 'undecided', false, false)];
        expect(ownDevicesToReview({ rows: [row(1, 'trusted'), row(2, 'undecided')] })).toEqual([]);
        expect(ownDevicesToReview({ rows }).map((d) => d.device)).toEqual([2]);
    });

    // The owner, 2026-12-12: our own devices are trusted through the verify window alone, so Trust went.
    it('the review lists each with what it means, and Verify alone', async () => {
        const { fakeBackend, flush } = await import('./fake-transport.js');
        const { transport, backend } = await fakeBackend();
        const store = new Store(backend);
        const acc = 'ann@another.im';
        await import('../src/views/own-review.js');
        const el = document.createElement('aim-own-review');
        el.store = store;
        el.acc = acc;
        document.body.replaceChildren(el);
        await el.updateComplete;
        transport.event('omemo', 'BlindTrust', { acc, value: 1 });
        transport.event('omemo', 'TrustList', {
            acc,
            jid: acc,
            trustList: [
                { device: 1, trust: 'trusted', verified: true, active: true, fingerprint: 'aa' },
                { device: 2, trust: 'undecided', verified: false, active: true, fingerprint: 'bb', label: 'Laptop' },
            ],
        });
        await flush();
        await el.updateComplete;
        const items = el.shadowRoot!.querySelectorAll('li.own-device');
        expect(items).toHaveLength(1);
        expect(items[0]!.textContent).toContain('Your device Laptop is not verified and gets no encrypted messages.');
        expect(el.shadowRoot!.querySelector('.trust')).toBeNull();
        const opened: unknown[] = [];
        vi.spyOn(store.ui, 'open').mockImplementation((...a: unknown[]) => void opened.push(a));
        // Verify is the own device's verification (device-verify.ts), not the QR sheet.
        el.shadowRoot!.querySelector<HTMLButtonElement>('.verify')!.click();
        expect(transport.calls('verify', 'start').map(([a]) => a)).toEqual([{ acc, device: 2 }]);
        expect(transport.calls('omemo', 'trust')).toEqual([]);
        expect(opened).toEqual([]);
        await backend.stop();
    });
});

describe('a QR link that verified both devices', () => {
    it('is said on either side once libtacky says so, and not before', async () => {
        const { watchLinkVerified } = await import('../src/state/device-link.js');
        const { fakeBackend, flush } = await import('./fake-transport.js');
        const { transport, backend } = await fakeBackend();
        const said: Array<[boolean, unknown]> = [];
        const off = watchLinkVerified(backend, (ok, args) => said.push([ok, args.role]));
        transport.event('omemo', 'DeviceListUpdate', { acc: 'ann@another.im' });
        await flush();
        expect(said).toEqual([]);
        transport.event('omemo', 'LinkVerified', { device: 123, fingerprint: 'ab', role: 'scanner' });
        transport.event('omemo', 'LinkVerifyFailed', { device: 124, role: 'shower' });
        await flush();
        expect(said).toEqual([
            [true, 'scanner'],
            [false, 'shower'],
        ]);
        off();
        await backend.stop();
    });
});

describe('the Android app’s OAuth redirect', () => {
    it('asks for the private scheme and takes the redirect the activity hands over', async () => {
        const { androidSchemeHost, ANDROID_REDIRECT } = await import('../src/state/oauth-signin.js');
        const links: string[] = [];
        let pending = '';
        const shell = { openLink: (url: string) => (links.push(url), 'view'), takeOAuthRedirect: () => ((pending = pending), pending) };
        const host = androidSchemeHost(shell);
        expect(await host.prepare('', '')).toBe(ANDROID_REDIRECT);
        expect(ANDROID_REDIRECT).toBe('im.another.messenger:/oauth');
        const back = host.open('https://pond.example/authorize');
        await settle(1);
        expect(links).toEqual(['https://pond.example/authorize']);
        pending = 'im.another.messenger:/oauth?code=1&state=s';
        (globalThis as unknown as { __anotherOAuthRedirect: () => void }).__anotherOAuthRedirect();
        expect(await back).toBe('im.another.messenger:/oauth?code=1&state=s');
        // Cancelled while waiting: nothing comes back.
        const again = host.open('https://pond.example/authorize');
        host.cancel();
        expect(await again).toBeNull();
    });
});
