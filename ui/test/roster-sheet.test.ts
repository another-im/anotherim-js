// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import type { RosterItem } from '../src/protocol/model.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { Store } from '../src/state/store.js';
import type { MenuItem } from '../src/state/ui.js';
import { filterRoster } from '../src/views/roster-sheet.js';
import '../src/views/contacts.js';
import '../src/views/contacts-sheet.js';
import { fakeBackend, flush } from './fake-transport.js';

const ACC = 'ann@another.im';
const ROSTER: RosterItem[] = [
    { jid: 'alice@tg.another.im', name: 'Alice', groups: ['Telegram'], subscription: 'both', approved: true },
    { jid: 'bob@tg.another.im', name: 'Bob', groups: [], subscription: 'to', approved: false },
    { jid: 'carol@example.org', name: 'Carol', groups: ['Work', 'Friends'], subscription: 'none', ask: 'subscribe', approved: false },
];

async function mounted() {
    const { transport, backend } = await fakeBackend();
    const store = new Store(backend);
    const rosterGet = vi.spyOn(store.api, 'rosterGet').mockResolvedValue(ROSTER);
    const notify = vi.spyOn(store.backend, 'notify').mockImplementation(() => {});
    let menu: MenuItem[] = [];
    vi.spyOn(store.ui, 'menu').mockImplementation((spec) => void (menu = spec.items.filter((i): i is MenuItem => !!i)));
    const el = document.createElement('aim-roster-sheet');
    el.store = store;
    el.acc = ACC;
    document.body.appendChild(el);
    await flush();
    await el.updateComplete;
    const root = el.shadowRoot!;
    const jids = () => [...root.querySelectorAll<HTMLButtonElement>('.picker-row')].map((r) => r.dataset.jid);
    const click = async (sel: string) => {
        root.querySelector<HTMLButtonElement>(sel)!.click();
        await el.updateComplete;
    };
    const filter = async (q: string) => {
        const input = root.querySelector('input')!;
        input.value = q;
        input.dispatchEvent(new Event('input'));
        await el.updateComplete;
    };
    const pick = async (label: string) => {
        await click('.actions');
        menu.find((i) => i.label === label)!.run();
        await flush();
    };
    const calls = () => notify.mock.calls.filter((c) => c[0] === 'roster').map(([, m, a]) => [m, a]);
    return { transport, store, el, root, jids, click, filter, pick, calls, rosterGet, menu: () => menu };
}

afterEach(() => {
    document.body.replaceChildren();
    vi.restoreAllMocks();
});

