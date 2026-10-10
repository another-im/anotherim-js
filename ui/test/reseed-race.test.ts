// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { flush } from './fake-transport.js';
import { chatRow, seededStore } from './seeded-store.js';

/*
 * The re-read on `connected` (`#reseed`) against the chat being read: a room
 * with 60 unread was marked read only on the second open (the user, Android),
 * because every open re-fired `conn <State> connected`, the store re-read the
 * list, and the list's answer was applied only once the roster and calls had
 * answered too -- over the `chatlist <Item>` with unread 0 that came between.
 */

const ANN = 'ann@another.im';
const ROOM = 'room@muc.another.im';

const unread = (store: { state: { chats: Array<{ jid: string; unread: number }> } }) =>
    store.state.chats.find((c) => c.jid === ROOM)?.unread;

describe('the re-read on connected', () => {
    it('lets a chatlist <Item> after the list answer win over it, though the calls answer later', async () => {
        const { transport, store } = await seededStore({ [ANN]: [chatRow({ jid: ROOM, groupchat: true, unread: 60 })] });
        transport.event('conn', 'State', { acc: ANN, state: 'connected' });
        await flush();
        transport.answer('chatlist', 'get', [chatRow({ jid: ROOM, groupchat: true, unread: 60 })] as never);
        await flush();
        // The room is read: libtacky says so after the list answer, before the calls'.
        transport.event('chatlist', 'Item', { acc: ANN, item: chatRow({ jid: ROOM, groupchat: true, unread: 0 }) as never });
        transport.answer('roster', 'get', []);
        await flush();
        transport.answer('calls', 'list', []);
        await flush();
        expect(unread(store)).toBe(0);
    });

    it('re-reads only when the session comes up, not on a connected fired again', async () => {
        const { transport, store } = await seededStore({ [ANN]: [chatRow({ jid: ROOM })] });
        let hooks = 0;
        store.onConnected(() => void hooks++);
        transport.event('conn', 'State', { acc: ANN, state: 'connected' });
        await flush();
        expect(transport.calls('chatlist', 'get')).toHaveLength(1);
        expect(hooks).toBe(1);
        transport.answer('chatlist', 'get', [chatRow({ jid: ROOM })] as never);
        transport.answer('roster', 'get', []);
        await flush();
        transport.answer('calls', 'list', []);
        await flush();
        transport.sent = [];

        // `conn pull State`, as every chat opened sends: the same state again.
        transport.event('conn', 'State', { acc: ANN, state: 'connected' });
        await flush();
        expect(store.state.connState[ANN]).toBe('connected');
        expect(transport.calls('chatlist', 'get')).toHaveLength(0);
        expect(transport.calls('roster', 'get')).toHaveLength(0);
        expect(hooks).toBe(1);

        // A real reconnect is re-read.
        transport.event('conn', 'State', { acc: ANN, state: 'connecting' });
        transport.event('conn', 'State', { acc: ANN, state: 'connected' });
        await flush();
        expect(transport.calls('chatlist', 'get')).toHaveLength(1);
        expect(hooks).toBe(2);
    });
});
