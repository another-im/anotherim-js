// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { Store } from '../src/state/store.js';
import '../src/views/chat-list.js';
import '../src/views/features.js';
import type { AimChatList } from '../src/views/chat-list.js';
import { SEARCH_BAR_KEY } from '../src/views/chat-list.js';
import { fakeBackend, flush } from './fake-transport.js';

/*
 * The conversations header, ChatListHeader.qml's: our avatar with the
 * connection's dot, our name over our presence (the connection's words
 * while the link is down), the search glass and the pencil.
 */
describe('the chat list header', () => {
    async function mounted() {
        const { transport, backend } = await fakeBackend();
        const store = new Store(backend);
        const el = document.createElement('aim-chat-list') as AimChatList;
        el.store = store;
        el.acc = 'ann@another.im';
        document.body.appendChild(el);
        await el.updateComplete;
        return { transport, store, el };
    }

    it('names us, with the connection in words under the name until it is up', async () => {
        const { el } = await mounted();
        const heading = el.shadowRoot!.querySelector('.heading')!;
        expect(heading.querySelector('strong')!.textContent).toBe('ann');
        expect(heading.querySelector('.presence')!.textContent).toBe('checking…');
        el.remove();
    });

    it('says Online under the name once connected, and the status text when there is one', async () => {
        const { transport, el } = await mounted();
        for (const [, token] of transport.calls('account', 'list')) {
            transport.deliver(['result', token!, ['ann@another.im']]);
        }
        await flush();
        transport.event('account', 'Enabled', { acc: 'ann@another.im' });
        transport.event('conn', 'State', { acc: 'ann@another.im', state: 'connected' });
        await flush();
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('.heading .presence')!.textContent).toBe('Online');
        transport.event('presence', 'Own', { acc: 'ann@another.im', show: 'dnd', status: 'In a meeting' });
        await flush();
        await el.updateComplete;
        const presence = el.shadowRoot!.querySelector('.heading .presence')!;
        expect(presence.textContent).toBe('In a meeting');
        expect(presence.classList.contains('presence--bad')).toBe(true);
        el.remove();
    });

    it('turns its dot good once the account is connected', async () => {
        const { transport, el } = await mounted();
        // Nothing is claimed until the enabled set is known (`statusKnown`).
        for (const [, token] of transport.calls('account', 'list')) {
            transport.deliver(['result', token!, ['ann@another.im']]);
        }
        await flush();
        transport.event('account', 'Enabled', { acc: 'ann@another.im' });
        transport.event('conn', 'State', { acc: 'ann@another.im', state: 'connected' });
        await flush();
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('.me .state')!.classList.contains('state--good')).toBe(true);
        el.remove();
    });

    it('makes the whole row the account button, with the app’s own title bar too, and opens the menu from the keyboard', async () => {
        // The user, 2026-10-12: "it should be clickable along full width.
        // now clickable only in nickname window". The layout is the WebKit
        // smoke's (header csd); here, the rule that makes it, and the button.
        const { AimChatList: List } = await import('../src/views/chat-list.js');
        const text = [List.styles].flat(Infinity).map((s) => (s as { cssText?: string }).cssText ?? '').join('\n');
        const rule = /\n\s*\.me \{([^}]*)\}/.exec(text)![1]!;
        expect(rule).toMatch(/flex: 1;/);
        expect(rule).not.toMatch(/--csd-flex/);
        const { store, el } = await mounted();
        const me = el.shadowRoot!.querySelector<HTMLButtonElement>('.title .me')!;
        expect(me.tagName).toBe('BUTTON');
        // Avatar, name and presence are all inside it: a press on any of them is the button's.
        for (const sel of ['.face', '.heading strong', '.heading .presence']) expect(me.querySelector(sel)).not.toBeNull();
        // A button is Enter and Space for the keyboard; its click opens the menu.
        me.focus();
        me.click();
        expect(store.ui.state.menu?.items.map((i) => i.label)).toContain('My profile');
        el.remove();
    });

    it("opens the account menu from the row: Add an account, Set status, My profile, Saved messages, Contacts, Calls, Settings, More", async () => {
        const { store, el } = await mounted();
        el.shadowRoot!.querySelector<HTMLButtonElement>('.me')!.click();
        const labels = store.ui.state.menu!.items.map((i) => i.label);
        // No account listed yet (the backend has not said which): the rest as Telegram's menu has it.
        expect(labels).toEqual(['Add an account…', 'Set status…', 'My profile', 'Saved messages', 'Contacts', 'Calls', 'Settings', 'More']);
        expect(labels).not.toContain('Disable');
        store.ui.state.menu!.items.find((i) => i.label === 'Set status…')!.run();
        expect(store.ui.state.sheets.map((s) => s.kind)).toEqual(['presence']);
        // Running an item closed the menu; open it again for the next.
        el.shadowRoot!.querySelector<HTMLButtonElement>('.me')!.click();
        let asked = 0;
        el.addEventListener('add-account', () => asked++);
        store.ui.state.menu!.items.find((i) => i.label === 'Add an account…')!.run();
        expect(asked).toBe(1);
        store.ui.closeAll();
        // More opens in its place; Service discovery is there, Connection info is not (My profile's More has it).
        el.shadowRoot!.querySelector<HTMLButtonElement>('.me')!.click();
        store.ui.state.menu!.items.find((i) => i.label === 'More')!.run();
        expect(store.ui.state.menu!.items.map((i) => i.label)).not.toContain('Connection info');
        store.ui.state.menu!.items.find((i) => i.label === 'Service discovery')!.run();
        expect(store.ui.state.sheets.map((s) => [s.kind, s.props])).toEqual([['disco', { acc: 'ann@another.im', jid: 'another.im' }]]);
        el.remove();
    });

    it('has the glass, the tags button and the pencil, at the chat header tools\' size, and no burger', async () => {
        const { el } = await mounted();
        const tools = [...el.shadowRoot!.querySelectorAll<HTMLButtonElement>('.title .tool')];
        expect(tools.map((b) => (b.classList.contains('find') ? 'find' : b.classList.contains('tags-toggle') ? 'tags' : b.classList.contains('compose') ? 'compose' : 'other'))).toEqual(['find', 'tags', 'compose']);
        for (const b of tools) expect(b.querySelector('svg')!.getAttribute('width')).toBe('18');
        el.remove();
    });

    it('ends the account menu with More, on a line of its own, with its chevron', async () => {
        const { store, el } = await mounted();
        el.shadowRoot!.querySelector<HTMLButtonElement>('.title .me')!.click();
        const more = store.ui.state.menu!.items.at(-1)!;
        expect(more.label).toBe('More');
        expect(more.separator).toBe(true);
        expect(more.more).toBe(true);
        el.remove();
    });

    it('starts a new chat from the pencil\'s menu and from the floating button, in the picker', async () => {
        const { store, el } = await mounted();
        const compose = el.shadowRoot!.querySelector<HTMLButtonElement>('.title .compose')!;
        expect(compose.getAttribute('title')).toBe('New chat');
        expect(compose.querySelector('svg')!.getAttribute('data-icon')).toBe('compose');
        // The pencil is a menu now: New chat first, then the ways to find or make a chat.
        compose.click();
        const items = store.ui.state.menu!.items;
        expect(items.map((i) => i.label)).toEqual(['New chat…', 'Saved messages', 'Join room…', 'Find people…', 'Invite a contact…']);
        items[0]!.run();
        expect(store.ui.state.sheets.map((s) => [s.kind, s.props])).toEqual([['new-chat', { acc: 'ann@another.im' }]]);
        store.ui.closeAll();
        const fab = el.shadowRoot!.querySelector<HTMLButtonElement>('.fab')!;
        expect(fab.getAttribute('title')).toBe('New chat');
        fab.click();
        expect(store.ui.state.sheets.map((s) => s.kind)).toEqual(['new-chat']);
        el.remove();
    });

    it('leads the search field with the glass, and no New chat without an account', async () => {
        const { el } = await mounted();
        const box = el.shadowRoot!.querySelector('.search-box')!;
        expect(box.querySelector('svg')!.getAttribute('data-icon')).toBe('search');
        expect(box.querySelector('#chat-filter')!.getAttribute('placeholder')).toBe('Search');
        el.acc = '';
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('.compose')).toBeNull();
        expect(el.shadowRoot!.querySelector('.fab')).toBeNull();
        el.remove();
    });

    // The user, 2026-10-13: "set default state of roster search bar as visible. but if user presses
    // search button - it should remember it should be hidden. no sync, just local".
    it('shows the search field by default; the glass puts it away and back, and this browser remembers', async () => {
        localStorage.removeItem(SEARCH_BAR_KEY);
        const first = await mounted();
        let root = first.el.shadowRoot!;
        const row = () => root.querySelector<HTMLElement>('.search-row')!;
        const input = () => root.querySelector<HTMLInputElement>('#chat-filter')!;
        const glass = () => root.querySelector<HTMLButtonElement>('.title .find')!;
        expect(row().hidden).toBe(false);
        expect(glass().getAttribute('aria-expanded')).toBe('true');
        // Escape empties the field and leaves it out; an empty blur too.
        input().value = 'pav';
        input().dispatchEvent(new Event('input'));
        await first.el.updateComplete;
        input().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
        await first.el.updateComplete;
        expect(input().value).toBe('');
        input().dispatchEvent(new FocusEvent('blur'));
        await first.el.updateComplete;
        expect(row().hidden).toBe(false);
        // The glass puts it away, the filter with it, and it is remembered here.
        input().value = 'pav';
        input().dispatchEvent(new Event('input'));
        await first.el.updateComplete;
        glass().click();
        await first.el.updateComplete;
        expect(row().hidden).toBe(true);
        expect(input().value).toBe('');
        expect(localStorage.getItem(SEARCH_BAR_KEY)).toBe('0');
        first.el.remove();
        // A new list (the next start) keeps it away; the glass brings it back, with the caret in it.
        const second = await mounted();
        root = second.el.shadowRoot!;
        expect(row().hidden).toBe(true);
        glass().click();
        await second.el.updateComplete;
        await second.el.updateComplete;
        expect(row().hidden).toBe(false);
        expect(root.activeElement).toBe(input());
        expect(localStorage.getItem(SEARCH_BAR_KEY)).toBe('1');
        // Without an account there is no glass, so the field stays out.
        glass().click();
        await second.el.updateComplete;
        second.el.acc = '';
        await second.el.updateComplete;
        expect(row().hidden).toBe(false);
        second.el.remove();
        localStorage.removeItem(SEARCH_BAR_KEY);
    });

    it('draws no header line without an account', async () => {
        const { el } = await mounted();
        el.acc = '';
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('.title')).toBeNull();
        el.remove();
    });
});

