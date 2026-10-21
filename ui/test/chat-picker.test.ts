// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import type { ChatEntry } from '../src/protocol/model.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { CHATS } from '../src/protocol/mock/fixtures.js';
import { Store } from '../src/state/store.js';
import { gateways } from '../src/state/gateways.js';
import { gatewayTitle } from '../src/state/gateway-tab.js';
import { addressShaped, type AimChatPicker } from '../src/views/chat-picker.js';
import { flush } from './fake-transport.js';

const ACC = 'ann@another.im';
const BOB = 'bob@example.org';
const PAVEL = 'pavel@another.im';
const MIRA = 'mira@example.org';
const NADIA = 'nadia@example.org';
/** The mock roster's contact nobody has written to: a row under "Contacts". */
const REED = 'reed@example.net';

/** The strips over the rows, in order. */
const sections = (root: ShadowRoot) => [...root.querySelectorAll('.picker-list .section')].map((s) => s.textContent!.trim());

/** Bob's chats, which the store holds beside Ann's (the list shows every account's). */
const BOBS: ChatEntry[] = [
    { ...CHATS[0]!, jid: 'olga@example.org', name: 'Olga', last_activity: 10 },
    { ...CHATS[0]!, jid: 'igor@example.org', name: 'Igor', last_activity: 20 },
];

/** Ann's rows of the store's list, which holds Bob's too. */
const annChats = (store: Store) => store.state.chats.filter((c) => c.acc === ACC);

async function seeded() {
    const backend = new Backend(new MockTransport({ autoScript: false, accounts: [ACC, BOB] }), { timeoutMs: 2000 });
    await backend.start();
    const store = new Store(backend);
    await store.begin();
    const chatList = vi.spyOn(store.api, 'chatList').mockImplementation(async (acc) => (acc === BOB ? BOBS : CHATS));
    await store.refreshChats(BOB);
    chatList.mockClear();
    vi.spyOn(store.api, 'rosterGet').mockResolvedValue([]);
    return { store, chatList };
}

async function mounted(mode: 'forward' | 'new-chat', over: Partial<AimChatPicker> = {}, before?: (store: Store) => void) {
    const { store, chatList } = await seeded();
    before?.(store);
    const el = document.createElement('aim-chat-picker');
    el.mode = mode;
    el.store = store;
    el.acc = ACC;
    if (mode === 'forward') {
        el.chat = PAVEL;
        el.timestamp = 1234;
    }
    Object.assign(el, over);
    document.body.appendChild(el);
    await el.updateComplete;
    const root = el.shadowRoot!;
    const rows = () => [...root.querySelectorAll<HTMLButtonElement>('.picker-row:not(.manage-roster):not(.add-contact)')];
    const jids = () => rows().map((r) => r.dataset.jid);
    /** The chat's row (not the address row, which carries the typed text as its jid). */
    const row = (jid: string) => rows().find((r) => r.dataset.jid === jid && !r.classList.contains('picker-address'))!;
    const action = () => root.querySelector<HTMLButtonElement>('.picker-action')!;
    const type = async (value: string) => {
        const input = root.querySelector<HTMLInputElement>('#new-chat-jid')!;
        input.value = value;
        input.dispatchEvent(new Event('input'));
        await el.updateComplete;
    };
    let closed = 0;
    el.addEventListener('close', () => closed++);
    return { store, chatList, el, root, rows, jids, row, action, type, closed: () => closed };
}

afterEach(() => {
    document.body.replaceChildren();
});

