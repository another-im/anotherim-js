// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Notifications } from '../src/state/notifications.js';
import { Store } from '../src/state/store.js';
import { reopenLockChat, LOCK_CHAT } from '../src/state/device-lock.js';
import { FIRST_PAINT_HOLD_MS, firstPaint } from '../src/state/first-paint.js';
import { answerLists, chatRow, seededStore } from './seeded-store.js';
import { fakeBackend, flush } from './fake-transport.js';
import type { Alert, Notifier } from '../src/state/notifications.js';

/*
 * A reopen drawn once (the owner's calm reopen, 2026-12-17): the page
 * reloaded at the lock, or started, asks for what libtacky has stored once,
 * draws nothing again for an answer that changed nothing, brings the chat
 * kept from the lock back at once, and keeps the start screen over the
 * panes until their first picture is whole (state/first-paint.ts).
 */

const ANN = 'ann@another.im';
const WORK = 'ann@work.example';
const MIRA = 'mira@example.net';

class Recorder implements Notifier {
    shown: Alert[] = [];
    ready() {
        return true;
    }
    show(_key: string, alert: Alert) {
        this.shown.push(alert);
    }
    withdraw() {}
}

afterEach(() => {
    sessionStorage.clear();
    vi.useRealTimers();
});

describe('a reopen asks once and draws once', () => {
    it("an account's <Added> for an account listed already reads nothing again", async () => {
        const { transport, store } = await seededStore({ [ANN]: [chatRow({ jid: MIRA })] });
        transport.event('account', 'Added', { acc: ANN });
        await flush();
        expect(transport.calls('account', 'list').filter(([a]) => !a.enabled)).toHaveLength(0);
        expect(transport.calls('chatlist', 'get')).toHaveLength(0);
        expect(store.state.chats.map((c) => c.jid)).toEqual([MIRA]);
        // A new account is read as ever.
        transport.event('account', 'Added', { acc: WORK });
        await flush();
        expect(transport.calls('account', 'list').filter(([a]) => !a.enabled)).toHaveLength(1);
    });

    it('<Added> told for each account while their list is out asks for it once', async () => {
        const { transport, backend } = await fakeBackend();
        const store = new Store(backend);
        const begun = store.begin();
        transport.answer('storage', 'status', 'plaintext');
        await flush();
        transport.answerSettings();
        await flush();
        transport.answer('audio', 'engine', 'native');
        await flush();
        // The backend builds its clients as the page asks: each account said, before the list's answer.
        transport.event('account', 'Added', { acc: ANN });
        transport.event('account', 'Added', { acc: WORK });
        await flush();
        transport.answer('account', 'list', [ANN, WORK]);
        await flush();
        answerLists(transport, { [ANN]: [], [WORK]: [] });
        transport.answer('roster', 'get', []);
        await flush();
        transport.answer('calls', 'list', []);
        await begun;
        expect(transport.calls('account', 'list').filter(([a]) => !a.enabled)).toHaveLength(1);
        expect(transport.calls('chatlist', 'get')).toHaveLength(2);
    });

    it('a chat list or roster read again with nothing changed is no new state', async () => {
        const rows = [chatRow({ jid: MIRA, last_activity: 5 }), chatRow({ jid: 'bob@example.net', last_activity: 3 })];
        const { transport, store } = await seededStore({ [ANN]: rows });
        const held = store.state.chats;
        let patches = 0;
        store.subscribe(() => patches++);
        // The same rows, in another order.
        const again = store.refreshChats(ANN);
        answerLists(transport, { [ANN]: [...rows].reverse().map((r) => ({ ...r })) });
        await again;
        expect(patches).toBe(0);
        expect(store.state.chats).toBe(held);
        // A changed row is drawn.
        transport.sent = [];
        const changed = store.refreshChats(ANN);
        answerLists(transport, { [ANN]: [{ ...rows[0]!, unread: 2 }, rows[1]!] });
        await changed;
        expect(patches).toBeGreaterThan(0);
        expect(store.state.chats.find((c) => c.jid === MIRA)?.unread).toBe(2);
    });
});

