// @vitest-environment happy-dom
/**
 * The chat with oneself (STORAGE.md §6.2-§6.3): the synthetic row before the
 * first message, and since 2026-10-27 a row and a header like any contact's,
 * the contact being us -- our name, our picture, our address -- with no
 * "Saved messages" and no bookmark, and no entry of its own in the pencil's
 * menu (My profile's Open chat opens it).
 */
import { describe, expect, it, vi } from 'vitest';
import type { ChatEntry } from '../src/protocol/model.js';
import { CHATS } from '../src/protocol/mock/fixtures.js';
import { Store } from '../src/state/store.js';
import { isSelfChat, selfEntry, selfName, withSelfRow } from '../src/state/self-chat.js';
import { ownPresence } from '../src/state/own-presence.js';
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
        expect(labels).toEqual(['Join room…', 'Find people…', 'Invite a contact…']);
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

    it('takes our own name from the store, and follows it', async () => {
        const { store } = await seeded([selfEntry(ACC), chat({ jid: PAVEL, name: 'Pavel' })]);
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

    it('heads the self chat as a contact\'s: our name, our picture, our address under it', async () => {
        const view = document.createElement('aim-chat-view') as AimChatView;
        view.acc = ACC;
        view.chat = selfEntry(ACC);
        view.messages = [];
        await mount(view);
        const header = view.shadowRoot!.querySelector('header')!;
        expect(header.querySelector('.name')?.textContent?.trim()).toBe('ann');
        expect(header.querySelector('.subject.self-address')?.textContent?.trim()).toBe(ACC);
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
