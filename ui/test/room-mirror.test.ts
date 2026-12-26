// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ChatEntry } from '../src/protocol/model.js';
import { chatActions } from '../src/state/chat-actions.js';
import { ROOM_PINS_KEY, forgetLocal } from '../src/state/local-keys.js';
import { mutes } from '../src/state/mute.js';
import { RoomMirror, levelOf } from '../src/state/room-mirror.js';
import { Store } from '../src/state/store.js';
import { fakeBackend, flush, type FakeTransport } from './fake-transport.js';
import { WAIT } from './timing.js';

/*
 * A room's level and pin mirrored into its bookmark (the user, 2026-10-25,
 * "do both" then "agreed", reversing 2026-10-22): XEP-0492 for the level,
 * XEP-0469 for the pin, written on the user's change here and read back
 * when another client changes them, with nothing echoing.
 */

const ACC = 'ann@another.im';
const ROOM = 'tea@rooms.another.im';
const BARE = 'bare@rooms.another.im';
const BOB = 'bob@another.im';

function chat(over: Partial<ChatEntry> & Pick<ChatEntry, 'jid'>): ChatEntry {
    return {
        name: over.jid.split('@')[0],
        source: 'roster',
        groupchat: false,
        autojoin: false,
        last_activity: 1,
        unread: 0,
        unread_mentions: 0,
        approved: true,
        groups: [],
        ...over,
    };
}

const everyRoom = (over: Partial<ChatEntry> = {}) =>
    chat({ jid: `${ROOM}?join`, groupchat: true, source: 'bookmarks', muted: 0, notify: 'all', pinned: 0, ...over });

