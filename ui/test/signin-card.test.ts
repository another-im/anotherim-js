// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { Store } from '../src/state/store.js';
import { accountsState } from '../src/state/accounts.js';
import { buildConfig, type AuthSource } from '../src/build-config.js';
import { fakeBackend, flush } from './fake-transport.js';
import { REPEAT_VAR, brokerLabel, jidOf, validServer, type AimSignInCard } from '../src/views/signin-card.js';
import '../src/views/signin-card.js';
import { oauthSignIn, type OAuthHost } from '../src/state/oauth-signin.js';
import { certificates } from '../src/state/certificates.js';
import { WAIT } from './timing.js';

// The connection by hand (host, port, TLS mode) is the shells'; these tests run as one.
vi.mock('../src/state/route.js', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../src/state/route.js')>()),
    webSocketOnly: () => false,
}));

const saved = { ...buildConfig };
afterEach(() => {
    vi.restoreAllMocks();
    Object.assign(buildConfig, saved);
    document.body.replaceChildren();
});

/** The data form's input id for a field, as `data-form.ts` derives it. */
const FIELD_ID = (name: string) => `f-${name}`;

type DataFormEl = HTMLElement & { form: unknown; updateComplete: Promise<unknown> };

/**
 * The server's form in the card once it came: register connect is answered
 * with <Form> a few hundred ms on in the mock, later on a loaded machine.
 * `not` is a form already drawn that must have been replaced (Refresh form).
 */
async function formIn(el: AimSignInCard, not: unknown = null): Promise<DataFormEl> {
    return vi.waitFor(async () => {
        await el.updateComplete;
        const form = el.shadowRoot!.querySelector('aim-data-form') as DataFormEl | null;
        expect(form?.form).toBeTruthy();
        expect(form!.form).not.toBe(not);
        await form!.updateComplete;
        await el.updateComplete;
        return form!;
    }, WAIT);
}
/** The card's own Repeat password field, drawn inside the server's form after `password`. */
const REPEAT = REPEAT_VAR;

/** A card over a store, rendered. */
async function mount(store: Store | null, opts: { sources?: AuthSource[]; closable?: boolean; stage?: string } = {}) {
    const el = document.createElement('aim-signin-card');
    el.store = store;
    if (opts.sources) el.sources = opts.sources;
    if (opts.closable) el.closable = true;
    if (opts.stage) el.stage = opts.stage as AimSignInCard['stage'];
    document.body.append(el);
    await el.updateComplete;
    return el;
}

const root = (el: AimSignInCard) => el.shadowRoot!;
const labels = (el: AimSignInCard) =>
    [...root(el).querySelectorAll<HTMLButtonElement>('button.way')].map((b) => b.textContent!.replace(/\s+/g, ' ').trim());
const title = (el: AimSignInCard) => root(el).querySelector('h2')?.textContent?.trim() ?? '';

/** Type into a field of the card and let it render. */
async function type(el: AimSignInCard, selector: string, value: string) {
    const input = root(el).querySelector<HTMLInputElement>(selector)!;
    input.value = value;
    input.dispatchEvent(new Event('input'));
    await el.updateComplete;
}

/** The mock client with no account, as a fresh install. */
async function freshStore() {
    const backend = new Backend(new MockTransport({ autoScript: false, accounts: [] }), { timeoutMs: 2000 });
    const store = new Store(backend);
    await backend.start();
    await store.begin();
    return { backend, store };
}

describe('the helpers', () => {
    it('makes a JID of a username and the chosen server, and keeps one that is a JID already', () => {
        expect(jidOf('ann', 'another.im')).toBe('ann@another.im');
        expect(jidOf(' Ann ', 'Example.ORG')).toBe('ann@example.org');
        expect(jidOf('ann@elsewhere.example', 'another.im')).toBe('ann@elsewhere.example');
    });

    it('takes a hostname as a server and nothing else', () => {
        expect(validServer('another.im')).toBe(true);
        expect(validServer('xmpp.example.org')).toBe(true);
        // A server of one's own or a test one (issue #228).
        expect(validServer('localhost')).toBe(true);
        expect(validServer('127.0.0.1')).toBe(true);
        expect(validServer('[::1]')).toBe(true);
        expect(validServer('[1.2.3.4]')).toBe(false);
        expect(validServer('myserver')).toBe(false);
        expect(validServer('https://another.im')).toBe(false);
        expect(validServer('a b.example')).toBe(false);
    });

    it('names a broker by its host in the chooser', () => {
        expect(brokerLabel('https://sso.gosplan.ee')).toBe('sso.gosplan.ee');
        expect(brokerLabel('http://localhost:5173/mock-sso')).toBe('localhost:5173');
        expect(brokerLabel('not a url')).toBe('not a url');
    });
});

describe('<aim-signin-card>: the menu', () => {
    it('leads with the provider and the address, then the other ways in, and the sign-up link', async () => {
        buildConfig.auth = { ...buildConfig.auth, password: true, modern: true, sso: true };
        buildConfig.brokerNamed = true;
        const el = await mount(null, { sources: ['xmpp', 'sso'] });
        expect(title(el)).toBe('Sign in');
        expect(root(el).querySelector('.provider-name')!.textContent).toBe('another.im');
        expect(root(el).querySelector('form.oauth-form #address')).not.toBeNull();
        expect(root(el).querySelector('.suffix')!.textContent).toBe('@another.im');
        expect(labels(el)).toEqual(['Sign in with a QR code', 'Restore a backup', 'Sign in through your organisation']);
        expect(root(el).querySelector('.register')!.textContent!.trim()).toBe('Create an account');
        expect(root(el).querySelector('.back')).toBeNull();
    });

    it('hides the organisation button when no broker is configured', async () => {
        buildConfig.auth = { ...buildConfig.auth, password: true, modern: true, sso: true };
        buildConfig.brokerNamed = false;
        const el = await mount(null, { sources: ['xmpp', 'sso'] });
        expect(root(el).querySelector('.sso')).toBeNull();
        expect(labels(el)).toEqual(['Sign in with a QR code', 'Restore a backup']);
    });

    it('in the add-account sheet, no QR code and no restore: those are for a fresh install', async () => {
        buildConfig.brokerNamed = false;
        const el = await mount(null, { sources: ['xmpp'], closable: true });
        expect(labels(el)).toEqual([]);
        expect(root(el).querySelector('#address')).not.toBeNull();
    });

    it('narrows to what the build names: a locked-down build has the organisation button alone', async () => {
        buildConfig.auth = { ...buildConfig.auth, password: false, sso: true };
        buildConfig.brokerNamed = true;
        const el = await mount(null, { sources: ['sso'] });
        expect(labels(el)).toEqual(['Restore a backup', 'Sign in through your organisation']);
        expect(root(el).querySelector('#address')).toBeNull();
        expect(root(el).querySelector('.register')).toBeNull();
    });

    it('says so when there is no way in at all', async () => {
        buildConfig.auth = { ...buildConfig.auth, password: false, sso: false };
        const el = await mount(null, { sources: [] });
        expect(labels(el)).toEqual(['Restore a backup']);
        expect(root(el).textContent).toContain('cannot be added here');
    });

    it('in a sheet, the menu has a Back of its own that fires back', async () => {
        const el = await mount(null, { sources: ['xmpp'], closable: true });
        const backs: unknown[] = [];
        el.addEventListener('back', () => backs.push(1));
        expect(title(el)).toBe('Add an account');
        root(el).querySelector<HTMLButtonElement>('.back')!.click();
        expect(backs).toHaveLength(1);
    });
});

