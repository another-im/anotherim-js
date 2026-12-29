// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { Store, TIER_POLLS, TIER_POLL_MS } from '../src/state/store.js';
import { COVER_LOOK_MS, COVER_SETTLE_MS, DeviceLock, RELOAD_LATE_MS, LOCK_SETTLE_MS, reloadOnMainClose, LOCKED_NOW, SCREEN_LOCKED, LOCK_CHAT, NO_RELOCK, OLD_LOCK_KEYS, canLockNow, dropOldLockSettings, reopenLockChat, takeLockChat, takeLockedNow, takeNoRelock } from '../src/state/device-lock.js';
import { attachDraftSync } from '../src/state/draft-sync.js';
import { voicePlayback } from '../src/state/voice-playback.js';
import { traceSink } from '../src/trace.js';
import { keepNoticeContext, noticeContext } from '../src/state/notice-context.js';
import { drafts } from '../src/state/drafts.js';
import { chatScreen } from '../src/state/chat-screen.js';
import { AndroidNotifier, Notifications, type Alert, type Notifier } from '../src/state/notifications.js';
import type { AndroidShell } from '../src/state/android-shell.js';
import { androidCallbacks, shellStatus } from '../src/state/android-shell.js';
import { SCREEN_PROTECT } from '../src/state/screen-protect.js';
import { lockLine } from '../src/views/preferences.js';
import { chatRow, seededStore } from './seeded-store.js';
import { fakeBackend, flush } from './fake-transport.js';

/*
 * The messages lock with the device (the user, 2026-10-25; state/device-lock.ts):
 * the page reloads when libtacky closes the main tier, the device's lock arms
 * the gate's prompt again, the old app lock's settings go quietly, the notices
 * of the locked time say who and how many from what the page kept, and the
 * privacy page's one line per platform.
 */

const ANN = 'ann@another.im';
const MIRA = 'mira@example.net';
const ROOM = 'lobby@rooms.example.net';
const LOUD = 'loud@rooms.example.net';

class Recorder implements Notifier {
    shown: Array<[string, Alert]> = [];
    withdrawn: string[] = [];
    ready() {
        return true;
    }
    show(key: string, a: Alert) {
        this.shown.push([key, a]);
    }
    withdraw(key: string) {
        this.withdrawn.push(key);
    }
}

afterEach(() => {
    sessionStorage.clear();
    delete androidCallbacks().__anotherDeviceLocked;
    delete androidCallbacks().__anotherCloseHeld;
    delete androidCallbacks().__anotherScreenOff;
    delete androidCallbacks().__anotherScreenUnlocked;
});

describe('the hour behind the phone’s lock', () => {
    const shellWith = (over: Partial<AndroidShell>) => vi.stubGlobal('AndroidShell', { pushStatus: () => '{}', ...over });
    afterEach(() => {
        vi.unstubAllGlobals();
        document.documentElement.removeAttribute('style');
    });
    const sight = () => document.dispatchEvent(new Event('visibilitychange'));
    const hidden = () => document.documentElement.style.visibility === 'hidden' && document.documentElement.style.opacity === '0';

    it('in sight with the hour over, nothing is drawn until the lock’s reload', async () => {
        let due = true;
        shellWith({ deviceLockDue: () => due });
        const { transport, store } = await seededStore({ [ANN]: [chatRow({ jid: MIRA, name: 'Mira' })] });
        let reloads = 0;
        new DeviceLock(store, () => reloads++);
        sight();
        expect(hidden()).toBe(true);
        transport.event('storage', 'Locked', { reason: 'main' });
        await flush();
        due = false;
        expect(reloads).toBe(1);
        await new Promise((r) => setTimeout(r, COVER_LOOK_MS + COVER_SETTLE_MS + 100));
        expect(hidden()).toBe(true);
    });

    it('the lock stops what sounds and keeps the drafts, and reloads nothing', async () => {
        shellWith({});
        const { store } = await seededStore({ [ANN]: [chatRow({ jid: MIRA, name: 'Mira' })] });
        let reloads = 0;
        const lock = new DeviceLock(store, () => reloads++);
        let stopped = 0;
        voicePlayback.started({ hush: () => void stopped++ } as never);
        const flushed = vi.spyOn(attachDraftSync(store, drafts(store)), 'flushAll');
        lock.screenOff();
        expect(stopped).toBe(1);
        expect(flushed).toHaveBeenCalledTimes(1);
        // The screen off again behind the same lock: still quiet.
        voicePlayback.started({ hush: () => void stopped++ } as never);
        lock.screenOff();
        expect(stopped).toBe(2);
        lock.screenUnlocked();
        expect(reloads).toBe(0);
    });

    it('the store shut by the shell to end transfers that held the close: the page reloads', async () => {
        shellWith({});
        const { store } = await seededStore({ [ANN]: [chatRow({ jid: MIRA, name: 'Mira' })] });
        let reloads = 0;
        new DeviceLock(store, () => reloads++);
        androidCallbacks().__anotherMessagesShut!();
        await flush();
        expect(reloads).toBe(1);
    });

    it('the close held back for a call or refused: shown again; within the hour never covered', async () => {
        let due = false;
        shellWith({ deviceLockDue: () => due });
        const { store } = await seededStore({ [ANN]: [chatRow({ jid: MIRA, name: 'Mira' })] });
        new DeviceLock(store, () => undefined);
        sight();
        expect(hidden()).toBe(false);
        due = true;
        sight();
        expect(hidden()).toBe(true);
        due = false;
        await new Promise((r) => setTimeout(r, COVER_LOOK_MS + COVER_SETTLE_MS + 100));
        expect(hidden()).toBe(false);
    });
});

describe('the main tier closed with the device', () => {
    it('reloads the page on `storage <Locked> -reason main`, keeping the notices’ context first, and on nothing else', async () => {
        const { transport, store } = await seededStore({ [ANN]: [chatRow({ jid: MIRA, name: 'Mira' })] });
        let reloads = 0;
        new DeviceLock(store, () => reloads++);
        transport.event('storage', 'Locked', { reason: 'manual' });
        await flush();
        expect(reloads).toBe(0);
        expect(noticeContext()).toEqual({});
        transport.event('storage', 'Locked', { reason: 'main' });
        await flush();
        expect(reloads).toBe(1);
        expect(noticeContext()[`${ANN}\u001f${MIRA}`]).toEqual({ name: 'Mira', room: false, quiet: 0 });
        // The reload is left for the next page to say (boot-watch.ts): a reload no page comes of is otherwise silent.
        expect(JSON.parse(localStorage.getItem('anotherim.reload.last') ?? '{}')).toMatchObject({ why: 'lock', hidden: false });
        localStorage.removeItem('anotherim.reload.last');
    });

    it('a page the reload has not taken away says so at warning and asks once more', async () => {
        const { transport, store } = await seededStore({ [ANN]: [chatRow({ jid: MIRA, name: 'Mira' })] });
        const lines: string[] = [];
        traceSink((level, text, obj) => lines.push(`${level} ${obj} ${text}`));
        vi.useFakeTimers();
        try {
            let reloads = 0;
            new DeviceLock(store, () => reloads++);
            transport.event('storage', 'Locked', { reason: 'main' });
            await vi.advanceTimersByTimeAsync(RELOAD_LATE_MS - 1);
            expect(reloads).toBe(1);
            expect(lines).toEqual([]);
            await vi.advanceTimersByTimeAsync(1);
            expect(reloads).toBe(2);
            expect(lines).toEqual([`warning frontend.boot the reload for the lock has not left this page; asked again ms=${RELOAD_LATE_MS} sight=in sight`]);
            await vi.advanceTimersByTimeAsync(RELOAD_LATE_MS * 4);
            expect(reloads).toBe(2);
        } finally {
            vi.useRealTimers();
            traceSink(null);
            localStorage.removeItem('anotherim.reload.last');
        }
    });

    it('publishes the words being typed as the chat’s draft when the device locks, before the reload (the audit of 2026-10-27, U12)', async () => {
        const { transport, store } = await seededStore({ [ANN]: [chatRow({ jid: MIRA, name: 'Mira' })] });
        const lock = new DeviceLock(store, () => undefined);
        drafts(store).setText(ANN, MIRA, 'half a thought');
        expect(transport.calls('sync', 'set')).toHaveLength(0);
        lock.locked();
        expect(transport.calls('sync', 'set').map(([a]) => a)).toEqual([{ acc: ANN, ns: 'shared', key: `draft/${MIRA}`, value: '{"text":"half a thought"}' }]);
    });

    it('counts the device’s locks the shell tells, for the gate to ask again', async () => {
        const { store } = await seededStore({ [ANN]: [] });
        const lock = new DeviceLock(store, () => undefined);
        let heard = 0;
        lock.subscribe(() => heard++);
        androidCallbacks().__anotherDeviceLocked!();
        androidCallbacks().__anotherDeviceLocked!();
        expect([lock.locks, heard]).toEqual([2, 2]);
    });
});