async function seeded(chats: ChatEntry[], settleMs = 0) {
    const { transport, backend } = await fakeBackend();
    const store = new Store(backend);
    const mirror = store.feature('room-mirror', (s) => new RoomMirror(s, settleMs));
    const begun = store.begin();
    transport.answer('storage', 'status', 'plaintext');
    await flush();
    transport.answerSettings();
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

function bookmark(over: Record<string, unknown> = {}) {
    return { jid: ROOM, name: 'tea', nick: 'ann', password: '', autojoin: 1, room_state: 'joined', room_reason: '', notification: 'unspecified', pinned: 0, ...over };
}

/** Answer the newest `bookmarks get` with `rows`. */
async function rows(transport: FakeTransport, list: unknown[]) {
    transport.answer('bookmarks', 'get', list as never);
    await flush();
    await flush();
}

const levels = (t: FakeTransport) => t.calls('bookmarks', 'set_notification').map(([a]) => [a.jid, a.value]);
const pins = (t: FakeTransport) => t.calls('bookmarks', 'pin').map(([a]) => [a.jid, a.pinned]);
/** What the app asked of its own mute state and pins, as module.method. */
const own = (t: FakeTransport) =>
    t.sent.filter((f) => (f[0] === 'chats' && (f[1] === 'mute' || f[1] === 'unmute')) || f[0] === 'notify' || (f[0] === 'chatlist' && (f[1] === 'pin' || f[1] === 'unpin'))).map((f) => `${f[0]}.${f[1]}`);

afterEach(() => {
    vi.useRealTimers();
    localStorage.clear();
});

describe('levels', () => {
    it('map a room mode to XEP-0492: every message always, mentions only on-mention, silenced never', () => {
        expect(levelOf('every')).toBe('always');
        expect(levelOf('mentions')).toBe('on-mention');
        expect(levelOf('mentions-until')).toBe('on-mention');
        expect(levelOf('muted')).toBe('never');
        expect(levelOf('muted-until')).toBe('never');
        expect(levelOf(null)).toBeNull();
    });
});

describe('a room level written to its bookmark', () => {
    it('goes as never for Mute…, on-mention for Mentions only and always for Every message', async () => {
        const { transport, store } = await seeded([everyRoom()]);
        mutes(store).mute(ACC, `${ROOM}?join`, 'never');
        // The bookmarks are read first, once.
        expect(transport.calls('bookmarks', 'get')).toHaveLength(1);
        await rows(transport, [bookmark()]);
        expect(levels(transport)).toEqual([[ROOM, 'never']]);
        expect(transport.calls('chats', 'mute').map(([a]) => a.until)).toEqual(['never']);
        mutes(store).mentionsOnly(ACC, `${ROOM}?join`);
        await flush();
        mutes(store).everyMessage(ACC, `${ROOM}?join`);
        await flush();
        // Mentions only for a time from the mute sheet is on-mention too.
        mutes(store).mute(ACC, `${ROOM}?join`, 'never', true);
        await flush();
        expect(levels(transport)).toEqual([
            [ROOM, 'never'],
            [ROOM, 'on-mention'],
            [ROOM, 'always'],
            [ROOM, 'on-mention'],
        ]);
        expect(transport.calls('bookmarks', 'get')).toHaveLength(1);
        // Never a bookmark made for it.
        expect(transport.calls('bookmarks', 'item')).toEqual([]);
    });

    it('goes at Unmute as the level libtacky put the room back to, asked once the unmute is sent', async () => {
        const { transport, store } = await seeded([everyRoom({ muted: 1, muted_until: 'never', notify: 'none' })]);
        const unmuted = async (p: Record<string, unknown>) => {
            mutes(store).unmute(ACC, `${ROOM}?join`);
            expect(transport.calls('notify', 'get').at(-1)![0]).toEqual({ acc: ACC, chat: `${ROOM}?join` });
            transport.answer('notify', 'get', p as never);
            await flush();
        };
        await unmuted({ muted: 0, mentions: 1, quiet: 0 });
        await rows(transport, [bookmark()]);
        await unmuted({ muted: 1, mentions: 1, quiet: 0 });
        await unmuted({ muted: 1, mentions: 0, quiet: 0 });
        expect(levels(transport)).toEqual([
            [ROOM, 'always'],
            [ROOM, 'on-mention'],
            [ROOM, 'never'],
        ]);
        const names = transport.sent.map((f) => `${f[0]}.${f[1]}`);
        expect(names.indexOf('chats.unmute')).toBeLessThan(names.indexOf('notify.get'));
    });

    it('is not written for a 1:1 chat, a PM, or a room with no bookmark', async () => {
        const { transport, store } = await seeded([
            chat({ jid: BOB, muted: 0 }),
            chat({ jid: `${BARE}?join`, groupchat: true, notify: 'all', muted: 0 }),
            chat({ jid: `${ROOM}/bob`, pm: true }),
        ]);
        mutes(store).mute(ACC, BOB, 'never');
        mutes(store).mute(ACC, `${ROOM}/bob`, 'never');
        // 1:1 and PM never even ask for the bookmarks.
        expect(transport.calls('bookmarks', 'get')).toEqual([]);
        mutes(store).mute(ACC, `${BARE}?join`, 'never');
        await rows(transport, [bookmark()]);
        chatActions(store).pin(ACC, `${BARE}?join`);
        await flush();
        expect(levels(transport)).toEqual([]);
        expect(pins(transport)).toEqual([]);
        expect(transport.calls('bookmarks', 'item')).toEqual([]);
        // The app's own state moved all the same.
        expect(transport.calls('chats', 'mute')).toHaveLength(3);
        expect(transport.calls('chatlist', 'pin')).toHaveLength(1);
    });

    it('for a time is written as its level, and the level the room went back to when the end comes', async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
        const tick = (ms = 0) => vi.advanceTimersByTimeAsync(ms);
        const pending = seeded([everyRoom()]);
        await tick(50);
        const { transport, store } = await pending;
        transport.event('conn', 'State', { acc: ACC, state: 'connected' });
        await tick();
        mutes(store).mute(ACC, `${ROOM}?join`, 3600);
        transport.answer('bookmarks', 'get', [bookmark()] as never);
        await tick();
        expect(levels(transport)).toEqual([[ROOM, 'never']]);
        // The end is kept on this device.
        expect(localStorage.getItem('anotherim.room-level-ends')).toContain(ROOM);
        // The row as libtacky shows it meanwhile, then not sent again at the end.
        transport.event('chatlist', 'Item', { acc: ACC, item: everyRoom({ muted: 1, muted_until: new Date(Date.now() + 3600_000).toISOString(), notify: 'none' }) as never });
        await tick(3599_000);
        expect(levels(transport)).toHaveLength(1);
        await tick(2_000);
        // Back to every message, as it was before.
        expect(levels(transport)).toEqual([
            [ROOM, 'never'],
            [ROOM, 'always'],
        ]);
        expect(localStorage.getItem('anotherim.room-level-ends')).toBeNull();
    });

    it('ends a time early when the user sets the level again', async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
        const tick = (ms = 0) => vi.advanceTimersByTimeAsync(ms);
        const pending = seeded([everyRoom()]);
        await tick(50);
        const { transport, store } = await pending;
        transport.event('conn', 'State', { acc: ACC, state: 'connected' });
        await tick();
        mutes(store).mute(ACC, `${ROOM}?join`, 3600);
        transport.answer('bookmarks', 'get', [bookmark()] as never);
        await tick();
        mutes(store).everyMessage(ACC, `${ROOM}?join`);
        await tick(4000_000);
        expect(levels(transport)).toEqual([
            [ROOM, 'never'],
            [ROOM, 'always'],
        ]);
    });
});

