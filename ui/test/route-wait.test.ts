// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { Backend, RouteWaits } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { deviceLoginUri } from '../src/protocol/xmpp-uri.js';
import { accountsState } from '../src/state/accounts.js';
import { backupControl } from '../src/state/backup.js';
import { ROUTE_HOLD, routeHold } from '../src/state/route-hold.js';
import { gateHttp, httpGet, routeHttpThroughBackend } from '../src/protocol/http.js';
import { Store } from '../src/state/store.js';
import type { AimOverlays } from '../src/views/overlays.js';
import '../src/views/overlays.js';
import '../src/views/route-sheet.js';

const ME = 'ann@another.im', BOB = 'bob@another.im';
const link = (way?: string, jid = ME) => deviceLoginUri({ jid, token: 'dG9rZW4=', ua: 'ua1', mech: 'HT-SHA-256-NONE', ...(way ? { way } : {}) });
const wait = (ms = 30) => new Promise((r) => setTimeout(r, ms));
async function opened(accounts: string[] = []) {
    const transport = new MockTransport({ autoScript: false, accounts });
    const backend = new Backend(transport, { timeoutMs: 2000 });
    await backend.start();
    const store = new Store(backend);
    await store.begin();
    const sent: Array<[string, any]> = [];
    const send = transport.send.bind(transport);
    transport.send = (f: any) => { if (f[0] === 'account' || f[0] === 'http') sent.push([`${f[0]}.${f[1]}`, f[2] ?? {}]); send(f); };
    const enables = () => sent.filter(([m]) => m === 'account.enable').map(([, a]) => a.acc);
    const mount = () => { const o = document.createElement('aim-overlays') as AimOverlays; o.store = store; document.body.replaceChildren(o); return o; };
    let ov = mount();
    return { transport, backend, store, sent, enables, remount: () => (ov = mount()), root: () => ov.shadowRoot!.querySelector('aim-route-sheet')?.shadowRoot ?? null };
}
async function backup(accounts: string[], o: { old?: boolean; tor?: boolean; disabled?: string; hold?: object } = {}) {
    const { store, backend } = await opened(accounts);
    for (const a of accounts) store.api.accountEnable(a);
    if (o.disabled) store.api.accountDisable(o.disabled);
    if (o.tor) await store.api.accountSetRoute(accounts[0]!, { proxy: '', tor: true, i2p: false });
    const path = await backend.files!.scratch('b.aimbak');
    await store.api.storageExport(path, 'pw', 'sealed', true);
    let text = new TextDecoder().decode(await backend.files!.take(path));
    if (o.old) { const d = JSON.parse(text); for (const a of accounts) d.ways[a] = { proxy: '', tor: false, i2p: false, pin: false, enabled: a !== o.disabled }; text = JSON.stringify(d); }
    await backend.stop();
    return new File([text], 'b.aimbak');
}
beforeEach(() => { (globalThis as any).__TAURI_INTERNALS__ = {}; });
afterEach(() => { delete (globalThis as any).__TAURI_INTERNALS__; localStorage.clear(); document.body.replaceChildren(); });

/*
 * The one rule of state/route-hold.ts, by the second reader's cases
 * (2026-12-25): an account that waits for its route makes no request and is
 * enabled by the person's answer alone; what cannot be read counts as waiting.
 */
