// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ownPresence } from '../src/state/own-presence.js';
import { STATUS_DOTS, showStatusDots } from '../src/state/preferences.js';
import type { Attachment, ChatEntry, Message, RosterItem, Transfer } from '../src/protocol/model.js';
import { CHATS, HISTORY, attachment } from '../src/protocol/mock/fixtures.js';
import { setDraftProbe, USERNAME_ASK_MS, chatActions, isActive, presenceTone, roomStatusLine } from '../src/state/chat-actions.js';
import { byName } from '../src/state/order.js';
import { previewParts, rowStamp, tickStatus } from '../src/views/chat-list.js';
import { Store } from '../src/state/store.js';
import { menuItems } from '../src/views/menus.js';
import '../src/views/common-actions.js';
import '../src/views/contacts.js';
import '../src/views/chat-list.js';
import { chooseDelete, openAttachment } from '../src/views/chat-actions.js';
import '../src/views/chat-keys.js';
import { dispatchShortcut } from '../src/views/shortcuts.js';
import { chatKeys } from '../src/state/keys.js';
import { drafts } from '../src/state/drafts.js';
import { fakeBackend, flush } from './fake-transport.js';
import { dropFileShell, fakeFileShell } from './android-file-shell.js';
import { Attachments } from '../src/state/attachments.js';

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
async function seeded(chats: ChatEntry[] = CHATS, roster: RosterItem[] = []) {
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
    transport.answer('roster', 'get', roster as never);
    await flush();
    transport.answer('calls', 'list', []);
    await begun;
    transport.sent = [];
    return { transport, backend, store };
}

describe('ChatActions', () => {
    it("with no PEP nick sends the vCard's NICKNAME before its full name, as libtacky's own default (RV18 L5)", async () => {
        const { transport, store } = await seeded();
        ownPresence(store).of(ACC);
        transport.answer('nick', 'get', '' as never);
        await flush();
        transport.answer('vcard', 'fetch', { fn: 'Ann Lee', nickname: 'annie' } as never);
        await flush();
        transport.sent = [];
        chatActions(store).addContact(ACC, 'reed@example.net', 'Reed');
        expect(transport.sent).toEqual([['roster', 'add', { acc: ACC, jid: 'reed@example.net', name: 'Reed', nick: 'annie' }]]);
    });

    it("sends our nick with a contact request, as XEP-0172 asks (PA2 M8)", async () => {
        const { transport, store } = await seeded();
        const me = ownPresence(store);
        me.of(ACC);
        transport.answer('nick', 'get', 'Ann' as never);
        await flush();
        transport.sent = [];
        chatActions(store).addContact(ACC, 'reed@example.net', 'Reed');
        expect(transport.sent).toEqual([['roster', 'add', { acc: ACC, jid: 'reed@example.net', name: 'Reed', nick: 'Ann' }]]);
        // Nothing known for another account: no nick, and nothing asked for it.
        transport.sent = [];
        chatActions(store).addContact('other@another.im', 'reed@example.net');
        expect(transport.sent).toEqual([['roster', 'add', { acc: 'other@another.im', jid: 'reed@example.net' }]]);
    });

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
            ['bookmarks', 'force_join', { acc: ACC, jid: 'r@muc.x?join' }],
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
        await Promise.resolve();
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
    /** The labels in their groups, a group ending where a line is drawn. */
    const groups = (store: Store, c: ChatEntry) =>
        menuItems('chat-row', { acc: ACC, chat: c }, store).reduce<string[][]>((out, i, n) => {
            if (n === 0 || i.separator) out.push([]);
            out[out.length - 1]!.push(i.label);
            return out;
        }, []);

    it('offers a contact the contact verbs and a stranger the way in', async () => {
        const { store } = await seeded();
        // #147: frequent first, Remove… last; no Open chat (a click opens it),
        // no Copy address (it is under the menu's title), no Refresh avatar (it
        // is on the person's page, under More; a room's row keeps it, below).
        expect(groups(store, chat({ jid: 'p@x', source: 'roster', callable: true }))).toEqual([
            ['Pin chat', 'Notifications', 'Start call'],
            ['Add to group', 'Select'],
            ['Rename…'],
            ['Close chat', 'Clear history…'],
            ['Remove…'],
        ]);
        expect(groups(store, chat({ jid: 'p@x', source: 'free', callable: true }))).toEqual([
            ['Pin chat', 'Notifications', 'Start call', 'Add to contacts'],
            ['Select'],
            ['Close chat', 'Clear history…'],
        ]);
    });

    /** The levels the Notifications entry opens in the menu's place: label and whether it is the one in force. */
    const levels = (store: Store, c: ChatEntry, menu: 'chat-row' | 'chat-header' = 'chat-row') => {
        store.ui.menu({ x: 10, y: 20, items: menuItems(menu, { acc: ACC, chat: c }, store) });
        const entry = store.ui.state.menu!.items.find((i) => i.label === 'Notifications')!;
        expect(entry.more).toBe(true);
        entry.run();
        const m = store.ui.state.menu!;
        expect([m.x, m.y]).toEqual([10, 20]);
        return m.items;
    };
    const picked = (items: { label: string; checked?: boolean }[]) => items.filter((i) => i.checked).map((i) => i.label);

    it("opens a room's levels, All messages, Mentions only, Quiet and Off…, the one in force checked; a 1:1 chat has no Mentions only", async () => {
        const { store } = await seeded();
        const room = (over: Partial<ChatEntry>) => chat({ jid: 'r@x?join', groupchat: true, source: 'bookmarks', ...over });
        expect(levels(store, room({ notify: 'all' })).map((i) => i.label)).toEqual(['All messages', 'Mentions only', 'Quiet', 'Off…']);
        expect(picked(levels(store, room({ notify: 'all' })))).toEqual(['All messages']);
        expect(picked(levels(store, room({ notify: 'mentions', muted: 1, muted_until: '' })))).toEqual(['Mentions only']);
        expect(picked(levels(store, room({ notify: 'all', quiet: true })))).toEqual(['Quiet']);
        expect(picked(levels(store, room({ notify: 'none', muted: 1, muted_until: 'never' }), 'chat-header'))).toEqual(['Off…']);
        expect(levels(store, chat({ jid: 'p@x', source: 'roster', notify: 'all' })).map((i) => i.label)).toEqual(['All messages', 'Quiet', 'Off…']);
        expect(picked(levels(store, chat({ jid: 'p@x', source: 'roster', notify: 'none', muted: 1, muted_until: 'never' })))).toEqual(['Off…']);
    });

    it('sends each level: every message and quiet as notify set, mentions only too (an unmute leaves a room on every message there), Off… as the mute sheet', async () => {
        const { store, transport } = await seeded();
        const quiet = chat({ jid: 'r@x?join', groupchat: true, source: 'bookmarks', notify: 'mentions', muted: 1, muted_until: '' });
        levels(store, quiet).find((i) => i.label === 'All messages')!.run();
        expect(transport.calls('notify', 'set').at(-1)![0]).toEqual({ acc: ACC, chat: 'r@x?join', muted: '0', quiet: false });
        levels(store, quiet).find((i) => i.label === 'Quiet')!.run();
        expect(transport.calls('notify', 'set').at(-1)![0]).toEqual({ acc: ACC, chat: 'r@x?join', muted: '0', quiet: true });
        levels(store, chat({ jid: 'r@x?join', groupchat: true, source: 'bookmarks', notify: 'all' })).find((i) => i.label === 'Mentions only')!.run();
        expect(transport.calls('notify', 'set').at(-1)![0]).toEqual({ acc: ACC, chat: 'r@x?join', muted: '1', mentions: true, until: '' });
        expect(transport.calls('chats', 'unmute')).toEqual([]);
        levels(store, chat({ jid: 'p@x', source: 'roster', notify: 'none', muted: 1, muted_until: 'never' })).find((i) => i.label === 'All messages')!.run();
        expect(transport.calls('notify', 'set').at(-1)![0]).toEqual({ acc: ACC, chat: 'p@x', muted: '0', quiet: false });
        levels(store, quiet).find((i) => i.label === 'Off…')!.run();
        expect(store.ui.state.sheets.at(-1)).toMatchObject({ kind: 'mute-chat', props: { acc: ACC, jid: 'r@x?join', room: 'off' } });
    });

    it("rings under the row's own account, not the active one (RV18 L4)", async () => {
        const { store } = await seeded();
        const call = vi.spyOn(store, 'startCall').mockImplementation(() => {});
        const other = 'two@another.im';
        const items = menuItems('chat-row', { acc: other, chat: chat({ jid: 'p@x', acc: other, source: 'roster', callable: true }) }, store);
        expect(items.map((i) => i.label)).not.toContain('Open chat');
        items.find((i) => i.label === 'Start call')!.run!();
        expect(call).toHaveBeenCalledWith('p@x', false, other);
    });

    // A peer none of whose online resources can take a call -- a text-only
    // client, nothing online, an older backend that sends no `callable` -- is
    // not offered one that would ring out unanswered.
    it('withholds the call from a contact who cannot take one', async () => {
        const { store } = await seeded();
        // Online and not callable: their devices take no call.
        expect(labels(store, chat({ jid: 'p@x', source: 'roster', callable: false, presence: 'available' }))).not.toContain('Start call');
        expect(labels(store, chat({ jid: 'p@x', source: 'roster', callable: true }))).toContain('Start call');
        // A stranger who is not callable, a bot: nothing to ring.
        expect(labels(store, chat({ jid: 'p@x', source: 'free', callable: false }))).not.toContain('Start call');
        expect(labels(store, chat({ jid: 'p@x', source: 'roster', bot: true }))).not.toContain('Start call');
    });

    // The user, 2026-11-20: "I can't call that appears offline, however I
    // should be able to call with confirmation that it appears to be offline".
    it('offers the call to a contact who appears offline while our account is up, and not while it is down', async () => {
        const { store, transport } = await seeded();
        expect(labels(store, chat({ jid: 'p@x', source: 'roster', callable: false }))).not.toContain('Start call');
        transport.event('conn', 'State', { acc: ACC, state: 'connected' });
        await flush();
        expect(labels(store, chat({ jid: 'p@x', source: 'roster', callable: false }))).toContain('Start call');
        expect(labels(store, chat({ jid: 'p@x', source: 'roster' }))).toContain('Start call');
        // Last known online, not sure yet (state/last-presence.ts): as offline.
        expect(labels(store, chat({ jid: 'p@x', source: 'roster', presence: 'available', presence_stale: true }))).toContain('Start call');
    });

    // The user, 2026-11-27: "too many close buttons". One Join where a Join
    // tick and Force join request were; one way out; Remove bookmark… red (issue #251 K86: the name it has everywhere else).
    it('offers a room we are in its verbs: no Join, Leave and close…, Remove bookmark… last', async () => {
        const { store } = await seeded();
        const room = chat({ jid: 'r@x?join', groupchat: true, autojoin: true, source: 'bookmarks', room_state: 'joined' });
        expect(groups(store, room)).toEqual([
            ['Pin chat', 'Notifications'],
            ['Add to group', 'Select'],
            ['Edit name…', 'Refresh avatar'],
            ['Leave and close…', 'Clear history…'],
            ['Remove bookmark…'],
        ]);
        const labels = menuItems('chat-row', { acc: ACC, chat: room }, store).map((i) => i.label);
        expect(labels).not.toContain('Force join request');
        expect(labels.filter((l) => l === 'Remove bookmark…')).toHaveLength(1);
    });

    it('offers a room we are out of Join; Join asks again for one set to join, else joins and remembers', async () => {
        const { transport, store } = await seeded();
        const room = chat({ jid: 'r@x?join', groupchat: true, autojoin: true, source: 'bookmarks', room_state: 'error' });
        expect(groups(store, room)[0]).toEqual(['Pin chat', 'Notifications', 'Join']);
        // Set to join, it still has something to leave; not set to join, it only closes.
        expect(labels(store, room)).toContain('Leave and close…');
        expect(labels(store, { ...room, autojoin: false })).toContain('Close chat');
        expect(labels(store, { ...room, autojoin: false })).not.toContain('Leave and close…');
        menuItems('chat-row', { acc: ACC, chat: room }, store).find((i) => i.label === 'Join')!.run();
        menuItems('chat-row', { acc: ACC, chat: { ...room, autojoin: false, room_state: undefined } }, store)
            .find((i) => i.label === 'Join')!
            .run();
        expect(transport.sent).toEqual([
            ['bookmarks', 'force_join', { acc: ACC, jid: 'r@x?join' }],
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
        expect(transport.sent.filter((f) => f[0] !== 'setting')).toEqual([['roster', 'item', { acc: ACC, jid: 'p@x', name: 'Pasha' }]]);
    });

    // The user, 2026-11-27: "deleting a bookmark should also close the chat".
    it('deletes a bookmark only once it is confirmed, and closes the chat with it', async () => {
        const { transport, store } = await seeded();
        const room = chat({ jid: 'r@x?join', groupchat: true, source: 'bookmarks' });
        const item = () => menuItems('chat-row', { acc: ACC, chat: room }, store).find((i) => i.label === 'Remove bookmark…')!;
        expect(item().danger).toBe(true);
        item().run();
        const d = store.ui.state.dialog;
        expect(d?.type === 'confirm' && d.title).toBe('Remove bookmark');
        expect(d?.type === 'confirm' && d.confirm).toBe('Remove');
        if (d?.type === 'confirm') d.resolve(false);
        await flush();
        expect(transport.sent).toEqual([]);
        item().run();
        const d2 = store.ui.state.dialog;
        if (d2?.type === 'confirm') d2.resolve(true);
        await flush();
        expect(transport.sent).toEqual([
            ['bookmarks', 'remove', { acc: ACC, jid: 'r@x?join' }],
            ['chatlist', 'close', { acc: ACC, jid: 'r@x?join' }],
        ]);
    });

    it('starts a call through the store', async () => {
        const { store } = await seeded();
        const call = vi.spyOn(store, 'startCall').mockImplementation(() => {});
        const items = menuItems('chat-row', { acc: ACC, chat: chat({ jid: 'p@x', source: 'roster', callable: true }) }, store);
        items.find((i) => i.label === 'Start call')!.run();
        expect(call).toHaveBeenCalledWith('p@x', false, ACC);
    });
});

describe('the search row', () => {
    it('holds the search box alone: no sort/filter button, no folder button, and the header menus have neither the sort nor Refresh', async () => {
        const { el, store } = await list([]);
        const app = [...menuItems('compose', {}, store), ...menuItems('settings', {}, store)].map((i) => i.label);
        expect(app).not.toContain('Sort by activity');
        expect(app).not.toContain('Refresh');
        const row = el.shadowRoot!.querySelector('.search-row')!;
        expect([...row.children].map((c) => c.className)).toEqual(['search-box']);
        expect(row.querySelector('.sort, .tags-toggle')).toBeNull();
        el.remove();
    });
});

/** A mounted list over a store seeded with `chats`. */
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

describe('<aim-chat-list> with a store', () => {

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
            chat({ jid: 'r@x?join', name: 'Room', groupchat: true, room_state: 'error', room_reason: 'gone', last_activity: 1 }),
        ]);
        el.shadowRoot!.querySelector('li button')!.dispatchEvent(
            new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 5, clientY: 6 }),
        );
        expect(store.ui.state.menu).toMatchObject({ x: 5, y: 6, title: 'Room', subtitle: 'Join failed: gone' });
        el.remove();
    });

    it('opens the same menu on a long press, and the click that ends it opens no chat', async () => {
        const { el, store } = await list([chat({ jid: 'p@x', name: 'Pavel', source: 'roster', last_activity: 1 })]);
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

        // A long press that no click ended (Android sends none once the
        // finger is held) does not eat the next tap's click.
        store.ui.closeMenu();
        button.dispatchEvent(new PointerEvent('pointerdown', { pointerType: 'touch', clientX: 10, clientY: 10 }));
        vi.advanceTimersByTime(600);
        button.dispatchEvent(new PointerEvent('pointerup', { pointerType: 'touch' }));
        store.ui.closeMenu();
        button.dispatchEvent(new PointerEvent('pointerdown', { pointerType: 'touch', clientX: 10, clientY: 10 }));
        button.dispatchEvent(new PointerEvent('pointerup', { pointerType: 'touch' }));
        button.click();
        expect(opened).toBe(2);

        // A finger that moves is scrolling, not holding.
        store.ui.closeMenu();
        button.dispatchEvent(new PointerEvent('pointerdown', { pointerType: 'touch', clientX: 10, clientY: 10 }));
        button.dispatchEvent(new PointerEvent('pointermove', { pointerType: 'touch', clientX: 10, clientY: 60 }));
        vi.advanceTimersByTime(600);
        expect(store.ui.state.menu).toBeNull();
        vi.useRealTimers();
        el.remove();
    });

    it("keeps a row menu a long press opened while the finger is still down (anotherim-js#98)", async () => {
        const { el, store } = await list([chat({ jid: 'p@x', name: 'Pavel', source: 'roster', last_activity: 1 })]);
        vi.useFakeTimers();
        const button = el.shadowRoot!.querySelector<HTMLButtonElement>('li button')!;
        button.dispatchEvent(new PointerEvent('pointerdown', { pointerType: 'touch', clientX: 10, clientY: 10 }));
        vi.advanceTimersByTime(600);
        expect(store.ui.state.menu?.title).toBe('Pavel');
        // Android 16's touch-and-hold delay can be longer than ours: the
        // engine's own contextmenu of the same touch comes after the menu
        // and is swallowed before the menu's scrim can close it.
        const late = new MouseEvent('contextmenu', { bubbles: true, composed: true, cancelable: true });
        document.body.dispatchEvent(late);
        expect(late.defaultPrevented).toBe(true);
        expect(store.ui.state.menu?.title).toBe('Pavel');
        window.dispatchEvent(new PointerEvent('pointerup', { pointerType: 'touch', bubbles: true, composed: true }));
        const after = new MouseEvent('contextmenu', { bubbles: true, composed: true, cancelable: true });
        document.body.dispatchEvent(after);
        expect(after.defaultPrevented).toBe(false);
        vi.useRealTimers();
        store.ui.closeMenu();
        el.remove();
    });
});

