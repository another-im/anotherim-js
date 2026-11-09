// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Notifications, SUMMARY_KEY, keyFor, type Alert, type Notifier } from '../src/state/notifications.js';
import { NOTIFY_SOUND, NOTIFY_THROTTLE } from '../src/state/preferences.js';
import { chatRow, seededStore } from './seeded-store.js';

/*
 * Settings, Notifications' Sound and Notification throttling
 * (state/notifications.ts). The user, 2026-10-12: "if we got 10 messages
 * within 30 seconds we should get only 1 notification if Throttling is set
 * to 30 seconds. By default throttling is off."
 */

const ANN = 'ann@another.im';
const MIRA = 'mira@example.net';
const PAVEL = 'pavel@example.net';

class Recorder implements Notifier {
    shown: Array<[string, Alert]> = [];
    quiet: string[] = [];
    withdrawn: string[] = [];
    grouped?: boolean;
    ready() {
        return true;
    }
    show(key: string, a: Alert, quiet?: boolean) {
        this.shown.push([key, a]);
        if (quiet) this.quiet.push(key);
    }
    withdraw(key: string) {
        this.withdrawn.push(key);
    }
}

/** A store with Mira's and Pavel's chats, notices over a recorder, a counted sound, and the page's timers faked. */
async function wired(focused = () => false, grouped = false) {
    const seeded = await seededStore({ [ANN]: [chatRow({ jid: MIRA, name: 'Mira' }), chatRow({ jid: PAVEL, name: 'Pavel' })] });
    vi.useFakeTimers();
    const n = new Recorder();
    if (grouped) n.grouped = true;
    let sounds = 0;
    new Notifications(seeded.store, n, focused, { sound: () => void sounds++ });
    const message = (jid: string, body: string) =>
        seeded.transport.event('notify', 'Notify', { acc: ANN, jid, nick: jid.split('@')[0]!, body, unread: 1 });
    return { ...seeded, n, message, sounds: () => sounds };
}

afterEach(() => {
    vi.useRealTimers();
});

describe('Notification throttling', () => {
    it('is off by default: ten messages in thirty seconds are ten notifications, each with its sound', async () => {
        const { n, message, sounds } = await wired();
        for (let i = 0; i < 10; i++) {
            message(MIRA, `m${i}`);
            vi.advanceTimersByTime(3000);
        }
        expect(n.shown).toHaveLength(10);
        expect(sounds()).toBe(10);
        vi.advanceTimersByTime(60_000);
        expect(n.shown).toHaveLength(10);
    });

    it('at 30 s, ten messages in thirty seconds are one notification and one summary of the nine held back', async () => {
        const { store, n, message, sounds } = await wired();
        store.settings.set(NOTIFY_THROTTLE, '30');
        for (let i = 0; i < 10; i++) {
            message(MIRA, `m${i}`);
            vi.advanceTimersByTime(2900);
        }
        // The first went up, with the sound; the nine after it none.
        expect(n.shown.map(([, a]) => a.body)).toEqual(['m0']);
        expect(sounds()).toBe(1);
        // The window ends 30 s after the first: one summary, over the chat's name, keyed as its notice.
        vi.advanceTimersByTime(30_000 - 9 * 2900);
        expect(n.shown).toHaveLength(2);
        expect(n.shown[1]![0]).toBe(keyFor(ANN, MIRA));
        expect(n.shown[1]![1]).toMatchObject({ title: 'Mira', body: '9 new messages', acc: ANN, jid: MIRA });
        expect(sounds()).toBe(2);
        // Nothing more came: nothing more is shown.
        vi.advanceTimersByTime(120_000);
        expect(n.shown).toHaveLength(2);
    });

    it('shows no summary when nothing was held back, and a message after the window is shown at once', async () => {
        const { store, n, message } = await wired();
        store.settings.set(NOTIFY_THROTTLE, '10');
        message(MIRA, 'one');
        vi.advanceTimersByTime(11_000);
        expect(n.shown.map(([, a]) => a.body)).toEqual(['one']);
        message(MIRA, 'two');
        expect(n.shown.map(([, a]) => a.body)).toEqual(['one', 'two']);
    });

    it('counts the chats together, and sums several under New messages', async () => {
        const { store, n, message } = await wired();
        store.settings.set(NOTIFY_THROTTLE, '60');
        message(MIRA, 'first');
        message(MIRA, 'a');
        message(PAVEL, 'b');
        message(PAVEL, 'c');
        expect(n.shown).toHaveLength(1);
        vi.advanceTimersByTime(60_000);
        expect(n.shown[1]).toEqual([SUMMARY_KEY, expect.objectContaining({ title: 'New messages', body: '3 new messages', acc: '', jid: '' })]);
    });

    it("on Android, where the shell groups the chats, ends the window with each chat's own notice and no New messages beside them", async () => {
        // The user, 2026-10-25: "it shows '4 new messages' in notification
        // area but pushes coming decrypted or vice versa".
        const { store, n, message } = await wired(() => false, true);
        store.settings.set(NOTIFY_THROTTLE, '60');
        message(MIRA, 'first');
        message(MIRA, 'a');
        message(PAVEL, 'b');
        message(PAVEL, 'c');
        expect(n.shown).toHaveLength(1);
        vi.advanceTimersByTime(60_000);
        expect(n.shown.map(([k]) => k)).toEqual([keyFor(ANN, MIRA), keyFor(ANN, MIRA), keyFor(ANN, PAVEL)]);
        expect(n.shown.some(([k]) => k === SUMMARY_KEY)).toBe(false);
        // each the chat's newest message, counted as held, one of them ringing
        expect(n.shown[1]![1]).toMatchObject({ title: 'Mira', text: 'a', unread: 1 });
        expect(n.shown[2]![1]).toMatchObject({ title: 'Pavel', text: 'c', unread: 2 });
        expect(n.quiet).toEqual([keyFor(ANN, PAVEL)]);
    });

    it('drops a chat read meanwhile from the count', async () => {
        const { store, transport, n, message } = await wired();
        store.settings.set(NOTIFY_THROTTLE, '30');
        message(MIRA, 'first');
        message(MIRA, 'a');
        message(PAVEL, 'b');
        transport.event('message', 'OwnRead', { acc: ANN, jid: MIRA });
        vi.advanceTimersByTime(30_000);
        expect(n.shown[1]![0]).toBe(keyFor(ANN, PAVEL));
        expect(n.shown[1]![1].body).toBe('1 new message');
    });

    it('keeps throttling through a flood: one summary a window while messages keep coming', async () => {
        const { store, n, message } = await wired();
        store.settings.set(NOTIFY_THROTTLE, '30');
        // A message a second for 90 s.
        for (let i = 0; i < 90; i++) {
            message(MIRA, `m${i}`);
            vi.advanceTimersByTime(1000);
        }
        vi.advanceTimersByTime(30_000);
        // The first, then a summary at 30, 60 and 90 s, and none after.
        expect(n.shown.map(([, a]) => a.body)).toEqual(['m0', '29 new messages', '30 new messages', '30 new messages']);
    });

    it('holds nothing back for the chat on screen with the window in front: those messages are not notifications at all', async () => {
        let focused = true;
        const { store, n, message, sounds } = await wired(() => focused);
        void store.openChat(MIRA, ANN);
        store.settings.set(NOTIFY_THROTTLE, '30');
        message(MIRA, 'seen');
        vi.advanceTimersByTime(30_000);
        expect(n.shown).toEqual([]);
        expect(sounds()).toBe(0);
        focused = false;
        message(MIRA, 'away');
        expect(n.shown.map(([, a]) => a.body)).toEqual(['away']);
    });
});

