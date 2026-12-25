// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import type { Args } from '../src/protocol/frames.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { mockCebFile } from '../src/protocol/mock/conversations.js';
import { deviceLoginFromUri, deviceLoginUri } from '../src/protocol/xmpp-uri.js';
import { accountsState } from '../src/state/accounts.js';
import { backupControl } from '../src/state/backup.js';
import { conversationsImport } from '../src/state/conversations-import.js';
import { ROUTE_HOLD, lacksPassword, routeHold, startFor } from '../src/state/route-hold.js';
import { routeProblem } from '../src/state/route.js';
import { Store } from '../src/state/store.js';
import type { AimRouteChooser } from '../src/views/route-chooser.js';
import type { AimOverlays } from '../src/views/overlays.js';
import type { AimSignInCard } from '../src/views/signin-card.js';
import '../src/views/overlays.js';
import '../src/views/route-sheet.js';
import '../src/views/signin-card.js';

/*
 * An account that goes through Tor, I2P or a proxy elsewhere connects on
 * this device only once the person has said how: by a code, by a restored
 * backup, by an import. "Connects" is `account enable`, the one word libtacky
 * dials at, so the tests read what was sent and in which order.
 */

const ME = 'ann@another.im';
const TOR = { proxy: '', tor: true, i2p: false };
const link = (way?: string, jid = ME) => deviceLoginUri({ jid, token: 'dG9rZW4=', ua: 'ua1', mech: 'HT-SHA-256-NONE', ...(way ? { way } : {}) });
const wait = (ms = 20) => new Promise((r) => setTimeout(r, ms));

async function opened(accounts: string[] = [], transport = new MockTransport({ autoScript: false, accounts })) {
    const backend = new Backend(transport, { timeoutMs: 2000 });
    await backend.start();
    const store = new Store(backend);
    await store.begin();
    const sent: Array<[string, Args]> = [];
    const send = transport.send.bind(transport);
    transport.send = (f) => {
        if (f[0] === 'account' || (f[0] === 'storage' && f[1] === 'import')) sent.push([String(f[1]), (f[2] ?? {}) as Args]);
        send(f);
    };
    /** What was sent that changes or connects an account, in order. */
    const acts = () => sent.filter(([m]) => ['add_from_uri', 'set', 'enable', 'remove', 'import', 'import_conversations_backup'].includes(m)).map(([m]) => m);
    const overlays = document.createElement('aim-overlays') as AimOverlays;
    overlays.store = store;
    document.body.replaceChildren(overlays);
    const sheet = () => overlays.shadowRoot!.querySelector('aim-route-sheet')?.shadowRoot ?? null;
    const shown = async () => {
        await vi.waitFor(() => expect(sheet()?.querySelector('.why')).toBeTruthy(), { timeout: 2000 });
        await wait(5);
        return sheet()!;
    };
    const go = () => sheet()!.querySelector<HTMLButtonElement>('button.go')!;
    const chooser = (n = 0) => sheet()!.querySelectorAll<AimRouteChooser>('aim-route-chooser')[n]!;
    const pick = async (kind: string, n = 0) => {
        const select = chooser(n).querySelector('select')!;
        select.value = kind;
        select.dispatchEvent(new Event('change'));
        await wait(5);
    };
    const type = async (text: string, n = 0) => {
        const input = chooser(n).querySelector('input')!;
        input.value = text;
        input.dispatchEvent(new Event('input'));
        await wait(5);
    };
    return { transport, backend, store, sent, acts, sheet, shown, go, chooser, pick, type };
}

beforeEach(() => {
    (globalThis as Record<string, unknown>).__TAURI_INTERNALS__ = {};
});
afterEach(() => {
    delete (globalThis as Record<string, unknown>).__TAURI_INTERNALS__;
    document.body.replaceChildren();
});

