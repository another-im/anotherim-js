// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ChatEntry } from '../src/protocol/model.js';
import { bookmarks } from '../src/state/bookmarks.js';
import { chatActions } from '../src/state/chat-actions.js';
import { mux } from '../src/state/mux.js';
import { ROOMS_IN_KEY, forgetLocal } from '../src/state/local-keys.js';
import { RoomLeft } from '../src/state/room-left.js';
import { roomIn } from '../src/state/rooms-in.js';
import { Store } from '../src/state/store.js';
import { fakeBackend, flush } from './fake-transport.js';

/*
 * A room left on the phone closes on the computer (the owner, 2026-12-28):
 * libtacky leaves it as the bookmark says, state/room-left.ts closes its row.
 */

const ACC = 'ann@another.im';
const ROOM = 'tea@rooms.another.im';
const CHAT = `${ROOM}?join`;

const row = (over: Partial<ChatEntry> = {}): ChatEntry => ({
    jid: CHAT,
    name: 'tea',
    source: 'bookmarks',
    groupchat: true,
    autojoin: true,
    room_state: 'joined',
    last_activity: 1,
    unread: 0,
    unread_mentions: 0,
    approved: true,
    groups: [],
    ...over,
});
const mark = (over: Record<string, unknown> = {}) => ({ jid: ROOM, name: 'tea', nick: 'ann', password: '', autojoin: 1, room_state: 'joined', ...over });
const OFF = { autojoin: 0, room_state: 'idle' };

const settled = async () => {
    for (let i = 0; i < 8; i++) {
        await new Promise((r) => setTimeout(r, 2));
        await flush();
    }
};

/** A start of the app with `rows` in the list and libtacky's bookmarks as `held`. */
async function start(rows: ChatEntry[] = [row()], held: unknown[] = [mark()], subs: () => unknown[] = () => []) {
    const { transport: t, backend } = await fakeBackend();
    const store = new Store(backend);
    const left = store.feature('room-left', (s) => new RoomLeft(s, 0));
    const begun = store.begin();
    t.answer('storage', 'status', 'plaintext');
    await flush();
    t.answerSettings();
    await flush();
    t.answer('audio', 'engine', 'native');
    await flush();
    t.answer('account', 'list', [ACC]);
    await flush();
    t.answer('chatlist', 'get', rows as never);
    t.answer('roster', 'get', []);
    await flush();
    t.answer('calls', 'list', []);
    await begun;
    let now = held;
    t.auto.set('bookmarks.get', () => now as never);
    t.auto.set('mucsub.subscriptions', () => subs() as never);
    t.auto.set('mucsub.supported', () => 1);
    t.auto.set('chatlist.reopen', () => '');
    left.watch();
    t.event('conn', 'State', { acc: ACC, state: 'connected' });
    await settled();
    t.sent = [];
    const item = (over: Partial<ChatEntry>) => t.event('chatlist', 'Item', { acc: ACC, item: row(over) as never });
    /** What libtacky tells as a bookmark changes, whichever device changed it. */
    const tell = async (action: string, list: unknown[], over: Partial<ChatEntry> = { autojoin: false, room_state: 'idle' }) => {
        now = list;
        t.event('bookmarks', 'Changed', { acc: ACC, action, jid: action === 'clear' ? '' : ROOM });
        item(over);
        await settled();
    };
    const closed = () => t.calls('chatlist', 'close').map(([a]) => a.jid);
    return { t, store, left, tell, item, closed };
}

afterEach(() => {
    vi.unstubAllGlobals();
    localStorage.clear();
});

