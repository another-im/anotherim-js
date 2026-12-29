// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/*
 * The desktop shell's activation event, as the notifier hears it. Its two
 * commands are not mocked by module: @tauri-apps/api/core's own `invoke`
 * runs and reaches the shell through `window.__TAURI_INTERNALS__`, which the
 * Tauri tests below put in place (a module mock of core, imported again by
 * every command, gave the real module to all but the first).
 */
const shell = vi.hoisted(() => ({
    activated: null as ((e: { payload: { key: string; acc?: string; jid?: string } }) => void) | null,
    unsent: null as ((e: { payload: { acc: string; jid: string; text: string; why: string } }) => void) | null,
}));
vi.mock('@tauri-apps/api/event', () => ({
    listen: async (name: string, fn: (e: { payload: { key: string; acc?: string; jid?: string } }) => void) => {
        if (name === 'notification://activated') shell.activated = fn;
        if (name === 'notification://unsent') shell.unsent = fn as unknown as typeof shell.unsent;
        return () => undefined;
    },
}));
const invoke = vi.fn(async (_cmd: string, _args?: unknown) => undefined as unknown);

import { AndroidNotifier, Notifications, TAP_ROOM_WAIT_MS, TauriNotifier, WebNotifier, chatSound, chosenNoticeSound, keyFor, noticeSoundName, windowFocused, type Alert, type Notifier } from '../src/state/notifications.js';
import { ChatScreen } from '../src/state/chat-screen.js';
import { WindowAttention } from '../src/state/window-attention.js';
import { Store } from '../src/state/store.js';
import { answerLists, chatRow, seededStore } from './seeded-store.js';
import { fakeBackend, flush } from './fake-transport.js';
import { WAIT } from './timing.js';
import { androidCallbacks } from '../src/state/android-shell.js';
import { fakeAndroidShell } from './android-shell-fake.js';
import { reopenLockChat, LOCK_CHAT } from '../src/state/device-lock.js';
import { bookmarks } from '../src/state/bookmarks.js';
import type { JsonValue } from '../src/protocol/frames.js';

/*
 * Notices from the live session (state/notifications.ts): which `<Notify>`
 * becomes a notice and for which account, which `<OwnRead>` withdraws one,
 * where a click goes, and the browser's and the desktop shell's notifiers.
 */

const ANN = 'ann@another.im';
const WORK = 'ann@work.example';
const MIRA = 'mira@example.net';
const ROOM = 'lobby@rooms.example.net';

class Recorder implements Notifier {
    shown: Array<[string, Alert]> = [];
    withdrawn: string[] = [];
    allowed = true;
    ready() {
        return this.allowed;
    }
    show(key: string, a: Alert) {
        this.shown.push([key, a]);
    }
    withdraw(key: string) {
        this.withdrawn.push(key);
    }
}

async function wired(lists: Record<string, ReturnType<typeof chatRow>[]> = { [ANN]: [], [WORK]: [] }) {
    const seeded = await seededStore(lists);
    const n = new Recorder();
    const notifications = new Notifications(seeded.store, n, () => false);
    return { ...seeded, n, notifications };
}

