// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { Store } from '../src/state/store.js';
import { edition } from '../src/edition.js';
import {
    DEFAULT_METHOD,
    addressTarget,
    oauthReady,
    oauthUnsupported,
    preferredChallenge,
    registrationChallenge,
    signInMethods,
    type MethodsInput,
} from '../src/state/signin-methods.js';
import { Registration } from '../src/state/registration.js';
import { OAuthSignIn, loopbackOAuthHost, oauthSignIn, outOfBandHost, type OAuthHost } from '../src/state/oauth-signin.js';
import { EncryptionOffer, encryptionOffer, hardwareKey, shouldOffer, type OfferEnv } from '../src/state/encryption-offer.js';
import type { AndroidShell } from '../src/state/android-shell.js';
import type { DataForm } from '../src/protocol/model.js';
import type { AimSignInCard } from '../src/views/signin-card.js';
import '../src/views/welcome.js';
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

async function freshStore() {
    const backend = new Backend(new MockTransport({ autoScript: false, accounts: [] }), { timeoutMs: 2000 });
    const store = new Store(backend);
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

    it('starts OAuth with an account; a server alone waits for libtacky to take one', () => {
        expect(oauthReady(addressTarget('ann', 'another.im'))).toBe(true);
        expect(oauthReady(addressTarget('pond.example', 'another.im'))).toBe(false);
        expect(oauthReady({ kind: 'none' })).toBe(false);
    });

    it('tells a server without OAuth from one that could not be reached', () => {
        expect(oauthUnsupported('the server offers no OAuth sign-in (XEP-0493 OAUTHBEARER): not-authorized')).toBe(true);
        expect(oauthUnsupported('the authorization server registers no clients (RFC 7591) and none is known for it')).toBe(true);
        expect(oauthUnsupported('timed out waiting for the server')).toBe(false);
    });
});

// -- registration: the proof of work first ---------------------------------------

const FORM = (fields: DataForm['fields']): DataForm => ({ title: '', instructions: '', fields });
const OCR = { var: 'ocr', type: 'text-single', label: 'Type the word', required: true, value: [], options: [], media: { cid: 'c', type: 'image/png' } };
const POW = { var: 'SHA-256', type: 'hidden', label: '0000', required: false, value: [], options: [] };
const USER = { var: 'username', type: 'text-single', label: 'Username', required: true, value: [], options: [] };

