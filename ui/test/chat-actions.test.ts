// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ChatEntry } from '../src/protocol/model.js';
import { CHATS } from '../src/protocol/mock/fixtures.js';
import { byName, chatActions, roomStatusLine } from '../src/state/chat-actions.js';
import { Store } from '../src/state/store.js';
import { menuItems } from '../src/views/menus.js';
import '../src/views/common-actions.js';
import '../src/views/contacts.js';
import '../src/views/chat-list.js';
import { fakeBackend, flush } from './fake-transport.js';

const ACC = 'ann@another.im';

function chat(over: Partial<ChatEntry> & Pick<ChatEntry, 'jid'>): ChatEntry {
    return {
        groupchat: false,
        autojoin: false,
        last_activity: 0,
        unread: 0,
        unread_mentions: 0,
        approved: true,
        groups: [],
        ...over,
    };
}

/** A store whose active account is ACC and whose list holds `chats`. */
async function seeded(chats: ChatEntry[] = CHATS) {
    const { transport, backend } = await fakeBackend();
    const store = new Store(backend);
    const begun = store.begin();
    transport.answer('storage', 'status', 'plaintext');
    await flush();
    for (const [, token] of transport.calls('setting', 'get')) transport.deliver(['result', token!, '']);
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
    return { transport, backend, store };
}

describe('ChatActions', () => {
    it('sends every edit as a notify, byte for byte as ChatListModel does', async () => {
        const { transport, store } = await seeded();
        const a = chatActions(store);
        a.addContact(ACC, 'reed@example.net');
        a.addContact(ACC, 'reed@example.net', 'Reed');
        a.renameContact(ACC, 'pavel@another.im', 'Pasha');
        a.removeContact(ACC, 'pavel@another.im');
        a.joinRoom(ACC, 'r@muc.x');
        a.joinRoom(ACC, 'r@muc.x', 'ann', 'pw');
        a.leaveRoom(ACC, 'r@muc.x?join');
        a.forceJoin(ACC, 'r@muc.x?join');
        a.renameBookmark(ACC, 'r@muc.x?join', 'Room');
        a.removeBookmark(ACC, 'r@muc.x?join');
        a.addContact(ACC, '');
        expect(transport.sent).toEqual([
            ['roster', 'add', { acc: ACC, jid: 'reed@example.net' }],
            ['roster', 'add', { acc: ACC, jid: 'reed@example.net', name: 'Reed' }],
            ['roster', 'item', { acc: ACC, jid: 'pavel@another.im', name: 'Pasha' }],
            ['roster', 'remove', { acc: ACC, jid: 'pavel@another.im' }],
            ['bookmarks', 'item', { acc: ACC, jid: 'r@muc.x', autojoin: 1 }],
            ['bookmarks', 'item', { acc: ACC, jid: 'r@muc.x', autojoin: 1, nick: 'ann', password: 'pw' }],
            ['bookmarks', 'leave', { acc: ACC, jid: 'r@muc.x?join' }],
            ['bookmarks', 'forceJoin', { acc: ACC, jid: 'r@muc.x?join' }],
            ['bookmarks', 'item', { acc: ACC, jid: 'r@muc.x?join', name: 'Room' }],
            ['bookmarks', 'remove', { acc: ACC, jid: 'r@muc.x?join' }],
        ]);
    });

    it('refreshes as a re-ask: roster, bookmarks, then the list', async () => {
        const { transport, store } = await seeded();
        const done = chatActions(store).reload(ACC);
        expect(transport.sent.map((f) => `${f[0]}.${f[1]}`)).toEqual([
            'roster.request',
            'bookmarks.request',
            'chatlist.get',
        ]);
        transport.answer('chatlist', 'get', [CHATS[2]] as never);
        await done;
        expect(store.state.chats.map((c) => c.jid)).toEqual([CHATS[2]!.jid]);
    });

    it('sorts by name without case, falling back to the JID, the JID breaking ties', () => {
        const rows = [
            chat({ jid: 'b@x', name: 'bob' }),
            chat({ jid: 'z@x' }),
            chat({ jid: 'a2@x', name: 'Alice' }),
            chat({ jid: 'a1@x', name: 'alice' }),
        ];
        expect([...rows].sort(byName).map((c) => c.jid)).toEqual(['a1@x', 'a2@x', 'b@x', 'z@x']);
    });

    it('words a room\'s status the way the row menu does', () => {
        const room = chat({ jid: 'r@x?join', groupchat: true });
        expect(roomStatusLine({ ...room, room_state: 'error', room_reason: 'banned' })).toBe('Join failed: banned');
        expect(roomStatusLine({ ...room, room_state: 'error' })).toBe('Join failed');
        expect(roomStatusLine({ ...room, room_state: 'joining' })).toBe('Joining…');
        expect(roomStatusLine({ ...room, room_state: 'disconnected' })).toBe('Not connected');
        expect(roomStatusLine({ ...room, room_state: 'joined' })).toBe('');
        expect(roomStatusLine(chat({ jid: 'a@x', room_state: 'error' }))).toBe('');
    });
});

