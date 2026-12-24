// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ChatEntry } from '../src/protocol/model.js';
import { DeviceLock } from '../src/state/device-lock.js';
import { LAST_PRESENCE_KEY, LastPresence, SETTLE_MAX_MS, SETTLE_QUIET_MS, keepLastPresence, takeLastPresence } from '../src/state/last-presence.js';
import type { AimChatList } from '../src/views/chat-list.js';
import '../src/views/chat-list.js';
import { flush } from './fake-transport.js';
import { answerLists, chatRow, seededStore } from './seeded-store.js';

/*
 * The last known presence over a session not sure of it yet (the Android
 * report of 2026-11-03: after the screen came on, every contact read offline
 * until a fresh bind's presence flood was through; state/last-presence.ts).
 */

const ANN = 'ann@another.im';
const MIRA = 'mira@example.net';
const BOB = 'bob@example.net';
const ROOM = 'lobby@rooms.example.net';

const row = (store: { state: { chats: ChatEntry[] } }, jid: string) => store.state.chats.find((c) => c.jid === jid)!;

afterEach(() => {
    vi.useRealTimers();
    sessionStorage.clear();
});

describe('LastPresence', () => {
    it('holds a contact’s presence while the account is not connected, and lets it go once a connected session settles', () => {
        vi.useFakeTimers();
        const settled: string[] = [];
        const lp = new LastPresence((acc) => settled.push(acc));
        expect(lp.unsure(ANN)).toBe(true);
        expect(lp.take(ANN, chatRow({ jid: MIRA, presence: 'away', idle_since: 7 }))).toMatchObject({ presence: 'away' });
        lp.conn(ANN, 'connecting');
        const held = lp.take(ANN, chatRow({ jid: MIRA, presence: '' }));
        expect(held).toMatchObject({ presence: 'away', idle_since: 7, presence_stale: true });
        // A contact never seen has nothing to keep.
        expect(lp.take(ANN, chatRow({ jid: BOB, presence: '' }))).toMatchObject({ presence: '' });
        expect(lp.take(ANN, chatRow({ jid: BOB })).presence_stale).toBeUndefined();

        lp.conn(ANN, 'connected');
        expect(lp.unsure(ANN)).toBe(true);
        // The flood is still coming in: no settle while presence keeps arriving.
        vi.advanceTimersByTime(SETTLE_QUIET_MS - 100);
        lp.heard(ANN);
        vi.advanceTimersByTime(SETTLE_QUIET_MS - 100);
        expect(settled).toEqual([]);
        expect(lp.take(ANN, chatRow({ jid: MIRA, presence: '' })).presence_stale).toBe(true);
        vi.advanceTimersByTime(200);
        expect(settled).toEqual([ANN]);
        expect(lp.unsure(ANN)).toBe(false);
        // Sure now: no presence is offline, and the stale rows are taken down.
        expect(lp.settle(ANN, [held])).toEqual([{ ...held, presence: '', idle_since: 0, presence_stale: false }]);
        expect(lp.take(ANN, chatRow({ jid: MIRA, presence: '' })).presence).toBe('');
        expect(lp.settle(ANN, [chatRow({ jid: MIRA, presence: '' })])).toBeNull();
    });

    it('settles a connected session by SETTLE_MAX_MS however long the flood goes on', () => {
        vi.useFakeTimers();
        const settled: string[] = [];
        const lp = new LastPresence((acc) => settled.push(acc));
        lp.conn(ANN, 'connected');
        for (let t = 0; t < SETTLE_MAX_MS; t += 500) {
            lp.heard(ANN);
            vi.advanceTimersByTime(500);
        }
        expect(settled).toEqual([ANN]);
    });

    it('starts over at the next connect, and takes a fresh presence as the truth', () => {
        vi.useFakeTimers();
        const lp = new LastPresence(() => undefined);
        lp.conn(ANN, 'connected');
        lp.take(ANN, chatRow({ jid: MIRA, presence: 'dnd' }));
        vi.advanceTimersByTime(SETTLE_QUIET_MS);
        expect(lp.unsure(ANN)).toBe(false);
        lp.conn(ANN, 'waiting');
        expect(lp.unsure(ANN)).toBe(true);
        expect(lp.take(ANN, chatRow({ jid: MIRA, presence: '' }))).toMatchObject({ presence: 'dnd', presence_stale: true });
        lp.conn(ANN, 'connected');
        expect(lp.take(ANN, chatRow({ jid: MIRA, presence: 'available', presence_stale: true }))).toMatchObject({ presence: 'available', presence_stale: false });
        // `conn pull State` says connected again for a session that never went down: the clock is not reset.
        vi.advanceTimersByTime(SETTLE_QUIET_MS);
        lp.conn(ANN, 'connected');
        expect(lp.unsure(ANN)).toBe(false);
    });

    it('holds nothing for a disabled account, a room, a private message or a secret chat', () => {
        const settled: string[] = [];
        const lp = new LastPresence((acc) => settled.push(acc), {
            [`${ANN}\u001f${MIRA}`]: ['available', 0],
            [`${ANN}\u001f${ROOM}`]: ['available', 0],
            [`${ANN}\u001f${ROOM}/nick`]: ['available', 0],
        });
        expect(lp.take(ANN, chatRow({ jid: ROOM, groupchat: true, presence: '' })).presence).toBe('');
        expect(lp.take(ANN, chatRow({ jid: `${ROOM}/nick`, presence: '' })).presence).toBe('');
        expect(lp.take(ANN, chatRow({ jid: MIRA, kind: 'secret', presence: '' })).presence).toBe('');
        lp.conn(ANN, 'disconnected');
        expect(settled).toEqual([ANN]);
        expect(lp.unsure(ANN)).toBe(false);
        expect(lp.take(ANN, chatRow({ jid: MIRA, presence: '' })).presence).toBe('');
    });

    it('keeps the rows’ presence for the reloaded page and gives it once', () => {
        keepLastPresence(
            [
                chatRow({ jid: MIRA, acc: ANN, presence: 'away', idle_since: 3 }),
                chatRow({ jid: BOB, acc: ANN, presence: '' }),
                chatRow({ jid: ROOM, acc: ANN, groupchat: true, presence: 'available' }),
            ],
            ANN,
        );
        expect(JSON.parse(sessionStorage.getItem(LAST_PRESENCE_KEY)!)).toEqual({ v: 1, kept: { [`${ANN}\u001f${MIRA}`]: ['away', 3] } });
        expect(takeLastPresence()).toEqual({ [`${ANN}\u001f${MIRA}`]: ['away', 3] });
        expect(takeLastPresence()).toEqual({});
        sessionStorage.setItem(LAST_PRESENCE_KEY, '{not json');
        expect(takeLastPresence()).toEqual({});
    });
});

