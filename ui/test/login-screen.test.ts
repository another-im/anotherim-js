// @vitest-environment happy-dom
import { appLock } from '../src/state/app-lock.js';
import type { SystemLock } from '../src/state/system-lock.js';
import { fakeSystem } from './fake-system-lock.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { Store } from '../src/state/store.js';
import { edition } from '../src/edition.js';
import { DEFAULT_METHOD, addressTarget, oauthUnsupported, signInMethods, type MethodsInput } from '../src/state/signin-methods.js';
import { Registration } from '../src/state/registration.js';
import { OAuthSignIn, oauthSignIn, type OAuthHost } from '../src/state/oauth-signin.js';
import { loopbackHost } from '../src/state/sso.js';
import { EncryptionOffer, dueAfterSignUp, encryptionOffer, hardwareKey, shouldOffer, type OfferEnv } from '../src/state/encryption-offer.js';
import { DesktopKey, desktopKey } from '../src/state/desktop-key.js';
import { ALPHABET, PHRASE_BITS, generatePhrase, isPhrase } from '../src/state/recovery-phrase.js';
import { ownDevicesToReview } from '../src/state/own-review.js';
import type { AndroidShell } from '../src/state/android-shell.js';
import type { AimSignInCard } from '../src/views/signin-card.js';
import '../src/views/welcome.js';
// The shell's views at load, so their store-open hooks are there before any store opens.
import { AimAppShell } from '../src/views/app-shell.js';
import type { AimWelcome } from '../src/views/welcome.js';

/*
 * The sign-in screen of 2026-10-12 ("rework our login screen"): OAuth the
 * default way in, the proof of work preferred over a picture, the
 * organisation button only with a broker, and the first start's offer to
 * encrypt the store only where the device holds a hardware key.
 */

const saved = { ...edition };
afterEach(() => {
    Object.assign(edition, saved);
    document.body.replaceChildren();
    try {
        localStorage.clear();
    } catch {
        // No storage in this DOM.
    }
});

const settle = (ms = 20) => new Promise((r) => setTimeout(r, ms));

/** `system`: the device's lock, given before the store opens and the lock is read. */
async function freshStore(system?: SystemLock | null) {
    const backend = new Backend(new MockTransport({ autoScript: false, accounts: [] }), { timeoutMs: 2000 });
    const store = new Store(backend);
    if (system !== undefined) appLock(store, system);
    await backend.start();
    await store.begin();
    return { backend, store };
}

const ALL: MethodsInput = { password: true, modern: true, sso: true, brokerConfigured: true, backup: true, closable: false };

describe('the ways in', () => {
    it('lead with OAuth, the default, then the QR code, the restore, the organisation, the options and the sign-up', () => {
        expect(DEFAULT_METHOD).toBe('oauth');
        expect(signInMethods(ALL)).toEqual(['oauth', 'qr', 'restore', 'sso', 'options', 'register']);
    });

    it('drop the organisation button when no broker is configured', () => {
        expect(signInMethods({ ...ALL, brokerConfigured: false })).toEqual(['oauth', 'qr', 'restore', 'options', 'register']);
        expect(signInMethods({ ...ALL, sso: false })).not.toContain('sso');
    });

    it('leave the QR code and the restore to a fresh install', () => {
        expect(signInMethods({ ...ALL, closable: true })).toEqual(['oauth', 'sso', 'options', 'register']);
    });

    it('a build without the password way has no address field, no options and no sign-up', () => {
        expect(signInMethods({ ...ALL, password: false, modern: false })).toEqual(['restore', 'sso']);
    });
});

