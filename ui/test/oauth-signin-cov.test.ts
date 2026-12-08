import { describe, expect, it, vi } from 'vitest';
import { OAuthSignIn, POPUP_CALLBACK_PATH, popupHost, type PopupWindow } from '../src/state/oauth-signin.js';
import type { OAuthHost } from '../src/state/oauth-signin.js';
import type { TackyApi } from '../src/protocol/api.js';

/*
 * The OAuth sign-in where there is no way back from the browser, while the
 * page is out (busy, opened again), and the popup host's edges: a message
 * that is no URL, a popup that throws when closed, focusing it again.
 */

const ORIGIN = 'https://web.example';

function api() {
    const begin = vi.fn(async () => ({ url: 'https://idp.example/authorize?state=s1', state: 's1' }));
    const wire = {
        accountOauthBegin: begin,
        accountOauthFinish: async () => 'ann@web.example',
    } as unknown as Pick<TackyApi, 'accountOauthBegin' | 'accountOauthFinish'>;
    return Object.assign(wire, { begin });
}

function host(over: Partial<OAuthHost> = {}) {
    let back: (url: string | null) => void = () => undefined;
    const shown: string[] = [];
    const h: OAuthHost = {
        prepare: async () => 'http://127.0.0.1:9/callback',
        expect: async () => undefined,
        open: () => new Promise((r) => (back = r)),
        show: async (url: string) => void shown.push(url),
        cancel: () => undefined,
        post: async () => ({ status: 200, text: '' }),
        ...over,
    } as OAuthHost;
    return { h, shown, comeBack: (u: string | null) => back(u) };
}

async function until(cond: () => boolean) {
    for (let i = 0; i < 50 && !cond(); i++) await new Promise((r) => setTimeout(r, 0));
    expect(cond()).toBe(true);
}

describe('the OAuth sign-in', () => {
    it('says unsupported where there is no way back from the browser, and asks nothing', async () => {
        const a = api();
        const s = new OAuthSignIn(a, null);
        expect(s.available).toBe(false);
        await s.start('ann@web.example');
        expect(s.stage).toBe('unsupported');
        expect(s.busy).toBe(false);
        expect(a.begin).not.toHaveBeenCalled();
    });

    it('is busy while the page is out, opens it again on asking, and not once it is over', async () => {
        const f = host();
        const s = new OAuthSignIn(api(), f.h);
        expect(s.available).toBe(true);
        s.reopen();
        expect(f.shown).toEqual([]);
        const p = s.start('ann@web.example');
        expect(s.busy).toBe(true);
        await until(() => s.stage === 'browser');
        expect(s.busy).toBe(true);
        s.reopen();
        expect(f.shown).toEqual(['https://idp.example/authorize?state=s1']);
        f.comeBack('http://127.0.0.1:9/callback?code=c&state=s1');
        await p;
        expect(s.stage).toBe('done');
        expect(s.busy).toBe(false);
        s.reopen();
        expect(f.shown).toHaveLength(1);
    });

    it('begins by the route given, only what differs from direct, and a retry goes the same way', async () => {
        const a = api();
        const f = host({ open: async () => null });
        const s = new OAuthSignIn(a, f.h);
        const calls = () => a.begin.mock.calls as unknown as [Record<string, unknown>][];
        await s.start('ann@web.example');
        expect(calls()[0]![0]).not.toHaveProperty('proxy');
        expect(calls()[0]![0]).not.toHaveProperty('tor');
        expect(calls()[0]![0]).not.toHaveProperty('i2p');
        await s.start('ann@web.example', { proxy: 'socks5://127.0.0.1:4447', tor: false, i2p: true });
        expect(calls()[1]![0]).toMatchObject({ acc: 'ann@web.example', proxy: 'socks5://127.0.0.1:4447', i2p: true });
        expect(calls()[1]![0]).not.toHaveProperty('tor');
        // Try again (the card's retry names no route).
        await s.start('ann@web.example');
        expect(calls()[2]![0]).toMatchObject({ proxy: 'socks5://127.0.0.1:4447', i2p: true });
    });

    it('swallows a page that could not be shown again', async () => {
        const f = host({ show: () => Promise.reject(new Error('no browser')) });
        const s = new OAuthSignIn(api(), f.h);
        void s.start('ann@web.example');
        await until(() => s.stage === 'browser');
        s.reopen();
        await new Promise((r) => setTimeout(r, 0));
        expect(s.stage).toBe('browser');
        expect(s.error).toBe('');
    });
});

describe('the popup host', () => {
    function tab(popup: unknown) {
        const target = new EventTarget();
        const win: PopupWindow = {
            location: { origin: ORIGIN },
            open: () => popup as Window,
            addEventListener: target.addEventListener.bind(target) as PopupWindow['addEventListener'],
            removeEventListener: target.removeEventListener.bind(target) as PopupWindow['removeEventListener'],
        };
        const post = (data: unknown) => target.dispatchEvent(Object.assign(new Event('message'), { data, origin: ORIGIN, source: popup }));
        return { win, post };
    }

    it('takes no message that is not a URL, and finishes on the right one though the popup throws when closed', async () => {
        const focus = vi.fn();
        const popup = {
            closed: false,
            location: { replace: () => undefined },
            close: () => {
                throw new Error('cross-origin');
            },
            focus,
        };
        const { win, post } = tab(popup);
        const h = popupHost(win, 10_000);
        expect(await h.prepare('', '')).toBe(`${ORIGIN}${POPUP_CALLBACK_PATH}`);
        await h.expect!('st');
        let back: string | null | undefined;
        void h.open('https://idp.example/authorize').then((b) => (back = b));
        await h.show!('https://idp.example/authorize');
        expect(focus).toHaveBeenCalledOnce();
        post('not a url at all');
        post(42);
        await new Promise((r) => setTimeout(r, 0));
        expect(back).toBeUndefined();
        post(`${ORIGIN}${POPUP_CALLBACK_PATH}?code=c&state=st`);
        await new Promise((r) => setTimeout(r, 0));
        expect(back).toBe(`${ORIGIN}${POPUP_CALLBACK_PATH}?code=c&state=st`);
        // Closed and gone: show has nothing to focus.
        await h.show!('x');
        expect(focus).toHaveBeenCalledOnce();
    });
});
