// @vitest-environment happy-dom
/**
 * Saved messages: the chat with oneself (STORAGE.md §6.2-§6.3). The menu item
 * after New chat, the synthetic row before the first message, the label and
 * the bookmark in the list and in the header.
 */
import { describe, expect, it, vi } from 'vitest';
import type { ChatEntry } from '../src/protocol/model.js';
import { CHATS } from '../src/protocol/mock/fixtures.js';
import { Store } from '../src/state/store.js';
import { isSelfChat, selfEntry, withSelfRow } from '../src/state/self-chat.js';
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
    it('offers Saved messages first, and it opens the chat with oneself', async () => {
        const { store } = await seeded();
        const labels = menuItems('compose', {}, store).map((i) => i.label);
        expect(labels[0]).toBe('Saved messages');
        expect(labels).not.toContain('New chat…');
        const opened = vi.spyOn(store, 'openChat').mockResolvedValue();
        menuItems('compose', {}, store).find((i) => i.label === 'Saved messages')!.run();
        expect(opened).toHaveBeenCalledWith(ACC, ACC);
    });

    it('is disabled without an account', async () => {
        const { backend } = await fakeBackend();
        const store = new Store(backend);
        const item = menuItems('compose', {}, store).find((i) => i.label === 'Saved messages')!;
        expect(item.disabled).toBe(true);
    });
});

describe('the list and the header', () => {
    it('labels the self row Saved messages with a bookmark for a face', async () => {
        const el = document.createElement('aim-chat-list') as AimChatList;
        el.acc = ACC;
        el.chats = [selfEntry(ACC), chat({ jid: PAVEL, name: 'Pavel' })];
        await mount(el);
        const items = [...el.shadowRoot!.querySelectorAll('li')];
        expect(items.map((li) => li.querySelector('.name')?.textContent?.trim())).toEqual(['Saved messages', 'Pavel']);
        const avatars = items.map((li) => li.querySelector('aim-avatar') as AimAvatar);
        expect(avatars.map((a) => a.mark)).toEqual(['bookmark', '']);
        await avatars[0]!.updateComplete;
        expect(avatars[0]!.shadowRoot!.querySelector('.shape--mark svg')).not.toBeNull();
        expect(avatars[1]!.shadowRoot!.querySelector('.shape--mark')).toBeNull();
        el.remove();
    });

    it('heads the self chat with Saved messages, the bookmark, and no line under the name', async () => {
        const view = document.createElement('aim-chat-view') as AimChatView;
        view.acc = ACC;
        view.chat = selfEntry(ACC);
        view.messages = [];
        await mount(view);
        const header = view.shadowRoot!.querySelector('header')!;
        expect(header.querySelector('.name')?.textContent?.trim()).toBe('Saved messages');
        expect(header.querySelector('.subject')).toBeNull();
        expect((header.querySelector('aim-avatar') as AimAvatar).mark).toBe('bookmark');
        view.chat = chat({ jid: PAVEL, name: 'Pavel' });
        await view.updateComplete;
        // A contact's line is their presence, not their JID (the popover has that).
        expect(view.shadowRoot!.querySelector('header .subject')?.textContent?.trim()).toBe('Offline');
        expect(view.shadowRoot!.querySelector('header .presence-pop .pop-jid')?.textContent?.trim()).toBe(PAVEL);
        expect((view.shadowRoot!.querySelector('header aim-avatar') as AimAvatar).mark).toBe('');
        view.remove();
    });
});