// -- the conversations, not the address book (CHATLIST.md §2) ----------------

describe('the active rule', () => {
    it('keeps a messaged chat, a room we are in or meant to be, a draft and the self chat', () => {
        expect(isActive(chat({ jid: 'said@x', source: 'roster', last_activity: 300 }))).toBe(true);
        expect(
            isActive(chat({ jid: 'tail@x', source: 'free', last_message: { ...CHATS[0]!.last_message!, content: { type: 'text', body: 'hi' } } })),
        ).toBe(true);
        expect(isActive(chat({ jid: 'in@m?join', groupchat: true, room_state: 'joined' }))).toBe(true);
        expect(isActive(chat({ jid: 'way@m?join', groupchat: true, room_state: 'joining' }))).toBe(true);
        expect(isActive(chat({ jid: 'auto@m?join', groupchat: true, room_state: 'error', autojoin: true }))).toBe(true);
        // A draft waiting (state/draft-sync.ts tells which rows hold one).
        setDraftProbe((c) => c.jid === 'draft@x');
        expect(isActive(chat({ jid: 'draft@x', source: 'roster' }))).toBe(true);
        setDraftProbe(null);
        expect(isActive(chat({ jid: ACC, self: 1 }))).toBe(true);
    });

    it('leaves out the roster contact nothing was said to and the room we left', () => {
        expect(isActive(chat({ jid: 'quiet@x', source: 'roster' }))).toBe(false);
        expect(isActive(chat({ jid: 'left@m?join', groupchat: true, room_state: 'idle', autojoin: false, source: 'bookmarks' }))).toBe(false);
        expect(isActive(chat({ jid: 'gone@m?join', groupchat: true, room_state: 'disconnected' }))).toBe(false);
    });

    it('the controller lists the active rows alone, ordered, and the search narrows them', async () => {
        const { store } = await seeded([
            chat({ jid: 'quiet@x', name: 'Quiet', source: 'roster' }),
            chat({ jid: 'said@x', name: 'Said', source: 'roster', last_activity: 300 }),
            chat({ jid: 'left@m?join', name: 'Left', groupchat: true, room_state: 'idle', source: 'bookmarks' }),
            chat({ jid: 'in@m?join', name: 'In', groupchat: true, room_state: 'joined', source: 'bookmarks' }),
        ]);
        const a = chatActions(store);
        expect(a.active(store.state.chats).map((c) => c.jid)).toEqual(['said@x', 'in@m?join']);
        expect(a.visible(store.state.chats).map((c) => c.jid)).toEqual(['said@x', 'in@m?join']);
        a.setFilter('quiet');
        // No conversation matches; the roster contact is the search's "Contacts" (#32).
        expect(a.chats(store.state.chats)).toEqual([]);
        expect(a.visible(store.state.chats).map((c) => c.jid)).toEqual(['quiet@x']);
        // The store keeps every row: the picker and the roster lookups lean on it.
        expect(store.state.chats).toHaveLength(4);
    });

    it('the list draws the active rows, says No conversations yet over an address book alone, and shows a contact once written to', async () => {
        const { el, store, transport } = await list([
            chat({ jid: 'quiet@x', name: 'Quiet', source: 'roster' }),
            chat({ jid: 'left@m?join', name: 'Left', groupchat: true, room_state: 'idle', source: 'bookmarks' }),
        ]);
        expect(el.shadowRoot!.querySelectorAll('li')).toHaveLength(0);
        expect(el.shadowRoot!.querySelector('.empty')!.textContent).toBe('No conversations yet.');
        transport.event('chatlist', 'Item', {
            acc: ACC,
            item: chat({ jid: 'quiet@x', name: 'Quiet', source: 'roster', last_activity: 5 }) as never,
        });
        await flush();
        el.chats = store.state.chats;
        await el.updateComplete;
        expect(names(el)).toEqual(['Quiet']);
        el.remove();
    });
});

