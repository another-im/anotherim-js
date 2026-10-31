// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { RosterItem } from '../src/protocol/model.js';
import { Store } from '../src/state/store.js';
import type { MenuItem } from '../src/state/ui.js';
import { directories } from '../src/state/people.js';
import { menuItems } from '../src/views/menus.js';
import '../src/views/contacts.js';
import '../src/views/contacts-sheet.js';
import type { AimContactsSheet } from '../src/views/contacts-sheet.js';
import type { ContactsPageSpec } from '../src/views/contacts-nav.js';
import { sheetRenderer } from '../src/views/sheets/registry.js';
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
/** A gateway's presence as `presence get` answers it: linked, online to us. */
const PRESENCE = (status: string, show = '') => ({ show, status, priority: 0, idle_since: 0, client: {} });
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

/**
 * The sheet over a backend the test answers, opened in the store's stack (so
 * a step back, `ui.back`, reaches it under its id), on `start`'s pages.
 */
async function contactsSheet(start: ContactsPageSpec[] = []) {
    const { transport, backend } = await fakeBackend();
    const store = new Store(backend);
    vi.spyOn(store.api, 'rosterGet').mockResolvedValue(ROSTER);
    store.ui.open('contacts', { acc: ACC });
    const sheetId = store.ui.state.sheets.at(-1)!.id;
    const open = vi.spyOn(store.ui, 'open');
    let menu: { title?: string; items: MenuItem[] } | null = null;
    vi.spyOn(store.ui, 'menu').mockImplementation((spec) => void (menu = { title: spec.title, items: spec.items.filter((i): i is MenuItem => !!i) }));
    const el = document.createElement('aim-contacts-sheet') as AimContactsSheet;
    el.store = store;
    el.acc = ACC;
    el.sheetId = sheetId;
    el.start = start;
    let closed = 0;
    el.addEventListener('close', () => closed++);
    document.body.appendChild(el);
    await settle(el);
    const root = el.shadowRoot!;
    const ids = () => [...root.querySelectorAll<HTMLButtonElement>('[slot=actions].action')].map((b) => b.dataset.action);
    const action = (id: string) => root.querySelector<HTMLButtonElement>(`[slot=actions].action[data-action="${id}"]`)!;
    const sections = () => [...root.querySelectorAll('.contact-list .group .group-name')].map((s) => s.textContent!.trim());
    const services = async (list: unknown[]) => {
        transport.event('search', 'Services', { acc: ACC, services: list as never });
        await settle(el);
    };
    const answerBookmarks = async (list: unknown[]) => {
        transport.answer('bookmarks', 'get', list as never);
        await settle(el);
    };
    const sheet = () => root.querySelector('aim-sheet')!;
    const heading = () => sheet().getAttribute('heading');
    const click = async (sel: string) => {
        root.querySelector<HTMLElement>(sel)!.click();
        await settle(el);
    };
    const pick = (label: string) => {
        const item = menu!.items.find((i) => i.label === label);
        if (!item) throw new Error(`no ${label} in ${menu!.items.map((i) => i.label).join(', ')}`);
        item.run();
    };
    return { transport, store, el, root, open, ids, action, sections, services, answerBookmarks, sheet, heading, click, pick, sheetId, menu: () => menu, closed: () => closed };
}