// libtacky 1.5.0-beta2: a mute of a room with no level of its own leaves none
// behind, and the room follows its bookmark, where this app wrote the mute.
describe('a mute over a room with no level of its own', () => {
    /** What was asked, in order, of the room's level and its bookmark. */
    const asked = (t: FakeTransport) => t.sent.filter((f) => ['chats', 'notify', 'bookmarks'].includes(f[0] as string) && f[1] !== 'get').map((f) => `${f[0]}.${f[1]}`);

    async function read(row: ChatEntry, over: Record<string, unknown> = {}) {
        const s = await seeded([row]);
        s.mirror.watch();
        s.transport.event('conn', 'State', { acc: ACC, state: 'connected' });
        await flush();
        await rows(s.transport, [bookmark(over)]);
        s.transport.sent = [];
        return s;
    }

    it.each([
        ['on mentions only', { muted: 1, muted_until: '', notify: 'mentions' }, { muted: '1', mentions: true, until: '' }],
        ['on every message', { muted: 0, notify: 'all' }, { muted: '0', quiet: false }],
        ['quiet', { muted: 0, notify: 'all', quiet: true }, { muted: '0', quiet: true }],
    ] as const)('first makes the level it is on its own (%s), then writes the bookmark, then mutes', async (_what, over, set) => {
        const { transport, store } = await read(everyRoom(over as Partial<ChatEntry>));
        mutes(store).mute(ACC, `${ROOM}?join`, 3600);
        expect(asked(transport)).toEqual(['notify.set', 'bookmarks.set_notification', 'chats.mute']);
        expect(transport.calls('notify', 'set')[0]![0]).toEqual({ acc: ACC, chat: `${ROOM}?join`, ...set });
        expect(levels(transport)).toEqual([[ROOM, 'never']]);
    });

    it('keeps the level under a mute that stands, and makes none for a room with no bookmark', async () => {
        const kept = await read(everyRoom({ muted: 1, muted_until: 'never', notify: 'mentions' }));
        mutes(kept.store).mute(ACC, `${ROOM}?join`, 'never');
        expect(asked(kept.transport)).toEqual(['bookmarks.set_notification', 'chats.mute']);
        const none = await read(chat({ jid: `${BARE}?join`, groupchat: true, notify: 'all', muted: 0 }));
        mutes(none.store).mute(ACC, `${BARE}?join`, 'never');
        expect(asked(none.transport)).toEqual(['chats.mute']);
    });

    it('the bookmark goes first for every other level too', async () => {
        const { transport, store } = await read(everyRoom());
        mutes(store).mentionsOnly(ACC, `${ROOM}?join`);
        mutes(store).everyMessage(ACC, `${ROOM}?join`);
        mutes(store).quiet(ACC, `${ROOM}?join`);
        expect(asked(transport)).toEqual(['bookmarks.set_notification', 'notify.set', 'bookmarks.set_notification', 'notify.set', 'bookmarks.set_notification', 'notify.set']);
    });

    it('Unmute brings back a room its bookmark alone holds silent', async () => {
        const { transport, store } = await read(everyRoom({ muted: 1, muted_until: 'never', notify: 'none' }), { notification: 'never' });
        mutes(store).unmute(ACC, `${ROOM}?join`);
        transport.answer('notify', 'get', { muted: 1, mentions: 0, quiet: 0, source: 'bookmark' } as never);
        await flush();
        expect(asked(transport)).toEqual(['chats.unmute', 'bookmarks.set_notification', 'notify.set']);
        expect(levels(transport)).toEqual([[ROOM, 'on-mention']]);
        expect(transport.calls('notify', 'set')[0]![0]).toEqual({ acc: ACC, chat: `${ROOM}?join`, muted: '1', mentions: true, until: '' });
    });
});

