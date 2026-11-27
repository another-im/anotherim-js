// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { chatlistView } from '../src/state/chatlist-view.js';
import { Store } from '../src/state/store.js';
import { tags } from '../src/state/tags.js';
import { roomKey, workspaces } from '../src/state/workspaces.js';
import { viewMenuItems } from '../src/views/account-menu.js';
import { waitUntil } from './timing.js';

const ACC = 'ann@another.im';
const ROOM = 'den@mux.another.im';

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

describe('Show workspaces off and on (tester, 2026-11-24)', () => {
    it('only hides: user, room and account-rule workspaces, the one in front and the gone list stay, here and after a restart', async () => {
        const transport = new MockTransport({ autoScript: false });
        const backend = new Backend(transport, { timeoutMs: 4000 });
        await backend.start();
        await backend.request('mock', 'workspaces', { names: ['Duck pond', 'Work'] });
        // "Workspace for each group" on, so the room's stays (Settings, Behaviour).
        await backend.request('workspaces', 'auto', { rooms: true });
        const store = await open(backend);
        const mine = await tags(store).save({ name: 'Ann only', filter: { accounts: [ACC], symbol: '★' } });
        const room = await tags(store).ensure(roomKey(ACC, ROOM), 'Den', { accounts: [ACC], chats: [ROOM] });
        expect(room).not.toBe('');
        workspaces(store).select(mine.id);
        const before = workspaces(store).list.map((w) => [w.id, w.name, w.auto]);
        expect(before).toHaveLength(5);
        const toggle = () => viewMenuItems(store).find((i) => i.label === 'Show workspaces')!.run();
        for (let i = 0; i < 3; i++) {
            toggle();
            expect(chatlistView(store).workspacesShown).toBe(false);
            expect(workspaces(store).railShown).toBe(false);
            await new Promise((r) => setTimeout(r, 50));
            expect(workspaces(store).list.map((w) => [w.id, w.name, w.auto])).toEqual(before);
            toggle();
            expect(workspaces(store).railShown).toBe(true);
            await new Promise((r) => setTimeout(r, 50));
            expect(workspaces(store).list.map((w) => [w.id, w.name, w.auto])).toEqual(before);
            expect(workspaces(store).current?.id).toBe(mine.id);
        }
        // What the backend holds, not only the page's copy.
        const wire = (await backend.request('workspaces', 'list', {})) as { id: string; builtin?: unknown }[];
        expect(wire.filter((x) => !x.builtin).map((x) => x.id)).toEqual(before.map((b) => b[0]));
        // Off, then the app closed and opened again, then on.
        toggle();
        const again = await open(backend);
        expect(workspaces(again).list.map((w) => [w.id, w.name, w.auto])).toEqual(before);
        chatlistView(again).setWorkspacesShown(true);
        expect(workspaces(again).railShown).toBe(true);
        expect(workspaces(again).current?.id).toBe(mine.id);
    });
});
