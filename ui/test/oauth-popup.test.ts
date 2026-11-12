// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { runInNewContext } from 'node:vm';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { Store } from '../src/state/store.js';
import { buildConfig } from '../src/build-config.js';
import { OAuthSignIn, POPUP_CALLBACK_PATH, oauthSignIn, popupHost, type PopupWindow } from '../src/state/oauth-signin.js';
import type { AimSignInCard } from '../src/views/signin-card.js';
import '../src/views/signin-card.js';
import { WAIT } from './timing.js';

/*
 * The web version signs in on the provider's page too (0.6.1: "in the web
 * version of app there is no sso auth.. why?"): the page in a popup opened
 * blank by the click, back at this origin's /oauth/callback, whose script
 * posts its URL to the tab.
 */

const ORIGIN = 'https://web.example';
const settle = (ms = 20) => new Promise((r) => setTimeout(r, ms));
const saved = { ...buildConfig };

afterEach(() => {
    Object.assign(buildConfig, saved);
    document.body.replaceChildren();
});

async function freshStore() {
    const backend = new Backend(new MockTransport({ autoScript: false, accounts: [] }), { timeoutMs: 2000 });
    const store = new Store(backend);
    await backend.start();
    await store.begin();
    return { backend, store };
}

interface FakePopup {
    closed: boolean;
    sent: string[];
    location: { replace(url: string): void };
    close(): void;
    focus(): void;
}

function fakePopup(): FakePopup {
    const p: FakePopup = {
        closed: false,
        sent: [],
        location: { replace: (url) => void p.sent.push(url) },
        close: () => void (p.closed = true),
        focus: () => undefined,
    };
    return p;
}

/** The tab: its origin, window.open answering `popup` (null: blocked), and its message events. */
function fakeTab(popup: FakePopup | null) {
    const target = new EventTarget();
    const open = vi.fn(() => popup as unknown as Window | null);
    const win: PopupWindow = {
        location: { origin: ORIGIN },
        open,
        addEventListener: target.addEventListener.bind(target) as PopupWindow['addEventListener'],
        removeEventListener: target.removeEventListener.bind(target) as PopupWindow['removeEventListener'],
    };
    const post = (data: unknown, origin = ORIGIN, source: unknown = popup) => target.dispatchEvent(Object.assign(new Event('message'), { data, origin, source }));
    return { win, open, post };
}

const stateOf = (url: string) => new URL(url).searchParams.get('state') ?? '';

async function until(cond: () => boolean, ms = WAIT.timeout) {
    const end = Date.now() + ms;
    while (!cond() && Date.now() < end) await settle(5);
}

describe('the browser tab’s popup sign-in', () => {
    it('opens the popup inside the click, sends it to the page and takes only its own callback', async () => {
        const { backend, store } = await freshStore();
        const begin = vi.spyOn(store.api, 'accountOauthBegin');
        const finish = vi.spyOn(store.api, 'accountOauthFinish');
        const popup = fakePopup();
        const tab = fakeTab(popup);
        const o = new OAuthSignIn(store.api, popupHost(tab.win, 10));
        const started = o.start('ann@pond.example');
        // Before any await: still the click's own task, so no blocker stops it.
        expect(tab.open).toHaveBeenCalledTimes(1);
        await until(() => popup.sent.length > 0);
        const page = popup.sent[0]!;
        expect(new URL(page).searchParams.get('redirect_uri')).toBe(`${ORIGIN}${POPUP_CALLBACK_PATH}`);
        expect(begin.mock.calls[0]![0]).toMatchObject({ redirect_uri: `${ORIGIN}/oauth/callback`, client_uri: ORIGIN });
        expect(o.stage).toBe('browser');
        const good = `${ORIGIN}/oauth/callback?code=c0de&state=${stateOf(page)}`;
        tab.post(good, 'https://evil.example');
        tab.post(good, ORIGIN, {});
        tab.post(`${ORIGIN}/elsewhere?code=c0de&state=${stateOf(page)}`);
        tab.post(`${ORIGIN}/oauth/callback?code=c0de&state=forged`);
        tab.post(`https://evil.example/oauth/callback?code=c0de&state=${stateOf(page)}`);
        tab.post({ url: good });
        await settle();
        expect(finish).not.toHaveBeenCalled();
        expect(o.stage).toBe('browser');
        tab.post(good);
        await started;
        expect(finish.mock.calls[0]![0]).toEqual({ acc: 'ann@pond.example', url: good });
        expect(o.stage).toBe('done');
        expect(popup.closed).toBe(true);
        // Added, then enabled: the account list once the mock has said so.
        await vi.waitFor(() => expect(store.state.accounts).toEqual(['ann@pond.example']), WAIT);
        await backend.stop();
    });

    it('a popup the user closes is a cancel', async () => {
        const { backend, store } = await freshStore();
        const finish = vi.spyOn(store.api, 'accountOauthFinish');
        const popup = fakePopup();
        const tab = fakeTab(popup);
        const o = new OAuthSignIn(store.api, popupHost(tab.win, 10));
        const started = o.start('ann@pond.example');
        await until(() => popup.sent.length > 0);
        popup.closed = true;
        await started;
        expect(o.stage).toBe('idle');
        expect(finish).not.toHaveBeenCalled();
        await backend.stop();
    });

    it('cancel closes the popup and stops listening', async () => {
        const { backend, store } = await freshStore();
        const finish = vi.spyOn(store.api, 'accountOauthFinish');
        const popup = fakePopup();
        const tab = fakeTab(popup);
        const o = new OAuthSignIn(store.api, popupHost(tab.win, 10));
        void o.start('ann@pond.example');
        await until(() => popup.sent.length > 0);
        const page = popup.sent[0]!;
        o.cancel();
        expect(popup.closed).toBe(true);
        tab.post(`${ORIGIN}/oauth/callback?code=c&state=${stateOf(page)}`);
        await settle();
        expect(finish).not.toHaveBeenCalled();
        expect(o.stage).toBe('idle');
        await backend.stop();
    });

    it('a blocked popup is an error that offers the password, before oauth_begin is asked', async () => {
        const { backend, store } = await freshStore();
        const begin = vi.spyOn(store.api, 'accountOauthBegin');
        const o = new OAuthSignIn(store.api, popupHost(fakeTab(null).win, 10));
        await o.start('ann@pond.example');
        expect(o.stage).toBe('error');
        expect(o.error).toContain('blocked the sign-in window');
        expect(begin).not.toHaveBeenCalled();
        await backend.stop();
    });
});

