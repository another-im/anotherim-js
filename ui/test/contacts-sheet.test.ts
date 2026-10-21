// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import type { RosterItem } from '../src/protocol/model.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { Store } from '../src/state/store.js';
import type { MenuItem } from '../src/state/ui.js';
import { bookmarks } from '../src/state/bookmarks.js';
import { directories } from '../src/state/people.js';
import { menuItems } from '../src/views/menus.js';
import '../src/views/contacts.js';
import '../src/views/contacts-sheet.js';
import '../src/views/bookmarks-sheet.js';
import '../src/views/gateway-find-sheet.js';
import { fakeBackend, flush } from './fake-transport.js';

const ACC = 'ann@another.im';
const COMMANDS = 'http://jabber.org/protocol/commands';

const ROSTER: RosterItem[] = [
    { jid: 'alice@tg.x', name: 'Alice', groups: ['Telegram'], subscription: 'both', approved: true },
    { jid: 'bob@example.org', name: 'Bob', groups: [], subscription: 'to', approved: false },
    { jid: 'carol@example.org', name: 'Carol', groups: ['Work', 'Friends'], subscription: 'both', approved: true },
];

const PEOPLE = {
    jid: 'people.another.im',
    name: 'People',
    category: 'directory',
    type: 'user',
    features: ['jabber:iq:search'],
    identities: [{ category: 'directory', type: 'user', name: 'People' }],
};
const TELEGRAM = {
    jid: 'tg.x',
    name: 'Telegram',
    category: 'gateway',
    type: 'telegram',
    features: [COMMANDS, 'jabber:iq:gateway'],
    identities: [{ category: 'gateway', type: 'telegram', name: 'Telegram' }],
};
const SIP = {
    jid: 'sip.x',
    name: 'Telephone',
    category: 'gateway',
    type: 'sip',
    features: ['jabber:iq:gateway'],
    identities: [{ category: 'gateway', type: 'sip', name: 'Telephone' }],
};

/** Two bookmarks as `bookmarks get` answers them: one we are in, one we are not. */
const TACKY = { jid: 'tacky@conference.another.im', name: 'tacky', nick: 'ann', password: '', autojoin: true, room_state: 'joined', room_reason: '' };
const POND = { jid: 'pond@conference.another.im', name: 'The duck pond', nick: 'ann', password: '', autojoin: false, room_state: 'idle', room_reason: '' };

const settle = async (el?: { updateComplete: Promise<unknown> }) => {
    for (let i = 0; i < 3; i++) await flush();
    await el?.updateComplete;
};

afterEach(() => {
    document.body.replaceChildren();
});

/** The sheet over a backend the test answers. */
async function contactsSheet() {
    const { transport, backend } = await fakeBackend();
    const store = new Store(backend);
    vi.spyOn(store.api, 'rosterGet').mockResolvedValue(ROSTER);
    const open = vi.spyOn(store.ui, 'open');
    let menu: { title?: string; items: MenuItem[] } | null = null;
    vi.spyOn(store.ui, 'menu').mockImplementation((spec) => void (menu = { title: spec.title, items: spec.items.filter((i): i is MenuItem => !!i) }));
    const el = document.createElement('aim-contacts-sheet');
    el.store = store;
    el.acc = ACC;
    let closed = 0;
    el.addEventListener('close', () => closed++);
    document.body.appendChild(el);
    await settle(el);
    const root = el.shadowRoot!;
    const ids = () => [...root.querySelectorAll<HTMLButtonElement>('.contact-actions .action')].map((b) => b.dataset.action);
    const action = (id: string) => root.querySelector<HTMLButtonElement>(`.contact-actions .action[data-action="${id}"]`)!;
    const sections = () => [...root.querySelectorAll('.contact-list .section')].map((s) => s.textContent!.trim());
    const services = async (list: unknown[]) => {
        transport.event('search', 'Services', { acc: ACC, services: list as never });
        await settle(el);
    };
    const answerBookmarks = async (list: unknown[]) => {
        transport.answer('bookmarks', 'get', list as never);
        await settle(el);
    };
    return { transport, store, el, root, open, ids, action, sections, services, answerBookmarks, menu: () => menu, closed: () => closed };
}

