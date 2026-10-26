// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ChatEntry } from '../src/protocol/model.js';
import { mutes } from '../src/state/mute.js';
import { RoomMirror } from '../src/state/room-mirror.js';
import { Store } from '../src/state/store.js';
import { fakeBackend, flush, type FakeTransport } from './fake-transport.js';

/*
 * A room's timed level whose end comes while the account is offline (held
 * until it is back, then written), on a device whose storage refuses: the
 * end is kept in memory only, and nothing throws.
 */

const ACC = 'ann@another.im';
const ROOM = 'tea@rooms.another.im';

const everyRoom = (): ChatEntry => ({
    jid: `${ROOM}?join`,
    name: 'tea',
    source: 'bookmarks',
    groupchat: true,
    autojoin: false,
    last_activity: 1,
    unread: 0,
    unread_mentions: 0,
    approved: true,
    groups: [],
    muted: 0,
    notify: 'all',
    pinned: 0,
} as ChatEntry);

const bookmark = { jid: ROOM, name: 'tea', nick: 'ann', password: '', autojoin: 1, room_state: 'joined', room_reason: '', notification: 'unspecified', pinned: 0 };

async function seeded(chats: ChatEntry[]) {
    const { transport, backend } = await fakeBackend();
    const store = new Store(backend);
    const mirror = store.feature('room-mirror', (s) => new RoomMirror(s, 0));
    const begun = store.begin();
    transport.answer('storage', 'status', 'plaintext');
    await flush();
    for (const [, token] of transport.calls('setting', 'get')) transport.deliver(['result', token!, '']);
    await flush();
    transport.answer('audio', 'engine', 'native');
    await flush();
    transport.answer('account', 'list', [ACC]);
    await flush();
    transport.answer('chatlist', 'get', chats as never);
    transport.answer('roster', 'get', []);
    await flush();
    transport.answer('calls', 'list', []);
    await begun;
    transport.sent = [];
    return { transport, store, mirror };
}

const levels = (t: FakeTransport) => t.calls('bookmarks', 'set_notification').map(([a]) => [a.jid, a.value]);

afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
});

describe('a timed room level on a device without storage', () => {
    it('ends while offline, and the level goes back once the account is connected again', async () => {
        const refuse = () => {
            throw new DOMException('denied', 'SecurityError');
        };
        vi.stubGlobal('localStorage', { getItem: refuse, setItem: refuse, removeItem: refuse, clear: refuse });
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
        const tick = (ms = 0) => vi.advanceTimersByTimeAsync(ms);
        const pending = seeded([everyRoom()]);
        await tick(50);
        const { transport, store, mirror } = await pending;
        mirror.watch();
        transport.event('conn', 'State', { acc: ACC, state: 'connected' });
        await tick();
        // The bookmarks as the watch reads them on connecting.
        transport.answer('bookmarks', 'get', [bookmark] as never);
        await tick();
        mutes(store).mute(ACC, `${ROOM}?join`, 60);
        await tick();
        expect(levels(transport)).toEqual([[ROOM, 'never']]);
        transport.event('conn', 'State', { acc: ACC, state: 'disconnected' });
        await tick(120_000);
        // Offline at the end: nothing written yet.
        expect(levels(transport)).toEqual([[ROOM, 'never']]);
        transport.event('conn', 'State', { acc: ACC, state: 'connected' });
        await tick(2_000);
        expect(levels(transport)).toEqual([
            [ROOM, 'never'],
            [ROOM, 'always'],
        ]);
    });
});
