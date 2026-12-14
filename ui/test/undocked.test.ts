// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { Store } from '../src/state/store.js';
import { tags } from '../src/state/tags.js';
import { dockThisWindow, undock, useUndocked } from '../src/state/undocked.js';
import { mockPageWindows, usePageWindows } from '../src/state/windows.js';
import { workspaces } from '../src/state/workspaces.js';

async function opened() {
    const backend = new Backend(new MockTransport({ autoScript: false }), { timeoutMs: 2000 });
    await backend.start();
    await backend.request('mock', 'workspaces', { names: ['Work'] });
    const store = new Store(backend);
    await store.begin();
    await vi.waitFor(() => expect(tags(store).loaded).toBe(true));
    await workspaces(store).setEnabled(true);
    return { backend, store, work: workspaces(store).list.find((w) => w.name === 'Work')! };
}

afterEach(() => {
    usePageWindows(null);
    document.body.replaceChildren();
});

describe('docked and undocked windows', () => {
    it('the main window opens a window for a record taken out of the dock, and its close puts it back, not in front', async () => {
        const mock = mockPageWindows();
        usePageWindows(mock);
        const { backend, store, work } = await opened();
        useUndocked(store);
        const ws = workspaces(store);
        expect(ws.tiles.map((w) => w.name)).toEqual(['All chats', 'Work']);
        undock(store, work.id);
        await vi.waitFor(() => expect(mock.views).toEqual([work.id]));
        // Out of the dock: no tile, the main window's front is a docked one.
        expect(ws.tiles.map((w) => w.name)).toEqual(['All chats']);
        expect(ws.undocked(work)).toBe(true);
        expect(ws.current?.isDefault).toBe(true);
        // Its title bar's close.
        await new Promise((r) => setTimeout(r, 0));
        mock.gone('main-2');
        expect(tags(store).record(work.id)?.docked).toBe(true);
        expect(ws.tiles.map((w) => w.name)).toEqual(['All chats', 'Work']);
        expect(ws.current?.isDefault).toBe(true);
        // Nothing opens again for a record back in the dock.
        await new Promise((r) => setTimeout(r, 20));
        expect(mock.views).toEqual([work.id]);
        await backend.stop();
    });

    it('the main record stays in the dock, and turning the switch off docks every window', async () => {
        const mock = mockPageWindows();
        usePageWindows(mock);
        const { backend, store, work } = await opened();
        const main = workspaces(store).list.find((w) => w.isDefault)!;
        undock(store, main.id);
        expect(tags(store).record(main.id)?.docked).toBe(true);
        undock(store, work.id);
        expect(tags(store).record(work.id)?.docked).toBe(false);
        await workspaces(store).setEnabled(false);
        expect(tags(store).record(work.id)?.docked).toBe(true);
        await backend.stop();
    });

    it("a window of its own draws its record, is titled by it, docks itself back in front with Dock window, and closes once docked", async () => {
        const { backend, store, work } = await opened();
        undock(store, work.id);
        const mock = mockPageWindows();
        usePageWindows(mock, { number: 2, acc: '', view: work.id });
        useUndocked(store);
        const ws = workspaces(store);
        expect(ws.current?.id).toBe(work.id);
        expect(ws.railShown).toBe(false);
        expect(document.title).toBe('Work — another.im');
        // Picking a tile here moves nothing of the dock's.
        ws.select(ws.list[0]!.id);
        expect(ws.current?.id).toBe(work.id);
        dockThisWindow(store);
        expect(tags(store).record(work.id)?.docked).toBe(true);
        expect(mock.closed).toBe(1);
        await backend.stop();
    });

    it('a window of its own closes when its record is deleted elsewhere', async () => {
        const { backend, store, work } = await opened();
        undock(store, work.id);
        const mock = mockPageWindows();
        usePageWindows(mock, { number: 2, acc: '', view: work.id });
        useUndocked(store);
        expect(mock.closed).toBe(0);
        await tags(store).remove(work.id);
        expect(mock.closed).toBe(1);
        await backend.stop();
    });

    it("a window's own pins start from the pins it showed, then follow its own order", async () => {
        const { backend, store, work } = await opened();
        const ws = workspaces(store);
        await ws.pin(work, 'ann@another.im', 'a@x', true);
        await ws.pin(ws.list.find((w) => w.id === work.id)!, 'ann@another.im', 'b@x', true);
        await ws.movePin(ws.list.find((w) => w.id === work.id)!, 'ann@another.im', 'b@x', 1);
        expect(tags(store).record(work.id)!.filter.pins).toEqual([
            { acc: 'ann@another.im', jid: 'b@x' },
            { acc: 'ann@another.im', jid: 'a@x' },
        ]);
        await ws.pin(ws.list.find((w) => w.id === work.id)!, 'ann@another.im', 'b@x', false);
        expect(tags(store).record(work.id)!.filter.pins).toEqual([{ acc: 'ann@another.im', jid: 'a@x' }]);
        await backend.stop();
    });
});