describe('Notifications: as Gajim and Dino show them', () => {
    // The user, 2026-10-05: "when new message received, we need dbus notify
    // send just like Gajim and Dino - avatar, chat, message, if not focused /
    // not muted / etc".
    // And the user, 2026-11-09 (interop #9 M26): "yes, notify for other
    // chats while focused too" -- as Gajim and Conversations do; only the
    // chat on screen stays quiet (its soft pop is notification-throttle's).
    it('shows nothing for the chat on screen while the window has the focus, and its next message once it has not', async () => {
        const seeded = await seededStore({ [ANN]: [chatRow({ jid: MIRA })], [WORK]: [] });
        const n = new Recorder();
        let focused = true;
        new Notifications(seeded.store, n, () => focused);
        void seeded.store.openChat(MIRA, ANN);
        expect(seeded.store.state.openChat).toBe(MIRA);
        seeded.transport.event('notify', 'Notify', { acc: ANN, jid: MIRA, nick: 'Mira', body: 'seen already', unread: 1 });
        expect(n.shown).toEqual([]);
        focused = false;
        seeded.transport.event('notify', 'Notify', { acc: ANN, jid: MIRA, nick: 'Mira', body: 'while away', unread: 2 });
        expect(n.shown.map(([, a]) => a.body)).toEqual(['while away']);
    });

    // interop #67 (B8-2): a message read on screen in the chat, then the
    // window minimised or left behind another app. The page hid the chat
    // (`chats hide`), libtacky alerted, and no notice went up: WebKitGTK's
    // hasFocus() said true again and the shell had not said the window was
    // gone, so the notices took the chat as still on screen.
    for (const how of ['minimised', 'behind another app'] as const)
        it(`shows the open chat's message once the page hid it, ${how}, whatever hasFocus() says after (interop #67)`, async () => {
            const seeded = await seededStore({ [ANN]: [chatRow({ jid: MIRA })], [WORK]: [] });
            const visible = Object.getOwnPropertyDescriptor(document, 'visibilityState');
            Object.defineProperty(document, 'visibilityState', { get: () => 'visible', configurable: true });
            const hasFocus = vi.spyOn(document, 'hasFocus').mockReturnValue(true);
            // The shell's word on the window: none heard of the minimise or
            // of the other app (an X11 iconify by xdotool, a focus event late).
            const attention = new WindowAttention();
            attention.install({ isMinimized: async () => false, isFocused: async () => true, onFocusChanged: () => undefined, onResized: () => undefined }, document);
            await flush();
            const screen = new ChatScreen(seeded.store, window, document, attention);
            const n = new Recorder();
            new Notifications(seeded.store, n, () => windowFocused(document, attention), { screen: (a, j) => screen.showingChat(a, j) });
            void seeded.store.openChat(MIRA, ANN);
            const detach = screen.attach();
            expect(screen.showingChat(ANN, MIRA)).toBe(true);
            // Read on screen: libtacky alerts for none of it, and a stray one is kept quiet.
            seeded.transport.event('notify', 'Notify', { acc: ANN, jid: MIRA, nick: 'Mira', body: 'read on screen', unread: 1 });
            expect(n.shown).toEqual([]);
            // The window goes: the page loses the focus and hides the chat.
            hasFocus.mockReturnValue(false);
            window.dispatchEvent(new Event('blur'));
            await flush();
            expect(screen.showingChat(ANN, MIRA)).toBe(false);
            expect(seeded.transport.sent.some((f) => f[0] === 'chats' && f[1] === 'hide')).toBe(true);
            // WebKitGTK answers hasFocus() true again in the window gone.
            hasFocus.mockReturnValue(true);
            seeded.transport.event('notify', 'Notify', { acc: ANN, jid: MIRA, nick: 'Mira', body: `while ${how}`, unread: 1 });
            expect(n.shown.map(([k, a]) => [k, a.body])).toEqual([[keyFor(ANN, MIRA), `while ${how}`]]);
            detach();
            hasFocus.mockRestore();
            if (visible) Object.defineProperty(document, 'visibilityState', visible);
            else delete (document as { visibilityState?: unknown }).visibilityState;
        });

    it("titles a room's notice whose row is not here yet by the name libtacky has of it, and drops it when read meanwhile", async () => {
        const { transport, n } = await wired({ [ANN]: [], [WORK]: [] });
        transport.auto.set('muc.room_info', (a) => (a.jid === '-100.14@tg.example' ? { fetched: true, name: 'Forum \u00b7 Birds' } : { fetched: false, name: '' }));
        const alert = { acc: ANN, jid: '-100.14@tg.example?join', nick: 'Bob', body: 'look', unread: 1, mention: true, timestamp: 1764900000999999 };
        transport.event('notify', 'Notify', alert);
        await vi.waitFor(() => expect(n.shown.map(([, a]) => [a.title, a.body])).toEqual([['Forum \u00b7 Birds', 'Bob: look']]), WAIT);
        transport.event('notify', 'Notify', { ...alert, jid: 'x@tg.example?join' });
        await vi.waitFor(() => expect(n.shown.map(([, a]) => a.title)).toEqual(['Forum \u00b7 Birds', 'x@tg.example']), WAIT);
        transport.event('notify', 'Notify', { ...alert, jid: 'y@tg.example?join' });
        transport.event('message', 'OwnRead', { acc: ANN, jid: 'y@tg.example?join', timestamp: 1764900000999999 });
        await flush();
        await flush();
        expect(n.shown).toHaveLength(2);
    });

    // Issue #271: libtacky's alert for a message not encrypted for this device (`unreadable`).
    it('words a message this device cannot read itself, and keeps it quiet in a muted chat', async () => {
        const { transport, n } = await wired({ [ANN]: [chatRow({ jid: MIRA, name: 'Mira' }), chatRow({ jid: 'pavel@example.net', muted: true })], [WORK]: [] });
        const alert = { acc: ANN, body: '[OMEMO] Message not encrypted for this device', unreadable: 'not_for_us', unread: 1 };
        transport.event('notify', 'Notify', { ...alert, jid: MIRA, nick: 'Mira' });
        transport.event('notify', 'Notify', { ...alert, jid: 'pavel@example.net', nick: 'Pavel' });
        expect(n.shown.map(([, a]) => [a.title, a.body])).toEqual([['Mira', "Encrypted message you can't read on this device"]]);
        // One refused for a changed key is a warning of its own (libtacky 1.5).
        transport.event('notify', 'Notify', { ...alert, jid: MIRA, nick: 'Mira', unreadable: 'key_changed', unread: 2 });
        expect(n.shown.at(-1)![1].body).toBe("Not shown: the sender's encryption key changed");
    });

    it("a message of our own server's, whose name is its address: told under that, not \"x (x)\", also before its row is here", async () => {
        const { transport, n } = await wired({ [ANN]: [], [WORK]: [] });
        const server = ANN.split('@')[1]!;
        transport.event('notify', 'Notify', { acc: ANN, jid: server, nick: server, body: '83 % of your space for messages is used', unread: 1, mention: false });
        await vi.waitFor(() => expect(n.shown.map(([, a]) => [a.title, a.body])).toEqual([[server, '83 % of your space for messages is used']]), WAIT);
    });

    it('shows a message in another chat, or with no chat open, while the window has the focus', async () => {
        const seeded = await seededStore({ [ANN]: [chatRow({ jid: MIRA }), chatRow({ jid: ROOM, groupchat: true })], [WORK]: [] });
        const n = new Recorder();
        new Notifications(seeded.store, n, () => true);
        seeded.transport.event('notify', 'Notify', { acc: ANN, jid: MIRA, nick: 'Mira', body: 'no chat open', unread: 1 });
        void seeded.store.openChat(ROOM, ANN);
        expect(seeded.store.state.openChat).toBe(ROOM);
        seeded.transport.event('notify', 'Notify', { acc: ANN, jid: MIRA, nick: 'Mira', body: 'another chat open', unread: 2 });
        expect(n.shown.map(([k, a]) => [k, a.body])).toEqual([
            [keyFor(ANN, MIRA), 'no chat open'],
            [keyFor(ANN, MIRA), 'another chat open'],
        ]);
    });

    it("leads a room's message with the nick, but not an action, whose body names it (XEP-0245)", async () => {
        const seeded = await seededStore({ [ANN]: [chatRow({ jid: ROOM, groupchat: true })], [WORK]: [] });
        const n = new Recorder();
        new Notifications(seeded.store, n, () => false);
        seeded.transport.event('notify', 'Notify', { acc: ANN, jid: ROOM, nick: 'Olga', body: 'hello', unread: 1 });
        seeded.transport.event('notify', 'Notify', { acc: ANN, jid: ROOM, nick: 'Olga', body: '* Olga waves', unread: 2 });
        expect(n.shown.map(([, a]) => [a.body, a.text])).toEqual([
            ['Olga: hello', 'hello'],
            ['* Olga waves', '* Olga waves'],
        ]);
    });

    it("names a 1:1 action from a contact with no name by the local part, not the address (#118)", async () => {
        const seeded = await seededStore({ [ANN]: [chatRow({ jid: MIRA })], [WORK]: [] });
        const n = new Recorder();
        new Notifications(seeded.store, n, () => false);
        // libtacky's notify body names the sender by the bare JID it falls back to.
        seeded.transport.event('notify', 'Notify', { acc: ANN, jid: MIRA, nick: MIRA, body: `* ${MIRA} bites`, unread: 1 });
        seeded.transport.event('notify', 'Notify', { acc: ANN, jid: MIRA, nick: 'Mira', body: '* Mira bites', unread: 2 });
        expect(n.shown.map(([, a]) => a.body)).toEqual(['* mira bites', '* Mira bites']);
    });

    it("keeps a room on screen quiet when its notice names it bare and the list's `room?join` is open", async () => {
        const seeded = await seededStore({ [ANN]: [chatRow({ jid: `${ROOM}?join`, groupchat: true })], [WORK]: [] });
        const n = new Recorder();
        new Notifications(seeded.store, n, () => true);
        void seeded.store.openChat(`${ROOM}?join`, ANN);
        seeded.transport.event('notify', 'Notify', { acc: ANN, jid: ROOM, nick: 'boss', body: 'ann: here', unread: 1, mention: 1 });
        expect(n.shown).toEqual([]);
    });

    it('shows the same chat open on the account not in front, the window focused', async () => {
        const seeded = await seededStore({ [ANN]: [chatRow({ jid: MIRA })], [WORK]: [chatRow({ jid: MIRA })] });
        const n = new Recorder();
        new Notifications(seeded.store, n, () => true);
        void seeded.store.openChat(MIRA, ANN);
        expect(seeded.store.state.activeAccount).toBe(ANN);
        seeded.transport.event('notify', 'Notify', { acc: WORK, jid: MIRA, nick: 'Mira', body: 'to work', unread: 1 });
        expect(n.shown.map(([k]) => k)).toEqual([keyFor(WORK, MIRA)]);
    });

    it('keeps a muted chat quiet and lets a mention through a mentions-only room, the window focused', async () => {
        const seeded = await seededStore({
            [ANN]: [
                chatRow({ jid: MIRA, muted: 1, muted_until: 'never' }),
                chatRow({ jid: ROOM, groupchat: true, muted: 1, muted_until: 'never', notify: 'mentions' }),
            ],
            [WORK]: [],
        });
        const n = new Recorder();
        new Notifications(seeded.store, n, () => true);
        seeded.transport.event('notify', 'Notify', { acc: ANN, jid: MIRA, nick: 'Mira', body: 'muted', unread: 1 });
        seeded.transport.event('notify', 'Notify', { acc: ANN, jid: ROOM, nick: 'boss', body: 'all hands', unread: 1, mention: 0 });
        seeded.transport.event('notify', 'Notify', { acc: ANN, jid: ROOM, nick: 'boss', body: 'ann: you', unread: 2, mention: 1 });
        expect(n.shown.map(([, a]) => a.text)).toEqual(['ann: you']);
    });

    it("titles a contact's message with the chat's name, not the count, and carries the chat's picture", async () => {
        const { transport, store, n } = await wired({ [ANN]: [chatRow({ jid: MIRA, name: 'Mira Kask' })], [WORK]: [] });
        vi.spyOn(store.avatars, 'src').mockImplementation((acc, jid) => (acc === ANN && jid === MIRA ? 'data:image/png;base64,iVBORw==' : ''));
        transport.event('notify', 'Notify', { acc: ANN, jid: MIRA, nick: 'mira', body: 'tea?', unread: 3 });
        expect(n.shown.map(([, a]) => [a.title, a.body, a.icon])).toEqual([['Mira Kask', 'tea?', 'data:image/png;base64,iVBORw==']]);
    });

    it("shows a quiet chat's message (libtacky 1.3's -quiet) as a message sent quietly is, silent; a mention there rings", async () => {
        const { transport, n } = await wired({ [ANN]: [chatRow({ jid: MIRA, name: 'Mira', quiet: true })], [WORK]: [] });
        transport.event('notify', 'Notify', { acc: ANN, jid: MIRA, nick: 'Mira', body: 'later', unread: 1, quiet: true });
        transport.event('notify', 'Notify', { acc: ANN, jid: MIRA, nick: 'Mira', body: 'now', unread: 2, quiet: false });
        expect(n.shown.map(([, a]) => [a.body, !!a.silent])).toEqual([['later', true], ['now', false]]);
    });

    it("carries the message's ids where libtacky names them, for the Android shell to match a push against", async () => {
        const { transport, n } = await wired();
        transport.event('notify', 'Notify', { acc: ANN, jid: MIRA, nick: 'Mira', body: 'one', unread: 1, id: 'm1', server_id: 'A1' });
        transport.event('notify', 'Notify', { acc: ANN, jid: ROOM, nick: 'Olga', body: 'two', unread: 1, id: '', server_id: 'R2' });
        transport.event('notify', 'Notify', { acc: ANN, jid: `${MIRA}x`, nick: 'X', body: 'three', unread: 1 });
        expect(n.shown.map(([, a]) => a.ids)).toEqual([['m1', 'A1'], ['R2'], undefined]);
    });

    it("carries the message's id (message_id), for the shells' Mark as read", async () => {
        const { transport, n } = await wired();
        transport.event('notify', 'Notify', { acc: ANN, jid: MIRA, nick: 'Mira', body: 'one', unread: 1, timestamp: 1761900000123456, message_id: 'm1761900000123456' });
        transport.event('notify', 'Notify', { acc: ANN, jid: ROOM, nick: 'Olga', body: 'two', unread: 1, timestamp: 5 });
        expect(n.shown.map(([, a]) => a.row)).toEqual(['m1761900000123456', undefined]);
    });

    it('leaves the picture out while none is loaded', async () => {
        const { transport, n } = await wired({ [ANN]: [chatRow({ jid: MIRA, name: 'Mira' })], [WORK]: [] });
        transport.event('notify', 'Notify', { acc: ANN, jid: MIRA, nick: 'Mira', body: 'hi', unread: 1 });
        expect(n.shown[0]![1].icon).toBeUndefined();
    });

    it("reads the chat up to the notice's message once a reply from it is sent, so the sender gets a marker (PA1 M6)", async () => {
        const { store, notifications } = await wired({ [ANN]: [chatRow({ jid: MIRA, name: 'Mira Kask' })], [WORK]: [] });
        const send = vi.spyOn(store.api, 'messageSend').mockResolvedValue(undefined as never);
        const read = vi.spyOn(store.api, 'chatMarkRead').mockImplementation(() => undefined);
        notifications.reply(ANN, MIRA, 'on my way', 'm1761900000123456');
        await vi.waitFor(() => expect(read).toHaveBeenCalledWith(ANN, MIRA, 'm1761900000123456'), WAIT);
        expect(send).toHaveBeenCalledWith(ANN, MIRA, 'on my way');
        // No message id (a notice that named none): sent, nothing more to read.
        read.mockClear();
        notifications.reply(ANN, MIRA, 'again');
        await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(2), WAIT);
        await Promise.resolve();
        expect(read).not.toHaveBeenCalled();
    });

    it("withdraws a chat's notice when its account is logged out", async () => {
        const { transport, n } = await wired({ [ANN]: [chatRow({ jid: MIRA, name: 'Mira' })], [WORK]: [chatRow({ jid: MIRA, name: 'Mira' })] });
        for (const acc of [ANN, WORK]) transport.event('notify', 'Notify', { acc, jid: MIRA, title: 'Mira', body: 'hi', unread: 1, timestamp: Date.now() * 1000 });
        transport.event('account', 'Removed', { acc: ANN });
        expect(n.withdrawn.filter((k) => k.endsWith(MIRA))).toEqual([keyFor(ANN, MIRA)]);
    });

    it("sends a reply the shell named by the notice's key alone to the list's own row, a room as a room", async () => {
        // A toast from before the page reloaded (the lock's reload): the key's spelling, lower case and a room bare.
        const { store, notifications } = await wired({ [ANN]: [chatRow({ jid: 'Lobby@rooms.example.net?join', name: 'Lobby', groupchat: true })], [WORK]: [] });
        const send = vi.spyOn(store.api, 'messageSend').mockResolvedValue(undefined as never);
        notifications.reply(ANN, ROOM, 'here', undefined, true);
        expect(send.mock.calls).toEqual([[ANN, 'Lobby@rooms.example.net?join', 'here']]);
    });

    it("holds a reply named by a room's bare address until the room's row comes, and sends it to the room", async () => {
        const { store, notifications, transport } = await wired({ [ANN]: [], [WORK]: [] });
        const send = vi.spyOn(store.api, 'messageSend').mockResolvedValue(undefined as never);
        const unsent = vi.spyOn(notifications, 'unsent').mockImplementation(() => undefined);
        notifications.reply(WORK, ROOM, 'here', undefined, true);
        transport.fail('bookmarks', 'get', 'the store is not open');
        await flush();
        transport.fail('bookmarks', 'get', 'the store is not open');
        await flush();
        // Not known to be a person's chat: never a 1:1 message to what may be a room's address.
        expect(send).not.toHaveBeenCalled();
        transport.event('chatlist', 'Item', { acc: WORK, item: chatRow({ jid: `${ROOM}?join`, groupchat: true }) as unknown as JsonValue });
        await vi.waitFor(() => expect(send.mock.calls).toEqual([[WORK, `${ROOM}?join`, 'here']]), WAIT);
        expect(unsent).not.toHaveBeenCalled();
    });

    it('gives a reply named by a bare address back when neither a row nor the bookmarks say what it is in time', async () => {
        const { store, notifications, transport } = await wired({ [ANN]: [], [WORK]: [] });
        const send = vi.spyOn(store.api, 'messageSend').mockResolvedValue(undefined as never);
        const unsent = vi.spyOn(notifications, 'unsent').mockImplementation(() => undefined);
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
        try {
            notifications.reply(WORK, ROOM, 'here', undefined, true);
            transport.fail('bookmarks', 'get', 'the store is not open');
            await vi.advanceTimersByTimeAsync(0);
            transport.fail('bookmarks', 'get', 'the store is not open');
            await vi.advanceTimersByTimeAsync(TAP_ROOM_WAIT_MS - 1000);
            expect(unsent).not.toHaveBeenCalled();
            await vi.advanceTimersByTimeAsync(1000);
            expect(unsent.mock.calls).toEqual([[WORK, ROOM, 'here', 'Not found']]);
            expect(send).not.toHaveBeenCalled();
        } finally {
            vi.useRealTimers();
        }
    });

    it('sends a reply named by the address of a contact with no row once the bookmarks name no such room', async () => {
        const { store, notifications, transport } = await wired({ [ANN]: [], [WORK]: [] });
        const send = vi.spyOn(store.api, 'messageSend').mockResolvedValue(undefined as never);
        notifications.reply(WORK, 'stranger@example.org', 'who?', undefined, true);
        expect(send).not.toHaveBeenCalled();
        transport.answer('bookmarks', 'get', [{ jid: ROOM, name: 'Room', autojoin: true }]);
        await vi.waitFor(() => expect(send.mock.calls).toEqual([[WORK, 'stranger@example.org', 'who?']]), WAIT);
        // And a room the bookmarks name, with no row yet, as the room.
        notifications.reply(WORK, ROOM, 'here', undefined, true);
        expect(send.mock.calls.at(-1)).toEqual([WORK, `${ROOM}?join`, 'here']);
    });

    it("reads a chat whose notice's Mark read was pressed: up to the notice's message, else the list's newest", async () => {
        const last = { id: 'm1761900000999999', timestamp: 1761900000999999 } as never;
        const { store, notifications } = await wired({ [ANN]: [chatRow({ jid: 'Lobby@rooms.example.net?join', name: 'Lobby', groupchat: true, last_message: last }), chatRow({ jid: MIRA, name: 'Mira Kask' })], [WORK]: [] });
        const read = vi.spyOn(store.api, 'chatMarkRead').mockImplementation(() => undefined);
        notifications.markRead(ANN, MIRA, 'm1761900000123456');
        // Named by the key alone (the page reloaded since): the room's own row and its newest message.
        notifications.markRead(ANN, 'lobby@rooms.example.net', undefined, true);
        // Nothing to read up to: nothing asked.
        notifications.markRead(ANN, MIRA);
        expect(read.mock.calls).toEqual([
            [ANN, MIRA, 'm1761900000123456'],
            [ANN, 'Lobby@rooms.example.net?join', 'm1761900000999999'],
        ]);
    });

    it("does not read the chat when a reply from its notice is refused", async () => {
        const { store, notifications } = await wired({ [ANN]: [chatRow({ jid: MIRA, name: 'Mira Kask' })], [WORK]: [] });
        vi.spyOn(store.api, 'messageSend').mockRejectedValue(new Error('storage is locked'));
        const read = vi.spyOn(store.api, 'chatMarkRead').mockImplementation(() => undefined);
        const unsent = vi.spyOn(notifications, 'unsent').mockImplementation(() => undefined);
        notifications.reply(ANN, MIRA, 'on my way', 'm1761900000123456');
        await vi.waitFor(() => expect(unsent).toHaveBeenCalled(), WAIT);
        expect(read).not.toHaveBeenCalled();
    });

    it("gives a reply from a notice the backend refused back to the chat's composer, and says so (D-4)", async () => {
        const { store, n, notifications } = await wired({ [ANN]: [chatRow({ jid: MIRA, name: 'Mira Kask' })], [WORK]: [] });
        const { drafts } = await import('../src/state/drafts.js');
        vi.spyOn(store.api, 'messageSend').mockRejectedValue(new Error('storage is locked'));
        const toast = vi.spyOn(store.ui, 'toast');
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        notifications.reply(ANN, MIRA, 'on my way');
        await vi.waitFor(() => expect(toast).toHaveBeenCalled(), WAIT);
        expect(drafts(store).get(ANN, MIRA).text).toBe('on my way');
        expect(n.shown.map(([k, a]) => [k, a.title, a.body])).toEqual([[keyFor(ANN, MIRA), 'Mira Kask', 'Not sent: on my way']]);
        expect(String(toast.mock.calls[0]![0])).toContain('storage is locked');
        // The Mac shell's own send refused: the same, words typed since kept after it.
        drafts(store).setText(ANN, MIRA, 'and later');
        notifications.unsent(ANN, MIRA, 'second', 'no stream');
        expect(drafts(store).get(ANN, MIRA).text).toBe('second\nand later');
        warn.mockRestore();
    });

    it('reads the window as focused only when it is visible and has the focus', async () => {
        const { windowFocused } = await import('../src/state/notifications.js');
        const doc = (visibilityState: string, focus: boolean) => ({ visibilityState, hasFocus: () => focus }) as unknown as Document;
        expect(windowFocused(doc('visible', true))).toBe(true);
        expect(windowFocused(doc('visible', false))).toBe(false);
        expect(windowFocused(doc('hidden', true))).toBe(false);
    });

    it('reads a window its shell says is minimised or left as not focused, whatever the page says (interop #34 B8-2)', async () => {
        const { windowFocused } = await import('../src/state/notifications.js');
        const doc = { visibilityState: 'visible', hasFocus: () => true } as unknown as Document;
        // WebKitGTK keeps a minimised window visible, and may keep its focus too.
        expect(windowFocused(doc, { away: () => true })).toBe(false);
        expect(windowFocused(doc, { away: () => false })).toBe(true);
    });

    it("reads the focus in the app's own Save dialog or window as this window's (review r12 L5)", async () => {
        const { windowFocused } = await import('../src/state/notifications.js');
        // The page loses the focus to the dialog; the shell says it is ours.
        const doc = { visibilityState: 'visible', hasFocus: () => false } as unknown as Document;
        expect(windowFocused(doc, { away: () => false, withOwn: () => true })).toBe(true);
        expect(windowFocused(doc, { away: () => false, withOwn: () => false })).toBe(false);
        expect(windowFocused(doc, { away: () => true, withOwn: () => false })).toBe(false);
    });
});

