// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { tags } from '../src/state/tags.js';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { ACCOUNT } from '../src/protocol/mock/fixtures.js';
import type { OutboundFrame } from '../src/protocol/frames.js';
import { Store } from '../src/state/store.js';
import { closeThisWindow, firstToken, mockPageWindows, otherWindowFocused, pageWindow, secondary, usePageWindows, type WindowShell } from '../src/state/windows.js';
import { accountMenuItems, viewMenuItems } from '../src/views/account-menu.js';
import { useUndocked } from '../src/state/undocked.js';
import '../src/views/drawer.js';
import type { AimDrawer } from '../src/views/drawer.js';
import { dispatchShortcut } from '../src/views/shortcuts.js';
import { useAvatars, useNetworkBadges } from '../src/views/avatar.js';
import { useTints } from '../src/views/tint.js';
import { fakeBackend, flush } from './fake-transport.js';
import '../src/views/overlays.js';

/*
 * The desktop app's windows (state/windows.ts, src-tauri/src/page_window.rs):
 * More › New window and an account's "Open in new window" in the account
 * menu, and a window beside the main one booting on its own block of request
 * tokens with the account it was opened for in front. Two real windows over
 * one backend are the desktop app's alone; the shell's share of the frames
 * is page_windows.rs's tests (make test-shell).
 */

const WORK = 'ann@work.example';
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

afterEach(() => {
    usePageWindows(null);
    document.body.replaceChildren();
});

describe('which window the page is', () => {
    it('reads ?window=N&acc= for a window beside the main one, and nothing else', () => {
        expect(pageWindow(new URLSearchParams(''))).toEqual({ number: 0, acc: '' });
        expect(pageWindow(new URLSearchParams(`window=2&acc=${encodeURIComponent(WORK)}`))).toEqual({ number: 2, acc: WORK });
        for (const bad of ['window=1', 'window=0', 'window=x', 'window=2.5', 'window=-3', 'window=9000'])
            expect(secondary(pageWindow(new URLSearchParams(bad))), bad).toBe(false);
        expect(secondary(pageWindow(new URLSearchParams('window=17')))).toBe(true);
    });

    it("numbers each window's requests from its own block, the main one from 1 as before", async () => {
        expect(firstToken(0)).toBe(1);
        expect(firstToken(2)).toBe(2 * 2 ** 40);
        expect(Number.isSafeInteger(firstToken(8191) + 2 ** 40 - 1)).toBe(true);
        const sent: OutboundFrame[] = [];
        const transport = {
            start: async () => undefined,
            stop: async () => undefined,
            send: (f: OutboundFrame) => void sent.push(f),
        };
        const backend = new Backend(transport, { timeoutMs: 0, firstToken: firstToken(3) });
        await backend.start();
        backend.request('roster', 'get', { acc: ACCOUNT }).catch(() => undefined);
        backend.request('roster', 'get', { acc: ACCOUNT }).catch(() => undefined);
        expect(sent.map((f) => f[3])).toEqual([3 * 2 ** 40, 3 * 2 ** 40 + 1]);
        // The shell's arithmetic (page_windows.rs reply_window): the token's window.
        expect(Math.floor((sent[1]![3] as number) / 2 ** 40)).toBe(3);
        await backend.stop();
    });
});

