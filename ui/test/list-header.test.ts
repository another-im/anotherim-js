// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { chatActions } from '../src/state/chat-actions.js';
import { Store } from '../src/state/store.js';
import '../src/views/chat-list.js';
import '../src/views/features.js';
import type { AimChatList } from '../src/views/chat-list.js';
import { SEARCH_BAR_KEY } from '../src/views/chat-list.js';
import { chatlistView } from '../src/state/chatlist-view.js';
import { fakeBackend, flush } from './fake-transport.js';
import { presenceTones } from '../src/views/chat-row-styles.js';
import { AimChatList as ChatListClass } from '../src/views/chat-list.js';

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
        expect(el.shadowRoot!.querySelector('.me .state')!.classList.contains('dot--good')).toBe(true);
        el.remove();
    });

    it('colours the dot and the line by the status sheet\'s tones, Extended away and Free to chat too (#91)', async () => {
        const { transport, el } = await mounted();
        for (const [, token] of transport.calls('account', 'list')) {
            transport.deliver(['result', token!, ['ann@another.im']]);
        }
        await flush();
        transport.event('account', 'Enabled', { acc: 'ann@another.im' });
        transport.event('conn', 'State', { acc: 'ann@another.im', state: 'connected' });
        await flush();
        const css = [ChatListClass.styles].flat(Infinity as 1).map((x) => (x as { cssText?: string }).cssText ?? '').join('\n');
        // The status sheet's dot colour for a tone (chat-row-styles.ts presenceTones).
        const sheet = [presenceTones.cssText].join('');
        const rule = (text: string, selector: string, prop: string) => {
            const esc = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
            return new RegExp(`(?:^|[},\\s])${esc}\\s*\\{[^}]*?${prop}:\\s*([^;]+);`).exec(text)?.[1]?.trim() ?? '';
        };
        for (const [show, tone, colour] of [
            ['xa', 'xa', 'var(--presence-xa)'],
            ['chat', 'free', 'var(--presence-chat)'],
            ['away', 'busy', 'var(--warning)'],
            ['dnd', 'bad', 'var(--negative)'],
            ['available', 'good', 'var(--positive)'],
        ] as const) {
            transport.event('presence', 'Own', { acc: 'ann@another.im', show: show === 'available' ? '' : show, status: '' });
            await flush();
            await el.updateComplete;
            const dot = el.shadowRoot!.querySelector('.me .state')!;
            expect([show, [...dot.classList].filter((c) => c.startsWith('dot--'))]).toEqual([show, [`dot--${tone}`]]);
            // The dot's class is the status sheet's own rule, in this list's styles.
            expect(css).toContain(`.dot--${tone} {`);
            expect(rule(sheet, `.dot--${tone}`, tone === 'xa' ? 'box-shadow' : 'background')).toContain(colour);
            const line = el.shadowRoot!.querySelector('.heading .presence')!;
            expect(line.classList.contains(`presence--${tone}`)).toBe(true);
            expect([show, rule(css, `.presence.presence--${tone}`, 'color')]).toEqual([show, colour]);
        }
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

    it('has the chat header\'s hover: no colour, the row\'s words in the header\'s popover, not a native tooltip (2026-11-03)', async () => {
        const { el } = await mounted();
        const me = el.shadowRoot!.querySelector<HTMLButtonElement>('.title .me')!;
        expect(me.hasAttribute('title')).toBe(false);
        const pop = me.querySelector('.presence-pop')!;
        expect(pop.getAttribute('role')).toBe('tooltip');
        expect(pop.querySelector('.pop-jid')!.textContent).toBe('ann@another.im');
        expect(pop.querySelector('.pop-line')!.textContent).toBe(me.querySelector('.heading .presence')!.textContent);
        const text = [(el.constructor as unknown as { styles: unknown }).styles].flat(Infinity).map((s) => (s as { cssText?: string }).cssText ?? '').join('\n');
        expect(text).not.toMatch(/\.me:hover\s*[,{]/);
        expect(text).toMatch(/\.me:hover \.presence-pop,\s*\.me:focus-visible \.presence-pop\s*\{[^}]*transition: opacity 120ms ease 500ms;/);
        el.remove();
    });

    it('opens the account menu from the row: Set status through Service discovery, Change account only with more than one account', async () => {
        const { store, el } = await mounted();
        el.shadowRoot!.querySelector<HTMLButtonElement>('.me')!.click();
        const labels = store.ui.state.menu!.items.map((i) => i.label);
        // The account's own items (2026-11-05), Calls among them; no account listed yet, so no Change account; Settings the gear's.
        expect(labels).toEqual(['Set status…', 'My profile', 'Saved messages', 'Calls', 'Contacts', 'Bookmarks', 'Stickers', 'Service discovery']);
        store.ui.state.menu!.items.find((i) => i.label === 'Set status…')!.run();
        expect(store.ui.state.sheets.map((s) => s.kind)).toEqual(['presence']);
        store.ui.closeAll();
        // Service discovery on the menu itself; Connection info is My profile's More.
        el.shadowRoot!.querySelector<HTMLButtonElement>('.me')!.click();
        const disco = store.ui.state.menu!.items.find((i) => i.label === 'Service discovery')!;
        expect(disco.more).toBeFalsy();
        disco.run();
        expect(store.ui.state.sheets.map((s) => [s.kind, s.props])).toEqual([['disco', { acc: 'ann@another.im', jid: 'another.im' }]]);
        el.remove();
    });

    it('opens the aux menu on a right-click on the row: Add an account, XML console, Disconnect, Log out, Settings, the view checks', async () => {
        const { store, el } = await mounted();
        el.shadowRoot!.querySelector<HTMLButtonElement>('.me')!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, composed: true }));
        // No account listed yet (the backend has not said which).
        expect(store.ui.state.menu!.items.map((i) => i.label)).toEqual(['Add an account…', 'XML console', 'Disconnect', 'Log out…', 'Settings', 'Show workspaces', 'Show groups', 'Show search bar', 'Sort by name']);
        let asked = 0;
        el.addEventListener('add-account', () => asked++);
        store.ui.state.menu!.items[0]!.run();
        expect(asked).toBe(1);
        el.remove();
    });

    it('has the gear, the glass and the pencil, at the chat header tools\' size (no tags button since 2026-11-03)', async () => {
        const { el } = await mounted();
        const tools = [...el.shadowRoot!.querySelectorAll<HTMLButtonElement>('.title .tool')];
        expect(tools.map((b) => (b.classList.contains('settings') ? 'gear' : b.classList.contains('find') ? 'find' : b.classList.contains('tags-toggle') ? 'tags' : b.classList.contains('compose') ? 'compose' : 'other'))).toEqual(['gear', 'find', 'compose']);
        for (const b of tools) expect(b.querySelector('svg')!.getAttribute('width')).toBe('18');
        el.remove();
    });

    it('starts a new chat from the pencil\'s menu and from the floating button, in the picker', async () => {
        const { store, el } = await mounted();
        const compose = el.shadowRoot!.querySelector<HTMLButtonElement>('.title .compose')!;
        expect(compose.getAttribute('title')).toBe('New chat, group or channel');
        expect(compose.querySelector('svg')!.getAttribute('data-icon')).toBe('compose');
        // The pencil is a menu now: New chat first, then New room and Join room (one dialog), then the ways to find people.
        compose.click();
        const items = store.ui.state.menu!.items;
        expect(items.map((i) => i.label)).toEqual(['New chat…', 'New room…', 'Join room…', 'Find people', 'Invite a contact…']);
        expect(store.ui.state.menu!.up).toBeFalsy();
        items[0]!.run();
        expect(store.ui.state.sheets.map((s) => [s.kind, s.props])).toEqual([['new-chat', { acc: 'ann@another.im' }]]);
        store.ui.closeAll();
        compose.click();
        store.ui.state.menu!.items[1]!.run();
        expect(store.ui.state.sheets.map((s) => [s.kind, s.props])).toEqual([['create-room', { acc: 'ann@another.im' }]]);
        store.ui.closeAll();
        // The floating pencil (a phone's Write button) opens the same menu, upwards from itself.
        const fab = el.shadowRoot!.querySelector<HTMLButtonElement>('.fab')!;
        expect(fab.getAttribute('title')).toBe('New chat, group or channel');
        expect(fab.getAttribute('aria-haspopup')).toBe('menu');
        fab.click();
        expect(store.ui.state.sheets).toEqual([]);
        const menu = store.ui.state.menu!;
        expect(menu.up).toBe(true);
        expect(menu.items.map((i) => i.label)).toEqual(items.map((i) => i.label));
        menu.items[0]!.run();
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

    // The user, 2026-11-23: the list's menu has "Show search bar". On, the field is always out; off (the
    // default, as since 2026-11-04: hidden until asked for), the glass or Ctrl+F brings it out focused and
    // it goes again when the search is done: Esc, the cross, the glass, an empty blur, a chat opened.
    it('hides the search field by default; the glass brings it out for one search, which goes when done', async () => {
        const first = await mounted();
        first.el.chats = [{ jid: 'pavel@another.im', name: 'Pavel', groupchat: false, autojoin: false, last_activity: 1, unread: 0, unread_mentions: 0, approved: true, groups: [], acc: 'ann@another.im' } as never];
        await first.el.updateComplete;
        const root = first.el.shadowRoot!;
        const row = () => root.querySelector<HTMLElement>('.search-row')!;
        const input = () => root.querySelector<HTMLInputElement>('#chat-filter')!;
        const glass = () => root.querySelector<HTMLButtonElement>('.title .find')!;
        expect(chatlistView(first.store).searchShown).toBe(false);
        expect(row().hidden).toBe(true);
        expect(glass().getAttribute('aria-expanded')).toBe('false');
        // The field alone is on the row: no sort or folder button (2026-11-05).
        expect(row().querySelector('.sort, .tags-toggle')).toBeNull();
        glass().click();
        await first.el.updateComplete;
        await first.el.updateComplete;
        expect(row().hidden).toBe(false);
        expect(root.activeElement).toBe(input());
        expect(glass().getAttribute('aria-expanded')).toBe('true');
        // Words keep it out through a blur; Escape empties it, an empty blur puts it away.
        input().value = 'pav';
        input().dispatchEvent(new Event('input'));
        await first.el.updateComplete;
        input().dispatchEvent(new FocusEvent('blur'));
        await first.el.updateComplete;
        expect(row().hidden).toBe(false);
        input().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
        await first.el.updateComplete;
        expect(input().value).toBe('');
        input().dispatchEvent(new FocusEvent('blur'));
        await first.el.updateComplete;
        expect(row().hidden).toBe(true);
        // The glass twice: out, then away, the words with it.
        glass().click();
        await first.el.updateComplete;
        input().value = 'pav';
        input().dispatchEvent(new Event('input'));
        await first.el.updateComplete;
        glass().click();
        await first.el.updateComplete;
        expect(row().hidden).toBe(true);
        expect(input().value).toBe('');
        // A chat opened from what it found ends the search: away and empty.
        glass().click();
        await first.el.updateComplete;
        input().value = 'pav';
        input().dispatchEvent(new Event('input'));
        await first.el.updateComplete;
        root.querySelector<HTMLButtonElement>('ul.chats li button.row')!.click();
        await first.el.updateComplete;
        expect(row().hidden).toBe(true);
        expect(input().value).toBe('');
        // Without an account the glass is on a bare header line, and the field is away by default there too.
        first.el.acc = '';
        await first.el.updateComplete;
        expect(row().hidden).toBe(true);
        expect(root.querySelector('.title.bare .find')).not.toBeNull();
        first.el.remove();
    });

    it('with Show search bar on, the field is always out: the glass only puts the caret in it, an empty blur and the cross leave it', async () => {
        const { store, el } = await mounted();
        const root = el.shadowRoot!;
        const row = () => root.querySelector<HTMLElement>('.search-row')!;
        const input = () => root.querySelector<HTMLInputElement>('#chat-filter')!;
        chatlistView(store).setSearchShown(true);
        await el.updateComplete;
        expect(row().hidden).toBe(false);
        root.querySelector<HTMLButtonElement>('.title .find')!.click();
        await el.updateComplete;
        await el.updateComplete;
        expect(row().hidden).toBe(false);
        expect(root.activeElement).toBe(input());
        input().dispatchEvent(new FocusEvent('blur'));
        await el.updateComplete;
        expect(row().hidden).toBe(false);
        input().value = 'pav';
        input().dispatchEvent(new Event('input'));
        await el.updateComplete;
        root.querySelector<HTMLButtonElement>('.close-search')!.click();
        await el.updateComplete;
        expect(input().value).toBe('');
        expect(row().hidden).toBe(false);
        chatlistView(store).setSearchShown(false);
        await el.updateComplete;
        expect(row().hidden).toBe(true);
        el.remove();
    });

    it('puts a search away when another account comes to the front: no words, no row, and the next account’s list unfiltered', async () => {
        localStorage.removeItem(SEARCH_BAR_KEY);
        const { store, el } = await mounted();
        const root = el.shadowRoot!;
        const row = () => root.querySelector<HTMLElement>('.search-row')!;
        const input = () => root.querySelector<HTMLInputElement>('#chat-filter')!;
        root.querySelector<HTMLButtonElement>('.title .find')!.click();
        await el.updateComplete;
        input().value = 'pav';
        input().dispatchEvent(new Event('input'));
        await el.updateComplete;
        expect(chatActions(store).filter).toBe('pav');
        el.acc = 'ann@example.org';
        await el.updateComplete;
        expect(input().value).toBe('');
        expect(row().hidden).toBe(true);
        expect(chatActions(store).filter).toBe('');
        // A row brought out and left empty: the empty blur puts it away, and another switch leaves it so.
        root.querySelector<HTMLButtonElement>('.title .find')!.click();
        await el.updateComplete;
        input().dispatchEvent(new FocusEvent('blur'));
        await el.updateComplete;
        el.acc = 'ann@another.im';
        await el.updateComplete;
        expect(row().hidden).toBe(true);
        el.remove();
        localStorage.removeItem(SEARCH_BAR_KEY);
    });

    it('draws only the glass on the header line without an account', async () => {
        const { el } = await mounted();
        el.acc = '';
        await el.updateComplete;
        const line = el.shadowRoot!.querySelector('.title')!;
        expect(line.classList.contains('bare')).toBe(true);
        expect([...line.querySelectorAll('button')].map((b) => b.className)).toEqual(['tool find']);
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