describe('the store’s rows over a reconnect', () => {
    it('keeps the dots while a fresh session’s flood comes in, then shows offline only who stayed offline', async () => {
        const { transport, store } = await seededStore({
            [ANN]: [chatRow({ jid: MIRA, presence: 'available', last_activity: 2 }), chatRow({ jid: BOB, presence: 'away', last_activity: 1 })],
        });
        vi.useFakeTimers();
        transport.event('conn', 'State', { acc: ANN, state: 'connecting' });
        // The rebuilt client knows nobody's presence yet.
        transport.event('chatlist', 'Item', { acc: ANN, item: chatRow({ jid: MIRA, presence: '', last_activity: 2 }) as never });
        transport.event('chatlist', 'Item', { acc: ANN, item: chatRow({ jid: BOB, presence: '', last_activity: 1 }) as never });
        await Promise.resolve();
        expect(row(store, MIRA)).toMatchObject({ presence: 'available', presence_stale: true });
        expect(row(store, BOB)).toMatchObject({ presence: 'away', presence_stale: true });

        transport.event('conn', 'State', { acc: ANN, state: 'connected' });
        // The re-read at connected answers the same: still nobody's presence.
        answerLists(transport, { [ANN]: [chatRow({ jid: MIRA, presence: '', last_activity: 2 }), chatRow({ jid: BOB, presence: '', last_activity: 1 })] });
        await vi.advanceTimersByTimeAsync(0);
        expect(row(store, MIRA).presence_stale).toBe(true);
        // The flood: Mira is back; presence keeps coming (rooms' occupants too).
        await vi.advanceTimersByTimeAsync(1000);
        transport.event('presence', 'Changed', { acc: ANN, jid: ROOM, show: 'available' });
        transport.event('chatlist', 'Item', { acc: ANN, item: chatRow({ jid: MIRA, presence: 'chat', last_activity: 2 }) as never });
        await vi.advanceTimersByTimeAsync(0);
        expect(row(store, MIRA).presence).toBe('chat');
        expect(row(store, MIRA).presence_stale).toBeFalsy();
        await vi.advanceTimersByTimeAsync(SETTLE_QUIET_MS - 500);
        expect(row(store, BOB)).toMatchObject({ presence: 'away', presence_stale: true });
        // Quiet for SETTLE_QUIET_MS: Bob did not come back, he is offline.
        await vi.advanceTimersByTimeAsync(600);
        expect(row(store, BOB)).toMatchObject({ presence: '', presence_stale: false });
        expect(row(store, MIRA)).toMatchObject({ presence: 'chat' });
    });

    it('draws the reloaded page’s rows with what the page kept before the lock', async () => {
        const first = await seededStore({ [ANN]: [chatRow({ jid: MIRA, presence: 'dnd' })] });
        let reloads = 0;
        new DeviceLock(first.store, () => reloads++);
        first.transport.event('storage', 'Locked', { reason: 'main' });
        await flush();
        expect(reloads).toBe(1);
        // The reloaded page: the rebuilt client's list has no presence yet.
        const { store } = await seededStore({ [ANN]: [chatRow({ jid: MIRA, presence: '' })] });
        expect(row(store, MIRA)).toMatchObject({ presence: 'dnd', presence_stale: true });
        expect(sessionStorage.getItem(LAST_PRESENCE_KEY)).toBeNull();
    });
});

