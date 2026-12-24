// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Store, RESEED_RETRY_MS, RESEED_RETRY_MAX_MS } from '../src/state/store.js';
import type { ChatEntry } from '../src/protocol/model.js';
import { fakeBackend } from './fake-transport.js';
import { chatRow } from './seeded-store.js';
import { firstPaint } from '../src/state/first-paint.js';
import type { AimChatList } from '../src/views/chat-list.js';
import '../src/views/features.js';
import '../src/views/chat-list.js';

/*
 * The owner's Android phone, 2026-12-04: after the phone was unlocked the
 * chat list's All tab showed every room and one 1:1 chat (the one with a
 * fresh message) -- every other 1:1 chat and Saved messages gone, until the
 * app was killed. The page reloads at every lock of the phone
 * (state/device-lock.ts) and reads the list again once the messages open;
 * libtacky, rebuilding the account's client in full and filing what the
 * call tier kept, can be too busy to answer that `chatlist get` in time.
 * The failed read left the reloaded page with an empty list, the rooms came
 * back by their own `<Item>`s as they were joined, the chat with a new
 * message by its own -- and the read was made again only three times, and
 * only while the account read `connected`, so nothing else ever came back.
 * A chat list that could not be read is read again until it answers.
 */

const ANN = 'ann@another.im';
const ROOM = 'room@muc.another.im?join';
const OWL = 'owl@another.im';
const BOT = 'glados@another.im';

const full = (): ChatEntry[] => [
    chatRow({ jid: ROOM, groupchat: true, autojoin: true, last_activity: 0 }),
    chatRow({ jid: OWL, last_activity: 5 }),
    chatRow({ jid: ANN, self: 1, last_activity: 3 }),
    chatRow({ jid: BOT, last_activity: 9 }),
];

/** A page reloaded under the phone's lock: the store in `call`, the gate up. */
async function reloadedUnderLock() {
    const { transport, backend } = await fakeBackend();
    const store = new Store(backend);
    const begun = store.begin();
    await vi.advanceTimersByTimeAsync(0);
    transport.answer('storage', 'status', 'call');
    await begun;
    return { transport, store };
}

/** The phone unlocked: the messages open and the page loads the accounts. */
async function unlock(transport: Awaited<ReturnType<typeof fakeBackend>>['transport']) {
    transport.event('storage', 'Unlocked', { tier: 'main' });
    await vi.advanceTimersByTimeAsync(0);
    transport.answer('storage', 'status', 'unlocked');
    await vi.advanceTimersByTimeAsync(0);
    transport.answerSettings();
    await vi.advanceTimersByTimeAsync(0);
    transport.answer('audio', 'engine', 'native');
    await vi.advanceTimersByTimeAsync(0);
    transport.answer('account', 'list', [ANN]);
    await vi.advanceTimersByTimeAsync(0);
}

const jids = (store: Store) => store.state.chats.map((c) => c.jid).sort();

