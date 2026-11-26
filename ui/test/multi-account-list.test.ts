// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { chatKey, sameChat, type ChatEntry } from '../src/protocol/model.js';
import { Store } from '../src/state/store.js';
import type { AimChatList } from '../src/views/chat-list.js';
import '../src/views/chat-list.js';
import '../src/views/drawer.js';
import { chatlistView } from '../src/state/chatlist-view.js';
import { unreadTotal } from '../src/state/unread.js';
import { ACCOUNT_LABELS } from '../src/state/preferences.js';
import { chatStyles } from '../src/state/chat-style.js';
import { fakeBackend, flush, type FakeTransport } from './fake-transport.js';

/*
 * The one list of every account's chats (Telegram's several accounts): each
 * account's `chatlist get` read side by side and merged by activity, every
 * event applied to its own account's rows, and a chat known by (account,
 * JID) -- opening one of another account brings that account to the front.
 */

const ANN = 'ann@another.im';
const WORK = 'ann@work.example';

function chat(over: Partial<ChatEntry> & Pick<ChatEntry, 'jid'>): ChatEntry {
    return {
        name: over.jid.split('@')[0],
        groupchat: false,
        autojoin: false,
        last_activity: 0,
        unread: 0,
        unread_mentions: 0,
        approved: true,
        groups: [],
        ...over,
    };
}

// The account in front is kept between starts (store.ts, `anotherim.front`):
// each test starts as a first run, on the first account.
afterEach(() => localStorage.clear());

/** A store begun on `lists`' accounts, the first in front, each answered its own list. */
async function seeded(lists: Record<string, ChatEntry[]>) {
    const { transport, backend } = await fakeBackend();
    const store = new Store(backend);
    const begun = store.begin();
    transport.answer('storage', 'status', 'plaintext');
    await flush();
    transport.answerSettings();
    await flush();
    transport.answer('audio', 'engine', 'native');
    await flush();
    transport.answer('account', 'list', Object.keys(lists));
    await flush();
    answerLists(transport, lists);
    transport.answer('roster', 'get', []);
    await flush();
    transport.answer('calls', 'list', []);
    // libtacky's Default workspace (every chat of every account), as the first `workspaces` verb makes it.
    transport.answer('workspaces', 'list', [{ id: 't7505d64a', name: 'Chats', builtin: false, filter: { auto: 'default' } }] as never);
    transport.answer('workspaces', 'active', 't7505d64a');
    await begun;
    transport.sent = [];
    return { transport, store };
}

/** Answer every `chatlist get` in flight with its account's rows. */
function answerLists(transport: FakeTransport, lists: Record<string, ChatEntry[]>) {
    for (const [args, token] of transport.calls('chatlist', 'get')) {
        transport.deliver(['result', token!, (lists[String(args.acc)] ?? []) as never]);
    }
}

/** The list as (account, JID) pairs, in order. */
const keys = (store: Store) => store.state.chats.map((c) => `${c.acc} ${c.jid}`);

afterEach(() => {
    document.body.replaceChildren();
});