describe('the Contacts window', () => {
    it('is what the account menu opens as Contacts, with no Find people of its own there', async () => {
        const { accountMenuItems } = await import('../src/views/account-menu.js');
        const { store } = await contactsSheet();
        const items = accountMenuItems(store, ACC);
        expect(items.map((i) => i.label)).not.toContain('Find people');
        const open = vi.mocked(store.ui.open);
        open.mockClear();
        items.find((i) => i.label === 'Contacts')!.run();
        expect(open).toHaveBeenCalledWith('contacts', { acc: ACC });
    });

    it('has the two ways in on the left of the bar, then Select; Find people greyed while unknown and without a directory, its reason on a hover and in a toast, enabled with one', async () => {
        const { transport, store, open, root, ids, action, services, heading, sheet, closed } = await contactsSheet();
        expect(heading()).toBe('Contacts');
        expect(sheet().dataset.page).toBe('contacts');
        expect(sheet().closeFirst).toBe(true);
        expect(root.querySelector('.back')).toBeNull();
        // No ways in over the list any more: they are the bar's, before Select.
        expect(root.querySelector('.contact-actions')).toBeNull();
        expect([...root.querySelectorAll<HTMLElement>('[slot=actions]')].map((b) => b.dataset.action ?? b.className)).toEqual([
            'add-contact',
            'find-people',
            'btn btn--quiet select',
        ]);
        expect([...root.querySelectorAll('[slot=actions].action .label')].map((n) => n.textContent)).toEqual(['Add contact…', 'Find people…']);
        expect(action('add-contact').getAttribute('aria-disabled')).toBeNull();
        // Not known yet: greyed but focusable, saying so, and the domain is asked (#45).
        const toast = vi.spyOn(store.ui, 'toast');
        expect(action('find-people').getAttribute('aria-disabled')).toBe('true');
        expect(action('find-people').disabled).toBe(false);
        expect(action('find-people').title).toBe('Checking for a people directory…');
        expect(transport.calls('search', 'services').length).toBeGreaterThan(0);
        await services([SIP]);
        expect(action('find-people').getAttribute('aria-disabled')).toBe('true');
        expect(action('find-people').title).toBe('This server has no people directory.');
        // A tap says why, and opens nothing.
        action('find-people').click();
        expect(toast).toHaveBeenLastCalledWith('This server has no people directory.');
        expect(open).not.toHaveBeenCalledWith('find-people', expect.anything());
        expect(closed()).toBe(0);
        await services([PEOPLE, SIP]);
        expect(action('find-people').getAttribute('aria-disabled')).toBeNull();
        expect(action('find-people').title).toBe('Find people…');
        expect(ids()).toEqual(['add-contact', 'find-people']);
    });

    it('has no Find on <network>, even for a linked gateway: a Telegram @username is Add contact\'s', async () => {
        const { transport, el, ids, services } = await contactsSheet();
        await services([PEOPLE, TELEGRAM, SIP]);
        for (const [, id] of transport.calls('presence', 'get').filter(([a]) => a.jid === 'tg.x')) transport.deliver(['result', id!, PRESENCE('linked')]);
        await settle(el);
        expect(ids()).toEqual(['add-contact', 'find-people']);
        expect(sheetRenderer('gateway-find')).toBeUndefined();
    });

    it('opens Add contact and Find people as sheets on the account, closing itself', async () => {
        const { action, open, closed, services } = await contactsSheet();
        // Find people is there once the server has said it has a directory.
        await services([PEOPLE]);
        for (const id of ['add-contact', 'find-people'] as const) {
            action(id).click();
            expect(open).toHaveBeenLastCalledWith(id, { acc: ACC });
        }
        expect(closed()).toBe(2);
    });

    it('lists the roster under its groups, then No group, then the bookmarks under Rooms; the search filters them', async () => {
        const { transport, root, sections, answerBookmarks, el } = await contactsSheet();
        expect(transport.calls('bookmarks', 'get')).toEqual([[{ acc: ACC }, expect.any(Number)]]);
        // Rooms is there while the bookmarks are read, saying so.
        expect(sections()).toEqual(['Friends', 'Telegram', 'Work', 'No group', 'Rooms']);
        expect(root.querySelector('.group[data-section=rooms] .group-empty')!.textContent).toBe('Loading…');
        await answerBookmarks([TACKY, POND]);
        expect(sections()).toEqual(['Friends', 'Telegram', 'Work', 'No group', 'Rooms']);
        expect([...root.querySelectorAll('.group .group-count')].map((c) => c.textContent)).toEqual(['1', '1', '1', '1', '2']);
        const jids = (sel: string) => [...root.querySelectorAll<HTMLElement>(`.contact-list ${sel}`)].map((r) => r.dataset.jid);
        expect(jids('.entry.contact')).toEqual(['carol@example.org', 'alice@tg.x', 'carol@example.org', 'bob@example.org']);
        // The subscription is said only where it is not both ways.
        expect([...root.querySelectorAll<HTMLElement>('.entry.contact')].map((r) => r.querySelector('.state')?.textContent ?? '')).toEqual(['', '', '', 'You see them']);
        // The rooms by name, each with where its join stands.
        expect(jids('.entry.room')).toEqual([TACKY.jid, POND.jid]);
        const sub = (jid: string) => root.querySelector(`.entry.room[data-jid="${jid}"] .sub`)!.textContent!.trim();
        expect(sub(TACKY.jid)).toBe('tacky@conference.another.im · Joined · Joins automatically');
        expect(sub(POND.jid)).toBe('pond@conference.another.im · Not joined');
        // Every row has its "…"; the round checks are a selection's only.
        expect(root.querySelectorAll('.entry .row-check')).toHaveLength(0);
        expect(root.querySelectorAll('.row-check')).toHaveLength(0);
        expect(root.querySelectorAll('.entry .row-more')).toHaveLength(6);
        const input = root.querySelector<HTMLInputElement>('#contacts-search')!;
        input.value = 'pond';
        input.dispatchEvent(new Event('input'));
        await el.updateComplete;
        expect(sections()).toEqual(['Rooms']);
        // The ways in stay in the bar while searching.
        expect(root.querySelectorAll('[slot=actions].action')).toHaveLength(2);
        input.value = 'example.org';
        input.dispatchEvent(new Event('input'));
        await el.updateComplete;
        expect(sections()).toEqual(['Friends', 'Work', 'No group']);
        input.value = 'zzz';
        input.dispatchEvent(new Event('input'));
        await el.updateComplete;
        expect(sections()).toEqual([]);
        expect(root.querySelector('.empty')!.textContent).toBe('Nothing matches.');
        // A bookmark changed elsewhere is read again.
        transport.event('bookmarks', 'Changed', { acc: ACC, action: 'remove', jid: POND.jid });
        await settle(el);
        expect(transport.calls('bookmarks', 'get')).toHaveLength(2);
    });

    it('calls the contacts Contacts while there are no groups', async () => {
        const { store, el, sections } = await contactsSheet();
        vi.mocked(store.api.rosterGet).mockResolvedValue(ROSTER.map((r) => ({ ...r, groups: [] })));
        el.remove();
        document.body.appendChild(el);
        await settle(el);
        expect(sections()).toEqual(['Contacts', 'Rooms']);
    });

    it("opens a contact's chat on a tap; its \"…\" has Open chat, Start call, Details…, Groups…, Rename…, the subscription's verbs and Remove…", async () => {
        const { store, root, menu, closed } = await contactsSheet();
        const openChat = vi.spyOn(store, 'openChat').mockResolvedValue();
        root.querySelector<HTMLButtonElement>('.entry.contact[data-jid="bob@example.org"] .open')!.click();
        expect(openChat).toHaveBeenCalledWith('bob@example.org', ACC);
        expect(closed()).toBe(1);
        root.querySelector<HTMLButtonElement>('.entry.contact[data-jid="bob@example.org"] .row-more')!.click();
        expect(menu()!.title).toBe('Bob');
        expect(menu()!.items.map((i) => i.label)).toEqual(['Open chat', 'Start call', 'Details…', 'Groups…', 'Rename…', 'Approve', 'Stop receiving presence', 'Remove…']);
        // A right-click is the same menu.
        root.querySelector<HTMLButtonElement>('.entry.contact[data-jid="alice@tg.x"] .open')!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
        expect(menu()!.title).toBe('Alice');
    });

    // The user, 2026-10-31: "yes, add the confirmation to other call entry
    // points": Start call for every contact, as the chat header has it,
    // "Call anyway?" first where the list says they cannot take one
    // (views/call-ask.ts); the sheet goes once the call starts.
    it('offers Start call for a contact who cannot take one, asking "Call anyway?" first; Cancel keeps the sheet', async () => {
        const { store, root, pick, closed } = await contactsSheet();
        const start = vi.spyOn(store, 'startCall').mockImplementation(() => {});
        root.querySelector<HTMLButtonElement>('.entry.contact[data-jid="bob@example.org"] .row-more')!.click();
        pick('Start call');
        await flush();
        let d = store.ui.state.dialog;
        expect(d).toMatchObject({ type: 'confirm', title: 'Call anyway?', confirm: 'Call' });
        expect(d?.type === 'confirm' && d.text).toContain('Bob looks offline');
        if (d?.type === 'confirm') d.resolve(false);
        await flush();
        expect(start).not.toHaveBeenCalled();
        expect(closed()).toBe(0);
        root.querySelector<HTMLButtonElement>('.entry.contact[data-jid="bob@example.org"] .row-more')!.click();
        pick('Start call');
        await flush();
        d = store.ui.state.dialog;
        if (d?.type === 'confirm') d.resolve(true);
        await flush();
        expect(start).toHaveBeenCalledWith('bob@example.org', false, true);
        expect(closed()).toBe(1);
    });

    it('rings a contact the list says can take a call at once, nothing asked', async () => {
        const { store, el, closed } = await contactsSheet();
        const start = vi.spyOn(store, 'startCall').mockImplementation(() => {});
        const carol = ROSTER[2]!;
        const entry = { jid: carol.jid, name: 'Carol', groupchat: false, source: 'roster', unread: 0, unread_mentions: 0, autojoin: false, callable: true } as never;
        el.contactItems(carol, entry, { x: 0, y: 0 }).find((i) => i.label === 'Start call')!.run();
        expect(store.ui.state.dialog).toBeNull();
        expect(start).toHaveBeenCalledWith('carol@example.org', false, false);
        expect(closed()).toBe(1);
    });

    it('opens a room we are in at once and joins one we are not in first; its "…" ticks Join automatically, edits or removes the bookmark', async () => {
        const { transport, store, root, answerBookmarks, menu, pick } = await contactsSheet();
        await answerBookmarks([TACKY, POND]);
        const openChat = vi.spyOn(store, 'openChat').mockResolvedValue();
        root.querySelector<HTMLButtonElement>(`.entry.room[data-jid="${POND.jid}"] .open`)!.click();
        await flush();
        expect(transport.calls('bookmarks', 'item').map(([a]) => a)).toEqual([{ acc: ACC, jid: POND.jid, autojoin: 1 }]);
        expect(openChat).toHaveBeenLastCalledWith(`${POND.jid}?join`, ACC);
        transport.sent = [];
        root.querySelector<HTMLButtonElement>(`.entry.room[data-jid="${POND.jid}"] .row-more`)!.click();
        expect(menu()!.items.map((i) => i.label)).toEqual(['Open chat', 'Join automatically', 'Edit bookmark…', 'Remove bookmark…']);
        expect(menu()!.items[1]).toMatchObject({ toggle: true, checked: false });
        pick('Join automatically');
        expect(transport.calls('bookmarks', 'item').map(([a]) => a)).toEqual([{ acc: ACC, jid: POND.jid, name: 'The duck pond', nick: 'ann', autojoin: 1 }]);
        root.querySelector<HTMLButtonElement>(`.entry.room[data-jid="${TACKY.jid}"] .row-more`)!.click();
        expect(menu()!.items[1]!.checked).toBe(true);
        vi.spyOn(store.ui, 'confirm').mockResolvedValue(true);
        root.querySelector<HTMLButtonElement>(`.entry.room[data-jid="${POND.jid}"] .row-more`)!.click();
        pick('Remove bookmark…');
        await flush();
        expect(transport.calls('bookmarks', 'remove').map(([a]) => a)).toEqual([{ acc: ACC, jid: POND.jid }]);
    });

    it('the old sheet kinds are gone: the roster, Manage bookmarks, the editor and Find on <network> are not sheets', () => {
        expect(sheetRenderer('contacts')).toBeDefined();
        for (const kind of ['roster', 'bookmarks', 'bookmark', 'gateway-find']) expect(sheetRenderer(kind), kind).toBeUndefined();
    });
});