// -- #32: the search finds the contacts that are no conversation -------------

describe('the search finds contacts never chatted with (#32)', () => {
    const rows = () => [
        chat({ jid: 'bob@x', name: 'Bob Said', last_activity: 300 }),
        chat({ jid: 'bobby@x', name: 'Bobby', source: 'roster' }),
        chat({ jid: 'bo@x', name: 'Bo Closed', last_activity: 100, closed: true }),
        chat({ jid: 'bobroom@m', name: 'Bob room', groupchat: true, room_state: 'idle', source: 'bookmarks' }),
        chat({ jid: 'zed@x', name: 'Zed', source: 'roster' }),
    ];
    const roster: RosterItem[] = [
        { jid: 'bobby@x', name: 'Bobby', approved: true, groups: [] },
        { jid: 'abob@y', approved: true, groups: ['Work'], subscription: 'both' },
        { jid: 'zed@x', name: 'Zed', approved: true, groups: [] },
    ];

    it('adds the roster rows, the closed chats and the roster items with no row after the chats, by name', async () => {
        const { store } = await seeded(rows(), roster);
        const a = chatActions(store);
        expect(a.contacts(store.state.chats)).toEqual([]);
        a.setFilter('bo');
        expect(a.chats(store.state.chats).map((c) => c.jid)).toEqual(['bob@x']);
        // A left room is the Rooms picker's, not the search's.
        expect(a.contacts(store.state.chats).map((c) => c.jid)).toEqual(['abob@y', 'bo@x', 'bobby@x']);
        expect(a.visible(store.state.chats).map((c) => c.jid)).toEqual(['bob@x', 'abob@y', 'bo@x', 'bobby@x']);
        const bare = a.contacts(store.state.chats)[0]!;
        expect(bare).toMatchObject({ jid: 'abob@y', groupchat: false, source: 'roster', acc: ACC, groups: ['Work'] });
        a.setFilter('');
        expect(a.visible(store.state.chats).map((c) => c.jid)).toEqual(['bob@x']);
    });

    it('lets Alt+N and Ctrl+Tab reach a found contact, as the list draws it', async () => {
        const { store } = await seeded(rows(), roster);
        const opened = vi.spyOn(store, 'openChat').mockResolvedValue();
        chatActions(store).setFilter('zed');
        expect(chatKeys(store).openNth(0)).toBe(true);
        expect(opened).toHaveBeenCalledWith('zed@x', ACC);
    });

    it('draws a Contacts section between Chats and the messages, and a tap opens the chat', async () => {
        const { el } = await list(rows());
        const root = el.shadowRoot!;
        const input = root.querySelector<HTMLInputElement>('#chat-filter')!;
        input.value = 'bo';
        input.dispatchEvent(new Event('input'));
        await el.updateComplete;
        expect([...root.querySelectorAll('.section')].map((s) => s.textContent)).toEqual(['Chats', 'Contacts']);
        expect([...root.querySelectorAll('ul.contacts .name')].map((n) => n.textContent?.trim())).toEqual(['Bo Closed', 'Bobby']);
        const seen: unknown[] = [];
        el.addEventListener('open-chat', (e) => seen.push((e as CustomEvent).detail));
        root.querySelector<HTMLButtonElement>('ul.contacts .row')!.click();
        expect(seen).toEqual([{ acc: ACC, jid: 'bo@x' }]);
        // Only the contacts match: no Chats heading over an empty run.
        input.value = 'bobby';
        input.dispatchEvent(new Event('input'));
        await el.updateComplete;
        expect([...root.querySelectorAll('.section')].map((s) => s.textContent)).toEqual(['Contacts']);
        expect(root.querySelector('.empty')).toBeNull();
        el.remove();
    });

    it('draws a room the user closed under a heading of its own, after the people (issue #261)', async () => {
        const closed = chat({ jid: 'boats@muc.x?join', name: 'Boats', groupchat: true, source: 'bookmarks', last_activity: 7, closed: true });
        const { el, store } = await list([...rows(), closed]);
        const root = el.shadowRoot!;
        const input = root.querySelector<HTMLInputElement>('#chat-filter')!;
        input.value = 'bo';
        input.dispatchEvent(new Event('input'));
        await el.updateComplete;
        expect([...root.querySelectorAll('.section')].map((s) => s.textContent)).toEqual(['Chats', 'Contacts', 'Closed rooms']);
        expect([...root.querySelectorAll('ul.contacts .name')].map((n) => n.textContent?.trim())).toEqual(['Bo Closed', 'Bobby']);
        expect([...root.querySelectorAll('ul.closed-rooms .name')].map((n) => n.textContent?.trim())).toEqual(['Boats']);
        // Alt+N counts the rows as drawn: the room last.
        expect(chatActions(store).visible(store.state.chats).at(-1)!.jid).toBe('boats@muc.x?join');
        el.remove();
    });
});

// -- the self chat: an ordinary chat, always first once pinned ----------------

describe('the self chat in the list order', () => {
    const rows = (pinned = 0) => [
        chat({ jid: 'new@x', name: 'Newest', last_activity: 900 }),
        chat({ jid: 'pin2@x', name: 'Second pin', last_activity: 50, pinned: 2 }),
        chat({ jid: 'mid@x', name: 'Middle', last_activity: 500 }),
        chat({ jid: ACC, self: 1, last_activity: 30, pinned }),
        chat({ jid: 'pin1@x', name: 'First pin', last_activity: 40, pinned: 1 }),
        chat({ jid: 'aa@x', name: 'Aa Anna', last_activity: 20 }),
    ];

    it('is not pinned by default: an ordinary chat in its place by activity, under the pins', async () => {
        const { store } = await seeded(rows());
        expect(chatActions(store).visible(store.state.chats).map((c) => c.jid)).toEqual(['pin1@x', 'pin2@x', 'new@x', 'mid@x', ACC, 'aa@x']);
    });

    it('sorts by the name it shows when the list goes by name, unpinned', async () => {
        const { store } = await seeded(rows());
        const a = chatActions(store);
        a.setSort('name');
        // The self chat sorts by its JID here (ann@another.im): between Aa Anna and Middle.
        expect(a.visible(store.state.chats).map((c) => c.jid)).toEqual(['pin1@x', 'pin2@x', 'aa@x', ACC, 'mid@x', 'new@x']);
    });

    it('once pinned is always first, above the other pins, even pinned last, by activity and by name', async () => {
        const { store } = await seeded(rows(3));
        const a = chatActions(store);
        expect(a.visible(store.state.chats).map((c) => c.jid)).toEqual([ACC, 'pin1@x', 'pin2@x', 'new@x', 'mid@x', 'aa@x']);
        a.setSort('name');
        expect(a.visible(store.state.chats).map((c) => c.jid)).toEqual([ACC, 'pin1@x', 'pin2@x', 'aa@x', 'mid@x', 'new@x']);
    });

    it('is first once pinned when a backend sends no self flag too', async () => {
        const { store } = await seeded([
            chat({ jid: 'pin1@x', name: 'First pin', last_activity: 40, pinned: 1 }),
            chat({ jid: ACC, last_activity: 10, pinned: 2 }),
            chat({ jid: 'new@x', name: 'Newest', last_activity: 900 }),
        ]);
        expect(chatActions(store).visible(store.state.chats).map((c) => c.jid)).toEqual([ACC, 'pin1@x', 'new@x']);
    });

    it('pins and unpins with the pin every chat has', async () => {
        const { store, transport } = await seeded(rows());
        const self = store.state.chats.find((c) => c.jid === ACC)!;
        transport.sent = [];
        chatActions(store).pin(ACC, self.jid);
        expect(transport.sent.some((f) => f[0] === 'chatlist' && String(f[1]).includes('pin'))).toBe(true);
    });

    it('keeps its place under a search that finds it, by its JID or by the name it shows, and is gone under one that does not', async () => {
        const { store } = await seeded(rows(3));
        const a = chatActions(store);
        a.setFilter('saved');
        expect(a.visible(store.state.chats).map((c) => c.jid)).toEqual([ACC]);
        a.setFilter('zzz');
        expect(a.visible(store.state.chats).map((c) => c.jid)).toEqual([]);
        a.setFilter('an');
        expect(a.visible(store.state.chats).map((c) => c.jid)).toEqual([ACC, 'aa@x']);
        a.setFilter('pin');
        expect(a.visible(store.state.chats).map((c) => c.jid)).toEqual(['pin1@x', 'pin2@x']);
    });

    it('is drawn where the rows put it: in its place unpinned, first pinned', async () => {
        const plain = await list(rows());
        // Saved messages by default (Appearance's switch, on since 2026-11-23).
        expect(names(plain.el)).toEqual(['First pin', 'Second pin', 'Newest', 'Middle', 'Saved messages', 'Aa Anna']);
        plain.el.remove();
        const { el, store } = await list(rows(3));
        expect(names(el)).toEqual(['Saved messages', 'First pin', 'Second pin', 'Newest', 'Middle', 'Aa Anna']);
        chatActions(store).setSort('name');
        await el.updateComplete;
        expect(names(el)[0]).toBe('Saved messages');
        el.remove();
    });

    it('is first pinned in a list drawn without a store as well', async () => {
        const el = document.createElement('aim-chat-list');
        el.acc = ACC;
        el.chats = rows(3);
        document.body.appendChild(el);
        await el.updateComplete;
        expect(names(el)[0]).toBe('ann');
        el.remove();
    });
});

