// @vitest-environment happy-dom
/**
 * The chat with oneself (STORAGE.md §6.2-§6.3): the synthetic row before the
 * first message, and since 2026-10-27 a row and a header like any contact's,
 * the contact being us -- our name, our picture, our address -- with no
 * "Saved messages" and no bookmark, and no entry of its own in the pencil's
 * menu (My profile's Open chat opens it). Since 2026-10-29 the account menu's
 * Saved messages opens it too, an entry alone, and its header says our own
 * status under our name. Since 2026-11-23 Appearance's "Show self contact as
 * Saved messages" (SAVED_MESSAGES, on by default) names it "Saved messages"
 * with a bookmark instead; switched off, the words are nowhere, the account
 * menu's entry being "Chat with myself". Either way its menus offer nothing
 * about another person (#140). A list or header drawn without a store has no
 * switch to read, and draws the contact's look.
 */
import { describe, expect, it, vi } from 'vitest';
import type { ChatEntry } from '../src/protocol/model.js';
import { CHATS } from '../src/protocol/mock/fixtures.js';
import { Store } from '../src/state/store.js';
import { isSelfChat, openSelfChat, savedMessages, selfEntry, selfMark, selfName, selfTitle, withSelfRow } from '../src/state/self-chat.js';
import { SAVED_MESSAGES } from '../src/state/preferences.js';
import { chatTitle } from '../src/state/stranger-name.js';
import { chatActions } from '../src/state/chat-actions.js';
import { accountMenuItems } from '../src/views/account-menu.js';
import '../src/views/drawer.js';
import { ownPresence } from '../src/state/own-presence.js';
import { blocking } from '../src/state/blocking.js';
import { matchesFilter } from '../src/state/chat-actions.js';
import { menuItems } from '../src/views/menus.js';
import type { AimAvatar } from '../src/views/avatar.js';
import type { AimChatList } from '../src/views/chat-list.js';
import type { AimChatView } from '../src/views/chat-view.js';
import '../src/views/features.js';
import '../src/views/chat-list.js';
import '../src/views/chat-view.js';
import { fakeBackend, flush } from './fake-transport.js';

const ACC = 'ann@another.im';
const PAVEL = 'pavel@another.im';

async function mount<T extends HTMLElement>(el: T): Promise<T> {
    document.body.appendChild(el);
    await (el as HTMLElement & { updateComplete?: Promise<unknown> }).updateComplete;
    return el;
}

function chat(over: Partial<ChatEntry> & Pick<ChatEntry, 'jid'>): ChatEntry {
    return {
        groupchat: false,
        autojoin: false,
        // A messaged chat, so the list shows it (CHATLIST.md §2).
        last_activity: 1,
        unread: 0,
        unread_mentions: 0,
        approved: true,
        groups: [],
        pinned: 0,
        ...over,
    };
}

/** A store on the fake transport whose active account is ACC. */
async function seeded(chats: ChatEntry[] = CHATS) {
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
    return { transport, backend, store };
}

describe('the self chat rule', () => {
    it('is the account JID, or the backend’s flag, never a room', () => {
        expect(isSelfChat(chat({ jid: ACC }), ACC)).toBe(true);
        expect(isSelfChat(chat({ jid: PAVEL, self: 1 }), ACC)).toBe(true);
        expect(isSelfChat(chat({ jid: PAVEL }), ACC)).toBe(false);
        expect(isSelfChat(chat({ jid: ACC, groupchat: true }), ACC)).toBe(false);
        expect(isSelfChat(chat({ jid: ACC }), '')).toBe(false);
    });

    it('adds a synthetic row only while the self chat is open and the backend has none', () => {
        const rows = [chat({ jid: PAVEL, name: 'Pavel' })];
        expect(withSelfRow(rows, ACC, PAVEL)).toBe(rows);
        expect(withSelfRow(rows, ACC, ACC).map((c) => c.jid)).toEqual([ACC, PAVEL]);
        const real = [chat({ jid: ACC, self: 1 }), ...rows];
        expect(withSelfRow(real, ACC, ACC)).toBe(real);
        expect(withSelfRow(rows, '', '')).toBe(rows);
        expect(selfEntry(ACC)).toMatchObject({ jid: ACC, self: 1, groupchat: false, source: 'free' });
    });
});

