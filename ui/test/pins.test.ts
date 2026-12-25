// @vitest-environment happy-dom
import { syncStore } from '../src/state/sync.js';
import { describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import type { JsonValue } from '../src/protocol/frames.js';
import type { Message } from '../src/protocol/model.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { pins } from '../src/state/pins.js';
import { Store } from '../src/state/store.js';
import '../src/views/pinned-bar.js';
import type { AimPinnedBar } from '../src/views/pinned-bar.js';
import { fakeBackend, flush } from './fake-transport.js';
import { ownPinsRig } from './own-pins-rig.js';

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
    const rig = ownPinsRig(transport);
    const reads = () => rig.reads(ACC);
    rig.answer(ACC, BOB, [{ id: 'm1', at: 1, timestamp: 100 }]);
    expect(p.list(ACC, BOB)).toEqual([]);
    await flush();
    await flush();
    expect(p.list(ACC, BOB).map((x) => x.timestamp)).toEqual([100]);
    return { transport, store, p, reads, rig };
}

describe('the pins kept here', () => {
    it('are read again when the chat history is cleared, the old list held until the answer', async () => {
        const { transport, p, reads, rig } = await setup();
        expect(reads()).toBe(1);
        transport.event('message', 'Cleared', { acc: ACC, jid: BOB });
        expect(reads()).toBe(2);
        expect(p.list(ACC, BOB).map((x) => x.timestamp)).toEqual([100]);
        // The pin stays in tacky, naming a row that is gone: stamp 0, not shown.
        rig.answer(ACC, BOB, [{ id: 'm1', at: 1, timestamp: 0 }]);
        await flush();
        expect(p.list(ACC, BOB).map((x) => x.timestamp)).toEqual([0]);
        // Every chat of the account cleared at once (jid "").
        transport.event('message', 'Cleared', { acc: ACC, jid: '' });
        expect(reads()).toBe(3);
        // Another account's clearing is not this one's.
        rig.answer(ACC, BOB, [{ id: 'm1', at: 1, timestamp: 0 }]);
        await flush();
        transport.event('message', 'Cleared', { acc: 'other@x', jid: '' });
        expect(reads()).toBe(3);
    });

    it('follow a pinned row whose stamp moved, and pass over events that move nothing pinned', async () => {
        const { transport, p, reads, rig } = await setup();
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
        rig.answer(ACC, BOB, [{ id: 'm1', at: 1, timestamp: 150 }]);
        await flush();
        expect(reads()).toBe(3);
        rig.answer(ACC, BOB, [{ id: 'm1', at: 1, timestamp: 150 }]);
        await flush();
        expect(p.list(ACC, BOB).map((x) => x.timestamp)).toEqual([150]);
        expect(reads()).toBe(3);
    });

    it('resolve a pin from another device once its own message arrives, and no other message reads again', async () => {
        const { transport, p, reads, rig } = await setup();
        // Another device's pin: the stored list read (once), its message not here.
        rig.remote(ACC, BOB, [{ id: 'far', at: 2, timestamp: 0 }]);
        await flush();
        expect(reads()).toBe(2);
        // A flood of other messages (a catch-up): not one read.
        for (let i = 0; i < 20; i++) transport.event('message', 'New', { acc: ACC, jid: BOB, message: { timestamp: 300 + i, server_id: `s${i}`, own_id: `o${i}` } });
        transport.event('message', 'New', { acc: ACC, jid: BOB, message: { timestamp: 400 } });
        expect(reads()).toBe(2);
        // Its own, by any of its ids, and named by `chat` as some events do.
        transport.event('message', 'New', { acc: ACC, chat: BOB, message: { timestamp: 500, server_id: 'x', origin_id: 'far' } });
        expect(reads()).toBe(3);
        rig.answer(ACC, BOB, [{ id: 'far', at: 2, timestamp: 500 }]);
        await flush();
        expect(p.list(ACC, BOB).map((x) => x.timestamp)).toEqual([500]);
        // Resolved now: its id arriving again reads nothing.
        transport.event('message', 'New', { acc: ACC, jid: BOB, message: { timestamp: 501, server_id: 'far' } });
        expect(reads()).toBe(3);
    });

    it('a pin made before the account’s store was read is added to the pins there, never in their place', async () => {
        const { transport, backend } = await fakeBackend();
        const store = new Store(backend);
        const p = pins(store);
        const rig = ownPinsRig(transport);
        rig.answer(ACC, BOB, [{ id: 'm1', at: 1, timestamp: 100 }]);
        await p.pin(ACC, BOB, { id: 'm2', own_id: 'm2', server_id: 'm2', timestamp: 200 } as never);
        // Its own entry, the list of before untouched until the store is in step.
        expect(transport.calls('sync', 'set').map(([a]) => a.key)).toEqual([`msgpin/${BOB}/m2`]);
        expect(rig.stored(ACC, BOB).map((x) => x.id)).toEqual(['m1']);
        p.list(ACC, BOB);
        await flush();
        await flush();
        expect(p.list(ACC, BOB).map((x) => x.id)).toEqual(['m1', 'm2']);
    });

    it('tell nobody when a read again finds the list it holds', async () => {
        const { transport, p, reads, rig } = await setup();
        let told = 0;
        p.subscribe(() => told++);
        transport.event('message', 'Cleared', { acc: ACC, jid: BOB });
        expect(reads()).toBe(2);
        rig.answer(ACC, BOB, [{ id: 'm1', at: 1, timestamp: 100 }]);
        await flush();
        expect(told).toBe(0);
        transport.event('message', 'Cleared', { acc: ACC, jid: BOB });
        rig.answer(ACC, BOB, [{ id: 'm1', at: 1, timestamp: 0 }]);
        await flush();
        expect(told).toBe(1);
    });
});