describe('Contacts & Bookmarks', () => {
    it('is what the account menu opens as Contacts, with no Find people of its own there', async () => {
        const { accountMenuItems } = await import('../src/views/account-menu.js');
        const { store } = await contactsSheet();
        const items = accountMenuItems(store, ACC, () => {}, { x: 0, y: 0 });
        expect(items.map((i) => i.label)).not.toContain('Find people');
        const open = vi.mocked(store.ui.open);
        open.mockClear();
        items.find((i) => i.label === 'Contacts')!.run();
        expect(open).toHaveBeenCalledWith('contacts', { acc: ACC });
    });

    it('leads with the ways in, Find people enabled while unknown, greyed with the reason without a directory, enabled with one', async () => {
        const { transport, root, ids, action, services } = await contactsSheet();
        expect(root.querySelector('aim-sheet')!.getAttribute('heading')).toBe('Contacts & Bookmarks');
        expect(ids()).toEqual(['add-contact', 'find-people', 'roster', 'bookmarks']);
        expect([...root.querySelectorAll('.contact-actions .action .name')].map((n) => n.textContent)).toEqual([
            'Add contact…',
            'Find people…',
            'Manage roster…',
            'Manage bookmarks…',
        ]);
        // Not known yet: enabled, no reason, and the domain is asked.
        expect(action('find-people').disabled).toBe(false);
        expect(action('find-people').querySelector('.note')).toBeNull();
        expect(transport.calls('search', 'services').length).toBeGreaterThan(0);
        await services([SIP]);
        expect(action('find-people').disabled).toBe(true);
        expect(action('find-people').querySelector('.note')!.textContent).toBe('This server has no people directory.');
        await services([PEOPLE, SIP]);
        expect(action('find-people').disabled).toBe(false);
        expect(action('find-people').querySelector('.note')).toBeNull();
    });

    it('offers Find on <network> only for a gateway the account is linked to, and opens its search', async () => {
        const { transport, el, ids, action, services, open, closed } = await contactsSheet();
        await services([PEOPLE, SIP]);
        // The telephone has no commands: reached through the server, nothing to search.
        expect(ids()).toEqual(['add-contact', 'find-people', 'roster', 'bookmarks']);
        await services([PEOPLE, TELEGRAM, SIP]);
        expect(ids()).toEqual(['add-contact', 'find-people', 'gateway:tg.x', 'roster', 'bookmarks']);
        expect(action('gateway:tg.x').textContent!.trim()).toBe('Find on Telegram…');
        expect(action('gateway:tg.x').querySelector('[data-icon=telegram]')).not.toBeNull();
        action('gateway:tg.x').click();
        expect(open).toHaveBeenCalledWith('gateway-find', { acc: ACC, gateway: 'tg.x' });
        expect(closed()).toBe(1);
        // Offline to us (not linked): no lookup.
        const asked = transport.calls('presence', 'get').filter(([a]) => a.jid === 'tg.x');
        transport.deliver(['result', asked.at(-1)![1]!, { show: 'offline', status: '', priority: 0, idle_since: 0, client: {} }]);
        await settle(el);
        expect(ids()).not.toContain('gateway:tg.x');
    });

    it('opens Add contact, Find people, Manage roster and Manage bookmarks on the account, closing itself', async () => {
        const { action, open, closed } = await contactsSheet();
        for (const [id, kind] of [
            ['add-contact', 'add-contact'],
            ['find-people', 'find-people'],
            ['roster', 'roster'],
            ['bookmarks', 'bookmarks'],
        ] as const) {
            action(id).click();
            expect(open).toHaveBeenLastCalledWith(kind, { acc: ACC });
        }
        expect(closed()).toBe(4);
    });

    it('lists the roster under its groups and the bookmarks under Rooms; the search filters both and hides the ways in', async () => {
        const { transport, root, sections, answerBookmarks, el } = await contactsSheet();
        expect(transport.calls('bookmarks', 'get')).toEqual([[{ acc: ACC }, expect.any(Number)]]);
        await answerBookmarks([TACKY, POND]);
        expect(sections()).toEqual(['Friends', 'Telegram', 'Work', 'No group', 'Rooms']);
        const jids = (sel: string) => [...root.querySelectorAll<HTMLElement>(`.contact-list ${sel}`)].map((r) => r.dataset.jid);
        expect(jids('.entry.contact')).toEqual(['carol@example.org', 'alice@tg.x', 'carol@example.org', 'bob@example.org']);
        // The rooms by name, each with where its join stands.
        expect(jids('.entry.room')).toEqual([TACKY.jid, POND.jid]);
        const sub = (jid: string) => root.querySelector(`.entry.room[data-jid="${jid}"] .sub`)!.textContent!.trim();
        expect(sub(TACKY.jid)).toBe('tacky@conference.another.im · Joined · Joins automatically');
        expect(sub(POND.jid)).toBe('pond@conference.another.im · Not joined');
        const input = root.querySelector<HTMLInputElement>('#contacts-search')!;
        input.value = 'pond';
        input.dispatchEvent(new Event('input'));
        await el.updateComplete;
        expect(root.querySelector('.contact-actions')).toBeNull();
        expect(sections()).toEqual(['Rooms']);
        input.value = 'example.org';
        input.dispatchEvent(new Event('input'));
        await el.updateComplete;
        expect(sections()).toEqual(['Friends', 'Work', 'No group']);
        input.value = 'zzz';
        input.dispatchEvent(new Event('input'));
        await el.updateComplete;
        expect(root.querySelector('.empty')!.textContent).toBe('Nothing matches.');
        // A bookmark changed elsewhere is read again.
        transport.event('bookmarks', 'Changed', { acc: ACC, action: 'remove', jid: POND.jid });
        await settle(el);
        expect(transport.calls('bookmarks', 'get')).toHaveLength(2);
    });

    it("opens a contact's chat on a tap; its \"…\" has Open chat, Details…, Rename… and Remove…", async () => {
        const { store, root, menu, closed } = await contactsSheet();
        const openChat = vi.spyOn(store, 'openChat').mockResolvedValue();
        root.querySelector<HTMLButtonElement>('.entry.contact[data-jid="bob@example.org"] .open')!.click();
        expect(openChat).toHaveBeenCalledWith('bob@example.org', ACC);
        expect(closed()).toBe(1);
        root.querySelector<HTMLButtonElement>('.entry.contact[data-jid="bob@example.org"] .row-more')!.click();
        expect(menu()!.title).toBe('Bob');
        expect(menu()!.items.map((i) => i.label)).toEqual(['Open chat', 'Details…', 'Rename…', 'Remove…']);
    });

    it('opens a room we are in at once and joins one we are not in first; its "…" edits or removes the bookmark', async () => {
        const { transport, store, root, answerBookmarks, menu, open } = await contactsSheet();
        await answerBookmarks([TACKY, POND]);
        const openChat = vi.spyOn(store, 'openChat').mockResolvedValue();
        root.querySelector<HTMLButtonElement>(`.entry.room[data-jid="${POND.jid}"] .open`)!.click();
        await flush();
        expect(transport.calls('bookmarks', 'item').map(([a]) => a)).toEqual([{ acc: ACC, jid: POND.jid, autojoin: 1 }]);
        expect(openChat).toHaveBeenLastCalledWith(`${POND.jid}?join`, ACC);
        root.querySelector<HTMLButtonElement>(`.entry.room[data-jid="${POND.jid}"] .row-more`)!.click();
        expect(menu()!.items.map((i) => i.label)).toEqual(['Open chat', 'Edit bookmark…', 'Remove bookmark…']);
        menu()!.items[1]!.run();
        expect(open).toHaveBeenLastCalledWith('bookmark', { acc: ACC, jid: POND.jid });
        vi.spyOn(store.ui, 'confirm').mockResolvedValue(true);
        menu()!.items[2]!.run();
        await flush();
        expect(transport.calls('bookmarks', 'remove').map(([a]) => a)).toEqual([{ acc: ACC, jid: POND.jid }]);
    });
});