// The owner, 2026-12-05 (Android gms, 0.9.4): every message rang twice,
// the push's notice and again when the app was opened. The app's catch-up
// <Notify> names no ids; the Android shell knows a message a push or an
// earlier notice told of by its stamp (NoticeMarks.kt), so the page hands
// the stamp over for every <Notify>, 1:1 and room, live and caught up.
describe("Notifications on Android: each message's stamp to the shell, so a push's message rings once", () => {
    async function android(lists: Record<string, ReturnType<typeof chatRow>[]>) {
        const seeded = await seededStore(lists);
        const calls: unknown[][] = [];
        const shell = fakeAndroidShell({ notificationsAllowed: () => true, notify: (...a) => void calls.push(a) });
        new Notifications(seeded.store, new AndroidNotifier(shell, () => undefined), () => false);
        return { ...seeded, calls };
    }

    it("a 1:1's caught-up message (no ids) carries its stamp in ms, a live one its ids too", async () => {
        const { transport, calls } = await android({ [ANN]: [chatRow({ jid: MIRA })], [WORK]: [] });
        // As OnCatchupDone sends it: a timestamp (us), no id, no server_id.
        transport.event('notify', 'Notify', { acc: ANN, jid: MIRA, nick: 'Mira', body: 'from before', unread: 1, timestamp: 1764900000123456 });
        transport.event('notify', 'Notify', { acc: ANN, jid: MIRA, nick: 'Mira', body: 'live', unread: 2, timestamp: 1764900060000000, id: 'o1', server_id: 'A1' });
        expect(calls.map((c) => [c[2], c[9], c[12]])).toEqual([
            ['from before', '', 1764900000123],
            ['live', 'o1\nA1', 1764900060000],
        ]);
    });

    it("a room's message carries its stamp under the room's key, the key a push for the room has", async () => {
        const { transport, calls } = await android({ [ANN]: [], [WORK]: [chatRow({ jid: `${ROOM}?join`, groupchat: true })] });
        transport.event('notify', 'Notify', { acc: WORK, jid: `${ROOM}?join`, nick: 'olga', body: 'lunch?', unread: 1, mention: true, timestamp: 1764900000999999 });
        expect(calls).toHaveLength(1);
        // keyFor drops ?join: the push names the room bare, one notice.
        expect(calls[0]![0]).toBe(keyFor(WORK, ROOM));
        expect(calls[0]![12]).toBe(1764900000999);
    });

    it('a <Notify> with no stamp, or a notice that is no message, hands 0: not known, the shell rings as before', async () => {
        const { transport, calls, notifications } = await (async () => {
            const seeded = await seededStore({ [ANN]: [chatRow({ jid: MIRA })], [WORK]: [] });
            const calls: unknown[][] = [];
            const shell = fakeAndroidShell({ notificationsAllowed: () => true, notify: (...a) => void calls.push(a) });
            const notifications = new Notifications(seeded.store, new AndroidNotifier(shell, () => undefined), () => false);
            return { ...seeded, calls, notifications };
        })();
        transport.event('notify', 'Notify', { acc: ANN, jid: MIRA, nick: 'Mira', body: 'no stamp', unread: 1 });
        transport.event('notify', 'Notify', { acc: ANN, jid: MIRA, nick: 'Mira', body: 'bad stamp', unread: 1, timestamp: 'x' });
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        notifications.unsent(ANN, MIRA, 'hello', 'offline');
        warn.mockRestore();
        expect(calls.map((c) => c[12])).toEqual([0, 0, 0]);
    });
});