describe('the way in a device link', () => {
    it('is read and written, and absent from an older app’s', () => {
        expect(deviceLoginFromUri(link('tor'))?.way).toBe('tor');
        expect(deviceLoginFromUri(link())).not.toHaveProperty('way');
        expect(startFor('i2p')).toBe('i2p');
        expect(startFor('mixnet')).toBe('choose');
    });

    it('names the kind on the showing side', async () => {
        const { store, backend } = await opened([ME]);
        await store.api.accountSetRoute(ME, { proxy: 'socks5://me:secret@10.0.0.1:1080', tor: false, i2p: false });
        const shown = await store.api.accountLinkDevice(ME);
        expect(shown.way).toBe('proxy');
        expect(shown.uri).toContain(';way=proxy');
        expect(shown.uri).not.toContain('secret');
        await backend.stop();
    });

    it('from an older app or a direct account signs in as before, asking nothing', async () => {
        const o = await opened();
        expect(await o.store.signInFromUri(link())).toBe(ME);
        expect(o.acts()).toEqual(['add_from_uri', 'enable']);
        expect(o.store.ui.state.sheets).toEqual([]);
        await o.backend.stop();
    });

    it('tor: nothing is added before Connect, then the route goes in ahead of the enable', async () => {
        const o = await opened();
        const signing = o.store.signInFromUri(link('tor'));
        const root = await o.shown();
        expect(root.querySelector('.why')!.textContent).toBe(`On the other device ${ME} goes through Tor.`);
        expect(o.chooser().route).toBe('tor');
        expect(o.go().textContent).toBe('Connect');
        expect(o.go().disabled).toBe(false);
        expect(o.acts()).toEqual([]);
        o.go().click();
        expect(await signing).toBe(ME);
        expect(o.acts()).toEqual(['add_from_uri', 'set', 'enable']);
        expect(o.sent.find(([m]) => m === 'set')![1]).toEqual({ acc: ME, ...TOR });
        expect(o.store.ui.state.sheets).toEqual([]);
        expect(routeHold(o.store).held(ME)).toBe(false);
        await o.backend.stop();
    });

    it('proxy: Connect waits for the address, refuses one that is none, and never goes directly for want of it', async () => {
        const o = await opened();
        const signing = o.store.signInFromUri(link('proxy'));
        await o.shown();
        expect(o.chooser().route).toBe('proxy');
        expect(o.go().disabled).toBe(true);
        await o.type('10.0.0.1');
        o.go().click();
        await wait();
        expect(o.sheet()!.querySelector('.route-problem')!.textContent).toBe('Write the address as socks5://host:port.');
        expect(o.acts()).toEqual([]);
        await o.type('socks5://10.0.0.1:1080');
        o.go().click();
        await signing;
        expect(o.sent.find(([m]) => m === 'set')![1]).toMatchObject({ proxy: 'socks5://10.0.0.1:1080' });
        await o.backend.stop();
    });

    it('a word not known here is not directly: nothing is picked, and directly is a choice made and named', async () => {
        const o = await opened();
        const signing = o.store.signInFromUri(link('mixnet'));
        const root = await o.shown();
        expect(root.querySelector('.why')!.textContent).toBe(`On the other device ${ME} does not connect directly.`);
        expect(o.chooser().route).toBe('choose');
        expect(o.go().disabled).toBe(true);
        await o.pick('direct');
        expect(o.go().textContent).toBe('Connect directly');
        o.go().click();
        await signing;
        expect(o.acts()).toEqual(['add_from_uri', 'enable']);
        await o.backend.stop();
    });

    it('Cancel, or the dialog gone, adds nothing', async () => {
        const o = await opened();
        let signing = o.store.signInFromUri(link('tor'));
        (await o.shown()).querySelector<HTMLButtonElement>('button.later')!.click();
        expect(await signing).toBe('');
        signing = o.store.signInFromUri(link('tor'));
        await o.shown();
        o.store.ui.close();
        expect(await signing).toBe('');
        expect(o.acts()).toEqual([]);
        await o.backend.stop();
    });

    it('a route libtacky refuses leaves no account behind', async () => {
        const o = await opened();
        vi.spyOn(o.store.api, 'accountSetRoute').mockRejectedValue(new Error('Invalid proxy: no port'));
        await expect(o.store.signInFromUri(link('tor'), TOR)).rejects.toThrow('Invalid proxy');
        expect(o.acts()).toEqual(['add_from_uri', 'remove']);
        await o.backend.stop();
    });

    it('an account here and enabled gets its route before the link; one with a route here is not asked', async () => {
        const o = await opened([ME]);
        let signing = o.store.signInFromUri(link('tor'));
        await o.shown();
        o.go().click();
        await signing;
        expect(o.acts()).toEqual(['set', 'add_from_uri', 'enable']);
        o.sent.length = 0;
        signing = o.store.signInFromUri(link('tor'));
        await signing;
        expect(o.acts()).toEqual(['add_from_uri', 'enable']);
        await o.backend.stop();
    });

    it('a browser tab has no route: it says it connects directly, and does so only on that word', async () => {
        delete (globalThis as Record<string, unknown>).__TAURI_INTERNALS__;
        const o = await opened();
        const signing = o.store.signInFromUri(link('tor'));
        const root = await o.shown();
        expect(root.querySelector('.why')!.textContent!.replace(/\s+/g, ' ')).toBe(`On the other device ${ME} goes through Tor. This browser connects directly.`);
        expect(root.querySelector('aim-route-chooser')).toBeNull();
        expect(o.go().textContent).toBe('Connect directly');
        expect(o.acts()).toEqual([]);
        o.go().click();
        await signing;
        expect(o.acts()).toEqual(['add_from_uri', 'enable']);
        await o.backend.stop();
    });

    it('a route chosen on the code’s screen goes with the code, an older app’s too', async () => {
        const o = await opened();
        const el = document.createElement('aim-signin-card') as AimSignInCard;
        el.store = o.store;
        el.stage = 'qr';
        document.body.append(el);
        await el.updateComplete;
        const root = el.shadowRoot!;
        expect(root.querySelector('aim-route-chooser')).toBeNull();
        root.querySelector<HTMLButtonElement>('.qr-route')!.click();
        await el.updateComplete;
        const c = root.querySelector<AimRouteChooser>('aim-route-chooser')!;
        const select = c.querySelector('select')!;
        select.value = 'tor';
        select.dispatchEvent(new Event('change'));
        const got: unknown[] = [];
        el.addEventListener('qr-login', (e) => got.push((e as CustomEvent).detail));
        const qr = root.querySelector('aim-signin-qr')!;
        qr.dispatchEvent(new CustomEvent('qr-login', { detail: { jid: ME, uri: link() }, bubbles: true, composed: true }));
        expect(got).toEqual([{ jid: ME, uri: link(), route: TOR }]);
        await o.store.signInFromUri(link(), TOR);
        expect(o.acts()).toEqual(['add_from_uri', 'set', 'enable']);
        await o.backend.stop();
    });
});