// -- the indicators (CHATLIST.md §4) -------------------------------------------

describe('the row indicators', () => {
    const NOW = Date.UTC(2026, 8, 18, 12, 0, 0);
    const us = (ms: number) => ms * 1000;

    it('stamps the corner in the old app\'s words', () => {
        expect(rowStamp(us(NOW - 20_000), NOW)).toBe('just now');
        expect(rowStamp(us(NOW - 60_000), NOW)).toBe('1 min ago');
        expect(rowStamp(us(NOW - 6 * 60_000), NOW)).toBe('6 mins ago');
        expect(rowStamp(us(NOW - 59 * 60_000 - 59_000), NOW)).toBe('59 mins ago');
        expect(rowStamp(us(NOW - 3 * 3_600_000), NOW)).toMatch(/^\d{1,2}:\d{2}/);
        const older = rowStamp(us(Date.UTC(2026, 5, 3, 12)), NOW);
        expect(older).toMatch(/3/);
        expect(older).toMatch(/Jun/);
        expect(older).not.toMatch(/2026/);
        expect(rowStamp(us(Date.UTC(2025, 5, 3, 12)), NOW)).toMatch(/2025/);
        expect(rowStamp(0, NOW)).toBe('');
    });

    it('stamps an older row from a kept formatter, not a new one each time', () => {
        // Warm: the kept formatters are made on first use.
        rowStamp(us(Date.UTC(2026, 5, 3, 12)), NOW);
        rowStamp(us(Date.UTC(2025, 5, 3, 12)), NOW);
        const made = vi.spyOn(Intl, 'DateTimeFormat');
        try {
            // A list of older chats, redrawn: every row's corner again.
            for (let i = 0; i < 200; i++) rowStamp(us(Date.UTC(2025 + (i % 2), 2, 1 + (i % 28), 12)), NOW);
            expect(made).not.toHaveBeenCalled();
        } finally {
            made.mockRestore();
        }
    });

    it('splits the newest message into who, the media glyph and the words', () => {
        const base = CHATS[0]!.last_message!;
        const plain = { ...base, nick: undefined, forward_author: undefined, forward_from: undefined, forward_date: undefined };
        expect(previewParts({ ...plain, is_outgoing: true, content: { type: 'text', body: 'see you' } }, false)).toEqual({ lead: 'Me:', forwarded: false, kind: '', words: 'see you' });
        expect(previewParts({ ...plain, is_outgoing: false, from_jid: 'r@m/bo', content: { type: 'text', body: 'hi' } }, true)).toEqual({ lead: 'bo:', forwarded: false, kind: '', words: 'hi' });
        expect(previewParts({ ...plain, is_outgoing: false, content: { type: 'text', body: 'hi' } }, false)).toEqual({ lead: '', forwarded: false, kind: '', words: 'hi' });
        // A picture with no caption is the prefix, the glyph and "Picture"; a caption follows the glyph.
        expect(
            previewParts({ ...plain, is_outgoing: true, content: { type: 'media', caption: '', attachments: [{ type: 'image', name: 'roof.jpg' }] as never } }, false),
        ).toEqual({ lead: 'Me:', forwarded: false, kind: 'image', words: 'Picture' });
        expect(
            previewParts({ ...plain, is_outgoing: false, content: { type: 'media', caption: 'the roof', attachments: [{ type: 'file', name: 'c.mp4', mime: 'video/mp4' }] as never } }, false),
        ).toEqual({ lead: '', forwarded: false, kind: 'video', words: 'the roof' });
        expect(
            previewParts({ ...plain, is_outgoing: false, content: { type: 'media', caption: '', attachments: [{ type: 'audio', name: 'n.ogg', kind: 'voice' }] as never } }, false),
        ).toEqual({ lead: '', forwarded: false, kind: 'voice', words: 'Voice message' });
        // A file keeps its name, the one thing its glyph cannot say.
        expect(
            previewParts({ ...plain, is_outgoing: false, content: { type: 'media', caption: '', attachments: [{ type: 'file', name: 'notes.pdf' }] as never } }, false),
        ).toEqual({ lead: '', forwarded: false, kind: 'file', words: 'notes.pdf' });
        // A tombstone and a call are words, not a glyph; nobody says a call.
        expect(previewParts({ ...plain, is_outgoing: true, retracted: true, content: undefined }, false)).toEqual({ lead: 'Me:', forwarded: false, kind: '', words: 'Message retracted' });
        expect(previewParts({ ...plain, is_outgoing: true, content: { type: 'call', state: 'missed', direction: 'in' } }, false).lead).toBe('');
    });

    it('folds the delivery as the bubble does, only for our own message', () => {
        const base = { ...CHATS[0]!.last_message!, is_outgoing: true, retracted: false };
        expect(tickStatus(undefined)).toBe('');
        expect(tickStatus({ ...base, is_outgoing: false })).toBe('');
        expect(tickStatus({ ...base, retracted: true })).toBe('');
        expect(tickStatus({ ...base, server_status: 'failed' })).toBe('failed');
        expect(tickStatus({ ...base, server_status: 'pending' })).toBe('pending');
        expect(tickStatus({ ...base, server_status: '', remote_status: '' })).toBe('sent');
        expect(tickStatus({ ...base, server_status: '', remote_status: 'delivered' })).toBe('delivered');
        expect(tickStatus({ ...base, server_status: '', remote_status: 'read' })).toBe('read');
        expect(presenceTone('available')).toBe('good');
        expect(presenceTone('chat')).toBe('free');
        expect(presenceTone('away')).toBe('busy');
        expect(presenceTone('xa')).toBe('xa');
        expect(presenceTone('recent')).toBe('recent');
        expect(presenceTone('dnd')).toBe('bad');
        expect(presenceTone('')).toBe('');
        expect(presenceTone(undefined)).toBe('');
    });

    // The user, 2026-10-25: "one tick sent, two ticks delivered, and separate eye
    // icon for 'read until...'" and "in the chat list the sent/delivered icon
    // should be accent (blue default) color".
    it('draws sent as one dim check, delivered as the dim pair, read as the accent pair, no eye', async () => {
        const own = { ...CHATS[0]!.last_message!, is_outgoing: true, retracted: false, server_status: '' };
        const { el } = await list(
            (['', 'delivered', 'read'] as const).map((rs, i) =>
                chat({ jid: `p${i}@x`, name: `P${i}`, source: 'roster', last_activity: 300 - i, last_message: { ...own, remote_status: rs } }),
            ),
        );
        const ticks = [...el.shadowRoot!.querySelectorAll('li .tick')];
        expect(ticks.map((x) => x.className)).toEqual(['tick tick--sent', 'tick tick--delivered', 'tick tick--read']);
        expect(ticks.map((x) => x.querySelector('svg')!.getAttribute('data-icon'))).toEqual(['check', 'doneAll', 'doneAll']);
        expect(ticks.map((x) => x.getAttribute('title'))).toEqual(['Sent', 'Delivered', 'Read']);
        const css = String((customElements.get('aim-chat-list') as unknown as { styles: unknown }).styles).replace(/\s+/g, ' ');
        expect(css).toContain('.tick--sent, .tick--delivered { color: var(--text-dim); }');
        expect(css).toContain('.tick--read { color: var(--accent); }');
        el.remove();
    });

    it('draws the glyph before a room\'s name, the ticks, one state glyph, the badge and the presence dot', async () => {
        const own = { ...CHATS[0]!.last_message!, is_outgoing: true, retracted: false, nick: undefined, forward_author: undefined, forward_from: undefined, forward_date: undefined };
        const { el } = await list([
            chat({
                jid: 'amy@x',
                name: 'Amy',
                source: 'roster',
                last_activity: 400,
                presence: 'away',
                pinned: 1,
                notify: 'all',
                last_message: { ...own, server_status: '', remote_status: 'read', content: { type: 'media', caption: '', attachments: [{ type: 'image', name: 'r.jpg' }] as never } },
            }),
            chat({
                jid: 'room@m?join',
                name: 'Room',
                groupchat: true,
                kind: 'muc',
                room_state: 'joined',
                last_activity: 300,
                notify: 'all',
                muted: 0,
                last_message: { ...own, is_outgoing: false, from_jid: 'room@m/bo', content: { type: 'text', body: 'hey' } },
            }),
            chat({
                jid: 'bob@x',
                name: 'Bob',
                source: 'roster',
                last_activity: 200,
                presence: 'available',
                last_message: { ...own, server_status: '', remote_status: 'delivered', content: { type: 'text', body: 'see you' } },
            }),
            chat({
                jid: 'cy@x',
                name: 'Cy',
                source: 'roster',
                last_activity: 100,
                presence: 'dnd',
                muted: 1,
                muted_until: 'never',
                notify: 'none',
                unread: 2,
                last_message: { ...own, is_outgoing: false, content: { type: 'text', body: 'hi' } },
            }),
        ]);
        const rows = [...el.shadowRoot!.querySelectorAll('li')];
        expect(rows).toHaveLength(4);
        const q = (i: number, sel: string) => rows[i]!.querySelector(sel);
        // Amy: read is the pair in the accent; the star, never a bell beside it; "Me:", the picture's glyph and "Picture"; away.
        expect(q(0, '.tick')!.classList.contains('tick--read')).toBe(true);
        expect(q(0, '.tick svg')!.getAttribute('data-icon')).toBe('doneAll');
        expect(q(0, '.pin svg')!.getAttribute('data-icon')).toBe('pushPin');
        expect(q(0, '.bell')).toBeNull();
        expect(q(0, '.preview .lead')!.textContent).toBe('Me:');
        expect(q(0, '.preview .media svg')!.getAttribute('data-icon')).toBe('image');
        expect(q(0, '.preview')!.textContent!.replace(/\s+/g, ' ').trim()).toBe('Me: Picture');
        expect(q(0, '.face .dot')!.classList.contains('dot--busy')).toBe(true);
        expect(q(0, '.room-glyph')).toBeNull();
        // The room: the group glyph before the name, the bell, no ticks on a mate's words, the nick, no dot.
        expect(q(1, '.title .room-glyph svg')!.getAttribute('data-icon')).toBe('group');
        expect(q(1, '.title .room-glyph + .name')).not.toBeNull();
        expect(q(1, '.bell svg')!.getAttribute('data-icon')).toBe('notifications');
        expect(q(1, '.tick')).toBeNull();
        expect(q(1, '.preview')!.textContent!.trim()).toBe('bo: hey');
        expect(q(1, '.face .dot')).toBeNull();
        // Bob: delivered is the dim pair (the user, 2026-10-25); a 1:1
        // chat wears no bell; available with no idle time to confirm it is
        // online's one green dot all the same (the user, 2026-11-10).
        expect(q(2, '.tick svg')!.getAttribute('data-icon')).toBe('doneAll');
        expect(q(2, '.tick')!.classList.contains('tick--delivered')).toBe(true);
        expect(q(2, '.tick')!.classList.contains('tick--read')).toBe(false);
        expect(q(2, '.bell')).toBeNull();
        expect(q(2, '.face .dot')!.classList.contains('dot--good')).toBe(true);
        // The dot's tooltip is the show in words, not the raw XMPP word (0.7.9 T5).
        expect(q(2, '.face .dot')!.getAttribute('title')).toBe('Online');
        // Cy: no ticks on her words, the crossed bell, the dimmed badge, busy.
        expect(q(3, '.tick')).toBeNull();
        expect(q(3, '.marks .muted svg')!.getAttribute('data-icon')).toBe('notificationsOff');
        expect(q(3, '.badge--muted')!.textContent!.trim()).toBe('2');
        expect(q(3, '.face .dot')!.classList.contains('dot--bad')).toBe(true);
        expect(q(3, '.face .dot')!.getAttribute('title')).toBe('Do not disturb');
        el.remove();
    });
});