describe('Notifications: which notice, for which account', () => {
    it("routes each account's notice under its own key, the account not in front included", async () => {
        const { transport, store, n } = await wired();
        expect(store.state.activeAccount).toBe(ANN);
        transport.event('notify', 'Notify', { acc: ANN, jid: MIRA, nick: 'Mira', body: 'hi', unread: 1 });
        transport.event('notify', 'Notify', { acc: WORK, jid: MIRA, nick: 'Mira', body: 'standup?', unread: 1 });
        expect(n.shown.map(([k, a]) => [k, a.acc, a.body])).toEqual([
            [keyFor(ANN, MIRA), ANN, 'hi'],
            [keyFor(WORK, MIRA), WORK, 'standup?'],
        ]);
        // The same JID on two accounts is two notices, never one replacing the other.
        expect(keyFor(ANN, MIRA)).not.toBe(keyFor(WORK, MIRA));
        // A room is one chat whether named by its row (`room?join`), the call tier or a push (bare).
        expect(keyFor(ANN, `${ROOM}?join`)).toBe(keyFor(ANN, ROOM));
    });

    it('withdraws only the notice of the account whose watermark moved', async () => {
        const { transport, n } = await wired();
        transport.event('message', '<OwnRead>', { acc: WORK, jid: MIRA });
        expect(n.withdrawn).toEqual([keyFor(WORK, MIRA)]);
    });

    it("withdraws the chat's notice when the call tier says it was read on another device (notify <SealedRead>)", async () => {
        const { transport, n } = await wired();
        transport.event('notify', 'SealedRead', { acc: WORK, chat: MIRA, timestamp: 1 });
        transport.event('notify', '<SealedRead>', { acc: ANN, chat: MIRA, timestamp: 2 });
        transport.event('notify', 'SealedRead', { acc: ANN });
        expect(n.withdrawn).toEqual([keyFor(WORK, MIRA), keyFor(ANN, MIRA)]);
    });

    // The push review of 2026-12-22, H4: the desktop read up to m1 at
    // 10:00; m2 of 10:05 was told here; m1's read point lands afterwards.
    it("leaves a notice of a newer message when the read is of an older one, and withdraws it at or past it", async () => {
        const { transport, n } = await wired();
        const m1 = Date.UTC(2026, 11, 22, 10, 0) * 1000;
        const m2 = Date.UTC(2026, 11, 22, 10, 5) * 1000;
        transport.event('notify', 'Notify', { acc: ANN, jid: MIRA, nick: 'Mira', body: 'second', unread: 1, timestamp: m2 });
        expect(n.shown).toHaveLength(1);
        transport.event('message', 'OwnRead', { acc: ANN, jid: MIRA, timestamp: m1 });
        expect(n.withdrawn).toEqual([]);
        // the call tier's read of the chat says when it came: a later time withdraws
        transport.event('notify', 'SealedRead', { acc: ANN, chat: MIRA, timestamp: m1 });
        expect(n.withdrawn).toEqual([]);
        transport.event('message', 'OwnRead', { acc: ANN, jid: MIRA, timestamp: m2 });
        expect(n.withdrawn).toEqual([keyFor(ANN, MIRA)]);
    });

    it('ignores a notify or a read that names no account or no chat', async () => {
        const { transport, n } = await wired();
        transport.event('notify', 'Notify', { jid: MIRA, nick: 'Mira', body: 'hi', unread: 1 });
        transport.event('notify', 'Notify', { acc: ANN, nick: 'Mira', body: 'hi', unread: 1 });
        transport.event('message', 'OwnRead', { acc: ANN });
        transport.event('message', 'OwnRead', { jid: MIRA });
        expect(n.shown).toHaveLength(0);
        expect(n.withdrawn).toHaveLength(0);
    });

    it('shows nothing while the notifier is not ready (no permission)', async () => {
        const { transport, n } = await wired();
        n.allowed = false;
        transport.event('notify', 'Notify', { acc: ANN, jid: MIRA, nick: 'Mira', body: 'hi', unread: 1 });
        expect(n.shown).toHaveLength(0);
        n.allowed = true;
        transport.event('notify', 'Notify', { acc: ANN, jid: MIRA, nick: 'Mira', body: 'hi', unread: 1 });
        expect(n.shown).toHaveLength(1);
    });

    it('reads a mention however the wire spells it, and a missing count as none', async () => {
        const { transport, n } = await wired();
        for (const mention of [true, 1, '1', 0, false, 'yes'] as const) {
            transport.event('notify', 'Notify', { acc: ANN, jid: MIRA, nick: 'Mira', body: String(mention), mention });
        }
        expect(n.shown.map(([, a]) => a.mention)).toEqual([true, true, true, false, false, false]);
        // No row for Mira: the nick is the one her message carried, so her address stands beside it (state/stranger-name.ts).
        expect(n.shown.every(([, a]) => a.unread === 0 && a.title === `Mira (${MIRA})`)).toBe(true);
    });

    it("keeps a muted chat quiet on the account not in front, and lets the other account's same chat through", async () => {
        const { transport, n } = await wired({
            [ANN]: [chatRow({ jid: MIRA })],
            [WORK]: [chatRow({ jid: MIRA, muted: 1, muted_until: 'never' })],
        });
        transport.event('notify', 'Notify', { acc: WORK, jid: MIRA, nick: 'Mira', body: 'muted here', unread: 1 });
        transport.event('notify', 'Notify', { acc: ANN, jid: MIRA, nick: 'Mira', body: 'not here', unread: 1 });
        expect(n.shown.map(([k, a]) => [k, a.body])).toEqual([[keyFor(ANN, MIRA), 'not here']]);
    });

    it('lets a mention through a room muted for mentions only on another account', async () => {
        const { transport, n } = await wired({
            [ANN]: [],
            [WORK]: [chatRow({ jid: ROOM, groupchat: true, muted: 1, muted_until: 'never', notify: 'mentions' })],
        });
        transport.event('notify', 'Notify', { acc: WORK, jid: ROOM, nick: 'boss', body: 'all hands', unread: 1, mention: 0 });
        transport.event('notify', 'Notify', { acc: WORK, jid: ROOM, nick: 'boss', body: 'ann: you too', unread: 2, mention: 1 });
        expect(n.shown.map(([, a]) => [a.title, a.body, a.mention])).toEqual([['lobby', 'boss: ann: you too', true]]);
        // the sender and the words apart too, for Android's MessagingStyle; a 1:1 has no sender
        expect(n.shown.map(([, a]) => [a.sender, a.text])).toEqual([['boss', 'ann: you too']]);
        transport.event('notify', 'Notify', { acc: ANN, jid: MIRA, nick: 'Mira', body: 'hi', unread: 1 });
        expect(n.shown.map(([, a]) => [a.sender, a.text])[1]).toEqual(['', 'hi']);
    });
});