describe('the pinned bar', () => {
    it('goes once the history it pointed into is cleared, with no cross needed', async () => {
        const { transport, store, rig } = await setup();
        const bar = document.createElement('aim-pinned-bar') as AimPinnedBar;
        bar.store = store;
        bar.acc = ACC;
        bar.jid = BOB;
        bar.messages = [] as Message[];
        document.body.append(bar);
        await bar.updateComplete;
        // Not loaded, and the store has no row there: placeholder words.
        transport.answer('message', 'goto', { messages: [], anchor: '', bounded_before: false, bounded_after: false });
        await flush();
        await bar.updateComplete;
        expect(bar.shadowRoot!.querySelector('.text')?.textContent).toBe('A message further up');
        transport.event('message', 'Cleared', { acc: ACC, jid: BOB });
        rig.answer(ACC, BOB, [{ id: 'm1', at: 1, timestamp: 0 }]);
        await flush();
        await bar.updateComplete;
        expect(bar.shadowRoot!.querySelector('.bar')).toBeNull();
        bar.remove();
    });

    it('counts only the pins it can show, and words a deleted pinned message as its row does', async () => {
        const { store, rig } = await setup();
        rig.remote(ACC, BOB, [
            { id: 'm1', at: 1, timestamp: 100 },
            { id: 'gone', at: 2, timestamp: 0 },
        ]);
        await flush();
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
        expect(bar.shadowRoot!.querySelector('.text')?.textContent).toBe('Message retracted');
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
        // Each read takes the chat's stored pins (sync `pins/<chat>`) afresh.
        const json = vi.spyOn(syncStore(store), 'json');
        const reads = () => json.mock.calls.filter(([x, k]) => x === acc && k === `pins/${a}`).length;
        pins(store).list(acc, a!);
        await flush();
        await flush();
        expect(reads()).toBe(1);
        await store.openChat(b!);
        await store.openChat(a!);
        await flush();
        await flush();
        expect(reads()).toBe(2);
        await backend.stop();
    });
});

/*
 * "Pinned message: A message further up" for a message this device holds
 * (the user, 2026-10-31: "First of all it is present in our local database.
 * We can even cache it. Second, even if I click to this message and it shows
 * up, scroll bottom down and it is again 'further up'"). The bar read the
 * pinned row among the rows the chat had loaded only; now a pin outside that
 * window is read from the store (`message goto` -source local -limit 1 at its
 * stamp) and kept, and a row once seen stays after the window lets it go.
 */
