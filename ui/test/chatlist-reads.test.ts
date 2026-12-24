// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { unreadTotal } from '../src/state/unread.js';
import { flush } from './fake-transport.js';
import { answerLists, chatRow, seededStore } from './seeded-store.js';

/*
 * How often an account's whole list (`chatlist get`, every chat's tail and
 * tally on libtacky's one thread: 143 ms for 507 chats over 200k rows,
 * libtacky's tests/client/bench_chatlist_get.tcl) is read: not again on
 * the first connect after the page read it, and never by the unread
 * count, which counts the store's own rows.
 */

const ACC = 'ann@another.im';

describe("an account's chat list", () => {
    it('is not read again on the first connect after the start read it, only when the session comes back up', async () => {
        const { transport, store } = await seededStore({ [ACC]: [chatRow({ jid: 'bob@x' })] });
        transport.event('conn', 'State', { acc: ACC, state: 'connecting' });
        transport.event('conn', 'State', { acc: ACC, state: 'connected' });
        await flush();
        expect(transport.calls('chatlist', 'get')).toEqual([]);
        expect(transport.calls('roster', 'get').length).toBeGreaterThan(0);
        expect(store.state.chats.map((c) => c.jid)).toEqual(['bob@x']);
        transport.event('conn', 'State', { acc: ACC, state: 'disconnected' });
        transport.event('conn', 'State', { acc: ACC, state: 'connected' });
        await flush();
        expect(transport.calls('chatlist', 'get')).toHaveLength(1);
    });

    it('is read again when a session that was up comes back, though a <Changed> read it while down', async () => {
        const { transport } = await seededStore({ [ACC]: [chatRow({ jid: 'bob@x' })] });
        transport.event('conn', 'State', { acc: ACC, state: 'connected' });
        transport.event('conn', 'State', { acc: ACC, state: 'disconnected' });
        transport.event('chatlist', 'Changed', { acc: ACC });
        await flush();
        expect(transport.calls('chatlist', 'get')).toHaveLength(1);
        answerLists(transport, { [ACC]: [chatRow({ jid: 'bob@x' })] });
        await flush();
        transport.sent = [];
        transport.event('conn', 'State', { acc: ACC, state: 'connected' });
        await flush();
        expect(transport.calls('chatlist', 'get')).toHaveLength(1);
    });

    it('is read on the first connect when an account added later has no list yet', async () => {
        const { transport } = await seededStore({ [ACC]: [chatRow({ jid: 'bob@x' })] });
        // Heard of by its session alone: the page has read no list of its.
        transport.event('conn', 'State', { acc: 'work@x', state: 'connected' });
        await flush();
        expect(transport.calls('chatlist', 'get').map(([a]) => a.acc)).toEqual(['work@x']);
    });

    it('is never read by the unread count, which counts the rows the store holds', async () => {
        const { transport, store } = await seededStore({ [ACC]: [chatRow({ jid: 'bob@x', unread: 3 })] });
        const total = unreadTotal(store);
        for (const [, token] of transport.calls('account', 'list')) transport.deliver(['result', token!, [ACC]]);
        await flush();
        expect(total.total).toBe(3);
        transport.event('chatlist', 'Item', { acc: ACC, item: chatRow({ jid: 'bob@x', unread: 5 }) as never });
        await flush();
        expect(total.total).toBe(5);
        transport.event('chatlist', 'Remove', { acc: ACC, jid: 'bob@x' });
        await flush();
        expect(total.total).toBe(0);
        expect(transport.calls('chatlist', 'get')).toEqual([]);
    });
});