describe('Notifications.activate: a notice clicked', () => {
    it('opens the chat on the account the notice was for', async () => {
        const { store, notifications, transport } = await wired();
        const open = vi.spyOn(store, 'openChat').mockResolvedValue();
        notifications.activate(WORK, MIRA);
        // No row for the address: the account's bookmarks say it is no room.
        transport.answer('bookmarks', 'get', []);
        await flush();
        expect(open).toHaveBeenCalledWith(MIRA, WORK);
    });

    it('opens the chat without an account when the notice names one no longer here', async () => {
        const { store, notifications } = await wired();
        const open = vi.spyOn(store, 'openChat').mockResolvedValue();
        notifications.activate('gone@example.org', MIRA);
        notifications.activate('', MIRA);
        expect(open.mock.calls).toEqual([
            [MIRA, undefined],
            [MIRA, undefined],
        ]);
    });

    it("takes a push's lower-cased account as the one typed in upper case", async () => {
        const UPPER = 'Ann@Work.Example';
        const { store, notifications, transport } = await wired({ [ANN]: [], [UPPER]: [] });
        const open = vi.spyOn(store, 'openChat').mockResolvedValue();
        const select = vi.spyOn(store, 'selectAccount').mockImplementation(() => undefined);
        // mod_apush writes the account nodeprepped: the shell's notice says ann@work.example
        notifications.activate('ann@work.example', MIRA);
        transport.answer('bookmarks', 'get', []);
        await flush();
        expect(open).toHaveBeenCalledWith(MIRA, UPPER);
        notifications.activate('ann@work.example', '');
        expect(select).toHaveBeenCalledWith(UPPER);
    });

    it('brings an account forward alone for a notice with no chat, and does nothing for the one in front', async () => {
        const { store, notifications } = await wired();
        const select = vi.spyOn(store, 'selectAccount').mockImplementation(() => undefined);
        const open = vi.spyOn(store, 'openChat').mockResolvedValue();
        notifications.activate(ANN, '');
        notifications.activate('gone@example.org', '');
        expect(select).not.toHaveBeenCalled();
        notifications.activate(WORK, '');
        expect(select).toHaveBeenCalledWith(WORK);
        expect(open).not.toHaveBeenCalled();
    });

    it("opens a push's bare room as the list's `room?join` row, not a 1:1 with the room's address", async () => {
        const { store, notifications, transport } = await wired({ [ANN]: [], [WORK]: [chatRow({ jid: `${ROOM}?join`, groupchat: true })] });
        const open = vi.spyOn(store, 'openChat').mockResolvedValue();
        // mod_apush's summary names the room bare; the list's row is the bookmark's.
        notifications.activate(WORK, ROOM);
        expect(open).toHaveBeenCalledWith(`${ROOM}?join`, WORK);
        // A room with no row (not bookmarked here) opens by its address, as before.
        notifications.activate(WORK, 'other@rooms.example.net');
        transport.answer('bookmarks', 'get', []);
        await flush();
        expect(open).toHaveBeenLastCalledWith('other@rooms.example.net', WORK);
    });

    // The user, 2026-11-04: "when you press to the notifications from MUC in
    // android - empty chat opens". A room's push names it as mod_apush
    // writes it, nodeprepped (lower case); the bookmark keeps the room as it
    // was typed. Matched case-sensitively the row was missed and a 1:1 with
    // the room's address opened, empty.
    it("opens a push's lower-cased room on the list's row typed in capitals", async () => {
        const LOBBY = 'Lobby@Rooms.Example.net';
        const { store, notifications } = await wired({ [ANN]: [], [WORK]: [chatRow({ jid: `${LOBBY}?join`, groupchat: true })] });
        const open = vi.spyOn(store, 'openChat').mockResolvedValue();
        notifications.activate(WORK, LOBBY.toLowerCase());
        expect(open).toHaveBeenLastCalledWith(`${LOBBY}?join`, WORK);
        // the live session's notice names the row's own `?join` form
        notifications.activate(WORK, `${LOBBY}?join`);
        expect(open).toHaveBeenLastCalledWith(`${LOBBY}?join`, WORK);
        // a room's private message stays the PM, its nick as it is
        notifications.activate(WORK, `${LOBBY.toLowerCase()}/Mira K`);
        expect(open).toHaveBeenLastCalledWith(`${LOBBY.toLowerCase()}/Mira K`, WORK);
    });

    // R8 review C-L1: a push for a Telegram secret chat this device has no
    // row for (its messages sealed to the device that owns it) opened an
    // empty chat on the raw secret JID; the in-app nudge opens the contact.
    it("opens a Telegram secret chat's push with no row here as the contact's chat, either JID shape; one with a row as itself", async () => {
        const PEER = '100200300@telegram.example.net';
        const SECRET = '100200300+e2e-1001@telegram.example.net';
        const { store, notifications } = await wired({ [ANN]: [], [WORK]: [chatRow({ jid: PEER }), chatRow({ jid: '100200300+e2e-7@telegram.example.net', kind: 'mtproto', peer: PEER })] });
        const open = vi.spyOn(store, 'openChat').mockResolvedValue();
        notifications.activate(WORK, SECRET);
        expect(open).toHaveBeenLastCalledWith(PEER, WORK);
        notifications.activate(WORK, `${PEER}/e2e-1001`);
        expect(open).toHaveBeenLastCalledWith(PEER, WORK);
        notifications.activate(WORK, '100200300+e2e-7@telegram.example.net');
        expect(open).toHaveBeenLastCalledWith('100200300+e2e-7@telegram.example.net', WORK);
    });

    it("opens the room's row, not a 1:1 row with the room's bare address left by an earlier tap", async () => {
        const { store, notifications } = await wired({
            [ANN]: [],
            [WORK]: [chatRow({ jid: ROOM, groupchat: false }), chatRow({ jid: `${ROOM}?join`, groupchat: true })],
        });
        const open = vi.spyOn(store, 'openChat').mockResolvedValue();
        notifications.activate(WORK, ROOM);
        expect(open).toHaveBeenLastCalledWith(`${ROOM}?join`, WORK);
    });

    // The user, 2026-11-18 (0.8.11, Android): a room's notice opened a 1:1
    // chat with discuss@conference.another.im, full of the room's old words
    // ("... is not a contact yet"), the 1:1 row on the list and the room's
    // own not there to be found when the tap was carried out.
    it("opens a room's `?join` notice as the room, never the 1:1 row with its bare address, while the room has no row", async () => {
        const { store, notifications } = await wired({ [ANN]: [], [WORK]: [chatRow({ jid: ROOM, groupchat: false })] });
        const open = vi.spyOn(store, 'openChat').mockResolvedValue();
        notifications.activate(WORK, `${ROOM}?join`);
        expect(open).toHaveBeenLastCalledWith(`${ROOM}?join`, WORK);
    });

    it("opens a bookmarked room's bare notice as the room, over a 1:1 row with its address, while the room has no row", async () => {
        const LOBBY = 'Lobby@Rooms.Example.net';
        const { store, notifications, transport } = await wired({ [ANN]: [], [WORK]: [chatRow({ jid: ROOM, groupchat: false })] });
        const open = vi.spyOn(store, 'openChat').mockResolvedValue();
        // a push names the room bare and lower-cased; the bookmark keeps the capitals
        notifications.activate(WORK, ROOM);
        expect(open).not.toHaveBeenCalled();
        transport.answer('bookmarks', 'get', [{ jid: LOBBY, name: 'Lobby', autojoin: true }]);
        await flush();
        expect(open.mock.calls).toEqual([[`${LOBBY}?join`, WORK]]);
        // the bookmarks read once, a second tap is placed at once
        notifications.activate(WORK, ROOM);
        expect(open).toHaveBeenLastCalledWith(`${LOBBY}?join`, WORK);
    });

    it("opens a bare notice's 1:1 row when no bookmark names the address a room, and a later tap wins over one still asking", async () => {
        const { store, notifications, transport } = await wired({ [ANN]: [], [WORK]: [chatRow({ jid: MIRA })] });
        const open = vi.spyOn(store, 'openChat').mockResolvedValue();
        notifications.activate(WORK, MIRA);
        notifications.activate(WORK, `${ROOM}?join`);
        transport.answer('bookmarks', 'get', []);
        await flush();
        expect(open.mock.calls).toEqual([[`${ROOM}?join`, WORK]]);
        notifications.activate(WORK, MIRA);
        expect(open).toHaveBeenLastCalledWith(MIRA, WORK);
    });

    // The owner, 2026-12-04 (gms, after an unlock): a room's notice opened
    // "the room with old messages", a 1:1 chat with the room's bare address.
    // The page reloaded at the lock read its bookmarks while libtacky
    // rebuilt the client; the read failed, and "no bookmarks" sent the tap
    // to the 1:1 chat.
    it("waits for bookmarks that could not be read before opening a room's bare notice, never a 1:1 with its address", async () => {
        const { store, notifications, transport } = await wired({ [ANN]: [], [WORK]: [chatRow({ jid: ROOM, groupchat: false })] });
        const open = vi.spyOn(store, 'openChat').mockResolvedValue();
        notifications.activate(WORK, ROOM);
        transport.fail('bookmarks', 'get', 'the store is not open');
        await flush();
        expect(open).not.toHaveBeenCalled();
        // asked again; failing again keeps the tap waiting
        transport.fail('bookmarks', 'get', 'the store is not open');
        await flush();
        expect(open).not.toHaveBeenCalled();
        // the read at the connect answers
        void bookmarks(store).refresh(WORK);
        transport.answer('bookmarks', 'get', [{ jid: ROOM, name: 'Room', autojoin: true }]);
        await flush();
        expect(open.mock.calls).toEqual([[`${ROOM}?join`, WORK]]);
    });

    it("opens a room's bare notice as the room once its row comes, while the bookmarks cannot be read", async () => {
        const { store, notifications, transport } = await wired({ [ANN]: [], [WORK]: [] });
        const open = vi.spyOn(store, 'openChat').mockResolvedValue();
        notifications.activate(WORK, ROOM);
        transport.fail('bookmarks', 'get', 'the store is not open');
        await flush();
        transport.fail('bookmarks', 'get', 'the store is not open');
        await flush();
        expect(open).not.toHaveBeenCalled();
        // the room's row arrives by its join
        transport.event('chatlist', 'Item', { acc: WORK, item: chatRow({ jid: `${ROOM}?join`, groupchat: true }) as unknown as JsonValue });
        await vi.waitFor(() => expect(open.mock.calls).toEqual([[`${ROOM}?join`, WORK]]), WAIT);
    });

    it("opens a bare notice as a person's chat after TAP_ROOM_WAIT_MS when the bookmarks never answer", async () => {
        const { store, notifications, transport } = await wired({ [ANN]: [], [WORK]: [chatRow({ jid: MIRA })] });
        const open = vi.spyOn(store, 'openChat').mockResolvedValue();
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
        try {
            notifications.activate(WORK, MIRA);
            transport.fail('bookmarks', 'get', 'the store is not open');
            await vi.advanceTimersByTimeAsync(0);
            transport.fail('bookmarks', 'get', 'the store is not open');
            await vi.advanceTimersByTimeAsync(TAP_ROOM_WAIT_MS - 1000);
            expect(open).not.toHaveBeenCalled();
            await vi.advanceTimersByTimeAsync(1000);
            expect(open.mock.calls).toEqual([[MIRA, WORK]]);
        } finally {
            vi.useRealTimers();
        }
    });

    it("a room's `?join` tap that started the Android app opens the room, at a cold start with only the 1:1 row of its address listed", async () => {
        const { transport, backend } = await fakeBackend();
        const store = new Store(backend);
        const open = vi.spyOn(store, 'openChat').mockResolvedValue();
        let pending = JSON.stringify({ acc: WORK, jid: `${ROOM}?join` });
        const shell = fakeAndroidShell({
            takeActivation: () => {
                const was = pending;
                pending = '';
                return was;
            },
        });
        const activate = (acc: string, jid: string) => notifications?.activate(acc, jid);
        const notifications = store.feature('notifications', (s) => new Notifications(s, new AndroidNotifier(shell, activate), () => false));
        const begun = store.begin();
        transport.answer('storage', 'status', 'plaintext');
        await flush();
        transport.answerSettings();
        await flush();
        transport.answer('audio', 'engine', 'native');
        await flush();
        transport.answer('account', 'list', [ANN, WORK]);
        await flush();
        answerLists(transport, { [ANN]: [], [WORK]: [chatRow({ jid: ROOM, groupchat: false })] });
        transport.answer('roster', 'get', []);
        await flush();
        transport.answer('calls', 'list', []);
        await begun;
        await flush();
        expect(open.mock.calls).toEqual([[`${ROOM}?join`, WORK]]);
        delete androidCallbacks().__anotherActivate;
    });

    // The Fable push review K1 (2026-12-04): a tap on the chat already open
    // kept the window a paused page held, from before the messages the
    // notice is for. It is read again.
    it("reads the chat already open again on a notice's tap, and no other", async () => {
        const { store, notifications, transport } = await wired({ [ANN]: [], [WORK]: [chatRow({ jid: MIRA }), chatRow({ jid: `${ROOM}?join`, groupchat: true })] });
        void store.openChat(`${ROOM}?join`, WORK);
        await flush();
        const open = vi.spyOn(store, 'openChat').mockResolvedValue();
        const reread = vi.spyOn(store.history, 'reread').mockImplementation(() => undefined);
        notifications.activate(WORK, ROOM);
        await flush();
        expect(open).toHaveBeenLastCalledWith(`${ROOM}?join`, WORK);
        expect(reread).toHaveBeenCalledTimes(1);
        notifications.activate(WORK, MIRA);
        transport.answer('bookmarks', 'get', []);
        await flush();
        expect(open).toHaveBeenLastCalledWith(MIRA, WORK);
        expect(reread).toHaveBeenCalledTimes(1);
    });

    it("a notice's tap that started the Android app is carried out, though the notifier is made inside the Notifications' own making (boot.ts)", async () => {
        const { transport, backend } = await fakeBackend();
        const store = new Store(backend);
        const open = vi.spyOn(store, 'openChat').mockResolvedValue();
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        let pending = JSON.stringify({ acc: WORK, jid: ROOM });
        const shell = fakeAndroidShell({
            takeActivation: () => {
                const was = pending;
                pending = '';
                return was;
            },
        });
        // As boot.ts wires it: the click goes to the feature being made.
        const activate = (acc: string, jid: string) => notifications?.activate(acc, jid);
        const notifications = store.feature('notifications', (s) => new Notifications(s, new AndroidNotifier(shell, activate), () => false));
        const begun = store.begin();
        transport.answer('storage', 'status', 'plaintext');
        await flush();
        transport.answerSettings();
        await flush();
        transport.answer('audio', 'engine', 'native');
        await flush();
        transport.answer('account', 'list', [ANN, WORK]);
        await flush();
        answerLists(transport, { [ANN]: [], [WORK]: [chatRow({ jid: `${ROOM}?join`, groupchat: true })] });
        transport.answer('roster', 'get', []);
        await flush();
        transport.answer('calls', 'list', []);
        await begun;
        expect(warn).not.toHaveBeenCalledWith('anotherim: the activation could not be read', expect.anything());
        expect(open.mock.calls).toEqual([[`${ROOM}?join`, WORK]]);
        delete androidCallbacks().__anotherActivate;
    });

    it('a tap the running page heard is taken from the shell, so a reloaded page does not carry it out again', () => {
        let pending = '';
        const shell = fakeAndroidShell({
            takeActivation: () => {
                const was = pending;
                pending = '';
                return was;
            },
        });
        const opened: string[][] = [];
        new AndroidNotifier(shell, (acc, jid) => void opened.push([acc, jid]));
        // MainActivity keeps the tap for a page not up yet and tells a running one.
        pending = JSON.stringify({ acc: WORK, jid: ROOM });
        androidCallbacks().__anotherActivate!(WORK, ROOM);
        expect(opened).toEqual([[WORK, ROOM]]);
        expect(pending).toBe('');
        delete androidCallbacks().__anotherActivate;
    });

    it("a notice's tap waiting for the messages to open wins over the chat that was open when the phone locked", async () => {
        const { transport, backend } = await fakeBackend();
        const store = new Store(backend);
        const open = vi.spyOn(store, 'openChat').mockResolvedValue();
        const notifications = new Notifications(store, new Recorder(), () => false);
        sessionStorage.setItem(LOCK_CHAT, JSON.stringify({ acc: WORK, jid: MIRA }));
        const off = reopenLockChat(store, (acc, jid) => notifications.reopen(acc, jid));
        const begun = store.begin();
        notifications.activate(WORK, ROOM);
        transport.answer('storage', 'status', 'plaintext');
        await flush();
        transport.answerSettings();
        await flush();
        transport.answer('audio', 'engine', 'native');
        await flush();
        transport.answer('account', 'list', [ANN, WORK]);
        await flush();
        answerLists(transport, { [ANN]: [], [WORK]: [chatRow({ jid: MIRA }), chatRow({ jid: `${ROOM}?join`, groupchat: true })] });
        transport.answer('roster', 'get', []);
        await flush();
        transport.answer('calls', 'list', []);
        await begun;
        off();
        expect(open.mock.calls).toEqual([[`${ROOM}?join`, WORK]]);
    });

    it('a tap that started the app waits for the accounts and the chat list, then opens the row on its account', async () => {
        const { transport, backend } = await fakeBackend();
        const store = new Store(backend);
        const open = vi.spyOn(store, 'openChat').mockResolvedValue();
        const notifications = new Notifications(store, new Recorder(), () => false);
        const begun = store.begin();
        // The Android shell hands the tap over as soon as the page asks (AndroidNotifier's constructor), before anything is in.
        notifications.activate(WORK, ROOM);
        transport.answer('storage', 'status', 'plaintext');
        await flush();
        transport.answerSettings();
        await flush();
        transport.answer('audio', 'engine', 'native');
        await flush();
        expect(open).not.toHaveBeenCalled();
        transport.answer('account', 'list', [ANN, WORK]);
        await flush();
        // The accounts are in, the chat list is not: the row cannot be placed yet.
        expect(open).not.toHaveBeenCalled();
        answerLists(transport, { [ANN]: [], [WORK]: [chatRow({ jid: `${ROOM}?join`, groupchat: true })] });
        transport.answer('roster', 'get', []);
        await flush();
        transport.answer('calls', 'list', []);
        await begun;
        expect(open).toHaveBeenCalledTimes(1);
        expect(open).toHaveBeenCalledWith(`${ROOM}?join`, WORK);
    });

    it('a second tap while the first waits replaces it', async () => {
        const { transport, backend } = await fakeBackend();
        const store = new Store(backend);
        const open = vi.spyOn(store, 'openChat').mockResolvedValue();
        const notifications = new Notifications(store, new Recorder(), () => false);
        const begun = store.begin();
        notifications.activate(WORK, ROOM);
        notifications.activate(WORK, MIRA);
        transport.answer('storage', 'status', 'plaintext');
        await flush();
        transport.answerSettings();
        await flush();
        transport.answer('audio', 'engine', 'native');
        await flush();
        transport.answer('account', 'list', [ANN, WORK]);
        await flush();
        answerLists(transport, { [ANN]: [], [WORK]: [] });
        transport.answer('roster', 'get', []);
        await flush();
        transport.answer('calls', 'list', []);
        await begun;
        transport.answer('bookmarks', 'get', []);
        await flush();
        expect(open.mock.calls).toEqual([[MIRA, WORK]]);
    });
});

