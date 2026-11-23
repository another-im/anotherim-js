// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { ACCOUNT } from '../src/protocol/mock/fixtures.js';
import { Store } from '../src/state/store.js';
import { accountsState } from '../src/state/accounts.js';
import { unreadTotal } from '../src/state/unread.js';
import { accountLine, accountMenuItems, accountSwitcherItems, appMenuItems, changeAccountItems } from '../src/views/account-menu.js';
import '../src/views/chat-list.js';
import '../src/views/overlays.js';
import type { AimOverlays } from '../src/views/overlays.js';
import { WAIT } from './timing.js';

/*
 * The account menu a click opens, as laid out on 2026-11-01 (the user:
 * "status, profile, saved, contacts, bookmarks, stickers, service
 * discovery, xml console, (delimeter), change account -> (account one,
 * account two, delimeter, add account...), disconnect/reconnect ..., log
 * out"): the other accounts are no longer at its head (#62) but under
 * Change account ›, which lists every account and Add an account….
 * Calls came in above Contacts the same day, out of the list header's "…",
 * which became the Settings gear.
 *
 * On 2026-11-05 XML console, Disconnect (Reconnect) and Log out… left it
 * for the aux menu (a right-click, a long press, the menu key), and Change
 * account › is there only with more than one account (the user: 'Only
 * "Switch account" stays, but it is shown ONLY when we have more than 1
 * accounts').
 */

const OWN = [
    'Set status…',
    'My profile',
    'Saved messages',
    'Calls',
    'Contacts',
    'Bookmarks',
    'Stickers',
    'Service discovery',
    'Change account',
];

async function withAccounts(extra: string[]) {
    const backend = new Backend(new MockTransport({ autoScript: false }), { timeoutMs: 2000 });
    await backend.start();
    const store = new Store(backend);
    await store.begin();
    const state = accountsState(store);
    for (const acc of extra) store.api.accountAdd({ acc, password: 'pw' });
    await vi.waitFor(() => {
        expect(store.state.accounts).toHaveLength(1 + extra.length);
        for (const acc of store.state.accounts) expect(state.known(acc)).toBe(true);
    }, WAIT);
    return { backend, store };
}

describe('the account menu', () => {
    it('is the account in front alone, with Change account last while there are other accounts', async () => {
        const { backend, store } = await withAccounts(['bob@example.org', 'cat@example.org']);
        const items = accountMenuItems(store, ACCOUNT);
        expect(items.map((i) => i.label)).toEqual(OWN);
        expect(items.some((i) => i.avatar)).toBe(false);
        // The line comes before Change account, which opens a menu of its own.
        expect(items.filter((i) => i.separator).map((i) => i.label)).toEqual(['Change account']);
        expect(items.find((i) => i.label === 'Change account')).toMatchObject({ more: true });
        // None of the account's actions: those are the aux menu's.
        for (const gone of ['XML console', 'Open new window', 'Disconnect', 'Reconnect', 'Log out…', 'Settings']) expect(items.map((i) => i.label)).not.toContain(gone);
        await backend.stop();
    });

    it('has no Change account with one account', async () => {
        const { backend, store } = await withAccounts([]);
        expect(accountMenuItems(store, ACCOUNT).map((i) => i.label)).toEqual(OWN.slice(0, -1));
        await backend.stop();
    });

    it('Bookmarks opens the Contacts window on its rooms alone, for the account', async () => {
        const { backend, store } = await withAccounts([]);
        accountMenuItems(store, ACCOUNT)
            .find((i) => i.label === 'Bookmarks')!
            .run();
        expect(store.ui.state.sheets.at(-1)).toMatchObject({ kind: 'contacts', props: { acc: ACCOUNT, only: 'rooms' } });
        await backend.stop();
    });

    it('XML console, in the aux menu, is the account’s own', async () => {
        const { backend, store } = await withAccounts(['bob@example.org']);
        const own = appMenuItems(store, 'bob@example.org', () => {}).find((i) => i.label === 'XML console')!;
        own.run();
        const { xmlConsoleDock } = await import('../src/state/xml-console-dock.js');
        expect(xmlConsoleDock(store).acc).toBe('bob@example.org');
        await backend.stop();
    });
});

