// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { runInNewContext } from 'node:vm';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { Store } from '../src/state/store.js';
import { buildConfig } from '../src/build-config.js';
import {
    OAuthSignIn,
    POPUP_CALLBACK_PATH,
    REDIRECT_BACK_KEY,
    REDIRECT_PENDING_KEY,
    REDIRECT_TTL_MS,
    isStandalone,
    oauthSignIn,
    popupHost,
    type PopupWindow,
    type RedirectPending,
} from '../src/state/oauth-signin.js';
import type { AimWelcome } from '../src/views/welcome.js';
import type { AimSignInCard } from '../src/views/signin-card.js';
import '../src/views/welcome.js';
import { WAIT } from './timing.js';

/*
 * The web app added to an iPhone's home screen (r12, 2026-11-17: "signing in
 * tries to open a new window and fails"): iOS opens a popup from a
 * standalone app apart from it, with its own storage and no opener, so the
 * sign-in never came back. An installed app, and a tab whose popup was
 * blocked, go to the provider's page in their own window, come back to
 * /oauth/callback, which sends them on to the app with the URL in storage,
 * and the next load finishes the sign-in with what libtacky answered when it
 * began (oauth_pending, since 1.2.16: the PKCE verifier with it).
 */

const ORIGIN = 'https://web.example';
const CALLBACK = `${ORIGIN}${POPUP_CALLBACK_PATH}`;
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

function memoryStorage() {
    const m = new Map<string, string>();
    return {
        m,
        getItem: (k: string) => m.get(k) ?? null,
        setItem: (k: string, v: string) => void m.set(k, v),
        removeItem: (k: string) => void m.delete(k),
    };
}

/** The app's window: storages, a location that records where it went, window.open answering `popup`. */
function fakeWindow(opts: { popup?: unknown; standalone?: 'media' | 'safari' | false } = {}) {
    const target = new EventTarget();
    const went: string[] = [];
    const open = vi.fn(() => (opts.popup ?? null) as Window | null);
    const session = memoryStorage();
    const local = memoryStorage();
    const win: PopupWindow = {
        location: { origin: ORIGIN, pathname: '/', assign: (url: string) => void went.push(url) },
        open,
        addEventListener: target.addEventListener.bind(target) as PopupWindow['addEventListener'],
        removeEventListener: target.removeEventListener.bind(target) as PopupWindow['removeEventListener'],
        sessionStorage: session,
        localStorage: local,
        matchMedia: (q: string) => ({ matches: opts.standalone === 'media' && q === '(display-mode: standalone)' }),
        navigator: { standalone: opts.standalone === 'safari' },
    };
    return { win, went, open, session, local, target };
}

