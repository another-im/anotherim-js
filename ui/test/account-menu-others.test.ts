// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { ACCOUNT } from '../src/protocol/mock/fixtures.js';
import { Store } from '../src/state/store.js';
import { accountsState } from '../src/state/accounts.js';
import { unreadTotal } from '../src/state/unread.js';
import { accountMenuItems, accountSwitcherItems, otherAccountItems } from '../src/views/account-menu.js';
import '../src/views/chat-list.js';
import '../src/views/overlays.js';
import type { AimOverlays } from '../src/views/overlays.js';
import { WAIT } from './timing.js';

/*
 * #62 (bmt: "other accounts are visible and switchable on a normal click"):
 * the account menu a click opens lists the accounts not in front first,
 * then what the one in front does. One account: as before.
 */

const OWN = ['Set status…', 'My profile', 'Saved messages', 'Contacts', 'Service discovery', 'Stickers…'];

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

describe('the account menu with other accounts (#62)', () => {
    it('with one account has nothing new', async () => {
        const { backend, store } = await withAccounts([]);
        const items = accountMenuItems(store, ACCOUNT);
        expect(items.map((i) => i.label)).toEqual(OWN);
        expect(items.some((i) => i.avatar)).toBe(false);
        expect(items[0]!.separator).toBeFalsy();
        expect(otherAccountItems(store, ACCOUNT)).toEqual([]);
        await backend.stop();
    });

    it('with two lists the other one first, with picture, dot and status, a line, then the own items', async () => {
        const { backend, store } = await withAccounts(['bob@example.org']);
        const items = accountMenuItems(store, ACCOUNT);
        expect(items.map((i) => i.label)).toEqual(['bob', ...OWN]);
        expect(items[0]).toMatchObject({ avatar: { acc: 'bob@example.org', jid: 'bob@example.org' }, checked: false });
        expect(items[0]!.subtitle).toBeTruthy();
        expect(items[0]!.dot).toBeDefined();
        // The line between the accounts and Set status.
        expect(items[1]).toMatchObject({ label: 'Set status…', separator: true });
        // The same entry as the aux menu draws for that account.
        const aux = accountSwitcherItems(store, ACCOUNT, () => {}, { x: 0, y: 0 }).find((i) => i.avatar?.acc === 'bob@example.org')!;
        expect({ ...items[0], run: 0, context: 0 }).toEqual({ ...aux, run: 0, context: 0 });
        await backend.stop();
    });

    it('with three lists both others in the list order, each with what waits in it', async () => {
        const { backend, store } = await withAccounts(['bob@example.org', 'cat@example.org']);
        vi.spyOn(unreadTotal(store), 'of').mockImplementation((acc) => (acc === 'cat@example.org' ? 4 : 0));
        const items = accountMenuItems(store, ACCOUNT);
        expect(items.filter((i) => i.avatar).map((i) => i.avatar!.acc)).toEqual(['bob@example.org', 'cat@example.org']);
        expect(items.slice(2).map((i) => i.label)).toEqual(OWN);
        expect(items[1]).toMatchObject({ badge: 4 });
        expect(items[0]).toMatchObject({ badge: 0 });
        // From another account in front: the first one is listed, not the front.
        expect(accountMenuItems(store, 'bob@example.org').filter((i) => i.avatar).map((i) => i.avatar!.acc)).toEqual([ACCOUNT, 'cat@example.org']);
        await backend.stop();
    });

    it('picking another account brings it to the front, as the aux menu does', async () => {
        const { backend, store } = await withAccounts(['bob@example.org']);
        expect(store.state.activeAccount).toBe(ACCOUNT);
        accountMenuItems(store, ACCOUNT)[0]!.run();
        expect(store.state.activeAccount).toBe('bob@example.org');
        // Now the menu offers the first account back, and the own items are bob's.
        const items = accountMenuItems(store, 'bob@example.org');
        expect(items[0]!.avatar!.acc).toBe(ACCOUNT);
        items[2]!.run();
        expect(store.ui.state.sheets.at(-1)).toMatchObject({ kind: 'contact-info', props: { acc: 'bob@example.org', jid: 'bob@example.org' } });
        await backend.stop();
    });

    it('a click on the account row opens it with the other accounts first, and a pick on one switches', async () => {
        const { backend, store } = await withAccounts(['bob@example.org']);
        const overlays = document.createElement('aim-overlays') as AimOverlays;
        overlays.store = store;
        const list = document.createElement('aim-chat-list') as HTMLElement & { store: Store; acc: string; updateComplete: Promise<unknown> };
        list.store = store;
        list.acc = ACCOUNT;
        document.body.replaceChildren(list, overlays);
        await list.updateComplete;
        list.shadowRoot!.querySelector<HTMLButtonElement>('.title .me')!.click();
        expect(store.ui.state.menu!.items.map((i) => i.label)).toEqual(['bob', ...OWN]);
        await overlays.updateComplete;
        const menu = overlays.shadowRoot!.querySelector('.menu')!;
        const buttons = await vi.waitFor(() => {
            const b = [...menu.querySelectorAll<HTMLButtonElement>('button.item')];
            expect(b.length).toBeGreaterThan(OWN.length);
            return b;
        }, WAIT);
        const first = buttons[0]!;
        expect(first.querySelector('aim-avatar')).toBeTruthy();
        first.click();
        expect(store.state.activeAccount).toBe('bob@example.org');
        await backend.stop();
    });
});
