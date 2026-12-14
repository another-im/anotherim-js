// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import type { ChatEntry } from '../src/protocol/model.js';
import { Store } from '../src/state/store.js';
import { autoId } from '../src/state/tag-filter.js';
import { DEFAULT_ID, parseWorkspaces, tags } from '../src/state/tags.js';
import { chatActions } from '../src/state/chat-actions.js';
import { workspaces } from '../src/state/workspaces.js';
import { syncStore } from '../src/state/sync.js';
import { waitUntil } from './timing.js';

/*
 * The workspaces kept by the app in each account's sync store (libtacky
 * 1.3 dropped its tags.tcl): the main record, the sweep of empty
 * workspaces, the migration of an older version's own; nothing of them
 * leaves this device.
 */

const ACC = 'ann@another.im';
/** The sync store key older versions kept a workspace's mutes under; never read or written now. */
const OLD_MUTES_KEY = 'workspace-mutes';

afterEach(() => {
    document.body.replaceChildren();
    localStorage.clear();
    vi.restoreAllMocks();
});

async function world(accounts?: string[], before?: (backend: Backend) => Promise<unknown>) {
    const transport = new MockTransport({ autoScript: false, ...(accounts ? { accounts } : {}) });
    const backend = new Backend(transport, { timeoutMs: 4000 });
    await backend.start();
    await before?.(backend);
    const store = new Store(backend);
    await store.begin();
    await waitUntil(() => tags(store).loaded);
    return { backend, store };
}

const T = Date.now() * 1000;
const rec = (id: string, name: string, ts: number, filter = {}) => ({ id, name, filter, ts: ts > 1 ? T + ts : ts });

describe('the main record', () => {
    it('Default is t + SHA-1("default"); an older one-word Default never changed reads Chats', () => {
        expect(autoId('default')).toBe(DEFAULT_ID);
        expect(parseWorkspaces(JSON.stringify({ workspaces: [rec(DEFAULT_ID, 'Default', 1, { auto: 'default' })] }))!.workspaces[0]!.name).toBe('Chats');
    });
});

describe('migrate, and no sweep', () => {
    it('an empty window stays: nothing goes by itself', async () => {
        const { store } = await world();
        const row = store.state.chats.find((c) => !c.groupchat && (c.last_activity > 0 || c.last_message)) as ChatEntry;
        const solo = await tags(store).save({ name: 'Solo', filter: { chats: [row.jid], color: 'teal' } });
        store.api.wire.tell.chatlist.close({ acc: ACC, jid: row.jid });
        await new Promise((r) => setTimeout(r, 30));
        expect(await tags(store).sweep()).toEqual([]);
        expect(tags(store).list.some((w) => w.id === solo.id)).toBe(true);
    });

    it("an older version's own workspace brought over: untouched removed as gone, a touched one kept as ordinary", async () => {
        let untouched = '';
        let touched = '';
        const { store } = await world(undefined, async (b) => {
            untouched = (await b.request('mock', 'olderWorkspace', { auto: 'account bob@nowhere.example', name: 'bob', filter: { accounts: ['bob@nowhere.example'] } })) as string;
            touched = (await b.request('mock', 'olderWorkspace', { auto: 'account eve@nowhere.example', name: 'Eve', filter: { accounts: ['eve@nowhere.example'], color: 'red' } })) as string;
        });
        // Judged by the workspaces once the list is in (Workspaces' migrate, Tags.migrate).
        await waitUntil(() => !tags(store).list.some((w) => w.id === untouched) && tags(store).list.some((w) => w.id === touched && !w.filter.auto));
        expect(tags(store).list.find((w) => w.id === touched)!.filter).toEqual({ accounts: ['eve@nowhere.example'], color: 'red' });
        expect(tags(store).value.gone.map((g) => g.key).sort()).toEqual(['account bob@nowhere.example', 'account eve@nowhere.example']);
    });
});

describe('workspaces are this device\'s alone (the owner, 2026-12-14)', () => {
    it("a workspace's notifications mute no chat and write nothing to the sync store; an older version's entry there is neither read nor written, and the list keeps every chat", async () => {
        const { backend, store } = await world();
        await tags(store).setEnabled(true);
        const rows = store.state.chats.filter((c) => !c.groupchat && (c.last_activity > 0 || c.last_message));
        const pavel = rows[0]!;
        const sent: string[] = [];
        const notify = backend.notify.bind(backend);
        vi.spyOn(backend, 'notify').mockImplementation((...a: Parameters<Backend['notify']>) => {
            sent.push(`${a[0]}.${a[1]}`);
            return notify(...a);
        });
        const request = backend.request.bind(backend);
        vi.spyOn(backend, 'request').mockImplementation((...a: Parameters<Backend['request']>) => {
            sent.push(`${a[0]}.${a[1]}`);
            return request(...a);
        });
        await tags(store).save({ name: 'Quiet', filter: { chats: [pavel.jid], color: 'grey', notify: 'none' } });
        // What an older version on another device left in the account's sync store.
        await request('mock', 'syncRemote', { acc: ACC, key: OLD_MUTES_KEY, value: JSON.stringify({ [pavel.jid]: 'none' }) });
        await new Promise((r) => setTimeout(r, 800));
        expect(sent.filter((x) => /^(chats\.(mute|unmute)|sync\.(put|delete))$/.test(x))).toEqual([]);
        expect(store.state.chats.find((c) => c.jid === pavel.jid)?.muted ?? 0).toBe(0);
        expect(syncStore(store).json(ACC, OLD_MUTES_KEY)).toEqual({ [pavel.jid]: 'none' });
        workspaces(store).select(DEFAULT_ID);
        expect(chatActions(store).chats(store.state.chats, ACC).map((c) => c.jid)).toEqual(expect.arrayContaining(rows.map((c) => c.jid)));
        await backend.stop();
    });
});
