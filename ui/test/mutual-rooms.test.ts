import { describe, expect, it, vi } from 'vitest';
import type { ChatEntry, Occupant } from '../src/protocol/model.js';
import type { Store } from '../src/state/store.js';
import { MutualRooms } from '../src/state/mutual-rooms.js';

/* The rooms we share with someone, Telegram's "Groups in common" (the user, 2026-11-30). */

const ACC = 'ann@another.im';
const PAVEL = 'pavel@another.im';

function room(jid: string, over: Partial<ChatEntry> = {}): ChatEntry {
    return { jid, name: jid.split('@')[0], groupchat: true, room_state: 'joined', acc: ACC, autojoin: true, unread: 0, unread_mentions: 0, approved: true, groups: [], last_activity: 1, ...over } as ChatEntry;
}

function storeWith(chats: ChatEntry[], people: Record<string, Partial<Occupant>[] | Error>) {
    const ask = vi.fn(async (_acc: string, jid: string) => {
        const p = people[jid];
        if (p instanceof Error) throw p;
        return (p ?? []) as Occupant[];
    });
    const store = { state: { chats, activeAccount: ACC }, api: { mucOccupants: ask } } as unknown as Store;
    return { store, ask };
}

describe('the rooms in common', () => {
    it('are the joined rooms whose occupants name them by address, by name; a room that hides addresses or fails is left out', async () => {
        const { store, ask } = storeWith(
            [
                room('zeta@conference.another.im'),
                room('alpha@conference.another.im'),
                room('anon@conference.another.im'),
                room('gone@conference.another.im'),
                room('left@conference.another.im', { room_state: 'idle' }),
                { jid: 'pavel@another.im', groupchat: false } as ChatEntry,
            ],
            {
                'zeta@conference.another.im': [{ nick: 'pavel', jid: 'Pavel@another.im/phone' }],
                'alpha@conference.another.im': [{ nick: 'pavel', jid: PAVEL }, { nick: 'ann', jid: ACC }],
                'anon@conference.another.im': [{ nick: 'pavel' }],
                'gone@conference.another.im': new Error('remote-server-not-found'),
            },
        );
        const mr = new MutualRooms(store);
        let told = 0;
        mr.subscribe(() => told++);
        expect(mr.rooms(ACC, PAVEL)).toBeNull();
        await vi.waitFor(() => expect(told).toBe(1));
        expect(mr.rooms(ACC, PAVEL)!.map((r) => r.jid)).toEqual(['alpha@conference.another.im', 'zeta@conference.another.im']);
        // The room we are not in is not asked; the answer is kept a while.
        expect(ask.mock.calls.map((c) => c[1])).not.toContain('left@conference.another.im');
        const asked = ask.mock.calls.length;
        mr.rooms(ACC, PAVEL);
        expect(ask.mock.calls.length).toBe(asked);
    });

    // Issue #253 K69: Contact info still listed a room after we left it or removed its bookmark.
    it('drops a room from a kept answer once we leave it or its row goes', async () => {
        const chats = [room('alpha@conference.another.im'), room('beta@conference.another.im'), room('zeta@conference.another.im')];
        const all = Object.fromEntries(chats.map((c) => [c.jid, [{ nick: 'pavel', jid: PAVEL }]]));
        const { store, ask } = storeWith(chats, all);
        const mr = new MutualRooms(store);
        mr.rooms(ACC, PAVEL);
        await vi.waitFor(() => expect(mr.rooms(ACC, PAVEL)).toHaveLength(3));
        const asked = ask.mock.calls.length;
        // Left alpha; beta's bookmark removed (its row gone).
        (store.state as { chats: ChatEntry[] }).chats = [room('alpha@conference.another.im', { room_state: 'idle' }), room('zeta@conference.another.im')];
        expect(mr.rooms(ACC, PAVEL)!.map((r) => r.jid)).toEqual(['zeta@conference.another.im']);
        expect(ask.mock.calls.length).toBe(asked);
        // Out of a room for a moment (a reconnect) and back in: it is in common again, nothing asked anew.
        (store.state as { chats: ChatEntry[] }).chats = [room('alpha@conference.another.im'), room('zeta@conference.another.im')];
        expect(mr.rooms(ACC, PAVEL)!.map((r) => r.jid)).toEqual(['alpha@conference.another.im', 'zeta@conference.another.im']);
        expect(ask.mock.calls.length).toBe(asked);
    });
});