describe('the pencil\'s menu', () => {
    it('has no entry for the chat with oneself any more', async () => {
        const { store } = await seeded();
        const labels = menuItems('compose', {}, store).map((i) => i.label);
        expect(labels).toEqual(['Join room…', 'Find people', 'Invite a contact…']);
    });
});

describe('the name', () => {
    it('is our nick or vCard name, else our address\'s local part', async () => {
        expect(selfName(null, ACC)).toBe('ann');
        const { store } = await seeded();
        expect(selfName(store, ACC)).toBe('ann');
        vi.spyOn(ownPresence(store), 'name').mockReturnValue('Ann Lee');
        expect(selfName(store, ACC)).toBe('Ann Lee');
    });

    it('is what the search finds it by, beside its address; never "Saved messages"', () => {
        const self = selfEntry(ACC);
        expect(matchesFilter(self, 'lee', ACC, '', 'Ann Lee')).toBe(true);
        expect(matchesFilter(self, 'another.im', ACC)).toBe(true);
        expect(matchesFilter(self, 'saved', ACC, '', 'Ann Lee')).toBe(false);
        // Only the self chat answers to our name.
        expect(matchesFilter(chat({ jid: PAVEL, name: 'Pavel' }), 'lee', ACC, '', 'Ann Lee')).toBe(false);
    });
});

describe('the list and the header', () => {
    it('draws the self row as a contact\'s: our name and our picture, no bookmark', async () => {
        const el = document.createElement('aim-chat-list') as AimChatList;
        el.acc = ACC;
        el.chats = [selfEntry(ACC), chat({ jid: PAVEL, name: 'Pavel' })];
        await mount(el);
        const items = [...el.shadowRoot!.querySelectorAll('li')];
        expect(items.map((li) => li.querySelector('.name')?.textContent?.trim())).toEqual(['ann', 'Pavel']);
        expect(el.shadowRoot!.textContent).not.toContain('Saved messages');
        const avatars = items.map((li) => li.querySelector('aim-avatar') as AimAvatar);
        expect(avatars.map((a) => a.mark)).toEqual(['', '']);
        expect(avatars[0]!.jid).toBe(ACC);
        await avatars[0]!.updateComplete;
        expect(avatars[0]!.shadowRoot!.querySelector('.shape--mark')).toBeNull();
        el.remove();
    });

    it('takes our own name from the store, and follows it, Saved messages switched off', async () => {
        const { store } = await seeded([selfEntry(ACC), chat({ jid: PAVEL, name: 'Pavel' })]);
        store.settings.set(SAVED_MESSAGES, '0');
        const name = vi.spyOn(ownPresence(store), 'name').mockReturnValue('Ann Lee');
        const el = document.createElement('aim-chat-list') as AimChatList;
        el.store = store;
        el.acc = ACC;
        el.chats = [selfEntry(ACC), chat({ jid: PAVEL, name: 'Pavel' })];
        await mount(el);
        const names = () => [...el.shadowRoot!.querySelectorAll('li .name')].map((n) => n.textContent?.trim());
        expect(names()).toContain('Ann Lee');
        name.mockReturnValue('Annie');
        el.requestUpdate();
        await el.updateComplete;
        expect(names()).toContain('Annie');
        el.remove();
    });

    it('heads the self chat as a contact\'s: our name, our picture, our status under it', async () => {
        const view = document.createElement('aim-chat-view') as AimChatView;
        view.acc = ACC;
        view.chat = selfEntry(ACC);
        view.messages = [];
        await mount(view);
        const header = view.shadowRoot!.querySelector('header')!;
        expect(header.querySelector('.name')?.textContent?.trim()).toBe('ann');
        // Our status under it (2026-10-29), our address in its title.
        expect(header.querySelector('.subject.self-line')?.textContent?.trim()).toBe('Not available');
        expect(header.querySelector<HTMLElement>('.subject.self-line')?.title).toBe(ACC);
        expect((header.querySelector('aim-avatar') as AimAvatar).mark).toBe('');
        expect(header.textContent).not.toContain('Saved messages');
        view.chat = chat({ jid: PAVEL, name: 'Pavel' });
        await view.updateComplete;
        // A contact's line is their presence, not their JID (the popover has that).
        expect(view.shadowRoot!.querySelector('header .subject')?.textContent?.trim()).toBe('Not available');
        expect(view.shadowRoot!.querySelector('header .presence-pop .pop-jid')?.textContent?.trim()).toBe(PAVEL);
        expect((view.shadowRoot!.querySelector('header aim-avatar') as AimAvatar).mark).toBe('');
        view.remove();
    });
});

