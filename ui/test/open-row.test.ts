// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { AimAppShell } from '../src/views/app-shell.js';
import { startResolved } from '../src/state/gateways.js';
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
        // Asked whether the address is a room: a person's answers as an account.
        expect(transport.calls('disco', 'info').at(-1)![0]).toMatchObject({ acc: ACC, jid: NEW });
        transport.answer('disco', 'info', { identities: [{ category: 'account', type: 'registered' }], features: [] });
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
        void startResolved(store, ACC, { kind: 'xmpp', jid: ROOM, gateway: '', label: ROOM, ok: true, error: '' }, { add: true });
        await flush();
        transport.answer('disco', 'info', { identities: [{ category: 'conference', type: 'text', name: 'Discuss' }], features: [] });
        await flush();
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
});