describe('an end kept on this device', () => {
    it('that passed while the app was closed is written once the account connects', async () => {
        localStorage.setItem('anotherim.room-level-ends', JSON.stringify({ [`${ACC}\u001f${ROOM}`]: { at: Date.now() - 60_000, back: 'on-mention' } }));
        const { transport, mirror } = await seeded([everyRoom({ notify: 'mentions', muted: 1, muted_until: '' })]);
        mirror.watch();
        expect(levels(transport)).toEqual([]);
        transport.event('conn', 'State', { acc: ACC, state: 'connected' });
        await flush();
        await rows(transport, [bookmark({ notification: 'never' })]);
        // The row says mentions only now: that is what goes, a second past the end.
        await vi.waitFor(() => expect(levels(transport)).toEqual([[ROOM, 'on-mention']]), WAIT);
        expect(localStorage.getItem('anotherim.room-level-ends')).toBeNull();
        // The first read was only noted: its never was not taken into the app.
        expect(own(transport)).toEqual([]);
    });
});

describe('a room pin written to its bookmark', () => {
    it('goes with chatlist pin and unpin, the order left to chatlist', async () => {
        const { transport, store } = await seeded([everyRoom()]);
        chatActions(store).pin(ACC, `${ROOM}?join`);
        await rows(transport, [bookmark()]);
        chatActions(store).unpin(ACC, `${ROOM}?join`);
        await flush();
        expect(pins(transport)).toEqual([
            [ROOM, 1],
            [ROOM, 0],
        ]);
        expect(transport.calls('chatlist', 'pin').map(([a]) => a.jid)).toEqual([`${ROOM}?join`]);
        expect(transport.calls('chatlist', 'unpin').map(([a]) => a.jid)).toEqual([`${ROOM}?join`]);
    });

    it('is not written for a 1:1 chat', async () => {
        const { transport, store } = await seeded([chat({ jid: BOB })]);
        chatActions(store).pin(ACC, BOB);
        await flush();
        expect(transport.calls('bookmarks', 'get')).toEqual([]);
        expect(pins(transport)).toEqual([]);
    });
});