describe('the registration challenge', () => {
    it('prefers the proof of work when the server offers both, the picture on request', () => {
        const both = registrationChallenge(FORM([USER, OCR, POW] as DataForm['fields']));
        expect(both).toEqual({ pow: true, captcha: true });
        expect(preferredChallenge(both)).toBe('pow');
        expect(preferredChallenge(both, true)).toBe('captcha');
        const pow = registrationChallenge(FORM([USER, POW] as DataForm['fields']));
        expect(preferredChallenge(pow, true)).toBe('pow');
        const pic = registrationChallenge(FORM([USER, OCR] as DataForm['fields']));
        expect(preferredChallenge(pic)).toBe('captcha');
        expect(preferredChallenge(registrationChallenge(FORM([USER] as DataForm['fields'])))).toBe('none');
    });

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

    it('leaves the picture out while the device answers, and sends no proof for tacky to skip', async () => {
        const { backend, reg, submits } = await askedForm('another.im');
        expect(reg.challenge).toEqual({ pow: true, captcha: true });
        expect(reg.answeredBy).toBe('pow');
        expect(reg.form!.fields.some((f) => f.var === 'ocr')).toBe(false);
        reg.submit({ username: ['newbie'], password: ['pw'], tos: ['1'] });
        await settle(10);
        expect(submits[0]).not.toHaveProperty('ocr');
        expect(submits[0]).not.toHaveProperty('SHA-256');
        expect(reg.progress).toContain('proof of work');
        await settle(350);
        expect(reg.state).toBe('registered');
        await backend.stop();
    });

    it('brings the picture back on request and tells tacky not to solve the proof', async () => {
        const { backend, reg, submits } = await askedForm('another.im');
        reg.usePicture(true);
        expect(reg.answeredBy).toBe('captcha');
        expect(reg.form!.fields.some((f) => f.var === 'ocr')).toBe(true);
        reg.submit({ username: ['newbie'], password: ['pw'], ocr: ['quack'], tos: ['1'] });
        await settle(10);
        expect(submits[0]!['SHA-256']).toBe('');
        expect(submits[0]!.ocr).toBe('quack');
        await settle(350);
        expect(reg.state).toBe('registered');
        await backend.stop();
    });

    it('a server with the picture alone keeps it', async () => {
        const { backend, reg } = await askedForm('captcha.example');
        expect(reg.challenge).toEqual({ pow: false, captcha: true });
        expect(reg.answeredBy).toBe('captcha');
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
    it('asks libtacky for the page with the loopback redirect, and finishes with the code the browser brought back', async () => {
        const { backend, store } = await freshStore();
        let opened = '';
        const host = fakeHost((url) => ((opened = url), `http://127.0.0.1:4711/callback?code=c0de&state=${stateOf(url)}`));
        const o = new OAuthSignIn(store.api, host);
        const done: string[] = [];
        o.onSignedIn((jid) => done.push(jid));
        await o.start('ann@pond.example');
        expect(new URL(opened).searchParams.get('redirect_uri')).toBe('http://127.0.0.1:4711/callback');
        // The loopback learns the state libtacky made before the browser is sent.
        expect(host.calls.slice(0, 3)).toEqual(['cancel', 'prepare', `expect ${stateOf(opened)}`]);
        expect(o.stage).toBe('done');
        expect(done).toEqual(['ann@pond.example']);
        await settle(600);
        expect(store.state.accounts).toEqual(['ann@pond.example']);
        expect(store.state.connState['ann@pond.example']).toBe('connected');
        await backend.stop();
    });

    it('says so when the server offers no OAuth, so the screen can offer the password', async () => {
        const { backend, store } = await freshStore();
        const o = new OAuthSignIn(store.api, fakeHost(() => null));
        await o.start('ann@nooauth.example');
        expect(o.stage).toBe('unsupported');
        expect(o.error).toContain('offers no OAuth');
        await o.start('ann@down.example');
        expect(o.stage).toBe('error');
        await backend.stop();
    });

    it('ignores a stray hit and refuses an error the server sent back', async () => {
        const { backend, store } = await freshStore();
        const o = new OAuthSignIn(store.api, fakeHost(() => 'http://127.0.0.1:4711/callback?code=x&state=theirs'));
        await o.start('ann@pond.example');
        expect(o.stage).toBe('browser');
        const o2 = new OAuthSignIn(store.api, fakeHost((url) => `http://127.0.0.1:4711/callback?error=access_denied&error_description=No&state=${stateOf(url)}`));
        await o2.start('ann@pond.example');
        expect(o2.stage).toBe('error');
        expect(o2.error).toBe('No');
        await backend.stop();
    });

    it('a browser tab takes the out-of-band redirect and the code pasted back', async () => {
        const { backend, store } = await freshStore();
        const tabs: string[] = [];
        const o = new OAuthSignIn(store.api, outOfBandHost({ open: (url: string) => (tabs.push(String(url)), null) } as unknown as Window));
        await o.start('ann@pond.example');
        expect(o.stage).toBe('code');
        expect(new URL(tabs[0]!).searchParams.get('redirect_uri')).toBe('urn:ietf:wg:oauth:2.0:oob');
        await o.submitCode(' pasted ');
        expect(o.stage).toBe('done');
        await backend.stop();
    });

    it('the apps listen first, name the state, open the page through Android where there is one, and wait', async () => {
        const invoked: Array<[string, unknown]> = [];
        const invoke = async <T,>(cmd: string, args?: Record<string, unknown>): Promise<T> => {
            invoked.push([cmd, args]);
            return (cmd === 'sso_listen' ? 'http://127.0.0.1:9/callback' : cmd === 'sso_wait' ? 'http://127.0.0.1:9/callback?code=1&state=s' : undefined) as T;
        };
        const links: string[] = [];
        const host = loopbackOAuthHost(async () => invoke, (url) => (links.push(url), 'view'));
        expect(await host.prepare()).toBe('http://127.0.0.1:9/callback');
        await host.expect('s');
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

    it('a server without OAuth leads to the password sign-in, the name carried over', async () => {
        const { backend, store } = await freshStore();
        oauthSignIn(store, fakeHost(() => null));
        const el = await card(store);
        await continueWith(el, 'owl@nooauth.example');
        await settle();
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('.unsupported')!.textContent).toContain('nooauth.example');
        el.shadowRoot!.querySelector<HTMLButtonElement>('.to-password')!.click();
        await el.updateComplete;
        expect(el.stage).toBe('jabber');
        expect(el.shadowRoot!.querySelector<HTMLInputElement>('#username')!.value).toBe('owl');
        expect(el.shadowRoot!.querySelector<HTMLInputElement>('#server-name')!.value).toBe('nooauth.example');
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
        const other = el.shadowRoot!.querySelector<HTMLInputElement>('input[value=other]')!;
        other.checked = true;
        other.dispatchEvent(new Event('change'));
        await el.updateComplete;
        const name = el.shadowRoot!.querySelector<HTMLInputElement>('#provider-name')!;
        name.value = 'pond.example';
        name.dispatchEvent(new Event('input'));
        await el.updateComplete;
        el.shadowRoot!.querySelector<HTMLFormElement>('form.provider')!.dispatchEvent(new Event('submit', { cancelable: true }));
        await el.updateComplete;
        expect(el.stage).toBe('menu');
        expect(el.shadowRoot!.querySelector('.provider-name')!.textContent).toBe('pond.example');
        expect(el.shadowRoot!.querySelector<HTMLInputElement>('#address')!.placeholder).toBe('name@pond.example');
        await backend.stop();
    });
});

// -- the first start's encryption offer -----------------------------------------------

type Bridge = AndroidShell & { deviceUnlockSaved(): boolean; deviceUnlock(a: string): void; deviceKeyHardware?(): boolean };

function android(over: Partial<Bridge> = {}): Bridge {
    return { deviceUnlockSaved: () => false, deviceUnlock: () => undefined, ...over } as Bridge;
}

const env = (e: Partial<OfferEnv>): OfferEnv => ({ android: null, desktop: false, desktopKeyring: false, ...e });

describe('the encryption offer', () => {
    it('is offered where the device holds a hardware key: the Android Keystore, the OS keyring once libtacky has one, never a browser', () => {
        expect(hardwareKey(env({ android: android() }))).toBe('android-keystore');
        expect(hardwareKey(env({ android: android({ deviceKeyHardware: () => false }) }))).toBeNull();
        // An Android shell without the device-unlock bridge (before feat/device-unlock) offers nothing.
        expect(hardwareKey(env({ android: { setSystemBars: () => undefined } as unknown as Bridge }))).toBeNull();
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

    it('Enable asks for a recovery passphrase, encrypts with it and hands the key to the Keystore', async () => {
        const { backend, store } = await freshStore();
        const offer = new EncryptionOffer(store, env({ android: bridge() }));
        expect(offer.visible).toBe(true);
        offer.choose();
        expect(offer.stage).toBe('passphrase');
        await offer.enable('correct horse');
        expect(actions).toEqual(['on']);
        expect(offer.stage).toBe('done');
        await settle();
        expect(store.state.storageStatus).toBe('unlocked');
        expect(offer.visible).toBe(false);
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
        expect(offer.shadowRoot!.textContent).toContain('Recommended');
        offer.shadowRoot!.querySelector<HTMLButtonElement>('.later')!.click();
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('aim-encryption-offer')).toBeNull();
        expect(el.shadowRoot!.querySelector('aim-signin-card')).not.toBeNull();
        await backend.stop();

        // A desktop without an OS keyring from libtacky, and a browser tab: never.
        for (const e of [env({ desktop: true }), env({})]) {
            const fresh = await freshStore();
            encryptionOffer(fresh.store, e);
            el = await welcome(fresh.store);
            expect(el.shadowRoot!.querySelector('aim-encryption-offer')).toBeNull();
            expect(el.shadowRoot!.querySelector('aim-signin-card')).not.toBeNull();
            await fresh.backend.stop();
        }
    });
});

describe('libtacky 1.0.0-beta7 words', () => {
    it('a registration follows <Form>’s challenges and switches with register set_challenge', async () => {
        const { fakeBackend, flush } = await import('./fake-transport.js');
        const { transport, backend } = await fakeBackend();
        const store = new Store(backend);
        const reg = new Registration(store);
        reg.start('another.im');
        transport.event('register', 'Form', { token: reg.token, challenges: ['pow', 'captcha'], challenge: 'pow' });
        await flush();
        transport.answer('register', 'form', FORM([USER, OCR] as DataForm['fields']) as never);
        await flush();
        expect(reg.challenge).toEqual({ pow: true, captcha: true });
        expect(reg.answeredBy).toBe('pow');
        // The form is tacky's as it came: it already left out what is not answered.
        expect(reg.form!.fields.map((f) => f.var)).toEqual(['username', 'ocr']);
        reg.usePicture(true);
        expect(transport.calls('register', 'set_challenge').map(([a]) => a)).toEqual([{ token: reg.token, challenge: 'captcha' }]);
        transport.event('register', 'Form', { token: reg.token, challenges: 'pow captcha', challenge: 'captcha' });
        await flush();
        transport.answer('register', 'form', FORM([USER, OCR] as DataForm['fields']) as never);
        await flush();
        expect(reg.answeredBy).toBe('captcha');
        reg.submit({ username: ['a'], ocr: ['quack'] });
        expect(transport.calls('register', 'submit').at(-1)![0]).toEqual({ token: reg.token, values: { username: 'a', ocr: 'quack' } });
        await backend.stop();
    });

    it('ejabberd’s implicit grant: the URL the loopback caught goes to oauth_finish whole', async () => {
        const { backend, store } = await freshStore();
        const finish = vi.spyOn(store.api, 'accountOauthFinish');
        let opened = '';
        const host = fakeHost((url) => ((opened = url), `http://127.0.0.1:4711/callback?access_token=t0k&token_type=bearer&scope=sasl_auth&state=${stateOf(url)}`));
        const o = new OAuthSignIn(store.api, host);
        await o.start('ann@ejabberd.example');
        const u = new URL(opened);
        expect(u.pathname).toBe('/oauth/authorization_token');
        expect(u.searchParams.get('client_id')).toBe('anotherim');
        expect(u.searchParams.get('jid')).toBe('ann@ejabberd.example');
        expect(finish.mock.calls[0]![0]).toEqual({ acc: 'ann@ejabberd.example', url: expect.stringContaining('access_token=t0k') });
        expect(o.stage).toBe('done');
        await backend.stop();
    });

    it('a browser tab cannot catch ejabberd’s redirect, and says so', async () => {
        const { backend, store } = await freshStore();
        const o = new OAuthSignIn(store.api, outOfBandHost({ open: () => null } as unknown as Window));
        await o.start('ann@ejabberd.example');
        expect(o.stage).toBe('unsupported');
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
        expect(await host.prepare()).toBe(ANDROID_REDIRECT);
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