/** A `Notification` the test can count and click. */
class FakeNotification {
    static permission: NotificationPermission = 'granted';
    static made: FakeNotification[] = [];
    closed = false;
    onclick: (() => void) | null = null;
    constructor(
        public title: string,
        public options: NotificationOptions & { renotify?: boolean },
    ) {
        FakeNotification.made.push(this);
    }
    close() {
        this.closed = true;
    }
}

/** A service worker registration whose notices are kept by tag. */
function fakeRegistration() {
    const shown: Array<{ title: string; options: NotificationOptions; close: () => void; closed: boolean }> = [];
    return {
        shown,
        reg: {
            showNotification: vi.fn(async (title: string, options: NotificationOptions) => {
                const n = { title, options, closed: false, close: () => (n.closed = true) };
                shown.push(n);
            }),
            getNotifications: vi.fn(async (filter?: { tag?: string }) =>
                shown.filter((n) => !n.closed && (!filter?.tag || n.options.tag === filter.tag)),
            ),
        },
    };
}

function withWorker(getRegistration: () => Promise<unknown>) {
    Object.defineProperty(navigator, 'serviceWorker', { value: { getRegistration }, configurable: true });
}

const alert = (over: Partial<Alert> = {}): Alert => ({ acc: ANN, jid: MIRA, title: 'Mira', body: 'hi', unread: 1, mention: false, ...over });