describe('an account that waits for its route', () => {
    it('A1 second window: Enable asks (route-hold never loaded there)', async () => {
        const file = await backup([ME], { old: true });
        const o = await opened();
        await backupControl(o.store).restore(file, 'pw'); await wait();
        const beside = new Store(o.backend); await beside.begin(); // boot: no install() for a window beside
        accountsState(beside).enable(ME); await wait();
        expect(o.enables()).toEqual([]);
    });
    it('A2 the setting could not be read: Enable does not connect', async () => {
        const file = await backup([ME], { old: true });
        const o = await opened();
        await backupControl(o.store).restore(file, 'pw'); await wait();
        const next = new Store(o.backend); await next.begin();
        vi.spyOn(next.api.wire.setting, 'get').mockRejectedValueOnce(new Error('timeout'));
        routeHold(next).install(); await wait();
        accountsState(next).enable(ME); await wait();
        expect(o.enables()).toEqual([]);
    });
    it('A3 locked with the question open, unlocked: Connect works', async () => {
        const file = await backup([ME], { old: true });
        const o = await opened();
        await backupControl(o.store).restore(file, 'pw');
        await vi.waitFor(() => expect(o.root()?.querySelector('.go')).toBeTruthy());
        document.body.replaceChildren(); await wait();   // the gate takes the overlays away
        o.remount();
        await vi.waitFor(() => expect(o.root()?.querySelector('.go')).toBeTruthy());
        o.root()!.querySelector<HTMLButtonElement>('.go')!.click(); await wait(60);
        expect(o.enables()).toEqual([ME]);
    });
    it('A3b the same for a link', async () => {
        const o = await opened();
        const p = o.store.signInFromUri(link('tor'));
        await vi.waitFor(() => expect(o.root()?.querySelector('.go')).toBeTruthy());
        document.body.replaceChildren(); await wait();
        o.remount();
        await vi.waitFor(() => expect(o.root()?.querySelector('.go')).toBeTruthy());
        o.root()!.querySelector<HTMLButtonElement>('.go')!.click();
        expect(await p).toBe(ME);
    });
    it('A4 one account row that does not read: not connected unasked', async () => {
        const file = await backup([ME, BOB], { tor: true });
        const o = await opened();
        const get = o.store.api.accountGet.bind(o.store.api);
        vi.spyOn(o.store.api, 'accountGet').mockImplementation((a: string) => a === BOB ? Promise.reject(new Error('x')) : get(a));
        await backupControl(o.store).restore(file, 'pw'); await wait();
        expect(o.enables()).toEqual([ME]);
    });
    it('A5 cut off: an account the backup had disabled is not connected unasked', async () => {
        const file = await backup([ME, BOB], { tor: true, disabled: BOB });
        const o = await opened();
        vi.spyOn(routeHold(o.store), 'restored').mockReturnValue(new Promise(() => undefined));
        void backupControl(o.store).restore(file, 'pw'); await wait(80);
        const next = new Store(o.backend); await next.begin();
        routeHold(next).install(); await wait(80);
        // Which had been on is not known: both are asked about, the one with a route too.
        expect(o.enables()).toEqual([]);
        expect(next.ui.state.sheets[0]?.props.items).toHaveLength(2);
    });
    it('A6 password sign-in of an account that waits: asks or uses no direct way', async () => {
        const file = await backup([ME], { old: true });
        const o = await opened();
        await backupControl(o.store).restore(file, 'pw'); await wait();
        o.store.signIn(ME, 'pw'); await wait();
        expect(o.enables()).toEqual([]);
    });
    it('A7 a code without a way for an account that waits', async () => {
        const file = await backup([ME], { old: true });
        const o = await opened();
        await backupControl(o.store).restore(file, 'pw'); await wait();
        void o.store.signInFromUri(link()); await wait();
        expect(o.enables()).toEqual([]);
    });
    it('A8 a hold the backup itself carries is kept', async () => {
        const file = await backup([ME, BOB], { tor: true, disabled: BOB });
        const o = await opened();
        // the setting as the import brings it
        const imp = o.store.api.storageImport.bind(o.store.api);
        vi.spyOn(o.store.api, 'storageImport').mockImplementation(async (...a: any) => { const r = await (imp as any)(...a); o.store.api.wire.setting.set({ key: ROUTE_HOLD, value: JSON.stringify({ [BOB]: { why: 'backup', way: '' } }) }); return r; });
        await backupControl(o.store).restore(file, 'pw'); await wait();
        expect(routeHold(o.store).held(BOB)).toBe(true);
    });
    it('A9 a picture of a waiting account is not fetched by itself', async () => {
        const file = await backup([ME], { old: true });
        const o = await opened();
        await backupControl(o.store).restore(file, 'pw'); await wait();
        o.store.selectAccount(ME); await wait();
        routeHttpThroughBackend({ api: o.store.api, files: o.backend.files! } as any);
        o.sent.length = 0;
        o.store.fetchPreview({ is_outgoing: true, from_jid: ME, jid: BOB } as any, { url: 'https://upload.another.im/a/b.png', mime: 'image/png', size: 100 } as any); await wait(100);
        routeHttpThroughBackend(null);
        expect(accountsState(o.store).enabled(ME)).toBe(false);
        expect(routeHold(o.store).held(ME)).toBe(true);
        expect(o.sent.filter(([m]) => m.startsWith('http'))).toEqual([]);
    });
    it('A10 the import reply lost (request failed) after the store was replaced: still told', async () => {
        const file = await backup([ME], { old: true });
        const o = await opened();
        const imp = o.store.api.storageImport.bind(o.store.api);
        vi.spyOn(o.store.api, 'storageImport').mockImplementation(async (...a: any) => { await (imp as any)(...a); throw new Error('no answer'); });
        await backupControl(o.store).restore(file, 'pw'); await wait();
        const next = new Store(o.backend); await next.begin();
        routeHold(next).install(); await wait(80);
        expect(next.ui.state.sheets.map((s) => s.kind)).toEqual(['account-route']);
    });
    it('A11 import slower than the request limit: Enable after it asks', async () => {
        const file = await backup([ME], { old: true });
        const o = await opened();
        vi.spyOn(o.store.api, 'storageImport').mockImplementation((path: string, passphrase: string) => new Promise((_, no) => {
            o.backend.request('storage', 'import', { path, passphrase, enable: 0 }).then(() => undefined, () => undefined);
            setTimeout(() => no(new Error('storage.import: no reply in 30000ms')), 40);
        }));
        await backupControl(o.store).restore(file, 'pw'); await wait(50);
        accountsState(o.store).enable(ME); await wait();
        expect(o.enables()).toEqual([]);
    });

    it('nothing that goes out without a session leaves the page for it, whoever asks, in any window', async () => {
        // Every name is libtacky's: one it has not would guard nothing.
        const api = readFileSync('src/protocol/generated/api.ts', 'utf8');
        for (const name of Backend.OUTWARD) {
            const [m, n] = name.split('.');
            expect(api, name).toMatch(new RegExp(`(request<T>|notify)\\('${m}', '${n}', args\\)`));
        }
        const file = await backup([ME], { old: true });
        const o = await opened();
        await backupControl(o.store).restore(file, 'pw'); await wait();
        const beside = new Store(o.backend); await beside.begin();
        routeHold(beside); // as boot has it in every window
        const out: string[] = [];
        const send = o.transport.send.bind(o.transport);
        o.transport.send = (f: any) => { out.push(`${f[0]}.${f[1]}`); send(f); };
        for (const name of Backend.OUTWARD) {
            const [m, n] = name.split('.') as [string, string];
            await expect(o.backend.request(m, n, { acc: ME, url: 'https://upload.another.im/x' }), name).rejects.toBeInstanceOf(RouteWaits);
            o.backend.notify(m, n, { acc: ME });
        }
        await wait();
        expect(out.filter((x) => Backend.OUTWARD.has(x))).toEqual([]);
        // Answered: they go again.
        routeHold(beside).answered(ME); await wait();
        expect(o.enables()).toEqual([ME]);
        void o.backend.request('http', 'download', { acc: ME, url: 'https://upload.another.im/x', path: 'p' }).catch(() => undefined); await wait();
        expect(out).toContain('http.download');
    });

    it('a forward, a sticker and a failed message sent again stay, and the person is told why', async () => {
        const file = await backup([ME], { old: true });
        const o = await opened();
        await backupControl(o.store).restore(file, 'pw'); await wait();
        const out: string[] = [];
        const send = o.transport.send.bind(o.transport);
        o.transport.send = (f: any) => { out.push(`${f[0]}.${f[1]}`); send(f); };
        const toast = vi.spyOn(o.store.ui, 'toast');
        o.store.forward(ME, 'bob@x.example', 'k' as never, 'eve@x.example'); await wait();
        expect(toast.mock.calls.map((c) => c[0])).toEqual(['Choose how this account connects first.']);
        await expect(o.store.api.wire.stickers.send({ acc: ME, jid: 'bob@x.example', pack_id: 'p', sticker_id: 's' })).rejects.toBeInstanceOf(RouteWaits);
        for (const n of ['resend', 'retry', 'retry_upload']) o.backend.notify('message', n, { acc: ME, chat: 'bob@x.example', id: '1' });
        await wait();
        expect(out.filter((x) => /forward|stickers\.|resend|retry/.test(x))).toEqual([]);
    });

    it('a browser tab’s own transfers wait too, and a tap on a picture is told why', async () => {
        const got: string[] = [];
        const w = vi.spyOn(XMLHttpRequest.prototype, 'open').mockImplementation(((_m: string, u: string) => { got.push(u); }) as never);
        gateHttp((acc) => acc === ME);
        await expect(httpGet('https://upload.another.im/a.png', { acc: ME })).rejects.toThrow('Choose how this account connects first.');
        expect(got).toEqual([]);
        gateHttp(null);
        w.mockRestore();
    });

    it('an answer in another window is this window’s too', async () => {
        const file = await backup([ME], { old: true });
        const o = await opened();
        await backupControl(o.store).restore(file, 'pw'); await wait();
        const beside = new Store(o.backend); await beside.begin();
        await routeHold(beside).load();
        expect([routeHold(o.store).held(ME), routeHold(beside).held(ME)]).toEqual([true, true]);
        routeHold(beside).answered(ME); await wait();
        expect([routeHold(o.store).held(ME), routeHold(beside).held(ME)]).toEqual([false, false]);
        // To and fro: the same words again are news where the state between was another's.
        for (const [one, other] of [[o.store, beside], [beside, o.store], [o.store, beside]] as const) {
            await routeHold(one).hold(ME, 'link', 'tor'); await wait();
            expect(routeHold(other).held(ME)).toBe(true);
            routeHold(other).release(ME); await wait();
            expect([routeHold(one).held(ME), await routeHold(one).waits(ME)]).toEqual([false, false]);
        }
    });

    it('no other place of the page enables or connects an account past it', () => {
        const src = readdirSync('src', { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.ts') && !/generated|mock/.test(f));
        const callers = src.filter((f) => /\baccountEnable\(|\baccount\.enable\(/.test(readFileSync(`src/${f}`, 'utf8')));
        expect(callers.sort()).toEqual(['protocol/api.ts', 'state/route-hold.ts']);
    });

    it('a window that only read the wait hears of its end', async () => {
        const file = await backup([ME], { old: true });
        const o = await opened();
        await backupControl(o.store).restore(file, 'pw'); await wait();
        const beside = new Store(o.backend); await beside.begin();
        expect(await routeHold(beside).waits(ME)).toBe(true);
        routeHold(o.store).answered(ME); await wait();
        expect(await routeHold(beside).waits(ME)).toBe(false);
    });
});
