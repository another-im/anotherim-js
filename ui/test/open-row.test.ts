// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AimAppShell } from '../src/views/app-shell.js';
import { AddressResolver, startResolved } from '../src/state/gateways.js';
import { withOpenRow } from '../src/state/open-row.js';
import { flush } from './fake-transport.js';
import { chatRow, seededStore } from './seeded-store.js';

/*
 * #107: New chat with "Add to my contacts" off started the chat, but
 * libtacky lists a person's chat only once it holds a message or a roster
 * item, so the pane stayed blank and nothing seemed to happen. The shell
 * now draws a row for it until the first message makes it real.
 */

const ACC = 'ann@another.im';
const REED = 'reed@example.net';
const NEW = 'carol@example.org';

afterEach(() => {
    document.body.replaceChildren();
});

describe('a person’s chat opened before it has a row', () => {
    it('opens on its own row when started without adding the contact', async () => {
        const { store, transport } = await seededStore({ [ACC]: [chatRow({ jid: REED })] });
        const shell = new AimAppShell();
        shell.store = store;
        document.body.replaceChildren(shell);
        await shell.updateComplete;
        void startResolved(store, ACC, { kind: 'xmpp', jid: NEW, gateway: '', label: NEW, ok: true, error: '' }, { add: false });
        await flush();
        await shell.updateComplete;
        expect(transport.calls('roster', 'add')).toEqual([]);
        expect(store.state.openChat).toBe(NEW);
        const view = shell.shadowRoot!.querySelector('aim-chat-view')!;
        expect(view.chat?.jid).toBe(NEW);
        expect(view.chat?.acc).toBe(ACC);
        // It is in the list too, as the open chat.
        const list = shell.shadowRoot!.querySelector('aim-chat-list')!;
        expect(list.chats.filter((c) => c.jid === NEW)).toHaveLength(1);
    });

    it('draws no second row for a chat the list has, nor one for a room or a full JID', () => {
        const rows = [chatRow({ jid: REED, acc: ACC })];
        expect(withOpenRow(rows, ACC, REED)).toBe(rows);
        expect(withOpenRow(rows, ACC, 'tea@rooms.example.net?join')).toBe(rows);
        expect(withOpenRow(rows, ACC, 'tea@rooms.example.net/nick')).toBe(rows);
        expect(withOpenRow(rows, ACC, '')).toBe(rows);
        // Reed's chat on another account is not this one's.
        expect(withOpenRow(rows, 'bob@another.im', REED).map((c) => [c.acc, c.jid])).toEqual([
            [ACC, REED],
            ['bob@another.im', REED],
        ]);
    });

    // Lane PW (2026-11-16): a room's address typed in New chat was added as
    // a contact and opened one to one, where the room's CAPTCHA challenges
    // piled up as a person's messages.
    it('joins a room typed as an address as a room, never a contact', async () => {
        const ROOM = 'discuss@conference.another.im';
        const { store, transport } = await seededStore({ [ACC]: [chatRow({ jid: REED })] });
        const resolver = new AddressResolver(store, ACC);
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        try {
            resolver.set(ROOM);
            // Typed and left: the debounced ask goes out.
            vi.advanceTimersByTime(5000);
        } finally {
            vi.useRealTimers();
        }
        await flush();
        transport.answer('gateway', 'resolve', { kind: 'xmpp', jid: ROOM, label: ROOM, ok: true });
        await flush();
        // Asked whether the address is a room: its disco#info names a conference.
        expect(transport.calls('disco', 'info').at(-1)![0]).toMatchObject({ acc: ACC, jid: ROOM });
        transport.answer('disco', 'info', { identities: [{ category: 'conference', type: 'text', name: 'Discuss' }], features: [] });
        await flush();
        const r = resolver.ready()!;
        expect(r.room).toBe(true);
        void startResolved(store, ACC, r, { add: true });
        await flush();
        resolver.dispose();
        expect(transport.calls('roster', 'add')).toEqual([]);
        expect(transport.calls('bookmarks', 'item').at(-1)![0]).toMatchObject({ acc: ACC, jid: ROOM, autojoin: 1 });
        expect(store.state.openChat).toBe(`${ROOM}?join`);
    });

    it('opens a listed room for its bare address, not a person’s chat', async () => {
        const ROOM = 'discuss@conference.another.im';
        const { store } = await seededStore({ [ACC]: [chatRow({ jid: REED }), chatRow({ jid: `${ROOM}?join`, groupchat: true, autojoin: true })] });
        void store.openChat(ROOM, ACC);
        await flush();
        expect(store.state.openChat).toBe(`${ROOM}?join`);
    });

    // The owner, 2026-12-04: a room's address is never a person's chat; the
    // 1:1 row an older build left under it is not listed beside the room.
    it('lists no 1:1 row with the address of a room the account lists, another account\'s kept', async () => {
        const ROOM = 'discuss@conference.another.im';
        const { store } = await seededStore({ [ACC]: [chatRow({ jid: REED }), chatRow({ jid: 'Discuss@Conference.another.im' }), chatRow({ jid: `${ROOM}?join`, groupchat: true, autojoin: true })] });
        expect(store.state.chats.filter((c) => c.acc === ACC).map((c) => c.jid).sort()).toEqual([`${ROOM}?join`, REED].sort());
        // a room's private message stays
        const PM = `${ROOM}/carol`;
        const again = await seededStore({ [ACC]: [chatRow({ jid: PM }), chatRow({ jid: `${ROOM}?join`, groupchat: true })], 'other@example.org': [chatRow({ jid: ROOM })] });
        expect(again.store.state.chats.map((c) => c.jid).sort()).toEqual([`${ROOM}?join`, PM, ROOM].sort());
    });

    // The user, 2026-11-18: a 1:1 row with the room's bare address, holding
    // the room's old words, was opened over the room's own.
    it('opens the room for its bare address over a 1:1 row with that address, and a room’s own chat unlisted as a room', async () => {
        const ROOM = 'discuss@conference.another.im';
        const { store } = await seededStore({ [ACC]: [chatRow({ jid: ROOM }), chatRow({ jid: `${ROOM}?join`, groupchat: true, autojoin: true })] });
        void store.openChat(ROOM, ACC);
        await flush();
        expect(store.state.openChat).toBe(`${ROOM}?join`);
        void store.openChat('lobby@rooms.example.net?join', ACC);
        await flush();
        expect([store.state.openChat, store.history.state.groupchat]).toEqual(['lobby@rooms.example.net?join', true]);
    });
});