/*
 * The attachment entries of the message menu (`ChatBubble.qml`'s, where a
 * page can follow them): what each state of a file offers, and Copy URL
 * greyed for anything that is not a plain web address.
 */
describe('the attachment menu', () => {
    const PAVEL = 'pavel@another.im';
    const ATT = new Set([
        'Save…', 'Share', 'Download', 'Copy URL', 'Delete from cache', 'Cancel download', 'Save all',
    ]);
    const done: Transfer = { state: 'done', loaded: 9, total: 9, src: 'blob:fake', width: 0, height: 0, error: '' };
    const active: Transfer = { ...done, state: 'active', src: '' };

    function withFiles(...atts: Array<Partial<Attachment> & Pick<Attachment, 'url'>>): Message {
        return {
            ...HISTORY[PAVEL]![0]!,
            content: {
                type: 'media',
                caption: '',
                attachments: atts.map((a) => attachment({ type: 'file', name: 'notes.pdf', mime: 'application/pdf', ...a })),
            },
        };
    }

    /** What a click on the file does once it is here (no "Open" on the menu since #148): `openAttachment`. */
    const openFile = (store: Store) => openAttachment(store, 'https://x/notes.pdf', 'application/pdf', 'notes.pdf');

    /** The menu of `m`, with the page holding `transfers`; only the attachment entries. */
    async function menu(m: Message, transfers: Record<string, Transfer> = {}, scope: { file?: number; text?: boolean } = {}) {
        const { store } = await seeded();
        vi.spyOn(store, 'state', 'get').mockReturnValue({ ...store.state, transfers });
        const chat = CHATS.find((c) => c.jid === PAVEL)!;
        const items = menuItems('message', { acc: ACC, chat, message: m, ...scope }, store).filter((i) => {
            const bare = i.label.replace(/ \(.*\)$/, '');
            return ATT.has(bare);
        });
        return { store, items, labels: items.map((i) => i.label) };
    }

    it("Copy of a sticker copies its emoji alone, as 0.8.11 did, not the banner's \"Sticker\" (review FR-JS L3)", async () => {
        const { store } = await seeded();
        const chat = CHATS.find((c) => c.jid === PAVEL)!;
        const copied: string[] = [];
        vi.spyOn(store.ui, 'copy').mockImplementation(async (text) => void copied.push(text));
        const sticker = (caption: string): Message => ({
            ...HISTORY[PAVEL]![0]!,
            sticker: true,
            content: { type: 'media', caption, attachments: [attachment({ type: 'image', name: 'sticker.webp', mime: 'image/webp', url: 'https://x/s.webp' })] },
        });
        for (const caption of ['\u{1f986}', 'duck']) {
            menuItems('message', { acc: ACC, chat, message: sticker(caption) }, store).find((i) => i.label === 'Copy text')!.run();
        }
        expect(copied).toEqual(['\u{1f986}', 'Sticker']);
        // The reply banner keeps its words.
        drafts(store).replyTo(ACC, PAVEL, sticker('\u{1f986}'));
        expect(drafts(store).get(ACC, PAVEL).reply?.body).toBe('\u{1f986} Sticker');
    });

    // #148: no Open (a click on the file opens it); Delete from cache with
    // the rare ones, in its own icon, not the trash of Delete.
    it('offers Save… and Copy URL for a fetched file, and the cache in the group below', async () => {
        const { items, labels } = await menu(withFiles({ url: 'https://x/notes.pdf' }), { 'https://x/notes.pdf': done });
        expect(labels).toEqual(['Save…', 'Copy URL', 'Delete from cache']);
        expect(items.map((i) => !!i.disabled)).toEqual([false, false, false]);
        expect(items.map((i) => !!i.separator)).toEqual([true, false, true]);
        expect(items[2]!.icon).toBe('cacheClear');
    });

    it('offers Download instead of Open and Save until the bytes are here', async () => {
        const { store, items, labels } = await menu(withFiles({ url: 'https://x/notes.pdf' }));
        expect(labels).toEqual(['Download', 'Copy URL']);
        const load = vi.spyOn(store, 'loadAttachment').mockImplementation(() => {});
        items[0]!.run();
        expect(load).toHaveBeenCalledWith('https://x/notes.pdf', 'application/pdf', expect.any(Number));
    });

    it('offers only Copy URL and Cancel download while a fetch is under way', async () => {
        const { store, items, labels } = await menu(withFiles({ url: 'https://x/notes.pdf' }), { 'https://x/notes.pdf': active });
        expect(labels).toEqual(['Cancel download', 'Copy URL']);
        const cancel = vi.spyOn(store, 'cancelDownload').mockImplementation(() => {});
        items.find((i) => i.label === 'Cancel download')!.run();
        expect(cancel).toHaveBeenCalledWith('https://x/notes.pdf');
    });

    it('offers nothing to fetch for a share this device cannot open (Attachment.unreadable)', async () => {
        const { labels } = await menu(withFiles({ url: '', unreadable: 'cipher' }));
        expect(labels).toEqual([]);
    });

    it('hides Copy URL for an encrypted share and for a direct transfer, rather than grey it (#148)', async () => {
        for (const url of ['aesgcm://x/notes.pdf#ff00', `aescbc://x/notes.pdf#${'ab'.repeat(48)}`, 'p2p:abc/notes.pdf']) {
            const { items } = await menu(withFiles({ url }), { [url]: done });
            expect(items.map((i) => i.label)).toEqual(['Save…', 'Delete from cache']);
        }
    });

    it('Copy URL puts the address on the clipboard, Save… saves by url and name, and opening the file opens a tab', async () => {
        const { store, items } = await menu(withFiles({ url: 'https://x/notes.pdf' }), { 'https://x/notes.pdf': done });
        const copied: string[] = [];
        vi.spyOn(store.ui, 'copy').mockImplementation(async (text) => void copied.push(text));
        items.find((i) => i.label === 'Copy URL')!.run();
        expect(copied).toEqual(['https://x/notes.pdf']);

        const save = vi.spyOn(store, 'saveAttachment').mockResolvedValue('');
        const toasts: string[] = [];
        vi.spyOn(store.ui, 'toast').mockImplementation((text) => void toasts.push(text));
        items.find((i) => i.label === 'Save…')!.run();
        await flush();
        expect(save).toHaveBeenCalledWith('https://x/notes.pdf', 'notes.pdf', 'application/pdf');
        expect(toasts).toEqual(['Saved']);

        // The desktop shell's save dialog: the toast names the path chosen,
        // and a dialog closed without a choice is nothing to report.
        save.mockResolvedValueOnce('/home/ann/Documents/notes.pdf');
        items.find((i) => i.label === 'Save…')!.run();
        await flush();
        expect(toasts).toEqual(['Saved', 'Saved to /home/ann/Documents/notes.pdf.']);
        save.mockRejectedValueOnce('cancelled');
        items.find((i) => i.label === 'Save…')!.run();
        await flush();
        expect(toasts).toEqual(['Saved', 'Saved to /home/ann/Documents/notes.pdf.']);
        // A folder the app may not write to is said as such (forge #284).
        save.mockRejectedValueOnce('/home/ann/Documents/notes.pdf: Permission denied');
        items.find((i) => i.label === 'Save…')!.run();
        await flush();
        expect(toasts.at(-1)).toBe('No permission to write the file there.');

        const tab = { opener: {}, location: { href: '' }, close: vi.fn() };
        vi.spyOn(window, 'open').mockReturnValue(tab as unknown as Window);
        vi.spyOn(store, 'openAttachment').mockResolvedValue('blob:full');
        openFile(store);
        await flush();
        expect(tab.opener).toBeNull();
        expect(tab.location.href).toBe('blob:full');
    });

    // Review 2026-09-28 (L3): the desktop shell's webview answers
    // `window.open` with null (no `create` handler in app.rs), so there Open
    // goes through the host: the file is saved quietly into the downloads
    // folder (no save dialog) and the path handed to `files.open`
    // (`file_open`: the downloads folder, or a file the shell saved).
    describe('in the Android app', () => {
        afterEach(() => {
            dropFileShell();
            vi.restoreAllMocks();
        });

        it('adds Share after Save…, and Save… puts the plain bytes in Downloads through the shell', async () => {
            const { files } = fakeFileShell();
            const { store, items, labels } = await menu(withFiles({ url: 'https://x/notes.pdf' }), { 'https://x/notes.pdf': done });
            expect(labels).toEqual(['Save…', 'Share', 'Copy URL', 'Delete from cache']);
            vi.spyOn(Attachments.prototype, 'bytes').mockResolvedValue(new Uint8Array([1, 2, 3]));
            const toasts: string[] = [];
            vi.spyOn(store.ui, 'toast').mockImplementation((text) => void toasts.push(text));
            items.find((i) => i.label === 'Save…')!.run();
            await flush();
            expect(files.map((f) => [f.name, f.mime, f.bytes, f.end, f.title])).toEqual([
                ['notes.pdf', 'application/pdf', [1, 2, 3], 'saved', 'Saved to Downloads'],
            ]);
            expect(toasts).toEqual(['Saved to Downloads']);
        });

        it('Share goes to the share sheet, and Open to whatever views the type, never the desktop opener', async () => {
            const { files } = fakeFileShell();
            const { store, items } = await menu(withFiles({ url: 'https://x/notes.pdf' }), { 'https://x/notes.pdf': done });
            vi.spyOn(Attachments.prototype, 'bytes').mockResolvedValue(new Uint8Array([9]));
            const host = { put: async () => '', scratch: async () => '', take: async () => new Uint8Array(), save: vi.fn(), open: vi.fn() };
            vi.spyOn(store.backend, 'files', 'get').mockReturnValue(host);
            items.find((i) => i.label === 'Share')!.run();
            await flush();
            openFile(store);
            await flush();
            expect(files.map((f) => [f.end, f.title])).toEqual([
                ['shared', 'Share'],
                ['opened', 'Open with'],
            ]);
            expect(host.save).not.toHaveBeenCalled();
            expect(host.open).not.toHaveBeenCalled();
        });

        it('says when the shell could not', async () => {
            fakeFileShell({ saveFile: 'error:Downloads refused the file', shareFile: 'error:no', openFile: 'error:no' });
            const { store, items } = await menu(withFiles({ url: 'https://x/notes.pdf' }), { 'https://x/notes.pdf': done });
            vi.spyOn(Attachments.prototype, 'bytes').mockResolvedValue(new Uint8Array([9]));
            vi.spyOn(console, 'error').mockImplementation(() => {});
            const toasts: string[] = [];
            vi.spyOn(store.ui, 'toast').mockImplementation((text) => void toasts.push(text));
            for (const label of ['Save…', 'Share']) {
                items.find((i) => i.label === label)!.run();
                await flush();
            }
            openFile(store);
            await flush();
            expect(toasts).toEqual(['Could not save the file.', 'Could not share the file.', 'Could not open the file.']);
        });

        it('has no Share in a browser', async () => {
            dropFileShell();
            expect((await menu(withFiles({ url: 'https://x/notes.pdf' }), { 'https://x/notes.pdf': done })).labels).not.toContain('Share');
        });
    });

    it('Open in the desktop shell saves the file and hands the path to the host opener, and says so when it cannot', async () => {
        const { store } = await menu(withFiles({ url: 'https://x/notes.pdf' }), { 'https://x/notes.pdf': done });
        const opened: string[] = [];
        const host = {
            put: async () => '',
            scratch: async () => '',
            take: async () => new Uint8Array(),
            save: async () => '',
            open: async (path: string) => void opened.push(path),
        };
        vi.spyOn(store.backend, 'files', 'get').mockReturnValue(host);
        const save = vi.spyOn(store, 'saveAttachment').mockResolvedValue('/home/ann/Downloads/notes.pdf');
        const full = vi.spyOn(store, 'openAttachment');
        const tabs = vi.spyOn(window, 'open');
        const toasts: string[] = [];
        vi.spyOn(store.ui, 'toast').mockImplementation((text) => void toasts.push(text));
        openFile(store);
        await flush();
        expect(save).toHaveBeenCalledWith('https://x/notes.pdf', 'notes.pdf', '', { quiet: true });
        expect(opened).toEqual(['/home/ann/Downloads/notes.pdf']);
        expect(full).not.toHaveBeenCalled();
        expect(tabs).not.toHaveBeenCalled();
        expect(toasts).toEqual([]);

        // The host refused (a path it did not save, no opener): a word, not silence.
        host.open = async () => {
            throw new Error('not a file the shell saved');
        };
        vi.spyOn(console, 'error').mockImplementation(() => {});
        openFile(store);
        await flush();
        expect(toasts).toEqual(['Could not open the file.']);

        // A kind the shell does not open (a program a sender named, review
        // 2026-09-29 H3): Tauri rejects with the bare string, and the file
        // is saved, which is what the reader is told.
        host.open = async () => {
            throw 'not opened: invoice.pdf.hta is not a kind of file the shell opens';
        };
        openFile(store);
        await flush();
        expect(toasts.pop()).toBe('Saved to your downloads. Files of this kind are not opened from the app.');

        // A browser whose blocker gives no tab is told the same, rather than nothing.
        vi.spyOn(store.backend, 'files', 'get').mockReturnValue(undefined);
        tabs.mockReturnValue(null);
        openFile(store);
        await flush();
        expect(toasts).toEqual(['Could not open the file.', 'Could not open the file.']);
        expect(full).not.toHaveBeenCalled();
    });

    // #144: a message of several files listed every file's items (36 for
    // 9 files); its own menu now has none of any one file but Save all, and
    // a file's menu (opened on it) has that file's alone.
    it('a message of several files: Save all on its own menu, one file’s items on that file’s', async () => {
        const m = withFiles({ url: 'https://x/a.pdf', name: 'a.pdf' }, { url: '', name: 'gone.pdf', p2p: true }, { url: 'https://x/b.pdf', name: 'b.pdf' });
        const here = { 'https://x/a.pdf': done };
        expect((await menu(m, here)).labels).toEqual(['Save all']);
        expect((await menu(m, here, { file: 0 })).labels).toEqual(['Save…', 'Copy URL', 'Delete from cache']);
        expect((await menu(m, here, { file: 2 })).labels).toEqual(['Download', 'Copy URL']);
        // The file with no address has nothing to save or copy.
        expect((await menu(m, here, { file: 1 })).labels).toEqual([]);
        // On the words, no one file's items, the message's Save all (the user, 2026-11-26).
        expect((await menu(m, here, { text: true })).labels).toEqual(['Save all']);
    });

    it('Save all saves every file with an address, one by one into the downloads, and says how many', async () => {
        const m = withFiles({ url: 'https://x/a.pdf', name: 'a.pdf' }, { url: '', name: 'gone.pdf', p2p: true }, { url: 'https://x/b.pdf', name: 'b.pdf' });
        const { store, items } = await menu(m);
        const save = vi.spyOn(store, 'saveAttachment').mockResolvedValue('');
        const toasts: string[] = [];
        vi.spyOn(store.ui, 'toast').mockImplementation((text) => void toasts.push(text));
        items.find((i) => i.label === 'Save all')!.run();
        await flush();
        await flush();
        expect(save.mock.calls).toEqual([
            ['https://x/a.pdf', 'a.pdf', 'application/pdf', { quiet: true }],
            ['https://x/b.pdf', 'b.pdf', 'application/pdf', { quiet: true }],
        ]);
        expect(toasts).toEqual(['2 files saved to your downloads']);
    });
});