describe('another client’s change read back', () => {
    async function watching(chats: ChatEntry[], first: Record<string, unknown> = {}) {
        const s = await seeded(chats);
        s.mirror.watch();
        s.transport.event('conn', 'State', { acc: ACC, state: 'connected' });
        await flush();
        await rows(s.transport, [bookmark(first)]);
        s.transport.sent = [];
        return s;
    }

    async function changed(transport: FakeTransport, over: Record<string, unknown>) {
        transport.event('bookmarks', 'Changed', { acc: ACC, action: 'update', jid: ROOM });
        await rows(transport, [bookmark(over)]);
        await flush();
    }

    it('notes the level of the first read and takes nothing from it', async () => {
        const { transport } = await watching([everyRoom()], { notification: 'never' });
        await flush();
        expect(own(transport)).toEqual([]);
    });

    it('takes a level into the app: never mutes, on-mention is mentions only, always every message', async () => {
        const { transport, store } = await watching([everyRoom()]);
        await changed(transport, { notification: 'never' });
        expect(transport.calls('chats', 'mute').map(([a]) => [a.jid, a.until, a.mentions])).toEqual([[`${ROOM}?join`, 'never', undefined]]);
        transport.event('chatlist', 'Item', { acc: ACC, item: everyRoom({ muted: 1, muted_until: 'never', notify: 'none' }) as never });
        await changed(transport, { notification: 'on-mention' });
        // Not an unmute: that leaves a room on every message as it is.
        expect(transport.calls('notify', 'set').map(([a]) => [a.chat, a.muted, a.mentions])).toEqual([[`${ROOM}?join`, '1', true]]);
        expect(transport.calls('chats', 'unmute')).toEqual([]);
        transport.event('chatlist', 'Item', { acc: ACC, item: everyRoom({ muted: 1, muted_until: '', notify: 'mentions' }) as never });
        await changed(transport, { notification: 'always' });
        expect(transport.calls('notify', 'set').map(([a]) => [a.chat, a.muted]).at(-1)).toEqual([`${ROOM}?join`, '0']);
        // Nothing of it went back to the bookmark.
        expect(levels(transport)).toEqual([]);
        expect(store.state.chats).toHaveLength(1);
    });

    it('leaves the app alone when its row already agrees, a timed mute included', async () => {
        const until = new Date(Date.now() + 3600_000).toISOString();
        const { transport } = await watching([everyRoom({ muted: 1, muted_until: until, notify: 'none' })]);
        await changed(transport, { notification: 'never' });
        expect(own(transport)).toEqual([]);
    });

    it('takes no level from a setting removed (unspecified)', async () => {
        const { transport } = await watching([everyRoom()], { notification: 'always' });
        await changed(transport, { notification: 'unspecified' });
        expect(own(transport)).toEqual([]);
    });

    it('waits for our own nodes first, and takes nothing they already brought', async () => {
        const s = await seeded([everyRoom()], 2000);
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        s.mirror.watch();
        s.transport.event('conn', 'State', { acc: ACC, state: 'connected' });
        await vi.advanceTimersByTimeAsync(0);
        s.transport.answer('bookmarks', 'get', [bookmark()] as never);
        await vi.advanceTimersByTimeAsync(0);
        s.transport.sent = [];
        s.transport.event('bookmarks', 'Changed', { acc: ACC, action: 'update', jid: ROOM });
        await vi.advanceTimersByTimeAsync(0);
        s.transport.answer('bookmarks', 'get', [bookmark({ notification: 'never' })] as never);
        await vi.advanceTimersByTimeAsync(500);
        // Another of our devices muted it for an hour: https://ns.another.im/mute/0 brings the row.
        const until = new Date(Date.now() + 3600_000).toISOString();
        s.transport.event('chatlist', 'Item', { acc: ACC, item: everyRoom({ muted: 1, muted_until: until, notify: 'none' }) as never });
        await vi.advanceTimersByTimeAsync(3000);
        expect(own(s.transport)).toEqual([]);
    });

    it('does not echo: the user’s own write coming back changes nothing', async () => {
        const { transport, store } = await watching([everyRoom()]);
        mutes(store).mute(ACC, `${ROOM}?join`, 'never');
        chatActions(store).pin(ACC, `${ROOM}?join`);
        await flush();
        expect(levels(transport)).toEqual([[ROOM, 'never']]);
        expect(pins(transport)).toEqual([[ROOM, 1]]);
        transport.event('chatlist', 'Item', { acc: ACC, item: everyRoom({ muted: 1, muted_until: 'never', notify: 'none', pinned: 1 }) as never });
        transport.sent = [];
        await changed(transport, { notification: 'never', pinned: 1 });
        expect(own(transport)).toEqual([]);
        expect(levels(transport)).toEqual([]);
        expect(pins(transport)).toEqual([]);
    });

    it('ends our timed level when another client sets the room', async () => {
        const { transport, store } = await watching([everyRoom()]);
        mutes(store).mute(ACC, `${ROOM}?join`, 3600);
        await flush();
        transport.sent = [];
        expect(localStorage.getItem('anotherim.room-level-ends')).toContain(ROOM);
        transport.event('chatlist', 'Item', {
            acc: ACC,
            item: everyRoom({ muted: 1, muted_until: new Date(Date.now() + 3600_000).toISOString(), notify: 'none' }) as never,
        });
        await changed(transport, { notification: 'never' });
        await changed(transport, { notification: 'always' });
        expect(transport.calls('notify', 'set')).toHaveLength(1);
        expect(localStorage.getItem('anotherim.room-level-ends')).toBeNull();
    });
});

/*
 * Issue #311: XEP-0469's pin another client sets, while the app runs or
 * while it is closed. A pin is never lost for it, and no choice made here
 * is undone.
 */
