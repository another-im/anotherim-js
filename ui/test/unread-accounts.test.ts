import { afterEach, describe, expect, it, vi } from 'vitest';
import { TackyApi } from '../src/protocol/api.js';
import type { ChatEntry } from '../src/protocol/model.js';
import { UnreadTotal } from '../src/state/unread.js';
import type { AppState } from '../src/state/store.js';
import { fakeBackend, flush, type FakeTransport } from './fake-transport.js';
import { chatRow } from './seeded-store.js';

/*
 * One account's share of the unread total (UnreadTotal.of): what the account
 * menu shows beside an account not in front and our picture wears, on the
 * same terms as the total -- enabled accounts only, a muted chat counting
 * none -- and its subscribers told whenever a share moves, even when the
 * total does not.
 */

const ANN = 'ann@another.im';
const WORK = 'ann@work.example';
const MIRA = 'mira@example.net';
const BOSS = 'boss@work.example';

const chat = (jid: string, unread: number, over: Partial<ChatEntry> = {}) => chatRow({ jid, unread, ...over });

/** An UnreadTotal with no store: `enabled` answered, then each account's list. */
async function counted(lists: Record<string, ChatEntry[]>, enabled = Object.keys(lists)) {
    const { transport, backend } = await fakeBackend();
    const total = new UnreadTotal({ backend, api: new TackyApi(backend) });
    await flush();
    transport.answer('account', 'list', enabled);
    await flush();
    answer(transport, lists);
    await flush();
    let told = 0;
    total.subscribe(() => void told++);
    return { transport, total, told: () => told };
}

/** Answer every `chatlist get` not yet answered with its account's rows. */
function answer(transport: FakeTransport, lists: Record<string, ChatEntry[]>) {
    for (const [args, token] of transport.calls('chatlist', 'get')) {
        transport.deliver(['result', token!, (lists[String(args.acc)] ?? []) as never]);
    }
    transport.sent = transport.sent.filter((f) => !(f[0] === 'chatlist' && f[1] === 'get'));
}

function item(transport: FakeTransport, acc: string, c: ChatEntry) {
    transport.event('chatlist', 'Item', { acc, item: c as never });
}

afterEach(() => {
    vi.useRealTimers();
});