describe('a chat list that could not be read', () => {
    afterEach(() => {
        vi.useRealTimers();
    });

    it('is read again until it answers, however many reads fail', async () => {
        vi.useFakeTimers();
        const { transport, store } = await reloadedUnderLock();
        // The call tier's session is up before the unlock.
        transport.event('conn', 'State', { acc: ANN, state: 'connected' });
        await vi.advanceTimersByTimeAsync(0);
        await unlock(transport);
        // libtacky busy filing the locked time: the reads go unanswered.
        transport.fail('chatlist', 'get', `no reply in 30000ms -- the backend must answer every token`);
        await vi.advanceTimersByTimeAsync(0);
        // The room joined again and the bot's new message say their rows.
        transport.event('chatlist', 'Item', { acc: ANN, jid: ROOM, item: full()[0] as never });
        transport.event('chatlist', 'Item', { acc: ANN, jid: BOT, item: full()[3] as never });
        await vi.advanceTimersByTimeAsync(100);
        expect(jids(store)).toEqual([BOT, ROOM].sort());
        for (let i = 0; i < 5; i++) {
            transport.sent = [];
            await vi.advanceTimersByTimeAsync(RESEED_RETRY_MAX_MS);
            expect(transport.calls('chatlist', 'get')).toHaveLength(1);
            transport.fail('chatlist', 'get', 'no reply in 30000ms -- the backend must answer every token');
            await vi.advanceTimersByTimeAsync(0);
        }
        transport.sent = [];
        await vi.advanceTimersByTimeAsync(RESEED_RETRY_MAX_MS);
        transport.answer('chatlist', 'get', full() as never);
        await vi.advanceTimersByTimeAsync(0);
        expect(jids(store)).toEqual(full().map((c) => c.jid).sort());
        // Read once it answered: no more reads.
        transport.sent = [];
        await vi.advanceTimersByTimeAsync(RESEED_RETRY_MAX_MS * 3);
        expect(transport.calls('chatlist', 'get')).toHaveLength(0);
    });

    it('is read again while the session is not connected: the list is the store, not the session', async () => {
        vi.useFakeTimers();
        const { transport, store } = await reloadedUnderLock();
        await unlock(transport);
        transport.event('conn', 'State', { acc: ANN, state: 'connecting' });
        transport.fail('chatlist', 'get', 'no reply in 30000ms -- the backend must answer every token');
        await vi.advanceTimersByTimeAsync(0);
        transport.sent = [];
        await vi.advanceTimersByTimeAsync(RESEED_RETRY_MS);
        expect(transport.calls('chatlist', 'get')).toHaveLength(1);
        transport.answer('chatlist', 'get', full() as never);
        await vi.advanceTimersByTimeAsync(0);
        expect(jids(store)).toEqual(full().map((c) => c.jid).sort());
    });

    it('is read when the session comes up where the first read failed: no list is no fresh one', async () => {
        vi.useFakeTimers();
        const { transport } = await reloadedUnderLock();
        await unlock(transport);
        transport.fail('chatlist', 'get', 'no reply in 30000ms -- the backend must answer every token');
        await vi.advanceTimersByTimeAsync(0);
        transport.sent = [];
        transport.event('conn', 'State', { acc: ANN, state: 'connected' });
        await vi.advanceTimersByTimeAsync(0);
        expect(transport.calls('chatlist', 'get')).toHaveLength(1);
    });

    it('after a chatlist <Changed> keeps its rows and is read again', async () => {
        vi.useFakeTimers();
        const { transport, store } = await reloadedUnderLock();
        await unlock(transport);
        transport.answer('chatlist', 'get', full() as never);
        await vi.advanceTimersByTimeAsync(0);
        transport.sent = [];
        transport.event('chatlist', 'Changed', { acc: ANN });
        await vi.advanceTimersByTimeAsync(0);
        transport.fail('chatlist', 'get', 'no reply in 30000ms -- the backend must answer every token');
        await vi.advanceTimersByTimeAsync(0);
        expect(jids(store)).toEqual(full().map((c) => c.jid).sort());
        transport.sent = [];
        await vi.advanceTimersByTimeAsync(RESEED_RETRY_MS);
        expect(transport.calls('chatlist', 'get')).toHaveLength(1);
    });
});

/*
 * Issue #301, a desktop's cold start: libtacky builds the accounts' clients
 * in its call tier before the messages open, and says `account <Added>` for
 * each. The page read the accounts and their chats behind the gate, the
 * read was refused ("the main tier is closed"), and the refusal was taken as
 * an empty list: the gate gone, "No conversations yet." stood until the
 * real answer. An account whose list was never read is not listed.
 */
