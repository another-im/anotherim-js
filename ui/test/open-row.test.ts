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
});