describe('a window beside the main one', () => {
    it('puts the account it was opened on in front, not the first', async () => {
        const { transport, backend } = await fakeBackend();
        const store = new Store(backend);
        const begun = store.begin(WORK);
        transport.answer('storage', 'status', 'plaintext');
        await flush();
        transport.answerSettings();
        await flush();
        transport.answer('audio', 'engine', 'native');
        await flush();
        transport.answer('account', 'list', [ACCOUNT, WORK]);
        await flush();
        for (const [, token] of transport.calls('chatlist', 'get')) transport.deliver(['result', token!, []]);
        transport.answer('roster', 'get', []);
        await flush();
        transport.answer('calls', 'list', []);
        await begun;
        expect(store.state.activeAccount).toBe(WORK);
        // Its roster is the one read.
        expect(transport.calls('roster', 'get').map(([a]) => a.acc)).toEqual([WORK]);
        await backend.stop();
    });

    it('falls back to the first account for one that is not there', async () => {
        const backend = new Backend(new MockTransport({ autoScript: false }), { timeoutMs: 2000 });
        await backend.start();
        const store = new Store(backend);
        await store.begin('gone@nowhere');
        expect(store.state.activeAccount).toBe(ACCOUNT);
        await backend.stop();
    });

    it('boots without the main window’s duties: no notices, the account asked for in front, its own tokens', async () => {
        const sent: OutboundFrame[] = [];
        const send = MockTransport.prototype.send;
        MockTransport.prototype.send = function (this: MockTransport, f: OutboundFrame) {
            sent.push(f);
            send.call(this, f);
        };
        const was = location.href;
        history.replaceState(null, '', `/?window=2&acc=${encodeURIComponent(ACCOUNT)}&quiet`);
        try {
            const { main } = await import('../src/boot.js');
            await main();
            const g = globalThis as unknown as { anotherim: { store: Store; backend: Backend } };
            const store = g.anotherim.store;
            expect(store.state.activeAccount).toBe(ACCOUNT);
            expect(store.state.storageBlocked).toBe(false);
            // No Notifications was made: the main window shows the notices.
            expect(store.feature('notifications', () => 'none')).toBe('none');
            const tokens = sent.map((f) => f[3]).filter((t): t is number => typeof t === 'number');
            expect(tokens.length).toBeGreaterThan(0);
            expect(tokens.every((t) => t >= 2 * 2 ** 40 && t < 3 * 2 ** 40)).toBe(true);
            await g.anotherim.backend.stop();
        } finally {
            MockTransport.prototype.send = send;
            history.replaceState(null, '', was);
            // main() pointed every avatar, badge and tint at its store, whose
            // backend is stopped now: the drawers drawn below would ask it.
            useAvatars(null);
            useNetworkBadges(null);
            useTints(null);
        }
    });
});

