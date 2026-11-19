// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import type { RosterItem } from '../src/protocol/model.js';
import { Store } from '../src/state/store.js';
import { bookmarks } from '../src/state/bookmarks.js';
import { directories } from '../src/state/people.js';
import '../src/views/contacts-sheet.js';
import type { AimContactsSheet } from '../src/views/contacts-sheet.js';
import { flush } from './fake-transport.js';

const ACC = 'ann@another.im';
const BOB = 'bob@example.org';

const item = (jid: string, name: string): RosterItem => ({ jid, name, groups: [], subscription: 'both', approved: true });
const ROSTERS: Record<string, RosterItem[]> = {
    [ACC]: [item('mira@example.org', 'Mira')],
    [BOB]: [item('olga@example.org', 'Olga'), item('igor@example.org', 'Igor')],
};

const settle = async (el: { updateComplete: Promise<unknown> }) => {
    for (let i = 0; i < 4; i++) await flush();
    await el.updateComplete;
};

async function window_(accounts: string[]) {
    const backend = new Backend(new MockTransport({ autoScript: false, accounts }), { timeoutMs: 2000 });
    await backend.start();
    const store = new Store(backend);
    await store.begin();
    const rosterGet = vi.spyOn(store.api, 'rosterGet').mockImplementation(async (acc) => ROSTERS[acc] ?? []);
    const el = document.createElement('aim-contacts-sheet') as AimContactsSheet;
    el.store = store;
    el.acc = ACC;
    document.body.appendChild(el);
    await settle(el);
    const root = el.shadowRoot!;
    const names = () => [...root.querySelectorAll('.contact-list .entry:not(.room) .picker-row .name')].map((n) => n.textContent!.trim());
    const select = async () => {
        const sel = root.querySelector('aim-account-select');
        await sel?.updateComplete;
        return sel?.shadowRoot!.querySelector<HTMLButtonElement>('button.account-select') ?? null;
    };
    return { store, el, root, names, select, rosterGet };
}

afterEach(() => {
    document.body.replaceChildren();
});

describe('the Contacts window\'s account (the user, 2026-10-31: "looking just great (but still missing account)")', () => {
    it('has no selector with one account', async () => {
        const { root, select } = await window_([ACC]);
        expect(await select()).toBeNull();
        expect(root.querySelector('aim-sheet')!.getAttribute('heading')).toBe('Contacts');
    });

    it("has the compact selector in its header, and the account picked is the one listed, its rooms and directory asked for, the ways in opened on it", async () => {
        const { store, el, root, names, select, rosterGet } = await window_([ACC, BOB]);
        expect(root.querySelector('aim-account-select')!.getAttribute('slot')).toBe('header');
        expect((await select())!.querySelector('.name')!.textContent).toBe('ann');
        expect(names()).toEqual(['Mira']);
        const marks = vi.spyOn(bookmarks(store), 'refresh');
        const dirs = vi.spyOn(directories(store), 'ensure');
        const menu = vi.spyOn(store.ui, 'menu').mockImplementation(() => {});
        (await select())!.click();
        const items = menu.mock.calls.at(-1)![0].items as Array<{ label: string; checked?: boolean; run: () => void }>;
        expect(items.map((i) => [i.label, i.checked])).toEqual([
            ['ann', true],
            ['bob', false],
        ]);
        items[1]!.run();
        await settle(el);
        expect(el.acc).toBe(BOB);
        expect(rosterGet).toHaveBeenLastCalledWith(BOB);
        expect(marks).toHaveBeenCalledWith(BOB);
        expect(dirs).toHaveBeenCalledWith(BOB);
        expect((await select())!.querySelector('.name')!.textContent).toBe('bob');
        expect(names()).toEqual(['Igor', 'Olga']);
        const open = vi.spyOn(store.ui, 'open');
        root.querySelector<HTMLButtonElement>('[slot=actions].action[data-action="add-contact"]')!.click();
        expect(open).toHaveBeenCalledWith('add-contact', { acc: BOB });
    });

    it('lists the account brought to the front while it is open, and its own pick moves only the window (the user, 2026-11-18)', async () => {
        const { store, el, names, select, rosterGet } = await window_([ACC, BOB]);
        expect(store.state.activeAccount).toBe(ACC);
        expect(names()).toEqual(['Mira']);
        store.selectAccount(BOB);
        await settle(el);
        expect(el.acc).toBe(BOB);
        expect(rosterGet).toHaveBeenLastCalledWith(BOB);
        expect((await select())!.querySelector('.name')!.textContent).toBe('bob');
        expect(names()).toEqual(['Igor', 'Olga']);
        // The window's own selector leaves the app's account where it is.
        const menu = vi.spyOn(store.ui, 'menu').mockImplementation(() => {});
        (await select())!.click();
        (menu.mock.calls.at(-1)![0].items[0] as { run: () => void }).run();
        await settle(el);
        expect(el.acc).toBe(ACC);
        expect(store.state.activeAccount).toBe(BOB);
        expect(names()).toEqual(['Mira']);
        // A store change that is not a switch keeps the window's pick.
        store.ui.toast('hello');
        await settle(el);
        expect(el.acc).toBe(ACC);
    });

    it('leaves a selection behind with the account it was made in', async () => {
        const { el, root, store, select } = await window_([ACC, BOB]);
        el.selecting = true;
        await el.updateComplete;
        expect(root.querySelector('.batch')).not.toBeNull();
        const menu = vi.spyOn(store.ui, 'menu').mockImplementation(() => {});
        (await select())!.click();
        (menu.mock.calls.at(-1)![0].items[1] as { run: () => void }).run();
        await settle(el);
        expect(el.selecting).toBe(false);
        expect(root.querySelector('.batch')).toBeNull();
    });
});
