// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ChatEntry } from '../src/protocol/model.js';
import { chatActions } from '../src/state/chat-actions.js';
import { Store } from '../src/state/store.js';
import { remove } from '../src/views/contact-edits.js';
import { removeBookmark } from '../src/views/bookmark-pages.js';
import { fakeBackend, flush } from './fake-transport.js';

/*
 * Remove contact… / Remove bookmark… close the chat too (the user,
 * 2026-11-28: "remove from roster button should also close the chat"),
 * the view moving on to the next row as Close chat moves it.
 */

const ACC = 'ann@another.im';

function chat(over: Partial<ChatEntry> & Pick<ChatEntry, 'jid'>): ChatEntry {
    return { groupchat: false, autojoin: false, last_activity: 0, unread: 0, unread_mentions: 0, approved: true, groups: [], ...over };
}

const ROWS = () => [
    chat({ jid: 'a@x', name: 'Ann', source: 'roster', last_activity: 4 }),
    chat({ jid: 'r@muc.x?join', name: 'Room', groupchat: true, source: 'bookmarks', autojoin: true, room_state: 'joined', last_activity: 3 }),
    chat({ jid: 'b@x', name: 'Bob', source: 'roster', last_activity: 2 }),
    chat({ jid: ACC, self: true, last_activity: 1 }),
];

async function seeded(chats: ChatEntry[] = ROWS()) {
    const { transport, backend } = await fakeBackend();
    const store = new Store(backend);
    const begun = store.begin();
    transport.answer('storage', 'status', 'plaintext');
    await flush();
    transport.answerSettings();
    await flush();
    transport.answer('audio', 'engine', 'native');
    await flush();
    transport.answer('account', 'list', [ACC]);
    await flush();
    transport.answer('chatlist', 'get', chats as never);
    transport.answer('roster', 'get', []);
    await flush();
    transport.answer('calls', 'list', []);
    await begun;
    transport.sent = [];
    const openChat = vi.spyOn(store, 'openChat').mockResolvedValue();
    const at = (jid: string) => vi.spyOn(store, 'state', 'get').mockReturnValue({ ...store.state, openChat: jid });
    const closes = () => transport.calls('chatlist', 'close').map(([x]) => (x as { jid: string }).jid);
    const yes = async () => {
        await flush();
        const d = store.ui.state.dialog;
        if (d?.type === 'confirm') d.resolve(true);
        await flush();
    };
    return { transport, store, openChat, at, closes, yes };
}

describe('Remove… closes the chat', () => {
    afterEach(() => vi.restoreAllMocks());

    it('removeContactAndClose removes the roster item and closes its chat, the view on to the next row', async () => {
        const { transport, openChat, at, closes, store } = await seeded();
        at('a@x');
        chatActions(store).removeContactAndClose(ACC, 'a@x');
        expect(transport.calls('roster', 'remove').map(([x]) => x)).toEqual([{ acc: ACC, jid: 'a@x' }]);
        expect(closes()).toEqual(['a@x']);
        expect(openChat).toHaveBeenLastCalledWith('r@muc.x?join', ACC);
    });

    it("removeBookmarkAndClose closes the room's own row, from the bare room or the row's JID", async () => {
        const { transport, openChat, at, closes, store } = await seeded();
        at('r@muc.x?join');
        chatActions(store).removeBookmarkAndClose(ACC, 'r@muc.x');
        expect(transport.calls('bookmarks', 'remove').map(([x]) => x)).toEqual([{ acc: ACC, jid: 'r@muc.x' }]);
        expect(closes()).toEqual(['r@muc.x?join']);
        expect(openChat).toHaveBeenLastCalledWith('b@x', ACC);
        transport.sent = [];
        chatActions(store).removeBookmarkAndClose(ACC, 'r@muc.x?join');
        expect(closes()).toEqual(['r@muc.x?join']);
    });

    it('several at once (follow off): each closed once, no next chat opened', async () => {
        const { openChat, at, closes, store } = await seeded();
        const shut = vi.spyOn(store, 'closeChat');
        at('a@x');
        chatActions(store).removeContactAndClose(ACC, 'a@x', false);
        chatActions(store).removeContactAndClose(ACC, 'b@x', false);
        expect(closes()).toEqual(['a@x', 'b@x']);
        expect(openChat).not.toHaveBeenCalled();
        expect(shut).toHaveBeenCalledTimes(1);
    });

    it('never closes the self chat', async () => {
        const { closes, store } = await seeded();
        chatActions(store).removeContactAndClose(ACC, ACC);
        expect(closes()).toEqual([]);
    });

    it("the row menu's Remove… (contact-edits) closes a contact's and a room's chat once confirmed", async () => {
        const { at, closes, openChat, store, yes, transport } = await seeded();
        at('b@x');
        const going = remove(store, ACC, store.state.chats.find((c) => c.jid === 'b@x')!);
        await yes();
        await going;
        expect(transport.calls('roster', 'remove')).toHaveLength(1);
        expect(closes()).toEqual(['b@x']);
        expect(openChat).toHaveBeenLastCalledWith(ACC, ACC);
        transport.sent = [];
        const room = remove(store, ACC, store.state.chats.find((c) => c.groupchat)!);
        await yes();
        await room;
        expect(transport.calls('bookmarks', 'remove')).toHaveLength(1);
        expect(closes()).toEqual(['r@muc.x?join']);
    });

    it('cancelled, nothing is removed or closed', async () => {
        const { closes, store, transport } = await seeded();
        const going = remove(store, ACC, store.state.chats[0]!);
        await flush();
        const d = store.ui.state.dialog;
        if (d?.type === 'confirm') d.resolve(false);
        await going;
        expect(transport.calls('roster', 'remove')).toEqual([]);
        expect(closes()).toEqual([]);
    });

    it("Contacts' Remove bookmark… (bookmark-pages) closes the room's chat", async () => {
        const { closes, store, yes, transport } = await seeded();
        const going = removeBookmark(store, ACC, { jid: 'r@muc.x' });
        await yes();
        expect(await going).toBe(true);
        expect(transport.calls('bookmarks', 'remove').map(([x]) => x)).toEqual([{ acc: ACC, jid: 'r@muc.x' }]);
        expect(closes()).toEqual(['r@muc.x?join']);
    });
});
