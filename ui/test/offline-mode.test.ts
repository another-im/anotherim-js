// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { ACCOUNT } from '../src/protocol/mock/fixtures.js';
import { Store, OFFLINE_CALL } from '../src/state/store.js';
import { accountsState } from '../src/state/accounts.js';
import { offlineMode, isOffline, toggleOffline } from '../src/state/offline.js';
import { connectivity } from '../src/state/connectivity.js';
import { errorText } from '../src/state/observable.js';
import { HttpError, haltHttp, httpGet, httpHalted, httpPut } from '../src/protocol/http.js';
import { serveWorkerHttp } from '../src/protocol/worker-http.js';
import { accountLine, appMenuItems } from '../src/views/account-menu.js';
import { offlineMenuItem } from '../src/views/offline-menu.js';
import { AimConnectionNotice } from '../src/views/connection-notice.js';
import type { AimChatList } from '../src/views/chat-list.js';
import '../src/views/overlays.js';
import '../src/views/chat-list.js';
import '../src/views/features.js';
import type { AimOverlays } from '../src/views/overlays.js';

/*
 * Offline mode (state/offline.ts): one switch for the installation, kept as
 * libtacky's `offline` setting, that closes every account and holds the
 * page's own requests until it is turned off.
 */

const WORK = 'work@example.org';
const wait = (ms = 0) => new Promise((r) => setTimeout(r, ms));

async function boot(opts: { offline?: boolean } = {}) {
    const transport = new MockTransport({ autoScript: false, accounts: [ACCOUNT, WORK], ...(opts.offline ? { settings: { offline: '1' } } : {}) });
    const backend = new Backend(transport, { timeoutMs: 2000 });
    await backend.start();
    const store = new Store(backend);
    await store.begin();
    accountsState(store);
    await offlineMode(store).load();
    return { transport, backend, store };
}

async function settle(ms = 700) {
    await wait(ms);
}

function shadowText(el: Element): string {
    return el.shadowRoot?.textContent?.replace(/\s+/g, ' ').trim() ?? '';
}

afterEach(() => {
    haltHttp(false);
    document.body.replaceChildren();
    vi.restoreAllMocks();
});

describe('offline mode', () => {
    it('is off by default, and the switch writes libtacky’s offline setting and halts the page’s HTTP', async () => {
        const { backend, store } = await boot();
        const set = vi.spyOn(store.api, 'settingSet');
        expect(isOffline(store)).toBe(false);
        expect(httpHalted()).toBe(false);
        toggleOffline(store);
        expect(set).toHaveBeenLastCalledWith('offline', '1');
        expect(isOffline(store)).toBe(true);
        expect(httpHalted()).toBe(true);
        await expect(httpGet('https://example.org/a.png')).rejects.toBeInstanceOf(HttpError);
        await expect(httpPut('https://example.org/up', 'x')).rejects.toThrow('offline');
        toggleOffline(store);
        expect(set).toHaveBeenLastCalledWith('offline', '0');
        expect(isOffline(store)).toBe(false);
        expect(httpHalted()).toBe(false);
        await backend.stop();
    });

    it('closes every account and dials them all again when turned off', async () => {
        const { backend, store } = await boot();
        await settle();
        const a = accountsState(store);
        expect([a.connState(ACCOUNT), a.connState(WORK)]).toEqual(['connected', 'connected']);
        offlineMode(store).setOffline(true);
        await settle(50);
        expect([a.connState(ACCOUNT), a.connState(WORK)]).toEqual(['disconnected', 'disconnected']);
        // Nothing per account is written: both stay enabled.
        expect([a.enabled(ACCOUNT), a.enabled(WORK)]).toEqual([true, true]);
        offlineMode(store).setOffline(false);
        await settle();
        expect([a.connState(ACCOUNT), a.connState(WORK)]).toEqual(['connected', 'connected']);
        await backend.stop();
    });

    it('is remembered: a start with the setting stored is offline from the first moment and dials nothing', async () => {
        const { backend, store } = await boot({ offline: true });
        await settle();
        expect(isOffline(store)).toBe(true);
        expect(httpHalted()).toBe(true);
        const a = accountsState(store);
        expect([a.connState(ACCOUNT), a.connState(WORK)]).toEqual(['disconnected', 'disconnected']);
        expect(connectivity(store).trouble).toMatchObject({ kind: 'offline-mode', acc: '' });
        await backend.stop();
    });

    it('follows a write from elsewhere (another window on the same store)', async () => {
        const { backend, store } = await boot();
        const seen: boolean[] = [];
        offlineMode(store).subscribe(() => seen.push(isOffline(store)));
        // Another window's write reaches this one as setting <Changed>.
        backend.notify('setting', 'set', { key: 'offline', value: '1' });
        await settle(20);
        expect(seen).toEqual([true]);
        expect(httpHalted()).toBe(true);
        await backend.stop();
    });

    it('places no call and says why in the chat', async () => {
        const { backend, store } = await boot();
        await settle();
        const start = vi.spyOn(store.api, 'callsStart');
        offlineMode(store).setOffline(true);
        store.startCall('pavel@another.im');
        expect(start).not.toHaveBeenCalled();
        expect(Object.values(store.state.callNotices)).toContain(OFFLINE_CALL);
        await backend.stop();
    });

    it('turns the backend’s and the page’s "offline" into words', () => {
        expect(errorText(new HttpError(0, 'offline'))).toBe('Offline mode is on.');
        expect(errorText(new Error('something else'))).toBe('something else');
    });

    it('answers the worker’s own requests with offline and fetches nothing', async () => {
        const handlers = new Map<string, (a: Record<string, unknown>) => void>();
        const notify = vi.fn();
        const backend = {
            on: (m: string, e: string, fn: (a: Record<string, unknown>) => void) => (handlers.set(`${m}:${e}`, fn), () => undefined),
            notify,
        };
        const doFetch = vi.fn();
        serveWorkerHttp(backend as never, doFetch as never);
        haltHttp(true);
        handlers.get('file:Transfer')!({ id: 't1', url: 'https://example.org/.well-known/x', method: 'GET' });
        expect(doFetch).not.toHaveBeenCalled();
        expect(notify).toHaveBeenCalledWith('file', 'transfer_done', { id: 't1', status: 0, error: 'offline' });
    });
});