describe('a restored backup', () => {
    /** The mock's backup of these accounts; `old`: written before libtacky 1.5, with no word of routes. */
    async function backup(accounts: string[], o: { old?: boolean; route?: Partial<typeof TOR>; passwords?: boolean; disabled?: string } = {}): Promise<File> {
        const { store, backend } = await opened(accounts);
        for (const acc of accounts) store.api.accountEnable(acc);
        if (o.disabled) store.api.accountDisable(o.disabled);
        if (o.route) await store.api.accountSetRoute(accounts[0]!, { proxy: '', tor: false, i2p: false, ...o.route });
        const path = await backend.files!.scratch('b.aimbak');
        await store.api.storageExport(path, 'pw', 'sealed', o.passwords ?? true);
        let text = new TextDecoder().decode(await backend.files!.take(path));
        if (o.old) {
            const doc = JSON.parse(text) as { ways: Record<string, object> };
            for (const acc of accounts) doc.ways[acc] = { proxy: '', tor: false, i2p: false, pin: false, enabled: acc !== o.disabled };
            text = JSON.stringify(doc);
        }
        await backend.stop();
        return new File([text], 'b.aimbak');
    }

    it('comes back disabled, and one that says how it connected connects that way at once', async () => {
        const file = await backup([ME], { route: { tor: true } });
        const o = await opened();
        await backupControl(o.store).restore(file, 'pw');
        await wait();
        expect(o.sent.find(([m]) => m === 'import')![1]).toMatchObject({ enable: 0 });
        expect(o.acts()).toEqual(['import', 'enable']);
        expect(await o.store.api.accountGet(ME)).toMatchObject({ tor: true });
        expect(o.store.ui.state.sheets).toEqual([]);
        await o.backend.stop();
    });

    it('an older one: nothing connects before the one question, each account with its own settings', async () => {
        const file = await backup([ME, 'bob@another.im'], { old: true });
        const o = await opened();
        await backupControl(o.store).restore(file, 'pw');
        const root = await o.shown();
        expect(o.acts()).toEqual(['import']);
        expect(root.querySelector('.why')!.textContent).toBe('The backup does not say whether an account goes through Tor or a proxy.');
        expect([...root.querySelectorAll('.account b')].map((b) => b.textContent)).toEqual([ME, 'bob@another.im']);
        expect(o.go().textContent).toBe('Connect');
        expect(o.go().disabled).toBe(false);
        await o.pick('tor', 1);
        o.go().click();
        await vi.waitFor(() => expect(o.acts()).toEqual(['import', 'enable', 'set', 'enable']));
        expect(o.sent.filter(([m]) => m === 'set').map(([, a]) => a)).toEqual([{ acc: 'bob@another.im', ...TOR }]);
        expect(await o.store.api.wire.setting.get({ key: ROUTE_HOLD })).toBe('');
        expect(o.store.ui.state.sheets).toEqual([]);
        await o.backend.stop();
    });

    it('killed at the question, or put off: the next start asks again, and Enable does at once', async () => {
        const file = await backup([ME], { old: true });
        const o = await opened();
        await backupControl(o.store).restore(file, 'pw');
        await o.shown();
        // The next start: another page over the same backend.
        o.store.ui.close();
        await wait();
        const next = new Store(o.backend);
        await next.begin();
        routeHold(next).install();
        await vi.waitFor(() => expect(next.ui.state.sheets.map((s) => s.kind)).toEqual(['account-route']));
        const say = (st: Store, a: unknown) => {
            (st.ui.state.sheets[0]!.props.answer as (a: unknown) => void)(a);
            st.ui.close();
        };
        say(next, 'later');
        await wait();
        // Not asked twice in one run by itself.
        await routeHold(next).askWaiting();
        expect(next.ui.state.sheets).toEqual([]);
        accountsState(next).enable(ME);
        await vi.waitFor(() => expect(next.ui.state.sheets).toHaveLength(1));
        say(next, 'later');
        expect(o.acts()).toEqual(['import']);

        const third = new Store(o.backend);
        await third.begin();
        routeHold(third).install();
        await vi.waitFor(() => expect(third.ui.state.sheets).toHaveLength(1));
        expect(o.acts()).toEqual(['import']);
        say(third, new Map([[ME, { proxy: '', tor: false, i2p: false }]]));
        await vi.waitFor(() => expect(o.acts()).toEqual(['import', 'enable']));
        await o.backend.stop();
    });

    it('cut off before its reply was read: the next start finds the accounts off and asks about each', async () => {
        const file = await backup([ME, 'bob@another.im'], { route: { tor: true } });
        const o = await opened();
        // The page goes as the backend answers: nothing after the import runs.
        vi.spyOn(routeHold(o.store), 'restored').mockReturnValue(new Promise(() => undefined));
        void backupControl(o.store).restore(file, 'pw');
        await vi.waitFor(() => expect(o.acts()).toEqual(['import']));
        await wait(50);
        const next = new Store(o.backend);
        await next.begin();
        routeHold(next).install();
        // Which of them had been on nobody knows now: neither connects unasked, a route of its own or not.
        await vi.waitFor(() => expect(next.ui.state.sheets.map((s) => [s.props.why, (s.props.items as Array<{ acc: string }>).map((i) => i.acc)])).toEqual([['off', [ME, 'bob@another.im']]]));
        expect(o.acts()).toEqual(['import']);
        expect(localStorage.getItem('anotherim.restoring')).toBeNull();
        await o.backend.stop();
    });

    it('a restore refused leaves no mark', async () => {
        const file = await backup([ME]);
        const o = await opened();
        expect(await backupControl(o.store).restore(file, 'wrong')).toBeNull();
        expect(localStorage.getItem('anotherim.restoring')).toBeNull();
        await o.backend.stop();
    });

    it('an account the backup had disabled is asked about when it is enabled, not before', async () => {
        const file = await backup([ME, 'bob@another.im'], { old: true, disabled: 'bob@another.im' });
        const o = await opened();
        await backupControl(o.store).restore(file, 'pw');
        const root = await o.shown();
        expect([...root.querySelectorAll('.account b')].map((b) => b.textContent)).toEqual([ME]);
        o.go().click();
        await vi.waitFor(() => expect(o.acts()).toEqual(['import', 'enable']));
        await wait();
        accountsState(o.store).enable('bob@another.im');
        await o.shown();
        expect(o.acts()).toEqual(['import', 'enable']);
        await o.backend.stop();
    });

    it('without the proxy’s password asks before connecting, the address filled in', async () => {
        const file = await backup([ME], { route: { proxy: 'socks5://me:secret@10.0.0.1:1080' }, passwords: false });
        const o = await opened();
        await backupControl(o.store).restore(file, 'pw');
        const root = await o.shown();
        expect(root.querySelector('.why')!.textContent).toBe("The proxy's password is not in the backup.");
        expect(o.chooser().querySelector('input')!.value).toBe('socks5://me@10.0.0.1:1080');
        expect(o.acts()).toEqual(['import']);
        await o.backend.stop();
    });

    it('in a browser tab an account with a route waits for a word, since the tab dials past it', async () => {
        const file = await backup([ME, 'bob@another.im'], { route: { tor: true } });
        delete (globalThis as Record<string, unknown>).__TAURI_INTERNALS__;
        const o = await opened();
        await backupControl(o.store).restore(file, 'pw');
        const root = await o.shown();
        expect(root.querySelector('.why')!.textContent).toContain('goes through Tor');
        expect(o.sent.filter(([m]) => m === 'enable').map(([, a]) => a.acc)).toEqual(['bob@another.im']);
        await o.backend.stop();
    });
});