describe('the drawer\'s way to the chat with ourselves (the user, 2026-10-29; named by the switch since 2026-11-23)', () => {
    it('comes right after My profile as "Chat with myself" while the switch is off, and opens the chat with ourselves, the synthetic row standing in', async () => {
        const { store } = await seeded([chat({ jid: PAVEL, name: 'Pavel' })]);
        store.settings.set(SAVED_MESSAGES, '0');
        const items = accountMenuItems(store, ACC);
        expect(items.map((i) => i.label).slice(1, 4)).toEqual(['My profile', 'Chat with myself', 'Calls']);
        expect(items.map((i) => i.label)).not.toContain('Saved messages');
        const entry = items.find((i) => i.label === 'Chat with myself')!;
        expect(entry).toMatchObject({ icon: 'chatBubble', disabled: false });
        entry.run();
        await vi.waitFor(() => expect(store.state.openChat).toBe(ACC));
        expect(store.state.activeAccount).toBe(ACC);
        // No row from the backend yet: the list draws the synthetic one.
        expect(withSelfRow(store.state.chats, ACC, store.state.openChat)[0]).toMatchObject({ jid: ACC, self: 1 });
        expect(selfName(store, ACC)).toBe('ann');
    });

    it('is "Saved messages" with the bookmark by default, the switch on, opening the same chat', async () => {
        const { store } = await seeded([chat({ jid: PAVEL, name: 'Pavel' })]);
        const items = accountMenuItems(store, ACC);
        expect(items.map((i) => i.label).slice(1, 4)).toEqual(['My profile', 'Saved messages', 'Calls']);
        const saved = items.find((i) => i.label === 'Saved messages')!;
        expect(saved).toMatchObject({ icon: 'bookmark', disabled: false });
        saved.run();
        await vi.waitFor(() => expect(store.state.openChat).toBe(ACC));
    });

    it('opens nothing without an account', async () => {
        const { store } = await seeded();
        const open = vi.spyOn(store, 'openChat');
        await openSelfChat(store, '');
        expect(open).not.toHaveBeenCalled();
        expect(accountMenuItems(store, '').find((i) => i.label === 'Saved messages')!.disabled).toBe(true);
    });
});