describe('Change account', () => {
    it('lists every account, the one in front ticked, each other with what waits in it, then a line and Add an account…', async () => {
        const { backend, store } = await withAccounts(['bob@example.org', 'cat@example.org']);
        vi.spyOn(unreadTotal(store), 'of').mockImplementation((acc) => (acc === 'cat@example.org' ? 4 : 0));
        const add = vi.fn();
        const items = changeAccountItems(store, ACCOUNT, add);
        expect(items.filter((i) => i.avatar).map((i) => i.avatar!.acc)).toEqual([ACCOUNT, 'bob@example.org', 'cat@example.org']);
        expect(items[0]).toMatchObject({ checked: true, badge: 0 });
        expect(items[2]).toMatchObject({ checked: false, badge: 4 });
        const last = items.at(-1)!;
        expect(last).toMatchObject({ label: 'Add an account…', separator: true });
        last.run();
        expect(add).toHaveBeenCalledOnce();
        // The same entry as the aux menu draws for an account.
        const aux = accountSwitcherItems(store, ACCOUNT, () => {}, { x: 0, y: 0 }).find((i) => i.avatar?.acc === 'bob@example.org')!;
        expect({ ...items[1], run: 0, context: 0 }).toEqual({ ...aux, run: 0, context: 0 });
        await backend.stop();
    });

    it('opens in the account menu’s place, and a pick brings the account to the front', async () => {
        const { backend, store } = await withAccounts(['bob@example.org']);
        const at = { x: 12, y: 34 };
        accountMenuItems(store, ACCOUNT, () => {}, at)
            .find((i) => i.label === 'Change account')!
            .run();
        const menu = store.ui.state.menu!;
        expect(menu).toMatchObject(at);
        expect(menu.items.map((i) => i.label)).toEqual(['Back', 'ann', 'bob', 'Add an account…']);
        // Back draws the account menu again in the same place (the user,
        // 2026-11-01: "account menu -> change account -> no way back").
        expect(menu.items[0]).toMatchObject({ back: true });
        menu.items[0]!.run();
        const again = store.ui.state.menu!;
        expect(again).toMatchObject(at);
        expect(again.items.map((i) => i.label)).toEqual(OWN);
        again.items.find((i) => i.label === 'Change account')!.run();
        store.ui.state.menu!.items[2]!.run();
        expect(store.state.activeAccount).toBe('bob@example.org');
        await backend.stop();
    });

    it('a click on the account row opens the menu, and Change account the accounts in its place', async () => {
        const { backend, store } = await withAccounts(['bob@example.org']);
        const overlays = document.createElement('aim-overlays') as AimOverlays;
        overlays.store = store;
        const list = document.createElement('aim-chat-list') as HTMLElement & { store: Store; acc: string; updateComplete: Promise<unknown> };
        list.store = store;
        list.acc = ACCOUNT;
        document.body.replaceChildren(list, overlays);
        await list.updateComplete;
        list.shadowRoot!.querySelector<HTMLButtonElement>('.title .me')!.click();
        expect(store.ui.state.menu!.items.map((i) => i.label)).toEqual(OWN);
        store.ui.state.menu!.items.find((i) => i.label === 'Change account')!.run();
        await overlays.updateComplete;
        const menu = overlays.shadowRoot!.querySelector('.menu')!;
        const buttons = await vi.waitFor(() => {
            const b = [...menu.querySelectorAll<HTMLButtonElement>('button.item')];
            // Back, ann, bob, Add an account….
            expect(b.length).toBe(4);
            return b;
        }, WAIT);
        expect(buttons[0]!.textContent).toContain('Back');
        expect(buttons[0]!.querySelector('.icon-slot svg')).toBeTruthy();
        expect(buttons[2]!.querySelector('aim-avatar')).toBeTruthy();
        buttons[2]!.click();
        expect(store.state.activeAccount).toBe('bob@example.org');
        await backend.stop();
    });
});

describe('the aux menu from the keyboard', () => {
    it('opens on the menu key and on Shift+F10 on the account row, with Disconnect and Log out in it', async () => {
        const { backend, store } = await withAccounts([]);
        const list = document.createElement('aim-chat-list') as HTMLElement & { store: Store; acc: string; updateComplete: Promise<unknown> };
        list.store = store;
        list.acc = ACCOUNT;
        document.body.replaceChildren(list);
        await list.updateComplete;
        const row = list.shadowRoot!.querySelector<HTMLButtonElement>('.title .me')!;
        for (const init of [{ key: 'ContextMenu' }, { key: 'F10', shiftKey: true }]) {
            store.ui.closeMenu();
            const e = new KeyboardEvent('keydown', { ...init, bubbles: true, cancelable: true });
            row.dispatchEvent(e);
            expect(e.defaultPrevented).toBe(true);
            const labels = store.ui.state.menu!.items.map((i) => i.label);
            expect(labels).toContain('Disconnect');
            expect(labels).toContain('Log out…');
        }
        // A plain F10 is not the menu's.
        store.ui.closeMenu();
        row.dispatchEvent(new KeyboardEvent('keydown', { key: 'F10', bubbles: true, cancelable: true }));
        expect(store.ui.state.menu).toBeFalsy();
        await backend.stop();
    });
});