describe('the pinned bar beyond the loaded window', () => {
    const text = (bar: AimPinnedBar) => bar.shadowRoot!.querySelector('.text')?.textContent;
    const row = (ts: number, body: string) =>
        ({ timestamp: ts, is_outgoing: false, edited: false, edited_ts: 0, retracted: false, reply_to_ts: 0, reactions: {}, content: { type: 'text', body } }) as unknown as Message;
    async function mount(store: Store, messages: Message[] = []) {
        const bar = document.createElement('aim-pinned-bar') as AimPinnedBar;
        bar.store = store;
        bar.acc = ACC;
        bar.jid = BOB;
        bar.messages = messages;
        document.body.append(bar);
        await bar.updateComplete;
        return bar;
    }
    const gotos = (transport: Awaited<ReturnType<typeof setup>>['transport']) => transport.calls('message', 'goto');

    it('shows the words of a pinned message stored here though the chat has not loaded it', async () => {
        const { transport, store } = await setup();
        const bar = await mount(store);
        // Read from the store, one row at the pin's stamp, never the archive.
        expect(gotos(transport).map(([a]) => a)).toEqual([{ acc: ACC, chat: BOB, date: 100, limit: 1, source: 'local' }]);
        expect(text(bar)).not.toBe('A message further up');
        transport.answer('message', 'goto', { messages: [row(100, 'Meet at nine')] as unknown as JsonValue, anchor: 100, bounded_before: false, bounded_after: false });
        await flush();
        await bar.updateComplete;
        expect(text(bar)).toBe('Meet at nine');
        // Kept: drawn again, it asks nothing more.
        bar.requestUpdate();
        await bar.updateComplete;
        expect(gotos(transport)).toHaveLength(1);
        bar.remove();
    });

    it('keeps the words after a jump loaded the row and the window let it go again', async () => {
        const { transport, store } = await setup();
        const bar = await mount(store, [row(100, 'Meet at nine'), row(101, 'ok')]);
        expect(text(bar)).toBe('Meet at nine');
        // Back at the bottom: the window holds newer rows only.
        bar.messages = [row(900, 'later')];
        await bar.updateComplete;
        expect(text(bar)).toBe('Meet at nine');
        expect(gotos(transport)).toHaveLength(0);
        bar.remove();
    });

    it('says "A message further up" only when the store has no row at the stamp', async () => {
        const { transport, store } = await setup();
        const bar = await mount(store);
        // The store's nearest row is another one: the pinned one is not here.
        transport.answer('message', 'goto', { messages: [row(90, 'other')] as unknown as JsonValue, anchor: 90, bounded_before: true, bounded_after: true });
        await flush();
        await bar.updateComplete;
        expect(text(bar)).toBe('A message further up');
        bar.remove();
    });

    it('follows an edit and a retraction of the pinned message kept here', async () => {
        const { transport, store } = await setup();
        const bar = await mount(store);
        transport.answer('message', 'goto', { messages: [row(100, 'Meet at nine')] as unknown as JsonValue, anchor: 100, bounded_before: false, bounded_after: false });
        await flush();
        await bar.updateComplete;
        transport.event('message', 'Edited', { acc: ACC, jid: BOB, timestamp: 100, message: row(100, 'Meet at ten') as unknown as JsonValue });
        await bar.updateComplete;
        expect(text(bar)).toBe('Meet at ten');
        transport.event('message', 'Retracted', { acc: ACC, jid: BOB, timestamp: 100 });
        await bar.updateComplete;
        expect(text(bar)).toBe('Message retracted');
        expect(gotos(transport)).toHaveLength(1);
        bar.remove();
    });

    it('reads the row again once the history is cleared, and goes with the pin', async () => {
        const { transport, store, rig } = await setup();
        const bar = await mount(store);
        transport.answer('message', 'goto', { messages: [row(100, 'Meet at nine')] as unknown as JsonValue, anchor: 100, bounded_before: false, bounded_after: false });
        await flush();
        transport.event('message', 'Cleared', { acc: ACC, jid: BOB });
        rig.answer(ACC, BOB, [{ id: 'm1', at: 1, timestamp: 0 }]);
        await flush();
        await bar.updateComplete;
        expect(bar.shadowRoot!.querySelector('.bar')).toBeNull();
        bar.remove();
    });
});