describe('the bookmark editor, the one page inside Contacts', () => {
    it("the Rooms heading's \"…\" is Add bookmark…: the editor as a page, its heading, a back arrow before it, no ✕ first; Cancel comes back", async () => {
        const { el, root, heading, sheet, click, menu, pick, open, answerBookmarks } = await contactsSheet();
        await answerBookmarks([TACKY, POND]);
        // Rooms has its "…"; No group has none.
        expect(root.querySelector('.group[data-group=""] .group-more')).toBeNull();
        await click('.group[data-section=rooms] .group-more');
        expect(menu()!.title).toBe('Rooms');
        expect(menu()!.items.map((i) => i.label)).toEqual(['Add bookmark…']);
        pick('Add bookmark…');
        await settle(el);
        expect(heading()).toBe('Add bookmark');
        expect(el.page).toBe('bookmark');
        expect(sheet().dataset.page).toBe('bookmark');
        expect(sheet().closeFirst).toBe(false);
        expect(root.querySelector('.back')!.getAttribute('slot')).toBe('lead');
        expect(root.querySelector('#contacts-search')).toBeNull();
        expect(root.querySelector<HTMLInputElement>('#bookmark-jid')!.value).toBe('');
        expect(open).not.toHaveBeenCalled();
        await click('.bookmark-cancel');
        expect(heading()).toBe('Contacts');
        expect(el.page).toBe('contacts');
        // The focus is back on the search.
        expect(root.activeElement).toBe(root.querySelector('#contacts-search'));
    });

    it("a room's Edit bookmark… opens the editor as a page; Save goes back to Contacts", async () => {
        const { el, transport, root, answerBookmarks, pick, heading, closed } = await contactsSheet();
        await answerBookmarks([TACKY, POND]);
        root.querySelector<HTMLButtonElement>(`.entry.room[data-jid="${POND.jid}"] .row-more`)!.click();
        pick('Edit bookmark…');
        await settle(el);
        expect(heading()).toBe('Edit bookmark');
        expect(root.querySelector<HTMLInputElement>('#bookmark-name')!.value).toBe('The duck pond');
        root.querySelector<HTMLFormElement>('#bookmark-form')!.dispatchEvent(new Event('submit', { cancelable: true }));
        await settle(el);
        expect(transport.calls('bookmarks', 'item').map(([a]) => a)).toEqual([{ acc: ACC, jid: POND.jid, name: 'The duck pond', nick: 'ann', autojoin: 0 }]);
        expect(heading()).toBe('Contacts');
        expect(closed()).toBe(0);
    });

    it('a step back (Esc, the Android back gesture) leaves the editor first, and closes the sheet from the list', async () => {
        const { el, store, sheetId, heading } = await contactsSheet([{ kind: 'bookmark', jid: '' }]);
        expect(heading()).toBe('Add bookmark');
        expect(store.ui.back(sheetId)).toBe(true);
        await settle(el);
        expect(heading()).toBe('Contacts');
        expect(store.ui.state.sheets.map((s) => s.id)).toEqual([sheetId]);
        store.ui.back(sheetId);
        expect(store.ui.state.sheets).toEqual([]);
    });

    it('Esc in the editor asks for a step back (detail.back), which the overlays take to ui.back', async () => {
        const { el, root } = await contactsSheet([{ kind: 'bookmark', jid: '' }]);
        const seen: unknown[] = [];
        el.addEventListener('close', (e) => seen.push((e as CustomEvent).detail));
        root.querySelector('#bookmark-jid')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, composed: true }));
        expect(seen).toEqual([{ back: true }]);
    });
});