describe('the catch-up ring', () => {
    async function connected() {
        const { transport, backend } = await fakeBackend();
        const store = new Store(backend);
        const el = document.createElement('aim-chat-list') as AimChatList;
        el.store = store;
        el.acc = 'ann@another.im';
        document.body.appendChild(el);
        await el.updateComplete;
        for (const [, token] of transport.calls('account', 'list')) {
            transport.deliver(['result', token!, ['ann@another.im']]);
        }
        await flush();
        transport.event('account', 'Enabled', { acc: 'ann@another.im' });
        transport.event('conn', 'State', { acc: 'ann@another.im', state: 'connected' });
        await flush();
        await el.updateComplete;
        return { transport, store, el };
    }

    it("turns right of the presence while the account's own archive walk runs, not a room's, and goes with the link", async () => {
        const { transport, el } = await connected();
        const acc = 'ann@another.im';
        const ring = () => el.shadowRoot!.querySelector('.heading .spinner');
        expect(ring()).toBeNull();
        // A room's bracket carries the room: the chat's business, not the header's.
        transport.event('message', 'CatchupStarted', { acc, jid: 'room@muc.example' });
        await flush();
        await el.updateComplete;
        expect(ring()).toBeNull();
        transport.event('message', 'CatchupStarted', { acc, jid: '' });
        await flush();
        await el.updateComplete;
        expect(ring()).not.toBeNull();
        expect(ring()!.getAttribute('title')).toBe('Catching up on the archive');
        transport.event('message', 'CatchupDone', { acc, jid: '', count: 12 });
        await flush();
        await el.updateComplete;
        expect(ring()).toBeNull();

        // A walk the link took down settles without a <CatchupDone>.
        transport.event('message', 'CatchupStarted', { acc, jid: '' });
        await flush();
        await el.updateComplete;
        expect(ring()).not.toBeNull();
        transport.event('conn', 'State', { acc, state: 'waiting', retry_in: 500, attempt: 1 });
        await flush();
        await el.updateComplete;
        expect(ring()).toBeNull();
        el.remove();
    });
});