describe('the forward picker', () => {
    it('lists every chat but the current one, Saved messages first, under a 560px sheet', async () => {
        const { store, el, root, jids } = await mounted('forward');
        const sheet = root.querySelector('aim-sheet')!;
        expect(sheet.getAttribute('heading')).toBe('Forward to');
        expect(sheet.hasAttribute('close-first')).toBe(true);
        expect(sheet.getAttribute('style')).toContain('--sheet-width: 560px');
        expect(sheet.getAttribute('style')).toContain('--sheet-height: 80%');
        const others = annChats(store).filter((c) => c.jid !== PAVEL).map((c) => c.jid);
        // The chats under "Chats", then the roster's Reed, who has no chat yet, under "Contacts".
        expect(jids()).toEqual([ACC, ...others, REED]);
        expect(sections(root)).toEqual(['Chats', 'Contacts']);
        expect(root.querySelector('.segments')).toBeNull();
        const saved = root.querySelector('.picker-row')!;
        expect(saved.querySelector('.name')!.textContent).toBe('Saved messages');
        expect(saved.querySelector('.sub')!.textContent).toBe('Forward here to save');
        expect((saved.querySelector('aim-avatar') as HTMLElement & { mark: string }).mark).toBe('bookmark');
        // A person carries the address, a room its kind.
        expect(root.querySelector(`.picker-row[data-jid="${MIRA}"] .sub`)!.textContent).toBe(MIRA);
        expect(root.querySelector('.picker-row[data-jid="tacky@conference.another.im"] .sub')!.textContent).toBe('Room');
        expect(root.querySelector('input')!.getAttribute('placeholder')).toBe('Search');
        el.remove();
    });

    it("has one entry per account, the opener ringed, and switching lists that account's rows from the store", async () => {
        const { el, root, store, chatList, jids, rows } = await mounted('forward');
        const rosterGet = vi.mocked(store.api.rosterGet);
        const accounts = [...root.querySelectorAll<HTMLButtonElement>('.picker-account')];
        expect(accounts.map((a) => a.dataset.acc)).toEqual([ACC, BOB]);
        expect(accounts.map((a) => a.getAttribute('aria-pressed'))).toEqual(['true', 'false']);
        expect(accounts[0]!.querySelector('.label')!.textContent).toBe('ann');
        expect(rosterGet).not.toHaveBeenCalledWith(BOB);
        accounts[1]!.click();
        await flush();
        await el.updateComplete;
        // Its roster is read once; its chats are the store's already.
        expect(rosterGet).toHaveBeenCalledWith(BOB);
        expect(chatList).not.toHaveBeenCalled();
        expect([...root.querySelectorAll('.picker-account')].map((a) => a.getAttribute('aria-pressed'))).toEqual(['false', 'true']);
        // Bob's chats, newest first after Saved messages; a forward cannot reach them, so they say so.
        expect(jids()).toEqual([BOB, 'igor@example.org', 'olga@example.org']);
        expect(sections(root)).toEqual(['Chats']);
        expect(rows().every((r) => r.disabled)).toBe(true);
        expect(rows().map((r) => r.querySelector('.sub')!.textContent)).toEqual(['Another account', 'Another account', 'Another account']);
        // Back: the opener's list again, read from the store, not fetched.
        root.querySelector<HTMLButtonElement>(`.picker-account[data-acc="${ACC}"]`)!.click();
        await el.updateComplete;
        expect(jids()[0]).toBe(ACC);
        expect(jids()).toContain(MIRA);
        expect(chatList).not.toHaveBeenCalled();
        el.remove();
    });

    it('filters by name and by address as you type, keeping what was ticked', async () => {
        const { el, root, jids, row, type } = await mounted('forward');
        await type('nad');
        expect(jids()).toEqual([NADIA]);
        await type('EXAMPLE.org');
        expect(jids()).toEqual([MIRA, NADIA]);
        row(MIRA).click();
        await el.updateComplete;
        await type('xyz');
        expect(jids()).toEqual([]);
        expect(sections(root)).toEqual([]);
        expect(root.querySelector('.empty')!.textContent).toBe('Nothing matches.');
        // The search reaches the contacts strip too, and leaves the chats' strip out.
        await type('reed');
        expect(jids()).toEqual([REED]);
        expect(sections(root)).toEqual(['Contacts']);
        await type('');
        expect(row(MIRA).getAttribute('aria-pressed')).toBe('true');
        expect(root.querySelectorAll('.picker-row[aria-pressed="true"]')).toHaveLength(1);
        el.remove();
    });

    it('reads Select chats, then the one name, then the count, as rows are ticked', async () => {
        const { el, action, row } = await mounted('forward');
        expect(action().textContent!.trim()).toBe('Select chats');
        expect(action().disabled).toBe(true);
        row(MIRA).click();
        await el.updateComplete;
        expect(action().textContent!.trim()).toBe('Send to Mira');
        expect(action().disabled).toBe(false);
        row(ACC).click();
        await el.updateComplete;
        expect(action().textContent!.trim()).toBe('Send to 2 chats');
        row(MIRA).click();
        await el.updateComplete;
        expect(action().textContent!.trim()).toBe('Send to Saved messages');
        row(ACC).click();
        await el.updateComplete;
        expect(action().textContent!.trim()).toBe('Select chats');
        expect(action().disabled).toBe(true);
        el.remove();
    });

    it('sends one forward per ticked chat in list order, and closes', async () => {
        const { store, el, root, row, action, closed } = await mounted('forward');
        const forward = vi.spyOn(store.api, 'messageForward');
        // Ticked bottom-up: the frames still go top-down.
        row(NADIA).click();
        row(MIRA).click();
        row(ACC).click();
        await el.updateComplete;
        expect(root.querySelectorAll('.picker-row[aria-pressed="true"]')).toHaveLength(3);
        action().click();
        expect(forward.mock.calls).toEqual([
            [ACC, PAVEL, 1234, ACC],
            [ACC, PAVEL, 1234, MIRA],
            [ACC, PAVEL, 1234, NADIA],
        ]);
        expect(closed()).toBe(1);
        el.remove();
    });

    it('forwards every message of a selection, oldest first, to each chat ticked', async () => {
        const { store, el, row, action, closed } = await mounted('forward', { timestamps: [1234, 5678] });
        const forward = vi.spyOn(store.api, 'messageForward');
        row(MIRA).click();
        row(ACC).click();
        await el.updateComplete;
        action().click();
        expect(forward.mock.calls).toEqual([
            [ACC, PAVEL, 1234, ACC],
            [ACC, PAVEL, 5678, ACC],
            [ACC, PAVEL, 1234, MIRA],
            [ACC, PAVEL, 5678, MIRA],
        ]);
        expect(closed()).toBe(1);
        el.remove();
    });

    it('forwards what was ticked on its own account after the row of accounts moved to another', async () => {
        const { store, el, root, row, action, closed } = await mounted('forward');
        const forward = vi.spyOn(store.api, 'messageForward');
        row(MIRA).click();
        await el.updateComplete;
        root.querySelector<HTMLButtonElement>(`.picker-account[data-acc="${BOB}"]`)!.click();
        await flush();
        await el.updateComplete;
        expect(action().textContent!.trim()).toBe('Send to Mira');
        action().click();
        expect(forward.mock.calls).toEqual([[ACC, PAVEL, 1234, MIRA]]);
        expect(closed()).toBe(1);
        el.remove();
    });

    it('forwards to a contact who has no chat yet, from the Contacts strip', async () => {
        const { store, el, row, action, closed } = await mounted('forward');
        const forward = vi.spyOn(store.api, 'messageForward');
        expect(row(REED).disabled).toBe(false);
        row(REED).click();
        await el.updateComplete;
        expect(action().textContent!.trim()).toBe('Send to Reed');
        action().click();
        expect(forward.mock.calls).toEqual([[ACC, PAVEL, 1234, REED]]);
        expect(closed()).toBe(1);
        el.remove();
    });

    it('confirms on Enter in the search field, and does nothing with nothing ticked', async () => {
        const { store, el, root, row, closed } = await mounted('forward');
        const forward = vi.spyOn(store.api, 'messageForward');
        const form = root.querySelector<HTMLFormElement>('form.picker-search')!;
        form.requestSubmit();
        expect(forward).not.toHaveBeenCalled();
        expect(closed()).toBe(0);
        row(MIRA).click();
        await el.updateComplete;
        form.requestSubmit();
        expect(forward.mock.calls).toEqual([[ACC, PAVEL, 1234, MIRA]]);
        expect(closed()).toBe(1);
        el.remove();
    });
});