describe('<aim-signin-card>: the provider and the password', () => {
    it('Change opens Provider: another.im chosen, any server typed, the connection by hand under Advanced settings; Use comes back to the menu', async () => {
        const el = await mount(null, { sources: ['xmpp'] });
        const stages: string[] = [];
        el.addEventListener('stage-change', (e) => stages.push((e as CustomEvent<{ stage: string }>).detail.stage));
        root(el).querySelector<HTMLButtonElement>('.change-provider')!.click();
        await el.updateComplete;
        expect(stages).toEqual(['provider']);
        expect(title(el)).toBe('Provider');
        expect(root(el).querySelector<HTMLInputElement>('.pick-default')!.checked).toBe(true);
        expect(root(el).querySelector('.choice.custom b')!.textContent).toBe('Custom server');
        expect(root(el).querySelector<HTMLInputElement>('#server-name')!.placeholder).toBe('Enter server address here…');
        // The connection by hand is folded away under Advanced settings.
        const advanced = root(el).querySelector<HTMLButtonElement>('.advanced')!;
        expect(advanced.textContent!.trim()).toBe('Advanced settings');
        expect(advanced.getAttribute('aria-expanded')).toBe('false');
        expect(root(el).querySelector('#server-host')).toBeNull();
        advanced.click();
        await el.updateComplete;
        expect(advanced.getAttribute('aria-expanded')).toBe('true');
        expect(root(el).querySelector('#server-host')).not.toBeNull();
        expect(root(el).querySelector<HTMLInputElement>('#server-port')!.placeholder).toBe('5222');
        root(el).querySelector<HTMLButtonElement>('.tls-direct')!.click();
        await el.updateComplete;
        expect(root(el).querySelector<HTMLInputElement>('#server-port')!.placeholder).toBe('5223');
        // Typing a server picks it, and the button names it.
        await type(el, '#server-name', 'Pond.Example');
        expect(root(el).querySelector<HTMLInputElement>('.pick-other')!.checked).toBe(true);
        expect(root(el).querySelector('.provider-go')!.textContent!.trim()).toBe('Use pond.example');
        root(el).querySelector<HTMLFormElement>('form.provider')!.dispatchEvent(new Event('submit', { cancelable: true }));
        await el.updateComplete;
        expect(stages).toEqual(['provider', 'menu']);
        expect(root(el).querySelector('.provider-name')!.textContent).toBe('pond.example');
        expect(root(el).querySelector('.suffix')!.textContent).toBe('@pond.example');
    });

    it('opens Advanced settings unfolded when a connection was set by hand, and folds it again on a click', async () => {
        const el = await mount(null, { sources: ['xmpp'] });
        const change = () => root(el).querySelector<HTMLButtonElement>('.change-provider')!.click();
        const use = () => root(el).querySelector<HTMLFormElement>('form.provider')!.dispatchEvent(new Event('submit', { cancelable: true }));
        change();
        await el.updateComplete;
        root(el).querySelector<HTMLButtonElement>('.advanced')!.click();
        await el.updateComplete;
        await type(el, '#server-port', '5223');
        use();
        await el.updateComplete;
        change();
        await el.updateComplete;
        expect(root(el).querySelector<HTMLInputElement>('#server-port')!.value).toBe('5223');
        root(el).querySelector<HTMLButtonElement>('.advanced')!.click();
        await el.updateComplete;
        expect(root(el).querySelector('#server-port')).toBeNull();
    });

    it('never names another.im on the button once another server is picked, and asks for its name when only a host was typed', async () => {
        const el = await mount(null, { sources: ['xmpp'] });
        root(el).querySelector<HTMLButtonElement>('.change-provider')!.click();
        await el.updateComplete;
        const go = () => root(el).querySelector<HTMLButtonElement>('.provider-go')!;
        expect(go().textContent!.trim()).toBe('Use another.im');
        const other = root(el).querySelector<HTMLInputElement>('.pick-other')!;
        other.checked = true;
        other.dispatchEvent(new Event('change'));
        await el.updateComplete;
        // Picked with no name yet: nothing to use, and not another.im either.
        expect(go().textContent).not.toContain('another.im');
        expect(go().textContent!.trim()).toBe('Use this provider');
        expect(go().disabled).toBe(true);
        expect(root(el).querySelector('.name-needed')).toBeNull();
        // The server's address typed as the host: the name field is the one to fill.
        root(el).querySelector<HTMLButtonElement>('.advanced')!.click();
        await el.updateComplete;
        await type(el, '#server-host', 'ow1.lv');
        expect(go().textContent).not.toContain('another.im');
        expect(root(el).querySelector('.name-needed')!.textContent).toBe("Type the server's name: the part of your address after @.");
        expect(root(el).querySelector('#server-name')!.getAttribute('aria-invalid')).toBe('true');
        await type(el, '#server-name', 'ow1');
        expect(go().textContent!.trim()).toBe('Use this provider');
        await type(el, '#server-name', 'ow1.lv');
        expect(go().textContent!.trim()).toBe('Use ow1.lv');
        expect(go().disabled).toBe(false);
        expect(root(el).querySelector('.name-needed')).toBeNull();
        expect(root(el).querySelector('#server-name')!.getAttribute('aria-invalid')).toBe('false');
    });

    it('signs in through the store with the connection set by hand, shows it while it runs, and reports signed-in once connected', async () => {
        const { backend, store } = await freshStore();
        const signIn = vi.spyOn(store, 'signIn');
        const el = await mount(store, { sources: ['xmpp'] });
        root(el).querySelector<HTMLButtonElement>('.use-password')?.click();
        await el.updateComplete;
        const events: string[] = [];
        for (const name of ['sign-in-pending', 'signed-in', 'sign-in-failed']) el.addEventListener(name, () => events.push(name));
        await type(el, '#address', 'owl');
        await type(el, '#pw', 'hoot');
        const go = root(el).querySelector<HTMLButtonElement>('.login')!;
        expect(go.disabled).toBe(false);
        root(el).querySelector<HTMLFormElement>('form.oauth-form')!.dispatchEvent(new Event('submit', { cancelable: true }));
        await el.updateComplete;
        expect(signIn).toHaveBeenCalledWith('owl@another.im', 'hoot', '', { host: '', port: 0, directTls: false });
        expect(events).toEqual(['sign-in-pending']);
        expect(el.pendingAccount).toBe('owl@another.im');
        expect(root(el).querySelector<HTMLButtonElement>('.login')!.disabled).toBe(true);
        // The mock connects half a second after `account enable`.
        await vi.waitFor(() => expect(events).toEqual(['sign-in-pending', 'signed-in']), WAIT);
        await el.updateComplete;
        expect(el.pendingAccount).toBe('');
        await backend.stop();
    });

    it('a refused password puts the banner up, removes the attempt and leaves the form to correct', async () => {
        const { transport, backend } = await fakeBackend();
        const store = new Store(backend);
        const el = await mount(store, { sources: ['xmpp'] });
        root(el).querySelector<HTMLButtonElement>('.use-password')?.click();
        await el.updateComplete;
        const failed: Array<{ acc: string; error: string }> = [];
        el.addEventListener('sign-in-failed', (e) => failed.push((e as CustomEvent<{ acc: string; error: string }>).detail));
        await type(el, '#address', 'owl');
        await type(el, '#pw', 'wrong');
        root(el).querySelector<HTMLFormElement>('form.oauth-form')!.dispatchEvent(new Event('submit', { cancelable: true }));
        await flush();
        await el.updateComplete;
        expect(transport.calls('account', 'add').map(([a]) => a)).toEqual([{ acc: 'owl@another.im', password: 'wrong' }]);
        transport.event('conn', 'AuthError', { acc: 'owl@another.im', reason: 'not-authorized' });
        await flush();
        await el.updateComplete;
        expect(failed).toEqual([{ acc: 'owl@another.im', error: 'Wrong username or password.' }]);
        expect(root(el).querySelector('.banner')!.textContent).toContain('Wrong username or password.');
        expect(transport.calls('account', 'remove').map(([a]) => a)).toEqual([{ acc: 'owl@another.im' }]);
        expect(root(el).querySelector<HTMLInputElement>('#pw')!.disabled).toBe(false);
        expect(el.pendingAccount).toBe('');
        await backend.stop();
    });
});