describe('the chat on screen as the phone locks (the silent reopen at the unlock, 2026-10-27)', () => {
    it('is kept for the reloaded page when the shell closes the messages for the lock, and opened again once, as the store opens', async () => {
        const { store } = await seededStore({ [ANN]: [chatRow({ jid: MIRA, name: 'Mira' })] });
        new DeviceLock(store, () => undefined);
        void store.openChat(MIRA, ANN);
        androidCallbacks().__anotherDeviceLocked!('relock');
        expect(JSON.parse(sessionStorage.getItem(LOCK_CHAT)!)).toEqual({ acc: ANN, jid: MIRA });
        // the reloaded page: the store open, the chat opened through the notices' tap
        const opened: Array<[string, string]> = [];
        const off = reopenLockChat(store, (acc, jid) => opened.push([acc, jid]));
        off();
        expect(opened).toEqual([[ANN, MIRA]]);
        // taken once
        expect(takeLockChat()).toBeNull();
    });

    it('is kept by every close the same task comes back from: the fingerprint, the app away without a secure lock, the biometrics changed (JS-DROID)', async () => {
        for (const kind of ['fingerprint', 'away', 'enrolment']) {
            sessionStorage.clear();
            const { store } = await seededStore({ [ANN]: [chatRow({ jid: MIRA, name: 'Mira' })] });
            new DeviceLock(store, () => undefined);
            void store.openChat(MIRA, ANN);
            androidCallbacks().__anotherDeviceLocked!(kind);
            expect(JSON.parse(sessionStorage.getItem(LOCK_CHAT)!)).toEqual({ acc: ANN, jid: MIRA });
            const opened: Array<[string, string]> = [];
            reopenLockChat(store, (acc, jid) => opened.push([acc, jid]))();
            expect([kind, opened]).toEqual([kind, [[ANN, MIRA]]]);
            expect(takeLockChat()).toBeNull();
        }
    });

    it('is not kept by a close the person asked for or the task gone (Lock now, a swipe), and the list shows then', async () => {
        const { store } = await seededStore({ [ANN]: [chatRow({ jid: MIRA, name: 'Mira' })] });
        new DeviceLock(store, () => undefined);
        void store.openChat(MIRA, ANN);
        androidCallbacks().__anotherDeviceLocked!('relock');
        androidCallbacks().__anotherDeviceLocked!();
        expect(sessionStorage.getItem(LOCK_CHAT)).toBeNull();
        const opened: string[] = [];
        reopenLockChat(store, (_acc, jid) => opened.push(jid))();
        expect(opened).toEqual([]);
    });

    it('is the chat list where no chat was open, and a broken or foreign value is nothing', async () => {
        const { store } = await seededStore({ [ANN]: [chatRow({ jid: MIRA, name: 'Mira' })] });
        new DeviceLock(store, () => undefined);
        sessionStorage.setItem(LOCK_CHAT, JSON.stringify({ acc: ANN, jid: MIRA }));
        androidCallbacks().__anotherDeviceLocked!('relock');
        expect(sessionStorage.getItem(LOCK_CHAT)).toBeNull();
        sessionStorage.setItem(LOCK_CHAT, '{nope');
        expect(takeLockChat()).toBeNull();
        sessionStorage.setItem(LOCK_CHAT, JSON.stringify({ jid: 7 }));
        expect(takeLockChat()).toBeNull();
    });
});

describe('the notices’ context', () => {
    it('keeps names and how quiet each chat is, never a message', async () => {
        const { store } = await seededStore({
            [ANN]: [
                chatRow({ jid: MIRA, name: 'Mira', last_message: { body: 'secret' } as never }),
                chatRow({ jid: 'muted@example.net', name: 'Muted', muted: 1, muted_until: 'never' }),
                chatRow({ jid: `${ROOM}?join`, name: 'Lobby', groupchat: true, notify: 'mentions' }),
                chatRow({ jid: `${LOUD}?join`, name: 'Loud', groupchat: true, notify: 'all', nick: 'Ann' }),
            ],
        });
        await flush();
        const kept: Record<string, string> = {};
        keepNoticeContext(store, { setItem: (k, v) => (kept[k] = v) });
        const raw = Object.values(kept)[0]!;
        expect(raw).not.toContain('secret');
        const ctx = noticeContext({ getItem: () => raw });
        expect(ctx[`${ANN}\u001f${MIRA}`]).toEqual({ name: 'Mira', room: false, quiet: 0 });
        expect(ctx[`${ANN}\u001fmuted@example.net`]?.quiet).toBe(2);
        expect(ctx[`${ANN}\u001f${ROOM}`]).toEqual({ name: 'Lobby', room: true, quiet: 1 });
        expect(ctx[`${ANN}\u001f${LOUD}`]).toEqual({ name: 'Loud', room: true, quiet: 0, nick: 'Ann' });
    });

    it('reads as empty from nothing kept, a broken value, or a storage that throws', () => {
        expect(noticeContext({ getItem: () => null })).toEqual({});
        expect(noticeContext({ getItem: () => '{nope' })).toEqual({});
        expect(
            noticeContext({
                getItem: () => {
                    throw new Error('blocked');
                },
            }),
        ).toEqual({});
    });
});

