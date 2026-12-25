// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ChatEntry } from '../src/protocol/model.js';
import { chatActions } from '../src/state/chat-actions.js';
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

    it('notes the first read and takes nothing from it', async () => {
        const { transport } = await watching([everyRoom()], { notification: 'never', pinned: 1 });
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

    it('takes a pin and an unpin into the chat list, and not when it agrees already', async () => {
        const { transport } = await watching([everyRoom()]);
        await changed(transport, { pinned: 1 });
        expect(transport.calls('chatlist', 'pin').map(([a]) => a.jid)).toEqual([`${ROOM}?join`]);
        // Nothing back to the bookmark.
        expect(pins(transport)).toEqual([]);
        transport.event('chatlist', 'Item', { acc: ACC, item: everyRoom({ pinned: 1 }) as never });
        await changed(transport, { pinned: 0 });
        expect(transport.calls('chatlist', 'unpin').map(([a]) => a.jid)).toEqual([`${ROOM}?join`]);
    });

    // Issue #311: XEP-0469's pin in a bookmark another client makes.
    it('takes the pin a room just bookmarked by another client comes with, once its row is there', async () => {
        const NEW = 'new@rooms.another.im';
        const { transport } = await watching([everyRoom()]);
        transport.event('bookmarks', 'Changed', { acc: ACC, action: 'add', jid: NEW });
        await flush();
        transport.event('chatlist', 'Item', { acc: ACC, item: everyRoom({ jid: `${NEW}?join`, name: 'new' }) as never });
        await rows(transport, [bookmark(), bookmark({ jid: NEW, pinned: 1 })]);
        await new Promise((r) => setTimeout(r, 5));
        expect(transport.calls('chatlist', 'pin').map(([a]) => a.jid)).toEqual([`${NEW}?join`]);
        // Nothing back to the bookmark.
        expect(pins(transport)).toEqual([]);
    });

    it('takes no pin from a whole list read again: what is new there may be old', async () => {
        const NEW = 'new@rooms.another.im';
        const { transport } = await watching([everyRoom(), everyRoom({ jid: `${NEW}?join` })]);
        transport.event('bookmarks', 'Changed', { acc: ACC, action: 'clear' });
        await flush();
        await rows(transport, [bookmark(), bookmark({ jid: NEW, pinned: 1 })]);
        await new Promise((r) => setTimeout(r, 5));
        expect(own(transport)).toEqual([]);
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