const stateOf = (url: string) => new URL(url).searchParams.get('state') ?? '';
const settleMs = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('an installed app (display-mode: standalone)', () => {
    it('is told apart by the media query or Safari’s own flag, and not in a tab', () => {
        expect(isStandalone(fakeWindow({ standalone: 'media' }).win)).toBe(true);
        expect(isStandalone(fakeWindow({ standalone: 'safari' }).win)).toBe(true);
        expect(isStandalone(fakeWindow().win)).toBe(false);
        expect(isStandalone({})).toBe(false);
        expect(
            isStandalone({
                matchMedia: () => {
                    throw new Error('no');
                },
            }),
        ).toBe(false);
    });

    it('opens no popup and goes to ejabberd’s page in its own window, the sign-in kept in both storages', async () => {
        const { backend, store } = await freshStore();
        const begin = vi.spyOn(store.api, 'accountOauthBegin');
        const tab = fakeWindow({ standalone: 'media', popup: {} });
        const o = new OAuthSignIn(store.api, popupHost(tab.win, 10));
        void o.start('ann@pond.ejabberd.example');
        await vi.waitFor(() => expect(tab.went).toHaveLength(1), WAIT);
        expect(tab.open).not.toHaveBeenCalled();
        // The same redirect the server allows for the popup: no new one to register.
        expect(begin.mock.calls[0]![0]).toMatchObject({ redirect_uri: CALLBACK, client_uri: ORIGIN });
        const page = tab.went[0]!;
        expect(new URL(page).searchParams.get('redirect_uri')).toBe(CALLBACK);
        for (const s of [tab.session, tab.local]) {
            const kept = JSON.parse(s.m.get(REDIRECT_PENDING_KEY)!) as RedirectPending;
            expect(kept).toMatchObject({ acc: 'ann@pond.ejabberd.example', state: stateOf(page), flow: 'implicit', mode: 'redirect', app: '/' });
            expect(kept.oauth_pending).toMatch(/^tp1\./);
        }
        expect(o.stage).toBe('browser');
        await backend.stop();
    });

    it('takes the code flow there too, libtacky’s sign-in kept for the next load', async () => {
        const { backend, store } = await freshStore();
        const tab = fakeWindow({ standalone: 'safari' });
        const o = new OAuthSignIn(store.api, popupHost(tab.win, 10));
        void o.start('ann@pond.example');
        await vi.waitFor(() => expect(tab.went).toHaveLength(1), WAIT);
        expect(tab.open).not.toHaveBeenCalled();
        const kept = JSON.parse(tab.session.m.get(REDIRECT_PENDING_KEY)!) as RedirectPending;
        expect(kept).toMatchObject({ flow: 'code', mode: 'redirect', state: stateOf(tab.went[0]!) });
        expect(kept.oauth_pending).toMatch(/^tp1\./);
        await backend.stop();
    });

    it('a libtacky that carries no sign-in (before 1.2.16) cannot make the trip, and says so', async () => {
        const tab = fakeWindow({ standalone: 'media' });
        const begin = vi.fn(async () => ({ url: 'https://idp/a?state=s', state: 's', flow: 'code', redirect_uri: CALLBACK }));
        const o = new OAuthSignIn({ accountOauthBegin: begin, accountOauthFinish: vi.fn() } as never, popupHost(tab.win, 10));
        await o.start('ann@web.example');
        expect(o.stage).toBe('error');
        expect(o.error).toContain('blocked the sign-in window');
        expect(tab.went).toEqual([]);
    });

    it('cancel forgets the sign-in it kept', async () => {
        const tab = fakeWindow({ standalone: 'media' });
        const h = popupHost(tab.win, 10);
        await h.prepare('', '');
        await h.expect!('st', 'implicit', 'ann@web.example', 'tp1.x');
        void h.open('https://idp.example/authorize');
        expect(tab.local.m.has(REDIRECT_PENDING_KEY)).toBe(true);
        h.cancel();
        expect(tab.local.m.size).toBe(0);
        expect(tab.session.m.size).toBe(0);
    });
});

describe('a tab whose popup was blocked', () => {
    it('goes to ejabberd’s page in its own window instead', async () => {
        const { backend, store } = await freshStore();
        const tab = fakeWindow({ popup: null });
        const o = new OAuthSignIn(store.api, popupHost(tab.win, 10));
        void o.start('ann@pond.ejabberd.example');
        await vi.waitFor(() => expect(tab.went).toHaveLength(1), WAIT);
        expect(tab.open).toHaveBeenCalledTimes(1);
        expect(JSON.parse(tab.local.m.get(REDIRECT_PENDING_KEY)!)).toMatchObject({ mode: 'redirect' });
        await backend.stop();
    });

    it('in the code flow as well', async () => {
        const { backend, store } = await freshStore();
        const tab = fakeWindow({ popup: null });
        const o = new OAuthSignIn(store.api, popupHost(tab.win, 10));
        void o.start('ann@pond.example');
        await vi.waitFor(() => expect(tab.went).toHaveLength(1), WAIT);
        await backend.stop();
    });
});