describe('the chat kept from the lock', () => {
    it('opens as soon as its row is listed, with no wait for the bookmarks', async () => {
        const { transport, backend } = await fakeBackend();
        const store = new Store(backend);
        const open = vi.spyOn(store, 'openChat').mockResolvedValue();
        const notifications = new Notifications(store, new Recorder(), () => false);
        sessionStorage.setItem(LOCK_CHAT, JSON.stringify({ acc: WORK, jid: MIRA }));
        const off = reopenLockChat(store, (acc, jid) => notifications.reopen(acc, jid));
        const begun = store.begin();
        transport.answer('storage', 'status', 'plaintext');
        await flush();
        transport.answerSettings();
        await flush();
        transport.answer('audio', 'engine', 'native');
        await flush();
        transport.answer('account', 'list', [ANN, WORK]);
        await flush();
        expect(open).not.toHaveBeenCalled();
        answerLists(transport, { [ANN]: [], [WORK]: [chatRow({ jid: MIRA })] });
        await flush();
        // Opened on its row's account, the bookmarks never answered.
        expect(open.mock.calls).toEqual([[MIRA, WORK]]);
        transport.answer('roster', 'get', []);
        await flush();
        transport.answer('calls', 'list', []);
        await begun;
        off();
    });
});

describe("the chats' first picture (state/first-paint.ts)", () => {
    it('is held until the chat list of the account in front is in', async () => {
        const { transport, backend } = await fakeBackend();
        const store = new Store(backend);
        const paint = firstPaint(store);
        let ended = 0;
        paint.subscribe(() => ended++);
        const begun = store.begin();
        transport.answer('storage', 'status', 'plaintext');
        await flush();
        transport.answerSettings();
        await flush();
        transport.answer('audio', 'engine', 'native');
        await flush();
        transport.answer('account', 'list', [ANN]);
        await flush();
        expect(paint.held).toBe(true);
        answerLists(transport, { [ANN]: [chatRow({ jid: MIRA })] });
        transport.answer('roster', 'get', []);
        await flush();
        transport.answer('calls', 'list', []);
        await begun;
        await vi.waitFor(() => expect(paint.held).toBe(false));
        expect(ended).toBe(1);
    });

    it('with the lock chat being opened again, until its first page is in', async () => {
        const { transport, backend } = await fakeBackend();
        const store = new Store(backend);
        const paint = firstPaint(store);
        sessionStorage.setItem(LOCK_CHAT, JSON.stringify({ acc: ANN, jid: MIRA }));
        const notifications = new Notifications(store, new Recorder(), () => false);
        const off = reopenLockChat(store, (acc, jid) => notifications.reopen(acc, jid));
        const begun = store.begin();
        transport.answer('storage', 'status', 'plaintext');
        await flush();
        transport.answerSettings();
        await flush();
        transport.answer('audio', 'engine', 'native');
        await flush();
        transport.answer('account', 'list', [ANN]);
        await flush();
        answerLists(transport, { [ANN]: [chatRow({ jid: MIRA })] });
        transport.answer('roster', 'get', []);
        await flush();
        transport.answer('calls', 'list', []);
        await begun;
        await flush();
        // The list is in and the chat open: its page is not.
        expect(store.state.openChat).toBe(MIRA);
        expect(paint.held).toBe(true);
        transport.answer('message', 'history', [{ timestamp: 10, is_outgoing: false, from_jid: MIRA, content: { type: 'text', body: 'hi' } } as never]);
        await vi.waitFor(() => expect(paint.held).toBe(false));
        off();
    });

    it('is never held longer than FIRST_PAINT_HOLD_MS once the messages are open', async () => {
        const { transport, backend } = await fakeBackend();
        const store = new Store(backend);
        const paint = firstPaint(store);
        const begun = store.begin();
        transport.answer('storage', 'status', 'plaintext');
        await flush();
        transport.answerSettings();
        await flush();
        transport.answer('audio', 'engine', 'native');
        await flush();
        vi.useFakeTimers();
        transport.answer('account', 'list', [ANN]);
        await vi.advanceTimersByTimeAsync(0);
        // The chat list never answers.
        expect(paint.held).toBe(true);
        await vi.advanceTimersByTimeAsync(FIRST_PAINT_HOLD_MS);
        expect(paint.held).toBe(false);
        vi.useRealTimers();
        answerLists(transport, { [ANN]: [] });
        transport.answer('roster', 'get', []);
        await flush();
        transport.answer('calls', 'list', []);
        await begun;
    });

    it('is not held with no account (the welcome) or behind the gate', async () => {
        const { transport, backend } = await fakeBackend();
        const store = new Store(backend);
        const paint = firstPaint(store);
        const begun = store.begin();
        transport.answer('storage', 'status', 'plaintext');
        await flush();
        transport.answerSettings();
        await flush();
        transport.answer('audio', 'engine', 'native');
        await flush();
        transport.answer('account', 'list', []);
        await begun;
        await vi.waitFor(() => expect(paint.held).toBe(false));
    });
});