describe('the roster manager', () => {
    it('filters by address or name, caseless', () => {
        expect(filterRoster(ROSTER, 'TG.another.im').map((r) => r.jid)).toEqual(['alice@tg.another.im', 'bob@tg.another.im']);
        expect(filterRoster(ROSTER, 'carol').map((r) => r.jid)).toEqual(['carol@example.org']);
        expect(filterRoster(ROSTER, '  ')).toBe(ROSTER);
    });

    it('draws the groups as sections, No group last, each row with its subscription word', async () => {
        const { root, jids } = await mounted();
        expect([...root.querySelectorAll('.section')].map((s) => s.textContent)).toEqual(['Friends', 'Telegram', 'Work', 'No group']);
        expect(jids()).toEqual(['carol@example.org', 'alice@tg.another.im', 'carol@example.org', 'bob@tg.another.im']);
        expect([...root.querySelectorAll('.state')].map((s) => s.textContent)).toEqual(['Not subscribed, asked', 'Both ways', 'Not subscribed, asked', 'You see them']);
    });

    it('selects all the filtered rows, counts them and clears', async () => {
        const { el, root, click, filter } = await mounted();
        expect(root.querySelector<HTMLButtonElement>('.actions')!.disabled).toBe(true);
        await filter('tg.another.im');
        await click('.all');
        expect(el.picked).toEqual(['alice@tg.another.im', 'bob@tg.another.im']);
        expect(root.querySelector('.count')!.textContent).toBe('2 contacts selected');
        await click('.clear');
        expect(el.picked).toEqual([]);
        expect(root.querySelector('.clear')).toBeNull();
    });

    it('moves the selection to a group with the full groups list, and to a new one', async () => {
        const { store, el, click, filter, pick, calls, menu } = await mounted();
        await filter('tg.');
        await click('.all');
        await pick('Move to group…');
        expect(menu().map((i) => i.label)).toEqual(['Friends', 'Telegram', 'Work']);
        menu()[2]!.run();
        expect(calls()).toEqual([
            ['item', { acc: ACC, jid: 'alice@tg.another.im', groups: ['Work'] }],
            ['item', { acc: ACC, jid: 'bob@tg.another.im', groups: ['Work'] }],
        ]);
        vi.spyOn(store.ui, 'prompt').mockResolvedValue(' Bridged ');
        await click('.new-group');
        await flush();
        expect(calls().slice(2)).toEqual([
            ['item', { acc: ACC, jid: 'alice@tg.another.im', groups: ['Bridged'] }],
            ['item', { acc: ACC, jid: 'bob@tg.another.im', groups: ['Bridged'] }],
        ]);
        expect(el.picked.length).toBe(2);
    });

    it('moves a multi-group item to the one group, and Remove from group empties its groups', async () => {
        const { click, filter, pick, calls, menu } = await mounted();
        await filter('carol');
        await click('.all');
        await pick('Move to group…');
        menu()[1]!.run();
        await pick('Remove from group');
        const carol = { acc: ACC, jid: 'carol@example.org' };
        expect(calls()).toEqual([
            ['item', { ...carol, groups: ['Telegram'] }],
            ['item', { ...carol, groups: [] }],
        ]);
    });

    it('hides Approve and Remove from group when no ticked row qualifies', async () => {
        const { click, filter, menu } = await mounted();
        await filter('alice');
        await click('.all');
        await click('.actions');
        expect(menu().map((i) => i.label)).not.toContain('Approve');
        expect(menu().map((i) => i.label)).toContain('Remove from group');
        await click('.clear');
        await filter('bob');
        await click('.all');
        await click('.actions');
        expect(menu().map((i) => i.label)).toContain('Approve');
        expect(menu().map((i) => i.label)).not.toContain('Remove from group');
    });

    it('Delete from roster confirms and only removes', async () => {
        const { store, filter, click, pick, calls } = await mounted();
        const confirm = vi.spyOn(store.ui, 'confirm').mockResolvedValue(true);
        await filter('bob');
        await click('.all');
        await pick('Delete from roster');
        expect(confirm).toHaveBeenCalledOnce();
        expect(calls()).toEqual([['remove', { acc: ACC, jid: 'bob@tg.another.im' }]]);
    });

    it('acts only on the ticked rows the filter shows, a hidden tick kept', async () => {
        const { el, root, click, filter, pick, calls } = await mounted();
        await click('.picker-row[data-jid="carol@example.org"]');
        await filter('tg.another.im');
        expect(root.querySelector('.clear')).toBeNull();
        await click('.all');
        expect(el.picked).toEqual(['carol@example.org', 'alice@tg.another.im', 'bob@tg.another.im']);
        expect(root.querySelector('.count')!.textContent).toBe('2 contacts selected');
        await pick('Ask for presence');
        expect(calls().map(([, a]) => (a as { jid: string }).jid)).toEqual(['alice@tg.another.im', 'bob@tg.another.im']);
        await click('.clear');
        expect(el.picked).toEqual(['carol@example.org']);
    });

    it('lists the actions in order, Approve only for those not sharing, the last one red', async () => {
        const { click, pick, calls, menu } = await mounted();
        await click('.all');
        await click('.actions');
        expect(menu().map((i) => i.label)).toEqual([
            'Ask for presence',
            'Approve',
            'Stop sharing presence',
            'Stop receiving presence',
            'Move to group…',
            'Remove from group',
            'Delete from roster',
            'Unsubscribe and delete',
        ]);
        expect(menu().at(-1)!.danger).toBe(true);
        await pick('Approve');
        expect(calls()).toEqual([
            ['approve', { acc: ACC, jid: 'bob@tg.another.im' }],
            ['approve', { acc: ACC, jid: 'carol@example.org' }],
        ]);
    });

    it('unsubscribes and deletes each selected after one confirm naming the count', async () => {
        const { store, filter, click, pick, calls } = await mounted();
        const confirm = vi.spyOn(store.ui, 'confirm').mockResolvedValueOnce(false).mockResolvedValueOnce(true);
        await filter('tg.another.im');
        await click('.all');
        await pick('Unsubscribe and delete');
        expect(calls()).toEqual([]);
        await pick('Unsubscribe and delete');
        expect(confirm).toHaveBeenCalledTimes(2);
        expect(confirm.mock.calls[0]![0]).toMatchObject({ danger: true, text: expect.stringContaining('2 contacts') });
        const a = { acc: ACC, jid: 'alice@tg.another.im' };
        const b = { acc: ACC, jid: 'bob@tg.another.im' };
        expect(calls()).toEqual([
            ['unsubscribe', a],
            ['deny', a],
            ['remove', a],
            ['unsubscribe', b],
            ['deny', b],
            ['remove', b],
        ]);
    });

    it('follows the roster Changed events, keeping the ticks whose JIDs remain', async () => {
        const { transport, el, click, rosterGet, jids } = await mounted();
        await click('.all');
        rosterGet.mockResolvedValue([ROSTER[0]!]);
        transport.event('roster', 'Changed', { acc: 'other@another.im' });
        await flush();
        expect(rosterGet).toHaveBeenCalledTimes(1);
        transport.event('roster', 'Changed', { acc: ACC, action: 'remove', jid: 'bob@tg.another.im' });
        await flush();
        await el.updateComplete;
        expect(jids()).toEqual(['alice@tg.another.im']);
        expect(el.picked).toEqual(['alice@tg.another.im']);
    });
});

describe('the way in', () => {
    it('is Manage roster… in Contacts & Bookmarks, after Add contact…, each opening its sheet on that account', async () => {
        const backend = new Backend(new MockTransport({ autoScript: false, accounts: [ACC] }), { timeoutMs: 2000 });
        await backend.start();
        const store = new Store(backend);
        await store.begin();
        const open = vi.spyOn(store.ui, 'open');
        const el = document.createElement('aim-contacts-sheet');
        Object.assign(el, { store, acc: ACC });
        document.body.appendChild(el);
        await el.updateComplete;
        const action = (id: string) => el.shadowRoot!.querySelector<HTMLButtonElement>(`.contact-actions .action[data-action="${id}"]`)!;
        const ids = [...el.shadowRoot!.querySelectorAll<HTMLButtonElement>('.contact-actions .action')].map((b) => b.dataset.action);
        expect(ids[0]).toBe('add-contact');
        expect(ids.indexOf('roster')).toBeGreaterThan(0);
        expect(action('add-contact').textContent!.trim()).toBe('Add contact…');
        expect(action('roster').textContent!.trim()).toBe('Manage roster…');
        let closed = 0;
        el.addEventListener('close', () => closed++);
        action('roster').click();
        expect(closed).toBe(1);
        expect(open).toHaveBeenCalledWith('roster', { acc: ACC });
        action('add-contact').click();
        expect(closed).toBe(2);
        expect(open).toHaveBeenCalledWith('add-contact', { acc: ACC });
        el.remove();
    });
});