describe('the locked time’s notices (`notify <Sealed>`)', () => {
    async function wired() {
        const { transport, backend } = await fakeBackend();
        const store = new Store(backend);
        const n = new Recorder();
        new Notifications(store, n, () => true);
        sessionStorage.setItem(
            'anotherim.noticeContext',
            JSON.stringify({
                v: 1,
                chats: {
                    [`${ANN}\u001f${MIRA}`]: { name: 'Mira', room: false, quiet: 0 },
                    [`${ANN}\u001fmuted@example.net`]: { name: 'Muted', room: false, quiet: 2 },
                    [`${ANN}\u001f${ROOM}`]: { name: 'Lobby', room: true, quiet: 1 },
                    [`${ANN}\u001f${LOUD}`]: { name: 'Loud', room: true, quiet: 0 },
                },
            }),
        );
        return { transport, n };
    }

    it('tells a missed call by name, one notice a caller, once each, and sounds for one of now alone', async () => {
        const { transport, n } = await wired();
        const now = Date.now();
        const missed = (sid: string, at: number, jid = MIRA, nick = '') =>
            transport.event('notify', 'MissedCall', { acc: ANN, jid, nick, sid, reason: 'retracted', video: false, timestamp: at * 1000 } as never);
        const key = `${ANN}\u001f${MIRA}\u001fcall`;
        missed('old', now - 26 * 3_600_000);
        expect(n.shown[0]![0]).toBe(key);
        expect(n.shown[0]![1]).toMatchObject({ title: 'Mira', silent: true, sealed: true, jid: MIRA });
        expect(n.shown[0]![1].body).toMatch(/^Missed call · .*\d/);
        missed('new', now - 1000);
        missed('new', now - 1000);
        expect(n.shown).toHaveLength(2);
        expect(n.shown[1]![1].body).toBe('2 missed calls');
        expect(n.shown[1]![1].silent).toBeUndefined();
        // A muted chat's is told without a sound, a caller of no kept name by the address, and one of the open messages (it is named) is not this notice's.
        missed('m', now, 'muted@example.net');
        missed('u', now, 'zoe@example.net');
        missed('o', now, 'zoe@example.net', 'Zoe');
        expect(n.shown.slice(2).map(([, a]) => [a.title, a.body])).toEqual([['Muted', 'Missed call'], ['zoe@example.net', 'Missed call']]);
        expect(n.shown.slice(2).map(([, a]) => !!a.silent)).toEqual([true, false]);
    });

    it('leaves a missed call to Android’s shell', async () => {
        const { transport, n } = await wired();
        (n as { sealedOutOfSight?: boolean }).sealedOutOfSight = true;
        transport.event('notify', 'MissedCall', { acc: ANN, jid: MIRA, nick: '', sid: 's', reason: 'timeout', video: false, timestamp: Date.now() * 1000 } as never);
        expect(n.shown).toEqual([]);
    });

    it('says who and how many, under the chat’s key, whatever the focus', async () => {
        const { transport, n } = await wired();
        transport.event('notify', 'Sealed', { acc: ANN, chat: MIRA, kind: 'chat' });
        transport.event('notify', 'Sealed', { acc: ANN, chat: MIRA, kind: 'chat' });
        expect(n.shown.map(([k, a]) => [k, a.title, a.body])).toEqual([
            [`${ANN}\u001f${MIRA}`, 'Mira', '1 new message'],
            [`${ANN}\u001f${MIRA}`, 'Mira', '2 new messages'],
        ]);
        // No text: the call tier cannot read it.
        expect(n.shown.every(([, a]) => !a.body.includes(':'))).toBe(true);
    });

    // libtacky may tell one message twice: live, and again by the call
    // tier's archive walk (its archive id as server_id). Told and counted
    // once, and not again after the chat was read.
    it('tells a message named twice once, and not again once its chat was read', async () => {
        const { transport, n } = await wired();
        transport.event('notify', 'Sealed', { acc: ANN, chat: MIRA, kind: 'chat', id: 'm1', server_id: 'S1' });
        transport.event('notify', 'Sealed', { acc: ANN, chat: MIRA, kind: 'chat', id: '', server_id: 'S1' });
        expect(n.shown.map(([, a]) => a.body)).toEqual(['1 new message']);
        transport.event('notify', 'SealedRead', { acc: ANN, chat: MIRA });
        transport.event('notify', 'Sealed', { acc: ANN, chat: MIRA, kind: 'chat', id: 'm1', server_id: 'S1' });
        expect(n.shown).toHaveLength(1);
        transport.event('notify', 'Sealed', { acc: ANN, chat: MIRA, kind: 'chat', id: 'm2', server_id: 'S2' });
        expect(n.shown.map(([, a]) => a.body)).toEqual(['1 new message', '1 new message']);
    });

    // libtacky 1.5.0-beta2 tells every message this device cannot read, the
    // later ones of a chat not read since with `quiet`.
    it('counts each message this device cannot read, and only the first alerts until the chat is read', async () => {
        const { transport, n } = await wired();
        const dark = (id: string, quiet: unknown) => transport.event('notify', 'Sealed', { acc: ANN, chat: MIRA, kind: 'chat', id, server_id: `S${id}`, unreadable: 'not_for_us', quiet } as never);
        dark('1', false);
        dark('2', true);
        dark('2', 1);
        transport.event('notify', 'Sealed', { acc: ANN, chat: MIRA, kind: 'chat', id: '3', server_id: 'S3' });
        transport.event('notify', 'SealedRead', { acc: ANN, chat: MIRA });
        dark('4', false);
        expect(n.shown.map(([, a]) => [a.body, a.unread, !!a.silent])).toEqual([
            ["Encrypted message you can't read on this device", 1, false],
            ['2 new messages', 2, true],
            ['3 new messages', 3, false],
            ["Encrypted message you can't read on this device", 1, false],
        ]);
    });

    // The walk tells each message with its archive stamp, and our own
    // message after it as a read with its own: the read is past what was
    // told, whenever the walk ran, so the notice goes.
    it('withdraws a walked message’s notice at our own later message, by the stamps the walk gives', async () => {
        const { transport, n } = await wired();
        const m1 = Date.UTC(2026, 11, 22, 10, 0);
        transport.event('notify', 'Sealed', { acc: ANN, chat: MIRA, kind: 'chat', id: 'm1', server_id: 'S1', timestamp: m1 * 1000 });
        expect(n.shown.map(([, a]) => a.at)).toEqual([m1]);
        transport.event('notify', 'SealedRead', { acc: ANN, chat: MIRA, timestamp: (m1 + 60_000) * 1000 });
        expect(n.withdrawn).toEqual([`${ANN}\u001f${MIRA}`]);
    });

    it('names a stranger by the whole address', async () => {
        const { transport, n } = await wired();
        transport.event('notify', 'Sealed', { acc: ANN, chat: 'new@example.org', kind: 'chat' });
        expect(n.shown[0]![1].title).toBe('new@example.org');
    });

    // The owner, 2026-12-21: a Telegram contact's message on a locked phone
    // was titled "5550001234". libtacky 1.5.0's `name` is the message's
    // XEP-0172 <nick/>: the sender's own word, with the address beside it.
    it('names a 1:1 the kept context does not know by the name its message gives, with the address', async () => {
        const { transport, n } = await wired();
        transport.event('notify', 'Sealed', { acc: ANN, chat: '5550001234@telegram.example.org', kind: 'chat', name: ' Ivan Petrov ' });
        transport.event('notify', 'Sealed', { acc: ANN, chat: MIRA, kind: 'chat', name: 'Not Mira' });
        transport.event('notify', 'Sealed', { acc: ANN, chat: LOUD, kind: 'groupchat', nick: 'bob', name: 'Bobby' });
        expect(n.shown.map(([, a]) => a.title)).toEqual(['Ivan Petrov (5550…@telegram.example.org)', 'Mira', 'bob · Loud']);
    });

    it('keeps a muted chat quiet, and a room on its default of mentions', async () => {
        const { transport, n } = await wired();
        transport.event('notify', 'Sealed', { acc: ANN, chat: 'muted@example.net', kind: 'chat' });
        transport.event('notify', 'Sealed', { acc: ANN, chat: ROOM, kind: 'groupchat', nick: 'bob' });
        transport.event('notify', 'Sealed', { acc: ANN, chat: 'unknown@rooms.example.net', kind: 'groupchat', nick: 'bob' });
        expect(n.shown).toEqual([]);
    });

    // The push review of 2026-12-22, M13: libtacky 1.5.0 says which room
    // messages name us; a mention rings in a room on mentions, and where no
    // context is kept, but never in a room silenced outright.
    it('rings for a room’s message that names us, unless the room is silenced outright', async () => {
        const { transport, n } = await wired();
        sessionStorage.setItem(
            'anotherim.noticeContext',
            JSON.stringify({
                v: 1,
                chats: {
                    [`${ANN}\u001f${ROOM}`]: { name: 'Lobby', room: true, quiet: 1 },
                    [`${ANN}\u001fhush@rooms.example.net`]: { name: 'Hush', room: true, quiet: 2 },
                },
            }),
        );
        transport.event('notify', 'Sealed', { acc: ANN, chat: ROOM, kind: 'groupchat', nick: 'bob', mention: 0 });
        transport.event('notify', 'Sealed', { acc: ANN, chat: ROOM, kind: 'groupchat', nick: 'bob', mention: 1 });
        transport.event('notify', 'Sealed', { acc: ANN, chat: 'hush@rooms.example.net', kind: 'groupchat', nick: 'bob', mention: 1 });
        transport.event('notify', 'Sealed', { acc: ANN, chat: 'unknown@rooms.example.net', kind: 'groupchat', nick: 'eve', mention: true });
        expect(n.shown.map(([, a]) => [a.title, a.mention])).toEqual([
            ['bob · Lobby', true],
            ['eve · unknown', true],
        ]);
    });

    // libtacky may tell a room's message first without `mention`, then again
    // with it (once the bookmark's nick is known): the first told nobody.
    it('rings for a mention told again as one, after the room kept quiet about it, and only once', async () => {
        const { transport, n } = await wired();
        const m = { acc: ANN, chat: ROOM, kind: 'groupchat', nick: 'bob', id: 'm1', server_id: 'S1' };
        transport.event('notify', 'Sealed', { ...m, mention: 0 });
        expect(n.shown).toEqual([]);
        transport.event('notify', 'Sealed', { ...m, mention: 1 });
        transport.event('notify', 'Sealed', { ...m, mention: 1 });
        expect(n.shown.map(([, a]) => [a.body, a.mention])).toEqual([['1 new message', true]]);
    });

    it('rings for a room on every message, and a room’s private message, with the nick', async () => {
        const { transport, n } = await wired();
        transport.event('notify', 'Sealed', { acc: ANN, chat: LOUD, kind: 'groupchat', nick: 'bob' });
        transport.event('notify', 'Sealed', { acc: ANN, chat: `${ROOM}/eve`, kind: 'pm', nick: 'eve' });
        expect(n.shown.map(([, a]) => a.title)).toEqual(['bob · Loud', 'eve · Lobby']);
        // A tap opens the room's own chat, never a 1:1 with its bare address
        // (the owner, 2026-12-04), and the private message its room/nick; the
        // room's key stays the bare address's.
        expect(n.shown.map(([k, a]) => [k, a.jid])).toEqual([
            [`${ANN}\u001f${LOUD}`, `${LOUD}?join`],
            [`${ANN}\u001f${ROOM}/eve`, `${ROOM}/eve`],
        ]);
    });

    it('starts the count again once the chat is read', async () => {
        const { transport, n } = await wired();
        transport.event('notify', 'Sealed', { acc: ANN, chat: MIRA, kind: 'chat' });
        transport.event('message', 'OwnRead', { acc: ANN, jid: MIRA });
        transport.event('notify', 'Sealed', { acc: ANN, chat: MIRA, kind: 'chat' });
        expect(n.shown.map(([, a]) => a.body)).toEqual(['1 new message', '1 new message']);
        expect(n.withdrawn).toEqual([`${ANN}\u001f${MIRA}`]);
    });

    it('starts a room’s count again once the room is read, named as the list names it (`room?join`)', async () => {
        const { transport, n } = await wired();
        transport.event('notify', 'Sealed', { acc: ANN, chat: LOUD, kind: 'groupchat', nick: 'bob' });
        transport.event('notify', 'Sealed', { acc: ANN, chat: LOUD, kind: 'groupchat', nick: 'bob' });
        // Read here: the message module names the room by its row.
        transport.event('message', 'OwnRead', { acc: ANN, jid: `${LOUD}?join` });
        transport.event('notify', 'Sealed', { acc: ANN, chat: LOUD, kind: 'groupchat', nick: 'bob' });
        expect(n.shown.map(([k, a]) => [k, a.body])).toEqual([
            [`${ANN}\u001f${LOUD}`, '1 new message'],
            [`${ANN}\u001f${LOUD}`, '2 new messages'],
            [`${ANN}\u001f${LOUD}`, '1 new message'],
        ]);
        expect(n.withdrawn).toEqual([`${ANN}\u001f${LOUD}`]);
    });

    it('takes a room message under our own nick as the room written in on another device: read, not counted', async () => {
        const { transport, n } = await wired();
        const ctx = JSON.parse(sessionStorage.getItem('anotherim.noticeContext')!) as { v: number; chats: Record<string, object> };
        ctx.chats[`${ANN}\u001f${LOUD}`] = { name: 'Loud', room: true, quiet: 0, nick: 'Ann' };
        sessionStorage.setItem('anotherim.noticeContext', JSON.stringify(ctx));
        transport.event('notify', 'Sealed', { acc: ANN, chat: LOUD, kind: 'groupchat', nick: 'bob' });
        transport.event('notify', 'Sealed', { acc: ANN, chat: LOUD, kind: 'groupchat', nick: 'Ann' });
        transport.event('notify', 'Sealed', { acc: ANN, chat: LOUD, kind: 'groupchat', nick: 'bob' });
        expect(n.shown.map(([, a]) => [a.title, a.body])).toEqual([
            ['bob · Loud', '1 new message'],
            ['bob · Loud', '1 new message'],
        ]);
        expect(n.withdrawn).toEqual([`${ANN}\u001f${LOUD}`]);
    });
});