describe('an import from Conversations', () => {
    async function picked(jid: string, accounts: string[] = []) {
        const o = await opened(accounts);
        const c = conversationsImport(o.store);
        await c.pick(new File([mockCebFile(jid, 'Conversations', 2)], 'x.ceb'));
        return { ...o, c };
    }

    it('by a route makes the account disabled, sets the route, then enables', async () => {
        const o = await picked('new@example.org');
        await o.c.import('pw', undefined, TOR);
        expect(o.sent.find(([m]) => m === 'import_conversations_backup')![1].enable).toBe(false);
        expect(o.acts()).toEqual(['import_conversations_backup', 'set', 'enable']);
        expect(routeHold(o.store).held('new@example.org')).toBe(false);
        await o.backend.stop();
    });

    it('directly, or into an account that is here, goes as before', async () => {
        const o = await picked('new@example.org');
        await o.c.import('pw');
        expect(o.sent.find(([m]) => m === 'import_conversations_backup')![1].enable).toBe(true);
        await o.backend.stop();
    });

    it('a wrong password leaves nothing waiting', async () => {
        const o = await picked('new@example.org');
        expect(await o.c.import('wrong', undefined, TOR)).toBeNull();
        expect(routeHold(o.store).held('new@example.org')).toBe(false);
        await o.backend.stop();
    });
});

describe('a proxy’s address', () => {
    it('is judged as libtacky judges it', () => {
        const p = (proxy: string) => routeProblem({ proxy, tor: false, i2p: false }, 'proxy');
        for (const ok of ['socks5://h:1', 'socks5://u:p@w@10.0.0.1:1080', 'socks5://[::1]:9050']) expect(p(ok), ok).toBe('');
        for (const bad of ['', 'h:1', 'http://h:1', 'socks5://h', 'socks5://h:0', 'socks5://h:70000', 'socks5://:1080', 'socks5://h/x:1']) expect(p(bad), bad).not.toBe('');
        expect(routeProblem(TOR)).toBe('');
        expect([lacksPassword('socks5://me@h:1'), lacksPassword('socks5://me:x@h:1'), lacksPassword('socks5://h:1')]).toEqual([true, false, false]);
    });
});
