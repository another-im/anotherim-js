// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import type { ChatEntry } from '../src/protocol/model.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { CHATS, TELEGRAM_PEER } from '../src/protocol/mock/fixtures.js';
import { Store } from '../src/state/store.js';
import { gateways } from '../src/state/gateways.js';
import { drafts } from '../src/state/drafts.js';
import { addressShaped, type AimChatPicker } from '../src/views/chat-picker.js';
import { flush } from './fake-transport.js';
import { WAIT } from './timing.js';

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

async function mounted(mode: 'forward' | 'new-chat' | 'invite', over: Partial<AimChatPicker> = {}, before?: (store: Store) => void) {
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

/** The forward one chat picked holds over its composer: where from, and which messages. */
const pending = (store: Store, jid: string) => {
    const f = drafts(store).get(ACC, jid).forward;
    return f ? { chat: f.chat, timestamps: f.timestamps } : null;
};

describe('the forward picker', () => {
    it('lists every chat but the current one, the chat with oneself first as a contact\'s row, under a 560px sheet', async () => {
        const { store, el, root, jids } = await mounted('forward');
        const sheet = root.querySelector('aim-sheet')!;
        expect(sheet.getAttribute('heading')).toBe('Forward to');
        expect(sheet.hasAttribute('close-first')).toBe(true);
        expect(sheet.getAttribute('style')).toContain('--sheet-width: 560px');
        expect(sheet.getAttribute('style')).toContain('--sheet-height: 80%');
        // Not the Telegram secret chat: nothing is forwarded into one.
        const others = annChats(store)
            .filter((c) => c.jid !== PAVEL && c.kind !== 'mtproto')
            .map((c) => c.jid);
        // The chats under "Chats", then the roster's Reed, who has no chat yet, under "Contacts".
        expect(jids()).toEqual([ACC, ...others, REED]);
        expect(sections(root)).toEqual(['Chats', 'Contacts']);
        expect(root.querySelector('.segments')).toBeNull();
        // Ourselves: our name over our address, our picture, as a contact's row.
        const self = root.querySelector('.picker-row')!;
        expect(self.querySelector('.name')!.textContent).toBe('ann');
        expect(self.querySelector('.sub')!.textContent).toBe(ACC);
        expect((self.querySelector('aim-avatar') as HTMLElement & { mark: string }).mark).toBe('');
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
        // Bob's chats, newest first after the chat with oneself; a forward cannot reach them, so they say so.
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
        expect(action().textContent!.trim()).toBe('Forward to Mira');
        expect(action().disabled).toBe(false);
        row(ACC).click();
        await el.updateComplete;
        expect(action().textContent!.trim()).toBe('Send to 2 chats');
        row(MIRA).click();
        await el.updateComplete;
        expect(action().textContent!.trim()).toBe('Forward to ann');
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
        expect(action().textContent!.trim()).toBe('Forward to Mira');
        action().click();
        // One chat: nothing goes yet, the forward waits over Mira's composer.
        expect(forward).not.toHaveBeenCalled();
        expect(pending(store, MIRA)).toEqual({ chat: PAVEL, timestamps: [1234] });
        expect(closed()).toBe(1);
        el.remove();
    });

    it('forwards to a contact who has no chat yet, from the Contacts strip', async () => {
        const { store, el, row, action, closed } = await mounted('forward');
        const forward = vi.spyOn(store.api, 'messageForward');
        expect(row(REED).disabled).toBe(false);
        row(REED).click();
        await el.updateComplete;
        expect(action().textContent!.trim()).toBe('Forward to Reed');
        const open = vi.spyOn(store, 'openChat');
        action().click();
        expect(forward).not.toHaveBeenCalled();
        expect(pending(store, REED)).toEqual({ chat: PAVEL, timestamps: [1234] });
        // The chat opens (and starts), on the message's account.
        expect(open).toHaveBeenCalledWith(REED, ACC);
        // Send there sends the forward.
        drafts(store).send(ACC, REED);
        expect(forward.mock.calls).toEqual([[ACC, PAVEL, 1234, REED]]);
        expect(pending(store, REED)).toBeNull();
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
        expect(forward).not.toHaveBeenCalled();
        expect(pending(store, MIRA)).toEqual({ chat: PAVEL, timestamps: [1234] });
        expect(closed()).toBe(1);
        el.remove();
    });
});

describe('the forward picker with a file that came encrypted', () => {
    /** libtacky's word on each chat: Nadia's is encrypted, the rest are not. */
    const states = (store: Store) =>
        vi.spyOn(store.api, 'omemoChatState').mockImplementation(async (_acc, jid) => ({ jid, enabled: jid === NADIA }) as never);

    it('asks once before an encrypted file goes into a chat that is not encrypted, naming the chat; Cancel sends nothing and keeps the picker', async () => {
        const { store, el, row, action, closed } = await mounted('forward', { encryptedFiles: 1 });
        states(store);
        const forward = vi.spyOn(store.api, 'messageForward');
        const confirm = vi.spyOn(store.ui, 'confirm').mockResolvedValue(false);
        row(MIRA).click();
        await el.updateComplete;
        action().click();
        await flush();
        expect(confirm).toHaveBeenCalledTimes(1);
        const ask = confirm.mock.calls[0]![0];
        expect(ask.title).toBe('Send this file unencrypted?');
        expect(ask.text).toBe(
            'It was sent to you encrypted. Mira is not end-to-end encrypted, so the file will be uploaded again without encryption and the server can read it.',
        );
        expect(ask.confirm).toBe('Send unencrypted');
        expect(forward).not.toHaveBeenCalled();
        expect(closed()).toBe(0);
        // Asked again on the next try, and Send unencrypted sends.
        confirm.mockResolvedValue(true);
        action().click();
        await flush();
        expect(confirm).toHaveBeenCalledTimes(2);
        expect(forward).not.toHaveBeenCalled();
        expect(pending(store, MIRA)).toEqual({ chat: PAVEL, timestamps: [1234] });
        expect(closed()).toBe(1);
        el.remove();
    });

    it('does not ask when every chat picked is encrypted: the file goes as it came', async () => {
        const { store, el, row, action, closed } = await mounted('forward', { encryptedFiles: 1 });
        states(store);
        const forward = vi.spyOn(store.api, 'messageForward');
        const confirm = vi.spyOn(store.ui, 'confirm');
        row(NADIA).click();
        await el.updateComplete;
        action().click();
        await flush();
        expect(confirm).not.toHaveBeenCalled();
        expect(forward).not.toHaveBeenCalled();
        expect(pending(store, NADIA)).toEqual({ chat: PAVEL, timestamps: [1234] });
        expect(closed()).toBe(1);
        el.remove();
    });

    it('asks once for a selection of several files going to several chats, and then forwards them all', async () => {
        const { store, el, row, action, closed } = await mounted('forward', { timestamps: [1234, 5678], encryptedFiles: 2 });
        states(store);
        const forward = vi.spyOn(store.api, 'messageForward');
        const confirm = vi.spyOn(store.ui, 'confirm').mockResolvedValue(true);
        row(MIRA).click();
        row(ACC).click();
        row(NADIA).click();
        await el.updateComplete;
        action().click();
        await flush();
        expect(confirm).toHaveBeenCalledTimes(1);
        const ask = confirm.mock.calls[0]![0];
        expect(ask.title).toBe('Send these files unencrypted?');
        expect(ask.text).toBe(
            'They were sent to you encrypted. Some of the chats you picked are not end-to-end encrypted, so the files will be uploaded again without encryption and the server can read them.',
        );
        expect(forward.mock.calls).toEqual([
            [ACC, PAVEL, 1234, ACC],
            [ACC, PAVEL, 5678, ACC],
            [ACC, PAVEL, 1234, MIRA],
            [ACC, PAVEL, 5678, MIRA],
            [ACC, PAVEL, 1234, NADIA],
            [ACC, PAVEL, 5678, NADIA],
        ]);
        expect(closed()).toBe(1);
        el.remove();
    });

    it("asks when a chat's state cannot be read, rather than guess it encrypted", async () => {
        const { store, el, row, action } = await mounted('forward', { encryptedFiles: 1 });
        vi.spyOn(store.api, 'omemoChatState').mockRejectedValue(new Error('not connected'));
        const confirm = vi.spyOn(store.ui, 'confirm').mockResolvedValue(false);
        row(NADIA).click();
        await el.updateComplete;
        action().click();
        await flush();
        expect(confirm).toHaveBeenCalledTimes(1);
        el.remove();
    });
});

describe('the new chat picker', () => {
    /** A bookmark as tacky's `bookmarks get` answers it. */
    const POND = { jid: 'pond@conference.another.im', name: 'The duck pond', nick: 'ann', password: '', autojoin: false, room_state: 'idle', room_reason: '' };
    const TACKY = 'tacky@conference.another.im';
    const settle = async (el: AimChatPicker) => {
        for (let i = 0; i < 3; i++) await flush();
        await el.updateComplete;
    };

    it('is the account in front alone: no row of accounts, no tabs, one search over Contacts, Rooms and Other chats', async () => {
        const { store, chatList, el, root, jids, type } = await mounted('new-chat');
        await settle(el);
        expect(root.querySelector('aim-sheet')!.getAttribute('heading')).toBe('New chat');
        expect(root.querySelector('input')!.getAttribute('placeholder')).toBe('Search, or type an address');
        // The user, 2026-10-22: no account selector, no "Chats" tab -- no tabs at all.
        expect(root.querySelector('.picker-accounts, .picker-account')).toBeNull();
        expect(root.querySelector('.segment, [role="tablist"]')).toBeNull();
        // The roster (and the list's roster rows) by name -- Mari Kask, on Telegram, first -- then the bookmarks; Bob's chats are not here.
        expect(sections(root)).toEqual(['Contacts', 'Rooms']);
        expect(jids()).toEqual([TELEGRAM_PEER, MIRA, NADIA, PAVEL, REED, TACKY]);
        expect(jids()).not.toContain('olga@example.org');
        // The chat with oneself is My profile's; a room's private chat is no one's address.
        expect(jids()).not.toContain(ACC);
        expect(jids()).not.toContain('tacky@conference.another.im/Kalev');
        // A conversation with someone in neither list: Other chats.
        chatList.mockResolvedValue([...annChats(store), { ...CHATS[0]!, jid: 'zoe@example.com', name: 'Zoe', source: 'free', acc: ACC }]);
        await store.refreshChats(ACC);
        await el.updateComplete;
        expect(sections(root)).toEqual(['Contacts', 'Rooms', 'Other chats']);
        expect(jids().at(-1)).toBe('zoe@example.com');
        // One search narrows all three, by name or address.
        await type('tack');
        expect(sections(root)).toEqual(['Rooms']);
        expect(jids()).toEqual([TACKY]);
        await type('EXAMPLE.org');
        expect(jids()).toEqual([MIRA, NADIA]);
        await type('xyz');
        expect(root.querySelector('.empty')!.textContent).toBe('Nothing matches.');
        el.remove();
    });

    it('opens a contact on select, by Start or by a second tap', async () => {
        const { store, el, row, action, closed } = await mounted('new-chat');
        await settle(el);
        const open = vi.spyOn(store, 'openChat').mockResolvedValue();
        expect(action().textContent!.trim()).toBe('Start chat');
        expect(action().disabled).toBe(true);
        row(MIRA).click();
        await el.updateComplete;
        expect(action().disabled).toBe(false);
        // Single-select: the next tap moves the choice.
        row(NADIA).click();
        await el.updateComplete;
        expect(el.shadowRoot!.querySelectorAll('.picker-row[aria-pressed="true"]')).toHaveLength(1);
        action().click();
        expect(open).toHaveBeenCalledWith(NADIA, ACC);
        expect(closed()).toBe(1);
        // A second tap on the chosen row is the confirm; a contact with no chat yet opens one.
        row(REED).click();
        await el.updateComplete;
        row(REED).click();
        expect(open).toHaveBeenLastCalledWith(REED, ACC);
        expect(closed()).toBe(2);
        el.remove();
    });

    it("draws a contact's dot from their chat row, and none for one with no chat", async () => {
        const { store, chatList, el, row } = await mounted('new-chat');
        chatList.mockResolvedValue(annChats(store).map((c) => (c.jid === NADIA ? { ...c, presence: 'dnd' } : c)));
        await store.refreshChats(ACC);
        await settle(el);
        expect(row(NADIA).querySelector('.dot')!.classList.contains('dot--bad')).toBe(true);
        expect(row(REED).querySelector('.dot')).toBeNull();
        expect(row(TACKY).querySelector('.dot')).toBeNull();
        el.remove();
    });

    it('opens a room we are in at once, and joins a bookmarked one we are not in first', async () => {
        const { store, el, row, action } = await mounted('new-chat', {}, (s) => {
            const get = vi.spyOn(s.api.wire.bookmarks, 'get');
            get.mockResolvedValue([{ jid: TACKY, name: 'tacky', nick: 'ann', password: '', autojoin: true, room_state: 'joined' }, POND] as never);
        });
        await settle(el);
        const open = vi.spyOn(store, 'openChat').mockResolvedValue();
        const notify = vi.spyOn(store.backend, 'notify');
        row(TACKY).click();
        await el.updateComplete;
        action().click();
        expect(open).toHaveBeenLastCalledWith(TACKY, ACC);
        expect(notify.mock.calls.filter(([m]) => m === 'bookmarks')).toEqual([]);
        row(POND.jid).click();
        await el.updateComplete;
        row(POND.jid).click();
        await flush();
        expect(notify.mock.calls.filter(([m, f]) => m === 'bookmarks' && f === 'item').map((c) => c[2])).toEqual([{ acc: ACC, jid: POND.jid, autojoin: 1 }]);
        expect(open).toHaveBeenLastCalledWith(`${POND.jid}?join`, ACC);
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
        // Past the resolver's pause (250 ms, its timer due before this one): still nothing asked of tacky.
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
        // Asked once the typing pauses.
        await vi.waitFor(
            () =>
                expect(asked.mock.calls.filter(([m, f]) => m === 'gateway' && f === 'resolve').map((c) => (c[2] as { address: string }).address)).toEqual([
                    '@alice:matrix.org',
                ]),
            WAIT,
        );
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

describe('the invite picker (the user, 2026-10-25: "i cannot invite anyone there is just no option")', () => {
    const ROOM = 'tacky@conference.another.im';

    async function inviting() {
        const m = await mounted('invite', { room: `${ROOM}?join`, roomName: 'tacky' });
        // The room's reads (mock/rooms.ts): who is in it already.
        for (let i = 0; i < 5; i++) await flush();
        await m.el.updateComplete;
        return m;
    }

    it('lists the contacts not in the room, by real JID, under a heading naming the room, with no account row', async () => {
        const { root, jids, action } = await inviting();
        expect(root.querySelector('aim-sheet')!.getAttribute('heading')).toBe('Invite to tacky');
        expect(root.querySelector('.picker-accounts')).toBeNull();
        // Pavel, Mira and Reed are in the room (mock/rooms.ts), so not offered.
        expect(jids().filter(Boolean)).toEqual([TELEGRAM_PEER, NADIA]);
        expect(sections(root)).toEqual(['Contacts']);
        expect(root.querySelector('.by-address .name')!.textContent).toBe('Invite by address…');
        expect(action().disabled).toBe(true);
        expect(action().textContent!.trim()).toBe('Select people');
        expect(root.querySelector<HTMLInputElement>('#invite-why')!.getAttribute('slot')).toBeNull();
        expect(root.querySelector('.invite-why')!.getAttribute('slot')).toBe('actions');
    });

    it('ticks several, sends one invitation each with the line, makes them members of the members-only room we own, and says how many', async () => {
        const { store, el, root, row, action, closed } = await inviting();
        const notify = vi.spyOn(store.backend, 'notify');
        const request = vi.spyOn(store.backend, 'request');
        row(NADIA).click();
        await el.updateComplete;
        expect(action().textContent!.trim()).toBe('Invite Nadia');
        row(TELEGRAM_PEER).click();
        await el.updateComplete;
        expect(row(TELEGRAM_PEER).getAttribute('aria-pressed')).toBe('true');
        expect(action().textContent!.trim()).toBe('Invite 2 people');
        const why = root.querySelector<HTMLInputElement>('#invite-why')!;
        why.value = 'come in';
        why.dispatchEvent(new Event('input'));
        action().click();
        expect(closed()).toBe(1);
        for (let i = 0; i < 10; i++) await flush();
        const grants = request.mock.calls.filter(([m, f]) => m === 'muc' && f === 'affiliation').map(([, , a]) => (a as { target: string }).target);
        expect(grants.sort()).toEqual([NADIA, TELEGRAM_PEER].sort());
        const invites = notify.mock.calls.filter(([m, f]) => m === 'muc' && f === 'invite').map(([, , a]) => a);
        expect(invites).toEqual([
            { acc: ACC, jid: ROOM, to: TELEGRAM_PEER, reason: 'come in' },
            { acc: ACC, jid: ROOM, to: NADIA, reason: 'come in' },
        ]);
        expect(store.ui.state.toast).toBe('Invitations sent to 2 people');
    });

    it('offers a typed address no row has as "Invite <address>", ticked into By address on a tap or Enter', async () => {
        const { el, root, row, type, action } = await inviting();
        await type('pavel@another.im');
        // In the room already: nothing to offer.
        expect(root.querySelector('.picker-address')).toBeNull();
        await type(' Zoe@Example.com/phone ');
        const offer = root.querySelector<HTMLButtonElement>('.picker-address')!;
        expect(offer.querySelector('.name')!.textContent).toBe('Invite zoe@example.com');
        offer.click();
        await el.updateComplete;
        expect(root.querySelector<HTMLInputElement>('#new-chat-jid')!.value).toBe('');
        expect(sections(root)).toEqual(['Contacts', 'By address']);
        expect(row('zoe@example.com').getAttribute('aria-pressed')).toBe('true');
        expect(action().textContent!.trim()).toBe('Invite zoe@example.com');
        await type('yan@example.com');
        root.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
        await el.updateComplete;
        expect(row('yan@example.com').getAttribute('aria-pressed')).toBe('true');
        expect(action().textContent!.trim()).toBe('Invite 2 people');
    });

    it('asks for an address through Invite by address…, refusing what is none', async () => {
        const { store, el, root, row } = await inviting();
        root.querySelector<HTMLButtonElement>('.by-address')!.click();
        let d = store.ui.state.dialog;
        expect(d?.type).toBe('prompt');
        if (d?.type === 'prompt') d.resolve('not an address');
        await flush();
        expect(store.ui.state.toast).toBe('“not an address” is not an address');
        root.querySelector<HTMLButtonElement>('.by-address')!.click();
        d = store.ui.state.dialog;
        if (d?.type === 'prompt') d.resolve('Uma@Example.org');
        await flush();
        await el.updateComplete;
        expect(row('uma@example.org').getAttribute('aria-pressed')).toBe('true');
    });
});