describe('<aim-signin-card>: a refused certificate (issues #227, #228)', () => {
    const SHA = Array(32).fill('AB').join(':');
    const refusal = (acc: string) => ({
        acc,
        source: 'xmpp',
        host: '127.0.0.1',
        reason: 'self_signed',
        sha256: SHA,
        subject: 'CN=localhost',
        issuer: 'CN=localhost',
        not_before: 1_700_000_000,
        not_after: 1_800_000_000,
        detail: 'invalid peer certificate: UnknownIssuer',
        changed: false,
        previous_sha256: '',
        exception_ended: false,
    });

    async function signInAt(address: string) {
        const { transport, backend } = await fakeBackend();
        const store = new Store(backend);
        const el = await mount(store, { sources: ['xmpp'] });
        root(el).querySelector<HTMLButtonElement>('.use-password')?.click();
        await el.updateComplete;
        const failed: Array<{ acc: string; error: string }> = [];
        el.addEventListener('sign-in-failed', (e) => failed.push((e as CustomEvent<{ acc: string; error: string }>).detail));
        await type(el, '#address', address);
        await type(el, '#pw', 'pw');
        root(el).querySelector<HTMLFormElement>('form.oauth-form')!.dispatchEvent(new Event('submit', { cancelable: true }));
        await flush();
        await el.updateComplete;
        return { transport, backend, store, el, failed };
    }

    it('takes localhost, an IPv4 and a bracketed IPv6 address as the server', async () => {
        for (const [address, acc] of [
            ['alice@localhost', 'alice@localhost'],
            ['alice@127.0.0.1', 'alice@127.0.0.1'],
            ['alice@[::1]', 'alice@[::1]'],
        ]) {
            const { transport, backend } = await signInAt(address);
            expect(transport.calls('account', 'add').map(([a]) => a.acc)).toEqual([acc]);
            await backend.stop();
            document.body.replaceChildren();
        }
    });

    it('waits on the certificate prompt: the retries neither close it nor end the sign-in, and the banner says why', async () => {
        const { transport, backend, store, el, failed } = await signInAt('alice@127.0.0.1');
        const acc = 'alice@127.0.0.1';
        transport.event('account', 'CertificateUntrusted', refusal(acc));
        transport.event('conn', 'ConnError', { acc, message: 'invalid peer certificate: UnknownIssuer' });
        await flush();
        await el.updateComplete;
        expect(certificates(store).pending?.acc).toBe(acc);
        // In front of this card, not under it (certificate-prompt.ts).
        expect(certificates(store).isOwn(certificates(store).pending!)).toBe(true);
        expect(transport.calls('account', 'remove')).toEqual([]);
        expect(failed).toEqual([]);
        expect(el.pendingAccount).toBe(acc);
        const banner = root(el).querySelector('.banner')!.textContent!;
        expect(banner).toContain('self-signed');
        expect(banner).toContain(SHA);
        expect(banner).not.toContain('could not be reached');
        // The session's own retries, while the prompt is up.
        for (const state of ['waiting', 'connecting', 'disconnected']) {
            transport.event('conn', 'State', { acc, state });
            transport.event('conn', 'ConnError', { acc, message: 'invalid peer certificate: UnknownIssuer' });
            await flush();
            await el.updateComplete;
        }
        expect(certificates(store).pending?.acc).toBe(acc);
        expect(transport.calls('account', 'remove')).toEqual([]);
        expect(root(el).querySelector('.banner')!.textContent).toContain(SHA);
        // Trusting it: the backend reconnects, and the sign-in ends well.
        const signedIn: string[] = [];
        el.addEventListener('signed-in', () => signedIn.push(acc));
        const trusted = certificates(store).trust();
        await flush();
        expect(transport.calls('account', 'trust_certificate').map(([a]) => a)).toEqual([{ acc, host: '127.0.0.1', sha256: SHA }]);
        transport.answer('account', 'trust_certificate', { host: '127.0.0.1', sha256: SHA, pin_use: 'xmpp' });
        await trusted;
        await flush();
        expect(certificates(store).pending).toBeNull();
        expect(el.pendingAccount).toBe(acc);
        transport.event('conn', 'State', { acc, state: 'connected' });
        await flush();
        expect(signedIn).toEqual([acc]);
        expect(transport.calls('account', 'remove')).toEqual([]);
        await backend.stop();
    });

    it("Cancel ends the sign-in with the certificate's reason left up, and the retry keeps it until its own outcome", async () => {
        const { transport, backend, store, el, failed } = await signInAt('alice@127.0.0.1');
        const acc = 'alice@127.0.0.1';
        transport.event('account', 'CertificateUntrusted', refusal(acc));
        transport.event('conn', 'ConnError', { acc, message: 'x' });
        await flush();
        certificates(store).dismiss();
        await flush();
        await el.updateComplete;
        expect(transport.calls('account', 'remove').map(([a]) => a)).toEqual([{ acc }]);
        expect(failed.map((f) => f.acc)).toEqual([acc]);
        expect(failed[0].error).toContain(SHA);
        expect(el.pendingAccount).toBe('');
        expect(root(el).querySelector('.banner')!.textContent).toContain(SHA);
        // Sign in again: the banner stays while it runs.
        root(el).querySelector<HTMLFormElement>('form.oauth-form')!.dispatchEvent(new Event('submit', { cancelable: true }));
        await flush();
        await el.updateComplete;
        expect(el.pendingAccount).toBe(acc);
        expect(root(el).querySelector('.banner')!.textContent).toContain(SHA);
        await backend.stop();
    });

    it('never shows a bare "offline" on the button while signing in', async () => {
        const { transport, backend, el } = await signInAt('alice@127.0.0.1');
        const acc = 'alice@127.0.0.1';
        for (const state of ['', 'disconnected', 'connecting']) {
            transport.event('conn', 'State', { acc, state });
            await flush();
            await el.updateComplete;
            const label = root(el).querySelector<HTMLButtonElement>('.login')!.textContent!.trim();
            expect(label).not.toBe('offline');
            expect(label.toLowerCase()).toContain('connecting');
        }
        await backend.stop();
    });
});

