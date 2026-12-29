// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { InboundFrame, JsonValue } from '../src/protocol/frames.js';
import { takeRun } from '../src/protocol/tauri-transport.js';
import { bookmarks } from '../src/state/bookmarks.js';
import { frameTimer, setBatchSchedule } from '../src/state/batch.js';
import { accountsState } from '../src/state/accounts.js';
import { MucRoom } from '../src/state/muc-room.js';
import { mux } from '../src/state/mux.js';
import { ownPresence } from '../src/state/own-presence.js';
import { peerPresence } from '../src/state/peer-presence.js';
import { readers } from '../src/state/readers.js';
import { flush, type FakeTransport } from './fake-transport.js';
import { chatRow, seededStore } from './seeded-store.js';

/*
 * An answer and the events after it, in one run of frames (the desktop
 * shell gathers 4 ms of them, takeRun). The answer's promise goes on only
 * after the whole run was handed over, so an answer taken there lands on
 * top of what the backend said after it: after an unlock two rooms read
 * "joining" for as long as nothing else moved their rows, the list made
 * while they were being joined, "joined" right behind it (2026-12-29).
 */

const ANN = 'ann@another.im';
const ROOM = 'plain@muc.another.im';
const row = (room_state: string, over = {}) => chatRow({ jid: `${ROOM}?join`, groupchat: true, autojoin: true, room_state, ...over });
const event = (module: string, name: string, args: Record<string, unknown>): InboundFrame => ['event', module, name, { acc: ANN, ...args } as Record<string, JsonValue>];
const item = (state: string) => event('chatlist', 'Item', { jid: `${ROOM}?join`, item: row(state) });

/** The answer to the last `module.method`, as a frame. */
function answer(transport: FakeTransport, module: string, method: string, value: unknown): InboundFrame {
    return ['result', transport.calls(module, method).at(-1)![1]!, value as JsonValue];
}
const run = (transport: FakeTransport, ...frames: InboundFrame[]) => takeRun(JSON.parse(JSON.stringify(frames)), (f) => transport.deliver(f));