describe('our status in the self chat\'s header (the user, 2026-10-29: "in chat with myself, my status is missing now")', () => {
    it('is the dot and our status, else our availability, offline while the account is down, and follows a change', async () => {
        const { transport, store } = await seeded([selfEntry(ACC)]);
        const view = document.createElement('aim-chat-view') as AimChatView;
        view.store = store;
        view.acc = ACC;
        view.chat = selfEntry(ACC);
        view.messages = [];
        await mount(view);
        const line = () => view.shadowRoot!.querySelector<HTMLElement>('header .subject.self-line')!;
        // The dot sits on the name line, after our name (the user, 2026-10-31); the line under it is words only.
        const nameDot = () => view.shadowRoot!.querySelector<HTMLElement>('header .who .title > .name + .dot');
        // Not connected: Not available, dim.
        expect(line().textContent?.trim()).toBe('Not available');
        expect(line().classList.contains('presence--off')).toBe(true);
        expect(nameDot()?.classList.contains('dot--off')).toBe(true);
        transport.event('conn', 'State', { acc: ACC, state: 'connected' });
        transport.event('presence', 'Own', { acc: ACC, show: 'available', status: '' });
        await flush();
        await view.updateComplete;
        await vi.waitFor(() => expect(line().textContent?.trim()).toBe('Online'));
        expect(line().dataset.line).toBe('state');
        expect(line().querySelector('.dot')).toBeNull();
        // Our online indicator, without a status too (2026-10-31).
        expect(nameDot()?.classList.contains('dot--good')).toBe(true);
        expect(line().title).toBe(ACC);
        // A status: the dot in the show's tone on the name line, the words plain under it.
        transport.event('presence', 'Own', { acc: ACC, show: 'dnd', status: '🎧 Recording' });
        await flush();
        await view.updateComplete;
        await vi.waitFor(() => expect(line().textContent?.trim()).toBe('🎧 Recording'));
        expect(line().dataset.line).toBe('status');
        expect(nameDot()?.classList.contains('dot--bad')).toBe(true);
        expect(line().querySelector('.dot')).toBeNull();
        expect(line().textContent).not.toMatch(/[“”"]/);
        // Busy without words; never a "Last seen" for ourselves.
        transport.event('presence', 'Own', { acc: ACC, show: 'dnd', status: '' });
        await flush();
        await view.updateComplete;
        await vi.waitFor(() => expect(line().textContent?.trim()).toBe('Busy'));
        expect(view.shadowRoot!.querySelector('header')!.textContent).not.toContain('Last seen');
        // The link drops: Not available again.
        transport.event('conn', 'State', { acc: ACC, state: 'disconnected' });
        await flush();
        await view.updateComplete;
        await vi.waitFor(() => expect(line().textContent?.trim()).toBe('Not available'));
        view.remove();
    });

    it('keeps an away or extended away we chose yellow and red, not the green of the chat on screen', async () => {
        const { transport, store } = await seeded([selfEntry(ACC)]);
        const view = document.createElement('aim-chat-view') as AimChatView;
        view.store = store;
        view.acc = ACC;
        view.chat = selfEntry(ACC);
        view.messages = [];
        await mount(view);
        const line = () => view.shadowRoot!.querySelector<HTMLElement>('header .subject.self-line')!;
        const nameDot = () => view.shadowRoot!.querySelector<HTMLElement>('header .who .title > .name + .dot');
        transport.event('conn', 'State', { acc: ACC, state: 'connected' });
        transport.event('presence', 'Own', { acc: ACC, show: 'away', status: '' });
        await flush();
        await view.updateComplete;
        await vi.waitFor(() => expect(nameDot()?.classList.contains('dot--busy')).toBe(true));
        expect(line().classList.contains('presence--busy')).toBe(true);
        expect(line().textContent?.trim()).toBe('Not available');
        transport.event('presence', 'Own', { acc: ACC, show: 'xa', status: '☕ Lunch' });
        await flush();
        await view.updateComplete;
        await vi.waitFor(() => expect(nameDot()?.classList.contains('dot--xa')).toBe(true));
        expect(line().textContent?.trim()).toBe('☕ Lunch');
        // Free to chat stays itself, and available is online.
        transport.event('presence', 'Own', { acc: ACC, show: 'available', status: '' });
        await flush();
        await view.updateComplete;
        await vi.waitFor(() => expect(nameDot()?.classList.contains('dot--good')).toBe(true));
        view.remove();
    });
});

describe('the self chat\'s menus (#140: "Block…", "Mute notifications…", "Rename…" and "Remove…" make no sense for it)', () => {
    const labels = (store: Store, menu: 'chat-row' | 'chat-header', c: ChatEntry) => menuItems(menu, { acc: ACC, chat: c }, store).map((i) => i.label);

    it('offers neither a contact\'s verbs nor a stranger\'s, from the row or the header, whether or not we are in our own roster', async () => {
        const { transport, store } = await seeded([chat({ jid: ACC, self: 1, source: 'roster', callable: true }), chat({ jid: PAVEL, source: 'roster', callable: true })]);
        // A server with blocking (XEP-0191), so Block… is there to be withheld.
        blocking(store);
        transport.event('blocking', 'Changed', { acc: ACC, list: [] });
        await flush();
        const rostered = store.state.chats.find((c) => c.jid === ACC)!;
        for (const self of [rostered, selfEntry(ACC)]) {
            // Refresh avatar is on My profile, under More, not on the row.
            expect(labels(store, 'chat-row', self)).toEqual(['Pin chat', 'Select', 'Clear history…']);
            for (const verb of ['Start call', 'Notifications', 'Mute…', 'Block…', 'Rename…', 'Remove…', 'Add to contacts']) expect(labels(store, 'chat-header', self)).not.toContain(verb);
        }
        // A contact keeps them all.
        const pavel = store.state.chats.find((c) => c.jid === PAVEL)!;
        expect(labels(store, 'chat-row', pavel)).toEqual(expect.arrayContaining(['Start call', 'Notifications', 'Rename…', 'Remove…', 'Block…']));
        expect(labels(store, 'chat-header', pavel)).toEqual(expect.arrayContaining(['Notifications', 'Block…']));
    });
});

describe('"Show self contact as Saved messages" (Appearance, the user, 2026-11-23)', () => {
    const labels = (store: Store, menu: 'chat-row' | 'chat-header', c: ChatEntry) => menuItems(menu, { acc: ACC, chat: c }, store).map((i) => i.label);

    it('is on by default, an install that never set it included (the user, 2026-11-23)', async () => {
        const { store } = await seeded([selfEntry(ACC), chat({ jid: PAVEL, name: 'Pavel' })]);
        vi.spyOn(ownPresence(store), 'name').mockReturnValue('Ann Lee');
        expect(store.settings.get(SAVED_MESSAGES, '')).toBe('');
        expect(savedMessages(store)).toBe(true);
        expect(selfTitle(store, ACC)).toBe('Saved messages');
        expect(selfMark(store)).toBe('bookmark');
        expect(chatTitle(store, ACC, chat({ jid: ACC, self: 1 }))).toBe('Saved messages');
    });

    it('off: the chat is ours by name and picture wherever it is named, never "Saved messages"', async () => {
        const { store } = await seeded([selfEntry(ACC), chat({ jid: PAVEL, name: 'Pavel' })]);
        vi.spyOn(ownPresence(store), 'name').mockReturnValue('Ann Lee');
        store.settings.set(SAVED_MESSAGES, '0');
        expect(savedMessages(store)).toBe(false);
        expect(selfTitle(store, ACC)).toBe('Ann Lee');
        expect(selfMark(store)).toBe('');
        // A notice's title and the Android shortcut's name (chatTitle), whatever name the row carries.
        expect(chatTitle(store, ACC, chat({ jid: ACC, self: 1, name: 'ann@another.im' }))).toBe('Ann Lee');
        expect(chatTitle(store, ACC, chat({ jid: PAVEL, name: 'Pavel', name_source: 'roster', source: 'roster' }))).toBe('Pavel');
        // The list's search finds it by our name, not by the words.
        const actions = chatActions(store);
        actions.setFilter('saved');
        expect(actions.visible(store.state.chats, ACC).map((c) => c.jid)).not.toContain(ACC);
        actions.setFilter('lee');
        expect(actions.visible(store.state.chats, ACC).map((c) => c.jid)).toContain(ACC);
        actions.setFilter('');
    });

    it('on, names the row, the header, a notice and the search "Saved messages" with a bookmark for a face, and follows the switch live', async () => {
        const { store } = await seeded([selfEntry(ACC), chat({ jid: PAVEL, name: 'Pavel' })]);
        vi.spyOn(ownPresence(store), 'name').mockReturnValue('Ann Lee');
        store.settings.set(SAVED_MESSAGES, '0');
        const list = document.createElement('aim-chat-list') as AimChatList;
        list.store = store;
        list.acc = ACC;
        list.chats = [selfEntry(ACC), chat({ jid: PAVEL, name: 'Pavel' })];
        await mount(list);
        const view = document.createElement('aim-chat-view') as AimChatView;
        view.store = store;
        view.acc = ACC;
        view.chat = selfEntry(ACC);
        view.messages = [];
        await mount(view);
        const rowName = () => list.shadowRoot!.querySelector('li .name')?.textContent?.trim();
        const rowMark = () => (list.shadowRoot!.querySelector('li aim-avatar') as AimAvatar).mark;
        const header = () => view.shadowRoot!.querySelector('header')!;
        expect(rowName()).toBe('Ann Lee');
        expect(rowMark()).toBe('');
        expect(header().querySelector('.name')?.textContent?.trim()).toBe('Ann Lee');

        store.settings.set(SAVED_MESSAGES, '1');
        await flush();
        await list.updateComplete;
        await view.updateComplete;
        expect(rowName()).toBe('Saved messages');
        expect(rowMark()).toBe('bookmark');
        // Pavel keeps his own.
        expect((list.shadowRoot!.querySelectorAll('li aim-avatar')[1] as AimAvatar).mark).toBe('');
        expect(header().querySelector('.name')?.textContent?.trim()).toBe('Saved messages');
        expect((header().querySelector('aim-avatar') as AimAvatar).mark).toBe('bookmark');
        // Our status stays under it (2026-10-29).
        expect(header().querySelector('.subject.self-line')).not.toBeNull();
        expect(chatTitle(store, ACC, chat({ jid: ACC, self: 1 }))).toBe('Saved messages');
        const actions = chatActions(store);
        actions.setFilter('saved');
        expect(actions.visible(store.state.chats, ACC).map((c) => c.jid)).toEqual([ACC]);
        actions.setFilter('');
        // Our name as an author is ours either way.
        expect(selfName(store, ACC)).toBe('Ann Lee');

        store.settings.set(SAVED_MESSAGES, '0');
        await flush();
        await list.updateComplete;
        await view.updateComplete;
        expect(rowName()).toBe('Ann Lee');
        expect(header().querySelector('.name')?.textContent?.trim()).toBe('Ann Lee');
        list.remove();
        view.remove();
    });

    it('leaves the menus as they are either way: nothing about another person, from the row or the header (#140)', async () => {
        const { transport, store } = await seeded([chat({ jid: ACC, self: 1, source: 'roster', callable: true }), chat({ jid: PAVEL, source: 'roster', callable: true })]);
        blocking(store);
        transport.event('blocking', 'Changed', { acc: ACC, list: [] });
        await flush();
        const self = store.state.chats.find((c) => c.jid === ACC)!;
        for (const on of ['0', '1']) {
            store.settings.set(SAVED_MESSAGES, on);
            // Refresh avatar is on My profile, under More, not on the row.
            expect(labels(store, 'chat-row', self)).toEqual(['Pin chat', 'Select', 'Clear history…']);
            const header = labels(store, 'chat-header', self);
            for (const verb of ['Start call', 'Notifications', 'Mute…', 'Block…', 'Rename…', 'Remove…', 'Add to contacts', 'Start secret chat']) expect(header).not.toContain(verb);
        }
    });
});