describe('the bookmark editor', () => {
    async function editor(jid = '', seed: unknown[] = []) {
        const { transport, backend } = await fakeBackend();
        const store = new Store(backend);
        if (seed.length) {
            const read = bookmarks(store).refresh(ACC);
            transport.answer('bookmarks', 'get', seed as never);
            await read;
        }
        const el = document.createElement('aim-bookmark-sheet');
        el.store = store;
        el.acc = ACC;
        el.jid = jid;
        let closed = 0;
        el.addEventListener('close', () => closed++);
        document.body.appendChild(el);
        await settle(el);
        const root = el.shadowRoot!;
        const field = <T extends HTMLInputElement | HTMLSelectElement>(id: string) => root.querySelector<T>(`#${id}`)!;
        const fill = async (id: string, value: string) => {
            const f = field(id);
            f.value = value;
            f.dispatchEvent(new Event(f instanceof HTMLSelectElement ? 'change' : 'input'));
            await el.updateComplete;
        };
        const save = async () => {
            root.querySelector<HTMLFormElement>('#bookmark-form')!.dispatchEvent(new Event('submit', { cancelable: true }));
            await flush();
        };
        return { transport, store, el, root, field, fill, save, closed: () => closed };
    }

    it('adds one: the default nick filled in, Save waiting for an address, then bookmarks item', async () => {
        const { transport, el, root, field, fill, save, closed } = await editor();
        expect(root.querySelector('aim-sheet')!.getAttribute('heading')).toBe('Add bookmark');
        transport.answer('bookmarks', 'default_nick', 'ann');
        await settle(el);
        expect(field('bookmark-nick').value).toBe('ann');
        expect(field<HTMLInputElement>('bookmark-autojoin').checked).toBe(true);
        expect(root.querySelector('.remove')).toBeNull();
        expect(root.querySelector<HTMLButtonElement>('.save')!.disabled).toBe(true);
        await fill('bookmark-jid', 'pond@conference.another.im?join');
        await fill('bookmark-name', 'The duck pond');
        expect(root.querySelector<HTMLButtonElement>('.save')!.disabled).toBe(false);
        await save();
        expect(transport.calls('bookmarks', 'item').map(([a]) => a)).toEqual([
            { acc: ACC, jid: 'pond@conference.another.im', name: 'The duck pond', nick: 'ann', autojoin: 1 },
        ]);
        expect(transport.calls('bookmarks', 'set_notification')).toEqual([]);
        expect(closed()).toBe(1);
    });

    it('edits one: a new nick in a room we are in, automatic joining turned off (leave), notifications set', async () => {
        const { transport, el, root, field, fill, save, closed } = await editor(TACKY.jid, [TACKY, POND]);
        expect(root.querySelector('aim-sheet')!.getAttribute('heading')).toBe('Edit bookmark');
        expect(field('bookmark-jid').disabled).toBe(true);
        expect(field('bookmark-name').value).toBe('tacky');
        expect(field('bookmark-nick').value).toBe('ann');
        expect(transport.calls('bookmarks', 'get_notification').map(([a]) => a)).toEqual([{ acc: ACC, jid: TACKY.jid }]);
        transport.answer('bookmarks', 'get_notification', 'on-mention');
        await settle(el);
        expect(field<HTMLSelectElement>('bookmark-notify').value).toBe('on-mention');
        await fill('bookmark-name', 'Tacky');
        await fill('bookmark-nick', 'anna');
        const auto = field<HTMLInputElement>('bookmark-autojoin');
        auto.checked = false;
        auto.dispatchEvent(new Event('change'));
        await fill('bookmark-notify', 'never');
        await save();
        expect(transport.calls('bookmarks', 'nick').map(([a]) => a)).toEqual([{ acc: ACC, jid: TACKY.jid, nick: 'anna' }]);
        expect(transport.calls('bookmarks', 'item').map(([a]) => a)).toEqual([{ acc: ACC, jid: TACKY.jid, name: 'Tacky', nick: 'anna' }]);
        expect(transport.calls('bookmarks', 'leave').map(([a]) => a)).toEqual([{ acc: ACC, jid: TACKY.jid }]);
        expect(transport.calls('bookmarks', 'set_notification').map(([a]) => a)).toEqual([{ acc: ACC, jid: TACKY.jid, value: 'never' }]);
        expect(closed()).toBe(1);
    });

    it('turns automatic joining on with the item alone, and leaves notifications be when untouched', async () => {
        const { transport, field, save } = await editor(POND.jid, [TACKY, POND]);
        const auto = field<HTMLInputElement>('bookmark-autojoin');
        expect(auto.checked).toBe(false);
        auto.checked = true;
        auto.dispatchEvent(new Event('change'));
        await save();
        expect(transport.calls('bookmarks', 'item').map(([a]) => a)).toEqual([{ acc: ACC, jid: POND.jid, name: 'The duck pond', nick: 'ann', autojoin: 1 }]);
        expect(transport.calls('bookmarks', 'nick')).toEqual([]);
        expect(transport.calls('bookmarks', 'leave')).toEqual([]);
        expect(transport.calls('bookmarks', 'set_notification')).toEqual([]);
    });

    it('removes one, after asking', async () => {
        const { transport, store, root, closed } = await editor(POND.jid, [TACKY, POND]);
        const confirm = vi.spyOn(store.ui, 'confirm').mockResolvedValueOnce(false).mockResolvedValueOnce(true);
        root.querySelector<HTMLButtonElement>('.remove')!.click();
        await flush();
        expect(transport.calls('bookmarks', 'remove')).toEqual([]);
        expect(closed()).toBe(0);
        root.querySelector<HTMLButtonElement>('.remove')!.click();
        await flush();
        expect(confirm).toHaveBeenCalledTimes(2);
        expect(transport.calls('bookmarks', 'remove').map(([a]) => a)).toEqual([{ acc: ACC, jid: POND.jid }]);
        expect(closed()).toBe(1);
    });
});