describe('the locked time’s notices where the shell tells them out of sight (Android)', () => {
    class ShellRecorder extends Recorder {
        readonly sealedOutOfSight = true;
    }
    const NOW = 1_800_000_000_000;
    const clock = { now: () => NOW, setTimeout: () => 0, clearTimeout: () => undefined };

    async function wired() {
        const { transport, backend } = await fakeBackend();
        const n = new ShellRecorder();
        new Notifications(new Store(backend), n, () => false, { clock });
        return { transport, n };
    }

    function hidden(yes: boolean) {
        Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (yes ? 'hidden' : 'visible') });
    }
    afterEach(() => hidden(false));

    it('tells one heard in sight as it came, and none heard hidden or held back by the paused page', async () => {
        const { transport, n } = await wired();
        hidden(false);
        transport.event('notify', 'Sealed', { acc: ANN, chat: MIRA, kind: 'chat', timestamp: (NOW - 1_000) * 1000 });
        hidden(true);
        transport.event('notify', 'Sealed', { acc: 'two@another.im', chat: MIRA, kind: 'chat', timestamp: NOW * 1000 });
        hidden(false);
        transport.event('notify', 'Sealed', { acc: 'three@another.im', chat: MIRA, kind: 'chat', timestamp: (NOW - 60_000) * 1000 });
        expect(n.shown.map(([k]) => k)).toEqual([`${ANN}\u001f${MIRA}`]);
    });

    it('is what the Android notifier says of itself', () => {
        const s = { notificationsAllowed: () => true, takeActivation: () => '' } as unknown as AndroidShell;
        expect(new AndroidNotifier(s, () => undefined).sealedOutOfSight).toBe(true);
    });
});