describe('the sign-in card in a browser tab', () => {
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

    it('shows Continue on the provider, by default, where it showed the password', async () => {
        const { backend, store } = await freshStore();
        // No host given: the default one for this page, a plain tab here.
        const el = await card(store);
        expect(oauthSignIn(store).available).toBe(true);
        expect(el.shadowRoot!.querySelector('.oauth-go')!.textContent).toContain('Continue on another.im');
        expect(el.shadowRoot!.querySelector('#pw')).toBeNull();
        await backend.stop();
    });

    it('a closed popup brings the menu back; a blocked one offers the password', async () => {
        const { backend, store } = await freshStore();
        const popup = fakePopup();
        oauthSignIn(store, popupHost(fakeTab(popup).win, 10));
        const el = await card(store);
        await continueWith(el, 'owl');
        expect(el.stage).toBe('oauth');
        await until(() => popup.sent.length > 0);
        popup.closed = true;
        // The host looks for a closed popup every 10 ms.
        await vi.waitFor(async () => {
            await el.updateComplete;
            expect(el.stage).toBe('menu');
        }, WAIT);
        await backend.stop();

        const second = await freshStore();
        oauthSignIn(second.store, popupHost(fakeTab(null).win, 10));
        const el2 = await card(second.store);
        await continueWith(el2, 'owl');
        await vi.waitFor(async () => {
            await el2.updateComplete;
            expect(el2.shadowRoot!.querySelector('.banner')?.textContent).toContain('blocked the sign-in window');
        }, WAIT);
        expect(el2.stage).toBe('oauth');
        el2.shadowRoot!.querySelector<HTMLButtonElement>('.to-password')!.click();
        await el2.updateComplete;
        expect(el2.stage).toBe('menu');
        expect(el2.shadowRoot!.querySelector('#pw')).not.toBeNull();
        await second.backend.stop();
    });
});

describe('the callback page’s script', () => {
    const script = readFileSync(resolve(__dirname, '../public/oauth/callback.js'), 'utf8');

    function run(opener: unknown) {
        const closed: boolean[] = [];
        const href = `${ORIGIN}/oauth/callback?code=c&state=s`;
        const text = { textContent: '' };
        const win = { opener, location: { href, origin: ORIGIN }, close: () => closed.push(true) };
        runInNewContext(script, {
            window: win,
            document: { readyState: 'complete', getElementById: () => text, addEventListener: () => undefined },
        });
        return { closed, text };
    }

    it('posts its whole URL to the opener, for its own origin only, and closes', () => {
        const posted: unknown[][] = [];
        const { closed } = run({ closed: false, postMessage: (...a: unknown[]) => posted.push(a) });
        expect(posted).toEqual([[`${ORIGIN}/oauth/callback?code=c&state=s`, ORIGIN]]);
        expect(closed).toEqual([true]);
    });

    it('with no opener, says so and stays', () => {
        const { closed, text } = run(null);
        expect(closed).toEqual([]);
        expect(text.textContent).toContain('lost the app');
    });

    it('is the page the servers send back to, its script not inline (the CSP)', () => {
        const html = readFileSync(resolve(__dirname, '../public/oauth/callback.html'), 'utf8');
        expect(html).toContain('<script src="/oauth/callback.js"></script>');
        expect(html).not.toMatch(/<script>(?!<)/);
    });
});