describe('a chat list never read yet', () => {
    afterEach(() => {
        vi.useRealTimers();
        document.body.replaceChildren();
    });

    const settle = () => vi.advanceTimersByTimeAsync(0);

    /** The accounts read behind the gate, their chats refused there. */
    async function refusedBehindTheGate() {
        vi.useFakeTimers();
        const { transport, store } = await reloadedUnderLock();
        transport.event('account', 'Added', { acc: ANN });
        await settle();
        transport.answerSettings();
        await settle();
        transport.answer('audio', 'engine', 'native');
        await settle();
        transport.answer('account', 'list', [ANN]);
        await settle();
        // The call tier has its calls module: that read is answered there.
        transport.answer('calls', 'list', []);
        await settle();
        expect(store.state.accounts).toEqual([ANN]);
        transport.sent = [];
        const list = document.createElement('aim-chat-list') as AimChatList;
        list.store = store;
        const draw = () => {
            list.acc = store.state.activeAccount;
            list.chats = store.state.chats;
        };
        draw();
        store.subscribe(draw);
        document.body.appendChild(list);
        const said = async () => {
            await settle();
            await list.updateComplete;
            return list.shadowRoot!.querySelector('.scroll > .empty')?.textContent ?? '';
        };
        return { transport, store, said };
    }

    /** The gate opened: the accounts read again, their chats asked for. */
    async function open(transport: Awaited<ReturnType<typeof fakeBackend>>['transport']) {
        transport.event('storage', 'Unlocked', { tier: 'main' });
        await settle();
        transport.answer('storage', 'status', 'unlocked');
        await settle();
        transport.answerSettings();
        await settle();
        transport.answer('account', 'list', [ANN]);
        await settle();
    }

    it('refused behind the gate is not an empty list: the start screen holds, then the chats', async () => {
        const { transport, store, said } = await refusedBehindTheGate();
        const paint = firstPaint(store);
        expect(store.state.chatsListed).toEqual([]);
        await open(transport);
        await vi.advanceTimersByTimeAsync(500);
        expect(paint.held).toBe(true);
        expect(await said()).toBe('Loading…');
        transport.answer('chatlist', 'get', full() as never);
        await vi.advanceTimersByTimeAsync(200);
        expect(paint.held).toBe(false);
        expect(store.state.chatsListed).toEqual([ANN]);
        expect(await said()).toBe('');
    });

    it('an account with no chats says so once its list is read', async () => {
        const { transport, said } = await refusedBehindTheGate();
        await open(transport);
        transport.answer('chatlist', 'get', []);
        expect(await said()).toBe('No conversations yet.');
    });

    it('with no chat to show, waits for every account before it says there are none', async () => {
        const BOB = 'bob@another.im';
        const { transport, said } = await refusedBehindTheGate();
        transport.event('storage', 'Unlocked', { tier: 'main' });
        await settle();
        transport.answer('storage', 'status', 'unlocked');
        await settle();
        transport.answerSettings();
        await settle();
        transport.answer('account', 'list', [ANN, BOB]);
        await settle();
        const token = (acc: string) => transport.calls('chatlist', 'get').filter(([a]) => a.acc === acc).at(-1)![1]!;
        transport.deliver(['result', token(ANN), []]);
        expect(await said()).toBe('Loading…');
        transport.deliver(['error', token(BOB), 'database is locked']);
        expect(await said()).toBe('Could not load the list.');
        await vi.advanceTimersByTimeAsync(RESEED_RETRY_MS);
        transport.deliver(['result', token(BOB), []]);
        expect(await said()).toBe('No conversations yet.');
    });

    it('a read that fails with the store open says so, and is made again', async () => {
        const { transport, said } = await refusedBehindTheGate();
        await open(transport);
        transport.fail('chatlist', 'get', 'database is locked');
        expect(await said()).toBe('Could not load the list.');
        transport.sent = [];
        await vi.advanceTimersByTimeAsync(RESEED_RETRY_MS);
        expect(transport.calls('chatlist', 'get')).toHaveLength(1);
        expect(await said()).toBe('Could not load the list.');
        transport.answer('chatlist', 'get', []);
        expect(await said()).toBe('No conversations yet.');
    });
});
