// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import type { Message } from '../src/protocol/model.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { pins } from '../src/state/pins.js';
import { Store } from '../src/state/store.js';
import '../src/views/pinned-bar.js';
import type { AimPinnedBar } from '../src/views/pinned-bar.js';
import { fakeBackend, flush } from './fake-transport.js';

/*
 * The pinned bar stale (the user, 2026-10-23: "'Pinned message: A message
 * futher up' sometimes shows until you unpin using the 'X'"). tacky resolves
 * a pin's id to a stamp each time its list is read and tells
 * <PinnedMessages> only when the ids change, so the list kept here must be
 * read again when what the ids name moves: the history cleared, a row
 * restamped, the pinned message arriving, the chat opened again.
 */

const ACC = 'ann@another.im';
const BOB = 'bob@another.im';
const EVE = 'eve@another.im';

async function setup() {
    const { transport, backend } = await fakeBackend();
    const store = new Store(backend);
    const p = pins(store);
    const reads = () => transport.calls('chats', 'pinned_messages').filter(([a]) => a.jid === BOB).length;
    expect(p.list(ACC, BOB)).toEqual([]);
    transport.answer('chats', 'pinned_messages', [{ id: 'm1', at: 1, timestamp: 100 }]);
    await flush();
    expect(p.list(ACC, BOB).map((x) => x.timestamp)).toEqual([100]);
    return { transport, store, p, reads };
}

describe('the pins kept here', () => {
    it('are read again when the chat history is cleared, the old list held until the answer', async () => {
        const { transport, p, reads } = await setup();
        expect(reads()).toBe(1);
        transport.event('message', 'Cleared', { acc: ACC, jid: BOB });
        expect(reads()).toBe(2);
        expect(p.list(ACC, BOB).map((x) => x.timestamp)).toEqual([100]);
        // The pin stays in tacky, naming a row that is gone: stamp 0, not shown.
        transport.answer('chats', 'pinned_messages', [{ id: 'm1', at: 1, timestamp: 0 }]);
        await flush();
        expect(p.list(ACC, BOB).map((x) => x.timestamp)).toEqual([0]);
        // Every chat of the account cleared at once (jid "").
        transport.event('message', 'Cleared', { acc: ACC, jid: '' });
        expect(reads()).toBe(3);
        // Another account's clearing is not this one's.
        transport.answer('chats', 'pinned_messages', [{ id: 'm1', at: 1, timestamp: 0 }]);
        await flush();
        transport.event('message', 'Cleared', { acc: 'other@x', jid: '' });
        expect(reads()).toBe(3);
    });

    it('follow a pinned row whose stamp moved, and pass over events that move nothing pinned', async () => {
        const { transport, p, reads } = await setup();
        // Confirmed where it was, another row moved, another chat: nothing to read.
        transport.event('message', 'Confirmed', { acc: ACC, jid: BOB, timestamp: 100, newtimestamp: 100 });
        transport.event('message', 'Confirmed', { acc: ACC, jid: BOB, timestamp: 50, newtimestamp: 60 });
        transport.event('message', 'Removed', { acc: ACC, jid: EVE, timestamp: 100 });
        transport.event('message', 'New', { acc: ACC, jid: BOB, message: { timestamp: 200 } });
        expect(reads()).toBe(1);
        // The pinned send confirmed at the server's stamp.
        transport.event('message', 'Confirmed', { acc: ACC, jid: BOB, timestamp: 100, newtimestamp: 150 });
        expect(reads()).toBe(2);
        // A second event while that read is out asks for one more read after it, not two.
        transport.event('message', 'Removed', { acc: ACC, jid: BOB, timestamp: 100 });
        transport.event('message', 'Removed', { acc: ACC, jid: BOB, timestamp: 100 });
        expect(reads()).toBe(2);
        transport.answer('chats', 'pinned_messages', [{ id: 'm1', at: 1, timestamp: 150 }]);
        await flush();
        expect(reads()).toBe(3);
        transport.answer('chats', 'pinned_messages', [{ id: 'm1', at: 1, timestamp: 150 }]);
        await flush();
        expect(p.list(ACC, BOB).map((x) => x.timestamp)).toEqual([150]);
        expect(reads()).toBe(3);
    });

    it('resolve a pin from another device once its own message arrives, and no other message reads again', async () => {
        const { transport, p, reads } = await setup();
        transport.event('chats', 'PinnedMessages', { acc: ACC, jid: BOB, pins: [{ id: 'far', at: 2, timestamp: 0 }] });
        // A flood of other messages (a catch-up): not one read.
        for (let i = 0; i < 20; i++) transport.event('message', 'New', { acc: ACC, jid: BOB, message: { timestamp: 300 + i, server_id: `s${i}`, own_id: `o${i}` } });
        transport.event('message', 'New', { acc: ACC, jid: BOB, message: { timestamp: 400 } });
        expect(reads()).toBe(1);
        // Its own, by any of its ids, and named by `chat` as some events do.
        transport.event('message', 'New', { acc: ACC, chat: BOB, message: { timestamp: 500, server_id: 'x', origin_id: 'far' } });
        expect(reads()).toBe(2);
        transport.answer('chats', 'pinned_messages', [{ id: 'far', at: 2, timestamp: 500 }]);
        await flush();
        expect(p.list(ACC, BOB).map((x) => x.timestamp)).toEqual([500]);
        // Resolved now: its id arriving again reads nothing.
        transport.event('message', 'New', { acc: ACC, jid: BOB, message: { timestamp: 501, server_id: 'far' } });
        expect(reads()).toBe(2);
    });

    it('tell nobody when a read again finds the list it holds', async () => {
        const { transport, p, reads } = await setup();
        let told = 0;
        p.subscribe(() => told++);
        transport.event('message', 'Cleared', { acc: ACC, jid: BOB });
        expect(reads()).toBe(2);
        transport.answer('chats', 'pinned_messages', [{ id: 'm1', at: 1, timestamp: 100 }]);
        await flush();
        expect(told).toBe(0);
        transport.event('message', 'Cleared', { acc: ACC, jid: BOB });
        transport.answer('chats', 'pinned_messages', [{ id: 'm1', at: 1, timestamp: 0 }]);
        await flush();
        expect(told).toBe(1);
    });
});