describe('closing a chat', () => {
    afterEach(() => vi.restoreAllMocks());

    const three = () => [
        chat({ jid: 'a@x', name: 'Ann', source: 'roster', last_activity: 3 }),
        chat({ jid: 'b@x', name: 'Bob', source: 'free', last_activity: 2 }),
        chat({ jid: 'c@x', name: 'Cy', source: 'roster', last_activity: 1 }),
    ];
    const listed = (store: Store) => chatActions(store).visible(store.state.chats).map((c) => c.jid);
    const item = (store: Store, menu: 'chat-row' | 'chat-header', c: ChatEntry, label: string) =>
        menuItems(menu, { acc: ACC, chat: c }, store).find((i) => i.label === label);

    it('offers Close chat last on the header menu, on the row menu before Remove… (#147), and never for the self chat', async () => {
        const { store } = await seeded(three());
        for (const menu of ['chat-row', 'chat-header'] as const) {
            const items = menuItems(menu, { acc: ACC, chat: store.state.chats[0]! }, store);
            if (menu === 'chat-header') expect(items.at(-1)).toMatchObject({ label: 'Close chat', icon: 'close', separator: true });
            else expect(items.slice(-3)).toMatchObject([{ label: 'Close chat', icon: 'close', separator: true }, { label: 'Clear history…', icon: 'broom' }, { label: 'Remove…', danger: true, separator: true }]);
            const saved = menuItems(menu, { acc: ACC, chat: chat({ jid: ACC, self: true }) }, store);
            expect(saved.map((i) => i.label)).not.toContain('Close chat');
        }
    });

    it('sends chatlist close; the closed row leaves the list and a new message brings it back', async () => {
        const { transport, store } = await seeded(three());
        const el = document.createElement('aim-chat-list');
        el.store = store;
        el.acc = ACC;
        el.chats = store.state.chats;
        document.body.appendChild(el);
        await el.updateComplete;
        expect(names(el)).toEqual(['Ann', 'Bob', 'Cy']);
        transport.sent = [];
        item(store, 'chat-row', store.state.chats.find((c) => c.jid === 'b@x')!, 'Close chat')!.run();
        expect(transport.sent).toEqual([['chatlist', 'close', { acc: ACC, jid: 'b@x' }]]);
        // tacky answers with the row, closed: the history and the row stay, the list leaves it out.
        transport.event('chatlist', 'Item', { acc: ACC, item: { ...three()[1]!, closed: true } as never });
        await Promise.resolve();
        expect(store.state.chats.map((c) => c.jid)).toContain('b@x');
        expect(listed(store)).toEqual(['a@x', 'c@x']);
        el.chats = store.state.chats;
        await el.updateComplete;
        expect(names(el)).toEqual(['Ann', 'Cy']);
        // A new message clears it (chatlist.tcl), and the row is back on top.
        transport.event('chatlist', 'Item', { acc: ACC, item: { ...three()[1]!, last_activity: 9, closed: false } as never });
        await Promise.resolve();
        expect(listed(store)).toEqual(['b@x', 'a@x', 'c@x']);
        el.chats = store.state.chats;
        await el.updateComplete;
        expect(names(el)).toEqual(['Bob', 'Ann', 'Cy']);
        el.remove();
    });

    it('moves the open chat on to the next row, the one above at the end, or none', async () => {
        const { store } = await seeded(three());
        const open = vi.spyOn(store, 'openChat').mockResolvedValue();
        const at = (jid: string) => vi.spyOn(store, 'state', 'get').mockReturnValue({ ...store.state, openChat: jid });
        at('b@x');
        chatActions(store).close(ACC, 'b@x');
        expect(open).toHaveBeenLastCalledWith('c@x', ACC);
        at('c@x');
        chatActions(store).close(ACC, 'c@x');
        expect(open).toHaveBeenLastCalledWith('b@x', ACC);
        vi.restoreAllMocks();
        // The only row: no chat open.
        const one = await seeded([chat({ jid: 'a@x', source: 'roster', last_activity: 3 })]);
        const opened = vi.spyOn(one.store, 'openChat');
        const shut = vi.spyOn(one.store, 'closeChat');
        vi.spyOn(one.store, 'state', 'get').mockReturnValue({ ...one.store.state, openChat: 'a@x' });
        chatActions(one.store).close(ACC, 'a@x');
        expect(opened).not.toHaveBeenCalled();
        expect(shut).toHaveBeenCalled();
        // Closing a chat that is not the open one leaves the view alone.
        const other = await seeded(three());
        const moved = vi.spyOn(other.store, 'openChat');
        vi.spyOn(other.store, 'state', 'get').mockReturnValue({ ...other.store.state, openChat: 'a@x' });
        chatActions(other.store).close(ACC, 'c@x');
        expect(moved).not.toHaveBeenCalled();
        expect(other.transport.sent).toEqual([['chatlist', 'close', { acc: ACC, jid: 'c@x' }]]);
    });

    it('reopens a closed chat when it is opened again, and only a closed one', async () => {
        const { transport, store } = await seeded([...three(), chat({ jid: 'd@x', source: 'roster', closed: true })]);
        void store.openChat('d@x');
        expect(transport.calls('chatlist', 'reopen')).toEqual([[{ acc: ACC, jid: 'd@x' }, undefined]]);
        transport.sent = [];
        void store.openChat('a@x');
        expect(transport.calls('chatlist', 'reopen')).toEqual([]);
    });

    it('asks before leaving and closing a room we are in, says the bookmark stays with autojoin off, and sends both', async () => {
        const room = chat({ jid: 'r@x?join', name: 'Tacky', groupchat: true, source: 'bookmarks', autojoin: true, room_state: 'joined', last_activity: 5 });
        const { transport, store } = await seeded([room, ...three()]);
        expect(item(store, 'chat-row', room, 'Close chat')).toBeUndefined();
        const leave = item(store, 'chat-header', room, 'Leave and close\u2026')!;
        expect(leave).toMatchObject({ icon: 'logout', danger: true, separator: true });
        expect(item(store, 'chat-row', room, 'Leave and close\u2026')).toBeTruthy();
        leave.run();
        let d = store.ui.state.dialog;
        expect(d?.type).toBe('confirm');
        if (d?.type === 'confirm') {
            expect(d.title).toBe('Leave and close Tacky?');
            expect(d.text).toContain('bookmark are kept, with auto-join off');
            expect(d.danger).toBe(true);
            expect(d.safeFocus).toBe(true);
            expect(d.confirm).toBe('Leave and close');
            d.resolve(false);
        }
        await flush();
        expect(transport.sent).toEqual([]);
        leave.run();
        d = store.ui.state.dialog;
        if (d?.type === 'confirm') d.resolve(true);
        await flush();
        expect(transport.sent).toEqual([
            ['bookmarks', 'leave', { acc: ACC, jid: 'r@x?join' }],
            ['chatlist', 'close', { acc: ACC, jid: 'r@x?join' }],
        ]);
    });

    it('closes a room we already left without asking', async () => {
        const left = chat({ jid: 'r@x?join', name: 'Tacky', groupchat: true, source: 'bookmarks', autojoin: false, room_state: 'idle', last_activity: 5 });
        const { transport, store } = await seeded([left]);
        item(store, 'chat-row', left, 'Close chat')!.run();
        expect(store.ui.state.dialog).toBeFalsy();
        expect(transport.sent).toEqual([['chatlist', 'close', { acc: ACC, jid: 'r@x?join' }]]);
    });

    it('closes the open chat on Ctrl+W, asks first for a room, and lets the key through with nothing open', async () => {
        const room = chat({ jid: 'r@x?join', name: 'Tacky', groupchat: true, source: 'bookmarks', autojoin: true, room_state: 'joined', last_activity: 5 });
        const { transport, store } = await seeded([room, ...three()]);
        const ctrlW = () => dispatchShortcut(new KeyboardEvent('keydown', { key: 'w', code: 'KeyW', ctrlKey: true, cancelable: true }), store);
        expect(ctrlW()).toBe(false);
        expect(transport.sent).toEqual([]);
        const opened = vi.spyOn(store, 'openChat').mockResolvedValue();
        const state = vi.spyOn(store, 'state', 'get').mockReturnValue({ ...store.state, openChat: 'b@x' });
        expect(ctrlW()).toBe(true);
        expect(transport.sent).toEqual([['chatlist', 'close', { acc: ACC, jid: 'b@x' }]]);
        expect(opened).toHaveBeenLastCalledWith('c@x', ACC);
        transport.sent = [];
        state.mockReturnValue({ ...store.state, openChat: 'r@x?join' });
        expect(ctrlW()).toBe(true);
        expect(store.ui.state.dialog?.type).toBe('confirm');
        expect(transport.sent).toEqual([]);
        // The self chat is never closed: the key goes through.
        state.mockReturnValue({ ...store.state, openChat: ACC });
        expect(ctrlW()).toBe(false);
    });
});