describe('WebNotifier', () => {
    beforeEach(() => {
        FakeNotification.permission = 'granted';
        FakeNotification.made = [];
        vi.stubGlobal('Notification', FakeNotification);
    });

    afterEach(() => {
        vi.unstubAllGlobals();
        delete (navigator as { serviceWorker?: unknown }).serviceWorker;
    });

    it('is ready only once the browser granted notifications', () => {
        const web = new WebNotifier(() => undefined);
        expect(web.ready()).toBe(true);
        FakeNotification.permission = 'default';
        expect(web.ready()).toBe(false);
        FakeNotification.permission = 'denied';
        expect(web.ready()).toBe(false);
        vi.stubGlobal('Notification', undefined);
        expect(web.ready()).toBe(false);
    });

    it("takes down all of a logged-out account's notices, a push's of an earlier page too, and no other's", async () => {
        const close = vi.fn();
        const tags = [keyFor(ANN, MIRA), `${keyFor(ANN, MIRA)}\u001fcall`, keyFor(ANN, '*'), keyFor(WORK, MIRA)];
        const reg = { getNotifications: async () => tags.map((tag) => ({ tag, close: () => close(tag) })) };
        Object.defineProperty(navigator, 'serviceWorker', { value: { getRegistrations: async () => [reg] }, configurable: true });
        new WebNotifier(() => undefined).withdrawAccount(ANN);
        await flush();
        expect(close.mock.calls.map(([t]) => t)).toEqual(tags.slice(0, 3));
    });

    it('without a worker, shows one notice per chat, replacing the last, and a click opens that chat', async () => {
        const opened: Array<[string, string]> = [];
        const focus = vi.spyOn(window, 'focus').mockImplementation(() => undefined);
        const web = new WebNotifier((acc, jid) => void opened.push([acc, jid]));
        const key = keyFor(ANN, MIRA);
        web.show(key, alert());
        await flush();
        web.show(key, alert({ title: 'Mira (2)', body: 'again' }));
        await flush();
        const [first, second] = FakeNotification.made;
        expect(first!.closed).toBe(true);
        expect(second!.title).toBe('Mira (2)');
        expect(second!.options).toMatchObject({ body: 'again', tag: key, renotify: true, data: { acc: ANN, jid: MIRA } });
        second!.onclick!();
        expect(focus).toHaveBeenCalled();
        expect(second!.closed).toBe(true);
        expect(opened).toEqual([[ANN, MIRA]]);
    });

    it('shows a message sent quietly, or a quiet notice, with the browser\'s silent and no renotify', async () => {
        const { reg, shown } = fakeRegistration();
        withWorker(async () => reg);
        const web = new WebNotifier(() => undefined);
        web.show(keyFor(ANN, MIRA), alert({ silent: true }));
        web.show(keyFor(ANN, ROOM), alert({ jid: ROOM }), true);
        web.show(keyFor(WORK, MIRA), alert({ acc: WORK }));
        await flush();
        expect(shown.map((n) => [n.options.tag, n.options.silent, (n.options as { renotify?: boolean }).renotify])).toEqual([
            [keyFor(ANN, MIRA), true, false],
            [keyFor(ANN, ROOM), true, false],
            [keyFor(WORK, MIRA), false, true],
        ]);
    });

    it("with a worker, shows through the registration, whose click the worker handles", async () => {
        const { reg, shown } = fakeRegistration();
        withWorker(async () => reg);
        const web = new WebNotifier(() => undefined);
        web.show(keyFor(WORK, MIRA), alert({ acc: WORK }));
        await flush();
        expect(FakeNotification.made).toHaveLength(0);
        expect(shown.map((n) => [n.title, n.options.tag, n.options.data])).toEqual([['Mira', keyFor(WORK, MIRA), { acc: WORK, jid: MIRA }]]);
    });

    describe('a notice still being put up', () => {
        /** A browser lists a notice only once it is up (its icon fetched), in the place of the last of its tag. */
        const slow = () => {
            const { reg, shown } = fakeRegistration();
            const put = reg.showNotification.getMockImplementation()!;
            const waiting: Array<() => void> = [];
            reg.showNotification.mockImplementation(async (title, options) => {
                await new Promise<void>((up) => void waiting.push(up));
                for (const n of shown) if (n.options.tag === options.tag) n.close();
                await put(title, options);
            });
            withWorker(async () => reg);
            const left = () => shown.filter((n) => !n.closed).map((n) => n.options.body);
            return { left, up: async () => (waiting.shift()!(), await flush()) };
        };
        const key = keyFor(ANN, MIRA);

        it('goes once it is up when its chat was read meanwhile', async () => {
            const { left, up } = slow();
            const web = new WebNotifier(() => undefined);
            web.show(key, alert());
            await flush();
            web.withdraw(key);
            await flush();
            await up();
            expect(left()).toEqual([]);
        });

        it('goes with a logged-out account', async () => {
            const { left, up } = slow();
            const web = new WebNotifier(() => undefined);
            web.show(key, alert());
            await flush();
            web.withdrawAccount(ANN);
            await flush();
            await up();
            expect(left()).toEqual([]);
        });

        it('one shown after the read stays', async () => {
            const { left, up } = slow();
            const web = new WebNotifier(() => undefined);
            web.show(key, alert());
            await flush();
            web.withdraw(key);
            web.show(key, alert({ body: 'later' }));
            await flush();
            await up();
            await up();
            expect(left()).toEqual(['later']);
        });
    });

    it('falls back to the constructor when the worker cannot be asked', async () => {
        withWorker(async () => {
            throw new Error('insecure');
        });
        const web = new WebNotifier(() => undefined);
        web.show(keyFor(ANN, MIRA), alert());
        await flush();
        expect(FakeNotification.made).toHaveLength(1);
    });

    it("withdraws a chat's notice wherever it was shown: its own and the worker's by tag", async () => {
        const { reg, shown } = fakeRegistration();
        const web = new WebNotifier(() => undefined);
        web.show(keyFor(ANN, MIRA), alert());
        await flush();
        withWorker(async () => reg);
        web.show(keyFor(ANN, ROOM), alert({ jid: ROOM }));
        web.show(keyFor(WORK, MIRA), alert({ acc: WORK }));
        await flush();
        web.withdraw(keyFor(ANN, MIRA));
        web.withdraw(keyFor(ANN, ROOM));
        await flush();
        expect(FakeNotification.made[0]!.closed).toBe(true);
        expect(shown.map((n) => [n.options.tag, n.closed])).toEqual([
            [keyFor(ANN, ROOM), true],
            [keyFor(WORK, MIRA), false],
        ]);
    });
});