describe('the new chat picker', () => {
    it('opens an existing chat on select, by Start or by a second tap', async () => {
        const { store, el, root, row, action, closed, jids } = await mounted('new-chat');
        const open = vi.spyOn(store, 'openChat').mockResolvedValue();
        expect(root.querySelector('aim-sheet')!.getAttribute('heading')).toBe('New chat');
        expect(root.querySelector('input')!.getAttribute('placeholder')).toBe('Search, or type an address');
        expect(jids()[0]).toBe(ACC);
        expect(root.querySelector('.picker-row .sub')!.textContent).toBe('Notes to yourself');
        expect(jids()).toContain(PAVEL);
        expect(action().textContent!.trim()).toBe('Start chat');
        expect(action().disabled).toBe(true);
        row(MIRA).click();
        await el.updateComplete;
        expect(action().disabled).toBe(false);
        // Single-select: the next tap moves the choice.
        row(NADIA).click();
        await el.updateComplete;
        expect(root.querySelectorAll('.picker-row[aria-pressed="true"]')).toHaveLength(1);
        expect(row(NADIA).getAttribute('aria-pressed')).toBe('true');
        action().click();
        expect(open).toHaveBeenCalledWith(NADIA, ACC);
        expect(closed()).toBe(1);
        // A second tap on the chosen row is the confirm.
        row(MIRA).click();
        await el.updateComplete;
        row(MIRA).click();
        expect(open).toHaveBeenLastCalledWith(MIRA, ACC);
        expect(closed()).toBe(2);
        el.remove();
    });

    it('lists the contacts who have no chat yet, and opens one with them', async () => {
        const { store, el, root, jids, row } = await mounted('new-chat');
        vi.spyOn(store.api, 'rosterGet').mockRestore();
        const open = vi.spyOn(store, 'openChat').mockResolvedValue();
        // The mock's roster has Reed, who nobody has written to.
        expect(store.state.roster.some((r) => r.jid === 'reed@example.net')).toBe(true);
        expect(store.state.chats.some((c) => c.jid === 'reed@example.net')).toBe(false);
        expect(jids().at(-1)).toBe('reed@example.net');
        expect(sections(root)).toEqual(['Chats', 'Contacts']);
        expect(row('reed@example.net').previousElementSibling).toBeNull();
        expect(row('reed@example.net').parentElement!.previousElementSibling!.textContent!.trim()).toBe('Contacts');
        expect(row('reed@example.net').querySelector('.sub')!.textContent).toBe('reed@example.net');
        row('reed@example.net').click();
        await el.updateComplete;
        row('reed@example.net').click();
        expect(open).toHaveBeenCalledWith('reed@example.net', ACC);
        el.remove();
    });

    it("draws a person's dot as the chat list does: the presence read through the idle time, not the bare show", async () => {
        const { store, chatList, el, row } = await mounted('new-chat');
        const now = Date.now();
        const idleFor = (ms: number) => (now - ms) * 1000; // idle_since is microseconds
        const idle: Record<string, number | undefined> = {
            [PAVEL]: idleFor(60_000), // a minute: online, green
            [MIRA]: idleFor(3 * 3600_000), // three hours: away, yellow
            [NADIA]: idleFor(2 * 86_400_000), // two days: red
        };
        chatList.mockResolvedValue(
            annChats(store).map((c) =>
                c.jid in idle ? { ...c, last_activity: 1, presence: 'available', idle_since: idle[c.jid] } : c,
            ) as ChatEntry[],
        );
        await store.refreshChats();
        await el.updateComplete;
        const tone = (jid: string) => [...(row(jid)?.querySelector('.dot')?.classList ?? [])].find((k) => k.startsWith('dot--'));
        expect(tone(PAVEL)).toBe('dot--good');
        expect(tone(MIRA)).toBe('dot--busy');
        expect(tone(NADIA)).toBe('dot--bad');
    });

    it('puts the roster rows without a conversation under Contacts, with their presence dot (CHATLIST.md §6)', async () => {
        const { store, chatList, el, root, jids, row } = await mounted('new-chat');
        // Against tacky every contact has a chat-list row: Nadia's has no
        // message, so it is the address book, not a chat.
        const nadia = annChats(store).find((c) => c.jid === NADIA)!;
        expect(nadia.source).toBe('roster');
        chatList.mockResolvedValue(
            annChats(store).map((c) => (c.jid === NADIA ? { ...c, last_activity: 0, last_message: undefined, presence: 'dnd' } : { ...c, presence: c.jid === PAVEL ? 'away' : '' })),
        );
        await store.refreshChats();
        await el.updateComplete;
        expect(sections(root)).toEqual(['Chats', 'Contacts']);
        expect(jids().at(-2)).toBe(NADIA);
        expect(jids().at(-1)).toBe(REED);
        expect(row(NADIA).parentElement!.previousElementSibling!.textContent!.trim()).toBe('Contacts');
        expect(row(NADIA).querySelector('.dot')!.classList.contains('dot--bad')).toBe(true);
        expect(row(PAVEL).querySelector('.dot')!.classList.contains('dot--busy')).toBe(true);
        expect(row(REED).querySelector('.dot')).toBeNull();
        expect(row(MIRA).querySelector('.dot')).toBeNull();
        // Under Contacts alone: both, by name.
        root.querySelector<HTMLButtonElement>('.segment[data-tab="contacts"]')!.click();
        await el.updateComplete;
        expect(jids()).toEqual([NADIA, REED]);
        el.remove();
    });

    it('splits the rows under Chats and Contacts, and the segmented control narrows them', async () => {
        const { store, el, root, jids, type } = await mounted('new-chat');
        const rooms = annChats(store).filter((c) => c.groupchat).map((c) => c.jid);
        const people = annChats(store).filter((c) => !c.groupchat && c.jid !== ACC).map((c) => c.jid);
        expect(rooms.length).toBeGreaterThan(0);
        const tabs = () => [...root.querySelectorAll<HTMLButtonElement>('.segment')];
        const tab = (id: string) => root.querySelector<HTMLButtonElement>(`.segment[data-tab="${id}"]`)!;
        const on = () => tabs().find((b) => b.getAttribute('aria-selected') === 'true')!.dataset.tab;
        // The fixed four; the mock's linked Telegram may add its own after them (below).
        expect(tabs().map((b) => b.textContent!.trim()).slice(0, 4)).toEqual(['All', 'Chats', 'Contacts', 'Rooms']);
        expect(on()).toBe('all');
        // All: the chats (rooms among them) under one strip, the contacts under the other.
        expect(sections(root)).toEqual(['Chats', 'Contacts']);
        expect(jids()).toEqual([ACC, ...annChats(store).filter((c) => c.jid !== ACC).map((c) => c.jid), REED]);
        // Chats: people only, Saved messages first.
        tab('chats').click();
        await el.updateComplete;
        expect(on()).toBe('chats');
        expect(sections(root)).toEqual(['Chats']);
        expect(jids()).toEqual([ACC, ...people]);
        // Contacts: the roster items with no chat.
        tab('contacts').click();
        await el.updateComplete;
        expect(sections(root)).toEqual(['Contacts']);
        expect(jids()).toEqual([REED]);
        // Rooms: the bookmarked and joined rooms, under their own name.
        tab('rooms').click();
        await el.updateComplete;
        expect(sections(root)).toEqual(['Rooms']);
        expect(jids()).toEqual(rooms);
        // The search narrows what the control shows; nothing matches a person here.
        await type('reed');
        expect(jids()).toEqual([]);
        expect(root.querySelector('.empty')!.textContent).toBe('Nothing matches.');
        tab('all').click();
        await el.updateComplete;
        expect(jids()).toEqual([REED]);
        expect(sections(root)).toEqual(['Contacts']);
        el.remove();
    });

    it("opens another account's chat on that account, which comes to the front with it", async () => {
        const { store, el, root, row, action } = await mounted('new-chat');
        const open = vi.spyOn(store, 'openChat').mockResolvedValue();
        root.querySelector<HTMLButtonElement>(`.picker-account[data-acc="${BOB}"]`)!.click();
        await flush();
        await el.updateComplete;
        expect(row('igor@example.org').disabled).toBe(false);
        row('igor@example.org').click();
        await el.updateComplete;
        action().click();
        expect(open).toHaveBeenCalledWith('igor@example.org', BOB);
        el.remove();
    });

    it('adds the address row only for address-shaped text, beside any chat it matches', async () => {
        const { el, root, jids, row, action, type } = await mounted('new-chat');
        await type('mir');
        expect(root.querySelector('.picker-address')).toBeNull();
        expect(jids()).toEqual([MIRA]);
        expect(action().disabled).toBe(true);
        await type(MIRA);
        // The typed address leads, chosen; the chat it names is still listed under it.
        expect(jids()).toEqual([MIRA, MIRA]);
        const address = root.querySelector<HTMLButtonElement>('.picker-address')!;
        expect(address.getAttribute('aria-pressed')).toBe('true');
        expect(address.querySelector('.resolution')!.textContent).toBe(MIRA);
        expect(action().disabled).toBe(false);
        // A row tapped takes the choice from the address.
        row(MIRA).click();
        await el.updateComplete;
        expect(root.querySelector('.picker-address')!.getAttribute('aria-pressed')).toBe('false');
        await type('+372 5550');
        expect(root.querySelector('.picker-address')).not.toBeNull();
        await type('@alice:matrix.org');
        expect(root.querySelector('.picker-address .name')!.textContent).toBe('Start a chat with @alice:matrix.org');
        expect(root.querySelector('.picker-address .resolution')!.textContent).toBe('Looking up…');
        await type('alice');
        expect(root.querySelector('.picker-address')).toBeNull();
        el.remove();
    });

    it('translates a Matrix ID at once where the domain lists a Matrix gateway, and asks tacky where it lists none', async () => {
        const MATRIX = {
            jid: 'matrix.another.im',
            name: 'Matrix',
            category: 'gateway',
            type: 'matrix',
            features: [],
            identities: [{ category: 'gateway', type: 'matrix', name: 'Matrix' }],
        };
        const { store, el, root, action, type, closed } = await mounted('new-chat', {}, (s) => gateways(s).apply(ACC, [MATRIX]));
        const request = vi.spyOn(store.backend, 'request');
        await type('@alice:matrix.org');
        expect(root.querySelector('.picker-address .name')!.textContent).toBe('Start a chat with @alice:matrix.org');
        const verdict = root.querySelector<HTMLElement>('.picker-address .resolution')!;
        expect(verdict.textContent!.trim()).toBe('@alice:matrix.org on Matrix via matrix.another.im');
        expect(verdict.querySelector('[data-icon=matrix]')).not.toBeNull();
        expect(verdict.dataset.kind).toBe('matrix');
        expect(root.querySelector('#new-chat-add')).not.toBeNull();
        expect(action().disabled).toBe(false);
        await new Promise((done) => setTimeout(done, 300));
        expect(request.mock.calls.filter(([m, f]) => m === 'gateway' && f === 'resolve')).toEqual([]);
        // A room: joined, not added -- the roster tick goes.
        await type('#tcl:matrix.org');
        expect(root.querySelector('.picker-address .resolution')!.textContent!.trim()).toBe('#tcl:matrix.org on Matrix via matrix.another.im');
        expect(root.querySelector('#new-chat-add')).toBeNull();
        const open = vi.spyOn(store, 'openChat').mockResolvedValue();
        const notify = vi.spyOn(store.backend, 'notify');
        action().click();
        await flush();
        expect(notify.mock.calls.filter(([m]) => m === 'roster')).toEqual([]);
        expect(notify.mock.calls.filter(([m, f]) => m === 'bookmarks' && f === 'item').map((c) => c[2])).toEqual([
            { acc: ACC, jid: '#tcl%matrix.org@matrix.another.im', autojoin: 1 },
        ]);
        expect(open).toHaveBeenCalledWith('#tcl%matrix.org@matrix.another.im', ACC);
        expect(closed()).toBe(1);
        expect(request.mock.calls.filter(([m, f]) => m === 'gateway' && f === 'resolve')).toEqual([]);
        el.remove();
        document.body.replaceChildren();

        // No Matrix gateway: tacky is asked, as before.
        const plain = await mounted('new-chat');
        const asked = vi.spyOn(plain.store.backend, 'request');
        await plain.type('@alice:matrix.org');
        expect(plain.root.querySelector('.picker-address .resolution')!.textContent).toBe('Looking up…');
        await new Promise((done) => setTimeout(done, 300));
        expect(asked.mock.calls.filter(([m, f]) => m === 'gateway' && f === 'resolve').map((c) => (c[2] as { address: string }).address)).toEqual([
            '@alice:matrix.org',
        ]);
        plain.el.remove();
    });

    it('names the gateway it was opened from under the address field, and nothing otherwise', async () => {
        const plain = await mounted('new-chat');
        expect(plain.root.querySelector('.picker-gateway')).toBeNull();
        document.body.replaceChildren();
        const { root } = await mounted('new-chat', { gateway: 'matrix.another.im' });
        expect(root.querySelector('.picker-gateway')!.textContent).toBe('Addresses are resolved through matrix.another.im.');
        const fwd = await mounted('forward', { gateway: 'matrix.another.im' });
        expect(fwd.root.querySelector('.picker-gateway')).toBeNull();
    });

    it('judges the shape of an address as the resolver would', () => {
        expect(addressShaped('bob@example.org')).toBe(true);
        expect(addressShaped(' @alice:matrix.org ')).toBe(true);
        expect(addressShaped('#tcl:matrix.org')).toBe(true);
        expect(addressShaped('+372 5550 0001')).toBe(true);
        expect(addressShaped('5550 0001')).toBe(true);
        expect(addressShaped('mira')).toBe(false);
        expect(addressShaped('')).toBe(false);
        expect(addressShaped('42')).toBe(false);
        // A Telegram username: asked of the resolver, whose answer is the gateway's.
        expect(addressShaped('@durov')).toBe(true);
    });
});