describe('Sound', () => {
    it('plays with each notice shown while on, and not once turned off', async () => {
        const { store, n, message, sounds } = await wired();
        message(MIRA, 'one');
        expect(sounds()).toBe(1);
        store.settings.set(NOTIFY_SOUND, '0');
        message(MIRA, 'two');
        expect(n.shown).toHaveLength(2);
        expect(sounds()).toBe(1);
    });

    it('plays nothing for a muted chat, which shows no notice', async () => {
        const { store, n, message, sounds } = await wired();
        const { mutes } = await import('../src/state/mute.js');
        vi.spyOn(mutes(store), 'silences').mockReturnValue(true);
        message(MIRA, 'quiet');
        expect(n.shown).toEqual([]);
        expect(sounds()).toBe(0);
    });
});

/*
 * The sound for the chat on screen. The user, 2026-10-19, choosing the
 * sounds: "pair-rise i guess, but in open (current) chat its pop-soft".
 */
describe('The sound for the chat on screen', () => {
    const ROOM = 'lobby@rooms.example.net';

    /** Mira's chat open on Ann's account, a counted notice sound and chat sound, the page's timers faked. */
    async function onScreen(opts: { focused?: () => boolean; rows?: ReturnType<typeof chatRow>[]; open?: string } = {}) {
        const rows = opts.rows ?? [chatRow({ jid: MIRA, name: 'Mira' }), chatRow({ jid: PAVEL, name: 'Pavel' })];
        const seeded = await seededStore({ [ANN]: rows });
        // The chat is on screen at once; its history, which the fake backend
        // never answers, does not matter here.
        void seeded.store.openChat(opts.open ?? MIRA, ANN);
        expect(seeded.store.state.openChat).toBe(opts.open ?? MIRA);
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2026-10-19T12:00:00Z'));
        const n = new Recorder();
        let sounds = 0;
        let pops = 0;
        new Notifications(seeded.store, n, opts.focused ?? (() => true), { sound: () => void sounds++, chatSound: () => void pops++ });
        const arrive = (jid: string, message: Record<string, unknown> = {}) =>
            seeded.transport.event('message', 'New', {
                acc: ANN,
                jid,
                message: { is_outgoing: false, timestamp: Date.now() * 1000, content: { type: 'text', body: 'hi' }, ...message },
            });
        return { ...seeded, n, arrive, sounds: () => sounds, pops: () => pops };
    }

    it("pops for a message from someone else into the chat on screen, and plays no notice's sound", async () => {
        const { arrive, pops, sounds, n } = await onScreen();
        arrive(MIRA);
        expect(pops()).toBe(1);
        expect(sounds()).toBe(0);
        expect(n.shown).toEqual([]);
    });

    it('is quiet for our own message, another chat, and with the window behind', async () => {
        let focused = true;
        const { arrive, pops } = await onScreen({ focused: () => focused });
        arrive(MIRA, { is_outgoing: true });
        arrive(PAVEL);
        focused = false;
        vi.advanceTimersByTime(2_000);
        arrive(MIRA);
        expect(pops()).toBe(0);
    });

    it('is quiet for a catch-up after a reconnect, and pops at most once a second', async () => {
        const { arrive, pops } = await onScreen();
        arrive(MIRA, { timestamp: (Date.now() - 5 * 60_000) * 1000 });
        expect(pops()).toBe(0);
        arrive(MIRA);
        arrive(MIRA);
        vi.advanceTimersByTime(500);
        arrive(MIRA);
        expect(pops()).toBe(1);
        vi.advanceTimersByTime(600);
        arrive(MIRA);
        expect(pops()).toBe(2);
    });

    it('is quiet for a muted chat and with Sound off', async () => {
        const muted = await onScreen({ rows: [chatRow({ jid: MIRA, name: 'Mira', muted: 1, muted_until: 'never' })] });
        muted.arrive(MIRA);
        expect(muted.pops()).toBe(0);
        vi.useRealTimers();
        const off = await onScreen();
        off.store.settings.set(NOTIFY_SOUND, '0');
        off.arrive(MIRA);
        expect(off.pops()).toBe(0);
    });

    it("pops for a room's message, named bare, while the list's `room?join` is open", async () => {
        const { arrive, pops } = await onScreen({ rows: [chatRow({ jid: `${ROOM}?join`, name: 'Lobby', groupchat: true })], open: `${ROOM}?join` });
        arrive(ROOM, { nick: 'mira' });
        expect(pops()).toBe(1);
    });
});