describe('Manage bookmarks', () => {
    it('lists every bookmark with its join switch, Edit and Remove, and Add bookmark… along the bottom', async () => {
        const { transport, backend } = await fakeBackend();
        const store = new Store(backend);
        const open = vi.spyOn(store.ui, 'open');
        const el = document.createElement('aim-bookmarks-sheet');
        el.store = store;
        el.acc = ACC;
        document.body.appendChild(el);
        await settle(el);
        const root = el.shadowRoot!;
        expect(root.querySelector('.empty')!.textContent).toBe('Loading…');
        transport.answer('bookmarks', 'get', [TACKY, POND] as never);
        await settle(el);
        const rows = () => [...root.querySelectorAll<HTMLElement>('.bookmark')];
        expect(rows().map((r) => r.dataset.jid)).toEqual([TACKY.jid, POND.jid]);
        expect(rows().map((r) => r.querySelector<HTMLInputElement>('.autojoin')!.checked)).toEqual([true, false]);
        const pond = rows()[1]!.querySelector<HTMLInputElement>('.autojoin')!;
        pond.checked = true;
        pond.dispatchEvent(new Event('change'));
        expect(transport.calls('bookmarks', 'item').map(([a]) => a)).toEqual([{ acc: ACC, jid: POND.jid, name: 'The duck pond', nick: 'ann', autojoin: 1 }]);
        rows()[0]!.querySelector<HTMLButtonElement>('.edit')!.click();
        expect(open).toHaveBeenLastCalledWith('bookmark', { acc: ACC, jid: TACKY.jid });
        root.querySelector<HTMLButtonElement>('.add-bookmark')!.click();
        expect(open).toHaveBeenLastCalledWith('bookmark', { acc: ACC });
        // A join state moves in place.
        transport.event('bookmarks', 'RoomState', { acc: ACC, jid: POND.jid, state: 'joined', reason: '' });
        await settle(el);
        expect(rows()[1]!.querySelector('.sub')!.textContent).toContain('Joined');
    });
});

