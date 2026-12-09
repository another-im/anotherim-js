// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { drafts } from '../src/state/drafts.js';
import { flush } from './fake-transport.js';
import { chatRow, seededStore } from './seeded-store.js';

/*
 * A room's private chat follows its occupant to a new nick (libtacky 1.3.9,
 * `chatlist <Moved>`; the owner's report of 2026-12-09: a private message
 * after a nick change opened a new chat). The list keeps one chat, the open
 * chat and its draft go on under the new JID.
 */

const ACC = 'ann@another.im';
const ROOM = 'room@muc.another.im';
const OLD = `${ROOM}/bob`;
const NEW = `${ROOM}/robert`;

const rows = () => [
    chatRow({ jid: `${ROOM}?join`, name: 'Room', groupchat: true, last_activity: 5 }),
    chatRow({ jid: OLD, name: 'bob', kind: 'pm', last_activity: 4 } as never),
    chatRow({ jid: 'a@x', name: 'Ann', last_activity: 3 }),
];

/** What libtacky says for a nick change: <Moved>, then the rows. */
function moved(transport: Awaited<ReturnType<typeof seededStore>>['transport']) {
    transport.event('chatlist', 'Moved', { acc: ACC, from: OLD, to: NEW });
    transport.event('chatlist', 'Remove', { acc: ACC, jid: OLD });
    transport.event('chatlist', 'Item', { acc: ACC, item: chatRow({ jid: NEW, name: 'robert', kind: 'pm', last_activity: 6 } as never) as never });
}

describe('a private chat across a nick change', () => {
    afterEach(() => vi.restoreAllMocks());

    it('the list shows one chat, under the new nick', async () => {
        const { transport, store } = await seededStore({ [ACC]: rows() });
        moved(transport);
        await flush();
        const pms = store.state.chats.filter((c) => c.jid.startsWith(`${ROOM}/`));
        expect(pms.map((c) => [c.jid, c.name])).toEqual([[NEW, 'robert']]);
        expect(store.state.chats).toHaveLength(3);
    });

    it('the open chat goes on under the new JID', async () => {
        const { transport, store } = await seededStore({ [ACC]: rows() });
        void store.openChat(OLD, ACC).catch(() => {});
        await flush();
        expect(store.state.openChat).toBe(OLD);
        const open = vi.spyOn(store, 'openChat').mockResolvedValue();
        transport.event('chatlist', 'Moved', { acc: ACC, from: OLD, to: NEW });
        await flush();
        expect(open).toHaveBeenCalledWith(NEW, ACC);
    });

    it('another chat on screen stays open', async () => {
        const { transport, store } = await seededStore({ [ACC]: rows() });
        void store.openChat('a@x', ACC).catch(() => {});
        await flush();
        const open = vi.spyOn(store, 'openChat').mockResolvedValue();
        transport.event('chatlist', 'Moved', { acc: ACC, from: OLD, to: NEW });
        await flush();
        expect(open).not.toHaveBeenCalled();
    });

    it('the draft goes with the chat', async () => {
        const { transport, store } = await seededStore({ [ACC]: rows() });
        const d = drafts(store);
        d.setText(ACC, OLD, 'half a thought');
        moved(transport);
        await flush();
        expect(d.get(ACC, NEW).text).toBe('half a thought');
        expect(d.get(ACC, OLD).text).toBe('');
    });

    it("a draft the new JID holds already is kept, the moved one dropped", async () => {
        const { transport, store } = await seededStore({ [ACC]: rows() });
        const d = drafts(store);
        d.setText(ACC, OLD, 'old words');
        d.setText(ACC, NEW, 'new words');
        moved(transport);
        await flush();
        expect(d.get(ACC, NEW).text).toBe('new words');
        expect(d.get(ACC, OLD).text).toBe('');
    });
});