describe('the locked time’s notices on Android', () => {
    function shell(locked: boolean) {
        const calls: unknown[][] = [];
        const s = {
            notificationsAllowed: () => true,
            takeActivation: () => '',
            notify: (...a: unknown[]) => void calls.push(['notify', ...a]),
            withdraw: () => undefined,
            ...(locked ? { notifyLocked: (...a: unknown[]) => void calls.push(['locked', ...a]) } : {}),
        };
        return { calls, s: s as unknown as AndroidShell };
    }
    const sealed: Alert = { acc: ANN, jid: MIRA, title: 'Mira', body: '2 new messages', unread: 2, mention: false, sealed: true };

    it('go to the shell as a count over what was read before the lock (ShellNotifications.showLocked)', () => {
        const { calls, s } = shell(true);
        new AndroidNotifier(s, () => undefined).show('k', sealed);
        new AndroidNotifier(s, () => undefined).show('k', { ...sealed, ids: ['m1'], at: 1_766_000_000_000 });
        // the message's stamp with it (0 not known): what a read elsewhere must reach
        expect(calls).toEqual([
            ['locked', 'k', 'Mira', '2 new messages', ANN, MIRA, 2, false, false, '', 0],
            ['locked', 'k', 'Mira', '2 new messages', ANN, MIRA, 2, false, false, 'm1', 1_766_000_000_000],
        ]);
    });

    it('carry a message sent quietly to the quiet channel', () => {
        const { calls, s } = shell(true);
        new AndroidNotifier(s, () => undefined).show('k', { ...sealed, silent: true });
        expect(calls).toEqual([['locked', 'k', 'Mira', '2 new messages', ANN, MIRA, 2, false, true, '', 0]]);
    });

    it('go as a plain notice to a shell from before', () => {
        const { calls, s } = shell(false);
        new AndroidNotifier(s, () => undefined).show('k', sealed);
        expect(calls[0]![0]).toBe('notify');
        expect(calls[0]![3]).toBe('2 new messages');
    });
});

describe('the old app lock’s settings', () => {
    async function store() {
        const backend = new Backend(new MockTransport({ autoScript: false }), { timeoutMs: 2000 });
        await backend.start();
        const s = new Store(backend);
        await s.begin();
        return s;
    }

    it('go without a word, and the screenshot protection the lock gave stays on', async () => {
        const s = await store();
        s.settings.set('app_lock_system', '1');
        s.settings.set('app_lock_timeout', '60');
        s.settings.set('app_lock_pin', 'hash');
        s.settings.set(SCREEN_PROTECT, '');
        await dropOldLockSettings(s);
        for (const k of OLD_LOCK_KEYS) expect(await s.api.settingGet(k), k).toBe('');
        expect(s.settings.get(SCREEN_PROTECT)).toBe('1');
        expect(s.ui.state.dialog).toBeFalsy();
    });

    it('leave a screenshot switch the person set as it is', async () => {
        const s = await store();
        s.settings.set('app_lock_system', '1');
        s.settings.set(SCREEN_PROTECT, '0');
        await dropOldLockSettings(s);
        expect(s.settings.get(SCREEN_PROTECT)).toBe('0');
    });
});

describe('the privacy page’s line', () => {
    const split = { split: true, deviceTiers: true, deviceHardware: true as boolean | null };

    it('says the messages stay open on the phone while the app is in Recents, lock with the Mac or the PC, and with what they open', () => {
        expect(lockLine(split, null)).toBe(
            'Locks an hour after the phone and opens again with your screen lock.',
        );
        expect(lockLine(split, { os: 'macos', presence: { available: true, hardware: true, kind: 'secure-enclave' } })).toContain('when the Mac sleeps');
        expect(lockLine(split, { os: 'windows', presence: { available: true, hardware: true, kind: 'windows-hello' } })).toBe('Locks when the PC sleeps; opens with Windows Hello.');
    });

    it('says nothing on Linux, without Hello, on a phone with no secure lock, or on a store not split', () => {
        expect(lockLine(split, { os: 'linux', presence: { available: true, hardware: false, kind: 'secret-service' } })).toBe('');
        expect(lockLine(split, { os: 'windows', presence: { available: true, hardware: false, kind: 'credential-manager' as never } })).toBe('');
        expect(lockLine({ ...split, deviceHardware: false }, null)).toBe('');
        expect(lockLine({ ...split, split: false }, null)).toBe('');
    });
});