describe('an answer and what is said after it, in one run', () => {
    let was: ReturnType<typeof setBatchSchedule> | undefined;
    afterEach(() => {
        if (was) setBatchSchedule(was);
        was = undefined;
        vi.useRealTimers();
    });

    for (const [name, schedule] of [["a test's batches", undefined], ["the app's batches", frameTimer]] as const) {
        it(`a chat list's row told after it wins (${name})`, async () => {
            if (schedule) was = setBatchSchedule(schedule);
            const { transport, store } = await seededStore({ [ANN]: [row('disconnected')] });
            const state = () => store.state.chats.find((c) => c.jid === `${ROOM}?join`)?.room_state;
            vi.useFakeTimers();
            const settle = () => vi.advanceTimersByTimeAsync(1000);
            transport.event('chatlist', 'Changed', { acc: ANN });
            await settle();
            // "joining" is told, the list is made, "joined" is told.
            run(transport, item('joining'), answer(transport, 'chatlist', 'get', [row('joining')]), item('joined'));
            await settle();
            expect(state()).toBe('joined');
            // And one told before the answer is in it.
            transport.event('chatlist', 'Changed', { acc: ANN });
            await settle();
            run(transport, item('joining'), answer(transport, 'chatlist', 'get', [row('joined')]));
            await settle();
            expect(state()).toBe('joined');
            // A row gone after the answer stays gone.
            transport.event('chatlist', 'Changed', { acc: ANN });
            await settle();
            run(transport, answer(transport, 'chatlist', 'get', [row('joined')]), event('chatlist', 'Remove', { jid: `${ROOM}?join` }));
            await settle();
            expect(state()).toBeUndefined();
        });
    }

    it('a bookmark whose <RoomState> comes after the read has that state', async () => {
        const { transport, store } = await seededStore({ [ANN]: [] });
        const marks = bookmarks(store);
        marks.list(ANN);
        await flush();
        const read = (room_state: string) => answer(transport, 'bookmarks', 'get', [{ jid: ROOM, name: 'Plain', autojoin: 1, room_state }]);
        run(transport, read('joining'), event('bookmarks', 'RoomState', { jid: ROOM, state: 'joined', reason: '' }));
        await flush();
        expect(marks.find(ANN, ROOM)?.state).toBe('joined');
        void marks.refresh(ANN);
        await flush();
        run(transport, read('joining'), event('bookmarks', 'RoomState', { jid: ROOM, state: 'joined', reason: '' }));
        await flush();
        expect(marks.find(ANN, ROOM)?.state).toBe('joined');
    });

    it('a list two asked for is taken by both, each its own', async () => {
        const { transport, store } = await seededStore({ [ANN]: [] });
        const { backend } = store;
        const got: Array<Array<{ jid: string }>> = [];
        const ask = () => backend.taken(backend.request<Array<{ jid: string }>>('bookmarks', 'get', { acc: ANN }), (v) => void got.push(v));
        const both = [ask(), ask()];
        run(transport, answer(transport, 'bookmarks', 'get', [{ jid: ROOM }]), event('bookmarks', 'RoomState', { jid: ROOM, state: 'joined' }));
        // At once, and not again.
        expect(got).toEqual([[{ jid: ROOM }], [{ jid: ROOM }]]);
        expect(got[0]).not.toBe(got[1]);
        await Promise.all(both);
        expect(got).toHaveLength(2);
        // What fails to take it fails the ask, and nothing else of the run.
        const bad = backend.taken(backend.request('bookmarks', 'get', { acc: ANN }), () => {
            throw new Error('no');
        });
        run(transport, answer(transport, 'bookmarks', 'get', []));
        await expect(bad).rejects.toThrow('no');
    });

    it('a call that ends right behind the list that names it gets no card', async () => {
        const { transport, store } = await seededStore({ [ANN]: [] });
        transport.event('conn', 'State', { acc: ANN, state: 'connected' });
        await flush();
        for (let i = 0; i < 5 && !transport.calls('calls', 'list').length; i++) {
            if (transport.calls('roster', 'get').length) transport.answer('roster', 'get', []);
            await flush();
        }
        run(transport, answer(transport, 'calls', 'list', [{ sid: 's1', peer: 'bob@x', direction: 'incoming', state: 'ringing' }]), event('calls', 'Ended', { sid: 's1', reason: 'cancel' }));
        await flush();
        expect(Object.values(store.state.calls).filter((c) => c.state !== 'ended')).toEqual([]);
    });

    it('a room left, its subject changed, right behind the answers', async () => {
        const { transport, store } = await seededStore({ [ANN]: [] });
        const room = new MucRoom(store, ANN, ROOM);
        room.refresh();
        await flush();
        run(
            transport,
            answer(transport, 'muc', 'get_subject', 'old'),
            answer(transport, 'muc', 'my_nick', 'ann'),
            answer(transport, 'muc', 'is_joined', true),
            event('muc', 'Subject', { jid: ROOM, subject: 'new' }),
            event('muc', 'Left', { jid: ROOM }),
        );
        await flush();
        expect(room.state).toMatchObject({ subject: 'new', myNick: '', joined: false });
        room.dispose();
    });

    it('our rights in a MUX channel, and a room gone', async () => {
        const { transport, store } = await seededStore({ [ANN]: [] });
        const m = mux(store);
        m.permissions(ANN, 'p.dev@m');
        m.room(ANN, 'p@m');
        await flush();
        run(
            transport,
            answer(transport, 'mux', 'permissions', { allow: ['kick'], version: '1' }),
            event('mux', 'PermissionsChanged', { room: 'p@m', channel: 'p.dev@m', allow: ['read'], version: '2' }),
            answer(transport, 'mux', 'room', { jid: 'p@m', name: 'Pond' }),
        );
        await flush();
        expect(m.permissions(ANN, 'p.dev@m')).toMatchObject({ allow: ['read'], version: '2' });
        void m.refreshRoom(ANN, 'p@m');
        run(transport, answer(transport, 'mux', 'room', { jid: 'p@m', name: 'Pond' }), event('mux', 'RoomChanged', { room: 'p@m', gone: true }));
        const asked = transport.calls('mux', 'room').length;
        await flush();
        m.room(ANN, 'p@m');
        // Not held any more: asked for anew.
        expect(transport.calls('mux', 'room')).toHaveLength(asked + 1);
    });

    it("who read a chat, a contact's status, ours, and an account switched off", async () => {
        const { transport, store } = await seededStore({ [ANN]: [] });
        const who = readers(store);
        void who.load(ANN, `${ROOM}?join`);
        const peer = peerPresence(store);
        peer.track(ANN, 'bob@x');
        const own = ownPresence(store);
        own.of(ANN);
        const accs = accountsState(store);
        await flush();
        run(
            transport,
            answer(transport, 'message', 'readers', []),
            event('message', 'Readers', { jid: `${ROOM}?join`, reader: 'o1', nick: 'bob', timestamp: 5, read_at: 6 }),
            answer(transport, 'status', 'get', { emoji: '', text: 'old' }),
            event('status', 'Changed', { jid: 'bob@x', emoji: '', text: 'new' }),
            answer(transport, 'presence', 'own', { show: 'away', status: 'old' }),
            event('presence', 'Own', { show: 'dnd', status: 'new' }),
        );
        await flush();
        expect(who.list(ANN, `${ROOM}?join`)).toHaveLength(1);
        expect(peer.state.oneStatus).toBe('new');
        expect(own.of(ANN)).toMatchObject({ show: 'dnd', status: 'new' });
        accs.refresh();
        const [, token] = transport.calls('account', 'list').filter(([a]) => a.enabled).at(-1)!;
        run(transport, ['result', token!, [ANN]], event('account', 'Disabled', {}));
        await flush();
        expect(accs.enabled(ANN)).toBe(false);
    });
});
