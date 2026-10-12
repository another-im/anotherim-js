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

/** A store with Mira's and Pavel's chats, notices over a recorder, a counted sound, and the page's timers faked. */
async function wired(focused = () => false) {
    const seeded = await seededStore({ [ANN]: [chatRow({ jid: MIRA, name: 'Mira' }), chatRow({ jid: PAVEL, name: 'Pavel' })] });
    vi.useFakeTimers();
    const n = new Recorder();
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

    it('holds nothing back while the window is in front: those messages are not notifications at all', async () => {
        let focused = true;
        const { store, n, message, sounds } = await wired(() => focused);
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