describe('the list of every account', () => {
    it("reads every account's chats side by side and merges them by last activity, each row stamped", async () => {
        const { store } = await seeded({
            [ANN]: [chat({ jid: 'mira@x', last_activity: 30 }), chat({ jid: 'pavel@x', last_activity: 10 })],
            [WORK]: [chat({ jid: 'boss@x', last_activity: 20 }), chat({ jid: 'mira@x', last_activity: 5 })],
        });
        expect(store.state.activeAccount).toBe(ANN);
        expect(keys(store)).toEqual([`${ANN} mira@x`, `${WORK} boss@x`, `${ANN} pavel@x`, `${WORK} mira@x`]);
    });

    it('shows the others when one account does not answer', async () => {
        const { transport, backend } = await fakeBackend();
        const store = new Store(backend);
        const begun = store.begin();
        transport.answer('storage', 'status', 'plaintext');
        await flush();
        transport.answerSettings();
        await flush();
        transport.answer('audio', 'engine', 'native');
        await flush();
        transport.answer('account', 'list', [ANN, WORK]);
        await flush();
        for (const [args, token] of transport.calls('chatlist', 'get')) {
            if (args.acc === WORK) transport.deliver(['error', token!, 'no session']);
            else transport.deliver(['result', token!, [chat({ jid: 'mira@x', last_activity: 3 })] as never]);
        }
        transport.answer('roster', 'get', []);
        await flush();
        transport.answer('calls', 'list', []);
        await begun;
        expect(keys(store)).toEqual([`${ANN} mira@x`]);
    });

    it("lands an <Item> for the account not in front in the list, beside the same JID of the other", async () => {
        const { transport, store } = await seeded({ [ANN]: [chat({ jid: 'mira@x', last_activity: 10 })], [WORK]: [] });
        transport.event('chatlist', 'Item', { acc: WORK, item: chat({ jid: 'mira@x', last_activity: 20, unread: 2 }) as never });
        await Promise.resolve();
        expect(keys(store)).toEqual([`${WORK} mira@x`, `${ANN} mira@x`]);
        // And again: the row is replaced, not doubled, and the other account's stays.
        transport.event('chatlist', 'Item', { acc: WORK, item: chat({ jid: 'mira@x', last_activity: 5, unread: 0 }) as never });
        await Promise.resolve();
        expect(keys(store)).toEqual([`${ANN} mira@x`, `${WORK} mira@x`]);
        expect(store.state.chats.find((c) => sameChat(c, WORK, 'mira@x'))!.unread).toBe(0);
    });

    it('removes a row of its own account only, and re-reads only the account that changed', async () => {
        const { transport, store } = await seeded({
            [ANN]: [chat({ jid: 'mira@x', last_activity: 10 })],
            [WORK]: [chat({ jid: 'mira@x', last_activity: 5 }), chat({ jid: 'boss@x', last_activity: 1 })],
        });
        transport.event('chatlist', 'Remove', { acc: WORK, jid: 'mira@x' });
        await Promise.resolve();
        expect(keys(store)).toEqual([`${ANN} mira@x`, `${WORK} boss@x`]);
        transport.event('chatlist', 'Changed', { acc: WORK });
        expect(transport.calls('chatlist', 'get').map(([a]) => a.acc)).toEqual([WORK]);
        answerLists(transport, { [WORK]: [chat({ jid: 'ceo@x', last_activity: 50 })] });
        await flush();
        expect(keys(store)).toEqual([`${WORK} ceo@x`, `${ANN} mira@x`]);
    });

    it("re-reads the account that connects, and leaves the other's rows", async () => {
        const { transport, store } = await seeded({ [ANN]: [chat({ jid: 'mira@x', last_activity: 10 })], [WORK]: [] });
        transport.event('conn', 'State', { acc: WORK, state: 'connected' });
        expect(transport.calls('chatlist', 'get').map(([a]) => a.acc)).toEqual([WORK]);
        // Not the account in front: its roster is not this list's to read.
        expect(transport.calls('roster', 'get')).toEqual([]);
        answerLists(transport, { [WORK]: [chat({ jid: 'boss@x', last_activity: 1 })] });
        await flush();
        expect(keys(store)).toEqual([`${ANN} mira@x`, `${WORK} boss@x`]);
    });

    it("drops a removed account's rows", async () => {
        const { transport, store } = await seeded({ [ANN]: [chat({ jid: 'mira@x', last_activity: 10 })], [WORK]: [chat({ jid: 'boss@x', last_activity: 1 })] });
        transport.event('account', 'Removed', { acc: WORK });
        await flush();
        // The attachment policy is read again first.
        transport.answerSettings();
        await flush();
        transport.answer('account', 'list', [ANN]);
        await flush();
        expect(keys(store)).toEqual([`${ANN} mira@x`]);
    });

    it("opens another account's row on that account: it comes to the front, and the history is asked of it", async () => {
        const { transport, store } = await seeded({
            [ANN]: [chat({ jid: 'mira@x', last_activity: 10 })],
            [WORK]: [chat({ jid: 'boss@x', last_activity: 20, closed: true })],
        });
        const opened = store.openChat('boss@x', WORK);
        expect(store.state.activeAccount).toBe(WORK);
        expect(store.state.openChat).toBe('boss@x');
        // Its roster is read for it, and a closed chat is reopened on its account.
        expect(transport.calls('roster', 'get').map(([a]) => a.acc)).toEqual([WORK]);
        expect(transport.calls('chatlist', 'reopen').map(([a]) => a)).toEqual([{ acc: WORK, jid: 'boss@x' }]);
        await flush();
        expect(transport.calls('message', 'history').map(([a]) => [a.acc, a.chat])).toEqual([[WORK, 'boss@x']]);
        transport.answer('message', 'history', []);
        await opened;
        // The list keeps every account's rows.
        expect(keys(store)).toEqual([`${WORK} boss@x`, `${ANN} mira@x`]);
    });

    it("finds the account of a JID it is not told: the front's first, else the account that has it", async () => {
        const { store } = await seeded({
            [ANN]: [chat({ jid: 'mira@x', last_activity: 10 })],
            [WORK]: [chat({ jid: 'mira@x', last_activity: 5 }), chat({ jid: 'boss@x', last_activity: 20 })],
        });
        void store.openChat('mira@x');
        expect(store.state.activeAccount).toBe(ANN);
        void store.openChat('boss@x');
        expect(store.state.activeAccount).toBe(WORK);
        // Nobody has it: the account in front.
        void store.openChat('stranger@x');
        expect(store.state.activeAccount).toBe(WORK);
    });

    it('keeps the list when another account is picked, and closes a chat of the one left', async () => {
        const { store } = await seeded({ [ANN]: [chat({ jid: 'mira@x', last_activity: 10 })], [WORK]: [chat({ jid: 'boss@x', last_activity: 1 })] });
        void store.openChat('mira@x', ANN);
        const before = keys(store);
        store.selectAccount(WORK);
        expect(store.state.activeAccount).toBe(WORK);
        expect(keys(store)).toEqual(before);
        expect(store.state.openChat).toBe('');
    });

    async function twoAccounts() {
        const { transport, store } = await seeded({
            [ANN]: [chat({ jid: 'mira@x', last_activity: 30 })],
            [WORK]: [chat({ jid: 'boss@x', last_activity: 20, unread: 3 }), chat({ jid: 'mira@x', last_activity: 5 })],
        });
        const el = document.createElement('aim-chat-list');
        el.store = store;
        el.acc = store.state.activeAccount;
        el.chats = store.state.chats;
        document.body.appendChild(el);
        await el.updateComplete;
        // The count asks which accounts are enabled (both), then reads their lists.
        for (const [args, token] of transport.calls('account', 'list')) if (args.enabled) transport.deliver(['result', token!, [ANN, WORK]]);
        await flush();
        answerLists(transport, {
            [ANN]: [chat({ jid: 'mira@x', last_activity: 30 })],
            [WORK]: [chat({ jid: 'boss@x', last_activity: 20, unread: 3 }), chat({ jid: 'mira@x', last_activity: 5 })],
        });
        await flush();
        await el.updateComplete;
        const shown = () => [...el.shadowRoot!.querySelectorAll('li .name')].map((n) => n.textContent?.trim());
        return { store, el, shown, transport };
    }

    it('draws every account\'s chats under Default, and keeps them when the drawer picks another identity', async () => {
        const { store, el, shown } = await twoAccounts();
        expect(shown()).toEqual(['mira', 'boss', 'mira']);
        // Every account shown: nothing waits elsewhere, the ☰ has no count.
        expect(el.shadowRoot!.querySelector('.menu .others')).toBeNull();
        const drawer = document.createElement('aim-drawer');
        drawer.store = store;
        document.body.appendChild(drawer);
        await drawer.updateComplete;
        drawer.shadowRoot!.querySelector<HTMLButtonElement>('.who')!.click();
        await drawer.updateComplete;
        const accounts = [...drawer.shadowRoot!.querySelectorAll<HTMLButtonElement>('.acc')];
        expect(accounts.map((b) => [b.dataset.acc, b.getAttribute('aria-current'), b.querySelector('.badge')?.textContent ?? ''])).toEqual([
            [ANN, 'true', ''],
            [WORK, 'false', '3'],
        ]);
        accounts[1]!.click();
        expect(store.state.activeAccount).toBe(WORK);
        el.acc = store.state.activeAccount;
        el.chats = store.state.chats;
        await el.updateComplete;
        expect(shown()).toEqual(['mira', 'boss', 'mira']);
        drawer.remove();
    });

    it("draws the account in front's chats alone with Show workspaces off, the others' unread on the ☰", async () => {
        const { store, el, shown } = await twoAccounts();
        chatlistView(store).setWorkspacesShown(false);
        await flush();
        el.requestUpdate();
        await el.updateComplete;
        expect(shown()).toEqual(['mira']);
        // No row names its account: they are all the one in front's.
        expect(el.shadowRoot!.querySelector('.acct')).toBeNull();
        expect(unreadTotal(store).of(WORK)).toBe(3);
        expect(el.shadowRoot!.querySelector('.menu .others')?.textContent?.trim()).toBe('3');
        store.selectAccount(WORK);
        el.acc = store.state.activeAccount;
        el.chats = store.state.chats;
        await el.updateComplete;
        expect(shown()).toEqual(['boss', 'mira']);
        expect(el.shadowRoot!.querySelector('.menu .others')).toBeNull();
    });

    it("names each row's account once Settings, Accounts' switch is on (off by default), by the name given it, the ring staying either way", async () => {
        const { store, el, transport } = await twoAccounts();
        // The accounts' XEP-0392 colours, which the rings are drawn in until one is chosen.
        for (const [, token] of transport.calls('color', 'batch')) transport.deliver(['result', token!, { [ANN]: '#aa3355', [WORK]: '#3355aa' } as never]);
        await flush();
        await el.updateComplete;
        const labels = () => [...el.shadowRoot!.querySelectorAll('li .acct')].map((n) => n.textContent?.trim());
        const rings = () => [...el.shadowRoot!.querySelectorAll('li aim-avatar')].map((a) => (a as unknown as { ring: string }).ring);
        expect(labels()).toEqual([]);
        const tones = rings();
        expect(tones).toEqual(['#aa3355', '#3355aa', '#3355aa']);
        store.settings.set(ACCOUNT_LABELS, '1');
        await el.updateComplete;
        expect(labels()).toEqual(['ann', 'ann', 'ann']);
        const titles = [...el.shadowRoot!.querySelectorAll('li .acct')].map((n) => n.getAttribute('title'));
        expect(titles).toEqual([ANN, WORK, WORK]);
        expect(rings()).toEqual(tones);
        // The name the user gave an account (its default chat style's label) stands for the local part.
        const read = chatStyles(store).refresh(WORK);
        await flush();
        const [, token] = transport.calls('chats', 'styles').at(-1)!;
        transport.deliver(['result', token!, [{ color: '#3355aa', label: 'Work' }] as never]);
        await read;
        await flush();
        await el.updateComplete;
        expect(labels()).toEqual(['ann', 'Work', 'Work']);
        store.settings.set(ACCOUNT_LABELS, '0');
        await el.updateComplete;
        expect(labels()).toEqual([]);
        expect(rings()).toEqual(tones);
    });

    it('says in the drawer which account the list is, with Show workspaces off: its head and its tick follow a pick', async () => {
        const { store, el, shown } = await twoAccounts();
        chatlistView(store).setWorkspacesShown(false);
        await flush();
        const opened = async () => {
            const drawer = document.createElement('aim-drawer');
            drawer.store = store;
            document.body.appendChild(drawer);
            await drawer.updateComplete;
            drawer.shadowRoot!.querySelector<HTMLButtonElement>('.who')!.click();
            await drawer.updateComplete;
            const root = drawer.shadowRoot!;
            const front = [...root.querySelectorAll<HTMLButtonElement>('.acc')].filter((b) => b.getAttribute('aria-current') === 'true');
            return { drawer, head: root.querySelector('.head .jid')!.textContent, ticked: front.map((b) => [b.dataset.acc, !!b.querySelector('.check')]) };
        };
        let d = await opened();
        expect([d.head, d.ticked]).toEqual([ANN, [[ANN, true]]]);
        [...d.drawer.shadowRoot!.querySelectorAll<HTMLButtonElement>('.acc')].find((b) => b.dataset.acc === WORK)!.click();
        expect(store.state.activeAccount).toBe(WORK);
        d.drawer.remove();
        el.acc = store.state.activeAccount;
        el.chats = store.state.chats;
        await el.updateComplete;
        // The whole list went with the pick, and the drawer names the account it is.
        expect(shown()).toEqual(['boss', 'mira']);
        d = await opened();
        expect([d.head, d.ticked]).toEqual([WORK, [[WORK, true]]]);
        d.drawer.remove();
    });
});

