// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import type { ChatEntry } from '../src/protocol/model.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { CHATS, TELEGRAM_PEER } from '../src/protocol/mock/fixtures.js';
import { Store } from '../src/state/store.js';
import { gateways, localResolution } from '../src/state/gateways.js';
import { drafts } from '../src/state/drafts.js';
import { plainForwardGoes } from '../src/state/forward.js';
import { bookmarks } from '../src/state/bookmarks.js';
import { gatewayContacts } from '../src/state/gateway-contacts.js';
import { addressShaped, type AimChatPicker } from '../src/views/chat-picker.js';
import { plausibleDomain, plausiblePeer } from '../src/views/jid.js';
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
    // Ann's roster as the mock has it (Reed in it), should a late connection read it again; no one else's.
    const annRoster = store.state.roster;
    vi.spyOn(store.api, 'rosterGet').mockImplementation(async (acc) => (acc === ACC ? annRoster : []));
    return { store, chatList };
}

async function mounted(mode: 'forward' | 'new-chat' | 'invite' | 'share', over: Partial<AimChatPicker> = {}, before?: (store: Store) => void) {
    const { store, chatList } = await seeded();
    before?.(store);
    const el = document.createElement('aim-chat-picker');
    el.mode = mode;
    el.store = store;
    el.acc = ACC;
    if (mode === 'forward') {
        el.chat = PAVEL;
        el.messageKey = '@1234';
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
    return f ? { chat: f.chat, keys: f.keys } : null;
};

/** The account selector in the sheet's header (account-select.ts): its button, or null when it draws none. */
async function selector(el: AimChatPicker) {
    const sel = el.shadowRoot!.querySelector('aim-account-select');
    if (!sel) return null;
    await sel.updateComplete;
    return sel.shadowRoot!.querySelector<HTMLButtonElement>('button.account-select');
}

/** Pick an account as a person does: the selector's button, then its entry in the app's menu. */
async function pickAccount(store: Store, el: AimChatPicker, acc: string) {
    const menu = vi.spyOn(store.ui, 'menu').mockImplementation(() => {});
    (await selector(el))!.click();
    const items = menu.mock.calls.at(-1)![0].items.filter((i) => !!i) as Array<{ label: string; checked?: boolean; avatar?: { jid: string }; run: () => void }>;
    menu.mockRestore();
    items.find((i) => i.avatar?.jid === acc)!.run();
    await flush();
    await el.updateComplete;
    return items;
}

describe('the forward picker', () => {
    it('lists every chat but the current one, the chat with oneself first as Saved messages, under a 480 by 600 sheet (dialogs-1214)', async () => {
        const { store, el, root, jids } = await mounted('forward');
        const sheet = root.querySelector('aim-sheet')!;
        expect(sheet.getAttribute('heading')).toBe('Forward to');
        expect(sheet.hasAttribute('close-first')).toBe(true);
        expect(sheet.getAttribute('style')).toContain('--sheet-width: 480px');
        expect(sheet.getAttribute('style')).toContain('--sheet-height: 600px');
        // Not a secret chat, Telegram's or OTR's: nothing is forwarded into one.
        const others = annChats(store)
            .filter((c) => c.jid !== PAVEL && c.kind !== 'mtproto' && c.kind !== 'secret')
            .map((c) => c.jid);
        // The chats under "Chats", then the roster's Reed, who has no chat yet, under "Contacts".
        expect(jids()).toEqual([ACC, ...others, REED]);
        expect(sections(root)).toEqual(['Chats', 'Contacts']);
        expect(root.querySelector('.segments')).toBeNull();
        // Ourselves: Saved messages over our address, a bookmark for a face (Appearance's switch, on by default since 2026-11-23).
        const self = root.querySelector('.picker-row')!;
        expect(self.querySelector('.name')!.textContent).toBe('Saved messages');
        expect(self.querySelector('.sub')!.textContent).toBe(ACC);
        expect((self.querySelector('aim-avatar') as HTMLElement & { mark: string }).mark).toBe('bookmark');
        // A person carries the address, a room its kind.
        expect(root.querySelector(`.picker-row[data-jid="${MIRA}"] .sub`)!.textContent).toBe(MIRA);
        expect(root.querySelector('.picker-row[data-jid="tacky@conference.another.im"] .sub')!.textContent).toBe('Room');
        expect(root.querySelector('input')!.getAttribute('placeholder')).toBe('Search');
        el.remove();
    });

    it('puts the pinned chats after Saved messages, in the order of their pins, then the rest as they were', async () => {
        for (const mode of ['forward', 'share'] as const) {
            const { store, el, root, jids } = await mounted(mode);
            const before = jids();
            const section = sections(root);
            const chats = before.filter((j) => j !== ACC && j !== REED);
            const [last, room] = [chats.at(-1)!, chats.find((j) => j!.includes('conference'))!];
            expect(last).not.toBe(room);
            // The later pin on the room: the place decides, neither the time nor the kind.
            for (const c of annChats(store)) c.pinned = c.jid === last ? 1 : c.jid === room ? 2 : 0;
            el.requestUpdate();
            await el.updateComplete;
            expect(jids()).toEqual([ACC, last, room, ...chats.filter((j) => j !== last && j !== room), REED]);
            expect(sections(root)).toEqual(section);
            el.remove();
        }
    });

    it("has the compact account selector in the header on the opener, and switching lists that account's rows from the store, disabled", async () => {
        const { el, root, store, chatList, jids, rows } = await mounted('forward');
        const rosterGet = vi.mocked(store.api.rosterGet);
        // The mock's connections coming up re-read the list (store.ts #reseed): not the picker's doing.
        for (let i = 0; i < 5; i++) await flush();
        chatList.mockClear();
        // One row in the header, not a row of ringed avatars over the list (the user, 2026-10-31: "way too big").
        expect(root.querySelector('.picker-accounts, .picker-account')).toBeNull();
        const sel = root.querySelector('aim-account-select')!;
        expect(sel.getAttribute('slot')).toBe('header');
        expect((await selector(el))!.querySelector('.name')!.textContent).toBe('ann');
        expect(rosterGet).not.toHaveBeenCalledWith(BOB);
        const items = await pickAccount(store, el, BOB);
        expect(items.map((i) => [i.label, i.checked])).toEqual([
            ['ann', true],
            ['bob', false],
        ]);
        // Its roster is read once; its chats are the store's already.
        expect(rosterGet).toHaveBeenCalledWith(BOB);
        expect(chatList).not.toHaveBeenCalled();
        expect((await selector(el))!.querySelector('.name')!.textContent).toBe('bob');
        // Bob's chats, newest first after the chat with oneself; a forward cannot reach them, so they say so.
        expect(jids()).toEqual([BOB, 'igor@example.org', 'olga@example.org']);
        expect(sections(root)).toEqual(['Chats']);
        expect(rows().every((r) => r.disabled)).toBe(true);
        expect(rows().map((r) => r.querySelector('.sub')!.textContent)).toEqual(['Another account', 'Another account', 'Another account']);
        // Back: the opener's list again, read from the store, not fetched.
        await pickAccount(store, el, ACC);
        expect(jids()[0]).toBe(ACC);
        expect(jids()).toContain(MIRA);
        expect(rows().some((r) => r.disabled)).toBe(false);
        expect(chatList).not.toHaveBeenCalled();
        el.remove();
    });

    it('filters by name and by address as you type, keeping what was ticked', async () => {
        const { el, root, jids, row, type } = await mounted('forward');
        await type('nad');
        expect(jids()).toEqual([NADIA]);
        await type('a@EXAMPLE.org');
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
        expect(action().textContent!.trim()).toBe('Forward to Saved messages');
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
            [ACC, PAVEL, '@1234', ACC],
            [ACC, PAVEL, '@1234', MIRA],
            [ACC, PAVEL, '@1234', NADIA],
        ]);
        expect(closed()).toBe(1);
        el.remove();
    });

    it('forwards every message of a selection, oldest first, to each chat ticked', async () => {
        const { store, el, row, action, closed } = await mounted('forward', { keys: ['@1234', '@5678'] });
        const forward = vi.spyOn(store.api, 'messageForward');
        row(MIRA).click();
        row(ACC).click();
        await el.updateComplete;
        action().click();
        expect(forward.mock.calls).toEqual([
            [ACC, PAVEL, '@1234', ACC],
            [ACC, PAVEL, '@5678', ACC],
            [ACC, PAVEL, '@1234', MIRA],
            [ACC, PAVEL, '@5678', MIRA],
        ]);
        expect(closed()).toBe(1);
        el.remove();
    });

    it('forwards what was ticked on its own account after the selector moved to another', async () => {
        const { store, el, row, action, closed } = await mounted('forward');
        const forward = vi.spyOn(store.api, 'messageForward');
        row(MIRA).click();
        await el.updateComplete;
        await pickAccount(store, el, BOB);
        expect(action().textContent!.trim()).toBe('Forward to Mira');
        action().click();
        // One chat: nothing goes yet, the forward waits over Mira's composer.
        expect(forward).not.toHaveBeenCalled();
        expect(pending(store, MIRA)).toEqual({ chat: PAVEL, keys: ['@1234'] });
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
        expect(pending(store, REED)).toEqual({ chat: PAVEL, keys: ['@1234'] });
        // The chat opens (and starts), on the message's account.
        expect(open).toHaveBeenCalledWith(REED, ACC);
        // Send there sends the forward.
        drafts(store).send(ACC, REED);
        expect(forward.mock.calls).toEqual([[ACC, PAVEL, '@1234', REED]]);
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
        expect(pending(store, MIRA)).toEqual({ chat: PAVEL, keys: ['@1234'] });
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
        // "Always encrypt files before sending" on (the default): asked; it goes up again in the clear.
        expect(ask.text).toBe('Mira is not end-to-end encrypted: the file is re-uploaded unencrypted, readable by the server.');
        expect(ask.confirm).toBe('Send unencrypted');
        expect(forward).not.toHaveBeenCalled();
        expect(closed()).toBe(0);
        // Asked again on the next try, and Send unencrypted sends.
        confirm.mockResolvedValue(true);
        action().click();
        await flush();
        expect(confirm).toHaveBeenCalledTimes(2);
        expect(forward).not.toHaveBeenCalled();
        expect(pending(store, MIRA)).toEqual({ chat: PAVEL, keys: ['@1234'] });
        // The page that puts the file up for libtacky does not ask a third time.
        expect(await plainForwardGoes(store, ACC, MIRA, new AbortController().signal, 0)).toBe(true);
        expect(confirm).toHaveBeenCalledTimes(2);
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
        expect(pending(store, NADIA)).toEqual({ chat: PAVEL, keys: ['@1234'] });
        expect(closed()).toBe(1);
        el.remove();
    });

    it('asks once for a selection of several files going to several chats, and then forwards them all', async () => {
        const { store, el, row, action, closed } = await mounted('forward', { keys: ['@1234', '@5678'], encryptedFiles: 2 });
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
        expect(ask.text).toBe('Some chats you picked are not end-to-end encrypted: the files are uploaded again unencrypted there.');
        expect(forward.mock.calls).toEqual([
            [ACC, PAVEL, '@1234', ACC],
            [ACC, PAVEL, '@5678', ACC],
            [ACC, PAVEL, '@1234', MIRA],
            [ACC, PAVEL, '@5678', MIRA],
            [ACC, PAVEL, '@1234', NADIA],
            [ACC, PAVEL, '@5678', NADIA],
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

    it('starts on the account in front: no tabs, one search over Contacts, Rooms and Other chats', async () => {
        const { store, chatList, el, root, jids, type } = await mounted('new-chat');
        await settle(el);
        expect(root.querySelector('aim-sheet')!.getAttribute('heading')).toBe('New chat');
        expect(root.querySelector('input')!.getAttribute('placeholder')).toBe('Search, or type an address');
        // The user, 2026-10-22: no "Chats" tab -- no tabs at all; the account in front first (its selector: below).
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
        // A domain is an address too (issue #230): its Start chat row first, then the matches.
        expect(jids()[0]).toBe('EXAMPLE.org');
        await type('a@EXAMPLE.org');
        expect(jids()).toEqual(['a@EXAMPLE.org', MIRA, NADIA]);
        await type('xyz');
        expect(root.querySelector('.empty')!.textContent).toBe('Nothing matches.');
        el.remove();
    });

    it('has the account selector with two accounts (the user, 2026-10-31: "\'new chat\' button does not have an account selector at all"), and the lists, the rooms, the gateways and Start follow the account picked', async () => {
        const { store, el, root, jids, row, action } = await mounted('new-chat');
        await settle(el);
        vi.mocked(store.api.rosterGet).mockImplementation(async (acc) =>
            acc === BOB ? [{ jid: 'olga@example.org', name: 'Olga', groups: [], subscription: 'both', approved: true }] : [],
        );
        const marks = vi.spyOn(bookmarks(store), 'refresh');
        const listed = vi.spyOn(gatewayContacts(store), 'refresh');
        expect(root.querySelector('aim-account-select')!.getAttribute('slot')).toBe('header');
        expect((await selector(el))!.querySelector('.name')!.textContent).toBe('ann');
        expect(jids()).toContain(MIRA);
        await pickAccount(store, el, BOB);
        await settle(el);
        expect((await selector(el))!.querySelector('.name')!.textContent).toBe('bob');
        // Bob's contacts, none of Ann's; nothing disabled: a new chat starts on any account.
        expect(jids()).toContain('olga@example.org');
        expect(jids()).not.toContain(MIRA);
        expect(root.querySelectorAll('.picker-row:disabled')).toHaveLength(0);
        expect(marks).toHaveBeenCalledWith(BOB);
        expect(listed).toHaveBeenCalledWith(BOB);
        const open = vi.spyOn(store, 'openChat').mockResolvedValue();
        row('olga@example.org').click();
        await el.updateComplete;
        action().click();
        expect(open).toHaveBeenCalledWith('olga@example.org', BOB);
        el.remove();
    });

    it('shows no hint under the field (the user, 2026-11-24: "ugly and sloppy")', async () => {
        const { el, root } = await mounted('new-chat');
        await settle(el);
        expect(root.querySelector('.search-hint')).toBeNull();
        expect(root.querySelector('.gateway-count')).toBeNull();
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
        expect(open).toHaveBeenCalledWith('#tcl%matrix.org@matrix.another.im?join', ACC);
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

describe('a domain-only JID (issue #230: "Start chat" stayed off for bot.localhost)', () => {
    it('takes a component, bot or gateway address, and no arbitrary text', () => {
        for (const d of ['bot.localhost', 'tlgrm2.rxtx.cx', 'localhost', 'conference.another.im', 'xn--80ak6aa92e.com', 'пример.рф', '192.168.1.10', '[::1]']) {
            expect(plausibleDomain(d), d).toBe(true);
            expect(plausiblePeer(d), d).toBe(true);
            expect(addressShaped(d), d).toBe(true);
            expect(localResolution(d)?.jid, d).toBe(d);
        }
        for (const w of ['mira', 'hello world', 'a..b', '-a.b', 'a.-b', '1.2', '300.1.1.1', 'bob.', '.org', 'a b.c', '[nothex]']) {
            expect(plausibleDomain(w), w).toBe(false);
            expect(localResolution(w), w).toBeNull();
        }
        expect(plausiblePeer('bob@example.org')).toBe(true);
        expect(localResolution('Bot.Localhost/res')?.jid).toBe('bot.localhost');
    });

    it('offers "Start chat" with the typed domain and enables the button', async () => {
        const { el, root, action, type } = await mounted('new-chat');
        await type('bot.localhost');
        await flush();
        await el.updateComplete;
        expect(root.querySelector('.picker-address')).not.toBeNull();
        expect(root.querySelector('.picker-list .empty')).toBeNull();
        expect(action().disabled).toBe(false);
        // tacky's own answer (the mock's gateway resolve, as search.tcl's) keeps it on.
        await new Promise((r) => setTimeout(r, 400));
        await flush();
        await el.updateComplete;
        expect(root.querySelector('.picker-address .bad')).toBeNull();
        expect(action().disabled).toBe(false);
        await type('no such thing');
        expect(action().disabled).toBe(true);
        el.remove();
    });

    it('shows a miss as one quiet line, not inside the filled list box', async () => {
        const { el, root, type } = await mounted('new-chat');
        await type('zzzqqq');
        const empty = root.querySelector('.picker-list .empty')!;
        expect(empty.textContent!.trim()).toBe('Nothing matches.');
        const list = root.querySelector('.picker-list')!;
        expect(list.children).toHaveLength(1);
        expect(list.matches('.picker-list:has(> li:only-child > .empty)')).toBe(true);
        // The primitives' empty state (dialogs-1214): no box around the list, the line centred.
        expect(getComputedStyle(list).backgroundColor).not.toMatch(/rgb/);
        expect(getComputedStyle(empty).textAlign).toBe('center');
        el.remove();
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

    it('lists the contacts not in the room, by real JID, under a heading naming the room', async () => {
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
        // Each a direct invitation (XEP-0249); made members, they need none through the room.
        const invites = notify.mock.calls.filter(([m, f]) => m === 'muc' && (f === 'invite' || f === 'direct_invite')).map(([, f, a]) => [f, a]);
        expect(invites).toEqual([
            ['direct_invite', { acc: ACC, jid: ROOM, to: TELEGRAM_PEER, reason: 'come in' }],
            ['direct_invite', { acc: ACC, jid: ROOM, to: NADIA, reason: 'come in' }],
        ]);
        expect(store.ui.state.toast).toBe('Invitations sent to 2 people');
    });

    it('names the one invited by their name, not their address, and so a refused membership (issue #250 K216)', async () => {
        const { store, el, row, action } = await inviting();
        row(TELEGRAM_PEER).click();
        await el.updateComplete;
        const name = action().textContent!.trim().replace(/^Invite /, '');
        expect(name).not.toContain('@');
        action().click();
        for (let i = 0; i < 10; i++) await flush();
        expect(store.ui.state.toast).toBe(`Invitation sent to ${name}`);

        const again = await inviting();
        const request = again.store.backend.request.bind(again.store.backend);
        vi.spyOn(again.store.backend, 'request').mockImplementation((m, f, a) =>
            m === 'muc' && f === 'affiliation' ? Promise.reject(new Error('forbidden')) : request(m, f, a),
        );
        again.row(TELEGRAM_PEER).click();
        await again.el.updateComplete;
        again.action().click();
        for (let i = 0; i < 10; i++) await flush();
        expect(again.store.ui.state.toast).toContain(`${name} could not be made a member of`);
        expect(again.store.ui.state.toast).not.toContain(TELEGRAM_PEER);
    });

    it("has the account selector too: another account's contacts are listed and invited from the room's account", async () => {
        const { store, el, jids, row, action } = await inviting();
        vi.mocked(store.api.rosterGet).mockImplementation(async (acc) =>
            acc === BOB ? [{ jid: 'olga@example.org', name: 'Olga', groups: [], subscription: 'both', approved: true }] : [],
        );
        const notify = vi.spyOn(store.backend, 'notify');
        expect((await selector(el))!.querySelector('.name')!.textContent).toBe('ann');
        await pickAccount(store, el, BOB);
        for (let i = 0; i < 3; i++) await flush();
        await el.updateComplete;
        expect(jids().filter(Boolean)).toContain('olga@example.org');
        expect(jids()).not.toContain(NADIA);
        row('olga@example.org').click();
        await el.updateComplete;
        expect(action().textContent!.trim()).toBe('Invite Olga');
        action().click();
        for (let i = 0; i < 10; i++) await flush();
        const invites = notify.mock.calls.filter(([m, f]) => m === 'muc' && f === 'direct_invite').map(([, , a]) => a);
        expect(invites).toEqual([{ acc: ACC, jid: ROOM, to: 'olga@example.org' }]);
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
        // Its Add waits for an address (issue #252 K157).
        expect(d).toMatchObject({ required: true });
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

describe('the Share to… picker (audit 2026-11-02 UI3-3)', () => {
    it('lists no secret chat, OTR or Telegram, which carries no files', async () => {
        const { store, el } = await mounted('share', { share: 'nothing-pending' });
        expect(annChats(store).some((c) => c.kind === 'secret' || c.kind === 'mtproto')).toBe(true);
        const listed = el.rows(ACC).map((r) => r.jid);
        expect(listed.length).toBeGreaterThan(0);
        const secret = annChats(store).filter((c) => c.kind === 'secret' || c.kind === 'mtproto').map((c) => c.jid);
        expect(listed.filter((j) => secret.includes(j))).toEqual([]);
    });
});