describe('a popup that lost its opener', () => {
    function popup() {
        return { closed: false, location: { replace: () => undefined }, close() {}, focus() {} };
    }

    it('finishes in the tab from the URL the callback page left in storage', async () => {
        const p = popup();
        const tab = fakeWindow({ popup: p });
        const h = popupHost(tab.win, 10_000);
        await h.prepare('', '');
        await h.expect!('st', 'code', 'ann@web.example', 'tp1.secret');
        let back: string | null | undefined;
        void h.open('https://idp.example/authorize').then((b) => (back = b));
        const kept = JSON.parse(tab.local.m.get(REDIRECT_PENDING_KEY)!) as RedirectPending;
        expect(kept).toMatchObject({ mode: 'popup', state: 'st' });
        // The tab still holds the sign-in: no verifier in storage.
        expect(kept.oauth_pending).toBeUndefined();
        const fire = (key: string, newValue: string) => tab.target.dispatchEvent(Object.assign(new Event('storage'), { key, newValue }));
        fire('other', `${CALLBACK}?code=c&state=st`);
        fire(REDIRECT_BACK_KEY, `${CALLBACK}?code=c&state=forged`);
        await new Promise((r) => setTimeout(r, 0));
        expect(back).toBeUndefined();
        fire(REDIRECT_BACK_KEY, `${CALLBACK}?code=c&state=st`);
        await new Promise((r) => setTimeout(r, 0));
        expect(back).toBe(`${CALLBACK}?code=c&state=st`);
        expect(tab.local.m.size).toBe(0);
    });

    it('or, once the popup is closed, from what it left there', async () => {
        const p = popup();
        const tab = fakeWindow({ popup: p });
        const h = popupHost(tab.win, 5);
        await h.prepare('', '');
        await h.expect!('st');
        const back = h.open('https://idp.example/authorize');
        tab.local.m.set(REDIRECT_BACK_KEY, `${CALLBACK}?code=c&state=st`);
        p.closed = true;
        expect(await back).toBe(`${CALLBACK}?code=c&state=st`);
        // A popup's own sign-in is never finished by a later load.
        tab.local.m.set(REDIRECT_BACK_KEY, `${CALLBACK}?code=c&state=st`);
        tab.local.m.set(REDIRECT_PENDING_KEY, JSON.stringify({ acc: 'a@b', state: 'st', flow: 'code', mode: 'popup', app: '/', at: Date.now() }));
        expect(h.takeBack!()).toBeNull();
        expect(tab.local.m.size).toBe(0);
    });
});

describe('the next load (OAuthSignIn.resume)', () => {
    /** The trip begun by one backend, as the page before the reload left it. */
    async function begun(acc: string, url: (state: string) => string) {
        const first = await freshStore();
        const tab = fakeWindow({ standalone: 'media' });
        void new OAuthSignIn(first.store.api, popupHost(tab.win, 10)).start(acc);
        await vi.waitFor(() => expect(tab.went).toHaveLength(1), WAIT);
        await first.backend.stop();
        const state = stateOf(tab.went[0]!);
        tab.local.m.set(REDIRECT_BACK_KEY, url(state));
        return tab;
    }

    for (const [flow, acc, url] of [
        ['code', 'ann@pond.example', (st: string) => `${CALLBACK}?code=c0de&state=${st}`],
        ['implicit', 'ann@pond.ejabberd.example', (st: string) => `${CALLBACK}?access_token=T0k&token_type=bearer&scope=sasl_auth&state=${st}`],
    ] as const) {
        it(`a new backend finishes the ${flow} flow with oauth_pending, and says it is signed in`, async () => {
            const tab = await begun(acc, url);
            const kept = JSON.parse(tab.local.m.get(REDIRECT_PENDING_KEY)!) as RedirectPending;
            const { backend, store } = await freshStore();
            const finish = vi.spyOn(store.api, 'accountOauthFinish');
            const o = new OAuthSignIn(store.api, popupHost(tab.win, 10));
            const heard: string[] = [];
            o.onSignedIn((jid) => heard.push(jid));
            expect(await o.resume()).toBe(true);
            expect(finish).toHaveBeenCalledWith({ acc, url: url(kept.state), oauth_pending: kept.oauth_pending });
            expect(o.stage).toBe('done');
            expect(o.resumed).toBe(true);
            expect(o.account).toBe(acc);
            expect(heard).toEqual([acc]);
            // Taken once: nothing of the trip is left, the verifier included.
            expect(tab.local.m.size + tab.session.m.size).toBe(0);
            expect(await o.resume()).toBe(false);
            await vi.waitFor(() => expect(store.state.accounts).toEqual([acc]), WAIT);
            await backend.stop();
        });
    }

    it('refuses a forged state, the server’s refusal, a stale trip, a lost one; nothing is added', async () => {
        const cases: [(st: string) => string, string | null, string][] = [
            [() => `${CALLBACK}?code=c&state=forged`, 'keep', 'state does not match'],
            [(st) => `${CALLBACK}?error=badpass&state=${st}`, 'keep', 'badpass'],
            [(st) => `${CALLBACK}?code=c&state=${st}`, 'stale', 'could not be finished here'],
            [(st) => `${CALLBACK}?code=c&state=${st}`, 'lost', 'could not be finished here'],
            [(st) => `${CALLBACK}?code=c&state=${st}`, 'no-carry', 'could not be finished here'],
        ];
        for (const [url, what, why] of cases) {
            const tab = await begun('ann@pond.example', url);
            const kept = JSON.parse(tab.local.m.get(REDIRECT_PENDING_KEY)!) as RedirectPending;
            if (what === 'stale') kept.at -= REDIRECT_TTL_MS + 1;
            if (what === 'no-carry') delete kept.oauth_pending;
            for (const s of [tab.local, tab.session]) {
                if (what === 'lost') s.m.delete(REDIRECT_PENDING_KEY);
                else s.m.set(REDIRECT_PENDING_KEY, JSON.stringify(kept));
            }
            const { backend, store } = await freshStore();
            const o = new OAuthSignIn(store.api, popupHost(tab.win, 10));
            expect(await o.resume()).toBe(true);
            expect(o.stage).toBe('error');
            expect(o.error).toContain(why);
            expect(tab.local.m.size + tab.session.m.size).toBe(0);
            await settleMs(50);
            expect(store.state.accounts).toEqual([]);
            await backend.stop();
        }
    });

    it('is nothing where nothing came back, or the host has no such way', async () => {
        const o = new OAuthSignIn({ accountOauthBegin: vi.fn(), accountOauthFinish: vi.fn() }, popupHost(fakeWindow().win, 10));
        expect(await o.resume()).toBe(false);
        expect(o.stage).toBe('idle');
        const none = new OAuthSignIn({ accountOauthBegin: vi.fn(), accountOauthFinish: vi.fn() }, null);
        expect(await none.resume()).toBe(false);
    });

    it('a fresh start is no longer the resumed one, and a cancel while finishing is heard no more', async () => {
        const tab = fakeWindow({ standalone: 'media' });
        const p: RedirectPending = { acc: 'ann@web.example', state: 'st', flow: 'code', mode: 'redirect', app: '/', at: Date.now(), oauth_pending: 'tp1.x' };
        tab.local.m.set(REDIRECT_PENDING_KEY, JSON.stringify(p));
        tab.local.m.set(REDIRECT_BACK_KEY, `${CALLBACK}?code=c&state=st`);
        let answer: (v: string) => void = () => undefined;
        const finish = vi.fn(() => new Promise<string>((r) => (answer = r)));
        const begin = vi.fn(async () => ({ url: 'https://idp/a?state=s2', state: 's2', flow: 'code', redirect_uri: CALLBACK, oauth_pending: 'tp1.y' }));
        const o = new OAuthSignIn({ accountOauthBegin: begin, accountOauthFinish: finish } as never, popupHost(tab.win, 10));
        const heard: string[] = [];
        o.onSignedIn((j) => heard.push(j));
        const resumed = o.resume();
        await vi.waitFor(() => expect(o.stage).toBe('finishing'));
        o.cancel();
        answer('ann@web.example');
        expect(await resumed).toBe(true);
        expect(o.stage).toBe('idle');
        expect(heard).toEqual([]);
        // Off to the page in this window: a start that never comes back here.
        void o.start('ann@web.example');
        expect(o.resumed).toBe(false);
        await vi.waitFor(() => expect(tab.went).toHaveLength(1));
    });
});

