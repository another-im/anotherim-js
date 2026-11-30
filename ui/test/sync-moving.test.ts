// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import type { Message } from '../src/protocol/model.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { ACCOUNT } from '../src/protocol/mock/fixtures.js';
import { setAccountLabel } from '../src/state/account-color.js';
import { chatStyles } from '../src/state/chat-style.js';
import { pins } from '../src/state/pins.js';
import { Store } from '../src/state/store.js';
import { MovingError, syncStore } from '../src/state/sync.js';
import { DEFAULT_ID, TAG_ONLINE, TAG_PICKED_ON, tags } from '../src/state/tags.js';
import { workspaces } from '../src/state/workspaces.js';
import '../src/protocol/mock/features.js';
import { waitUntil } from './timing.js';

/*
 * The first upgraded start (R8 review D1, C-M1): libtacky's one-time move
 * of the older nodes into the sync store runs some while after the store
 * opens, and puts the moved values with their old stamps. A write of a
 * moved key here before it would be newer and win for good (last writer
 * wins), so nothing of the workspaces, pins or chat styles is written
 * until `sync status` says `migrated`; then the moved values show and a
 * write goes out.
 */

const BOB = 'bob@another.im';
const T = Date.now() * 1000;

afterEach(() => {
    document.body.replaceChildren();
    localStorage.clear();
    vi.restoreAllMocks();
});

/** A store opened while libtacky's move is not done; `sets` lists every `sync set` that reached the backend. */
async function moving(settings: Record<string, string> = {}) {
    const transport = new MockTransport({ autoScript: false, settings });
    const backend = new Backend(transport, { timeoutMs: 4000 });
    await backend.start();
    await backend.request('mock', 'syncMoving', { acc: ACCOUNT, on: 1 });
    const sets: string[] = [];
    const request = backend.request.bind(backend);
    vi.spyOn(backend, 'request').mockImplementation(((module: string, method: string, args?: Record<string, unknown>) => {
        if (module === 'sync' && (method === 'set' || method === 'delete')) sets.push(String(args?.key ?? ''));
        return request(module, method, args as never);
    }) as typeof backend.request);
    const store = new Store(backend);
    await store.begin();
    const sync = syncStore(store);
    await waitUntil(() => sync.loaded(ACCOUNT));
    return { backend, store, sync, sets };
}

const moved = {
    workspaces: JSON.stringify({
        workspaces: [
            { id: DEFAULT_ID, name: 'Chats', filter: { auto: 'default' }, ts: 1 },
            { id: 't0c0ffee0', name: 'Work', filter: { chats: ['bob@another.im'], symbol: '⚙', color: 'orange' }, ts: T - 5_000_000 },
        ],
        removed: [],
        gone: [],
    }),
    [`pins/${BOB}`]: JSON.stringify([{ id: 'old-pin', at: 100 }]),
    chatstyle: JSON.stringify({ color: '#aa3355', label: 'Work account' }),
};

describe('before libtacky moved the older nodes into the store', () => {
    it('writes no moved key: the workspaces, a pin, a chat style, the account label wait, said so', async () => {
        const { store, sync, sets } = await moving();
        expect(sync.migrated(ACCOUNT)).toBe(false);
        const t = tags(store);
        // The windows are this installation's: there, the main one alone, while 0.9's list is awaited.
        expect(t.loaded).toBe(true);
        expect(t.moving).toBe(true);
        expect(workspaces(store).moving).toBe(true);
        expect(t.list.map((w) => w.name)).toEqual(['Chats']);
        await expect(sync.set(ACCOUNT, 'pins/x@y', [])).rejects.toBeInstanceOf(MovingError);
        const row = { id: 'm1', server_id: 's1', timestamp: 200 } as unknown as Message;
        await expect(pins(store).pin(ACCOUNT, BOB, row)).rejects.toBeInstanceOf(MovingError);
        expect(await chatStyles(store).setLook(ACCOUNT, BOB, 'default')).toBe(new MovingError().message);
        expect(await setAccountLabel(store, ACCOUNT, 'Mine')).toBe(new MovingError().message);
        // A draft is no moved key: words typed here are newer than a moved draft.
        await sync.set(ACCOUNT, `draft/${BOB}`, { text: 'hi' });
        expect(sets).toEqual([`draft/${BOB}`]);
        expect(sync.get(ACCOUNT, 'chatstyle')).toBeUndefined();
    });

    it('once moved, the moved values show and a write goes out over them', async () => {
        const { backend, store, sync, sets } = await moving();
        const t = tags(store);
        await backend.request('mock', 'syncMove', { acc: ACCOUNT, entries: moved, ts: T - 5_000_000 });
        await waitUntil(() => t.list.length === 2);
        expect(sync.migrated(ACCOUNT)).toBe(true);
        expect(t.moving).toBe(false);
        expect(t.list.map((w) => w.name)).toEqual(['Chats', 'Work']);
        expect(sync.json(ACCOUNT, `pins/${BOB}`)).toEqual([{ id: 'old-pin', at: 100 }]);
        expect(chatStyles(store).own(ACCOUNT, null)?.label).toBe('Work account');
        // Now a change is the user's on top of the brought list, kept here, the store's list left as moved.
        await t.save({ name: 'Home', filter: { symbol: '⌂' } });
        expect(t.list.map((w) => w.name)).toEqual(['Chats', 'Work', 'Home']);
        expect(sets).not.toContain('workspaces');
        expect(sync.json<{ workspaces: Array<{ name: string }> }>(ACCOUNT, 'workspaces')!.workspaces.map((w) => w.name)).toEqual(['Chats', 'Work']);
        const row = { id: 'm1', server_id: 's1', timestamp: 200 } as unknown as Message;
        await pins(store).pin(ACCOUNT, BOB, row);
        expect(sync.json<Array<{ id: string }>>(ACCOUNT, `pins/${BOB}`)!.map((p) => p.id)).toEqual(['old-pin', 's1']);
        expect(await setAccountLabel(store, ACCOUNT, 'Mine')).toBe('');
        expect(chatStyles(store).own(ACCOUNT, null)).toMatchObject({ color: '#aa3355', label: 'Mine' });
    });
});

describe("an older version's per-installation workspace keys (C-M1)", () => {
    it('are folded into the windows brought from the moved list', async () => {
        const settings = { [TAG_ONLINE]: JSON.stringify(['t0c0ffee0']), [TAG_PICKED_ON]: JSON.stringify({ t0c0ffee0: { chats: { [BOB]: [ACCOUNT] } } }) };
        const { backend, store } = await moving(settings);
        const t = tags(store);
        await store.settings.read(TAG_ONLINE);
        await store.settings.read(TAG_PICKED_ON);
        await backend.request('mock', 'syncMove', { acc: ACCOUNT, entries: moved, ts: T - 5_000_000 });
        await waitUntil(() => t.list.some((w) => w.id === 't0c0ffee0'));
        const work = t.list.find((w) => w.id === 't0c0ffee0')!;
        expect(work.filter.online).toBe(true);
        expect(work.filter.chat_accounts).toEqual({ [BOB]: [ACCOUNT] });
    });
});