/*
 * The auto-download hosts from a file's menu (the user: "using right click
 * -- we can check smth like 'auto download from server.name.tld'"): one
 * checkable item per distinct foreign host, toggling `autofetch add` and
 * `remove`.
 */
// -- the status dots, optional (the user, 2026-10-12) ----------------------------

describe('Status dots', () => {
    it('draws a contact\'s presence dot by default, and none once Appearance turns the dots off, at once', async () => {
        const { el, store } = await list([chat({ jid: 'on@x', name: 'On', presence: 'available', last_activity: 10 })]);
        expect(showStatusDots(store)).toBe(true);
        expect(el.shadowRoot!.querySelector('.face .dot')).not.toBeNull();
        store.settings.set(STATUS_DOTS, '0');
        await el.updateComplete;
        expect(showStatusDots(store)).toBe(false);
        expect(el.shadowRoot!.querySelector('.face .dot')).toBeNull();
        store.settings.set(STATUS_DOTS, '1');
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('.face .dot')).not.toBeNull();
        el.remove();
    });

    it("is a switch in the Advanced fold of the Appearance and chats page, on by default", async () => {
        const { store } = await seeded([]);
        await import('../src/views/preferences.js');
        const el = document.createElement('aim-preferences') as HTMLElement & { store: Store; section: string; updateComplete: Promise<unknown> };
        el.store = store;
        el.section = 'appearance';
        document.body.appendChild(el);
        await el.updateComplete;
        // Among the rarely changed rows: drawn once the fold is opened.
        await el.updateComplete;
        const sw = el.shadowRoot!.querySelector<HTMLButtonElement>('.card.appearance .status-dots')!;
        expect(sw.getAttribute('aria-checked')).toBe('true');
        sw.click();
        expect(store.settings.get(STATUS_DOTS, '1')).toBe('0');
        el.remove();
    });
});

// -- the sort button's menu: order and what is shown (the user, 2026-10-12) -----

describe('the sort, and what the list shows', () => {
    const rows = () => [
        chat({ jid: 'pin@x', name: 'Pinned', last_activity: 1, pinned: 1, presence: 'offline' }),
        chat({ jid: 'on@x', name: 'Zed online', last_activity: 50, presence: 'available' }),
        chat({ jid: 'off@x', name: 'Off', last_activity: 40, presence: 'offline' }),
        chat({ jid: 'r@conf?join', name: 'Room', groupchat: true, last_activity: 30 }),
        chat({ jid: ACC, self: 1, last_activity: 20 }),
    ];

    it('defaults to activity and shows dialogs, rooms and offline contacts alike, with no switches of its own', async () => {
        const { store } = await seeded(rows());
        const a = chatActions(store);
        expect(a.sort).toBe('activity');
        // What the list shows is the tags' work now: no `shown` state left.
        expect('shown' in a).toBe(false);
        expect('setShown' in a).toBe(false);
        expect(a.visible(store.state.chats).map((c) => c.jid)).toEqual(['pin@x', 'on@x', 'off@x', 'r@conf?join', ACC]);
        expect(a.untagged(store.state.chats).map((c) => c.jid)).toEqual(['pin@x', 'on@x', 'off@x', 'r@conf?join', ACC]);
    });

    it('keeps the sort as a setting, the pins on top under either, and tells its listeners', async () => {
        const { store, transport } = await seeded(rows());
        const a = chatActions(store);
        const heard = vi.fn();
        const off = a.subscribe(heard);
        transport.sent = [];
        a.setSort('name');
        expect(transport.sent).toContainEqual(['setting', 'set', { key: 'chatlist_sort', value: 'name' }]);
        expect(heard).toHaveBeenCalled();
        expect(a.visible(store.state.chats).map((c) => c.jid)).toEqual(['pin@x', ACC, 'off@x', 'r@conf?join', 'on@x']);
        a.setSort('activity');
        expect(a.sort).toBe('activity');
        off();
    });
});

