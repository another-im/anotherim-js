// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { chatlistView } from '../src/state/chatlist-view.js';
import { Store } from '../src/state/store.js';
import { tags } from '../src/state/tags.js';
import { workspaces } from '../src/state/workspaces.js';
import { workspaceEntry } from '../src/views/chat-batch.js';
import { viewMenuItems } from '../src/views/account-menu.js';
import { waitUntil } from './timing.js';

const ACC = 'ann@another.im';

afterEach(() => {
    document.body.replaceChildren();
    localStorage.clear();
    vi.restoreAllMocks();
});

async function open(backend: Backend) {
    const store = new Store(backend);
    await store.begin();
    await waitUntil(() => tags(store).loaded);
    return store;
}

describe('the Workspaces switch off and on (Show workspaces until 2026-11-27)', () => {
    it('off is Chats with every chat and nothing of workspaces; the workspaces, the one in front stay, here and after a restart', async () => {
        const transport = new MockTransport({ autoScript: false });
        const backend = new Backend(transport, { timeoutMs: 4000 });
        await backend.start();
        await backend.request('mock', 'workspaces', { names: ['Duck pond', 'Work'] });
        const store = await open(backend);
        const mine = await tags(store).save({ name: 'Ann only', filter: { accounts: [ACC], symbol: '★' } });
        const ws = workspaces(store);
        await waitUntil(() => tags(store).enabledCurrent);
        // A workspace of the user's: on until set.
        expect(ws.enabled).toBe(true);
        ws.select(mine.id);
        const before = ws.list.map((w) => [w.id, w.name, w.auto]);
        expect(before).toHaveLength(4);
        const chat = store.state.chats[0]!;
        for (let i = 0; i < 3; i++) {
            await ws.setEnabled(false);
            expect(chatlistView(store).workspacesShown).toBe(false);
            expect(ws.railShown).toBe(false);
            expect(ws.pullable).toBe(false);
            expect(ws.current?.isDefault).toBe(true);
            expect(Object.keys(ws.current!.filter)).toEqual(['auto']);
            expect(workspaceEntry(store, [{ acc: ACC, chat }])).toBeNull();
            expect(viewMenuItems(store).some((x) => x.label === 'New docked window' || x.label === 'Dock')).toBe(false);
            await new Promise((r) => setTimeout(r, 50));
            expect(ws.list.map((w) => [w.id, w.name, w.auto])).toEqual(before);
            await ws.setEnabled(true);
            expect(ws.railShown).toBe(true);
            expect(workspaceEntry(store, [{ acc: ACC, chat }])).not.toBeNull();
            await new Promise((r) => setTimeout(r, 50));
            expect(ws.list.map((w) => [w.id, w.name, w.auto])).toEqual(before);
            expect(ws.current?.id).toBe(mine.id);
        }
        // What the installation keeps, not only the page's copy.
        const kept = JSON.parse(await store.settings.read('windows')) as { value: { workspaces: { id: string }[] } };
        expect(kept.value.workspaces.map((x) => x.id)).toEqual(before.map((b) => b[0]));
        // Off, then the app closed and opened again (the switch is the records'), then on.
        await ws.setEnabled(false);
        const again = await open(backend);
        await waitUntil(() => tags(again).enabledCurrent);
        expect(workspaces(again).enabled).toBe(false);
        expect(workspaces(again).railShown).toBe(false);
        expect(workspaces(again).list.map((w) => [w.id, w.name, w.auto])).toEqual(before);
        await workspaces(again).setEnabled(true);
        expect(workspaces(again).railShown).toBe(true);
        expect(workspaces(again).current?.id).toBe(mine.id);
    });

    it('a new installation: off, no rail, no workspace in the menus', async () => {
        const transport = new MockTransport({ autoScript: false });
        const backend = new Backend(transport, { timeoutMs: 4000 });
        await backend.start();
        const store = await open(backend);
        await waitUntil(() => tags(store).enabledCurrent);
        expect(workspaces(store).enabled).toBe(false);
        expect(workspaces(store).list.map((w) => w.name)).toEqual(['Chats']);
        expect(workspaces(store).railShown).toBe(false);
        expect(viewMenuItems(store).some((x) => x.label === 'New docked window')).toBe(false);
        // Turned on with Chats alone: the rail is there with its "+" (#210), and New docked window in the
        // list's menu too, for a phone, which draws no rail.
        await workspaces(store).setEnabled(true);
        expect(workspaces(store).tiles).toHaveLength(1);
        expect(workspaces(store).railShown).toBe(true);
        expect(viewMenuItems(store).some((x) => x.label === 'New docked window')).toBe(true);
        // Off again: no rail.
        await workspaces(store).setEnabled(false);
        expect(workspaces(store).railShown).toBe(false);
    });

    it('an upgrade from 0.8: its tags (no colour, no symbol) leave it off; a workspace made on 0.9 (a colour) turns it on; a 0.9 auto one kept by migrate does not', async () => {
        const made = async (seed: (b: Backend) => Promise<unknown>) => {
            const backend = new Backend(new MockTransport({ autoScript: false }), { timeoutMs: 4000 });
            await backend.start();
            await seed(backend);
            const store = await open(backend);
            await waitUntil(() => tags(store).enabledCurrent);
            return store;
        };
        // 0.8's tags as libtacky 1.2 wrote them: filters alone.
        const old = await made(async (b) => {
            await b.request('mock', 'remoteWorkspace', { tag: { id: 't08000001', name: 'Work', filter: { kind: 'chat', jid: '*@work.example' } } });
            await b.request('mock', 'workspaces', { names: ['Duck pond'] });
        });
        await waitUntil(() => tags(old).list.some((x) => x.id === 't08000001'));
        expect(workspaces(old).enabled).toBe(false);
        expect(chatlistView(old).workspacesShown).toBe(false);
        expect(workspaces(old).railShown).toBe(false);
        // An older 0.9 beta's own account workspace, coloured by the user, kept as ordinary by migrate.
        const kept = await made((b) => b.request('mock', 'olderWorkspace', { auto: `account ${ACC}`, name: 'Ann', filter: { accounts: [ACC], color: 'red' } }));
        await waitUntil(() => tags(kept).list.some((x) => x.name === 'Ann' && !(x.filter as Record<string, unknown>).auto));
        expect(tags(kept).enabled).toBe(false);
        // A workspace made in the 0.9 editor has a colour: on.
        const mine = await made((b) => b.request('mock', 'remoteWorkspace', { tag: { id: 't09000001', name: 'Mine', filter: { chats: ['nadia@example.org'], color: 'teal' } } }));
        await waitUntil(() => tags(mine).list.some((x) => x.id === 't09000001'));
        expect(tags(mine).enabled).toBe(true);
    });
});
