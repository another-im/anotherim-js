// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { sameChat, type ChatEntry } from '../src/protocol/model.js';
import { BATCH_MS, frameTimer, setBatchSchedule } from '../src/state/batch.js';
import type { Store } from '../src/state/store.js';
import { UnreadTotal } from '../src/state/unread.js';
import { fakeBackend, flush } from './fake-transport.js';
import { answerLists, chatRow, seededStore } from './seeded-store.js';

/*
 * `chatlist <Item>`s land once per burst (state/batch.ts): a presence flood
 * is one event per contact that changed, and the store used to filter,
 * re-sort and publish its whole list -- every listener round with it -- for
 * each one (the user, 2026-10-07).
 */

const ANN = 'ann@another.im';
const WORK = 'ann@work.example';

/** The list as it was worked out before: one filter, push and sort per event. */
function perEvent(start: ChatEntry[], events: Array<['Item', string, ChatEntry] | ['Remove', string, string]>): string[] {
    let chats = [...start];
    for (const [kind, acc, x] of events) {
        if (kind === 'Item') {
            chats = chats.filter((c) => !sameChat(c, acc, x.jid));
            chats.push({ ...x, acc });
        } else {
            chats = chats.filter((c) => !sameChat(c, acc, x));
        }
        chats.sort((a, b) => b.last_activity - a.last_activity);
    }
    return chats.map((c) => `${c.acc} ${c.jid}`);
}

const keys = (store: Store) => store.state.chats.map((c) => `${c.acc} ${c.jid}`);