describe('<aim-signin-card>: Create an account', () => {
    it("asks the chosen server for its form, checks the repeated password, and signs the new account in", async () => {
        const { backend, store } = await freshStore();
        const signIn = vi.spyOn(store, 'signIn');
        const el = await mount(store, { sources: ['xmpp'] });
        root(el).querySelector<HTMLElement>('.register')!.click();
        await el.updateComplete;
        expect(title(el)).toBe('Create an account');
        // Asked at once; the mock's server answers a quarter of a second later.
        const form = await formIn(el);
        const field = (name: string) => form.shadowRoot!.querySelector<HTMLInputElement>(`#${FIELD_ID(name)}`);
        expect(field('username')).not.toBeNull();
        const set = async (name: string, value: string) => {
            const input = field(name)!;
            input.value = value;
            input.dispatchEvent(new Event('input'));
            await form.updateComplete;
        };
        // The server offers a proof of work beside the picture: the device answers, the picture is left out.
        expect(field('ocr')).toBeNull();
        expect(root(el).querySelector('.pow-note')).not.toBeNull();
        expect(root(el).querySelector('.use-picture')).not.toBeNull();
        await set('username', 'newbie');
        await set('password', 'secret');
        const tos = field('tos')!;
        tos.checked = true;
        tos.dispatchEvent(new Event('change'));
        await form.updateComplete;
        // The repeated password is the card's own field, drawn inside the server's form.
        await set(REPEAT, 'sekret');
        form.shadowRoot!.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
        await el.updateComplete;
        expect(root(el).textContent).toContain('The passwords do not match.');
        expect(signIn).not.toHaveBeenCalled();
        await set(REPEAT, 'secret');
        form.shadowRoot!.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
        await el.updateComplete;
        expect(root(el).textContent).not.toContain('Still to answer');
        // The mock's verdict comes a moment later; the new account then signs in.
        await vi.waitFor(() => expect(signIn).toHaveBeenCalled(), WAIT);
        expect(signIn.mock.calls[0]![0]).toBe('newbie@another.im');
        expect(signIn.mock.calls[0]![1]).toBe('secret');
        await backend.stop();
    });
});

/*
 * The sign-up's own button (the user's report, 2026-10-12: no Register
 * button on another.im nor on a server with a plain CAPTCHA form): the
 * server's form is drawn bare, so the card draws Create account under the
 * repeated password, disabled until every required field is answered, and
 * it submits the form. One server of each kind the mock hands out.
 */
