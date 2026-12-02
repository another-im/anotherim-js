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
import { AimDrawer } from '../src/views/drawer.js';
import { AimChatList as ChatListClass } from '../src/views/chat-list.js';

/*
 * The conversations header since the drawer (the user, 2026-11-23): the ☰,
 * the list's name (the workspace's, else Chats) over the connection's
 * words while the link is down, the search glass and the pencil.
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

    async function connect(transport: Awaited<ReturnType<typeof mounted>>['transport']) {
        for (const [, token] of transport.calls('account', 'list')) {
            transport.deliver(['result', token!, ['ann@another.im']]);
        }
        await flush();
        transport.event('account', 'Enabled', { acc: 'ann@another.im' });
        transport.event('conn', 'State', { acc: 'ann@another.im', state: 'connected' });
        await flush();
    }

    it('names the list Chats with no workspace, the connection in words under it until it is up, nothing once it is', async () => {
        const { transport, el } = await mounted();
        const heading = el.shadowRoot!.querySelector('.heading')!;
        expect(heading.querySelector('strong')!.textContent).toBe('Chats');
        expect(heading.querySelector('.presence')!.textContent).toBe('checking…');
        await connect(transport);
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('.heading .presence')).toBeNull();
        el.remove();
    });

    it("says the show in words on the drawer's head once connected with no status, then the status text, its dot and line in the status sheet's tones (#91)", async () => {
        const { transport, store, el } = await mounted();
        await connect(transport);
        // The identity in front (the store's, which a begun store sets from the account list).
        store.selectAccount('ann@another.im');
        const drawer = document.createElement('aim-drawer');
        drawer.store = store;
        document.body.appendChild(drawer);
        await drawer.updateComplete;
        const head = () => drawer.shadowRoot!.querySelector('.head')!;
        expect(head().querySelector('.names .line')!.textContent!.trim()).toBe('Online');
        const css = [AimDrawer.styles].flat(Infinity as 1).map((x) => (x as { cssText?: string }).cssText ?? '').join('\n');
        for (const [show, tone, colour] of [
            ['xa', 'xa', 'var(--presence-xa)'],
            ['chat', 'free', 'var(--presence-chat)'],
            ['away', 'busy', 'var(--warning)'],
            ['dnd', 'bad', 'var(--negative)'],
            ['available', 'good', 'var(--positive)'],
        ] as const) {
            transport.event('presence', 'Own', { acc: 'ann@another.im', show: show === 'available' ? '' : show, status: show === 'dnd' ? 'In a meeting' : '' });
            await flush();
            await drawer.updateComplete;
            const dot = head().querySelector('.face .dot')!;
            expect([show, [...dot.classList].filter((c) => c.startsWith('dot--'))]).toEqual([show, [`dot--${tone}`]]);
            expect(css).toMatch(new RegExp(`\\.dot--${tone} \\{[^}]*${colour.replace(/[()]/g, '\\$&')}`));
            if (show === 'dnd') {
                expect(head().querySelector('.names .line')!.textContent!.trim()).toBe('In a meeting');
                expect(head().querySelector('.names .line .presence')!.classList.contains('presence--bad')).toBe(true);
            }
        }
        drawer.remove();
        el.remove();
    });

    it("makes the title a button across the row, the app's own title bar too, which opens the view switches on a click, a right-click and the menu key", async () => {
        const text = [ChatListClass.styles].flat(Infinity).map((s) => (s as { cssText?: string }).cssText ?? '').join('\n');
        const rule = /\n\s*\.me \{([^}]*)\}/.exec(text)![1]!;
        expect(rule).toMatch(/flex: 1;/);
        const { store, el } = await mounted();
        const me = el.shadowRoot!.querySelector<HTMLButtonElement>('.title .me')!;
        expect(me.tagName).toBe('BUTTON');
        // The switches; New workspace only while Workspaces is on (off on a new installation; the user, 2026-11-27).
        const views = ['Show groups', 'Show search bar', 'Sort by name'];
        me.click();
        expect(store.ui.state.menu!.items.map((i) => i.label)).toEqual(views);
        store.ui.closeMenu();
        me.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, composed: true }));
        expect(store.ui.state.menu!.items.map((i) => i.label)).toEqual(views);
        store.ui.closeMenu();
        me.dispatchEvent(new KeyboardEvent('keydown', { key: 'F10', shiftKey: true, bubbles: true, cancelable: true, composed: true }));
        expect(store.ui.state.menu!.items.map((i) => i.label)).toEqual(views);
        el.remove();
    });

    it('has the ☰, the glass and the pencil, no gear and no account pictures; the pencil goes at phone width, where the floating one is', async () => {
        const { store, el } = await mounted();
        const tools = [...el.shadowRoot!.querySelectorAll<HTMLButtonElement>('.title .tool')];
        expect(tools.map((b) => b.classList[1])).toEqual(['menu', 'find', 'compose']);
        expect(tools[0]!.querySelector('svg')!.getAttribute('data-icon')).toBe('menu');
        for (const b of tools.slice(1)) expect(b.querySelector('svg')!.getAttribute('width')).toBe('18');
        expect(el.shadowRoot!.querySelector('.settings, .ws-accounts, aim-avatar.title')).toBeNull();
        const text = [ChatListClass.styles].flat(Infinity).map((s) => (s as { cssText?: string }).cssText ?? '').join('\n');
        expect(text).toMatch(/@media \(max-width: 720px\) \{\s*\.title \.compose \{\s*display: none;/);
        tools[0]!.click();
        expect(store.ui.state.sheets.map((s) => s.kind)).toEqual(['drawer']);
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

    /*
     * A press as an engine makes it, not element.click(): the mousedown,
     * whose default action -- unless cancelled -- moves the focus to the
     * button (the field's blur with it), a render, then the release and the
     * click. 0.9.0's glass put an empty search away on that blur and its
     * click brought it straight back (WebKitGTK and Chromium alike: one
     * press, away and out again), so the glass never closed the search.
     */
    async function press(el: AimChatList, button: () => HTMLButtonElement) {
        const b = button();
        if (b.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, composed: true, cancelable: true, button: 0, detail: 1 }))) b.focus();
        await el.updateComplete;
        // The row may have gone from under the pointer: the release then clicks nothing there.
        if (!b.isConnected || b.closest('[hidden]')) return;
        b.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, composed: true, button: 0, detail: 1 }));
        b.dispatchEvent(new MouseEvent('click', { bubbles: true, composed: true, cancelable: true, button: 0, detail: 1 }));
        await el.updateComplete;
        await el.updateComplete;
    }

    it('takes a real press on the glass and the cross once each: the glass opens and closes the search, the cross closes it', async () => {
        const { el } = await mounted();
        const root = el.shadowRoot!;
        const row = () => root.querySelector<HTMLElement>('.search-row')!;
        const input = () => root.querySelector<HTMLInputElement>('#chat-filter')!;
        const glass = () => root.querySelector<HTMLButtonElement>('.title .find')!;
        const cross = () => root.querySelector<HTMLButtonElement>('.close-search')!;
        await press(el, glass);
        expect(row().hidden).toBe(false);
        expect(root.activeElement).toBe(input());
        // The second press puts it away, and it stays away.
        await press(el, glass);
        expect(row().hidden).toBe(true);
        expect(glass().getAttribute('aria-expanded')).toBe('false');
        await el.updateComplete;
        expect(row().hidden).toBe(true);
        // Out again, and the cross puts it away.
        await press(el, glass);
        expect(row().hidden).toBe(false);
        await press(el, cross);
        expect(row().hidden).toBe(true);
        expect(root.activeElement).not.toBe(input());
        // With words: the glass takes them with the row.
        await press(el, glass);
        input().value = 'pav';
        input().dispatchEvent(new Event('input'));
        await el.updateComplete;
        await press(el, glass);
        expect(row().hidden).toBe(true);
        expect(input().value).toBe('');
        el.remove();
    });

    it('with Show search bar on, a real press on the glass or the cross is never one that does nothing', async () => {
        const { store, el } = await mounted();
        const root = el.shadowRoot!;
        const row = () => root.querySelector<HTMLElement>('.search-row')!;
        const input = () => root.querySelector<HTMLInputElement>('#chat-filter')!;
        const glass = () => root.querySelector<HTMLButtonElement>('.title .find')!;
        const cross = () => root.querySelector<HTMLButtonElement>('.close-search')!;
        chatlistView(store).setSearchShown(true);
        await el.updateComplete;
        // The glass puts the caret in the field; pressed again, the search is over: the caret out, the row still there.
        await press(el, glass);
        expect(root.activeElement).toBe(input());
        await press(el, glass);
        expect(root.activeElement).not.toBe(input());
        expect(row().hidden).toBe(false);
        // The cross: the words go and the caret with them, the row stays.
        await press(el, glass);
        input().value = 'pav';
        input().dispatchEvent(new Event('input'));
        await el.updateComplete;
        await press(el, cross);
        expect(input().value).toBe('');
        expect(root.activeElement).not.toBe(input());
        expect(row().hidden).toBe(false);
        // And on an empty field with the caret in it, the cross still takes the caret out.
        await press(el, glass);
        expect(root.activeElement).toBe(input());
        await press(el, cross);
        expect(root.activeElement).not.toBe(input());
        el.remove();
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