describe('chatlist events, once per burst', () => {
    afterEach(() => {
        vi.useRealTimers();
    });

    it('takes a burst of <Item>s for distinct chats in one patch and one sort', async () => {
        const { transport, store } = await seededStore({ [ANN]: [chatRow({ jid: 'old@x', last_activity: 500 })] });
        let told = 0;
        store.subscribe(() => void told++);
        const n = 300;
        for (let i = 0; i < n; i++) {
            transport.event('chatlist', 'Item', { acc: ANN, item: chatRow({ jid: `c${i}@x`, last_activity: (i * 7919) % 1000 }) as never });
        }
        // Nothing yet: the burst is still gathering.
        expect(told).toBe(0);
        expect(store.state.chats).toHaveLength(1);
        await Promise.resolve();
        expect(told).toBe(1);
        expect(store.state.chats).toHaveLength(n + 1);
        const stamps = store.state.chats.map((c) => c.last_activity);
        expect(stamps).toEqual([...stamps].sort((a, b) => b - a));
        expect(store.state.chats.every((c) => c.acc === ANN)).toBe(true);
    });

    it('ends in the list the per-event updates made, ties and replaced rows included', async () => {
        const start = [chatRow({ jid: 'a@x', last_activity: 5 }), chatRow({ jid: 'b@x', last_activity: 5 }), chatRow({ jid: 'c@x', last_activity: 3 })];
        const { transport, store } = await seededStore({ [ANN]: start, [WORK]: [chatRow({ jid: 'a@x', last_activity: 4 })] });
        const before = store.state.chats.map((c) => ({ ...c }));
        const events: Array<['Item', string, ChatEntry] | ['Remove', string, string]> = [
            ['Item', ANN, chatRow({ jid: 'c@x', last_activity: 5 })],
            ['Item', WORK, chatRow({ jid: 'a@x', last_activity: 9 })],
            ['Item', ANN, chatRow({ jid: 'd@x', last_activity: 5 })],
            ['Remove', ANN, 'b@x'],
            ['Item', ANN, chatRow({ jid: 'a@x', last_activity: 5, unread: 1 })],
            ['Item', WORK, chatRow({ jid: 'a@x', last_activity: 1 })],
        ];
        for (const [kind, acc, x] of events) {
            if (kind === 'Item') transport.event('chatlist', 'Item', { acc, item: x as never });
            else transport.event('chatlist', 'Remove', { acc, jid: x });
        }
        await Promise.resolve();
        expect(keys(store)).toEqual(perEvent(before, events));
        expect(store.state.chats.find((c) => sameChat(c, ANN, 'a@x'))!.unread).toBe(1);
    });

    it('lands no row for an <Item> and a <Remove> of the same chat in one burst', async () => {
        const { transport, store } = await seededStore({ [ANN]: [chatRow({ jid: 'mira@x', last_activity: 2 })] });
        let told = 0;
        store.subscribe(() => void told++);
        transport.event('chatlist', 'Item', { acc: ANN, item: chatRow({ jid: 'new@x', last_activity: 9 }) as never });
        transport.event('chatlist', 'Remove', { acc: ANN, jid: 'new@x' });
        // A row already held goes in the same burst, after its own update.
        transport.event('chatlist', 'Item', { acc: ANN, item: chatRow({ jid: 'mira@x', last_activity: 8 }) as never });
        transport.event('chatlist', 'Remove', { acc: ANN, jid: 'mira@x' });
        await Promise.resolve();
        expect(store.state.chats).toEqual([]);
        expect(told).toBe(1);
        // And a <Remove> then an <Item>: the row is back.
        transport.event('chatlist', 'Remove', { acc: ANN, jid: 'back@x' });
        transport.event('chatlist', 'Item', { acc: ANN, item: chatRow({ jid: 'back@x', last_activity: 1 }) as never });
        await Promise.resolve();
        expect(keys(store)).toEqual([`${ANN} back@x`]);
        // A row that came and went in one burst changes nothing and tells nobody.
        told = 0;
        transport.event('chatlist', 'Item', { acc: ANN, item: chatRow({ jid: 'blip@x' }) as never });
        transport.event('chatlist', 'Remove', { acc: ANN, jid: 'blip@x' });
        await Promise.resolve();
        expect(told).toBe(0);
        expect(keys(store)).toEqual([`${ANN} back@x`]);
    });

    it('lets no row gathered before a <Changed> land after the list it re-reads', async () => {
        const { transport, store } = await seededStore({
            [ANN]: [chatRow({ jid: 'mira@x', last_activity: 2 })],
            [WORK]: [chatRow({ jid: 'boss@x', last_activity: 1 })],
        });
        transport.event('chatlist', 'Item', { acc: ANN, item: chatRow({ jid: 'stale@x', last_activity: 99 }) as never });
        transport.event('chatlist', 'Item', { acc: WORK, item: chatRow({ jid: 'boss@x', last_activity: 7 }) as never });
        transport.event('chatlist', 'Changed', { acc: ANN });
        // An <Item> between the <Changed> and the answer is in that answer.
        transport.event('chatlist', 'Item', { acc: ANN, item: chatRow({ jid: 'late@x', last_activity: 50 }) as never });
        expect(transport.calls('chatlist', 'get').map(([a]) => a.acc)).toEqual([ANN]);
        answerLists(transport, { [ANN]: [chatRow({ jid: 'mira@x', last_activity: 3 }), chatRow({ jid: 'late@x', last_activity: 50 })] });
        await flush();
        expect(keys(store)).toEqual([`${ANN} late@x`, `${WORK} boss@x`, `${ANN} mira@x`]);
    });

    it('drops a gathered row of an account removed before the burst lands', async () => {
        const runs: Array<() => void> = [];
        const was = setBatchSchedule((run) => void runs.push(run));
        try {
            const { transport, store } = await seededStore({ [ANN]: [], [WORK]: [] });
            transport.event('chatlist', 'Item', { acc: WORK, item: chatRow({ jid: 'boss@x' }) as never });
            transport.event('chatlist', 'Item', { acc: ANN, item: chatRow({ jid: 'mira@x' }) as never });
            transport.event('account', 'Removed', { acc: WORK });
            await flush();
            for (const [, token] of transport.calls('setting', 'get')) transport.deliver(['result', token!, '']);
            await flush();
            transport.answer('account', 'list', [ANN]);
            await flush();
            expect(store.state.accounts).toEqual([ANN]);
            for (const run of runs.splice(0)) run();
            expect(keys(store)).toEqual([`${ANN} mira@x`]);
        } finally {
            setBatchSchedule(was);
        }
    });

    it('gathers a burst across tasks for one frame with the production schedule', async () => {
        const was = setBatchSchedule(frameTimer);
        try {
            const { transport, store } = await seededStore({ [ANN]: [] });
            vi.useFakeTimers();
            let told = 0;
            store.subscribe(() => void told++);
            // Each frame its own task, as the worker and the shell deliver them.
            for (let i = 0; i < 5; i++) {
                transport.event('chatlist', 'Item', { acc: ANN, item: chatRow({ jid: `c${i}@x`, last_activity: i }) as never });
                await vi.advanceTimersByTimeAsync(1);
            }
            expect(told).toBe(0);
            await vi.advanceTimersByTimeAsync(BATCH_MS);
            expect(told).toBe(1);
            expect(store.state.chats.map((c) => c.jid)).toEqual(['c4@x', 'c3@x', 'c2@x', 'c1@x', 'c0@x']);
        } finally {
            setBatchSchedule(was);
        }
    });
});

describe('the unread total, once per burst', () => {
    it('recounts and tells its subscribers once for a burst of <Item>s', async () => {
        const { transport, backend } = await fakeBackend();
        const total = new UnreadTotal({
            backend,
            api: { chatList: async () => [], accountListEnabled: async () => [ANN] },
        });
        await flush();
        let told = 0;
        total.subscribe(() => void told++);
        for (let i = 0; i < 100; i++) {
            transport.event('chatlist', 'Item', { acc: ANN, item: chatRow({ jid: `c${i}@x`, unread: 1 }) as never });
        }
        transport.event('chatlist', 'Remove', { acc: ANN, jid: 'c0@x' });
        expect(told).toBe(0);
        await Promise.resolve();
        expect(told).toBe(1);
        expect(total.total).toBe(99);
    });
});