describe('a room left on another device', () => {
    it('closes here: autojoin turned off in its bookmark', async () => {
        const s = await start();
        expect(roomIn(ACC, ROOM)).toBe('on');
        await s.tell('update', [mark(OFF)]);
        expect(s.closed()).toEqual([CHAT]);
        // libtacky's to leave and to write: nothing goes back to the bookmark.
        expect(s.t.calls('bookmarks', 'leave')).toEqual([]);
        expect(s.t.calls('bookmarks', 'item')).toEqual([]);
        // Once: a later word on the room, or the user opening it again, closes nothing.
        await s.tell('update', [mark({ ...OFF, name: 'green tea' })]);
        expect(s.closed()).toEqual([CHAT]);
    });

    it('closes here: its bookmark removed', async () => {
        const s = await start();
        await s.tell('remove', [], { source: 'free', autojoin: false, room_state: 'idle' });
        expect(s.closed()).toEqual([CHAT]);
    });

    it('closes the open chat’s pane and opens no other chat', async () => {
        const s = await start([row(), row({ jid: 'pond@rooms.another.im?join', name: 'pond' })], [mark(), mark({ jid: 'pond@rooms.another.im' })]);
        void s.store.openChat(CHAT, ACC);
        await flush();
        expect(s.store.state.openChat).toBe(CHAT);
        await s.tell('update', [mark(OFF), mark({ jid: 'pond@rooms.another.im' })]);
        expect(s.closed()).toEqual([CHAT]);
        expect(s.store.state.openChat).toBeFalsy();
    });

    it('closes at the next start when it was left while this device was off', async () => {
        await start();
        const s = await start([row({ autojoin: true, room_state: 'idle' })], [mark({ room_state: 'idle' })]);
        await s.tell('clear', [mark(OFF)]);
        expect(s.closed()).toEqual([CHAT]);
    });

    it('waits until libtacky is out of the room', async () => {
        const s = await start();
        const gone = s.tell('update', [mark({ autojoin: 0 })], { autojoin: false, room_state: 'joined' });
        await flush();
        expect(s.closed()).toEqual([]);
        s.item({ autojoin: false, room_state: 'idle' });
        await gone;
        expect(s.closed()).toEqual([CHAT]);
    });

    it('is back when it is joined there again', async () => {
        const s = await start();
        await s.tell('update', [mark(OFF)]);
        s.item({ autojoin: false, room_state: 'idle', closed: 1 } as never);
        await s.tell('update', [mark()], { closed: 1 } as never);
        expect(s.t.calls('chatlist', 'reopen').map(([a]) => a.jid)).toEqual([CHAT]);
        expect(roomIn(ACC, ROOM)).toBe('on');
    });
});

describe('a room left in another client, which knows nothing of our MUC/Sub subscription (issue #339)', () => {
    const subs = () => [{ jid: ROOM, nick: 'ann' }];

    it('closes when its bookmark is taken away, and the subscription ends', async () => {
        const s = await start([row()], [mark()], subs);
        await s.tell('remove', [], { source: 'free', autojoin: false, room_state: 'idle' });
        expect(s.closed()).toEqual([CHAT]);
        expect(s.t.calls('mucsub', 'unsubscribe').map(([a]) => a.jid)).toEqual([ROOM]);
    });

    it('stays when only autojoin is off: "Leave, keep following" looks the same', async () => {
        const s = await start([row()], [mark()], subs);
        await s.tell('update', [mark(OFF)]);
        expect(s.closed()).toEqual([]);
        expect(s.t.calls('mucsub', 'unsubscribe')).toEqual([]);
    });
});

describe('a MUX room left as a whole (issue #339)', () => {
    const DEV = 'tea.dev@rooms.another.im';
    const rows = () => [row({ mux_room: ROOM } as never), row({ jid: `${DEV}?join`, name: 'dev', mux_room: ROOM } as never), row({ jid: 'pond@rooms.another.im?join', name: 'pond' })];
    const marks = [mark(), mark({ jid: DEV }), mark({ jid: 'pond@rooms.another.im' })];
    /** As libtacky ends a membership: the bookmarks away, then the word. */
    const ended = async (s: Awaited<ReturnType<typeof start>>, reason: string) => {
        s.t.auto.set('bookmarks.get', () => [marks[2]] as never);
        for (const jid of [ROOM, DEV]) s.t.event('bookmarks', 'Changed', { acc: ACC, action: 'remove', jid });
        s.t.event('mux', 'Left', { acc: ACC, room: ROOM, reason });
        await settled();
    };

    it('on another device: its lobby and channels close, and are back when it is joined there again', async () => {
        const s = await start(rows(), marks);
        await ended(s, 'left');
        expect(s.closed().sort()).toEqual([`${DEV}?join`, CHAT].sort());
        s.t.auto.set('bookmarks.get', () => marks as never);
        s.t.event('bookmarks', 'Changed', { acc: ACC, action: 'add', jid: ROOM });
        await settled();
        expect(s.t.calls('chatlist', 'reopen').map(([a]) => a.jid).sort()).toEqual([`${DEV}?join`, CHAT].sort());
    });

    it.each(['removed', 'banned', 'destroyed'])('stays when the membership ended otherwise: %s', async (reason) => {
        const s = await start(rows(), marks);
        await ended(s, reason);
        expect(s.closed()).toEqual([]);
    });

    it('on this device: nothing is taken for another one’s leave; one refused here is', async () => {
        const s = await start(rows(), marks);
        s.t.auto.set('mux.leave', () => '');
        void mux(s.store).leave(ACC, ROOM);
        await ended(s, 'left');
        expect(s.closed()).toEqual([]);
        localStorage.clear();
        const again = await start(rows(), marks);
        const tried = mux(again.store).leave(ACC, ROOM);
        await flush();
        again.t.fail('mux', 'leave', 'not-allowed');
        expect(await tried).not.toBe('');
        await ended(again, 'left');
        expect(again.closed()).toHaveLength(2);
    });
});

