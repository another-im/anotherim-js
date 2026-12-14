// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { Store } from '../src/state/store.js';
import { tags } from '../src/state/tags.js';
import { accountTabId, isAccountTab, SIDE_BY_SIDE, tabs, TABS, useAccountWindows } from '../src/state/tabs.js';
import { setWorkspaces, useUndocked } from '../src/state/undocked.js';
import { mockPageWindows, usePageWindows } from '../src/state/windows.js';
import { workspaces } from '../src/state/workspaces.js';
import { chatActions } from '../src/state/chat-actions.js';
import { dispatchShortcut } from '../src/views/shortcuts.js';
import '../src/views/workspace-rail.js';
import '../src/views/chat-keys.js';

const ANN = 'ann@another.im';
const BOB = 'bob@work.example';

async function opened(opts: { work?: boolean; bob?: boolean } = {}) {
    const backend = new Backend(new MockTransport({ autoScript: false }), { timeoutMs: 2000 });
    await backend.start();
    if (opts.work) await backend.request('mock', 'workspaces', { names: ['Work'] });
    const store = new Store(backend);
    await store.begin();
    if (opts.bob) {
        await store.api.accountAdd({ acc: BOB, password: 'pw' });
        await vi.waitFor(() => expect(store.state.accounts).toContain(BOB));
    }
    await vi.waitFor(() => expect(tags(store).loaded).toBe(true));
    return { backend, store };
}

function key(store: Store, k: string, code: string, mods: KeyboardEventInit = {}) {
    return dispatchShortcut(new KeyboardEvent('keydown', { key: k, code, ctrlKey: true, ...mods }), store);
}

afterEach(() => {
    usePageWindows(null);
    document.body.replaceChildren();
});

describe('tabs, workspaces and accounts side by side', () => {
    it('with the two others off there is nothing to tab: no bar, the one view as before', async () => {
        const { backend, store } = await opened({ bob: true });
        await setWorkspaces(store, false);
        const tb = tabs(store);
        expect(tb.tabsOn).toBe(true);
        expect(tb.list).toHaveLength(0);
        expect(tb.shown).toBe(false);
        expect(workspaces(store).railShown).toBe(false);
        await backend.stop();
    });

    it('accounts side by side: a tab per account, the list the account in front\'s, its pins the account\'s own', async () => {
        const { backend, store } = await opened({ bob: true });
        await setWorkspaces(store, false);
        const tb = tabs(store);
        tb.setSideBySide(true);
        expect(tb.list.map((w) => w.id)).toEqual([accountTabId(ANN), accountTabId(BOB)]);
        expect(tb.shown).toBe(true);
        expect(tb.front).toBe(accountTabId(store.state.activeAccount));
        tb.select(accountTabId(BOB));
        expect(store.state.activeAccount).toBe(BOB);
        const w = workspaces(store).current!;
        expect(isAccountTab(w)).toBe(true);
        expect(workspaces(store).soloAccount(w)).toBe(BOB);
        expect(chatActions(store).pinWorkspace()).toBeNull();
        // Ctrl+Tab walks the tabs round the ends, Ctrl+1 is the first.
        expect(key(store, 'Tab', 'Tab')).toBe(true);
        expect(store.state.activeAccount).toBe(ANN);
        expect(key(store, '2', 'Digit2')).toBe(true);
        expect(tb.front).toBe(accountTabId(BOB));
        await backend.stop();
    });

    it('workspaces, accounts and the bar on: All chats, the workspaces, then a tab per account; closing one keeps it signed in, picking its account brings it back', async () => {
        const { backend, store } = await opened({ bob: true, work: true });
        await setWorkspaces(store, true);
        const tb = tabs(store);
        tb.setSideBySide(true);
        expect(tb.list.map((w) => w.name)).toEqual(['All chats', 'Work', 'ann', 'bob']);
        expect(tb.front).toBe(workspaces(store).list.find((w) => w.isDefault)!.id);
        tb.select(accountTabId(BOB));
        expect(tb.front).toBe(accountTabId(BOB));
        tb.close(accountTabId(BOB));
        expect(tb.list.map((w) => w.name)).toEqual(['All chats', 'Work', 'ann']);
        expect(tb.closed.map((w) => w.name)).toEqual(['bob']);
        expect(store.state.accounts).toContain(BOB);
        store.selectAccount(BOB);
        expect(tb.list.map((w) => w.name)).toEqual(['All chats', 'Work', 'ann', 'bob']);
        // Moved: this device's order.
        tb.move(accountTabId(BOB), 0);
        expect(tb.list.map((w) => w.name)).toEqual(['bob', 'All chats', 'Work', 'ann']);
        // The last tab stays.
        tb.setSideBySide(false);
        const work = workspaces(store).list.find((w) => w.name === 'Work')!;
        tb.close(work.id);
        expect(tb.list.map((w) => w.name)).toEqual(['All chats']);
        tb.close(tb.list[0]!.id);
        expect(tb.list).toHaveLength(1);
        expect(tb.shown).toBe(false);
        await backend.stop();
    });

    it('the bar off: every workspace but All chats is a window of its own, a new one too; on again they are tabs', async () => {
        const mock = mockPageWindows();
        usePageWindows(mock);
        const { backend, store } = await opened({ work: true });
        useUndocked(store);
        await setWorkspaces(store, true);
        const tb = tabs(store);
        tb.setTabsOn(false);
        const work = workspaces(store).list.find((w) => w.name === 'Work')!;
        expect(tags(store).record(work.id)?.docked).toBe(false);
        await vi.waitFor(() => expect(mock.views).toEqual([work.id]));
        expect(workspaces(store).current?.isDefault).toBe(true);
        expect(tb.shown).toBe(false);
        tb.setTabsOn(true);
        expect(tags(store).record(work.id)?.docked).toBe(true);
        expect(tb.shown).toBe(true);
        await backend.stop();
    });

    it('side by side with the bar off: an account opens in a window of its own, once, kept for the next start', async () => {
        const mock = mockPageWindows();
        usePageWindows(mock);
        const { backend, store } = await opened({ bob: true });
        store.settings.set(SIDE_BY_SIDE, '1');
        store.settings.set(TABS, '0');
        useAccountWindows(store);
        const tb = tabs(store);
        tb.openAccountWindow(BOB);
        tb.openAccountWindow(BOB);
        await vi.waitFor(() => expect(mock.opened).toEqual([BOB]));
        expect(tb.windows).toEqual([BOB]);
        // Its title bar's close: forgotten.
        mock.gone('main-2');
        expect(tb.windows).toEqual([]);
        await backend.stop();
    });

    it("an account's window shows that account's chats alone", async () => {
        const { backend, store } = await opened({ bob: true });
        usePageWindows(mockPageWindows(), { number: 2, acc: BOB });
        const w = workspaces(store).current!;
        expect(w.id).toBe(accountTabId(BOB));
        expect(tabs(store).shown).toBe(false);
        await backend.stop();
    });
});