describe('the welcome after the trip', () => {
    it('opens the card on the sign-in, which watches the account it added', async () => {
        const { backend, store } = await freshStore();
        buildConfig.auth = { ...buildConfig.auth, password: true };
        const tab = fakeWindow({ standalone: 'media' });
        tab.local.m.set(
            REDIRECT_PENDING_KEY,
            JSON.stringify({
                acc: 'ann@pond.ejabberd.example',
                state: 'st',
                flow: 'implicit',
                mode: 'redirect',
                app: '/',
                at: Date.now(),
                oauth_pending: `tp1.${btoa(JSON.stringify({ acc: 'ann@pond.ejabberd.example', flow: 'implicit', state: 'st' }))}`,
            } satisfies RedirectPending),
        );
        tab.local.m.set(REDIRECT_BACK_KEY, `${CALLBACK}?access_token=T0k&token_type=bearer&scope=sasl_auth&state=st`);
        const o = oauthSignIn(store, popupHost(tab.win, 10));
        await o.resume();
        const el = document.createElement('aim-welcome') as AimWelcome;
        el.store = store;
        el.phase = 'signin';
        const pending: string[] = [];
        el.addEventListener('sign-in-pending', (e) => pending.push((e as CustomEvent<{ acc: string }>).detail.acc));
        document.body.append(el);
        await el.updateComplete;
        const card = el.shadowRoot!.querySelector('aim-signin-card') as AimSignInCard;
        expect(card).not.toBeNull();
        await card.updateComplete;
        expect(card.stage).toBe('oauth');
        expect(pending).toEqual(['ann@pond.ejabberd.example']);
        expect(card.pendingAccount).toBe('ann@pond.ejabberd.example');
        await backend.stop();
    });

    it('shows why a trip back could not finish, with the password beside it', async () => {
        const { backend, store } = await freshStore();
        buildConfig.auth = { ...buildConfig.auth, password: true };
        const tab = fakeWindow({ standalone: 'media' });
        tab.local.m.set(REDIRECT_BACK_KEY, `${CALLBACK}?access_token=T&state=st`);
        const o = oauthSignIn(store, popupHost(tab.win, 10));
        await o.resume();
        const el = document.createElement('aim-welcome') as AimWelcome;
        el.store = store;
        el.phase = 'signin';
        document.body.append(el);
        await el.updateComplete;
        const card = el.shadowRoot!.querySelector('aim-signin-card') as AimSignInCard;
        await card.updateComplete;
        expect(card.shadowRoot!.querySelector('.banner')?.textContent).toContain('could not be finished here');
        expect(card.shadowRoot!.querySelector('.to-password')).not.toBeNull();
        // Back to the welcome, and it stays there.
        el.back();
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('aim-signin-card')).toBeNull();
        await backend.stop();
    });
});