describe('the Android shell’s close (the audit of 2026-10-27)', () => {
    afterEach(() => {
        delete (globalThis as { AndroidShell?: unknown }).AndroidShell;
    });

    it('the messages closed while the page is out of sight: the reload waits until it is in sight, the page emptied meanwhile (a push while the phone is locked, then the notice tapped; 2026-12-17)', async () => {
        const { transport, store } = await seededStore({ [ANN]: [chatRow({ jid: MIRA, name: 'Mira' })] });
        (globalThis as { AndroidShell?: unknown }).AndroidShell = { pushStatus: () => '{}' };
        let visibility = 'hidden';
        Object.defineProperty(document, 'visibilityState', { get: () => visibility, configurable: true });
        const lines: string[] = [];
        traceSink((level, text, obj) => lines.push(`${level} ${obj} ${text}`));
        vi.useFakeTimers();
        try {
            let reloads = 0;
            const lock = new DeviceLock(store, () => reloads++);
            document.body.append(document.createElement('aim-app-shell'));
            let taken = 0;
            androidCallbacks().__anotherActivate = () => void taken++;
            // The phone locks behind the stopped activity (or the lock's word comes as a push wakes the process).
            transport.event('storage', 'Locked', { reason: 'main' });
            await vi.advanceTimersByTimeAsync(0);
            expect(reloads).toBe(0);
            expect(lock.reloadDeferred).toBe(true);
            // Nothing of the messages left to draw when the window comes back; what the notices need is kept.
            expect(document.body.children).toHaveLength(0);
            expect(noticeContext()[`${ANN}\u001f${MIRA}`]).toEqual({ name: 'Mira', room: false, quiet: 0 });
            expect(localStorage.getItem('anotherim.reload.last')).toBeNull();
            expect(lines).toEqual(['warning frontend.boot the reload for the lock waits until the page is in sight']);
            // However long it stays away, and whatever else closes: no reload into a stopped window.
            transport.event('storage', 'Locked', { reason: 'main' });
            await vi.advanceTimersByTimeAsync(20 * 60_000);
            expect(reloads).toBe(0);
            // The phone unlocked, the notice tapped: the shell tells the page only if it listens
            // (`window.__anotherActivate && …`), and this one no longer does, so the chat waits
            // in the shell for the page that comes (MainActivity.pendingActivation).
            expect(androidCallbacks().__anotherActivate).toBeUndefined();
            expect(taken).toBe(0);
            // The window in front: the page reloads at once, once.
            visibility = 'visible';
            document.dispatchEvent(new Event('visibilitychange'));
            expect(reloads).toBe(1);
            expect(lock.reloadDeferred).toBe(false);
            expect(JSON.parse(localStorage.getItem('anotherim.reload.last') ?? '{}')).toMatchObject({ why: 'lock', hidden: false });
            document.dispatchEvent(new Event('visibilitychange'));
            expect(reloads).toBe(1);
        } finally {
            vi.useRealTimers();
            traceSink(null);
            localStorage.removeItem('anotherim.reload.last');
            delete (document as { visibilityState?: unknown }).visibilityState;
            document.body.replaceChildren();
        }
    });

    it('in sight, Android reloads at once as before; and so does a hidden page anywhere else', async () => {
        const { transport, store } = await seededStore({ [ANN]: [] });
        let visibility = 'visible';
        Object.defineProperty(document, 'visibilityState', { get: () => visibility, configurable: true });
        try {
            (globalThis as { AndroidShell?: unknown }).AndroidShell = { pushStatus: () => '{}' };
            let reloads = 0;
            const lock = new DeviceLock(store, () => reloads++);
            transport.event('storage', 'Locked', { reason: 'main' });
            await flush();
            expect([reloads, lock.reloadDeferred]).toEqual([1, false]);
            delete (globalThis as { AndroidShell?: unknown }).AndroidShell;
            visibility = 'hidden';
            let others = 0;
            new DeviceLock(store, () => others++);
            transport.event('storage', 'Locked', { reason: 'main' });
            await flush();
            expect(others).toBe(1);
        } finally {
            localStorage.removeItem('anotherim.reload.last');
            delete (document as { visibilityState?: unknown }).visibilityState;
        }
    });

    it('tells the shell the drafts are out only once libtacky has answered a request sent after them (finding 11)', async () => {
        const { transport, store } = await seededStore({ [ANN]: [chatRow({ jid: MIRA, name: 'Mira' })] });
        const seqs: number[] = [];
        (globalThis as { AndroidShell?: unknown }).AndroidShell = { pushStatus: () => '{}', deviceLockFlushed: (seq: number) => void seqs.push(seq) };
        new DeviceLock(store, () => undefined);
        drafts(store).setText(ANN, MIRA, 'half a thought');
        androidCallbacks().__anotherDeviceLocked!('relock', 7);
        await flush();
        // the draft went first, then the request that follows it
        expect(transport.calls('sync', 'set')).toHaveLength(1);
        expect(seqs).toEqual([]);
        transport.answer('storage', 'status', 'unlocked');
        await flush();
        // the close's own number back (the delta audit of 2026-10-27, finding 6)
        expect(seqs).toEqual([7]);
    });

    it('a close for the fingerprint at the lock (no copy for the silent reopen) leaves the reloaded gate its reason, once (finding 3)', async () => {
        const { store } = await seededStore({ [ANN]: [] });
        new DeviceLock(store, () => undefined);
        androidCallbacks().__anotherDeviceLocked!('fingerprint');
        expect(sessionStorage.getItem(NO_RELOCK)).toBe('1');
        expect(sessionStorage.getItem(LOCK_CHAT)).toBeNull();
        expect(takeNoRelock()).toBe(true);
        expect(takeNoRelock()).toBe(false);
        androidCallbacks().__anotherDeviceLocked!('relock');
        expect(takeNoRelock()).toBe(false);
    });

    it('an open store whose close the shell holds back for a call reads as `call` (finding 4)', () => {
        let held = true;
        const shell = { pushStatus: () => '{}', deviceClosePending: (st: string) => held && st === 'unlocked' } as unknown as AndroidShell;
        expect(shellStatus('unlocked', shell)).toBe('call');
        expect(shellStatus('call', shell)).toBe('call');
        expect(shellStatus('plaintext', shell)).toBe('plaintext');
        held = false;
        expect(shellStatus('unlocked', shell)).toBe('unlocked');
        // a shell from before, none, or one that throws: as given
        expect(shellStatus('unlocked', { pushStatus: () => '{}' } as unknown as AndroidShell)).toBe('unlocked');
        expect(shellStatus('unlocked', null)).toBe('unlocked');
        const broken = { deviceClosePending: () => { throw new Error('gone'); } } as unknown as AndroidShell;
        expect(shellStatus('unlocked', broken)).toBe('unlocked');
    });
});

describe('the phone’s screen (the user, 2026-10-27: the prompt should come automatically)', () => {
    afterEach(() => {
        delete (globalThis as { AndroidShell?: unknown }).AndroidShell;
    });

    it('is locked from the screen off, or a lock that closed the messages, to the unlock, which is counted once', async () => {
        const { store } = await seededStore({ [ANN]: [] });
        const lock = new DeviceLock(store, () => undefined);
        androidCallbacks().__anotherScreenOff!();
        expect([lock.screenLocked, sessionStorage.getItem(SCREEN_LOCKED)]).toEqual([true, '1']);
        androidCallbacks().__anotherScreenUnlocked!();
        androidCallbacks().__anotherScreenUnlocked!();
        expect([lock.screenLocked, lock.unlocks]).toEqual([false, 1]);
        for (const kind of ['relock', 'fingerprint']) {
            androidCallbacks().__anotherDeviceLocked!(kind);
            expect(lock.screenLocked).toBe(true);
            androidCallbacks().__anotherScreenUnlocked!();
        }
        expect(lock.unlocks).toBe(3);
        // Lock now, the task gone, the biometrics changed: not the screen.
        androidCallbacks().__anotherDeviceLocked!('');
        expect(lock.screenLocked).toBe(false);
    });

    it('a page reloaded meanwhile asks the shell as it loads and as it is seen, in case the unlock was told while it reloaded', async () => {
        const { store } = await seededStore({ [ANN]: [] });
        let away = true;
        (globalThis as { AndroidShell?: unknown }).AndroidShell = { pushStatus: () => '{}', deviceAway: () => away };
        sessionStorage.setItem(SCREEN_LOCKED, '1');
        const lock = new DeviceLock(store, () => undefined);
        expect(lock.screenLocked).toBe(true);
        away = false;
        document.dispatchEvent(new Event('visibilitychange'));
        // (Every page's lock hears it; here earlier tests' too.)
        expect(lock.screenLocked).toBe(false);
        // At the load, with the person already back.
        sessionStorage.setItem(SCREEN_LOCKED, '1');
        const next = new DeviceLock(store, () => undefined);
        expect([next.screenLocked, next.unlocks]).toEqual([false, 1]);
    });
});

describe('Lock now', () => {
    afterEach(() => {
        delete (globalThis as { AndroidShell?: unknown }).AndroidShell;
    });

    it('is offered only on an open store whose messages open again with the person', () => {
        expect(canLockNow('unlocked', 'Your messages stay open…')).toBe(true);
        expect(canLockNow('call', 'Your messages stay open…')).toBe(false);
        expect(canLockNow('plaintext', '')).toBe(false);
        expect(canLockNow('unlocked', '')).toBe(false);
    });

    it('goes through the Android shell, and the gate after the reload is told once', async () => {
        const { transport, store } = await seededStore({ [ANN]: [] });
        const lock = new DeviceLock(store, () => undefined);
        let asked = 0;
        (globalThis as { AndroidShell?: unknown }).AndroidShell = { pushStatus: () => '{}', lockNow: () => void asked++ };
        await lock.lockNow();
        expect(asked).toBe(1);
        // The shell closes the tier itself (DeviceLock.kt), not the page.
        expect(transport.calls('storage', 'close_main')).toHaveLength(0);
        expect(sessionStorage.getItem(LOCKED_NOW)).toBe('1');
        expect(takeLockedNow()).toBe(true);
        expect(takeLockedNow()).toBe(false);
    });

    it('asks libtacky itself elsewhere, the words being typed kept first', async () => {
        const { transport, store } = await seededStore({ [ANN]: [chatRow({ jid: MIRA, name: 'Mira' })] });
        const lock = new DeviceLock(store, () => undefined);
        drafts(store).setText(ANN, MIRA, 'half a thought');
        const done = lock.lockNow();
        await flush();
        transport.answer('storage', 'close_main', { closed: true, pending: '' });
        await done;
        expect(transport.calls('sync', 'set')).toHaveLength(1);
        expect(transport.calls('storage', 'close_main').map(([a]) => a)).toEqual([{}]);
        expect(lock.locks).toBe(1);
        expect(takeLockedNow()).toBe(true);
    });
});