describe('the store and chatlist events', () => {
    it('drops a row on <Remove> and re-reads the list on <Changed>', async () => {
        const { transport, store } = await seeded();
        transport.event('chatlist', 'Remove', { acc: ACC, jid: 'mira@example.org' });
        expect(store.state.chats.map((c) => c.jid)).not.toContain('mira@example.org');
        transport.event('chatlist', 'Remove', { acc: 'other@x', jid: 'pavel@another.im' });
        expect(store.state.chats.map((c) => c.jid)).toContain('pavel@another.im');
        transport.event('chatlist', 'Changed', { acc: ACC });
        expect(transport.calls('chatlist', 'get')).toEqual([[{ acc: ACC }, expect.any(Number)]]);
        transport.answer('chatlist', 'get', CHATS as never);
        await flush();
        expect(store.state.chats).toHaveLength(CHATS.length);
    });
});

describe('the row menu', () => {
    afterEach(() => vi.restoreAllMocks());

    const labels = (store: Store, c: ChatEntry) => menuItems('chat-row', { acc: ACC, chat: c }, store).map((i) => i.label);

    it('offers a contact the contact verbs and a stranger the way in', async () => {
        const { store } = await seeded();
        expect(labels(store, chat({ jid: 'p@x', source: 'roster', callable: true }))).toEqual([
            'Open chat',
            'Start call',
            'Pin chat',
            'Mute…',
            'Rename…',
            'Remove…',
            'Refresh avatar',
            'Copy address',
        ]);
        expect(labels(store, chat({ jid: 'p@x', source: 'free', callable: true }))).toEqual([
            'Open chat',
            'Start call',
            'Pin chat',
            'Mute…',
            'Add to contacts',
            'Refresh avatar',
            'Copy address',
        ]);
    });

    // A peer none of whose online resources can take a call -- a text-only
    // client, nothing online, an older backend that sends no `callable` -- is
    // not offered one that would ring out unanswered.
    it('withholds the call from a contact who cannot take one', async () => {
        const { store } = await seeded();
        expect(labels(store, chat({ jid: 'p@x', source: 'roster', callable: false }))).not.toContain('Start call');
        expect(labels(store, chat({ jid: 'p@x', source: 'roster' }))).not.toContain('Start call');
        expect(labels(store, chat({ jid: 'p@x', source: 'roster', callable: true }))).toContain('Start call');
    });

    it('offers a room the bookmark verbs, with Join ticked when it autojoins', async () => {
        const { store } = await seeded();
        const room = chat({ jid: 'r@x?join', groupchat: true, autojoin: true, source: 'bookmarks' });
        expect(labels(store, room)).toEqual([
            'Open chat',
            'Pin chat',
            'Mute…',
            'Join',
            'Force join request',
            'Edit name…',
            'Remove bookmark…',
            'Refresh avatar',
            'Copy address',
        ]);
        const items = menuItems('chat-row', { acc: ACC, chat: room }, store);
        expect(items.find((i) => i.label === 'Join')?.icon).toBe('check');
    });

    it('leaves a ticked room, and joins an unticked one', async () => {
        const { transport, store } = await seeded();
        const room = chat({ jid: 'r@x?join', groupchat: true, autojoin: true });
        menuItems('chat-row', { acc: ACC, chat: room }, store).find((i) => i.label === 'Join')!.run();
        menuItems('chat-row', { acc: ACC, chat: { ...room, autojoin: false } }, store)
            .find((i) => i.label === 'Join')!
            .run();
        expect(transport.sent).toEqual([
            ['bookmarks', 'leave', { acc: ACC, jid: 'r@x?join' }],
            ['bookmarks', 'item', { acc: ACC, jid: 'r@x?join', autojoin: 1 }],
        ]);
    });

    it('renames through the prompt, and sends nothing for a blank or unchanged answer', async () => {
        const { transport, store } = await seeded();
        const c = chat({ jid: 'p@x', name: 'Pavel', source: 'roster' });
        const rename = () => menuItems('chat-row', { acc: ACC, chat: c }, store).find((i) => i.label === 'Rename…')!;
        for (const answer of ['Pasha', '', 'Pavel', null]) {
            rename().run();
            const d = store.ui.state.dialog;
            expect(d?.type).toBe('prompt');
            if (d?.type === 'prompt') {
                expect(d.value).toBe('Pavel');
                d.resolve(answer);
            }
            await flush();
        }
        expect(transport.sent).toEqual([['roster', 'item', { acc: ACC, jid: 'p@x', name: 'Pasha' }]]);
    });

    it('removes a bookmark only once it is confirmed', async () => {
        const { transport, store } = await seeded();
        const room = chat({ jid: 'r@x?join', groupchat: true });
        const item = () => menuItems('chat-row', { acc: ACC, chat: room }, store).find((i) => i.danger)!;
        item().run();
        const d = store.ui.state.dialog;
        expect(d?.type === 'confirm' && d.text).toBe('Remove the bookmark for r@x?');
        if (d?.type === 'confirm') d.resolve(false);
        await flush();
        item().run();
        const d2 = store.ui.state.dialog;
        if (d2?.type === 'confirm') d2.resolve(true);
        await flush();
        expect(transport.sent).toEqual([['bookmarks', 'remove', { acc: ACC, jid: 'r@x?join' }]]);
    });

    it('starts a call and opens the chat through the store', async () => {
        const { store } = await seeded();
        const call = vi.spyOn(store, 'startCall').mockImplementation(() => {});
        const open = vi.spyOn(store, 'openChat').mockResolvedValue();
        const items = menuItems('chat-row', { acc: ACC, chat: chat({ jid: 'p@x', source: 'roster', callable: true }) }, store);
        items.find((i) => i.label === 'Start call')!.run();
        items.find((i) => i.label === 'Open chat')!.run();
        expect(call).toHaveBeenCalledWith('p@x');
        expect(open).toHaveBeenCalledWith('p@x');
    });
});