describe('<aim-signin-card>: the Create account button', () => {
    const cases: Array<{ host: string; legacy?: boolean; captcha?: boolean; pow?: boolean }> = [
        { host: 'legacy.example', legacy: true },
        { host: 'plain.example' },
        { host: 'captcha.example', captcha: true },
        { host: 'pow.example', pow: true },
        { host: 'another.im', pow: true },
    ];
    for (const c of cases) {
        it(`ends a ${c.legacy ? 'legacy' : c.captcha ? 'CAPTCHA' : c.pow ? 'proof-of-work' : 'plain data'} form (${c.host}) in a working button`, async () => {
            const { backend, store } = await freshStore();
            const signIn = vi.spyOn(store, 'signIn');
            const el = await mount(store, { sources: ['xmpp'] });
            const signedIn: unknown[] = [];
            el.addEventListener('signed-in', (e) => signedIn.push((e as CustomEvent).detail));
            if (c.host !== 'another.im') {
                root(el).querySelector<HTMLButtonElement>('.change-provider')!.click();
                await el.updateComplete;
                await type(el, '#server-name', c.host);
                root(el).querySelector<HTMLFormElement>('form.provider')!.dispatchEvent(new Event('submit', { cancelable: true }));
                await el.updateComplete;
            }
            // Create an account asks the provider at once.
            root(el).querySelector<HTMLElement>('.register')!.click();
            await el.updateComplete;
            const form = await formIn(el);
            const go = () => root(el).querySelector<HTMLButtonElement>('.register-go')!;
            expect(go()).not.toBeNull();
            expect(go().hidden).toBe(false);
            expect(go().textContent!.trim()).toBe('Create account');
            expect(go().disabled).toBe(true);
            const field = (name: string) => form.shadowRoot!.querySelector<HTMLInputElement>(`#${FIELD_ID(name)}`);
            const set = async (name: string, value: string) => {
                const input = field(name)!;
                input.value = value;
                input.dispatchEvent(new Event('input'));
                await form.updateComplete;
                await el.updateComplete;
            };
            await set('username', 'newbie');
            await set('password', 'secret');
            expect(!!field('ocr')).toBe(!!c.captcha);
            if (c.captcha) await set('ocr', 'quack');
            const tos = field('tos');
            expect(!!tos).toBe(!c.legacy);
            if (tos) {
                tos.checked = true;
                tos.dispatchEvent(new Event('change'));
                await form.updateComplete;
                await el.updateComplete;
            }
            // The repeated password is the last thing the button waits for.
            expect(go().disabled).toBe(true);
            await set(REPEAT, 'secret');
            expect(go().disabled).toBe(false);
            go().click();
            await el.updateComplete;
            expect(go().disabled).toBe(true);
            expect(go().textContent!.trim()).toBe('Creating…');
            if (c.pow) expect(root(el).querySelector('.pow-note')!.textContent).toContain('passing the server');
            // The verdict, then the sign-in of the new account.
            await vi.waitFor(() => expect(signIn).toHaveBeenCalled(), WAIT);
            await el.updateComplete;
            expect(root(el).querySelector('.register-error')).toBeNull();
            expect(signIn.mock.calls[0]?.[0]).toBe(`newbie@${c.host}`);
            // The mock connects half a second after enable; the event says the account is new.
            await vi.waitFor(() => expect(signedIn).toHaveLength(1), WAIT);
            expect(signedIn).toEqual([{ acc: `newbie@${c.host}`, signedUp: true }]);
            await backend.stop();
        });
    }

    it('says a refused name at the name field, in our words, with no banner beside it', async () => {
        const { backend, store } = await freshStore();
        const submit = vi.spyOn(store.api, 'registerSubmit').mockImplementation(() => undefined);
        const el = await mount(store, { sources: ['xmpp'] });
        root(el).querySelector<HTMLElement>('.register')!.click();
        await el.updateComplete;
        const form = await formIn(el);
        const fill = async (name: string, value: string) => {
            const box = form.shadowRoot!.querySelector<HTMLInputElement>(`#${FIELD_ID(name)}`)!;
            if (!box) return;
            if (box.type === 'checkbox') box.checked = true;
            else box.value = value;
            box.dispatchEvent(new Event(box.type === 'checkbox' ? 'change' : 'input'));
            await form.updateComplete;
            await el.updateComplete;
        };
        for (const f of (form.form as unknown as { fields: Array<{ var?: string }> }).fields) await fill(f.var!, f.var === 'username' ? 'ab' : 'secret');
        root(el).querySelector<HTMLButtonElement>('.register-go')!.click();
        await vi.waitFor(() => expect(submit).toHaveBeenCalledOnce(), WAIT);
        await backend.request('mock', 'emit', { module: 'register', name: 'Error', args: { token: submit.mock.calls[0]![0], message: 'Access denied by service policy' } });
        await vi.waitFor(async () => {
            await el.updateComplete;
            await form.updateComplete;
            expect(form.shadowRoot!.querySelector('.problem')?.textContent).toBe('This name is reserved or not allowed. Try another.');
        }, WAIT);
        const box = form.shadowRoot!.querySelector(`#${FIELD_ID('username')}`)!;
        expect(box.getAttribute('aria-invalid')).toBe('true');
        expect(form.shadowRoot!.querySelectorAll('.problem')).toHaveLength(1);
        expect(root(el).querySelector('.register-error')).toBeNull();
        // Another name, nothing else typed again: it goes by itself with a fresh form.
        await fill('username', 'abcdef');
        const first = form.form;
        root(el).querySelector<HTMLButtonElement>('.register-go')!.click();
        const again = await formIn(el, first);
        await vi.waitFor(() => expect(submit).toHaveBeenCalledTimes(2), WAIT);
        expect(submit.mock.calls[1]![1]).toMatchObject({ username: 'abcdef', password: 'secret' });
        expect(again.shadowRoot!.querySelector('.problem')).toBeNull();
        await backend.stop();
    });

    /*
     * A refused sign-up (anotherim-swift #31's twin): ejabberd spends the
     * form's challenge on every submit, so Create account after "already
     * exists" asks for a fresh form, with the name and password kept, rather
     * than sending the spent one and getting "The CAPTCHA verification has
     * failed" for ever after.
     */
    for (const host of ['pow.example', 'captcha.example']) {
        it(`after a refusal on ${host}, the next Create account goes with a fresh form and the typed answers`, async () => {
            const { backend, store } = await freshStore();
            const signIn = vi.spyOn(store, 'signIn');
            const connect = vi.spyOn(store.api, 'registerConnect');
            const submit = vi.spyOn(store.api, 'registerSubmit');
            const el = await mount(store, { sources: ['xmpp'] });
            root(el).querySelector<HTMLButtonElement>('.change-provider')!.click();
            await el.updateComplete;
            await type(el, '#server-name', host);
            root(el).querySelector<HTMLFormElement>('form.provider')!.dispatchEvent(new Event('submit', { cancelable: true }));
            await el.updateComplete;
            root(el).querySelector<HTMLElement>('.register')!.click();
            await el.updateComplete;
            const form = await formIn(el);
            const go = () => root(el).querySelector<HTMLButtonElement>('.register-go')!;
            const field = (f: DataFormEl, name: string) => f.shadowRoot!.querySelector<HTMLInputElement>(`#${FIELD_ID(name)}`)!;
            const set = async (f: DataFormEl, name: string, value: string) => {
                field(f, name).value = value;
                field(f, name).dispatchEvent(new Event('input'));
                await f.updateComplete;
                await el.updateComplete;
            };
            await set(form, 'username', 'taken');
            await set(form, 'password', 'secret');
            await set(form, REPEAT, 'secret');
            if (host === 'captcha.example') await set(form, 'ocr', 'quack');
            field(form, 'tos').checked = true;
            field(form, 'tos').dispatchEvent(new Event('change'));
            await form.updateComplete;
            await el.updateComplete;
            go().click();
            // The server's own reason, as it gave it.
            await vi.waitFor(async () => {
                await el.updateComplete;
                expect(root(el).querySelector('.register-error')?.textContent).toBe('The requested username already exists');
            }, WAIT);
            const first = form.form;
            await set(form, 'username', 'newbie');
            expect(go().disabled).toBe(false);
            go().click();
            await el.updateComplete;
            // A fresh form is asked for, not the spent one sent again.
            expect(connect).toHaveBeenCalledTimes(2);
            expect(submit).toHaveBeenCalledTimes(1);
            expect(go().textContent!.trim()).toBe('Creating…');
            const again = await formIn(el, first);
            expect(field(again, 'username').value).toBe('newbie');
            expect(field(again, 'password').value).toBe('secret');
            expect(field(again, REPEAT).value).toBe('secret');
            if (host === 'captcha.example') {
                // The picture is new, so is its answer: the old one is gone, and nothing goes until it is typed.
                expect(field(again, 'ocr').value).toBe('');
                expect(submit).toHaveBeenCalledTimes(1);
                await set(again, 'ocr', 'quack');
                go().click();
            }
            await vi.waitFor(() => expect(signIn).toHaveBeenCalled(), WAIT);
            expect(submit).toHaveBeenCalledTimes(2);
            expect(submit.mock.calls[1]![1]).toMatchObject({ username: 'newbie', password: 'secret' });
            expect(signIn.mock.calls[0]![0]).toBe(`newbie@${host}`);
            expect(root(el).textContent).not.toContain('CAPTCHA verification');
            await backend.stop();
        });
    }

    /** The picture's sign-up on the mock's captcha.example, its form filled in and WORD typed as what the picture says. */
    async function pictureForm(word: string, name = 'newbie') {
        const { backend, store } = await freshStore();
        const seen: string[] = [];
        vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(function (this: Element) {
            seen.push(this.className);
        });
        const connect = vi.spyOn(store.api, 'registerConnect');
        const submit = vi.spyOn(store.api, 'registerSubmit');
        const el = await mount(store, { sources: ['xmpp'] });
        root(el).querySelector<HTMLButtonElement>('.change-provider')!.click();
        await el.updateComplete;
        await type(el, '#server-name', 'captcha.example');
        root(el).querySelector<HTMLFormElement>('form.provider')!.dispatchEvent(new Event('submit', { cancelable: true }));
        await el.updateComplete;
        root(el).querySelector<HTMLElement>('.register')!.click();
        await el.updateComplete;
        const form = await formIn(el);
        const field = (n: string) => form.shadowRoot!.querySelector<HTMLInputElement>(`#${FIELD_ID(n)}`)!;
        const set = async (n: string, value: string) => {
            field(n).value = value;
            field(n).dispatchEvent(new Event('input'));
            await form.updateComplete;
            await el.updateComplete;
        };
        for (const [n, v] of [['username', name], ['password', 'secret'], [REPEAT, 'secret'], ['ocr', word]] as const) await set(n, v);
        field('tos').checked = true;
        field('tos').dispatchEvent(new Event('change'));
        await form.updateComplete;
        await el.updateComplete;
        const go = () => root(el).querySelector<HTMLButtonElement>('.register-go')!;
        const line = (cls: string) => form.shadowRoot!.querySelector(`.${cls}`)?.textContent?.trim() ?? '';
        return { backend, store, el, form, first: form.form, field, set, go, line, connect, submit, seen };
    }
    const LATE = 'The answer was wrong or came too late.';
    const NEW = 'This picture is new: type what it shows.';

    it('a wrong answer brings a new picture at once: said at its box in our words, the box empty and focused, the rest kept', async () => {
        const c = await pictureForm('moo');
        const signIn = vi.spyOn(c.store, 'signIn');
        c.go().click();
        await formIn(c.el, c.first);
        expect(c.connect).toHaveBeenCalledTimes(2);
        expect(c.submit).toHaveBeenCalledTimes(1);
        expect(c.line('problem')).toBe(`${LATE} ${NEW}`);
        expect(c.form.shadowRoot!.querySelector('.problem')!.getAttribute('role')).toBe('alert');
        expect(c.field('ocr').getAttribute('aria-describedby')).toBe(c.form.shadowRoot!.querySelector('.problem')!.id);
        expect(root(c.el).querySelector('.register-error')).toBeNull();
        expect(['username', 'password', REPEAT, 'ocr'].map((n) => c.field(n).value)).toEqual(['newbie', 'secret', 'secret', '']);
        await vi.waitFor(() => expect(c.form.shadowRoot!.activeElement).toBe(c.field('ocr')), WAIT);
        expect(c.seen).toContain('field');
        await c.set('ocr', 'quack');
        c.go().click();
        await vi.waitFor(() => expect(signIn).toHaveBeenCalled(), WAIT);
        await c.backend.stop();
    });

    it('the connection closed meanwhile: the new picture is said to be new, no fault, the box empty and focused', async () => {
        const c = await pictureForm('quack');
        await c.backend.request('mock', 'register_lapse', {});
        c.go().click();
        await formIn(c.el, c.first);
        expect(c.connect).toHaveBeenCalledTimes(1);
        expect(c.line('note')).toBe(NEW);
        expect(c.line('problem')).toBe('');
        expect(c.field('ocr').hasAttribute('aria-invalid')).toBe(false);
        expect(c.field('ocr').getAttribute('aria-describedby')).toBe(c.form.shadowRoot!.querySelector('.note')!.id);
        expect(['username', 'password', REPEAT, 'ocr'].map((n) => c.field(n).value)).toEqual(['newbie', 'secret', 'secret', '']);
        await vi.waitFor(() => expect(c.form.shadowRoot!.activeElement).toBe(c.field('ocr')), WAIT);
        await c.backend.stop();
    });

    it('a name taken is no fault of the picture: said right over the button and brought into view, the answer kept', async () => {
        const c = await pictureForm('quack', 'taken');
        c.go().click();
        await vi.waitFor(async () => {
            await c.el.updateComplete;
            expect(root(c.el).querySelector('.register-error')?.textContent).toBe('The requested username already exists');
        }, WAIT);
        const banner = root(c.el).querySelector('.register-error')!;
        expect(banner.compareDocumentPosition(c.form) & Node.DOCUMENT_POSITION_PRECEDING).toBeTruthy();
        expect(banner.nextElementSibling).toBe(c.go());
        expect(c.seen.at(-1)).toContain('register-error');
        expect(c.field('ocr').value).toBe('quack');
        expect([c.line('problem'), c.line('note')]).toEqual(['', '']);
        expect(c.connect).toHaveBeenCalledTimes(1);
        await c.backend.stop();
    });

    it('a new account whose first sign-in is stopped over the connection: the words on the sign-up screen, no wrong password', async () => {
        const { backend, store } = await freshStore();
        const el = await mount(store, { sources: ['xmpp'] });
        const signedIn: unknown[] = [];
        el.addEventListener('signed-in', (e) => signedIn.push((e as CustomEvent).detail));
        root(el).querySelector<HTMLButtonElement>('.change-provider')!.click();
        await el.updateComplete;
        await type(el, '#server-name', 'plain.example');
        root(el).querySelector<HTMLFormElement>('form.provider')!.dispatchEvent(new Event('submit', { cancelable: true }));
        await el.updateComplete;
        root(el).querySelector<HTMLElement>('.register')!.click();
        await el.updateComplete;
        const form = await formIn(el);
        const field = (name: string) => form.shadowRoot!.querySelector<HTMLInputElement>(`#${FIELD_ID(name)}`)!;
        const set = async (name: string, value: string) => {
            field(name).value = value;
            field(name).dispatchEvent(new Event('input'));
            await form.updateComplete;
            await el.updateComplete;
        };
        await set('username', 'Newbie');
        await set('password', 'secret');
        field('tos').checked = true;
        field('tos').dispatchEvent(new Event('change'));
        await form.updateComplete;
        await el.updateComplete;
        await set(REPEAT, 'secret');
        const signIn = vi.spyOn(store, 'signIn');
        root(el).querySelector<HTMLButtonElement>('.register-go')!.click();
        await vi.waitFor(() => expect(signIn).toHaveBeenCalled(), WAIT);
        backend.notify('mock', 'authError', { acc: 'newbie@plain.example', message: 'x', code: 'DOWNGRADE_REFUSED' });
        await vi.waitFor(() => expect(el.pendingAccount).toBe(''), WAIT);
        await el.updateComplete;
        const said = [...root(el).querySelectorAll('.banner')].map((b) => b.textContent!.trim());
        expect(said).toEqual(['Sign-in stopped. This may be an attack on the connection. Your password was not sent.']);
        expect(signedIn).toEqual([]);
        await backend.stop();
    });

    it('ends a sign-up with capitals as signed in, under the address the server keeps', async () => {
        const { backend, store } = await freshStore();
        const el = await mount(store, { sources: ['xmpp'] });
        const signedIn: unknown[] = [];
        el.addEventListener('signed-in', (e) => signedIn.push((e as CustomEvent).detail));
        root(el).querySelector<HTMLButtonElement>('.change-provider')!.click();
        await el.updateComplete;
        await type(el, '#server-name', 'plain.example');
        root(el).querySelector<HTMLFormElement>('form.provider')!.dispatchEvent(new Event('submit', { cancelable: true }));
        await el.updateComplete;
        root(el).querySelector<HTMLElement>('.register')!.click();
        await el.updateComplete;
        const form = await formIn(el);
        const field = (name: string) => form.shadowRoot!.querySelector<HTMLInputElement>(`#${FIELD_ID(name)}`)!;
        const set = async (name: string, value: string) => {
            field(name).value = value;
            field(name).dispatchEvent(new Event('input'));
            await form.updateComplete;
            await el.updateComplete;
        };
        await set('username', 'Newbie');
        await set('password', 'secret');
        field('tos').checked = true;
        field('tos').dispatchEvent(new Event('change'));
        await form.updateComplete;
        await el.updateComplete;
        await set(REPEAT, 'secret');
        root(el).querySelector<HTMLButtonElement>('.register-go')!.click();
        // The account comes up; what is left is the card noticing.
        await vi.waitFor(() => expect(accountsState(store).connState('newbie@plain.example')).toBe('connected'), WAIT);
        await vi.waitFor(() => expect(signedIn).toEqual([{ acc: 'newbie@plain.example', signedUp: true }]), WAIT);
        expect(el.pendingAccount).toBe('');
        await backend.stop();
    });
});

