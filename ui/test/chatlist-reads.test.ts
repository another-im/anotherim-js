// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { unreadTotal } from '../src/state/unread.js';
import { flush } from './fake-transport.js';
import { chatRow, seededStore } from './seeded-store.js';

/*
 * How often an account's whole list (`chatlist get`, every chat's tail and
 * tally on libtacky's one thread: 143 ms for 507 chats over 200k rows,
 * libtacky's tests/client/bench_chatlist_get.tcl) is read: never by the
 * unread count, which counts the store's own rows.
 */

const ACC = 'ann@another.im';

describe("an account's chat list", () => {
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