describe('a room stays in the list', () => {
    it('left on this device with Leave, and one left later elsewhere still closes', async () => {
        const s = await start();
        chatActions(s.store).leaveRoom(ACC, CHAT);
        // Before the bookmarks are read again the old row still says joined.
        s.t.event('bookmarks', 'RoomState', { acc: ACC, jid: ROOM, state: 'joined' });
        await s.tell('update', [mark(OFF)]);
        expect(s.closed()).toEqual([]);
        chatActions(s.store).joinRoom(ACC, ROOM);
        await s.tell('update', [mark()], {});
        await s.tell('update', [mark(OFF)]);
        expect(s.closed()).toEqual([CHAT]);
    });

    it('left through its bookmark’s page here: automatic joining off, or removed', async () => {
        const s = await start();
        const b = bookmarks(s.store);
        b.save(ACC, { ...b.find(ACC, ROOM)!, autojoin: false }, b.find(ACC, ROOM));
        await s.tell('update', [mark(OFF)]);
        await s.tell('update', [mark()], {});
        b.remove(ACC, ROOM);
        await s.tell('remove', []);
        expect(s.closed()).toEqual([]);
    });

    it('left with "keep following": the subscription is asked for, not remembered', async () => {
        let subs: unknown[] = [{ jid: ROOM, nick: 'ann' }];
        const kept = await start([row()], [mark()], () => subs);
        await kept.tell('update', [mark(OFF)]);
        expect(kept.closed()).toEqual([]);
        localStorage.clear();
        const s = await start([row()], [mark()], () => subs);
        subs = [];
        await s.tell('update', [mark(OFF)]);
        expect(s.closed()).toEqual([CHAT]);
    });

    it('joined again within the wait', async () => {
        const s = await start();
        s.t.event('bookmarks', 'Changed', { acc: ACC, action: 'remove', jid: ROOM });
        await s.tell('update', [mark()], {});
        expect(s.closed()).toEqual([]);
    });

    it('destroyed: its chat says so', async () => {
        const s = await start();
        s.t.event('muc', 'Destroyed', { acc: ACC, jid: ROOM, altRoom: '', reason: '' });
        await s.tell('update', [mark(OFF)]);
        expect(s.closed()).toEqual([]);
    });

    it('missing from a whole list, which a rewrite of the bookmarks may cause', async () => {
        const s = await start();
        await s.tell('clear', []);
        expect(s.closed()).toEqual([]);
    });

    it('never seen joined here: a first start, or an invitation whose join was refused', async () => {
        const s = await start([row({ room_state: 'error' })], [mark({ room_state: 'error' })]);
        await s.tell('update', [mark(OFF)]);
        expect(s.closed()).toEqual([]);
        const first = await start([row({ autojoin: false, room_state: 'idle' })], [mark(OFF)]);
        expect(first.closed()).toEqual([]);
    });

    it('a MUX room’s when the membership ended, which may be a removal', async () => {
        const s = await start([row({ mux_room: ROOM } as never)]);
        s.t.event('bookmarks', 'Changed', { acc: ACC, action: 'remove', jid: ROOM });
        s.t.event('mux', 'Left', { acc: ACC, room: ROOM, reason: 'removed' });
        await s.tell('remove', []);
        expect(s.closed()).toEqual([]);
    });
});

it('three hundred bookmarks: what is kept is read once for a look over them, and written once', async () => {
    const many = Array.from({ length: 300 }, (_, i) => mark({ jid: `r${i}@rooms.another.im`, ...(i % 2 ? OFF : {}) }));
    const real = localStorage;
    const n = { get: 0, set: 0 };
    const count = (k: string, what: 'get' | 'set') => void (k === ROOMS_IN_KEY && n[what]++);
    vi.stubGlobal('localStorage', {
        getItem: (k: string) => (count(k, 'get'), real.getItem(k)),
        setItem: (k: string, v: string) => (count(k, 'set'), real.setItem(k, v)),
        removeItem: (k: string) => real.removeItem(k),
    });
    const s = await start([row()], many);
    expect(n.set).toBe(1);
    expect(Object.keys((JSON.parse(localStorage.getItem(ROOMS_IN_KEY)!) as Record<string, object>)[ACC]!)).toHaveLength(150);
    // Nothing closes for a bookmark that never joined here.
    expect(s.closed()).toEqual([]);
    n.get = 0;
    s.t.event('bookmarks', 'RoomState', { acc: ACC, jid: 'r2@rooms.another.im', state: 'joined' });
    expect(n.get).toBe(1);
    vi.unstubAllGlobals();
});

it('what is kept goes with the account, and nothing of it is kept on its way out', async () => {
    const s = await start();
    expect(JSON.parse(localStorage.getItem(ROOMS_IN_KEY)!)).toEqual({ [ACC]: { [ROOM]: 'on' } });
    s.left.forget(ACC);
    forgetLocal(ACC);
    s.t.event('bookmarks', 'RoomState', { acc: ACC, jid: ROOM, state: 'joined' });
    await settled();
    expect(localStorage.getItem(ROOMS_IN_KEY)).toBeNull();
});