/** The mock's Telegram gateway (people.ts): linked and locked at start. */
const TG = 'telegram.another.im';
/** A Telegram chat in Ann's list: an address on the gateway's domain. */
const TG_CHAT: ChatEntry = { ...CHATS.find((c) => !c.groupchat && c.jid !== ACC)!, jid: `100200300@${TG}`, name: 'Alice Example', last_activity: 5 };

describe("the new chat picker's gateway tabs (XEP-0100)", () => {
    /** The picker, after the domain's gateways and their presence are in; the mock's Telegram set up first by its own commands. */
    async function withTelegram(setup: 'unlinked' | 'locked' | 'unlocked') {
        const m = await mounted('new-chat', { lookupMs: 0 });
        const req = (node: string, values: Record<string, string> = {}) =>
            m.store.backend.request('adhoc', 'execute', { acc: ACC, jid: TG, node, values });
        if (setup === 'unlinked') await req('unregister');
        if (setup === 'unlocked') await req('unlock', { passphrase: 'correct horse' });
        vi.mocked(m.store.api.chatList).mockResolvedValue([...CHATS, TG_CHAT]);
        await m.store.refreshChats(ACC);
        for (let i = 0; i < 5; i++) await flush();
        await m.el.updateComplete;
        const tabs = () => [...m.root.querySelectorAll<HTMLButtonElement>('.segment')].map((b) => b.textContent!.trim());
        const tab = (id: string) => m.root.querySelector<HTMLButtonElement>(`.segment[data-tab="${id}"]`);
        const settle = async () => {
            for (let i = 0; i < 5; i++) await flush();
            await m.el.updateComplete;
        };
        return { ...m, tabs, tab, settle };
    }

    it('adds no tab for a gateway the account is not linked to', async () => {
        const { tabs, el } = await withTelegram('unlinked');
        expect(tabs()).toEqual(['All', 'Chats', 'Contacts', 'Rooms']);
        el.remove();
    });

    it("adds one tab per linked gateway, titled by its disco identity's name, else its domain's first label", async () => {
        const { tabs, tab, el } = await withTelegram('locked');
        expect(tabs()).toEqual(['All', 'Chats', 'Contacts', 'Rooms', 'Telegram']);
        expect(tab(`gateway:${TG}`)).not.toBeNull();
        expect(gatewayTitle({ name: '', jid: 'telegram.another.im' })).toBe('Telegram');
        expect(gatewayTitle({ name: 'Slack bridge', jid: 'slack.example.org' })).toBe('Slack bridge');
        el.remove();
    });

    it("says the gateway's rules under the tabs and takes its prompt as the placeholder while the tab is shown", async () => {
        const { root, tab, settle, el } = await withTelegram('unlocked');
        const input = () => root.querySelector<HTMLInputElement>('#new-chat-jid')!;
        expect(root.querySelector('.gateway-desc')).toBeNull();
        tab(`gateway:${TG}`)!.click();
        await settle();
        expect(root.querySelector('.gateway-desc')!.textContent).toBe('Telegram users: type a @username or a phone number in international format.');
        expect(input().getAttribute('placeholder')).toBe('@username or phone');
        tab('all')!.click();
        await el.updateComplete;
        expect(root.querySelector('.gateway-desc')).toBeNull();
        expect(input().getAttribute('placeholder')).toBe('Search, or type an address');
        el.remove();
    });

    it("lists only the chats and contacts on the gateway's domain, filtered by the text as the other tabs are", async () => {
        const { root, jids, tab, type, settle, el } = await withTelegram('unlocked');
        tab(`gateway:${TG}`)!.click();
        await settle();
        expect(jids()).toEqual([TG_CHAT.jid]);
        await type('alice');
        await settle();
        expect(jids()).toEqual([TG_CHAT.jid]);
        // A match among the rows: nothing is asked of the gateway, no resolved row.
        expect(root.querySelector('.gateway-resolved')).toBeNull();
        el.remove();
    });

    it('resolves text that matches nothing through jabber:iq:gateway, and Start chat opens the chat with the JID it answered', async () => {
        const { store, root, tab, type, settle, action, closed, el } = await withTelegram('unlocked');
        const request = vi.spyOn(store.backend, 'request');
        const notify = vi.spyOn(store.backend, 'notify');
        const open = vi.spyOn(store, 'openChat').mockResolvedValue();
        tab(`gateway:${TG}`)!.click();
        await settle();
        await type('@durov');
        await settle();
        expect(request.mock.calls.filter(([m, f]) => m === 'gateway' && f === 'translate').map((c) => c[2])).toEqual([{ acc: ACC, jid: TG, address: '@durov' }]);
        // tacky's address row is not drawn on a gateway's tab.
        expect(root.querySelector('.picker-address')).toBeNull();
        const row = root.querySelector<HTMLButtonElement>('.gateway-resolved')!;
        expect(row.dataset.jid).toBe(`durov@${TG}`);
        expect(row.querySelector('.name')!.textContent).toBe('@durov');
        expect(row.querySelector('.sub')!.textContent).toBe(`durov@${TG}`);
        expect(action().disabled).toBe(true);
        row.click();
        await el.updateComplete;
        expect(action().disabled).toBe(false);
        action().click();
        expect(open).toHaveBeenCalledWith(`durov@${TG}`, ACC);
        expect(closed()).toBe(1);
        // No roster add here: Add contact does that.
        expect(notify.mock.calls.filter(([m]) => m === 'roster')).toEqual([]);
        el.remove();
    });

    it("shows the gateway's refusal as one line of its text, and no row", async () => {
        const { root, tab, type, settle, action, el } = await withTelegram('locked');
        tab(`gateway:${TG}`)!.click();
        await settle();
        await type('@durov');
        await settle();
        expect(root.querySelector('.gateway-resolved')).toBeNull();
        expect(root.querySelector('.gateway-error')!.textContent).toBe('Locked: unlock with your passphrase first.');
        expect(action().disabled).toBe(true);
        el.remove();
    });
});