describe('Find on a network (XEP-0100), from Contacts & Bookmarks', () => {
    const TG = 'telegram.another.im';

    async function finder(setup: 'locked' | 'unlocked') {
        const backend = new Backend(new MockTransport({ autoScript: false, accounts: [ACC] }), { timeoutMs: 2000 });
        await backend.start();
        const store = new Store(backend);
        await store.begin();
        if (setup === 'unlocked') await store.backend.request('adhoc', 'execute', { acc: ACC, jid: TG, node: 'unlock', values: { passphrase: 'correct horse' } });
        const el = document.createElement('aim-gateway-find-sheet');
        Object.assign(el, { store, acc: ACC, gateway: TG, lookupMs: 0 });
        let closed = 0;
        el.addEventListener('close', () => closed++);
        document.body.appendChild(el);
        for (let i = 0; i < 5; i++) await settle(el);
        const root = el.shadowRoot!;
        const type = async (text: string) => {
            const input = root.querySelector<HTMLInputElement>('#gateway-find-text')!;
            input.value = text;
            input.dispatchEvent(new Event('input'));
            for (let i = 0; i < 5; i++) await settle(el);
        };
        return { store, el, root, type, closed: () => closed };
    }

    it("is titled by the network, says the gateway's rules and takes its prompt as the placeholder", async () => {
        const { root } = await finder('unlocked');
        expect(root.querySelector('aim-sheet')!.getAttribute('heading')).toBe('Find on Telegram');
        expect(root.querySelector('.gateway-desc')!.textContent).toBe('Telegram users: type a @username or a phone number in international format.');
        expect(root.querySelector<HTMLInputElement>('#gateway-find-text')!.placeholder).toBe('@username or phone');
    });

    it('resolves the text through jabber:iq:gateway: Open chat opens the JID it answered, Add adds it first', async () => {
        const { store, root, type, closed } = await finder('unlocked');
        const request = vi.spyOn(store.backend, 'request');
        const notify = vi.spyOn(store.backend, 'notify');
        const open = vi.spyOn(store, 'openChat').mockResolvedValue();
        await type('@durov');
        expect(request.mock.calls.filter(([m, f]) => m === 'gateway' && f === 'translate').map((c) => c[2])).toEqual([{ acc: ACC, jid: TG, address: '@durov' }]);
        const row = root.querySelector<HTMLElement>('.gateway-resolved')!;
        expect(row.dataset.jid).toBe(`durov@${TG}`);
        expect(row.querySelector('.l1')!.textContent).toBe('@durov');
        row.querySelector<HTMLButtonElement>('.open-chat')!.click();
        await flush();
        expect(open).toHaveBeenCalledWith(`durov@${TG}`, ACC);
        expect(notify.mock.calls.filter(([m]) => m === 'roster')).toEqual([]);
        expect(closed()).toBe(1);
        row.querySelector<HTMLButtonElement>('.add')!.click();
        await flush();
        expect(notify.mock.calls.filter(([m, f]) => m === 'roster' && f === 'add').map((c) => c[2])).toEqual([{ acc: ACC, jid: `durov@${TG}`, name: '@durov' }]);
    });

    it("shows the gateway's refusal as one line, and no row", async () => {
        const { root, type } = await finder('locked');
        await type('@durov');
        expect(root.querySelector('.gateway-resolved')).toBeNull();
        expect(root.querySelector('.gateway-error')!.textContent).toBe('Locked: unlock with your passphrase first.');
    });
});

describe("the pencil's Find people", () => {
    it('is greyed out, with the reason, where the server has no people directory, and enabled while that is unknown', async () => {
        const { backend } = await fakeBackend();
        const store = new Store(backend);
        vi.spyOn(store, 'state', 'get').mockReturnValue({ ...store.state, activeAccount: ACC });
        const find = () => menuItems('compose', {}, store).find((i) => i.label === 'Find people…')!;
        expect(find().disabled).toBe(false);
        directories(store).apply(ACC, []);
        expect(find()).toMatchObject({ disabled: true, subtitle: 'This server has no people directory.' });
        directories(store).apply(ACC, [{ ...PEOPLE }]);
        expect(find().disabled).toBe(false);
    });
});
