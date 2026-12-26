// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import type { ChatEntry } from '../src/protocol/model.js';
import { Store } from '../src/state/store.js';
import { syncStore } from '../src/state/sync.js';
import { tags } from '../src/state/tags.js';
import { workspaceMutes, WORKSPACE_MUTES_KEY } from '../src/state/workspace-mutes.js';
import { workspaces } from '../src/state/workspaces.js';
import { waitUntil } from './timing.js';

/*
 * A workspace set to Off over many chats: each mute is noted in an entry of
 * its own, so all are let go again, and none is made whose note is not kept.
 */

const ACC = 'ann@another.im';
const PREFIX = 'wsmute/';
const running: Backend[] = [];
afterEach(async () => {
    vi.restoreAllMocks();
    for (const b of running.splice(0)) await b.stop();
    localStorage.clear();
});

/** An app with `n` chats of one domain; libtacky's mutes of them are played here, the mock having two dozen. */
async function world(n: number, before?: (sync: ReturnType<typeof syncStore>) => void) {
    const backend = new Backend(new MockTransport({ autoScript: false }), { timeoutMs: 4000 });
    running.push(backend);
    await backend.start();
    const store = new Store(backend);
    await store.begin();
    await waitUntil(() => tags(store).loaded && syncStore(store).synced(ACC));
    const sync = syncStore(store);
    before?.(sync);
    await tags(store).setEnabled(true);
    const like = store.state.chats.find((c) => !c.groupchat && c.last_message)!;
    const jid = (i: number) => `contact.number${i}@conversations.example`;
    const rows = new Map<string, ChatEntry>();
    for (let i = 0; i < n; i++) rows.set(jid(i), { ...like, acc: ACC, jid: jid(i), name: '', muted: 0, muted_until: '', pinned: 0 } as ChatEntry);
    let state = store.state;
    const show = () => void (state = { ...state, chats: [...rows.values()], chatsListed: [ACC] });
    show();
    vi.spyOn(store, 'state', 'get').mockImplementation(() => state);
    const set = (j: string, on: boolean) => {
        rows.set(j, { ...rows.get(j)!, muted: on ? 1 : 0, muted_until: on ? 'never' : '' } as ChatEntry);
        show();
    };
    const mute = vi.spyOn(store.api, 'chatMute').mockImplementation((_a: string, j: string) => set(j, true));
    vi.spyOn(store.api, 'chatUnmute').mockImplementation((_a: string, j: string) => set(j, false));
    const m = workspaceMutes(store);
    const settle = async () => {
        for (let i = 0; i < 4; i++) {
            m.apply();
            await new Promise((r) => setTimeout(r, 60));
        }
    };
    let id = '';
    return {
        store,
        sync,
        jid,
        set,
        mute,
        settle,
        muted: () => [...rows.values()].filter((c) => c.muted).length,
        notes: () => sync.entries(ACC, PREFIX).length,
        map: () => sync.json<Record<string, string>>(ACC, WORKSPACE_MUTES_KEY) ?? null,
        off: async () => {
            id = (await tags(store).save({ name: 'Quiet', filter: { domains: ['conversations.example'], color: 'grey', notify: 'none' } as never })).id;
            await settle();
        },
        back: async () => {
            await workspaces(store).setNotify(workspaces(store).list.find((x) => x.id === id)!, '');
            await settle();
        },
    };
}

describe("a workspace's Off over many chats", () => {
    it.each([3, 500])('%i chats: all muted, each noted, all let go, no note left', async (n) => {
        const w = await world(n);
        await w.off();
        expect([w.muted(), w.notes()]).toEqual([n, n]);
        await w.back();
        expect([w.muted(), w.notes(), w.map()]).toEqual([0, 0, null]);
    }, 30_000);

    it('a chat the person muted before stays muted among them', async () => {
        const w = await world(20);
        w.set(w.jid(7), true);
        await w.off();
        await w.back();
        expect(w.muted()).toBe(1);
    });

    it('a chat whose note the store does not take is not muted, nor asked about again and again', async () => {
        const w = await world(6);
        const real = w.sync.set.bind(w.sync);
        let asked = 0;
        vi.spyOn(w.sync, 'set').mockImplementation((acc, key, value) => {
            if (key !== PREFIX + w.jid(2) || value === null) return real(acc, key, value);
            asked++;
            return Promise.reject(Object.assign(new Error('sync: the store would hold more than 16384 entries'), { code: 'TACKY SYNC FULL' }));
        });
        await w.off();
        expect(w.mute.mock.calls.map(([, j]) => j)).not.toContain(w.jid(2));
        expect([w.muted(), asked]).toEqual([5, 1]);
        await w.back();
        expect(w.muted()).toBe(0);
    });

    it('let go while its note is on its way: not muted after all', async () => {
        const w = await world(2);
        const real = w.sync.set.bind(w.sync);
        let go: () => void = () => undefined;
        const held = new Promise<void>((r) => (go = r));
        vi.spyOn(w.sync, 'set').mockImplementation(async (acc, key, value) => {
            const done = real(acc, key, value);
            if (key.startsWith(PREFIX) && value !== null) await held;
            await done;
        });
        await w.off();
        await w.back();
        go();
        await w.settle();
        expect([w.muted(), w.notes()]).toEqual([0, 0]);
    });
});

describe('beside a version through 0.11, which keeps one value', () => {
    it('a few notes are in its value too, and those it made are let go here', async () => {
        const w = await world(3);
        await w.off();
        expect(w.map()).toEqual({ [w.jid(0)]: 'none', [w.jid(1)]: 'none', [w.jid(2)]: 'none' });
        const old = await world(3, (s) => s.put(ACC, WORKSPACE_MUTES_KEY, { [w.jid(0)]: 'none' }));
        old.set(w.jid(0), true);
        await old.settle();
        expect(old.muted()).toBe(0);
        expect(old.map()).toBeNull();
    });

    it('its word that the person took a chat back holds over our note', async () => {
        const w = await world(3);
        await w.off();
        w.set(w.jid(1), false);
        w.sync.put(ACC, WORKSPACE_MUTES_KEY, { ...w.map(), [w.jid(1)]: 'user' });
        await w.settle();
        expect(w.muted()).toBe(2);
        expect(w.sync.get(ACC, PREFIX + w.jid(1))?.value).toBe('user');
    });

    it('where they are too many, it finds those the person took back alone', async () => {
        const w = await world(500);
        await w.off();
        expect(w.map()).toBeNull();
        w.set(w.jid(9), false);
        await w.settle();
        expect(w.map()).toEqual({ [w.jid(9)]: 'user' });
        expect(w.muted()).toBe(499);
    }, 30_000);
});
