// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { Store } from '../src/state/store.js';
import { edition, type AuthSource } from '../src/edition.js';
import { fakeBackend, flush } from './fake-transport.js';
import { brokerLabel, jidOf, validServer, type AimSignInCard } from '../src/views/signin-card.js';
import '../src/views/signin-card.js';

const saved = { ...edition };
afterEach(() => {
    Object.assign(edition, saved);
    document.body.replaceChildren();
});

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** The data form's input id for a field, as `data-form.ts` derives it. */
const FIELD_ID = (name: string) => `f-${name}`;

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
        expect(jidOf(' Ann ', 'Example.ORG')).toBe('Ann@example.org');
        expect(jidOf('ann@elsewhere.example', 'another.im')).toBe('ann@elsewhere.example');
    });

    it('takes a hostname as a server and nothing else', () => {
        expect(validServer('another.im')).toBe(true);
        expect(validServer('xmpp.example.org')).toBe(true);
        expect(validServer('localhost')).toBe(false);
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
    it('shows one button per source, in order, and the sign-up link with the Jabber one', async () => {
        edition.auth = { ...edition.auth, password: true, sso: true };
        const el = await mount(null, { sources: ['xmpp', 'sso'] });
        expect(labels(el)).toEqual(['Log in with Jabber', 'Sign in through your organisation']);
        expect(root(el).querySelector('.register')!.textContent!.trim()).toBe('Create an account');
        expect(root(el).querySelector('.back')).toBeNull();
    });

    it('narrows to what the build names: a locked-down build has the organisation button alone', async () => {
        edition.auth = { ...edition.auth, password: false, sso: true };
        const el = await mount(null, { sources: ['sso'] });
        expect(labels(el)).toEqual(['Sign in through your organisation']);
        expect(root(el).querySelector('.register')).toBeNull();
    });

    it('says so when there is no way in at all', async () => {
        edition.auth = { ...edition.auth, password: false, sso: false };
        const el = await mount(null, { sources: [] });
        expect(labels(el)).toEqual([]);
        expect(root(el).textContent).toContain('no way to add an account');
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

describe('<aim-signin-card>: Log in with Jabber', () => {
    it('opens as a process screen with Back, the server chooser, the username with the server as its suffix', async () => {
        const el = await mount(null, { sources: ['xmpp'] });
        const stages: string[] = [];
        el.addEventListener('stage-change', (e) => stages.push((e as CustomEvent<{ stage: string }>).detail.stage));
        root(el).querySelector<HTMLButtonElement>('.jabber')!.click();
        await el.updateComplete;
        expect(stages).toEqual(['jabber']);
        expect(title(el)).toBe('Log in with Jabber');
        expect(root(el).querySelector<HTMLSelectElement>('#server')!.value).toBe('another.im');
        expect(root(el).querySelector('.suffix')!.textContent).toBe('@another.im');
        expect(root(el).querySelector('#server-name')).toBeNull();
        // Another server reveals the field, and the suffix follows it.
        const select = root(el).querySelector<HTMLSelectElement>('#server')!;
        select.value = '*';
        select.dispatchEvent(new Event('change'));
        await el.updateComplete;
        await type(el, '#server-name', 'Pond.Example');
        expect(root(el).querySelector('.suffix')!.textContent).toBe('@pond.example');
        // Back returns to the menu.
        root(el).querySelector<HTMLButtonElement>('.back')!.click();
        await el.updateComplete;
        expect(stages).toEqual(['jabber', 'menu']);
        expect(labels(el)).toEqual(['Log in with Jabber']);
    });

    it('signs in through the store, shows the connection while it runs, and reports signed-in once connected', async () => {
        const { backend, store } = await freshStore();
        const signIn = vi.spyOn(store, 'signIn');
        const el = await mount(store, { sources: ['xmpp'], stage: 'jabber' });
        const events: string[] = [];
        for (const name of ['sign-in-pending', 'signed-in', 'sign-in-failed']) el.addEventListener(name, () => events.push(name));
        await type(el, '#username', 'owl');
        await type(el, '#pw', 'hoot');
        const go = root(el).querySelector<HTMLButtonElement>('.login')!;
        expect(go.disabled).toBe(false);
        root(el).querySelector<HTMLFormElement>('form.jabber')!.dispatchEvent(new Event('submit', { cancelable: true }));
        await el.updateComplete;
        expect(signIn).toHaveBeenCalledWith('owl@another.im', 'hoot', '', { host: '', port: 0, directTls: false });
        expect(events).toEqual(['sign-in-pending']);
        expect(el.pendingAccount).toBe('owl@another.im');
        expect(root(el).querySelector<HTMLButtonElement>('.login')!.disabled).toBe(true);
        // The mock connects half a second after `account enable`.
        await wait(650);
        await el.updateComplete;
        expect(events).toEqual(['sign-in-pending', 'signed-in']);
        expect(el.pendingAccount).toBe('');
        await backend.stop();
    });

    it('a refused password puts the banner up, removes the attempt and leaves the form to correct', async () => {
        const { transport, backend } = await fakeBackend();
        const store = new Store(backend);
        const el = await mount(store, { sources: ['xmpp'], stage: 'jabber' });
        const failed: Array<{ acc: string; error: string }> = [];
        el.addEventListener('sign-in-failed', (e) => failed.push((e as CustomEvent<{ acc: string; error: string }>).detail));
        await type(el, '#username', 'owl');
        await type(el, '#pw', 'wrong');
        root(el).querySelector<HTMLFormElement>('form.jabber')!.dispatchEvent(new Event('submit', { cancelable: true }));
        await flush();
        await el.updateComplete;
        expect(transport.calls('account', 'add').map(([a]) => a)).toEqual([{ acc: 'owl@another.im', password: 'wrong' }]);
        transport.event('conn', 'AuthError', { acc: 'owl@another.im', reason: 'not-authorized' });
        await flush();
        await el.updateComplete;
        expect(failed).toEqual([{ acc: 'owl@another.im', error: 'The server did not accept the username or the password.' }]);
        expect(root(el).querySelector('.banner')!.textContent).toContain('did not accept');
        expect(transport.calls('account', 'remove').map(([a]) => a)).toEqual([{ acc: 'owl@another.im' }]);
        expect(root(el).querySelector<HTMLInputElement>('#pw')!.disabled).toBe(false);
        expect(el.pendingAccount).toBe('');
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
        root(el).querySelector<HTMLFormElement>('form.register-server')!.dispatchEvent(new Event('submit', { cancelable: true }));
        // The mock's server answers a quarter of a second later.
        await wait(400);
        await el.updateComplete;
        const form = root(el).querySelector('aim-data-form')!;
        expect(form).not.toBeNull();
        await form.updateComplete;
        const field = (name: string) => form.shadowRoot!.querySelector<HTMLInputElement>(`#${FIELD_ID(name)}`);
        expect(field('username')).not.toBeNull();
        const set = async (name: string, value: string) => {
            const input = field(name)!;
            input.value = value;
            input.dispatchEvent(new Event('input'));
            await form.updateComplete;
        };
        await set('username', 'newbie');
        await set('password', 'secret');
        await set('ocr', 'quack');
        const tos = field('tos')!;
        tos.checked = true;
        tos.dispatchEvent(new Event('change'));
        await form.updateComplete;
        // The repeat field is the card's own, under the server's form.
        await type(el, '#repeat', 'sekret');
        form.shadowRoot!.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
        await el.updateComplete;
        expect(root(el).textContent).toContain('The passwords do not match.');
        expect(signIn).not.toHaveBeenCalled();
        await type(el, '#repeat', 'secret');
        form.shadowRoot!.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
        await el.updateComplete;
        expect(root(el).textContent).not.toContain('Still to answer');
        // The mock's verdict comes a moment later; the new account then signs in.
        await wait(400);
        await el.updateComplete;
        expect(signIn).toHaveBeenCalled();
        expect(signIn.mock.calls[0]![0]).toBe('newbie@another.im');
        expect(signIn.mock.calls[0]![1]).toBe('secret');
        await backend.stop();
    });
});
