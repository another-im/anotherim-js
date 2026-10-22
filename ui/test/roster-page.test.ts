// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { RosterItem } from '../src/protocol/model.js';
import { Store } from '../src/state/store.js';
import type { MenuItem, MenuSpec } from '../src/state/ui.js';
import { ROSTER_CONFIRM_MS, filterRoster } from '../src/views/roster-page.js';
import '../src/views/contacts.js';
import '../src/views/contacts-sheet.js';
import type { AimContactsSheet } from '../src/views/contacts-sheet.js';
import { fakeBackend, flush } from './fake-transport.js';

/*
 * Show roster…, the roster page of Contacts & Bookmarks (roster-page.ts):
 * the roster by group, groups folded and counted, and the groups changed
 * with `roster item` and each contact's whole list of groups.
 */

const ACC = 'ann@another.im';
const ROSTER: RosterItem[] = [
    { jid: 'alice@tg.another.im', name: 'Alice', groups: ['Telegram'], subscription: 'both', approved: true },
    { jid: 'bob@tg.another.im', name: 'Bob', groups: [], subscription: 'to', approved: false },
    { jid: 'carol@example.org', name: 'Carol', groups: ['Work', 'Friends'], subscription: 'none', ask: 'subscribe', approved: false },
    { jid: 'dave@example.org', name: 'Dave', groups: ['Work'], subscription: 'from', approved: true },
];

async function mounted(roster: RosterItem[] = ROSTER) {
    const { transport, backend } = await fakeBackend();
    const store = new Store(backend);
    const rosterGet = vi.spyOn(store.api, 'rosterGet').mockResolvedValue(roster);
    const notify = vi.spyOn(store.backend, 'notify').mockImplementation(() => {});
    let menu: MenuSpec | null = null;
    vi.spyOn(store.ui, 'menu').mockImplementation((spec) => void (menu = { ...spec, items: spec.items.filter((i): i is MenuItem => !!i) } as MenuSpec));
    const el = document.createElement('aim-contacts-sheet') as AimContactsSheet;
    el.store = store;
    el.acc = ACC;
    el.start = [{ kind: 'roster' }];
    document.body.appendChild(el);
    await flush();
    await flush();
    await el.updateComplete;
    const root = el.shadowRoot!;
    const redraw = async () => {
        await flush();
        await flush();
        await el.updateComplete;
    };
    const jids = () => [...root.querySelectorAll<HTMLElement>('.roster-item')].map((r) => r.dataset.jid);
    const heads = () =>
        [...root.querySelectorAll<HTMLElement>('.group')].map((g) => `${g.querySelector('.group-name')!.textContent}:${g.querySelector('.group-count')!.textContent}`);
    const click = async (sel: string) => {
        root.querySelector<HTMLElement>(sel)!.click();
        await el.updateComplete;
    };
    const filter = async (q: string) => {
        const input = root.querySelector<HTMLInputElement>('#roster-search')!;
        input.value = q;
        input.dispatchEvent(new Event('input'));
        await el.updateComplete;
    };
    /** The contact's "…" menu. */
    const contactMenu = async (jid: string) => {
        await click(`.roster-item[data-jid="${jid}"] .row-more`);
        return menu!;
    };
    const pick = (label: string) => {
        const item = menu!.items.find((i) => i.label === label);
        if (!item) throw new Error(`no ${label} in ${menu!.items.map((i) => i.label).join(', ')}`);
        item.run();
    };
    const calls = () => notify.mock.calls.filter((c) => c[0] === 'roster').map(([, m, a]) => [m, a]);
    /** The roster after a push: read again on roster <Changed>. */
    const pushed = async (next: RosterItem[]) => {
        rosterGet.mockResolvedValue(next);
        transport.event('roster', 'Changed', { acc: ACC, action: 'update', jid: '' });
        await redraw();
    };
    return { transport, store, el, root, jids, heads, click, filter, contactMenu, pick, calls, pushed, redraw, rosterGet, menu: () => menu! };
}

afterEach(() => {
    vi.useRealTimers();
    document.body.replaceChildren();
    vi.restoreAllMocks();
});