describe('<aim-chat-list> with several accounts', () => {
    async function mount(chats: ChatEntry[], over: Partial<AimChatList> = {}) {
        const el = document.createElement('aim-chat-list');
        el.chats = chats;
        el.acc = ANN;
        Object.assign(el, over);
        document.body.appendChild(el);
        await el.updateComplete;
        const rows = () => [...el.shadowRoot!.querySelectorAll('li')];
        return { el, rows };
    }

    const two = [
        chat({ acc: ANN, jid: 'mira@x', last_activity: 10 }),
        chat({ acc: WORK, jid: 'mira@x', last_activity: 5 }),
    ];

    it("names no row's account by default (the ring tells them apart), and none with one account", async () => {
        const { rows } = await mount(two);
        expect(rows().map((li) => li.querySelector('.acct'))).toEqual([null, null]);
        document.body.replaceChildren();
        const one = await mount([two[0]!]);
        expect(one.rows()[0]!.querySelector('.acct')).toBeNull();
    });

    it('is the open chat only where both the account and the JID match', async () => {
        const { el, rows } = await mount(two, { selected: 'mira@x', selectedAcc: WORK });
        expect(rows().map((li) => li.getAttribute('aria-current'))).toEqual(['false', 'true']);
        el.selectedAcc = ANN;
        await el.updateComplete;
        expect(rows().map((li) => li.getAttribute('aria-current'))).toEqual(['true', 'false']);
    });

    it("says which account a row is of when it is opened or its menu asked for", async () => {
        const { el, rows } = await mount(two);
        const got: unknown[] = [];
        el.addEventListener('open-chat', (e) => got.push((e as CustomEvent).detail));
        el.addEventListener('row-menu', (e) => got.push((e as CustomEvent).detail));
        rows()[1]!.querySelector<HTMLButtonElement>('button.row')!.click();
        rows()[1]!.querySelector('button.row')!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 3, clientY: 4 }));
        expect(got).toEqual([
            { acc: WORK, jid: 'mira@x' },
            { acc: WORK, jid: 'mira@x', x: 3, y: 4 },
        ]);
    });

    it('keys a chat by account and JID', () => {
        expect(chatKey(ANN, 'mira@x')).not.toBe(chatKey(WORK, 'mira@x'));
        expect(sameChat({ acc: ANN, jid: 'mira@x' }, ANN, 'mira@x')).toBe(true);
        expect(sameChat({ acc: ANN, jid: 'mira@x' }, WORK, 'mira@x')).toBe(false);
        // A row nobody stamped matches on its JID.
        expect(sameChat({ jid: 'mira@x' }, WORK, 'mira@x')).toBe(true);
    });
});