describe('offline mode in the menus and on screen', () => {
    it('is a switch in the app’s items, right after Settings and New window, ticked while on', async () => {
        const { backend, store } = await boot();
        const items = appMenuItems(store, ACCOUNT, () => undefined);
        const labels = items.map((i) => i.label);
        const at = labels.indexOf('Offline mode');
        expect(at).toBeGreaterThan(labels.indexOf('Settings'));
        expect(items[at]).toMatchObject({ toggle: true, checked: false, icon: 'cloudOff' });
        items[at]!.run();
        expect(isOffline(store)).toBe(true);
        expect(offlineMenuItem(store).checked).toBe(true);
        await backend.stop();
    });

    it('is in the aux account menu, not the account menu, and the header’s gear opens no menu (2026-11-01)', async () => {
        const { backend, store } = await boot();
        const overlays = document.createElement('aim-overlays') as AimOverlays;
        overlays.store = store;
        const el = document.createElement('aim-chat-list') as AimChatList;
        el.store = store;
        el.acc = ACCOUNT;
        document.body.replaceChildren(el, overlays);
        await el.updateComplete;
        el.shadowRoot!.querySelector<HTMLElement>('.settings')!.click();
        expect(store.ui.state.menu).toBeNull();
        el.shadowRoot!.querySelector<HTMLElement>('.me')!.click();
        expect(store.ui.state.menu!.items.map((i) => i.label)).not.toContain('Offline mode');
        store.ui.closeMenu();
        el.shadowRoot!.querySelector<HTMLElement>('.me')!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, composed: true }));
        expect(store.ui.state.menu!.items.map((i) => i.label)).toContain('Offline mode');
        await backend.stop();
    });

    it('says Offline on the account row and in the account switcher', async () => {
        const { backend, store } = await boot();
        await settle();
        const el = document.createElement('aim-chat-list') as AimChatList;
        el.store = store;
        el.acc = ACCOUNT;
        document.body.replaceChildren(el);
        await el.updateComplete;
        offlineMode(store).setOffline(true);
        await settle(20);
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('.me .presence')!.textContent!.trim()).toBe('Offline');
        expect(accountLine(store, WORK).text).toBe('Offline');
        await backend.stop();
    });

    it('shows the bubble from the start with Go online, which turns it off', async () => {
        const { backend, store } = await boot({ offline: true });
        await settle();
        const el = new AimConnectionNotice();
        el.store = store;
        document.body.appendChild(el);
        await el.updateComplete;
        expect(el.hidden).toBe(false);
        expect(shadowText(el)).toContain('Offline mode');
        expect(shadowText(el)).toContain('Nothing is sent or received.');
        const go = el.shadowRoot!.querySelector<HTMLButtonElement>('button.go-online')!;
        expect(go.textContent!.trim()).toBe('Go online');
        go.click();
        expect(isOffline(store)).toBe(false);
        await settle();
        await el.updateComplete;
        expect(connectivity(store).trouble).toBeNull();
        expect(el.hidden).toBe(true);
        await backend.stop();
    });
});
