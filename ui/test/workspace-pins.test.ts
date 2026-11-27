// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import type { TagFilter } from '../src/protocol/generated/api.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { chatActions } from '../src/state/chat-actions.js';
import { chatlistView } from '../src/state/chatlist-view.js';
import { Store } from '../src/state/store.js';
import { tags } from '../src/state/tags.js';
import { pinKey, workspaces } from '../src/state/workspaces.js';
import { pinEntry } from '../src/views/contacts.js';
import '../src/views/features.js';
import { waitUntil } from './timing.js';

/*
 * Pins per workspace (the user's choices, 2026-11-23): each workspace has
 * its own pinned chats and order, synced with its record (libtacky's
 * TagFilter.pins, `workspaces pin`/`unpin`/`move`, 1.3.0-rc1); every pin
 * of before is a pin of every workspace that shows its chat, in the same
 * order; the account's own list (`chatlist`) is left as it was, for older
 * devices.
 */

const ACC = 'ann@another.im';
const PAVEL = 'pavel@another.im';
const MIRA = 'mira@example.org';
const NADIA = 'nadia@example.org';

afterEach(() => {
    document.body.replaceChildren();
    localStorage.clear();
    vi.restoreAllMocks();
});

/** The mock with All chats (every chat) and Work (the room and Nadia), Pavel then Nadia pinned in the account's list before. */
async function world() {
    const transport = new MockTransport({ autoScript: false });
    const backend = new Backend(transport, { timeoutMs: 4000 });
    await backend.start();
    await backend.request('mock', 'workspaces', { names: ['All chats', 'Work'] });
    const store = new Store(backend);
    await store.begin();
    await waitUntil(() => tags(store).loaded && [PAVEL, MIRA, NADIA].every((j) => store.state.chats.some((c) => c.jid === j)));
    await backend.request('chatlist', 'pin', { acc: ACC, jid: PAVEL });
    await backend.request('chatlist', 'pin', { acc: ACC, jid: NADIA });
    await waitUntil(() => store.state.chats.find((c) => c.jid === NADIA)?.pinned === 2);
    const ws = workspaces(store);
    const every = () => ws.list.find((w) => w.name === 'All chats')!;
    const work = () => ws.list.find((w) => w.name === 'Work')!;
    return { backend, store, ws, every, work };
}

/** The pinned rows the list draws for the workspace in front, by place. */
function pinned(store: Store): string[] {
    return chatActions(store)
        .chats(store.state.chats, ACC)
        .filter((c) => (c.pinned ?? 0) > 0)
        .map((c) => `${c.pinned} ${c.jid}`);
}

/** The account's own list, as the rows carry it (what an older device draws). */
function accountPins(store: Store): string[] {
    return store.state.chats
        .filter((c) => (c.pinned ?? 0) > 0)
        .sort((a, b) => a.pinned! - b.pinned!)
        .map((c) => c.jid);
}

describe('pins, each workspace its own', () => {
    it('the pins of before are every workspace\'s that shows the chat, in their order', async () => {
        const { store, ws, every, work } = await world();
        ws.select(every().id);
        expect(pinned(store)).toEqual([`1 ${PAVEL}`, `2 ${NADIA}`]);
        ws.select(work().id);
        expect(pinned(store)).toEqual([`1 ${NADIA}`]);
        // Neither has a list of its own yet.
        expect(every().filter.pins).toBeUndefined();
    });

    it('a pin, an unpin and a move in the workspace in front change its pins alone: not the other workspace\'s, not the account\'s list', async () => {
        const { store, ws, every, work } = await world();
        ws.select(every().id);
        const a = chatActions(store);
        a.pin(ACC, MIRA);
        await waitUntil(() => (every().filter.pins ?? []).length === 3);
        expect(pinned(store)).toEqual([`1 ${PAVEL}`, `2 ${NADIA}`, `3 ${MIRA}`]);
        a.move(ACC, MIRA, 1);
        await waitUntil(() => every().filter.pins?.[0]?.jid === MIRA);
        expect(pinned(store)).toEqual([`1 ${MIRA}`, `2 ${PAVEL}`, `3 ${NADIA}`]);
        // Work still shows the account's list of its chats; the account's list is as it was.
        expect(work().filter.pins).toBeUndefined();
        expect(accountPins(store)).toEqual([PAVEL, NADIA]);
        ws.select(work().id);
        a.unpin(ACC, NADIA);
        await waitUntil(() => Array.isArray(work().filter.pins));
        expect(work().filter.pins).toEqual([]);
        expect(pinned(store)).toEqual([]);
        // Nadia stays pinned in All chats and in the account's list.
        expect(every().filter.pins!.map((p) => p.jid)).toEqual([MIRA, PAVEL, NADIA]);
        expect(accountPins(store)).toEqual([PAVEL, NADIA]);
    });

    it("the chat menu's Pin chat / Unpin chat follows the workspace in front", async () => {
        const { store, ws, every, work } = await world();
        const nadia = store.state.chats.find((c) => c.jid === NADIA)!;
        ws.select(work().id);
        expect(pinEntry(ACC, nadia, store).label).toBe('Unpin chat');
        pinEntry(ACC, nadia, store).run!();
        await waitUntil(() => Array.isArray(work().filter.pins));
        expect(pinEntry(ACC, store.state.chats.find((c) => c.jid === NADIA)!, store).label).toBe('Pin chat');
        ws.select(every().id);
        expect(pinEntry(ACC, store.state.chats.find((c) => c.jid === NADIA)!, store).label).toBe('Unpin chat');
    });

    it('with Workspaces off the list and the verbs are Chats\' (Default\'s) own; the account\'s list and the other workspaces stay', async () => {
        const { store, ws, every } = await world();
        ws.select(every().id);
        await ws.setEnabled(false);
        expect(chatActions(store).pinWorkspace()?.isDefault).toBe(true);
        expect(chatlistView(store).workspacesShown).toBe(false);
        chatActions(store).pin(ACC, MIRA);
        const chats = () => ws.list.find((w) => w.isDefault)!;
        await waitUntil(() => Array.isArray(chats().filter.pins) && chats().filter.pins!.length === 3);
        expect(chats().filter.pins!.map((p) => p.jid)).toEqual([PAVEL, NADIA, MIRA]);
        expect(accountPins(store)).toEqual([PAVEL, NADIA]);
        expect(every().filter.pins).toBeUndefined();
    });

    it("set keeps the workspace's pins whatever the editor sends", async () => {
        const { store, ws, every } = await world();
        ws.select(every().id);
        chatActions(store).unpin(ACC, PAVEL);
        await waitUntil(() => every().filter.pins?.length === 1);
        const w = every();
        await tags(store).save({ id: w.id, name: 'All of it', filter: { ...w.filter, pins: [] } as TagFilter });
        expect(ws.list.find((x) => x.id === w.id)!.filter.pins!.map((p) => p.jid)).toEqual([NADIA]);
    });

    it('pin keys as libtacky compares them: the account and the bare part lowercased, a nick as it is, ?join kept', () => {
        expect(pinKey('Ann@Another.IM/x', 'Room@MUC.example?join')).toBe('ann@another.im\nroom@muc.example?join');
        expect(pinKey(ACC, 'Room@MUC.example/Big Nick')).toBe('ann@another.im\nroom@muc.example/Big Nick');
    });
});