describe('the account menu’s windows', () => {
    async function opened() {
        const backend = new Backend(new MockTransport({ autoScript: false }), { timeoutMs: 2000 });
        await backend.start();
        const store = new Store(backend);
        await store.begin();
        return { backend, store };
    }

    /** The drawer with its account list out (▾). */
    async function drawerOf(store: Store): Promise<ShadowRoot> {
        const el = document.createElement('aim-drawer') as AimDrawer;
        el.store = store;
        document.body.appendChild(el);
        await el.updateComplete;
        el.shadowRoot!.querySelector<HTMLButtonElement>('.head .names')!.click();
        await el.updateComplete;
        return el.shadowRoot!;
    }

    it("has New window in the list title's view menu after a line, none in the account menu, and Open in this window / Open in new window on each account's right-click", async () => {
        const mock = mockPageWindows();
        usePageWindows(mock);
        const { backend, store } = await opened();
        useUndocked(store);
        store.selectAccount(ACCOUNT);
        expect(accountMenuItems(store, ACCOUNT).map((i) => i.label)).not.toContain('New window');
        const items = viewMenuItems(store);
        const labels = items.map((i) => i.label);
        expect(labels.indexOf('New window')).toBe(labels.indexOf('Sort by name') + 1);
        expect(items.find((i) => i.label === 'New window')).toMatchObject({ icon: 'openInNew', separator: true });
        items.find((i) => i.label === 'New window')!.run();
        // A window record of its own, out of the dock, which the main window opens; the multi window interface is on with it.
        await vi.waitFor(() => expect(mock.opened).toEqual([ACCOUNT]));
        expect(tags(store).enabled).toBe(true);
        const made = tags(store).record(mock.views[0]!)!;
        expect(made).toMatchObject({ name: 'Window 2', docked: false, acc: ACCOUNT, filter: {} });
        const root = await drawerOf(store);
        const e = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, composed: true, clientX: 10, clientY: 10 });
        root.querySelector('.acc[data-acc]')!.dispatchEvent(e);
        expect(e.defaultPrevented).toBe(true);
        const menu = store.ui.state.menu!;
        // The account's own menu (its row's ⋯): Disconnect, Edit account, the windows, Add an account….
        expect(menu.items.map((i) => i.label)).toEqual(['Disconnect', 'Edit account', 'Open in this window', 'Open in new window', 'Add an account…']);
        menu.items[3]!.run();
        // An account's window: that account's chats alone, no record made for it.
        await vi.waitFor(() => expect(mock.opened).toEqual([ACCOUNT, ACCOUNT]));
        expect(mock.views[1]).toBe('');
        expect(tags(store).list).toHaveLength(2);
        document.body.replaceChildren();
        await backend.stop();
    });

    it('opens a window on the account in front with Ctrl+N (Cmd+N), and leaves the key alone where none can be opened', async () => {
        const { backend, store } = await opened();
        store.selectAccount(ACCOUNT);
        const key = (meta = false) => new KeyboardEvent('keydown', { key: 'n', code: 'KeyN', ctrlKey: !meta, metaKey: meta, cancelable: true });
        const none = key();
        expect(dispatchShortcut(none, store)).toBe(false);
        expect(none.defaultPrevented).toBe(false);
        const mock = mockPageWindows();
        usePageWindows(mock);
        useUndocked(store);
        const ctrl = key();
        expect(dispatchShortcut(ctrl, store)).toBe(true);
        expect(ctrl.defaultPrevented).toBe(true);
        await vi.waitFor(() => expect(mock.opened).toEqual([ACCOUNT]));
        expect(dispatchShortcut(key(true), store)).toBe(true);
        await vi.waitFor(() => expect(mock.opened).toEqual([ACCOUNT, ACCOUNT]));
        await backend.stop();
    });

    it('has neither where no window can be opened (Android, a browser): an account\'s own menu without them', async () => {
        const { backend, store } = await opened();
        expect(viewMenuItems(store).map((i) => i.label)).not.toContain('New window');
        const root = await drawerOf(store);
        const e = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, composed: true });
        root.querySelector('.acc')!.dispatchEvent(e);
        expect(e.defaultPrevented).toBe(true);
        expect(store.ui.state.menu!.items.map((i) => i.label)).toEqual(['Disconnect', 'Edit account', 'Add an account…']);
        document.body.replaceChildren();
        await backend.stop();
    });

    it('closes this window alone where it is one beside the main one, and never the main one', async () => {
        expect(closeThisWindow()).toBe(false);
        const mock = mockPageWindows();
        usePageWindows(mock);
        expect(closeThisWindow()).toBe(false);
        usePageWindows(mock, pageWindow(new URLSearchParams('window=3')));
        expect(closeThisWindow()).toBe(true);
        await wait(0);
        expect(mock.closed).toBe(1);
        // A close the shell refuses is said, not thrown.
        const refusing: WindowShell = { open: async () => undefined, close: async () => Promise.reject(new Error('no')), onFocus: () => undefined };
        usePageWindows(refusing, { number: 2, acc: '' });
        expect(closeThisWindow()).toBe(true);
        await wait(0);
    });

    it('keeps the notices down while another of the app’s windows has the focus', () => {
        let tell: (label: string, focused: boolean) => void = () => undefined;
        const shell: WindowShell = { open: async () => undefined, close: async () => undefined, onFocus: (fn) => void (tell = fn) };
        usePageWindows(shell);
        expect(otherWindowFocused()).toBe(false);
        tell('main-2', true);
        expect(otherWindowFocused()).toBe(true);
        tell('main-3', true);
        tell('main-2', false);
        expect(otherWindowFocused()).toBe(true);
        tell('main-3', false);
        expect(otherWindowFocused()).toBe(false);
    });
});