describe('a row follows presence <Changed> itself (the report of 2026-11-21: roster offline, contact info online)', () => {
    it('takes a change libtacky said no <Item> for, and keeps it over the settle', async () => {
        const { transport, store } = await seededStore({
            [ANN]: [chatRow({ jid: MIRA, presence: 'available', last_activity: 2 }), chatRow({ jid: BOB, presence: 'away', last_activity: 1 })],
        });
        vi.useFakeTimers();
        // A session that was up comes back: the list is read again.
        transport.event('conn', 'State', { acc: ANN, state: 'connected' });
        transport.event('conn', 'State', { acc: ANN, state: 'disconnected' });
        transport.event('conn', 'State', { acc: ANN, state: 'connecting' });
        transport.event('conn', 'State', { acc: ANN, state: 'connected' });
        answerLists(transport, { [ANN]: [chatRow({ jid: MIRA, presence: '', last_activity: 2 }), chatRow({ jid: BOB, presence: '', last_activity: 1 })] });
        await vi.advanceTimersByTimeAsync(0);
        // The fresh session's clear: both held as last known.
        transport.event('presence', 'Changed', { acc: ANN, action: 'clear' });
        transport.event('chatlist', 'Item', { acc: ANN, item: chatRow({ jid: MIRA, presence: '', last_activity: 2 }) as never });
        await vi.advanceTimersByTimeAsync(0);
        expect(row(store, MIRA)).toMatchObject({ presence: 'available', presence_stale: true });
        // Mira's presence comes back, coalesced, and her row was built
        // meanwhile for someone else: no <Item> follows the <Changed>.
        transport.event('presence', 'Changed', { acc: ANN, jid: 'Mira@Example.net', show: 'dnd', status: '', idle_since: 0 });
        await vi.advanceTimersByTimeAsync(0);
        expect(row(store, MIRA)).toMatchObject({ presence: 'dnd', presence_stale: false });
        // Quiet: the session settles. Bob stayed away -- offline; Mira is not.
        await vi.advanceTimersByTimeAsync(SETTLE_QUIET_MS + 100);
        expect(row(store, MIRA)).toMatchObject({ presence: 'dnd' });
        expect(row(store, BOB)).toMatchObject({ presence: '', presence_stale: false });
    });

    it('says an offline <Changed> at once, and an older <Item> still gathering does not land on top of a change', async () => {
        const { transport, store } = await seededStore({
            [ANN]: [chatRow({ jid: MIRA, presence: 'available', last_activity: 2 }), chatRow({ jid: ROOM, groupchat: true, kind: 'muc', last_activity: 1 })],
        });
        vi.useFakeTimers();
        transport.event('conn', 'State', { acc: ANN, state: 'connecting' });
        // Unsure, yet a contact said gone is gone: no last known show for her.
        transport.event('presence', 'Changed', { acc: ANN, jid: MIRA, show: 'offline', status: '', idle_since: 0 });
        await vi.advanceTimersByTimeAsync(0);
        expect(row(store, MIRA)).toMatchObject({ presence: '', presence_stale: false });
        transport.event('chatlist', 'Item', { acc: ANN, item: chatRow({ jid: MIRA, presence: '', last_activity: 2 }) as never });
        await vi.advanceTimersByTimeAsync(0);
        expect(row(store, MIRA).presence).toBe('');
        expect(row(store, MIRA).presence_stale).toBeFalsy();
        // An <Item> from before her change, then the change, in one batch.
        transport.event('chatlist', 'Item', { acc: ANN, item: chatRow({ jid: MIRA, presence: 'away', idle_since: 5, last_activity: 3 }) as never });
        transport.event('presence', 'Changed', { acc: ANN, jid: MIRA, show: 'chat', status: '', idle_since: 0 });
        await vi.advanceTimersByTimeAsync(0);
        expect(row(store, MIRA)).toMatchObject({ presence: 'chat', idle_since: 0, last_activity: 3 });
        // A room's presence (its occupants, a room's avatar) is no row's dot.
        transport.event('presence', 'Changed', { acc: ANN, jid: ROOM, show: 'available', status: '' });
        await vi.advanceTimersByTimeAsync(0);
        expect(row(store, ROOM).presence ?? '').toBe('');
    });
});

describe('the chat list’s dot for a kept presence', () => {
    it('draws the last known show dimmed, and the fresh one as before', async () => {
        const el = document.createElement('aim-chat-list') as AimChatList;
        document.body.appendChild(el);
        el.acc = ANN;
        el.chats = [chatRow({ jid: MIRA, acc: ANN, presence: 'away', presence_stale: true }), chatRow({ jid: BOB, acc: ANN, presence: 'dnd' })];
        await el.updateComplete;
        const dot = (jid: string) => el.shadowRoot!.querySelector(`li[data-jid="${jid}"] .face .dot`)!;
        expect(dot(MIRA).classList.contains('dot--stale')).toBe(true);
        expect(dot(MIRA).hasAttribute('data-stale')).toBe(true);
        expect(dot(MIRA).getAttribute('data-presence')).toBe('away');
        expect(dot(BOB).classList.contains('dot--stale')).toBe(false);
        expect(dot(BOB).classList.contains('dot--bad')).toBe(true);
        el.remove();
    });
});
