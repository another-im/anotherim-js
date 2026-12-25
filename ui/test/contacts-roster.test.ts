// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { RosterItem } from '../src/protocol/model.js';
import { Store } from '../src/state/store.js';
import type { MenuItem, MenuSpec } from '../src/state/ui.js';
import { ROSTER_CONFIRM_MS } from '../src/views/contacts-sheet.js';
import '../src/views/contacts.js';
import '../src/views/contacts-sheet.js';
import type { AimContactsSheet } from '../src/views/contacts-sheet.js';
import { fakeBackend, flush } from './fake-transport.js';

/*
 * The roster in the Contacts window (contacts-sheet.ts): the contacts by
 * group, groups folded and counted, the groups changed with `roster item`
 * and each contact's whole list of groups, and the contacts' selection.
 */

const ACC = 'ann@another.im';
const ROSTER: RosterItem[] = [
    { jid: 'alice@tg.example.net', name: 'Alice', groups: ['Telegram'], subscription: 'both', approved: true },
    { jid: 'bob@tg.example.net', name: 'Bob', groups: [], subscription: 'to', approved: false },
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
    const jids = () => [...root.querySelectorAll<HTMLElement>('.entry.contact')].map((r) => r.dataset.jid);
    const heads = () =>
        [...root.querySelectorAll<HTMLElement>('.group[data-group]')].map((g) => `${g.querySelector('.group-name')!.textContent}:${g.querySelector('.group-count')!.textContent}`);
    const click = async (sel: string) => {
        root.querySelector<HTMLElement>(sel)!.click();
        await el.updateComplete;
    };
    const filter = async (q: string) => {
        const input = root.querySelector<HTMLInputElement>('#contacts-search')!;
        input.value = q;
        input.dispatchEvent(new Event('input'));
        await el.updateComplete;
    };
    /** The contact's "…" menu. */
    const contactMenu = async (jid: string) => {
        await click(`.entry.contact[data-jid="${jid}"] .row-more`);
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

describe('the roster in the Contacts window', () => {
    it('the search filters by address or name, caseless', async () => {
        const { filter, jids } = await mounted();
        await filter('TG.example.net');
        expect(jids()).toEqual(['alice@tg.example.net', 'bob@tg.example.net']);
        await filter('carol');
        expect(jids()).toEqual(['carol@example.org', 'carol@example.org']);
        await filter('  ');
        expect(jids()).toHaveLength(5);
    });

    it('lists the roster by group, No group last, each group with its count; a contact in two groups is in both', async () => {
        const { root, jids, heads } = await mounted();
        expect(root.querySelector('aim-sheet')!.getAttribute('heading')).toBe('Contacts');
        expect(heads()).toEqual(['Friends:1', 'Telegram:1', 'Work:2', 'No group:1']);
        expect(jids()).toEqual(['carol@example.org', 'alice@tg.example.net', 'carol@example.org', 'dave@example.org', 'bob@tg.example.net']);
        // The subscription only where it is not both ways: Alice has none.
        expect([...root.querySelectorAll<HTMLElement>('.entry.contact')].map((r) => r.querySelector('.state')?.textContent ?? '')).toEqual([
            'No status shared, asked',
            '',
            'No status shared, asked',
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
        expect(jids()).toEqual(['carol@example.org', 'alice@tg.example.net', 'bob@tg.example.net']);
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

    it("Groups… ticks a contact into a group with the whole list, the menu staying up; New group… there is the one way to a new group", async () => {
        const { el, store, root, heads, contactMenu, pick, calls, menu, pushed } = await mounted();
        // No New group… of its own in the bar: the ways in, then Select.
        expect([...root.querySelectorAll('[slot=actions]')].map((b) => b.textContent!.trim())).toEqual(['Add contact…', 'Select']);
        await contactMenu('bob@tg.example.net');
        pick('Groups');
        expect(menu().title).toBe('Groups');
        expect(menu().items.map((i) => [i.label, i.checked])).toEqual([
            ['Friends', false],
            ['Telegram', false],
            ['Work', false],
            ['New group…', undefined],
        ]);
        pick('Friends');
        expect(calls()).toEqual([['item', { acc: ACC, jid: 'bob@tg.example.net', groups: ['Friends'] }]]);
        // The menu stays up, drawn again with Friends ticked.
        expect(menu().items.find((i) => i.label === 'Friends')!.checked).toBe(true);
        expect(menu().items.find((i) => i.label === 'Friends')!.stay).toBe(true);
        vi.spyOn(store.ui, 'prompt').mockResolvedValue(' Family ');
        await contactMenu('dave@example.org');
        pick('Groups');
        pick('New group…');
        await flush();
        await el.updateComplete;
        expect(calls().at(-1)).toEqual(['item', { acc: ACC, jid: 'dave@example.org', groups: ['Family', 'Work'] }]);
        // The group is in the list before the roster push shows anyone in it.
        expect(heads()).toEqual(['Family:0', 'Friends:1', 'Telegram:1', 'Work:2', 'No group:1']);
        expect(root.querySelector('.group[data-group="Family"] .group-empty')).not.toBeNull();
        await pushed(ROSTER.map((r) => (r.jid === 'bob@tg.example.net' ? { ...r, groups: ['Friends'] } : r.jid === 'dave@example.org' ? { ...r, groups: ['Family', 'Work'] } : r)));
        expect(heads()).toEqual(['Family:1', 'Friends:2', 'Telegram:1', 'Work:2']);
    });

    it('puts a contact in a second group and takes them out of one, each time with the whole list', async () => {
        const { contactMenu, pick, calls, menu } = await mounted();
        await contactMenu('carol@example.org');
        pick('Groups');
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
        const prompt = vi.spyOn(store.ui, 'prompt').mockResolvedValue('Bridged');
        await contactMenu('alice@tg.example.net');
        pick('Groups');
        pick('New group…');
        await flush();
        // Create waits for a name (issue #252 K115).
        expect(prompt.mock.calls[0]![0]).toMatchObject({ title: 'New group', required: true });
        expect(calls()).toEqual([['item', { acc: ACC, jid: 'alice@tg.example.net', groups: ['Bridged', 'Telegram'] }]]);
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
        pick('Groups');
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
        pick('Groups');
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
        pick('Groups');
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
        expect(await labels('alice@tg.example.net')).toEqual(['Open chat', 'Details', 'Groups', 'Rename…', 'Stop sharing my status', 'Stop seeing their status', 'Remove…']);
        // We see them, they do not see us: approve them.
        expect(await labels('bob@tg.example.net')).toEqual(['Open chat', 'Details', 'Groups', 'Rename…', 'Allow them to see my status', 'Stop seeing their status', 'Remove…']);
        // Asked, unanswered: approve, or withdraw the request.
        expect(await labels('carol@example.org')).toEqual(['Open chat', 'Details', 'Groups', 'Rename…', 'Allow them to see my status', 'Stop seeing their status', 'Remove…']);
        // They see us, we do not see them: ask.
        expect(await labels('dave@example.org')).toEqual(['Open chat', 'Details', 'Groups', 'Rename…', 'Ask to see their status', 'Stop sharing my status', 'Remove…']);
        expect(menu().items.at(-1)!.danger).toBe(true);
        pick('Ask to see their status');
        await contactMenu('bob@tg.example.net');
        pick('Allow them to see my status');
        expect(calls()).toEqual([
            ['subscribe', { acc: ACC, jid: 'dave@example.org' }],
            ['approve', { acc: ACC, jid: 'bob@tg.example.net', reciprocate: false }],
        ]);
        vi.spyOn(store.ui, 'prompt').mockResolvedValue('Robert');
        await contactMenu('bob@tg.example.net');
        pick('Rename…');
        await flush();
        expect(calls().at(-1)).toEqual(['item', { acc: ACC, jid: 'bob@tg.example.net', name: 'Robert' }]);
        vi.spyOn(store.ui, 'confirm').mockResolvedValue(true);
        await contactMenu('bob@tg.example.net');
        pick('Remove…');
        await flush();
        expect(calls().at(-1)).toEqual(['remove', { acc: ACC, jid: 'bob@tg.example.net' }]);
    });

    it('follows roster <Changed> for its account only', async () => {
        const { transport, jids, rosterGet, redraw } = await mounted();
        expect(rosterGet).toHaveBeenCalledTimes(1);
        rosterGet.mockResolvedValue([ROSTER[0]!]);
        transport.event('roster', 'Changed', { acc: 'other@another.im' });
        await redraw();
        expect(rosterGet).toHaveBeenCalledTimes(1);
        transport.event('roster', 'Changed', { acc: ACC, action: 'remove', jid: 'bob@tg.example.net' });
        await redraw();
        expect(jids()).toEqual(['alice@tg.example.net']);
    });

    describe('selection and batch actions', () => {
        const ticked = (root: ShadowRoot) =>
            [...new Set([...root.querySelectorAll<HTMLElement>('.entry.contact .row-check[aria-pressed="true"]')].map((b) => b.closest<HTMLElement>('.entry.contact')!.dataset.jid))];
        /** How many the selection holds, as Actions' menu titles it; undefined out of one. */
        const count = (root: ShadowRoot) => {
            const el = root.host as AimContactsSheet;
            return el.selecting ? `${el.selected().length + el.selectedRooms().length} selected` : undefined;
        };
        /** What each section's heading says of its ticked rows, by section name. */
        const heads = (root: ShadowRoot) =>
            [...root.querySelectorAll<HTMLElement>('.group')].map((g) => `${g.querySelector('.group-name')!.textContent}:${g.querySelector('.selection-count')?.textContent ?? ''}`);
        /** Select mode (Select, when out of it) with the given JIDs ticked by their round checks. */
        const select = async (m: Awaited<ReturnType<typeof mounted>>, ...jids: string[]) => {
            if (m.root.querySelector('.select')) await m.click('.select');
            for (const j of jids) await m.click(`.entry.contact[data-jid="${j}"] .row-check`);
        };
        const actionsMenu = async (m: Awaited<ReturnType<typeof mounted>>) => {
            await m.click('.batch');
            return m.menu();
        };

        it('Select shows the round checks, a tap on one ticks that contact, each heading counts its own; Cancel leaves it', async () => {
            const m = await mounted();
            const { root, click } = m;
            expect(root.querySelector('.selection-count')).toBeNull();
            expect(root.querySelector('.select')).not.toBeNull();
            expect(root.querySelectorAll('.row-check').length).toBe(0);
            await click('.select');
            expect(root.querySelectorAll('.entry .row-check').length).toBe(5);
            await select(m, 'dave@example.org');
            expect(ticked(root)).toEqual(['dave@example.org']);
            expect(count(root)).toBe('1 selected');
            expect(heads(root)).toEqual(['Friends:0 selected', 'Telegram:0 selected', 'Work:1 selected', 'No group:0 selected', 'Rooms:']);
            // A row's "…" gives way to its tick, and a tap on the row ticks it.
            expect(root.querySelector('.row-more:not(.group-more)')).toBeNull();
            await click('.entry.contact[data-jid="bob@tg.example.net"] .picker-row');
            expect(ticked(root)).toEqual(['dave@example.org', 'bob@tg.example.net']);
            expect(count(root)).toBe('2 selected');
            // Carol is in two groups: one tick ticks both of her rows, and she counts once.
            await click('.entry.contact[data-jid="carol@example.org"] .row-check');
            expect(root.querySelectorAll('.entry.contact[data-jid="carol@example.org"] .row-check[aria-pressed="true"]').length).toBe(2);
            expect(count(root)).toBe('3 selected');
            expect(heads(root)).toEqual(['Friends:1 selected', 'Telegram:0 selected', 'Work:2 selected', 'No group:1 selected', 'Rooms:']);
            await click('.entry.contact[data-jid="bob@tg.example.net"] .picker-row');
            expect(count(root)).toBe('2 selected');
            await click('.cancel');
            expect(root.querySelector('.selection-count')).toBeNull();
            expect(ticked(root)).toEqual([]);
            expect(root.querySelectorAll('.row-check').length).toBe(0);
            // Out of it a tap on a row opens its menu again.
            expect(root.querySelector('.entry.contact[data-jid="bob@tg.example.net"] .row-more')).not.toBeNull();
        });

        it('Select starts it with nothing ticked, Actions greyed until something is', async () => {
            const { root, click } = await mounted();
            await click('.select');
            expect(count(root)).toBe('0 selected');
            expect(root.querySelector<HTMLButtonElement>('.batch')!.disabled).toBe(true);
            await click('.entry.contact[data-jid="bob@tg.example.net"] .picker-row');
            expect(root.querySelector<HTMLButtonElement>('.batch')!.disabled).toBe(false);
        });

        it("a heading's check ticks the rows of its section the filter shows; a tick the filter hides is not counted", async () => {
            const m = await mounted();
            const { root, click, filter } = m;
            await click('.select');
            await filter('tg.example.net');
            await click('.group[data-group="Telegram"] .section-check');
            await click('.group[data-section="contacts"] .section-check');
            expect(count(root)).toBe('2 selected');
            await filter('');
            expect(ticked(root)).toEqual(['alice@tg.example.net', 'bob@tg.example.net']);
            await select(m, 'dave@example.org');
            expect(count(root)).toBe('3 selected');
            await filter('example.org');
            expect(count(root)).toBe('1 selected');
            await click('.group[data-group="Work"] .section-check');
            expect(count(root)).toBe('2 selected');
            expect(root.querySelector('.group[data-group="Work"] .section-check')!.getAttribute('aria-pressed')).toBe('true');
            await filter('');
            expect(count(root)).toBe('4 selected');
            // All of Work ticked: its check lets them go, Carol from Friends too.
            await click('.group[data-group="Work"] .section-check');
            expect(ticked(root)).toEqual(['alice@tg.example.net', 'bob@tg.example.net']);
        });

        it("the actions: the subscription's verbs that apply to any, the groups, then the deletes", async () => {
            const m = await mounted();
            await select(m, 'alice@tg.example.net', 'dave@example.org');
            const menu = await actionsMenu(m);
            expect(menu.title).toBe('2 selected');
            expect(menu.items.map((i) => i.label)).toEqual([
                'Ask to see their status',
                'Stop sharing my status',
                'Stop seeing their status',
                'Move to group…',
                'Add to group…',
                'Remove from group',
                'Remove contacts',
                'Remove and stop sharing status',
            ]);
            expect(menu.items.at(-1)!.danger).toBe(true);
            // Bob alone has no group: no Remove from group.
            await m.click('.cancel');
            await select(m, 'bob@tg.example.net');
            expect((await actionsMenu(m)).items.map((i) => i.label)).not.toContain('Remove from group');
        });

        it('a verb goes to each selected contact it applies to, one call each, and the selection ends', async () => {
            const m = await mounted();
            const { root, pick, calls } = m;
            await select(m, 'alice@tg.example.net', 'bob@tg.example.net', 'carol@example.org', 'dave@example.org');
            await actionsMenu(m);
            pick('Stop seeing their status');
            expect(calls()).toEqual([
                ['unsubscribe', { acc: ACC, jid: 'alice@tg.example.net' }],
                ['unsubscribe', { acc: ACC, jid: 'bob@tg.example.net' }],
                ['unsubscribe', { acc: ACC, jid: 'carol@example.org' }],
            ]);
            await m.el.updateComplete;
            expect(root.querySelector('.selection-count')).toBeNull();
            await select(m, 'alice@tg.example.net', 'bob@tg.example.net', 'carol@example.org', 'dave@example.org');
            await actionsMenu(m);
            pick('Allow them to see my status');
            expect(calls().slice(3)).toEqual([
                ['approve', { acc: ACC, jid: 'bob@tg.example.net', reciprocate: false }],
                ['approve', { acc: ACC, jid: 'carol@example.org', reciprocate: false }],
            ]);
        });

        it('Move to group… puts each selected contact in that group alone, with the whole list', async () => {
            const m = await mounted();
            const { pick, calls, menu } = m;
            await select(m, 'alice@tg.example.net', 'bob@tg.example.net', 'carol@example.org');
            await actionsMenu(m);
            pick('Move to group…');
            expect(menu().title).toBe('Move to group…');
            expect(menu().items.map((i) => i.label)).toEqual(['Friends', 'Telegram', 'Work', 'New group…']);
            expect(menu().items.map((i) => i.checked)).toEqual([false, false, false, undefined]);
            pick('Work');
            expect(calls()).toEqual([
                ['item', { acc: ACC, jid: 'alice@tg.example.net', groups: ['Work'] }],
                ['item', { acc: ACC, jid: 'bob@tg.example.net', groups: ['Work'] }],
                ['item', { acc: ACC, jid: 'carol@example.org', groups: ['Work'] }],
            ]);
        });

        it('the group all of them are in is ticked: alone there to move, there at all to add (issue #261)', async () => {
            const m = await mounted();
            const ticks = () => m.menu().items.map((i) => i.checked);
            await select(m, 'carol@example.org', 'dave@example.org');
            await actionsMenu(m);
            m.pick('Move to group…');
            // Carol is in Friends as well: a move to Work still does something.
            expect(ticks()).toEqual([false, false, false, undefined]);
            await actionsMenu(m);
            m.pick('Add to group…');
            expect(ticks()).toEqual([false, false, true, undefined]);
            await m.click('.cancel');
            await select(m, 'dave@example.org');
            await actionsMenu(m);
            m.pick('Move to group…');
            expect(ticks()).toEqual([false, false, true, undefined]);
        });

        it('Add to group… puts it beside their groups; a contact already in it gets no call', async () => {
            const m = await mounted();
            const { pick, calls } = m;
            await select(m, 'alice@tg.example.net', 'bob@tg.example.net', 'carol@example.org');
            await actionsMenu(m);
            pick('Add to group…');
            pick('Friends');
            expect(calls()).toEqual([
                ['item', { acc: ACC, jid: 'alice@tg.example.net', groups: ['Friends', 'Telegram'] }],
                ['item', { acc: ACC, jid: 'bob@tg.example.net', groups: ['Friends'] }],
            ]);
        });

        it('Move to group…, New group…: a name, the selected moved into it, the group on the page', async () => {
            const m = await mounted();
            const { store, el, pick, calls, heads } = m;
            const prompt = vi.spyOn(store.ui, 'prompt').mockResolvedValue(' Family ');
            await select(m, 'bob@tg.example.net', 'dave@example.org');
            await actionsMenu(m);
            pick('Move to group…');
            pick('New group…');
            await flush();
            await el.updateComplete;
            expect(prompt.mock.calls[0]![0]).toMatchObject({ title: 'New group', text: 'The selected contacts move into it.', required: true });
            expect(calls()).toEqual([
                ['item', { acc: ACC, jid: 'bob@tg.example.net', groups: ['Family'] }],
                ['item', { acc: ACC, jid: 'dave@example.org', groups: ['Family'] }],
            ]);
            // The group is on the page before the roster push shows anyone in it.
            expect(heads()[0]).toBe('Family:0');
            await m.pushed(ROSTER.map((r) => (r.jid === 'bob@tg.example.net' || r.jid === 'dave@example.org' ? { ...r, groups: ['Family'] } : r)));
            expect(heads()).toEqual(['Family:2', 'Friends:1', 'Telegram:1', 'Work:1']);
        });

        it("Add to group…, New group…: added beside each one's groups", async () => {
            const m = await mounted();
            const { store, pick, calls } = m;
            const prompt = vi.spyOn(store.ui, 'prompt').mockResolvedValue('Family');
            await select(m, 'carol@example.org', 'dave@example.org');
            await actionsMenu(m);
            pick('Add to group…');
            pick('New group…');
            await flush();
            expect(prompt.mock.calls[0]![0]).toMatchObject({ text: 'The selected contacts are added to it.' });
            expect(calls()).toEqual([
                ['item', { acc: ACC, jid: 'carol@example.org', groups: ['Family', 'Friends', 'Work'] }],
                ['item', { acc: ACC, jid: 'dave@example.org', groups: ['Family', 'Work'] }],
            ]);
        });

        it('Remove from group clears the groups of the selected', async () => {
            const m = await mounted();
            await select(m, 'alice@tg.example.net', 'bob@tg.example.net', 'carol@example.org');
            await actionsMenu(m);
            m.pick('Remove from group');
            expect(m.calls()).toEqual([
                ['item', { acc: ACC, jid: 'alice@tg.example.net', groups: [] }],
                ['item', { acc: ACC, jid: 'carol@example.org', groups: [] }],
            ]);
        });

        it("a group's head goes once Remove from group has taken its last members out (issue #253 K62)", async () => {
            const m = await mounted();
            expect(m.heads()).toContain('Work:2');
            await select(m, 'carol@example.org', 'dave@example.org');
            await actionsMenu(m);
            m.pick('Remove from group');
            await m.pushed(ROSTER.map((r) => (r.jid === 'carol@example.org' || r.jid === 'dave@example.org' ? { ...r, groups: [] } : r)));
            expect(m.heads().map((h) => h.split(':')[0])).toEqual(['Telegram', 'No group']);
        });

        it('a group made here and filled, then emptied, goes too (issue #253 K62)', async () => {
            const m = await mounted();
            vi.spyOn(m.store.ui, 'prompt').mockResolvedValue('Duck pond');
            await select(m, 'dave@example.org');
            await actionsMenu(m);
            m.pick('Add to group…');
            m.pick('New group…');
            await m.redraw();
            await m.pushed(ROSTER.map((r) => (r.jid === 'dave@example.org' ? { ...r, groups: ['Duck pond', 'Work'] } : r)));
            expect(m.heads()).toContain('Duck pond:1');
            await select(m, 'dave@example.org');
            await actionsMenu(m);
            m.pick('Remove from group');
            await m.pushed(ROSTER.map((r) => (r.jid === 'dave@example.org' ? { ...r, groups: [] } : r)));
            expect(m.heads().map((h) => h.split(':')[0])).not.toContain('Duck pond');
        });

        it('Remove contacts asks once with the count, then removes each', async () => {
            const m = await mounted();
            const confirm = vi.spyOn(m.store.ui, 'confirm').mockResolvedValueOnce(false).mockResolvedValueOnce(true);
            await select(m, 'alice@tg.example.net', 'dave@example.org');
            await actionsMenu(m);
            m.pick('Remove contacts');
            await flush();
            expect(m.calls()).toEqual([]);
            expect(count(m.root)).toBe('2 selected');
            m.pick('Remove contacts');
            await flush();
            expect(confirm).toHaveBeenCalledTimes(2);
            expect(confirm.mock.calls[1]![0]).toMatchObject({ title: 'Remove contacts', text: 'Remove 2 contacts from your contacts?', danger: true });
            expect(m.calls()).toEqual([
                ['remove', { acc: ACC, jid: 'alice@tg.example.net' }],
                ['remove', { acc: ACC, jid: 'dave@example.org' }],
            ]);
        });

        it('Remove and stop sharing status stops both ways, then removes each, after one confirm', async () => {
            const m = await mounted();
            const confirm = vi.spyOn(m.store.ui, 'confirm').mockResolvedValue(true);
            await select(m, 'alice@tg.example.net', 'bob@tg.example.net');
            await actionsMenu(m);
            m.pick('Remove and stop sharing status');
            await flush();
            expect(confirm).toHaveBeenCalledTimes(1);
            expect(confirm.mock.calls[0]![0]).toMatchObject({
                title: 'Remove and stop sharing status',
                text: 'Stop sharing status both ways with 2 contacts and remove them from your contacts?',
            });
            expect(m.calls()).toEqual([
                ['unsubscribe', { acc: ACC, jid: 'alice@tg.example.net' }],
                ['deny', { acc: ACC, jid: 'alice@tg.example.net' }],
                ['remove', { acc: ACC, jid: 'alice@tg.example.net' }],
                ['unsubscribe', { acc: ACC, jid: 'bob@tg.example.net' }],
                ['deny', { acc: ACC, jid: 'bob@tg.example.net' }],
                ['remove', { acc: ACC, jid: 'bob@tg.example.net' }],
            ]);
        });

        it('the refusal line counts what a batch left as it was', async () => {
            const m = await mounted();
            await select(m, 'alice@tg.example.net', 'bob@tg.example.net', 'dave@example.org');
            await actionsMenu(m);
            m.pick('Move to group…');
            vi.useFakeTimers();
            m.pick('Friends');
            // The push shows Alice moved; Bob and Dave never.
            m.rosterGet.mockResolvedValue(ROSTER.map((r) => (r.jid === 'alice@tg.example.net' ? { ...r, groups: ['Friends'] } : r)));
            m.transport.event('roster', 'Changed', { acc: ACC, action: 'update', jid: 'alice@tg.example.net' });
            for (let i = 0; i < 3; i++) await vi.advanceTimersByTimeAsync(0);
            await vi.advanceTimersByTimeAsync(ROSTER_CONFIRM_MS);
            await m.el.updateComplete;
            expect(m.root.querySelector('.roster-error')!.textContent).toBe('Your server did not accept the change for 2 contacts.');
        });

        it('a delete the roster never shows is counted in the refusal line too', async () => {
            const m = await mounted();
            vi.spyOn(m.store.ui, 'confirm').mockResolvedValue(true);
            await select(m, 'alice@tg.example.net', 'bob@tg.example.net');
            await actionsMenu(m);
            vi.useFakeTimers();
            m.pick('Remove contacts');
            for (let i = 0; i < 5; i++) await Promise.resolve();
            vi.advanceTimersByTime(ROSTER_CONFIRM_MS);
            await m.el.updateComplete;
            expect(m.root.querySelector('.roster-error')!.textContent).toBe('Your server did not accept the change for 2 contacts.');
        });

        it("Esc (a step back) leaves the selection first; on the list itself it is the sheet's", async () => {
            const m = await mounted();
            const { el, root } = m;
            await select(m, 'bob@tg.example.net');
            expect(el.back()).toBe(true);
            await el.updateComplete;
            expect(root.querySelector('.selection-count')).toBeNull();
            expect(ticked(root)).toEqual([]);
            expect(el.back()).toBe(false);
        });
    });

    it('says so when there is no one in the roster', async () => {
        const { root } = await mounted([]);
        expect(root.querySelector('.empty')!.textContent).toBe('No contacts yet.');
    });
});
