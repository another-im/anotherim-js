// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import type { RosterItem } from '../src/protocol/model.js';
import { Store } from '../src/state/store.js';
import { bookmarks, type RoomBookmark } from '../src/state/bookmarks.js';
import { chatActions } from '../src/state/chat-actions.js';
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
    // The account in front is remembered; each window starts with ann in front.
    localStorage.clear();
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

describe('the Contacts window follows the front account only once the work in hand is done (review of #129, H2/M2)', () => {
    const ROOM: RoomBookmark = { jid: 'pond@conference.another.im', name: 'The duck pond', nick: 'ann', password: 'quack', autojoin: true, state: 'idle', reason: '', notification: 'unspecified', pinned: false, listed: [] };

    const fillAndSave = async (el: AimContactsSheet, root: ShadowRoot) => {
        const field = (id: string) => root.querySelector<HTMLInputElement>(`#${id}`)!;
        for (const [id, v] of [
            ['bookmark-jid', 'pond@conference.another.im'],
            ['bookmark-nick', 'ann'],
            ['bookmark-password', 'quack'],
        ]) {
            const f = field(id!);
            f.value = v!;
            f.dispatchEvent(new Event('input'));
            await el.updateComplete;
        }
        root.querySelector<HTMLFormElement>('#bookmark-form')!.dispatchEvent(new Event('submit', { cancelable: true }));
        await settle(el);
    };

    it('a bookmark editor opened for one account saves there after the front moved, and the window follows once it is closed', async () => {
        const { store, el, root, names } = await window_([ACC, BOB]);
        const save = vi.spyOn(bookmarks(store), 'save').mockImplementation(() => {});
        el.push({ kind: 'bookmark', jid: '' });
        await settle(el);
        store.selectAccount(BOB);
        await settle(el);
        expect(el.page).toBe('bookmark');
        expect(el.acc).toBe(ACC);
        await fillAndSave(el, root);
        expect(save).toHaveBeenCalledTimes(1);
        expect(save.mock.calls[0]![0]).toBe(ACC);
        expect(el.page).toBe('contacts');
        expect(el.acc).toBe(BOB);
        expect(names()).toEqual(['Igor', 'Olga']);
    });

    it("a bookmark editor's Remove goes to the account it was opened for, whatever is in front", async () => {
        const { store, el, root } = await window_([ACC, BOB]);
        vi.spyOn(bookmarks(store), 'find').mockImplementation((acc, jid) => (acc === ACC && jid === ROOM.jid ? ROOM : undefined));
        const remove = vi.spyOn(chatActions(store), 'removeBookmarkAndClose').mockImplementation(() => {});
        vi.spyOn(store.ui, 'confirm').mockResolvedValue(true);
        el.push({ kind: 'bookmark', jid: ROOM.jid });
        await settle(el);
        store.selectAccount(BOB);
        await settle(el);
        expect(el.acc).toBe(ACC);
        root.querySelector<HTMLButtonElement>('.bookmark-remove')!.click();
        await settle(el);
        expect(remove).toHaveBeenCalledWith(ACC, ROOM.jid);
        expect(el.page).toBe('contacts');
        expect(el.acc).toBe(BOB);
    });

    it('a selection in hand is kept across a switch of the front, and the window follows when it ends', async () => {
        const { store, el, root, names } = await window_([ACC, BOB]);
        el.selecting = true;
        await el.updateComplete;
        root.querySelector<HTMLButtonElement>('.contact-list .entry:not(.room) [aria-pressed]')!.click();
        await el.updateComplete;
        expect(el.selected().map((r) => r.jid)).toEqual(['mira@example.org']);
        store.selectAccount(BOB);
        await settle(el);
        expect(el.acc).toBe(ACC);
        expect(el.selecting).toBe(true);
        expect(el.selected().map((r) => r.jid)).toEqual(['mira@example.org']);
        expect(names()).toEqual(['Mira']);
        root.querySelector<HTMLButtonElement>('[slot=actions].cancel')!.click();
        await settle(el);
        expect(el.selecting).toBe(false);
        expect(el.acc).toBe(BOB);
        expect(names()).toEqual(['Igor', 'Olga']);
    });

    it('a front that moved and came back while a page was open is no switch at all', async () => {
        const { store, el } = await window_([ACC, BOB]);
        el.push({ kind: 'bookmark', jid: '' });
        await settle(el);
        const moved = vi.spyOn(el, 'switchAccount');
        store.selectAccount(BOB);
        store.selectAccount(ACC);
        await settle(el);
        el.back();
        await settle(el);
        expect(el.acc).toBe(ACC);
        expect(moved).not.toHaveBeenCalled();
    });

    it('an empty group made in the window stays with its account across a switch, and is there again when it is listed', async () => {
        const { store, el } = await window_([ACC, BOB]);
        const menu = vi.spyOn(store.ui, 'menu').mockImplementation(() => {});
        vi.spyOn(store.ui, 'prompt').mockResolvedValue('Pond');
        el.groupsMenu(ROSTERS[ACC]![0]!, { x: 0, y: 0 });
        const items = menu.mock.calls.at(-1)![0].items as Array<{ label: string; run: () => void }>;
        items.find((i) => i.label === 'New group…')!.run();
        await settle(el);
        expect(el.groups()).toContain('Pond');
        store.selectAccount(BOB);
        await settle(el);
        expect(el.acc).toBe(BOB);
        expect(el.groups()).not.toContain('Pond');
        el.switchAccount(ACC);
        await settle(el);
        expect(el.groups()).toContain('Pond');
    });
});