// -- #61: a Telegram contact is found by its @username ---------------------

describe('the search finds a Telegram contact by its @username (#61)', () => {
    const TG = {
        jid: 'tg.x',
        name: 'Telegram',
        category: 'gateway',
        type: 'telegram',
        features: ['jabber:iq:gateway'],
        identities: [{ category: 'gateway', type: 'telegram', name: 'Telegram' }],
    };
    const rows = () => [
        chat({ jid: '100200300@tg.x', name: 'Lapacho Tea', last_activity: 300 }),
        chat({ jid: 'mira@x', name: 'Mira', last_activity: 200 }),
    ];
    const roster: RosterItem[] = [{ jid: '500600700@tg.x', name: 'Riho', approved: true, groups: [], subscription: 'both' }];

    afterEach(() => vi.useRealTimers());

    it('asks the linked gateway whose @username it is and finds the chat and the roster contact by it', async () => {
        const { transport, store } = await seeded(rows(), roster);
        const a = chatActions(store);
        const moved = vi.fn();
        a.subscribe(moved);
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        a.setFilter('@lapacho');
        expect(a.chats(store.state.chats)).toEqual([]);
        // Nothing listed the gateways yet: the domain is asked, and the
        // gateway once it is known to be linked.
        await vi.advanceTimersByTimeAsync(USERNAME_ASK_MS);
        expect(transport.calls('gateway', 'translate')).toEqual([]);
        transport.answer('search', 'services', [TG] as never);
        await vi.advanceTimersByTimeAsync(0);
        for (const asked of transport.calls('presence', 'get').filter(([x]) => x.jid === 'tg.x')) {
            transport.deliver(['result', asked[1]!, { show: '', status: 'linked', priority: 0, idle_since: 0, client: {} }]);
        }
        await vi.advanceTimersByTimeAsync(0);
        expect(transport.calls('gateway', 'translate').map(([x]) => x)).toEqual([{ acc: ACC, jid: 'tg.x', address: '@lapacho' }]);
        transport.answer('gateway', 'translate', '100200300@tg.x');
        await vi.advanceTimersByTimeAsync(0);
        expect(a.chats(store.state.chats).map((c) => c.jid)).toEqual(['100200300@tg.x']);
        expect(moved).toHaveBeenCalled();
        // Known now: found without asking again, also without the @.
        a.setFilter('');
        a.setFilter('@Lapacho');
        await vi.advanceTimersByTimeAsync(USERNAME_ASK_MS);
        expect(transport.calls('gateway', 'translate')).toHaveLength(1);
        a.setFilter('lapacho');
        expect(a.chats(store.state.chats).map((c) => c.jid)).toEqual(['100200300@tg.x']);
        // A roster contact with no chat, by the @username its vCard gave (contact-info).
        a.rememberUsername('500600700@tg.x', '@riho_m');
        a.setFilter('@riho_m');
        expect(a.contacts(store.state.chats).map((c) => c.jid)).toEqual(['500600700@tg.x']);
        // An unknown @username the gateway does not know finds nothing; ordinary words ask nobody.
        a.setFilter('@nobody_here');
        await vi.advanceTimersByTimeAsync(USERNAME_ASK_MS);
        transport.fail('gateway', 'translate', 'item-not-found');
        await vi.advanceTimersByTimeAsync(0);
        expect(a.visible(store.state.chats)).toEqual([]);
        a.setFilter('mira');
        await vi.advanceTimersByTimeAsync(USERNAME_ASK_MS);
        expect(transport.calls('gateway', 'translate')).toHaveLength(2);
    });

    it('asks nobody with no Telegram linked, and takes only @username-shaped names', async () => {
        const { transport, store } = await seeded(rows(), roster);
        const a = chatActions(store);
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        a.setFilter('@lapacho');
        await vi.advanceTimersByTimeAsync(USERNAME_ASK_MS);
        expect(transport.calls('gateway', 'translate')).toEqual([]);
        a.rememberUsername('mira@x', 'Mira Nick');
        expect(a.usernameOf('mira@x')).toBe('');
        a.rememberUsername('Mira@X', '@MiraM');
        expect(a.usernameOf('mira@x')).toBe('@miram');
    });
});


// anotherim-js#99: a delete for everyone that tacky could not send (the row
// not ours, gone, or with no id to name it by) says so instead of nothing.
describe('Delete for everyone', () => {
    it('says why when tacky refuses the retraction, and nothing when it goes', async () => {
        const { transport, store } = await seeded();
        const own = { ...HISTORY['pavel@another.im']!.find((m) => m.is_outgoing)!, id: 'r1' };
        vi.spyOn(store.ui, 'choose').mockResolvedValue('confirm');
        const toast = vi.spyOn(store.ui, 'toast');
        const chan = { jid: 'chan@telegram.example' } as ChatEntry;
        const refused = chooseDelete(store, ACC, chan, [own]);
        await vi.waitFor(() => expect(transport.calls('message', 'retract')).toHaveLength(1));
        expect(transport.calls('message', 'retract')[0]![0]).toEqual({ acc: ACC, chat: 'chan@telegram.example', id: 'r1' });
        transport.fail('message', 'retract', 'No such message to retract');
        await refused;
        expect(toast).toHaveBeenCalledWith('Message not deleted: No such message to retract');
        toast.mockClear();
        const sent = chooseDelete(store, ACC, chan, [own]);
        await vi.waitFor(() => expect(transport.calls('message', 'retract')).toHaveLength(2));
        transport.answer('message', 'retract', '');
        await sent;
        expect(toast).not.toHaveBeenCalled();
    });

    // Issue #252 K125: Saved messages has no "everyone"; the same retraction, named for what it reaches.
    it('reads "Delete on all my devices" in the chat with oneself, and retracts as elsewhere', async () => {
        const { transport, store } = await seeded();
        const own = { ...HISTORY['pavel@another.im']!.find((m) => m.is_outgoing)!, id: 'r2' };
        const choose = vi.spyOn(store.ui, 'choose').mockResolvedValue('confirm');
        const done = chooseDelete(store, ACC, { jid: ACC } as ChatEntry, [own]);
        await vi.waitFor(() => expect(transport.calls('message', 'retract')).toHaveLength(1));
        expect(choose.mock.calls[0]![0]).toMatchObject({ confirm: 'Delete on all my devices', alternate: 'Delete on this device' });
        expect(transport.calls('message', 'retract')[0]![0]).toEqual({ acc: ACC, chat: ACC, id: 'r2' });
        transport.answer('message', 'retract', '');
        await done;
        choose.mockClear();
        void chooseDelete(store, ACC, { jid: 'pavel@another.im' } as ChatEntry, [own]);
        await vi.waitFor(() => expect(choose).toHaveBeenCalled());
        expect(choose.mock.calls[0]![0]).toMatchObject({ confirm: 'Delete for everyone' });
    });
});

// An edit that did not go says so (lane ED, as #99's delete): refused at
// once by tacky (no such message, not ours, no id, no encryption), or
// refused after it went (`message <EditRefused>`, the row put back by
// tacky's <Edited>).
describe('Edit', () => {
    it('says why when tacky refuses the edit, and nothing when it goes', async () => {
        const { transport, store } = await seeded();
        const own = { ...HISTORY['pavel@another.im']!.find((m) => m.is_outgoing)!, id: 'r1' };
        const toast = vi.spyOn(store.ui, 'toast');
        const d = drafts(store);
        d.edit(ACC, 'pavel@another.im', own);
        d.setText(ACC, 'pavel@another.im', 'fixed');
        d.send(ACC, 'pavel@another.im');
        await vi.waitFor(() => expect(transport.calls('message', 'edit')).toHaveLength(1));
        expect(transport.calls('message', 'edit')[0]![0]).toEqual({ acc: ACC, chat: 'pavel@another.im', id: 'r1', body: 'fixed' });
        transport.fail('message', 'edit', 'Not our message: only its author edits it');
        await vi.waitFor(() => expect(toast).toHaveBeenCalledWith('Edit not sent: Not our message: only its author edits it', 4000));
        toast.mockClear();
        d.edit(ACC, 'pavel@another.im', own);
        d.setText(ACC, 'pavel@another.im', 'fixed again');
        d.send(ACC, 'pavel@another.im');
        await vi.waitFor(() => expect(transport.calls('message', 'edit')).toHaveLength(2));
        transport.answer('message', 'edit', '');
        await flush();
        expect(toast).not.toHaveBeenCalled();
    });

    it('says why when the edit comes back refused', async () => {
        const { transport, store } = await seeded();
        const toast = vi.spyOn(store.ui, 'toast');
        transport.event('message', 'EditRefused', { acc: ACC, jid: 'chan@telegram.example', id: 'r1', timestamp: 1, condition: 'item-not-found', error: 'Telegram has no such message' });
        transport.event('message', 'EditRefused', { acc: ACC, jid: 'chan@telegram.example', id: 'r1', timestamp: 1, condition: 'not-acceptable', error: '' });
        transport.event('message', 'EditRefused', { acc: 'other@another.im', jid: 'x@y', id: 'r2', timestamp: 2, condition: 'forbidden', error: 'no' });
        await flush();
        expect(toast.mock.calls).toEqual([
            ['Edit not sent: Telegram has no such message', 4000],
            ['Edit not sent: not-acceptable', 4000],
        ]);
    });
});