describe('TauriNotifier', () => {
    const g = globalThis as { __TAURI_INTERNALS__?: unknown };
    /** What the shell was asked, as [command, args]. */
    const asked = (cmd?: string) => invoke.mock.calls.filter(([c]) => !cmd || c === cmd).map(([c, a]) => [c, a]);

    beforeEach(() => {
        invoke.mockReset();
        invoke.mockImplementation(async () => undefined);
        g.__TAURI_INTERNALS__ = { invoke };
        shell.activated = null;
        shell.unsent = null;
    });

    afterEach(() => {
        delete g.__TAURI_INTERNALS__;
    });

    it("shows and withdraws through the shell's commands, and is always ready", async () => {
        const tauri = new TauriNotifier(() => undefined);
        expect(tauri.ready()).toBe(true);
        tauri.show(keyFor(ANN, MIRA), alert());
        tauri.withdraw(keyFor(ANN, MIRA));
        // The shell's API is imported on first use: wait for it, not for a
        // count of ticks (a coverage run is slower).
        await vi.waitFor(() =>
            expect(asked()).toEqual([
                ['notify_show', { key: keyFor(ANN, MIRA), title: 'Mira', body: 'hi', icon: null, acc: ANN, jid: MIRA }],
                ['notify_withdraw', { key: keyFor(ANN, MIRA) }],
            ]), WAIT,
        );
    });

    it('asks the shell for a silent notice for a message sent quietly, or a quiet one', async () => {
        const tauri = new TauriNotifier(() => undefined);
        tauri.show(keyFor(ANN, MIRA), alert({ silent: true }));
        tauri.show(keyFor(ANN, ROOM), alert({ jid: ROOM }), true);
        await vi.waitFor(() =>
            expect(asked('notify_show')).toEqual([
                ['notify_show', { key: keyFor(ANN, MIRA), title: 'Mira', body: 'hi', icon: null, silent: true, acc: ANN, jid: MIRA }],
                ['notify_show', { key: keyFor(ANN, ROOM), title: 'Mira', body: 'hi', icon: null, silent: true, acc: ANN, jid: ROOM }],
            ]), WAIT,
        );
    });

    it('opens the chat whose notice the shell says was activated, and nothing for one withdrawn', async () => {
        const opened: Array<[string, string]> = [];
        const tauri = new TauriNotifier((acc, jid) => void opened.push([acc, jid]));
        await flush();
        tauri.show(keyFor(WORK, MIRA), alert({ acc: WORK }));
        tauri.show(keyFor(ANN, ROOM), alert({ jid: ROOM }));
        shell.activated!({ payload: { key: keyFor(WORK, MIRA) } });
        tauri.withdraw(keyFor(ANN, ROOM));
        shell.activated!({ payload: { key: keyFor(ANN, ROOM) } });
        shell.activated!({ payload: { key: 'never shown' } });
        expect(opened).toEqual([[WORK, MIRA]]);
        for (let i = 0; i < 5; i++) await flush();
    });

    it("hands the Mac shell the sound, the message id, the actions and the ids, and answers no sound of the page's when the notice sounded (macos-2)", async () => {
        // The Mac shell answers false: its notice carried the sound.
        invoke.mockImplementation(async (cmd: string) => (cmd === 'notify_show' ? false : undefined));
        const tauri = new TauriNotifier(() => undefined);
        const plays = await tauri.show(keyFor(ANN, MIRA), alert({ sound: 'chime', row: 'm1700000000000000', ids: ['m1', 'A1'] }));
        expect(plays).toBe(false);
        expect(asked('notify_show')).toEqual([
            ['notify_show', { key: keyFor(ANN, MIRA), title: 'Mira', body: 'hi', icon: null, sound: 'chime', acc: ANN, jid: MIRA, row: 'm1700000000000000', actions: true, ids: ['m1', 'A1'] }],
        ]);
        // A sealed notice has no actions; a quiet one no sound; a shell that answers nothing did not sound, so the page's plays.
        invoke.mockImplementation(async () => undefined);
        expect(await tauri.show(keyFor(ANN, ROOM), alert({ jid: ROOM, sealed: true, row: 'm5', sound: 'chime' }), true)).toBe(true);
        expect(asked('notify_show').at(-1)).toEqual(['notify_show', { key: keyFor(ANN, ROOM), title: 'Mira', body: 'hi', icon: null, silent: true, acc: ANN, jid: ROOM, row: 'm5', actions: false }]);
    });

    it("opens the chat a notice the page never posted names (the Mac shell's own, macos-8)", async () => {
        const opened: Array<[string, string]> = [];
        new TauriNotifier((acc, jid) => void opened.push([acc, jid]));
        await flush();
        shell.activated!({ payload: { key: keyFor(ANN, MIRA), acc: ANN, jid: MIRA } });
        shell.activated!({ payload: { key: 'another.im\u001fsummary', acc: '', jid: '' } });
        expect(opened).toEqual([[ANN, MIRA]]);
    });

    it("hands the page a reply the Mac shell could not send, by its chat (D-4)", async () => {
        const unsent: Array<[string, string, string, string]> = [];
        new TauriNotifier(() => undefined, () => undefined, (acc, jid, text, why) => void unsent.push([acc, jid, text, why]));
        await vi.waitFor(() => expect(shell.unsent).not.toBeNull(), WAIT);
        shell.unsent!({ payload: { acc: ANN, jid: MIRA, text: 'on my way', why: 'storage is locked' } });
        shell.unsent!({ payload: { acc: ANN, jid: MIRA, text: '', why: 'x' } });
        expect(unsent).toEqual([[ANN, MIRA, 'on my way', 'storage is locked']]);
    });

    it('takes a failing command as a warning only', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        const tauri = new TauriNotifier(() => undefined);
        invoke.mockRejectedValueOnce(new Error('no bus'));
        tauri.show(keyFor(ANN, MIRA), alert());
        await vi.waitFor(() => expect(warn).toHaveBeenCalledWith('anotherim: notify_show failed', expect.any(Error)), WAIT);
        warn.mockRestore();
    });
});

describe('keyFor: the notice key the shells and the worker share', () => {
    it('lower-cases the account and the chat, as mod_apush writes them, and keeps a room PM\'s nick', () => {
        expect(keyFor('Ann@Another.IM', 'Bob@Example.ORG')).toBe('ann@another.im\u001fbob@example.org');
        expect(keyFor('Ann@Another.IM', 'Lobby@Rooms.Example.org/Mira K')).toBe('ann@another.im\u001flobby@rooms.example.org/Mira K');
        expect(keyFor('ann@another.im', 'bob@example.org')).toBe(keyFor('ANN@another.im', 'bob@EXAMPLE.org'));
    });

    it("an upper-case account's live notice replaces and withdraws by the push's key", async () => {
        const UPPER = 'Ann@Work.Example';
        const { transport, n } = await wired({ [ANN]: [], [UPPER]: [] });
        transport.event('notify', 'Notify', { acc: UPPER, jid: 'Mira@Example.net', nick: 'Mira', body: 'hi', unread: 1 });
        expect(n.shown.map(([k]) => k)).toEqual(['ann@work.example\u001fmira@example.net']);
        transport.event('message', 'OwnRead', { acc: UPPER, jid: 'Mira@Example.net' });
        expect(n.withdrawn).toEqual(['ann@work.example\u001fmira@example.net']);
    });
});

// macos-2: a notice that carries its own sound (the Mac's) plays none of the page's.
describe("the notice's own sound", () => {
    class Sounding extends Recorder {
        /** The notifier's answer: whether the page's sound plays (false: the notice sounded). */
        answer = false;
        override show(key: string, a: Alert): void | Promise<boolean> {
            super.show(key, a);
            return Promise.resolve(this.answer);
        }
    }

    it('names the chosen sound to the notifier and plays its own only when the notice did not sound', async () => {
        const seeded = await seededStore({ [ANN]: [], [WORK]: [] });
        const n = new Sounding();
        let plays = 0;
        new Notifications(seeded.store, n, () => false, { sound: () => void plays++ });
        seeded.store.settings.set('notify_sound_name', 'bell');
        seeded.transport.event('notify', 'Notify', { acc: ANN, jid: MIRA, nick: 'Mira', body: 'one', unread: 1, timestamp: 42, message_id: 'm42' });
        await flush();
        expect(n.shown[0]![1]).toMatchObject({ sound: 'bell', row: 'm42' });
        expect(plays).toBe(0);
        n.answer = true;
        seeded.transport.event('notify', 'Notify', { acc: ANN, jid: MIRA, nick: 'Mira', body: 'two', unread: 2 });
        await flush();
        expect(plays).toBe(1);
        expect(n.shown[1]![1].row).toBeUndefined();
        // Sound off in Settings: no sound named, none played.
        seeded.store.settings.set('notify_sound', '0');
        seeded.transport.event('notify', 'Notify', { acc: ANN, jid: MIRA, nick: 'Mira', body: 'three', unread: 3 });
        await flush();
        expect(n.shown[2]![1].sound).toBeUndefined();
        expect(plays).toBe(1);
    });

    it("plays the page's sound at once for a notifier that answers nothing", async () => {
        const seeded = await seededStore({ [ANN]: [], [WORK]: [] });
        const n = new Recorder();
        let plays = 0;
        new Notifications(seeded.store, n, () => false, { sound: () => void plays++ });
        seeded.transport.event('notify', 'Notify', { acc: ANN, jid: MIRA, nick: 'Mira', body: 'one', unread: 1 });
        expect(plays).toBe(1);
    });
});

// #40: the notice plays the sound Settings chose, read at each play.
describe('the notice sound', () => {
    const played: string[] = [];
    const made: string[] = [];
    beforeEach(() => {
        played.length = 0;
        made.length = 0;
        vi.stubGlobal(
            'Audio',
            class {
                currentTime = 0;
                constructor(readonly src: string) {
                    made.push(src);
                }
                play() {
                    played.push(this.src);
                    return Promise.resolve();
                }
            },
        );
    });
    afterEach(() => vi.unstubAllGlobals());

    it('follows the preference at play time, the rising pair by default', async () => {
        const { store } = await seededStore({ [ANN]: [] });
        const play = chosenNoticeSound(store);
        play();
        store.settings.set('notify_sound_name', 'drop');
        play();
        play();
        store.settings.set('notify_sound_name', 'rising-pair');
        play();
        expect(played).toEqual(['/sounds/notification.wav', '/sounds/drop.wav', '/sounds/drop.wav', '/sounds/notification.wav']);
        // One player per file, kept.
        expect(made).toEqual(['/sounds/notification.wav', '/sounds/drop.wav']);
    });

    it('falls back to the default for a name not on offer', async () => {
        const { store } = await seededStore({ [ANN]: [] });
        store.settings.set('notify_sound_name', 'kazoo');
        expect(noticeSoundName(store)).toBe('rising-pair');
        chosenNoticeSound(store)();
        expect(played).toEqual(['/sounds/notification.wav']);
    });

    it("keeps the chat's soft pop whatever the notices play", async () => {
        const { store } = await seededStore({ [ANN]: [] });
        store.settings.set('notify_sound_name', 'bell');
        chatSound()();
        expect(played).toEqual(['/sounds/message.wav']);
    });
});