/*
 * A picture open over the chat (the user, 2026-10-24: "notifications are
 * not working when viewing pictures and receiving messages in same chat
 * (should work so chat should go 'unfocused')"): the chat under a media
 * viewer is not on screen, so libtacky alerts for it and its notice goes up,
 * with the notice's sound, though the window is in front.
 */
describe('a message into the chat under a media viewer', () => {
    async function viewing(over: 'media-viewer' | 'media-browser' = 'media-viewer') {
        const seeded = await seededStore({ [ANN]: [chatRow({ jid: MIRA, name: 'Mira' }), chatRow({ jid: PAVEL, name: 'Pavel' })] });
        void seeded.store.openChat(MIRA, ANN);
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2026-10-24T12:00:00Z'));
        const n = new Recorder();
        let sounds = 0;
        let pops = 0;
        new Notifications(seeded.store, n, () => true, { sound: () => void sounds++, chatSound: () => void pops++ });
        seeded.store.ui.open(over, {});
        const notify = (jid: string) => seeded.transport.event('notify', 'Notify', { acc: ANN, jid, nick: 'Mira', body: 'look at this one', unread: 1 });
        const arrive = (jid: string) =>
            seeded.transport.event('message', 'New', {
                acc: ANN,
                jid,
                message: { is_outgoing: false, timestamp: Date.now() * 1000, content: { type: 'text', body: 'look at this one' } },
            });
        return { ...seeded, n, notify, arrive, sounds: () => sounds, pops: () => pops };
    }

    it('is notified, with the notice and its sound, the window in front', async () => {
        const { n, notify, arrive, sounds, pops } = await viewing();
        arrive(MIRA);
        notify(MIRA);
        expect(n.shown.map(([k, a]) => [k, a.title, a.body])).toEqual([[keyFor(ANN, MIRA), 'Mira', 'look at this one']]);
        expect(sounds()).toBe(1);
        // The notice sounds; the open chat's quieter pop does not as well.
        expect(pops()).toBe(0);
    });

    it('so it is under the media browser', async () => {
        const { n, notify } = await viewing('media-browser');
        notify(MIRA);
        expect(n.shown).toHaveLength(1);
    });

    it('another chat is notified with the window in front too, and the viewer closed the chat pops again', async () => {
        const { n, store, notify, arrive, pops } = await viewing();
        notify(PAVEL);
        expect(n.shown.map(([k]) => k)).toEqual([keyFor(ANN, PAVEL)]);
        n.shown.length = 0;
        store.ui.closeKind('media-viewer');
        notify(MIRA);
        expect(n.shown).toEqual([]);
        arrive(MIRA);
        expect(pops()).toBe(1);
    });
});