describe('Show roster', () => {
    it('filters by address or name, caseless', () => {
        expect(filterRoster(ROSTER, 'TG.another.im').map((r) => r.jid)).toEqual(['alice@tg.another.im', 'bob@tg.another.im']);
        expect(filterRoster(ROSTER, 'carol').map((r) => r.jid)).toEqual(['carol@example.org']);
        expect(filterRoster(ROSTER, '  ')).toBe(ROSTER);
    });

    it('lists the roster by group, No group last, each group with its count; a contact in two groups is in both', async () => {
        const { root, jids, heads } = await mounted();
        expect(root.querySelector('aim-sheet')!.getAttribute('heading')).toBe('Roster');
        expect(heads()).toEqual(['Friends:1', 'Telegram:1', 'Work:2', 'No group:1']);
        expect(jids()).toEqual(['carol@example.org', 'alice@tg.another.im', 'carol@example.org', 'dave@example.org', 'bob@tg.another.im']);
        expect([...root.querySelectorAll('.roster-item .state')].map((s) => s.textContent)).toEqual([
            'Not subscribed, asked',
            'Both ways',
            'Not subscribed, asked',
            'Sees you',
            'You see them',
        ]);
        // A named group has its "…"; No group has none.
        expect(root.querySelector('.group[data-group="Work"] .group-more')).not.toBeNull();
        expect(root.querySelector('.group[data-group=""] .group-more')).toBeNull();
    });

    it('folds a group away and back on a tap on its heading, the count kept', async () => {
        const { root, jids, click, heads } = await mounted();
        await click('.group[data-group="Work"] .group-toggle');
        expect(root.querySelector('.group[data-group="Work"] .group-toggle')!.getAttribute('aria-expanded')).toBe('false');
        expect(jids()).toEqual(['carol@example.org', 'alice@tg.another.im', 'bob@tg.another.im']);
        expect(heads()).toContain('Work:2');
        await click('.group[data-group="Work"] .group-toggle');
        expect(jids()).toContain('dave@example.org');
    });

    it('a search shows only the groups it found someone in, unfolded', async () => {
        const { click, filter, heads, jids, root } = await mounted();
        await click('.group[data-group="Work"] .group-toggle');
        await filter('carol');
        expect(heads()).toEqual(['Friends:1', 'Work:1']);
        expect(jids()).toEqual(['carol@example.org', 'carol@example.org']);
        await filter('zzz');
        expect(root.querySelector('.empty')!.textContent).toBe('Nothing matches.');
    });

    it('New group… makes an empty group here, which a contact is then put in from Groups… with the whole list', async () => {
        const { el, store, root, heads, click, contactMenu, pick, calls, menu, pushed } = await mounted();
        vi.spyOn(store.ui, 'prompt').mockResolvedValue(' Family ');
        await click('.new-group');
        await flush();
        await el.updateComplete;
        expect(heads()).toEqual(['Family:0', 'Friends:1', 'Telegram:1', 'Work:2', 'No group:1']);
        expect(root.querySelector('.group[data-group="Family"] .group-empty')).not.toBeNull();
        expect(calls()).toEqual([]);
        await contactMenu('bob@tg.another.im');
        pick('Groups…');
        expect(menu().title).toBe('Groups');
        expect(menu().items.map((i) => [i.label, i.checked])).toEqual([
            ['Family', false],
            ['Friends', false],
            ['Telegram', false],
            ['Work', false],
            ['New group…', undefined],
        ]);
        pick('Family');
        expect(calls()).toEqual([['item', { acc: ACC, jid: 'bob@tg.another.im', groups: ['Family'] }]]);
        // The menu stays up, drawn again with Family ticked.
        expect(menu().items.find((i) => i.label === 'Family')!.checked).toBe(true);
        expect(menu().items.find((i) => i.label === 'Family')!.stay).toBe(true);
        await pushed(ROSTER.map((r) => (r.jid === 'bob@tg.another.im' ? { ...r, groups: ['Family'] } : r)));
        expect(heads()).toEqual(['Family:1', 'Friends:1', 'Telegram:1', 'Work:2']);
    });

    it('puts a contact in a second group and takes them out of one, each time with the whole list', async () => {
        const { contactMenu, pick, calls, menu } = await mounted();
        await contactMenu('carol@example.org');
        pick('Groups…');
        expect(menu().items.filter((i) => i.checked).map((i) => i.label)).toEqual(['Friends', 'Work']);
        pick('Telegram');
        pick('Work');
        expect(calls()).toEqual([
            ['item', { acc: ACC, jid: 'carol@example.org', groups: ['Friends', 'Telegram', 'Work'] }],
            ['item', { acc: ACC, jid: 'carol@example.org', groups: ['Friends', 'Telegram'] }],
        ]);
        expect(menu().items.filter((i) => i.checked).map((i) => i.label)).toEqual(['Friends', 'Telegram']);
    });

    it("Groups…'s New group… puts the contact in the new group at once", async () => {
        const { store, contactMenu, pick, calls } = await mounted();
        vi.spyOn(store.ui, 'prompt').mockResolvedValue('Bridged');
        await contactMenu('alice@tg.another.im');
        pick('Groups…');
        pick('New group…');
        await flush();
        expect(calls()).toEqual([['item', { acc: ACC, jid: 'alice@tg.another.im', groups: ['Bridged', 'Telegram'] }]]);
    });

    it("renames a group: each of its contacts' lists with the new name in the old one's place", async () => {
        const { store, click, pick, calls } = await mounted();
        const prompt = vi.spyOn(store.ui, 'prompt').mockResolvedValue('Office');
        await click('.group[data-group="Work"] .group-more');
        pick('Rename group…');
        await flush();
        expect(prompt.mock.calls[0]![0]).toMatchObject({ title: 'Rename group', value: 'Work' });
        expect(calls()).toEqual([
            ['item', { acc: ACC, jid: 'carol@example.org', groups: ['Friends', 'Office'] }],
            ['item', { acc: ACC, jid: 'dave@example.org', groups: ['Office'] }],
        ]);
    });

    it('deletes a group after asking: its contacts stay, without it', async () => {
        const { store, click, pick, calls } = await mounted();
        const confirm = vi.spyOn(store.ui, 'confirm').mockResolvedValueOnce(false).mockResolvedValueOnce(true);
        await click('.group[data-group="Work"] .group-more');
        pick('Delete group…');
        await flush();
        expect(calls()).toEqual([]);
        pick('Delete group…');
        await flush();
        expect(confirm.mock.calls[1]![0]).toMatchObject({ title: 'Delete group', danger: true, text: 'Delete the group Work? Its contacts stay in your roster.' });
        expect(calls()).toEqual([
            ['item', { acc: ACC, jid: 'carol@example.org', groups: ['Friends'] }],
            ['item', { acc: ACC, jid: 'dave@example.org', groups: [] }],
        ]);
        // Nobody is removed from the roster.
        expect(calls().filter(([m]) => m === 'remove')).toEqual([]);
    });

    it('says so when the server does not take a change, and shows the roster as it stands', async () => {
        const { el, root, contactMenu, pick, menu, heads } = await mounted();
        vi.useFakeTimers();
        await contactMenu('dave@example.org');
        pick('Groups…');
        pick('Friends');
        expect(menu().items.find((i) => i.label === 'Friends')!.checked).toBe(true);
        expect(root.querySelector('.roster-error')).toBeNull();
        vi.advanceTimersByTime(ROSTER_CONFIRM_MS);
        await el.updateComplete;
        expect(root.querySelector('.roster-error')!.textContent).toBe('Your server did not accept the change for Dave.');
        expect(root.querySelector('.roster-error')!.getAttribute('role')).toBe('alert');
        // Nothing moved, and Groups… shows them as the roster has them again.
        expect(heads()).toEqual(['Friends:1', 'Telegram:1', 'Work:2', 'No group:1']);
        await contactMenu('dave@example.org');
        pick('Groups…');
        expect(menu().items.filter((i) => i.checked).map((i) => i.label)).toEqual(['Work']);
    });

    it('counts the contacts a refused group change left as they were', async () => {
        const { el, store, root, click, pick } = await mounted();
        vi.spyOn(store.ui, 'prompt').mockResolvedValue('Office');
        await click('.group[data-group="Work"] .group-more');
        vi.useFakeTimers();
        pick('Rename group…');
        for (let i = 0; i < 5; i++) await Promise.resolve();
        vi.advanceTimersByTime(ROSTER_CONFIRM_MS);
        await el.updateComplete;
        expect(root.querySelector('.roster-error')!.textContent).toBe('Your server did not accept the change for 2 contacts.');
    });

    it('a change the roster push shows is done: no message', async () => {
        const { el, root, contactMenu, pick, pushed } = await mounted();
        await contactMenu('dave@example.org');
        pick('Groups…');
        pick('Friends');
        await pushed(ROSTER.map((r) => (r.jid === 'dave@example.org' ? { ...r, groups: ['Friends', 'Work'] } : r)));
        vi.useFakeTimers();
        vi.advanceTimersByTime(ROSTER_CONFIRM_MS);
        await el.updateComplete;
        expect(root.querySelector('.roster-error')).toBeNull();
    });

    it("keeps a contact's verbs: Groups…, Rename…, the subscription's where they apply, and Remove…", async () => {
        const { store, contactMenu, pick, calls, menu } = await mounted();
        const labels = async (jid: string) => (await contactMenu(jid)).items.map((i) => i.label);
        // Both ways: stop either side.
        expect(await labels('alice@tg.another.im')).toEqual(['Groups…', 'Rename…', 'Stop sharing presence', 'Stop receiving presence', 'Remove…']);
        // We see them, they do not see us: approve them.
        expect(await labels('bob@tg.another.im')).toEqual(['Groups…', 'Rename…', 'Approve', 'Stop receiving presence', 'Remove…']);
        // Asked, unanswered: approve, or withdraw the request.
        expect(await labels('carol@example.org')).toEqual(['Groups…', 'Rename…', 'Approve', 'Stop receiving presence', 'Remove…']);
        // They see us, we do not see them: ask.
        expect(await labels('dave@example.org')).toEqual(['Groups…', 'Rename…', 'Ask for presence', 'Stop sharing presence', 'Remove…']);
        expect(menu().items.at(-1)!.danger).toBe(true);
        pick('Ask for presence');
        await contactMenu('bob@tg.another.im');
        pick('Approve');
        expect(calls()).toEqual([
            ['subscribe', { acc: ACC, jid: 'dave@example.org' }],
            ['approve', { acc: ACC, jid: 'bob@tg.another.im' }],
        ]);
        vi.spyOn(store.ui, 'prompt').mockResolvedValue('Robert');
        await contactMenu('bob@tg.another.im');
        pick('Rename…');
        await flush();
        expect(calls().at(-1)).toEqual(['item', { acc: ACC, jid: 'bob@tg.another.im', name: 'Robert' }]);
        vi.spyOn(store.ui, 'confirm').mockResolvedValue(true);
        await contactMenu('bob@tg.another.im');
        pick('Remove…');
        await flush();
        expect(calls().at(-1)).toEqual(['remove', { acc: ACC, jid: 'bob@tg.another.im' }]);
    });

    it('follows roster <Changed> for its account only', async () => {
        const { transport, jids, rosterGet, redraw } = await mounted();
        expect(rosterGet).toHaveBeenCalledTimes(1);
        rosterGet.mockResolvedValue([ROSTER[0]!]);
        transport.event('roster', 'Changed', { acc: 'other@another.im' });
        await redraw();
        expect(rosterGet).toHaveBeenCalledTimes(1);
        transport.event('roster', 'Changed', { acc: ACC, action: 'remove', jid: 'bob@tg.another.im' });
        await redraw();
        expect(jids()).toEqual(['alice@tg.another.im']);
    });

    it('says so when there is no one in the roster', async () => {
        const { root } = await mounted([]);
        expect(root.querySelector('.empty')!.textContent).toBe('No contacts yet.');
    });
});