/*
 * Repeat password (forge #1): the card's own check, but drawn as a field of
 * the server's form -- required, spaced as the rest, and Enter in it submits
 * -- rather than an input of the card's under the form, where Enter did
 * nothing. It is the card's business only: the backend never sees it.
 */
describe('<aim-signin-card>: Repeat password inside the form', () => {
    /** Create an account on the default provider, its form in hand. */
    async function openForm() {
        const { backend, store } = await freshStore();
        const el = await mount(store, { sources: ['xmpp'] });
        root(el).querySelector<HTMLElement>('.register')!.click();
        await el.updateComplete;
        const form = await formIn(el);
        const field = (name: string) => form.shadowRoot!.querySelector<HTMLInputElement>(`#${FIELD_ID(name)}`);
        const set = async (name: string, value: string) => {
            const input = field(name)!;
            input.value = value;
            input.dispatchEvent(new Event('input'));
            await form.updateComplete;
            await el.updateComplete;
        };
        const fill = async () => {
            await set('username', 'newbie');
            await set('password', 'secret');
            const tos = field('tos')!;
            tos.checked = true;
            tos.dispatchEvent(new Event('change'));
            await form.updateComplete;
            await el.updateComplete;
        };
        return { backend, store, el, form, field, set, fill };
    }

    it("is a required field of the server's form right after the password, not an input of the card's", async () => {
        const { backend, el, form, field } = await openForm();
        const repeat = field(REPEAT)!;
        expect(repeat).not.toBeNull();
        expect(repeat.type).toBe('password');
        expect(repeat.required).toBe(true);
        expect(repeat.getAttribute('autocomplete')).toBe('new-password');
        const row = repeat.closest('.field')!;
        expect(row.querySelector('label.top')!.textContent).toContain('Repeat password');
        expect(row.querySelector('label.top .req')).not.toBeNull();
        expect(row.previousElementSibling!.querySelector('#f-password')).not.toBeNull();
        expect(root(el).querySelector('#repeat')).toBeNull();
        // It is the same form as far as Enter is concerned.
        expect(repeat.closest('form')).toBe(form.shadowRoot!.querySelector('form'));
        await backend.stop();
    });

    it('submits on Enter from the field, refuses a mismatch, and never reaches the backend', async () => {
        const { backend, store, el, form, field, set, fill } = await openForm();
        const submit = vi.spyOn(store.api, 'registerSubmit');
        const signIn = vi.spyOn(store, 'signIn');
        await fill();
        // Every server field answered, the button still waits for the repeat.
        const go = root(el).querySelector<HTMLButtonElement>('.register-go')!;
        expect(go.disabled).toBe(true);
        await set(REPEAT, 'sekret');
        expect(go.disabled).toBe(false);
        // Enter in Repeat password: the form it is in submits.
        const enter = async () => {
            field(REPEAT)!.closest('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
            await form.updateComplete;
            await el.updateComplete;
        };
        await enter();
        expect(root(el).textContent).toContain('The passwords do not match.');
        expect(submit).not.toHaveBeenCalled();
        // Typing again takes the complaint down.
        await set(REPEAT, 'secre');
        expect(root(el).textContent).not.toContain('The passwords do not match.');
        await set(REPEAT, 'secret');
        await enter();
        expect(root(el).textContent).not.toContain('The passwords do not match.');
        expect(submit).toHaveBeenCalledTimes(1);
        const values = submit.mock.calls[0]![1];
        expect(values.password).toBe('secret');
        expect(Object.keys(values)).not.toContain(REPEAT);
        await vi.waitFor(() => expect(signIn).toHaveBeenCalled(), WAIT);
        expect(signIn.mock.calls[0]?.[0]).toBe('newbie@another.im');
        expect(signIn.mock.calls[0]?.[1]).toBe('secret');
        await backend.stop();
    });

    it('comes back with the other answers after Refresh form, and stays out of what the server gets', async () => {
        const { backend, store, el, form, set, fill } = await openForm();
        const submit = vi.spyOn(store.api, 'registerSubmit');
        await fill();
        await set(REPEAT, 'secret');
        const first = form.form;
        root(el).querySelector<HTMLButtonElement>('.refresh')!.click();
        await el.updateComplete;
        const again = (await formIn(el, first)) as DataFormEl & { complete: boolean; shadowRoot: ShadowRoot };
        expect(again.shadowRoot!.querySelector<HTMLInputElement>('#f-password')!.value).toBe('secret');
        expect(again.shadowRoot!.querySelector<HTMLInputElement>(`#${FIELD_ID(REPEAT)}`)!.value).toBe('secret');
        // The refreshed form is a new object: the field is in it once, in its place.
        const vars = [...again.shadowRoot!.querySelectorAll<HTMLInputElement>('input[type=password]')].map((i) => i.id);
        expect(vars).toEqual(['f-password', `f-${REPEAT}`]);
        expect(again.complete).toBe(true);
        root(el).querySelector<HTMLButtonElement>('.register-go')!.click();
        await el.updateComplete;
        expect(submit).toHaveBeenCalledTimes(1);
        expect(Object.keys(submit.mock.calls[0]![1])).not.toContain(REPEAT);
        await backend.stop();
    });
});

describe('<aim-signin-card>: the caret on the password step (#36)', () => {
    /** The card with OAuth first, as the add-account sheet opens it; the host's browser never comes back. */
    async function card(store: Store) {
        buildConfig.auth = { ...buildConfig.auth, password: true, modern: true, sso: true };
        const host: OAuthHost = {
            prepare: async () => 'http://127.0.0.1:4711/callback',
            expect: async () => undefined,
            open: async () => null,
            show: async () => undefined,
            cancel: () => undefined,
        };
        oauthSignIn(store, host);
        const el = document.createElement('aim-signin-card') as AimSignInCard;
        el.store = store;
        el.sources = ['xmpp', 'sso'];
        document.body.append(el);
        await el.updateComplete;
        return el;
    }
    const focused = (el: AimSignInCard) => root(el).activeElement?.id ?? '';

    it('"Use address and password" puts the caret in the password with the address typed, else in the address', async () => {
        const { backend, store } = await freshStore();
        const el = await card(store);
        await type(el, '#address', 'owl');
        const use = root(el).querySelector<HTMLButtonElement>('.use-password')!;
        use.focus();
        use.click();
        await el.updateComplete;
        expect(root(el).querySelector('#pw')).not.toBeNull();
        expect(focused(el)).toBe('pw');
        await backend.stop();

        const fresh = await freshStore();
        const blank = await card(fresh.store);
        blank.shadowRoot!.querySelector<HTMLButtonElement>('.use-password')!.click();
        await blank.updateComplete;
        expect(focused(blank)).toBe('address');
        await fresh.backend.stop();
    });

    it('a server with no sign-in page of its own brings the password field with the caret in it', async () => {
        const { backend, store } = await freshStore();
        const el = await card(store);
        await type(el, '#address', 'owl@nooauth.example');
        root(el).querySelector<HTMLButtonElement>('.oauth-go')!.focus();
        root(el).querySelector<HTMLFormElement>('form.oauth-form')!.dispatchEvent(new Event('submit', { cancelable: true }));
        // account oauth_start's refusal comes back on the mock's timer.
        await vi.waitFor(async () => {
            await el.updateComplete;
            expect(el.stage).toBe('menu');
            expect(root(el).querySelector('.notice-line')?.textContent).toContain('nooauth.example');
            expect(focused(el)).toBe('pw');
        }, WAIT);
        await backend.stop();
    });
});