describe('Lock now held back for a call (the delta audit of 2026-10-27, finding 3)', () => {
    afterEach(() => {
        delete (globalThis as { AndroidShell?: unknown }).AndroidShell;
    });

    it('on Android, puts the chats behind the gate at once, says why, and opens again without loading anything twice', async () => {
        const { transport, store } = await seededStore({ [ANN]: [chatRow({ jid: MIRA, name: 'Mira' })] });
        let reloads = 0;
        new DeviceLock(store, () => reloads++);
        let held = true;
        (globalThis as { AndroidShell?: unknown }).AndroidShell = {
            pushStatus: () => '{}',
            lockNow: () => undefined,
            deviceClosePending: (st: string) => held && st === 'unlocked',
        };
        expect(store.state.storageBlocked).toBe(false);
        androidCallbacks().__anotherCloseHeld!('call');
        // no reload: the call's media lives in this page
        expect(reloads).toBe(0);
        expect([store.state.storageBlocked, store.state.storageStatus]).toEqual([true, 'call']);
        expect(store.closeHeld).toBe(true);
        expect(store.ui.state.toast).toContain('call ends');
        // the gate drawn now holds its prompt, as after any Lock now
        expect(takeLockedNow()).toBe(true);
        // a status read meanwhile keeps it hidden
        const again = store.recheckStorage();
        transport.answer('storage', 'status', 'unlocked');
        await again;
        expect(store.state.storageBlocked).toBe(true);
        // the fingerprint at the gate called the close off (DeviceUnlock.callOff)
        held = false;
        store.releaseClose();
        const open = store.recheckStorage();
        transport.answer('storage', 'status', 'unlocked');
        await open;
        expect([store.state.storageBlocked, store.state.storageStatus]).toEqual([false, 'unlocked']);
        // everything was still loaded: nothing asked again
        expect(transport.calls('account', 'list')).toHaveLength(0);
        expect(store.state.chats.map((c) => c.jid)).toEqual([MIRA]);
    });

    it('says a transfer holds it where one does', async () => {
        const { store } = await seededStore({ [ANN]: [] });
        new DeviceLock(store, () => undefined);
        androidCallbacks().__anotherCloseHeld!('transfer');
        expect(store.ui.state.toast).toContain('file transfer ends');
    });

    it('elsewhere, reads libtacky’s `closed 0` itself, and the presence key at the gate calls the close off', async () => {
        const { transport, store } = await seededStore({ [ANN]: [chatRow({ jid: MIRA, name: 'Mira' })] });
        const lock = new DeviceLock(store, () => undefined);
        const done = lock.lockNow();
        await flush();
        transport.answer('storage', 'close_main', { closed: 0, pending: 'call' });
        await done;
        expect([store.state.storageBlocked, store.state.storageStatus, store.closeHeld]).toEqual([true, 'call', true]);
        // the presence key in hand: the held close is called off, no unlock needed
        let unlocked = 0;
        const off = store.openHeld(async () => void unlocked++);
        await flush();
        expect(transport.calls('storage', 'close_main').at(-1)![0]).toEqual({ cancel: true });
        transport.answer('storage', 'close_main', { closed: 0, pending: '' });
        await off;
        expect([unlocked, store.closeHeld]).toEqual([0, false]);
        const open = store.recheckStorage();
        transport.answer('storage', 'status', 'unlocked');
        await open;
        expect(store.state.storageBlocked).toBe(false);
    });

    it('elsewhere, opens the tier with the key where the close went through meanwhile', async () => {
        const { transport, store } = await seededStore({ [ANN]: [] });
        store.holdClose();
        let unlocked = 0;
        const off = store.openHeld(async () => void unlocked++);
        await flush();
        transport.answer('storage', 'close_main', { closed: 1, pending: '' });
        await off;
        expect(unlocked).toBe(1);
    });

    it('a close carried out (any status but unlocked) forgets the hold', async () => {
        const { transport, store } = await seededStore({ [ANN]: [] });
        store.holdClose();
        const read = store.recheckStorage();
        transport.answer('storage', 'status', 'call');
        await read;
        expect(store.closeHeld).toBe(false);
        expect(store.state.storageBlocked).toBe(true);
    });

    it('a close that went at once hides nothing by itself (the reload does)', async () => {
        const { transport, store } = await seededStore({ [ANN]: [] });
        const lock = new DeviceLock(store, () => undefined);
        const done = lock.lockNow();
        await flush();
        transport.answer('storage', 'close_main', { closed: 1, pending: '' });
        await done;
        expect([store.state.storageBlocked, store.closeHeld]).toEqual([false, false]);
    });
});

describe('the desktop call window (the delta audit of 2026-10-27, finding 7)', () => {
    it('reloads as the main tier closes, so the chats and the roster it loaded go with it, and on nothing else', async () => {
        const { transport, store } = await seededStore({ [ANN]: [chatRow({ jid: MIRA, name: 'Mira' })] });
        let reloads = 0;
        reloadOnMainClose(store, () => reloads++);
        transport.event('storage', 'Locked', { reason: 'manual' });
        await flush();
        expect(reloads).toBe(0);
        transport.event('storage', '<Locked>', { reason: 'main' });
        await flush();
        expect(reloads).toBe(1);
    });
});

/*
 * The words for the main tier while it is closed (an Android log of
 * 2026-11-08/09: `chats hide` as the page went out of sight behind the
 * lock, `avatar visible` and `chats show` as it came back before its
 * reload, each reaching the call tier's client): held centrally
 * (Backend.setMainTier), sent once the tier is open again.
 */
