// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { ACCOUNT } from '../src/protocol/mock/fixtures.js';
import { Store } from '../src/state/store.js';
import { accountsState } from '../src/state/accounts.js';
import { dismissTopLayer } from '../src/state/shell.js';
import type { AimChatList } from '../src/views/chat-list.js';
import '../src/views/overlays.js';
import '../src/views/chat-list.js';
import '../src/views/features.js';
import type { AimOverlays } from '../src/views/overlays.js';

/*
 * The list header's two ways into the account menus (2026-10-27): a click
 * on the account row is the account menu (the other accounts since #62,
 * then Set status, My profile, Contacts, then Service discovery and
 * Stickers); a right-click, the context-menu key or a long press is
 * the aux one (the accounts, then the app's own items); and the "…" left of
 * the search glass is the app's items alone.
 */

async function header() {
    const backend = new Backend(new MockTransport({ autoScript: false, accounts: [ACCOUNT, 'work@example.org'] }), { timeoutMs: 2000 });
    await backend.start();
    const store = new Store(backend);
    await store.begin();
    accountsState(store);
    const overlays = document.createElement('aim-overlays') as AimOverlays;
    overlays.store = store;
    const el = document.createElement('aim-chat-list') as AimChatList;
    el.store = store;
    el.acc = ACCOUNT;
    document.body.replaceChildren(el, overlays);
    await el.updateComplete;
    const q = <T extends Element>(sel: string) => el.shadowRoot!.querySelector<T & HTMLElement>(sel)!;
    const labels = () => store.ui.state.menu?.items.map((i) => i.label) ?? [];
    return { backend, store, el, q, labels };
}

const contextmenu = () => new MouseEvent('contextmenu', { bubbles: true, cancelable: true, composed: true });
const touch = (type: string) => new PointerEvent(type, { pointerType: 'touch', clientX: 20, clientY: 20, bubbles: true, composed: true });

afterEach(() => vi.useRealTimers());

describe('the list header’s account menus', () => {
    it('opens the account menu on a click: the other account, then Set status, Service discovery then Stickers last', async () => {
        const { backend, store, q, labels } = await header();
        q('.me').click();
        // The account not in front first (#62), then the front one's own items.
        expect(store.ui.state.menu!.items.filter((i) => i.avatar).map((i) => i.avatar!.acc)).toEqual(['work@example.org']);
        expect(labels()[1]).toBe('Set status…');
        expect(labels().slice(-2)).toEqual(['Service discovery', 'Stickers…']);
        expect(labels()).not.toContain('Account settings');
        expect(labels()).not.toContain('Add an account…');
        await backend.stop();
    });

    it('opens the aux menu on a right-click or the context-menu key: the accounts, then Add an account, XML console, Settings', async () => {
        const { backend, store, q, labels } = await header();
        const e = contextmenu();
        q('.me').dispatchEvent(e);
        expect(e.defaultPrevented).toBe(true);
        expect(store.ui.state.menu!.items.filter((i) => i.avatar).map((i) => i.avatar!.acc)).toEqual([ACCOUNT, 'work@example.org']);
        expect(labels().slice(2, 5)).toEqual(['Add an account…', 'XML console', 'Settings']);
        // Esc and the back gesture close it, as any menu.
        expect(dismissTopLayer(store)).toBe(true);
        expect(store.ui.state.menu).toBeNull();
        await backend.stop();
    });

    it('opens the aux menu on a long press, and the click the finger ends with opens nothing else', async () => {
        const { backend, store, q, labels } = await header();
        vi.useFakeTimers();
        const me = q('.me');
        me.dispatchEvent(touch('pointerdown'));
        vi.advanceTimersByTime(600);
        expect(labels()).toContain('Add an account…');
        me.dispatchEvent(touch('pointerup'));
        me.click();
        expect(labels()).toContain('Add an account…');
        // A short tap is the account menu.
        store.ui.closeMenu();
        me.dispatchEvent(touch('pointerdown'));
        vi.advanceTimersByTime(100);
        me.dispatchEvent(touch('pointerup'));
        me.click();
        expect(labels()[1]).toBe('Set status…');
        expect(labels()).not.toContain('Add an account…');
        // A mouse held down is no long press.
        store.ui.closeMenu();
        me.dispatchEvent(new PointerEvent('pointerdown', { pointerType: 'mouse', bubbles: true }));
        vi.advanceTimersByTime(600);
        expect(store.ui.state.menu).toBeNull();
        vi.useRealTimers();
        await backend.stop();
    });

    it('has the "…" left of the search glass: Settings, Calls, XML console and the app’s, no accounts and no Add an account', async () => {
        const { backend, store, el, q, labels } = await header();
        const tools = [...el.shadowRoot!.querySelectorAll('.title > button')].map((b) => b.classList[b.classList.length - 1]);
        expect(tools.indexOf('find')).toBe(tools.indexOf('app-menu') + 1);
        expect(tools.indexOf('app-menu')).toBe(tools.indexOf('me') + 1);
        expect(q('.app-menu').getAttribute('aria-haspopup')).toBe('menu');
        expect(q('.app-menu .sr-only').textContent).toBe('More');
        q('.app-menu').click();
        expect(store.ui.state.menu!.items.some((i) => i.avatar)).toBe(false);
        expect(labels().slice(0, 3)).toEqual(['Settings', 'Calls', 'XML console']);
        expect(labels()).not.toContain('Add an account…');
        await backend.stop();
    });
});