describe('the callback page’s script without an opener', () => {
    const script = readFileSync(resolve(__dirname, '../public/oauth/callback.js'), 'utf8');

    function run(pending: Partial<RedirectPending> | null, href = `${CALLBACK}?access_token=T&state=st`, where: 'session' | 'local' = 'local') {
        const session = memoryStorage();
        const local = memoryStorage();
        if (pending) (where === 'session' ? session : local).m.set(REDIRECT_PENDING_KEY, JSON.stringify({ at: Date.now(), ...pending }));
        const replaced: string[] = [];
        const closed: boolean[] = [];
        const text = { textContent: '' };
        const win = {
            opener: null,
            location: { href, origin: ORIGIN, replace: (u: string) => void replaced.push(u) },
            close: () => closed.push(true),
            sessionStorage: session,
            localStorage: local,
        };
        runInNewContext(script, {
            window: win,
            document: { readyState: 'complete', getElementById: () => text, addEventListener: () => undefined },
            JSON,
            Date,
        });
        return { replaced, closed, text, session, local };
    }

    it('in the window that went to the page itself, leaves the URL in storage and goes back to the app', () => {
        const r = run({ state: 'st', mode: 'redirect', app: '/' });
        expect(r.replaced).toEqual(['/']);
        expect(r.local.m.get(REDIRECT_BACK_KEY)).toBe(`${CALLBACK}?access_token=T&state=st`);
        expect(r.session.m.get(REDIRECT_BACK_KEY)).toBe(`${CALLBACK}?access_token=T&state=st`);
        // Kept in sessionStorage alone (no localStorage there) does too.
        expect(run({ state: 'st', mode: 'redirect', app: '/app/' }, undefined, 'session').replaced).toEqual(['/app/']);
        // Never to another origin.
        expect(run({ state: 'st', mode: 'redirect', app: '//evil.example/' }).replaced).toEqual(['/']);
        expect(run({ state: 'st', mode: 'redirect', app: '/\\evil.example/' }).replaced).toEqual(['/']);
        expect(run({ state: 'st', mode: 'redirect', app: 'https://evil.example/' }).replaced).toEqual(['/']);
    });

    it('in a popup that lost its opener, leaves the URL for the tab and closes', () => {
        const r = run({ state: 'st', mode: 'popup', app: '/' }, `${CALLBACK}?code=c&state=st`);
        expect(r.replaced).toEqual([]);
        expect(r.closed).toEqual([true]);
        expect(r.local.m.get(REDIRECT_BACK_KEY)).toBe(`${CALLBACK}?code=c&state=st`);
        expect(r.text.textContent).toContain('close this window');
    });

    it('with nothing of ours, or another state, or a stale one, leaves nothing and says so', () => {
        for (const r of [
            run(null),
            run({ state: 'other', mode: 'redirect' }),
            run({ state: 'st', mode: 'redirect', at: Date.now() - REDIRECT_TTL_MS - 1 }),
            run({ state: 'st', mode: 'redirect' }, `${CALLBACK}?access_token=T`),
        ]) {
            expect(r.replaced).toEqual([]);
            expect(r.local.m.has(REDIRECT_BACK_KEY)).toBe(false);
            expect(r.text.textContent).toContain('lost the app');
        }
    });
});