describe('Disconnect and Reconnect', () => {
    it('Disconnect disconnects the account for this run, kept enabled; the aux menu then offers Reconnect, which connects it again', async () => {
        const { backend, store } = await withAccounts([]);
        const accounts = accountsState(store);
        await vi.waitFor(() => expect(accounts.connState(ACCOUNT)).toBe('connected'), WAIT);
        appMenuItems(store, ACCOUNT, () => {})
            .find((i) => i.label === 'Disconnect')!
            .run();
        await vi.waitFor(() => expect(accounts.connState(ACCOUNT)).toBe('disconnected'), WAIT);
        expect(accounts.disconnected(ACCOUNT)).toBe(true);
        expect(accounts.enabled(ACCOUNT)).toBe(true);
        const items = appMenuItems(store, ACCOUNT, () => {});
        expect(items.map((i) => i.label)).not.toContain('Disconnect');
        items.find((i) => i.label === 'Reconnect')!.run();
        await vi.waitFor(() => expect(accounts.connState(ACCOUNT)).toBe('connected'), WAIT);
        expect(accounts.disconnected(ACCOUNT)).toBe(false);
        await backend.stop();
    });

    it('a disabled account is offered neither Disconnect nor Reconnect: Enable is Settings\'', async () => {
        const { backend, store } = await withAccounts([]);
        const accounts = accountsState(store);
        accounts.disable(ACCOUNT);
        await vi.waitFor(() => expect(accounts.enabled(ACCOUNT)).toBe(false), WAIT);
        const items = appMenuItems(store, ACCOUNT, () => {});
        expect(items.find((i) => i.label === 'Reconnect')).toBeUndefined();
        expect(items.find((i) => i.label === 'Disconnect')).toMatchObject({ disabled: true });
        expect(await accounts.reconnect(ACCOUNT)).toBe(false);
        expect(accounts.enabled(ACCOUNT)).toBe(false);
        await backend.stop();
    });

    it('a disconnected account says Disconnected on its row and in the menus, and a disabled one says disabled in Settings', async () => {
        const { backend, store } = await withAccounts([]);
        const accounts = accountsState(store);
        const list = document.createElement('aim-chat-list') as HTMLElement & { store: Store; acc: string; updateComplete: Promise<unknown>; requestUpdate(): void };
        list.store = store;
        list.acc = ACCOUNT;
        document.body.replaceChildren(list);
        const row = () => list.shadowRoot!.querySelector('.title .me .presence')!.textContent!.trim();
        await vi.waitFor(() => expect(accounts.connState(ACCOUNT)).toBe('connected'), WAIT);
        expect(accountLine(store, ACCOUNT).text).not.toBe('Disconnected');
        accounts.disconnect(ACCOUNT);
        await vi.waitFor(() => expect(accounts.disconnected(ACCOUNT)).toBe(true), WAIT);
        expect(accountLine(store, ACCOUNT).text).toBe('Disconnected');
        accounts.disable(ACCOUNT);
        await vi.waitFor(() => expect(accounts.enabled(ACCOUNT)).toBe(false), WAIT);
        expect(accountLine(store, ACCOUNT, 'disabled').text).toBe('disabled');
        list.requestUpdate();
        await list.updateComplete;
        expect(row()).toBe('Disconnected');
        await backend.stop();
    });

    it('setting a status connects a disconnected account first', async () => {
        const { backend, store } = await withAccounts([]);
        const accounts = accountsState(store);
        accounts.disconnect(ACCOUNT);
        await vi.waitFor(() => expect(accounts.disconnected(ACCOUNT)).toBe(true), WAIT);
        const { ownPresence } = await import('../src/state/own-presence.js');
        const reconnect = vi.spyOn(accounts, 'reconnect').mockResolvedValue(true);
        await ownPresence(store)
            .set(ACCOUNT, 'away', 'back soon')
            .catch(() => undefined);
        expect(reconnect).toHaveBeenCalledWith(ACCOUNT);
        await backend.stop();
    });

    it('Log out… asks first, and removes the account only on a yes', async () => {
        const { backend, store } = await withAccounts(['bob@example.org']);
        const accounts = accountsState(store);
        const remove = vi.spyOn(accounts, 'remove').mockImplementation(() => undefined);
        const confirm = vi.spyOn(store.ui, 'confirm').mockResolvedValueOnce(false).mockResolvedValueOnce(true);
        const logOut = () => appMenuItems(store, 'bob@example.org', () => {}).find((i) => i.label === 'Log out…')!;
        expect(logOut()).toMatchObject({ danger: true });
        logOut().run();
        await vi.waitFor(() => expect(confirm).toHaveBeenCalledTimes(1), WAIT);
        expect(remove).not.toHaveBeenCalled();
        logOut().run();
        await vi.waitFor(() => expect(remove).toHaveBeenCalledWith('bob@example.org'), WAIT);
        await backend.stop();
    });
});