describe('UnreadTotal.of: an account\'s share', () => {
    it('is each enabled account\'s own unread, the shares summing to the total, and 0 for an account it does not know', async () => {
        const { total } = await counted({
            [ANN]: [chat(MIRA, 2), chat('reed@example.net', 1)],
            [WORK]: [chat(BOSS, 4), chat(MIRA, 0)],
        });
        expect([total.of(ANN), total.of(WORK), total.total]).toEqual([3, 4, 7]);
        expect(total.of('nobody@example.org')).toBe(0);
    });

    it('leaves a muted chat out of its account\'s share, a mention-heavy one too', async () => {
        const { total } = await counted({
            [ANN]: [chat(MIRA, 2)],
            [WORK]: [chat(BOSS, 4, { muted: 1, muted_until: 'never', unread_mentions: 4 }), chat('hr@work.example', 1)],
        });
        expect(total.of(WORK)).toBe(1);
        expect(total.total).toBe(3);
    });

    it('shown: the account\'s unread as its rows show them, a muted chat and a room on mentions only too, a closed one not; the total stays the loud ones', async () => {
        const { total } = await counted({
            [ANN]: [chat(MIRA, 2)],
            [WORK]: [
                chat(BOSS, 4, { muted: 1, muted_until: 'never', unread_mentions: 4 }),
                chat('room@conference.work.example', 166, { groupchat: true, muted: 1, muted_until: 'never', notify: 'mentions' } as Partial<ChatEntry>),
                chat('hr@work.example', 1),
                chat('gone@work.example', 9, { closed: true } as Partial<ChatEntry>),
            ],
        });
        expect([total.shown(ANN), total.shown(WORK)]).toEqual([2, 171]);
        expect([total.of(WORK), total.total]).toEqual([1, 3]);
        expect(total.shown('nobody@example.org')).toBe(0);
    });

    it('is 0 for an account whose only unread chat is muted', async () => {
        const { total } = await counted({ [ANN]: [chat(MIRA, 1)], [WORK]: [chat(BOSS, 9, { muted: 1, muted_until: 'never' })] });
        expect(total.of(WORK)).toBe(0);
        expect(total.of(ANN)).toBe(1);
    });

    it('leaves a closed chat out, its count back once a new message reopens it (#212)', async () => {
        // Telegram groups closed unread, their gateway unlinked: no row in the
        // list, none found by search, so a count could never be read away.
        const group = 'chat123@telegram.example';
        const { transport, total, told } = await counted({
            [ANN]: [chat(MIRA, 1)],
            [WORK]: [chat(group, 340, { closed: true }), chat('other@telegram.example', 120, { closed: 1 as unknown as boolean }), chat(BOSS, 2)],
        });
        expect([total.of(WORK), total.total]).toEqual([2, 3]);
        item(transport, WORK, chat(group, 341, { closed: false }));
        await Promise.resolve();
        expect([total.of(WORK), total.total]).toEqual([343, 344]);
        expect(told()).toBe(1);
        // Closed again: out again.
        item(transport, WORK, chat(group, 341, { closed: true }));
        await Promise.resolve();
        expect([total.of(WORK), total.total]).toEqual([2, 3]);
    });

    it('tells its subscribers when a count moves between accounts and the total stays the same', async () => {
        // The store's rows, every account's, arrive together: Ann's chat read
        // here and a message on the other account in the same update.
        const { transport, backend } = await fakeBackend();
        let push: ((s: AppState) => void) | undefined;
        const state = (chats: ChatEntry[]) => ({ accounts: [ANN, WORK], activeAccount: ANN, chats }) as unknown as AppState;
        const first = state([chat(MIRA, 2), chat(BOSS, 0, { acc: WORK })]);
        const total = new UnreadTotal({ backend, api: new TackyApi(backend), state: first, subscribe: (fn) => ((push = fn), () => undefined) });
        await flush();
        transport.answer('account', 'list', [ANN, WORK]);
        await flush();
        answer(transport, { [ANN]: [chat(MIRA, 2)], [WORK]: [chat(BOSS, 0)] });
        await flush();
        expect([total.of(ANN), total.of(WORK), total.total]).toEqual([2, 0, 2]);
        let told = 0;
        total.subscribe(() => void told++);
        push!({ ...first, chats: [chat(MIRA, 0), chat(BOSS, 2, { acc: WORK })] } as AppState);
        expect([total.of(ANN), total.of(WORK), total.total]).toEqual([0, 2, 2]);
        expect(told).toBe(1);
        // The same counts again, in a new list, tell nobody.
        push!({ ...first, chats: [chat(MIRA, 0), chat(BOSS, 2, { acc: WORK })] } as AppState);
        expect(told).toBe(1);
    });

    it('tells its subscribers of every share that moves on an <Item>', async () => {
        const { transport, total, told } = await counted({ [ANN]: [chat(MIRA, 2)], [WORK]: [chat(BOSS, 0)] });
        item(transport, ANN, chat(MIRA, 0));
        await Promise.resolve();
        item(transport, WORK, chat(BOSS, 2));
        await Promise.resolve();
        expect(told()).toBe(2);
        expect([total.of(ANN), total.of(WORK)]).toEqual([0, 2]);
        item(transport, WORK, chat(BOSS, 2));
        await Promise.resolve();
        expect(told()).toBe(2);
    });

    it('tells nobody when a row changes and no share does', async () => {
        const { transport, told } = await counted({ [ANN]: [chat(MIRA, 2)], [WORK]: [] });
        item(transport, ANN, chat(MIRA, 2, { name: 'Mira R.' }));
        item(transport, ANN, chat('reed@example.net', 0));
        await Promise.resolve();
        expect(told()).toBe(0);
    });

    it("drops a disabled account's share, and reads it again once it is enabled", async () => {
        const { transport, total } = await counted({ [ANN]: [chat(MIRA, 1)], [WORK]: [chat(BOSS, 3)] });
        transport.event('account', 'Disabled', { acc: WORK });
        expect([total.of(WORK), total.total]).toEqual([0, 1]);
        transport.event('account', 'Enabled', { acc: WORK });
        await flush();
        expect(transport.calls('chatlist', 'get').map(([a]) => a.acc)).toEqual([WORK]);
        answer(transport, { [WORK]: [chat(BOSS, 5)] });
        await flush();
        expect([total.of(WORK), total.total]).toEqual([5, 6]);
    });

    it("forgets a removed account's share, and its rows with it", async () => {
        const { transport, total } = await counted({ [ANN]: [chat(MIRA, 1)], [WORK]: [chat(BOSS, 3)] });
        transport.event('account', 'Removed', { acc: WORK });
        expect([total.of(WORK), total.total]).toEqual([0, 1]);
        // An item arriving late for the removed account does not bring it back.
        item(transport, WORK, chat(BOSS, 4));
        expect(total.of(WORK)).toBe(0);
    });

    it("follows a chat removed from one account's list, leaving the same JID on the other", async () => {
        const { transport, total } = await counted({ [ANN]: [chat(MIRA, 1)], [WORK]: [chat(MIRA, 2)] });
        transport.event('chatlist', 'Remove', { acc: WORK, jid: MIRA });
        await Promise.resolve();
        expect([total.of(ANN), total.of(WORK)]).toEqual([1, 0]);
    });

    it("puts a timed mute's count back into its account's share when the mute runs out", async () => {
        vi.useFakeTimers({ shouldAdvanceTime: true });
        const until = new Date(Date.now() + 60_000).toISOString();
        const { total, told } = await counted({ [ANN]: [], [WORK]: [chat(BOSS, 3, { muted: 1, muted_until: until })] });
        expect(total.of(WORK)).toBe(0);
        await vi.advanceTimersByTimeAsync(61_000);
        expect(total.of(WORK)).toBe(3);
        expect(told()).toBe(1);
    });

    it("counts an account the moment it is enabled when the rows are the store's, and none once disabled", async () => {
        const { transport, backend } = await fakeBackend();
        const state = { accounts: [ANN, WORK], activeAccount: ANN, chats: [chat(MIRA, 1), chat(BOSS, 3, { acc: WORK })] } as unknown as AppState;
        const total = new UnreadTotal({ backend, api: new TackyApi(backend), state, subscribe: () => () => undefined });
        await flush();
        // Work starts disabled; the store's rows hold its list all the same.
        transport.answer('account', 'list', [ANN]);
        await flush();
        expect([total.of(WORK), total.total]).toEqual([0, 1]);
        // Enabled with no change of the store's list (offline, say): counted at once.
        transport.event('account', 'Enabled', { acc: WORK });
        expect([total.of(WORK), total.total]).toEqual([3, 4]);
        transport.event('account', 'Disabled', { acc: WORK });
        expect([total.of(WORK), total.total]).toEqual([0, 1]);
        transport.event('account', 'Enabled', { acc: WORK });
        expect(total.total).toBe(4);
        // Nothing of its own is read: the rows are the store's.
        expect(transport.calls('chatlist', 'get')).toEqual([]);
    });

    it("re-reads only the account whose list changed, and counts the new list", async () => {
        const { transport, total } = await counted({ [ANN]: [chat(MIRA, 1)], [WORK]: [chat(BOSS, 3)] });
        transport.event('chatlist', 'Changed', { acc: WORK });
        await flush();
        expect(transport.calls('chatlist', 'get').map(([a]) => a.acc)).toEqual([WORK]);
        answer(transport, { [WORK]: [chat(BOSS, 1), chat('hr@work.example', 1)] });
        await flush();
        expect([total.of(ANN), total.of(WORK)]).toEqual([1, 2]);
        // A list that cannot be read leaves the share as it was.
        transport.event('chatlist', 'Changed', { acc: WORK });
        await flush();
        transport.fail('chatlist', 'get', 'not connected');
        await flush();
        expect(total.of(WORK)).toBe(2);
    });
});