describe('another client’s pin', () => {
    const NEW = 'new@rooms.another.im';
    const newRoom = (over: Partial<ChatEntry> = {}) => everyRoom({ jid: `${NEW}?join`, name: 'new', ...over });
    const asked = (t: FakeTransport, what: 'pin' | 'unpin') => t.calls('chatlist', what).map(([a]) => a.jid);
    const settled = async () => {
        for (let i = 0; i < 4; i++) {
            await new Promise((r) => setTimeout(r, 2));
            await flush();
        }
    };

    /**
     * A start of the app: `chats` its rows, `held` libtacky's bookmarks from
     * the last run, `server` what the connection's whole read brings (not
     * told when null: read before this page came up).
     */
    async function start(chats: ChatEntry[], held: unknown[], server: unknown[] | null = held) {
        const s = await seeded(chats);
        let now = held;
        const t = s.transport;
        t.auto.set('bookmarks.get', () => now as never);
        t.auto.set('bookmarks.request', () => {
            if (server) now = server;
            return '';
        });
        t.auto.set('bookmarks.pin', () => '');
        for (const what of ['pin', 'unpin'])
            t.auto.set(`chatlist.${what}`, (a) => {
                const row = s.store.state.chats.find((c) => c.jid === a.jid)!;
                t.event('chatlist', 'Item', { acc: ACC, item: { ...row, pinned: what === 'pin' ? 1 : 0 } as never });
                return '';
            });
        const tell = (action: string, jid: string, list: unknown[]) => {
            now = list;
            t.event('bookmarks', 'Changed', { acc: ACC, action, jid });
        };
        s.mirror.watch();
        t.event('conn', 'State', { acc: ACC, state: 'connected' });
        await flush();
        if (server) tell('clear', '', server);
        await settled();
        return { ...s, tell };
    }

    const place = (s: Awaited<ReturnType<typeof start>>, jid: string) => s.store.state.chats.find((c) => c.jid === `${jid}?join`)?.pinned;

    it('is taken into the chat list as it comes, its unpin too, and nothing goes back', async () => {
        const s = await start([everyRoom()], [bookmark()]);
        s.tell('update', ROOM, [bookmark({ pinned: 1 })]);
        await settled();
        expect(asked(s.transport, 'pin')).toEqual([`${ROOM}?join`]);
        s.tell('update', ROOM, [bookmark()]);
        await settled();
        expect(asked(s.transport, 'unpin')).toEqual([`${ROOM}?join`]);
        expect(pins(s.transport)).toEqual([]);
    });

    it('is taken with a room it bookmarks while the app is open, once the row is there', async () => {
        const s = await start([everyRoom()], [bookmark()]);
        s.tell('add', NEW, [bookmark(), bookmark({ jid: NEW, pinned: 1 })]);
        s.transport.event('chatlist', 'Item', { acc: ACC, item: newRoom() as never });
        await settled();
        expect(asked(s.transport, 'pin')).toEqual([`${NEW}?join`]);
        expect(pins(s.transport)).toEqual([]);
    });

    it('is taken when the row comes late: at the room’s next word', async () => {
        const s = await start([everyRoom()], [bookmark()]);
        s.tell('add', NEW, [bookmark(), bookmark({ jid: NEW, pinned: 1 })]);
        await settled();
        expect(asked(s.transport, 'pin')).toEqual([]);
        s.transport.event('chatlist', 'Item', { acc: ACC, item: newRoom() as never });
        s.transport.event('bookmarks', 'RoomState', { acc: ACC, jid: NEW, state: 'joined' });
        await settled();
        expect(asked(s.transport, 'pin')).toEqual([`${NEW}?join`]);
    });

    it('of a room with no row, or one the list does not take, is not asked about without end', async () => {
        const s = await start([everyRoom()], [bookmark({ pinned: 1 }), bookmark({ jid: NEW, pinned: 1 })]);
        // The room with a row was taken; the other waits, and a pin refused is left too.
        expect(asked(s.transport, 'pin')).toEqual([`${ROOM}?join`]);
        let tries = 0;
        const refused = vi.spyOn(s.store.api.wire.chatlist, 'pin').mockImplementation((() => (tries++, Promise.reject(new Error('no such chat')))) as never);
        const looks = () => s.transport.calls('sync', 'status').length;
        const was = looks();
        await settled();
        await settled();
        expect(looks()).toBe(was);
        // The row comes with no word on the bookmark: looked at then, once.
        s.transport.event('chatlist', 'Item', { acc: ACC, item: newRoom() as never });
        await vi.waitFor(() => expect(looks()).toBeGreaterThan(was));
        await settled();
        await settled();
        expect(looks() - was).toBeLessThan(4);
        expect(tries).toBeLessThan(4);
        // Any word on the account's bookmarks has it tried anew.
        refused.mockRestore();
        const pins = asked(s.transport, 'pin').length;
        s.tell('update', NEW, [bookmark({ pinned: 1 }), bookmark({ jid: NEW, pinned: 1 })]);
        await settled();
        expect(asked(s.transport, 'pin').length).toBeGreaterThan(pins);
    });

    it('set while the app was closed is taken at the next start: on a new room and on a known one', async () => {
        await start([everyRoom()], [bookmark()]);
        const s = await start([everyRoom(), newRoom()], [bookmark()], [bookmark({ pinned: 1 }), bookmark({ jid: NEW, pinned: 1 })]);
        expect(asked(s.transport, 'pin').sort()).toEqual([`${NEW}?join`, `${ROOM}?join`]);
        expect(asked(s.transport, 'unpin')).toEqual([]);
    });

    it('is taken where libtacky had read it before the page came up, after asking for the list again', async () => {
        const s = await start([newRoom()], [bookmark({ jid: NEW, pinned: 1 })], null);
        expect(s.transport.calls('bookmarks', 'request')).toHaveLength(1);
        expect(asked(s.transport, 'pin')).toEqual([`${NEW}?join`]);
    });

    it('waits for the sync store’s read, and leaves a pin our own devices brought where they have it', async () => {
        const s = await seeded([newRoom()]);
        let state = 'reading';
        s.transport.auto.set('sync.status', () => ({ state }));
        s.transport.auto.set('bookmarks.get', () => [bookmark({ jid: NEW, pinned: 1 })] as never);
        s.mirror.watch();
        s.transport.event('conn', 'State', { acc: ACC, state: 'connected' });
        await flush();
        s.transport.event('bookmarks', 'Changed', { acc: ACC, action: 'clear' });
        await settled();
        expect(asked(s.transport, 'pin')).toEqual([]);
        s.transport.event('chatlist', 'Item', { acc: ACC, item: newRoom({ pinned: 3 }) as never });
        state = 'ready';
        s.transport.event('sync', 'Synced', { acc: ACC });
        await settled();
        expect(asked(s.transport, 'pin')).toEqual([]);
    });

    it('waits longer at a device’s first look, for the pins our other devices seal to it, and not after', async () => {
        const s = await seeded([newRoom(), everyRoom()], 2000);
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        let list = [bookmark(), bookmark({ jid: NEW, pinned: 1 })];
        s.transport.auto.set('chatlist.pin', () => '');
        s.mirror.watch();
        s.transport.event('conn', 'State', { acc: ACC, state: 'connected' });
        await vi.advanceTimersByTimeAsync(0);
        // The server's list lands while the first read is out: what that read says is no look at it.
        s.transport.event('bookmarks', 'Changed', { acc: ACC, action: 'clear' });
        s.transport.auto.set('bookmarks.get', () => list as never);
        s.transport.answer('bookmarks', 'get', []);
        await vi.advanceTimersByTimeAsync(0);
        expect(localStorage.getItem(ROOM_PINS_KEY)).toBeNull();
        await vi.advanceTimersByTimeAsync(6000);
        expect(asked(s.transport, 'pin')).toEqual([]);
        // The store's own pin of it comes: its place is ours to keep.
        s.transport.event('chatlist', 'Item', { acc: ACC, item: newRoom({ pinned: 4 }) as never });
        await vi.advanceTimersByTimeAsync(30_000);
        expect(asked(s.transport, 'pin')).toEqual([]);
        list = [bookmark({ pinned: 1 }), bookmark({ jid: NEW, pinned: 1 })];
        s.transport.event('bookmarks', 'Changed', { acc: ACC, action: 'update', jid: ROOM });
        await vi.advanceTimersByTimeAsync(2500);
        expect(asked(s.transport, 'pin')).toEqual([`${ROOM}?join`]);
    });

    it('is dropped when the server’s list, read again, no longer has it', async () => {
        const s = await start([everyRoom()], [bookmark({ pinned: 1 })], null);
        expect(asked(s.transport, 'pin')).toHaveLength(1);
        localStorage.clear();
        const again = await seeded([everyRoom()]);
        let list = [bookmark({ pinned: 1 })];
        again.transport.auto.set('bookmarks.get', () => list as never);
        again.transport.auto.set('bookmarks.request', () => {
            list = [bookmark()];
            return '';
        });
        again.mirror.watch();
        again.transport.event('conn', 'State', { acc: ACC, state: 'connected' });
        await settled();
        expect(asked(again.transport, 'pin')).toEqual([]);
    });

    it('does not come back over an unpin made here the bookmark did not follow, start after start', async () => {
        const s = await start([everyRoom({ pinned: 1 })], [bookmark({ pinned: 1 })]);
        s.transport.auto.delete('bookmarks.pin');
        chatActions(s.store).unpin(ACC, `${ROOM}?join`);
        await flush();
        s.transport.event('chatlist', 'Item', { acc: ACC, item: everyRoom() as never });
        // Unpinned in libtacky's row at once; then the server refuses, and the row goes back.
        s.tell('update', ROOM, [bookmark()]);
        await settled();
        const [, token] = s.transport.calls('bookmarks', 'pin')[0]!;
        s.transport.deliver(['error', token!, 'Could not publish bookmark: forbidden'] as never);
        s.tell('update', ROOM, [bookmark({ pinned: 1 })]);
        await settled();
        expect(asked(s.transport, 'pin')).toEqual([]);
        const next = await start([everyRoom()], [bookmark({ pinned: 1 })]);
        expect(asked(next.transport, 'pin')).toEqual([]);
        // Unpinned there and pinned again is another client's choice, newer than ours.
        next.tell('update', ROOM, [bookmark()]);
        await settled();
        next.tell('update', ROOM, [bookmark({ pinned: 1 })]);
        await settled();
        expect(asked(next.transport, 'pin')).toEqual([`${ROOM}?join`]);
    });

    it('a pin made here that the server refused stays in the list', async () => {
        const s = await start([everyRoom()], [bookmark()]);
        s.transport.auto.delete('bookmarks.pin');
        chatActions(s.store).pin(ACC, `${ROOM}?join`);
        await flush();
        s.transport.event('chatlist', 'Item', { acc: ACC, item: everyRoom({ pinned: 1 }) as never });
        s.tell('update', ROOM, [bookmark({ pinned: 1 })]);
        await settled();
        const [, token] = s.transport.calls('bookmarks', 'pin')[0]!;
        s.transport.deliver(['error', token!, 'Could not publish bookmark: forbidden'] as never);
        s.tell('update', ROOM, [bookmark()]);
        await settled();
        expect(asked(s.transport, 'unpin')).toEqual([]);
        expect(place(s, ROOM)).toBe(1);
    });

    it('an update from a version without the record takes the pins it finds and unpins nothing', async () => {
        const s = await start([everyRoom({ pinned: 1 }), newRoom()], [bookmark(), bookmark({ jid: NEW, pinned: 1 })]);
        expect(asked(s.transport, 'pin')).toEqual([`${NEW}?join`]);
        expect(asked(s.transport, 'unpin')).toEqual([]);
    });

    it('gone from a whole list is no unpin: the pin stays, at this start and the next', async () => {
        await start([everyRoom({ pinned: 1 })], [bookmark({ pinned: 1 })]);
        const s = await start([everyRoom({ pinned: 1 })], [bookmark({ pinned: 1 })], [bookmark()]);
        expect(asked(s.transport, 'unpin')).toEqual([]);
        const next = await start([everyRoom({ pinned: 1 })], [bookmark()]);
        expect(asked(next.transport, 'unpin')).toEqual([]);
    });

    it('is taken again with a room whose bookmark went and came back', async () => {
        await start([everyRoom({ pinned: 1 })], [bookmark({ pinned: 1 })]);
        await start([everyRoom()], [bookmark({ pinned: 1 })], []);
        const s = await start([everyRoom()], [], [bookmark({ pinned: 1 })]);
        expect(asked(s.transport, 'pin')).toEqual([`${ROOM}?join`]);
    });

    it('nothing is asked where every pin agrees, and what is kept goes with the account', async () => {
        const s = await start([everyRoom({ pinned: 1 })], [bookmark({ pinned: 1 })], null);
        expect(s.transport.calls('bookmarks', 'request')).toEqual([]);
        expect(JSON.parse(localStorage.getItem(ROOM_PINS_KEY)!)).toEqual({ [ACC]: [ROOM] });
        localStorage.setItem(ROOM_PINS_KEY, JSON.stringify({ [ACC]: [ROOM], 'eve@another.im': [ROOM] }));
        s.mirror.forget(ACC);
        forgetLocal(ACC);
        expect(JSON.parse(localStorage.getItem(ROOM_PINS_KEY)!)).toEqual({ 'eve@another.im': [ROOM] });
        // Its rooms are left on the way out: what they say then is not kept.
        s.transport.event('bookmarks', 'RoomState', { acc: ACC, jid: ROOM, state: 'idle' });
        await settled();
        expect(JSON.parse(localStorage.getItem(ROOM_PINS_KEY)!)).toEqual({ 'eve@another.im': [ROOM] });
        forgetLocal();
        expect(localStorage.getItem(ROOM_PINS_KEY)).toBeNull();
    });
});