describe('the app menu', () => {
    it('ticks the sort in force and switches it', async () => {
        const { store } = await seeded();
        const items = () => menuItems('app', {}, store);
        expect(items().find((i) => i.label === 'Sort by activity')?.icon).toBe('check');
        items().find((i) => i.label === 'Sort by name')!.run();
        expect(chatActions(store).sort).toBe('name');
        expect(items().find((i) => i.label === 'Sort by name')?.icon).toBe('check');
        expect(items().find((i) => i.label === 'Sort by activity')?.icon).toBeUndefined();
    });
});

describe('<aim-chat-list> with a store', () => {
    async function list(chats: ChatEntry[]) {
        const { transport, store } = await seeded(chats);
        const el = document.createElement('aim-chat-list');
        el.store = store;
        el.acc = ACC;
        el.chats = store.state.chats;
        document.body.appendChild(el);
        await el.updateComplete;
        return { el, store, transport };
    }

    const names = (el: HTMLElement) => [...el.shadowRoot!.querySelectorAll('.name')].map((n) => n.textContent?.trim());

    it('colours a room by its join and follows the sort', async () => {
        const { el, store } = await list([
            chat({ jid: 'z@x', name: 'Zed', last_activity: 3 }),
            chat({ jid: 'r@x?join', name: 'Room', groupchat: true, room_state: 'joining', last_activity: 2 }),
            chat({ jid: 'a@x', name: 'Ann', last_activity: 1 }),
        ]);
        expect(names(el)).toEqual(['Zed', 'Room', 'Ann']);
        const room = el.shadowRoot!.querySelectorAll('.name')[1]!;
        expect(room.classList.contains('name--joining')).toBe(true);
        chatActions(store).setSort('name');
        await el.updateComplete;
        expect(names(el)).toEqual(['Ann', 'Room', 'Zed']);
        el.remove();
    });

    it('clears the filter on Esc', async () => {
        const { el } = await list(CHATS);
        const input = el.shadowRoot!.querySelector<HTMLInputElement>('#chat-filter')!;
        input.value = 'mira';
        input.dispatchEvent(new Event('input'));
        await el.updateComplete;
        expect(el.shadowRoot!.querySelectorAll('li')).toHaveLength(1);
        input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        await el.updateComplete;
        expect(el.shadowRoot!.querySelectorAll('li')).toHaveLength(CHATS.length);
        el.remove();
    });

    it('opens the row menu on right-click, with the room status under the title', async () => {
        const { el, store } = await list([
            chat({ jid: 'r@x?join', name: 'Room', groupchat: true, room_state: 'error', room_reason: 'gone' }),
        ]);
        el.shadowRoot!.querySelector('li button')!.dispatchEvent(
            new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 5, clientY: 6 }),
        );
        expect(store.ui.state.menu).toMatchObject({ x: 5, y: 6, title: 'Room', subtitle: 'Join failed: gone' });
        el.remove();
    });

    it('opens the same menu on a long press, and the click that ends it opens no chat', async () => {
        const { el, store } = await list([chat({ jid: 'p@x', name: 'Pavel', source: 'roster' })]);
        vi.useFakeTimers();
        let opened = 0;
        el.addEventListener('open-chat', () => opened++);
        const button = el.shadowRoot!.querySelector<HTMLButtonElement>('li button')!;
        button.dispatchEvent(new PointerEvent('pointerdown', { pointerType: 'touch', clientX: 10, clientY: 10 }));
        vi.advanceTimersByTime(600);
        expect(store.ui.state.menu?.title).toBe('Pavel');
        button.dispatchEvent(new PointerEvent('pointerup', { pointerType: 'touch' }));
        button.click();
        expect(opened).toBe(0);
        button.click();
        expect(opened).toBe(1);

        // A finger that moves is scrolling, not holding.
        store.ui.closeMenu();
        button.dispatchEvent(new PointerEvent('pointerdown', { pointerType: 'touch', clientX: 10, clientY: 10 }));
        button.dispatchEvent(new PointerEvent('pointermove', { pointerType: 'touch', clientX: 10, clientY: 60 }));
        vi.advanceTimersByTime(600);
        expect(store.ui.state.menu).toBeNull();
        vi.useRealTimers();
        el.remove();
    });
});