describe('the selection, rooms included', () => {
    /** What a section's heading says of its ticked rows. */
    const count = (root: ShadowRoot, section: string) => root.querySelector(`.group[data-section=${section}] .selection-count`)?.textContent;
    const bar = (root: ShadowRoot) => [...root.querySelectorAll<HTMLElement>('[slot=actions]')].map((b) => b.dataset.action ?? b.classList[b.classList.length - 1]);

    it('Select shows the checks and turns the bar to Cancel and Actions, the ways in staying; Cancel lets go', async () => {
        const { root, click, answerBookmarks } = await contactsSheet();
        await answerBookmarks([TACKY, POND]);
        expect(bar(root)).toEqual(['add-contact', 'find-people', 'select']);
        expect(root.querySelector('.selection-count, .section-check')).toBeNull();
        await click('.select');
        expect(bar(root)).toEqual(['add-contact', 'find-people', 'cancel', 'batch']);
        expect(root.querySelector('.clear, .all')).toBeNull();
        expect(root.querySelector<HTMLButtonElement>('.batch')!.disabled).toBe(true);
        // A check on every row, none on the headings' "…", which give way to the count and the section's check.
        expect(root.querySelectorAll('.entry .row-check')).toHaveLength(6);
        expect(root.querySelectorAll('.entry .row-more, .group-more')).toHaveLength(0);
        expect([...root.querySelectorAll('.group')].map((g) => g.querySelector('.selection-count')?.textContent)).toEqual([
            '0 selected',
            '0 selected',
            '0 selected',
            '0 selected',
            '0 selected',
        ]);
        expect(root.querySelector('.group[data-section=rooms] .section-check')!.getAttribute('aria-label')).toBe('Select all in Rooms');
        await click(`.entry.room[data-jid="${TACKY.jid}"] .open`);
        expect(root.querySelector<HTMLButtonElement>('.batch')!.disabled).toBe(false);
        await click('.cancel');
        expect(bar(root)).toEqual(['add-contact', 'find-people', 'select']);
        expect(root.querySelectorAll('.row-check')).toHaveLength(0);
        await click('.select');
        expect(count(root, 'rooms')).toBe('0 selected');
    });

    it("a section heading's check ticks every row of it, then, all ticked, lets them go", async () => {
        const { root, click, answerBookmarks, menu } = await contactsSheet();
        await answerBookmarks([TACKY, POND]);
        await click('.select');
        await click('.group[data-section=rooms] .section-check');
        expect(count(root, 'rooms')).toBe('2 selected');
        expect(root.querySelector('.group[data-section=rooms] .section-check')!.getAttribute('aria-pressed')).toBe('true');
        expect(root.querySelectorAll('.entry.room .row-check[aria-pressed="true"]')).toHaveLength(2);
        expect(root.querySelectorAll('.entry.contact .row-check[aria-pressed="true"]')).toHaveLength(0);
        // Carol is in Friends and in Work: ticking Friends ticks her in both.
        await click('.group[data-group=Friends] .section-check');
        expect(count(root, 'group')).toBe('1 selected');
        expect(root.querySelectorAll('.entry.contact[data-jid="carol@example.org"] .row-check[aria-pressed="true"]')).toHaveLength(2);
        await click('.batch');
        expect(menu()!.title).toBe('3 selected');
        // One room let go: the check is not all any more, and a tap ticks it again.
        await click(`.entry.room[data-jid="${POND.jid}"] .open`);
        expect(count(root, 'rooms')).toBe('1 selected');
        expect(root.querySelector('.group[data-section=rooms] .section-check')!.getAttribute('aria-pressed')).toBe('false');
        await click('.group[data-section=rooms] .section-check');
        expect(count(root, 'rooms')).toBe('2 selected');
        await click('.group[data-section=rooms] .section-check');
        expect(count(root, 'rooms')).toBe('0 selected');
        expect(root.querySelectorAll('.entry.room .row-check[aria-pressed="true"]')).toHaveLength(0);
    });

    it('a room is ticked as a contact is: Actions offers Remove bookmarks…, asked once with the count, each bookmark removed', async () => {
        const m = await contactsSheet();
        const { transport, store, root, click, answerBookmarks, menu, pick } = m;
        await answerBookmarks([TACKY, POND]);
        await click('.select');
        await click(`.entry.room[data-jid="${TACKY.jid}"] .row-check`);
        expect(count(root, 'rooms')).toBe('1 selected');
        expect(root.querySelector(`.entry.room[data-jid="${TACKY.jid}"]`)!.hasAttribute('data-selected')).toBe(true);
        // In the selection a tap on a room ticks it, and the rows' "…" give way.
        await click(`.entry.room[data-jid="${POND.jid}"] .open`);
        expect(count(root, 'rooms')).toBe('2 selected');
        expect(root.querySelector('.entry .row-more')).toBeNull();
        await click('.batch');
        expect(menu()!.title).toBe('2 selected');
        expect(menu()!.items.map((i) => i.label)).toEqual(['Remove bookmarks…']);
        const confirm = vi.spyOn(store.ui, 'confirm').mockResolvedValue(true);
        pick('Remove bookmarks…');
        await settle(m.el);
        expect(confirm).toHaveBeenCalledTimes(1);
        expect(confirm.mock.calls[0]![0]).toMatchObject({ title: 'Remove bookmarks', text: 'Remove the bookmarks for 2 rooms?', danger: true });
        expect(transport.calls('bookmarks', 'remove').map(([a]) => a)).toEqual([
            { acc: ACC, jid: TACKY.jid },
            { acc: ACC, jid: POND.jid },
        ]);
        expect(root.querySelector('.selection-count')).toBeNull();
    });

    it('a mixed selection offers both kinds, each acting on its own; the section checks tick only the rows the search shows', async () => {
        const m = await contactsSheet();
        const { transport, store, root, click, answerBookmarks, menu, pick } = m;
        await answerBookmarks([TACKY, POND]);
        await click('.select');
        await click('.entry.contact[data-jid="bob@example.org"] .row-check');
        await click(`.entry.room[data-jid="${POND.jid}"] .row-check`);
        expect(count(root, 'contacts')).toBe('1 selected');
        expect(count(root, 'rooms')).toBe('1 selected');
        await click('.batch');
        expect(menu()!.title).toBe('2 selected');
        expect(menu()!.items.map((i) => i.label)).toEqual([
            'Approve',
            'Stop receiving presence',
            'Move to group…',
            'Add to group…',
            'Delete from roster',
            'Unsubscribe and delete',
            'Remove bookmarks…',
        ]);
        vi.spyOn(store.ui, 'confirm').mockResolvedValue(true);
        const notify = vi.spyOn(store.backend, 'notify');
        pick('Delete from roster');
        await settle(m.el);
        expect(notify.mock.calls.filter(([mod]) => mod === 'roster').map(([, f, a]) => [f, a])).toEqual([['remove', { acc: ACC, jid: 'bob@example.org' }]]);
        expect(transport.calls('bookmarks', 'remove')).toEqual([]);
        // A search for "pond": its section's check ticks the one room it shows.
        await click('.select');
        const input = root.querySelector<HTMLInputElement>('#contacts-search')!;
        input.value = 'pond';
        input.dispatchEvent(new Event('input'));
        await m.el.updateComplete;
        await click('.group[data-section=rooms] .section-check');
        expect(count(root, 'rooms')).toBe('1 selected');
        input.value = '';
        input.dispatchEvent(new Event('input'));
        await m.el.updateComplete;
        expect(count(root, 'rooms')).toBe('1 selected');
        expect(root.querySelector(`.entry.room[data-jid="${POND.jid}"] .row-check`)!.getAttribute('aria-pressed')).toBe('true');
        expect(root.querySelector(`.entry.room[data-jid="${TACKY.jid}"] .row-check`)!.getAttribute('aria-pressed')).toBe('false');
    });

    it('Esc leaves the selection before the sheet', async () => {
        const { el, store, sheetId, root, click } = await contactsSheet();
        await click('.select');
        await click('.entry.contact[data-jid="bob@example.org"] .row-check');
        expect(store.ui.back(sheetId)).toBe(true);
        await settle(el);
        expect(root.querySelector('.selection-count, .row-check')).toBeNull();
        expect(root.querySelector('.select')).not.toBeNull();
        expect(store.ui.state.sheets.map((s) => s.id)).toEqual([sheetId]);
    });
});