describe('the main tier’s words while it is closed', () => {
    let visibility: DocumentVisibilityState = 'visible';
    const see = (state: DocumentVisibilityState) => {
        visibility = state;
        document.dispatchEvent(new Event('visibilitychange'));
    };
    afterEach(() => {
        delete (document as { visibilityState?: unknown }).visibilityState;
        delete (globalThis as { AndroidShell?: unknown }).AndroidShell;
        vi.restoreAllMocks();
        vi.useRealTimers();
    });

    /** An open store with Mira's chat on screen, its lock made first as boot.ts makes it; what the tier would get, as words. */
    async function onScreen(android = true) {
        visibility = 'visible';
        Object.defineProperty(document, 'visibilityState', { get: () => visibility, configurable: true });
        vi.spyOn(document, 'hasFocus').mockReturnValue(true);
        if (android) (globalThis as { AndroidShell?: unknown }).AndroidShell = { pushStatus: () => '{}' };
        const s = await seededStore({ [ANN]: [chatRow({ jid: MIRA, name: 'Mira' })] });
        const lock = new DeviceLock(s.store, () => undefined);
        void s.store.openChat(MIRA, ANN);
        await flush();
        chatScreen(s.store).attach();
        // The status read the openChat's turn may have asked, answered.
        const main = () =>
            s.transport.sent.filter((f) => (f[0] === 'chats' && ['show', 'hide', 'view'].includes(f[1] as string)) || (f[0] === 'avatar' && f[1] === 'visible')).map((f) => `${f[0]} ${f[1]}`);
        expect(main()).toContain('chats show');
        s.transport.sent = [];
        return { ...s, lock, main };
    }

    it('the phone locks: nothing for the main tier goes out after the shell’s word, nor after libtacky’s close', async () => {
        const { transport, store, lock, main } = await onScreen();
        lock.locked('relock');
        // Out of sight behind the lock (21:08:31 in the log): held.
        see('hidden');
        transport.event('storage', 'Locked', { reason: 'main' });
        store.avatars.src(ANN, LOUD);
        expect(store.backend.mainTier).toBe('closed');
        expect(main()).toEqual([]);
    });

    it('back in sight before the queued close is heard (12:04:45 in the log): the words wait for the status, and a tier found closed gets none', async () => {
        const { transport, store, main } = await onScreen();
        see('hidden');
        expect(main()).toEqual(['chats hide']);
        transport.sent = [];
        // The tier closed while the WebView ran no script; the page wakes first.
        see('visible');
        store.avatars.src(ANN, LOUD);
        expect(main()).toEqual([]);
        transport.answer('storage', 'status', 'call');
        await flush();
        // Under the open chats the tier is on its way, not shut for good: the words wait on (unsure).
        expect(store.backend.mainTier).toBe('unsure');
        expect(main()).toEqual([]);
    });

    it('back in sight with the tier open: the open chat’s `chats show` and the face go out once the status says so, once', async () => {
        const { transport, store, main } = await onScreen();
        see('hidden');
        transport.sent = [];
        see('visible');
        store.avatars.src(ANN, LOUD);
        expect(main()).toEqual([]);
        transport.answer('storage', 'status', 'unlocked');
        await flush();
        expect(store.backend.mainTier).toBe('open');
        expect(main()).toEqual(['chats show', 'avatar visible']);
        store.avatars.src(ANN, LOUD);
        expect(main()).toEqual(['chats show', 'avatar visible']);
    });

    // The user, 2026-11-20 (Android, /tmp/bug2.png): the phone unlocked
    // while suspended in a chat showed "the main tier is closed (storage
    // `call`): this accoun…" with Retry, and "No messages here yet." over a
    // chat with messages; Retry fixed it. The chat's history was asked as
    // the page woke, refused for want of the tier the relock had closed,
    // and never asked again once the unlock opened it.
    it('the phone unlocked in an open chat: the history refused for want of the tier is asked again once it opens, with no error and no Retry', async () => {
        visibility = 'visible';
        Object.defineProperty(document, 'visibilityState', { get: () => visibility, configurable: true });
        (globalThis as { AndroidShell?: unknown }).AndroidShell = { pushStatus: () => '{}' };
        const { transport, store } = await seededStore({ [ANN]: [chatRow({ jid: MIRA, name: 'Mira' })] });
        new DeviceLock(store, () => undefined);
        // Out of sight behind the lock, and back as the phone is unlocked.
        see('hidden');
        see('visible');
        expect(store.backend.mainTier).toBe('unsure');
        // The chat on screen asks for its history now (it waits for the tier).
        void store.openChat(MIRA, ANN);
        await flush();
        expect(transport.calls('message', 'history')).toHaveLength(0);
        // The status read finds the tier still closed: the relock's reopen is not done yet.
        transport.answer('storage', 'status', 'call');
        await flush();
        expect(store.backend.mainTier).toBe('unsure');
        expect(store.history.state.loadError).toBe('');
        expect(store.history.state.loadingOlder).toBe(true);
        // The reopen: libtacky's `<Unlocked>`, the status read again, the history out.
        transport.event('storage', 'Unlocked', { tier: 'main' });
        await flush();
        transport.answer('storage', 'status', 'unlocked');
        await flush();
        expect(store.backend.mainTier).toBe('open');
        const asked = transport.calls('message', 'history');
        expect(asked).toHaveLength(1);
        expect(asked[0]![0]).toMatchObject({ acc: ANN, chat: MIRA });
        transport.deliver(['result', asked[0]![1]!, [{ id: 'm1', from: MIRA, body: 'hi', timestamp: 5, is_outgoing: false }] as never]);
        await flush();
        expect(store.history.state.loadError).toBe('');
        expect(store.history.state.messages.map((m) => m.timestamp)).toEqual([5]);
    });

    it('a word sent as the page took the tier to be open and refused by libtacky waits for it, the status read again', async () => {
        const { transport, store } = await seededStore({ [ANN]: [chatRow({ jid: MIRA, name: 'Mira' })] });
        void store.openChat(MIRA, ANN);
        await flush();
        const asked = transport.calls('message', 'history');
        expect(asked.length).toBeGreaterThan(0);
        const token = asked.at(-1)![1]!;
        transport.deliver(['error', token, "message history: the main tier is closed (storage `call`): this account's client has no message module until it opens"]);
        await flush();
        expect(store.history.state.loadError).toBe('');
        expect(store.backend.mainTier).toBe('unsure');
        expect(transport.calls('storage', 'status')).toHaveLength(1);
        transport.answer('storage', 'status', 'unlocked');
        await flush();
        expect(store.backend.mainTier).toBe('open');
        expect(transport.calls('message', 'history').filter(([, t]) => t === token)).toHaveLength(2);
        transport.deliver(['result', token, [{ id: 'm1', from: MIRA, body: 'hi', timestamp: 5, is_outgoing: false }] as never]);
        await flush();
        expect(store.history.state.loadError).toBe('');
        expect(store.history.state.messages.map((m) => m.timestamp)).toEqual([5]);
    });

    it('a close held back for a call: the tier read again after the lock’s settle opens it, and the chat on screen is shown again once', async () => {
        const { transport, store, lock, main } = await onScreen(false);
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
        lock.locked();
        see('hidden');
        see('visible');
        expect(main()).toEqual([]);
        expect(transport.calls('storage', 'status')).toHaveLength(0);
        vi.advanceTimersByTime(LOCK_SETTLE_MS);
        expect(transport.calls('storage', 'status')).toHaveLength(1);
        transport.answer('storage', 'status', 'unlocked');
        await vi.runAllTimersAsync();
        expect(store.backend.mainTier).toBe('open');
        expect(main()).toEqual(['chats hide', 'chats show']);
    });

    it('the lock’s settle finding the tier closed keeps the words held', async () => {
        const { transport, store, lock, main } = await onScreen(false);
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
        lock.locked();
        see('hidden');
        vi.advanceTimersByTime(LOCK_SETTLE_MS);
        transport.answer('storage', 'status', 'call');
        await vi.runAllTimersAsync();
        expect(store.backend.mainTier).toBe('unsure');
        expect(main()).toEqual([]);
    });

    it('past the last status read still closed, the tier is taken as closed and what waited fails, a request with no timer too (RV18 L3)', async () => {
        const { transport, store } = await seededStore({ [ANN]: [] });
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
        try {
            void store.checkMainTier();
            transport.answer('storage', 'status', 'call');
            await vi.advanceTimersByTimeAsync(0);
            expect(store.backend.mainTier).toBe('unsure');
            // A client-module request with no timer of its own waits for the tier.
            let failed: unknown = null;
            store.backend.request('chats', 'pinned_messages', { acc: ANN, jid: MIRA }).catch((e: unknown) => (failed = e));
            for (let i = 0; i < TIER_POLLS + 2; i++) {
                await vi.advanceTimersByTimeAsync(TIER_POLL_MS);
                const asked = transport.calls('storage', 'status');
                if (asked.length && store.backend.mainTier === 'unsure') transport.answer('storage', 'status', 'call');
                await vi.advanceTimersByTimeAsync(0);
            }
            expect(store.backend.mainTier).toBe('closed');
            expect(String(failed)).toContain('the main tier is closed');
            // Back in sight, the status read again: polled anew.
            const before = transport.calls('storage', 'status').length;
            store.backend.setMainTier('unsure');
            void store.checkMainTier();
            transport.answer('storage', 'status', 'unlocked');
            await vi.advanceTimersByTimeAsync(0);
            expect(transport.calls('storage', 'status').length).toBe(before + 1);
            expect(store.backend.mainTier).toBe('open');
        } finally {
            vi.useRealTimers();
        }
    });
});