describe('the address field', () => {
    it('reads an address, a name at the provider, or a server alone', () => {
        expect(addressTarget('ann@Example.ORG', 'another.im')).toEqual({ kind: 'account', jid: 'ann@example.org', domain: 'example.org' });
        expect(addressTarget(' ann ', 'another.im')).toEqual({ kind: 'account', jid: 'ann@another.im', domain: 'another.im' });
        expect(addressTarget('pond.example', 'another.im')).toEqual({ kind: 'server', domain: 'pond.example' });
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
        await settle(350);
        return { backend, reg, submits };
    }

    it('follows <Form>: the proof of work answers where both are offered, the picture’s fields left out', async () => {
        const { backend, reg, submits } = await askedForm('another.im');
        expect(reg.challenges).toEqual(['pow', 'captcha']);
        expect(reg.challenge).toBe('pow');
        expect(reg.form!.fields.some((f) => f.var === 'ocr')).toBe(false);
        reg.submit({ username: ['newbie'], password: ['pw'], tos: ['1'] });
        await settle(350);
        expect(submits[0]).not.toHaveProperty('ocr');
        expect(reg.state).toBe('registered');
        await backend.stop();
    });

    it('switches to the picture with register set_challenge and gets the new form', async () => {
        const { backend, reg } = await askedForm('another.im');
        reg.usePicture(true);
        await settle(50);
        expect(reg.challenge).toBe('captcha');
        expect(reg.form!.fields.some((f) => f.var === 'ocr')).toBe(true);
        reg.submit({ username: ['newbie'], password: ['pw'], ocr: ['quack'], tos: ['1'] });
        await settle(350);
        expect(reg.state).toBe('registered');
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
        await settle(600);
        expect(store.state.accounts).toEqual(['ann@pond.example']);
        expect(store.state.connState['ann@pond.example']).toBe('connected');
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
        await settle(600);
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
        edition.auth = { ...edition.auth, password: true, modern: true, sso: true };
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
        await settle(700);
        await el.updateComplete;
        expect(events).toEqual(['sign-in-pending', 'signed-in']);
        expect(store.state.accounts).toEqual(['owl@another.im']);
        await backend.stop();
    });

    it('a server without OAuth brings the password field into the menu, the address kept', async () => {
        const { backend, store } = await freshStore();
        oauthSignIn(store, fakeHost(() => null));
        const el = await card(store);
        await continueWith(el, 'owl@nooauth.example');
        await settle();
        await el.updateComplete;
        await el.updateComplete;
        expect(el.stage).toBe('menu');
        expect(el.shadowRoot!.querySelector('.notice-line')!.textContent).toContain('nooauth.example');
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

    it('a server alone asks for the name, and Change provider moves the default', async () => {
        const { backend, store } = await freshStore();
        oauthSignIn(store, fakeHost(() => null));
        const el = await card(store);
        await continueWith(el, 'pond.example');
        expect(el.stage).toBe('menu');
        expect(el.shadowRoot!.querySelector('.banner')!.textContent).toContain('name@pond.example');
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

// -- the first start's encryption offer -----------------------------------------------

type Bridge = AndroidShell & { deviceUnlockSaved(): boolean; deviceUnlock(a: string): void };

function android(over: Partial<Bridge> = {}): Bridge {
    return { deviceUnlockSaved: () => false, deviceUnlock: () => undefined, ...over } as Bridge;
}

const env = (e: Partial<OfferEnv>): OfferEnv => ({ android: null, desktop: false, desktopKeyring: false, ...e });

describe('the encryption offer', () => {
    it('is offered where the device holds a hardware key: the Android Keystore, the OS keyring once libtacky has one, never a browser', () => {
        expect(hardwareKey(env({ android: android() }))).toBe('android-keystore');
        expect(hardwareKey(env({ desktop: true }))).toBeNull();
        expect(hardwareKey(env({ desktop: true, desktopKeyring: true }))).toBe('os-keyring');
        expect(hardwareKey(env({}))).toBeNull();
    });

    it('asks once, on a fresh plaintext store with no accounts', () => {
        const base = { key: 'android-keystore' as const, storageStatus: 'plaintext', accountsKnown: true, accounts: 0, answered: false };
        expect(shouldOffer(base)).toBe(true);
        expect(shouldOffer({ ...base, key: null })).toBe(false);
        expect(shouldOffer({ ...base, answered: true })).toBe(false);
        expect(shouldOffer({ ...base, accounts: 1 })).toBe(false);
        expect(shouldOffer({ ...base, storageStatus: 'unlocked' })).toBe(false);
        expect(shouldOffer({ ...base, accountsKnown: false })).toBe(false);
    });

    let actions: string[];
    beforeEach(() => {
        actions = [];
    });

    function bridge(): Bridge {
        return android({
            deviceUnlock: (a: string) => {
                actions.push(a);
                setTimeout(() => (globalThis as unknown as { __anotherDeviceUnlock: (e: string) => void }).__anotherDeviceUnlock(''), 1);
            },
        });
    }

    it('Enable draws a recovery phrase, encrypts with it, hands the key to the Keystore and shows the phrase once', async () => {
        const { backend, store } = await freshStore();
        const encrypt = vi.spyOn(store.api, 'storageEncrypt');
        const offer = new EncryptionOffer(store, env({ android: bridge() }));
        expect(offer.visible).toBe(true);
        await offer.enable();
        expect(encrypt).toHaveBeenCalledTimes(1);
        const phrase = encrypt.mock.calls[0]![0];
        expect(isPhrase(phrase)).toBe(true);
        expect(actions).toEqual(['on']);
        expect(offer.stage).toBe('phrase');
        expect(offer.phrase).toBe(phrase);
        expect(offer.visible).toBe(true);
        offer.confirmPhrase();
        expect(offer.stage).toBe('done');
        expect(offer.phrase).toBe('');
        await settle();
        expect(store.state.storageStatus).toBe('unlocked');
        expect(offer.visible).toBe(false);
        await backend.stop();
    });

    it('the desktop keeps a new key in the credential store and gives it to the store as its device slot', async () => {
        const { backend, store } = await freshStore();
        const asked: string[] = [];
        const KEY = btoa(String.fromCharCode(...new Uint8Array(32).fill(7)));
        desktopKey(store, async () => (async (cmd: string) => (asked.push(cmd), cmd === 'device_key_create' ? KEY : null)) as never);
        const setKey = vi.spyOn(store.api, 'storageSetDeviceKey');
        const offer = new EncryptionOffer(store, env({ desktop: true, desktopKeyring: true }));
        expect(offer.key).toBe('os-keyring');
        await offer.enable();
        // No presence key here (the probe answers nothing): one tier, as before the split.
        expect(asked).toEqual(['presence_key_probe', 'device_key_create']);
        expect(setKey).toHaveBeenCalledWith(KEY);
        expect(offer.stage).toBe('phrase');
        expect(offer.error).toBe('');
        await backend.stop();
    });

    it('Android with the presence key: on first (no prompt on a store still one tier), then one split with the phrase', async () => {
        const { backend, store } = await freshStore();
        const encrypt = vi.spyOn(store.api, 'storageEncrypt');
        const answer = () => setTimeout(() => (globalThis as unknown as { __anotherDeviceUnlock: (e: string) => void }).__anotherDeviceUnlock(''), 1);
        const shell = android({
            deviceUnlock: (a: string) => (actions.push(a), answer()),
            deviceUnlockSplit: (p: string) => (actions.push(`split:${p}`), answer()),
            deviceUnlockPrompt: () => void actions.push('prompt'),
        });
        const offer = new EncryptionOffer(store, env({ android: shell }));
        await offer.enable();
        const phrase = encrypt.mock.calls[0]![0];
        // The review of 2026-10-20 (finding 8): split last, so the presence key is asked for once.
        expect(actions).toEqual(['on', 'prompt', `split:${phrase}`]);
        expect(offer.stage).toBe('phrase');
        expect(offer.error).toBe('');
        await backend.stop();
    });

    it('Android: a cancelled split leaves the store encrypted in one tier, the phrase shown', async () => {
        const { backend, store } = await freshStore();
        const answer = (e: string) => setTimeout(() => (globalThis as unknown as { __anotherDeviceUnlock: (e: string) => void }).__anotherDeviceUnlock(e), 1);
        const shell = android({
            deviceUnlock: (a: string) => (actions.push(a), answer('')),
            deviceUnlockSplit: () => (actions.push('split'), answer('cancelled')),
        });
        const offer = new EncryptionOffer(store, env({ android: shell }));
        await offer.enable();
        expect(actions).toEqual(['on', 'split']);
        expect([offer.stage, offer.error]).toEqual(['phrase', '']);
        await backend.stop();
    });

    it('the desktop with a presence key splits with the phrase and K2, then adds K1 beside K2', async () => {
        const { backend, store } = await freshStore();
        const asked: string[] = [];
        const K1 = btoa(String.fromCharCode(...new Uint8Array(32).fill(7)));
        const K2 = btoa(String.fromCharCode(...new Uint8Array(32).fill(8)));
        const answers: Record<string, unknown> = {
            presence_key_probe: { available: true, hardware: true, kind: 'secure-enclave' },
            presence_key_create: { key: K2, prompted: true },
            device_key_create: K1,
        };
        desktopKey(store, async () => (async (cmd: string) => (asked.push(cmd), answers[cmd] ?? null)) as never);
        const encrypt = vi.spyOn(store.api, 'storageEncrypt');
        const split = vi.spyOn(store.api, 'storageSplit').mockResolvedValue('' as never);
        const setKey = vi.spyOn(store.api, 'storageSetDeviceKey').mockResolvedValue('' as never);
        const offer = new EncryptionOffer(store, env({ desktop: true, desktopKeyring: true }));
        await offer.enable();
        const phrase = encrypt.mock.calls[0]![0];
        expect(split).toHaveBeenCalledWith({ passphrase: phrase, mainKey: K2 });
        expect(setKey).toHaveBeenCalledWith(K1, K2);
        expect(asked.slice(0, 2)).toEqual(['presence_key_probe', 'presence_key_create']);
        expect(asked).toContain('device_key_create');
        expect([offer.stage, offer.error]).toEqual(['phrase', '']);
        await backend.stop();
    });

    it('the desktop whose split fails keeps one tier: K1 alone', async () => {
        const { backend, store } = await freshStore();
        const K1 = btoa(String.fromCharCode(...new Uint8Array(32).fill(7)));
        const answers: Record<string, unknown> = {
            presence_key_probe: { available: true, hardware: false, kind: 'secret-service' },
            presence_key_create: { key: K1, prompted: false },
            device_key_create: K1,
        };
        desktopKey(store, async () => (async (cmd: string) => answers[cmd] ?? null) as never);
        vi.spyOn(store.api, 'storageSplit').mockRejectedValue(new Error('unknown method'));
        const setKey = vi.spyOn(store.api, 'storageSetDeviceKey').mockResolvedValue('' as never);
        const offer = new EncryptionOffer(store, env({ desktop: true, desktopKeyring: true }));
        await offer.enable();
        expect(setKey).toHaveBeenCalledWith(K1);
        expect(offer.stage).toBe('phrase');
        await backend.stop();
    });

    it('a device key that could not be kept still shows the phrase, saying so', async () => {
        const { backend, store } = await freshStore();
        desktopKey(store, async () => (async () => Promise.reject(new Error('locked collection'))) as never);
        const offer = new EncryptionOffer(store, env({ desktop: true, desktopKeyring: true }));
        await offer.enable();
        expect(offer.stage).toBe('phrase');
        expect(isPhrase(offer.phrase)).toBe(true);
        expect(offer.error).toContain('recovery key');
        await backend.stop();
    });

    it('Not now is remembered', async () => {
        const { backend, store } = await freshStore();
        const offer = new EncryptionOffer(store, env({ android: bridge() }));
        offer.later();
        expect(offer.visible).toBe(false);
        expect(new EncryptionOffer(store, env({ android: bridge() })).visible).toBe(false);
        expect(actions).toEqual([]);
        await backend.stop();
    });

    it('a sign-up that never met the question is asked after, until it is answered', () => {
        const base = { key: 'os-keyring' as const, storageStatus: 'plaintext', answered: false };
        expect(dueAfterSignUp(base)).toBe(true);
        expect(dueAfterSignUp({ ...base, answered: true })).toBe(false);
        expect(dueAfterSignUp({ ...base, key: null })).toBe(false);
        expect(dueAfterSignUp({ ...base, storageStatus: 'unlocked' })).toBe(false);
    });

    async function welcome(store: Store) {
        const el = document.createElement('aim-welcome') as AimWelcome;
        el.store = store;
        document.body.replaceChildren(el);
        await el.updateComplete;
        return el;
    }

    it('the welcome screen shows it before the sign-in card where the device can, and the card where it cannot', async () => {
        const { backend, store } = await freshStore();
        encryptionOffer(store, env({ android: bridge() }));
        let el = await welcome(store);
        const offer = el.shadowRoot!.querySelector('aim-encryption-offer')!;
        expect(offer).not.toBeNull();
        expect(el.shadowRoot!.querySelector('aim-signin-card')).toBeNull();
        await offer.updateComplete;
        expect(offer.shadowRoot!.querySelector('h1')!.textContent!.trim()).toBe('Encrypt your data?');
        offer.shadowRoot!.querySelector<HTMLButtonElement>('.later')!.click();
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('aim-encryption-offer')).toBeNull();
        expect(el.shadowRoot!.querySelector('.have')).not.toBeNull();
        await backend.stop();

        // A desktop whose shell found no credential store, and a browser tab: never.
        for (const e of [env({ desktop: true }), env({})]) {
            const fresh = await freshStore();
            encryptionOffer(fresh.store, e);
            el = await welcome(fresh.store);
            expect(el.shadowRoot!.querySelector('aim-encryption-offer')).toBeNull();
            expect(el.shadowRoot!.querySelector('.have')).not.toBeNull();
            await fresh.backend.stop();
        }
    });

    it('Enable, the app lock turned on through the system prompt, then the key screen: the key, Copy, Save as file, and Continue only once it is saved', async () => {
        const system = fakeSystem();
        const { backend, store } = await freshStore(system);
        encryptionOffer(store, env({ android: bridge() }));
        const el = await welcome(store);
        const offer = el.shadowRoot!.querySelector('aim-encryption-offer')!;
        await offer.updateComplete;
        const sr = offer.shadowRoot!;
        expect(sr.querySelector('aim-pin-pad')).toBeNull();
        sr.querySelector<HTMLButtonElement>('.enable')!.click();
        await settle(60);
        await offer.updateComplete;
        expect(sr.querySelector('h1')!.textContent!.trim()).toBe('Save your recovery key');
        expect(sr.textContent).toContain('loses its key');
        expect(system.asked).toEqual(['Turn on the app lock']);
        expect(appLock(store).on).toBe(true);
        expect(appLock(store).locked).toBe(false);
        const shown = [...sr.querySelectorAll('.phrase span')].map((n) => n.textContent).join('-');
        expect(isPhrase(shown)).toBe(true);
        expect(sr.querySelector('.copy')).not.toBeNull();
        expect(sr.querySelector('.save-file')).not.toBeNull();
        const go = sr.querySelector<HTMLButtonElement>('.phrase-done')!;
        expect(go.disabled).toBe(true);
        const box = sr.querySelector<HTMLInputElement>('.written')!;
        box.checked = true;
        box.dispatchEvent(new Event('change'));
        await offer.updateComplete;
        expect(go.disabled).toBe(false);
        go.click();
        await settle();
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('aim-encryption-offer')).toBeNull();
        expect(el.shadowRoot!.querySelector('.have')).not.toBeNull();
        await backend.stop();
    });
});

describe('the recovery phrase', () => {
    it('is six groups of five Crockford base32 characters, 150 bits from the CSPRNG', () => {
        expect(PHRASE_BITS).toBeGreaterThanOrEqual(128);
        const p = generatePhrase();
        expect(p).toMatch(/^[0-9A-HJKMNP-TV-Z]{5}(-[0-9A-HJKMNP-TV-Z]{5}){5}$/);
        expect(isPhrase(p)).toBe(true);
        expect(generatePhrase()).not.toBe(p);
        // Every byte's low five bits pick a symbol: all of the alphabet is reachable.
        const all = generatePhrase((b) => b.map((_, i) => i));
        expect(all.replace(/-/g, '')).toBe(ALPHABET.slice(0, 30));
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

    it('the gate shows "Opening your message store…" while it tries, and the store opens without a passphrase', async () => {
        const { backend, store } = await lockedStore(KEY);
        desktopKey(store, async () => (async (cmd: string) => (cmd === 'device_key_read' ? KEY : null)) as never);
        await import('../src/views/storage-gate.js');
        const gate = document.createElement('aim-storage-gate');
        gate.store = store;
        gate.status = 'locked';
        document.body.replaceChildren(gate);
        await gate.updateComplete;
        expect(gate.shadowRoot!.querySelector('.plain')?.textContent).toContain('Opening your message store');
        expect(gate.shadowRoot!.querySelector('#pass')).toBeNull();
        await settle(20);
        expect(store.state.storageStatus).toBe('unlocked');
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

    it('the review lists each with what it means, Trust and Verify', async () => {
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
        expect(items[0]!.textContent).toContain('Your device Laptop is not verified, so it no longer receives encrypted messages. Verify it or trust it.');
        el.shadowRoot!.querySelector<HTMLButtonElement>('.trust')!.click();
        expect(transport.calls('omemo', 'trust').map(([a]) => a)).toEqual([{ acc, jid: acc, device: 2, state: 'trusted' }]);
        const opened: unknown[] = [];
        vi.spyOn(store.ui, 'open').mockImplementation((...a: unknown[]) => void opened.push(a));
        el.shadowRoot!.querySelector<HTMLButtonElement>('.verify')!.click();
        expect(opened).toEqual([['verify-keys', { acc, jid: acc }]]);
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

describe('after a sign-up that never met the question', () => {
    it('the shell asks to encrypt the store, once the new account is in', async () => {
        const backend = new Backend(new MockTransport({ autoScript: false }), { timeoutMs: 2000 });
        const store = new Store(backend);
        await backend.start();
        await store.begin();
        encryptionOffer(store, env({ desktop: true, desktopKeyring: true }));
        const shell = new AimAppShell();
        shell.store = store;
        document.body.replaceChildren(shell);
        await shell.updateComplete;
        const opened: unknown[] = [];
        vi.spyOn(store.ui, 'open').mockImplementation((...a: unknown[]) => void opened.push(a));
        shell.dispatchEvent(new CustomEvent('signed-in', { detail: { acc: 'ann@another.im' } }));
        expect(opened).toEqual([]);
        shell.dispatchEvent(new CustomEvent('signed-in', { detail: { acc: 'ann@another.im', signedUp: true } }));
        expect(opened).toEqual([['encrypt-storage', {}]]);
        // Answered: not again.
        encryptionOffer(store).later();
        shell.dispatchEvent(new CustomEvent('signed-in', { detail: { acc: 'ann@another.im', signedUp: true } }));
        expect(opened).toHaveLength(1);
        // The shell's start finishes before the backend goes.
        await settle(300);
        document.body.replaceChildren();
        await backend.stop();
    });
});