describe('the bookmark editor', () => {
    async function editor(jid = '', seed: unknown[] = []) {
        const sheet = await contactsSheet([{ kind: 'bookmark', jid }]);
        const { transport, el, root } = sheet;
        if (seed.length) {
            transport.answer('bookmarks', 'get', seed as never);
            await settle(el);
        }
        const field = <T extends HTMLInputElement | HTMLSelectElement>(id: string) => root.querySelector<T>(`#${id}`)!;
        const fill = async (id: string, value: string) => {
            const f = field(id);
            f.value = value;
            f.dispatchEvent(new Event(f instanceof HTMLSelectElement ? 'change' : 'input'));
            await el.updateComplete;
        };
        const save = async () => {
            root.querySelector<HTMLFormElement>('#bookmark-form')!.dispatchEvent(new Event('submit', { cancelable: true }));
            await settle(el);
        };
        return { ...sheet, field, fill, save };
    }

    it('adds one: the default nick filled in, Save waiting for an address, then bookmarks item, and back a page', async () => {
        const { transport, el, root, field, fill, save, heading, closed } = await editor();
        expect(heading()).toBe('Add bookmark');
        transport.answer('bookmarks', 'default_nick', 'ann');
        await settle(el);
        expect(field('bookmark-nick').value).toBe('ann');
        expect(field<HTMLInputElement>('bookmark-autojoin').checked).toBe(true);
        expect(root.querySelector('.bookmark-remove')).toBeNull();
        expect(root.querySelector<HTMLButtonElement>('.bookmark-save')!.disabled).toBe(true);
        await fill('bookmark-jid', 'pond@conference.another.im?join');
        await fill('bookmark-name', 'The duck pond');
        expect(root.querySelector<HTMLButtonElement>('.bookmark-save')!.disabled).toBe(false);
        await save();
        expect(transport.calls('bookmarks', 'item').map(([a]) => a)).toEqual([
            { acc: ACC, jid: 'pond@conference.another.im', name: 'The duck pond', nick: 'ann', autojoin: 1 },
        ]);
        expect(el.page).toBe('contacts');
        expect(closed()).toBe(0);
    });

    it('has no notification setting and never reads or writes XEP-0492 notifications', async () => {
        const { transport, root, fill, save } = await editor(TACKY.jid, [TACKY, POND]);
        expect(root.querySelector('#bookmark-notify')).toBeNull();
        expect(root.querySelector('select')).toBeNull();
        expect([...root.querySelectorAll('.field > span')].map((s) => s.textContent)).toEqual(['Room', 'Name', 'Nickname', 'Password']);
        await fill('bookmark-name', 'Tacky');
        await save();
        expect(transport.calls('bookmarks', 'get_notification')).toEqual([]);
        expect(transport.calls('bookmarks', 'set_notification')).toEqual([]);
    });

    it('edits one: a new nick in a room we are in, automatic joining turned off (leave), back to Contacts', async () => {
        const { transport, el, field, fill, save, heading } = await editor(TACKY.jid, [TACKY, POND]);
        expect(heading()).toBe('Edit bookmark');
        expect(field('bookmark-jid').disabled).toBe(true);
        expect(field('bookmark-name').value).toBe('tacky');
        expect(field('bookmark-nick').value).toBe('ann');
        await fill('bookmark-name', 'Tacky');
        await fill('bookmark-nick', 'anna');
        const auto = field<HTMLInputElement>('bookmark-autojoin');
        auto.checked = false;
        auto.dispatchEvent(new Event('change'));
        await save();
        expect(transport.calls('bookmarks', 'nick').map(([a]) => a)).toEqual([{ acc: ACC, jid: TACKY.jid, nick: 'anna' }]);
        expect(transport.calls('bookmarks', 'item').map(([a]) => a)).toEqual([{ acc: ACC, jid: TACKY.jid, name: 'Tacky', nick: 'anna' }]);
        expect(transport.calls('bookmarks', 'leave').map(([a]) => a)).toEqual([{ acc: ACC, jid: TACKY.jid }]);
        expect(el.page).toBe('contacts');
    });

    it('turns automatic joining on with the item alone', async () => {
        const { transport, field, save } = await editor(POND.jid, [TACKY, POND]);
        const auto = field<HTMLInputElement>('bookmark-autojoin');
        expect(auto.checked).toBe(false);
        auto.checked = true;
        auto.dispatchEvent(new Event('change'));
        await save();
        expect(transport.calls('bookmarks', 'item').map(([a]) => a)).toEqual([{ acc: ACC, jid: POND.jid, name: 'The duck pond', nick: 'ann', autojoin: 1 }]);
        expect(transport.calls('bookmarks', 'nick')).toEqual([]);
        expect(transport.calls('bookmarks', 'leave')).toEqual([]);
    });

    it('removes one, after asking, and steps back', async () => {
        const { transport, el, store, root, closed } = await editor(POND.jid, [TACKY, POND]);
        const confirm = vi.spyOn(store.ui, 'confirm').mockResolvedValueOnce(false).mockResolvedValueOnce(true);
        root.querySelector<HTMLButtonElement>('.bookmark-remove')!.click();
        await settle(el);
        expect(transport.calls('bookmarks', 'remove')).toEqual([]);
        expect(el.page).toBe('bookmark');
        root.querySelector<HTMLButtonElement>('.bookmark-remove')!.click();
        await settle(el);
        expect(confirm).toHaveBeenCalledTimes(2);
        expect(transport.calls('bookmarks', 'remove').map(([a]) => a)).toEqual([{ acc: ACC, jid: POND.jid }]);
        expect(el.page).toBe('contacts');
        expect(closed()).toBe(0);
    });
});

describe("the pencil's Find people", () => {
    it('is greyed out, with the reason, where the server has no people directory and while that is unknown (#45)', async () => {
        const { backend } = await fakeBackend();
        const store = new Store(backend);
        vi.spyOn(store, 'state', 'get').mockReturnValue({ ...store.state, activeAccount: ACC });
        const find = () => menuItems('compose', {}, store).find((i) => i.label === 'Find people…')!;
        expect(find()).toMatchObject({ disabled: true, subtitle: 'Checking for a people directory…' });
        directories(store).apply(ACC, []);
        expect(find()).toMatchObject({ disabled: true, subtitle: 'This server has no people directory.' });
        directories(store).apply(ACC, [{ ...PEOPLE }]);
        expect(find().disabled).toBe(false);
        expect(find().subtitle).toBeUndefined();
    });
});