describe('the pinned bar', () => {
    it('goes once the history it pointed into is cleared, with no cross needed', async () => {
        const { transport, store } = await setup();
        const bar = document.createElement('aim-pinned-bar') as AimPinnedBar;
        bar.store = store;
        bar.acc = ACC;
        bar.jid = BOB;
        bar.messages = [] as Message[];
        document.body.append(bar);
        await bar.updateComplete;
        expect(bar.shadowRoot!.querySelector('.text')?.textContent).toBe('A message further up');
        transport.event('message', 'Cleared', { acc: ACC, jid: BOB });
        transport.answer('chats', 'pinned_messages', [{ id: 'm1', at: 1, timestamp: 0 }]);
        await flush();
        await bar.updateComplete;
        expect(bar.shadowRoot!.querySelector('.bar')).toBeNull();
        bar.remove();
    });

    it('counts only the pins it can show, and words a deleted pinned message as its row does', async () => {
        const { transport, store } = await setup();
        transport.event('chats', 'PinnedMessages', {
            acc: ACC,
            jid: BOB,
            pins: [
                { id: 'm1', at: 1, timestamp: 100 },
                { id: 'gone', at: 2, timestamp: 0 },
            ],
        });
        const bar = document.createElement('aim-pinned-bar') as AimPinnedBar;
        bar.store = store;
        bar.acc = ACC;
        bar.jid = BOB;
        bar.messages = [
            { timestamp: 100, is_outgoing: false, edited: false, edited_ts: 0, retracted: true, reply_to_ts: 0, reactions: {} } as Message,
        ];
        document.body.append(bar);
        await bar.updateComplete;
        expect(bar.shadowRoot!.querySelector('.label')?.textContent).toBe('Pinned message');
        expect(bar.shadowRoot!.querySelector('.text')?.textContent).toBe('This message was deleted');
        bar.remove();
    });

    it('reads the chat its pins again when it is opened again', async () => {
        const backend = new Backend(new MockTransport({ autoScript: false }), { timeoutMs: 2000 });
        await backend.start();
        const store = new Store(backend);
        await store.begin();
        const acc = store.state.activeAccount;
        const [a, b] = store.state.chats.filter((c) => !c.groupchat).map((c) => c.jid);
        await store.openChat(a!);
        const read = vi.spyOn(store.api, 'chatPinnedMessages');
        pins(store).list(acc, a!);
        await flush();
        expect(read).toHaveBeenCalledTimes(1);
        await store.openChat(b!);
        await store.openChat(a!);
        await flush();
        expect(read).toHaveBeenCalledTimes(2);
        expect(read).toHaveBeenLastCalledWith(acc, a);
        await backend.stop();
    });
});
