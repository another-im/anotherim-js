// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Notifications, SUMMARY_KEY, keyFor, type Alert, type Notifier } from '../src/state/notifications.js';
import { NOTIFY_THROTTLE } from '../src/state/preferences.js';
import { chatRow, seededStore } from './seeded-store.js';

/*
 * A message sent quietly (https://ns.another.im/silent/0; libtacky's `notify <Notify>`
 * and `<Sealed>` say `silent`). The user, 2026-10-26: "tell my friend at
 * night ... so I'll send silently". The design (silent-scheduled-design.md
 * §2): shown and counted as any message, only the alert is quiet -- the
 * notifier's quiet form, no notice sound, no pop in the open chat.
 */

const ANN = 'ann@another.im';
const MIRA = 'mira@example.net';
const PAVEL = 'pavel@example.net';

class Recorder implements Notifier {
    shown: Array<[string, Alert]> = [];
    quiet: string[] = [];
    grouped?: boolean;
    ready() {
        return true;
    }
    show(key: string, a: Alert, quiet?: boolean) {
        this.shown.push([key, a]);
        if (quiet) this.quiet.push(key);
    }
    withdraw() {}
}

async function wired(opts: { grouped?: boolean; focused?: () => boolean } = {}) {
    const seeded = await seededStore({ [ANN]: [chatRow({ jid: MIRA, name: 'Mira' }), chatRow({ jid: PAVEL, name: 'Pavel' })] });
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-10-26T03:00:00Z'));
    const n = new Recorder();
    if (opts.grouped) n.grouped = true;
    let sounds = 0;
    let pops = 0;
    new Notifications(seeded.store, n, opts.focused ?? (() => false), { sound: () => void sounds++, chatSound: () => void pops++ });
    const message = (jid: string, body: string, extra: Record<string, unknown> = {}) =>
        seeded.transport.event('notify', 'Notify', { acc: ANN, jid, nick: jid.split('@')[0]!, body, unread: 1, ...extra });
    return { ...seeded, n, message, sounds: () => sounds, pops: () => pops };
}

afterEach(() => {
    vi.useRealTimers();
});

describe('a message sent quietly', () => {
    it('is shown with its words, marked silent, in the quiet form, and plays no sound', async () => {
        const { n, message, sounds } = await wired();
        message(MIRA, 'sleep well', { silent: true });
        expect(n.shown).toEqual([[keyFor(ANN, MIRA), expect.objectContaining({ title: 'Mira', body: 'sleep well', silent: true })]]);
        expect(n.quiet).toEqual([keyFor(ANN, MIRA)]);
        expect(sounds()).toBe(0);
    });

    it('reads the flag however the wire spells it, and a loud one stays loud', async () => {
        const { n, message, sounds } = await wired();
        message(MIRA, 'a', { silent: 1 });
        message(MIRA, 'b', { silent: '1' });
        message(MIRA, 'c', { silent: false });
        message(MIRA, 'd');
        expect(n.shown.map(([, a]) => [a.body, !!a.silent])).toEqual([
            ['a', true],
            ['b', true],
            ['c', false],
            ['d', false],
        ]);
        expect(n.shown[3]![1]).not.toHaveProperty('silent');
        expect(sounds()).toBe(2);
    });

    it('a mention sent quietly is still a mention, and still quiet', async () => {
        const { n, message, sounds } = await wired();
        message(MIRA, '@ann', { silent: true, mention: true });
        expect(n.shown[0]![1]).toMatchObject({ mention: true, silent: true });
        expect(sounds()).toBe(0);
    });

    it('locked away (`notify <Sealed>`), is counted as any and shown quietly', async () => {
        const { n, transport, sounds } = await wired();
        transport.event('notify', 'Sealed', { acc: ANN, chat: MIRA, kind: 'chat', count: 1, silent: true });
        expect(n.shown).toEqual([[keyFor(ANN, MIRA), expect.objectContaining({ sealed: true, silent: true, unread: 1 })]]);
        expect(n.quiet).toEqual([keyFor(ANN, MIRA)]);
        expect(sounds()).toBe(0);
    });

    it('locked away and unreadable here (`unreadable`, issue #271), is said so while alone, and counted beside others whichever came first', async () => {
        const { n, transport } = await wired();
        const words = "Encrypted message you can't read on this device";
        const sealed = (id: string, over: Record<string, unknown> = {}) => {
            transport.event('notify', 'Sealed', { acc: ANN, chat: MIRA, kind: 'chat', id, ...over });
            const a = n.shown.at(-1)![1];
            return [a.body, a.unread];
        };
        expect(sealed('m1', { unreadable: 'not_for_us' })).toEqual([words, 1]);
        expect(sealed('m2')).toEqual(['2 new messages', 2]);
        transport.event('notify', 'SealedRead', { acc: ANN, chat: MIRA });
        expect(sealed('m3')).toEqual(['1 new message', 1]);
        expect(sealed('m4', { unreadable: 'not_for_us' })).toEqual(['2 new messages', 2]);
    });

    it('does not pop into the chat on screen', async () => {
        const { store, transport, pops } = await wired({ focused: () => true });
        void store.openChat(MIRA, ANN);
        const arrive = (message: Record<string, unknown>) =>
            transport.event('message', 'New', {
                acc: ANN,
                jid: MIRA,
                message: { is_outgoing: false, timestamp: Date.now() * 1000, content: { type: 'text', body: 'hi' }, ...message },
            });
        arrive({ silent: 1 });
        arrive({ silent: true });
        // Nor does an archive's tombstone stored as a row of its own (libtacky 1.2.26, a retracted <New>).
        arrive({ retracted: true, content: { type: 'text', body: '' } });
        expect(pops()).toBe(0);
        arrive({});
        expect(pops()).toBe(1);
    });
});

describe('the throttle with messages sent quietly', () => {
    it("holds them back as any, and the window's summary is quiet when all it held were", async () => {
        const { store, n, message, sounds } = await wired();
        store.settings.set(NOTIFY_THROTTLE, '30');
        message(MIRA, 'first');
        message(MIRA, 'q1', { silent: true });
        message(PAVEL, 'q2', { silent: true });
        expect(sounds()).toBe(1);
        vi.advanceTimersByTime(30_000);
        expect(n.shown[1]).toEqual([SUMMARY_KEY, expect.objectContaining({ body: '2 new messages', silent: true })]);
        expect(sounds()).toBe(1);
    });

    it('rings for the summary when one of them was loud, and the one chat\'s summary is loud if any of its messages was', async () => {
        const { store, n, message, sounds } = await wired();
        store.settings.set(NOTIFY_THROTTLE, '30');
        message(MIRA, 'first');
        message(MIRA, 'q', { silent: true });
        message(MIRA, 'loud');
        message(MIRA, 'q again', { silent: true });
        vi.advanceTimersByTime(30_000);
        expect(n.shown[1]![1]).toMatchObject({ body: '3 new messages' });
        expect(n.shown[1]![1]).not.toHaveProperty('silent');
        expect(sounds()).toBe(2);
    });

    it("on Android, rings once for the first loud chat and keeps a chat that was all quiet on the quiet channel", async () => {
        const { store, n, message, sounds } = await wired({ grouped: true });
        store.settings.set(NOTIFY_THROTTLE, '30');
        message(PAVEL, 'first');
        message(MIRA, 'q', { silent: true });
        message(PAVEL, 'loud');
        vi.advanceTimersByTime(30_000);
        const ended = n.shown.slice(1).map(([k, a]) => [k, !!a.silent]);
        expect(ended).toEqual([
            [keyFor(ANN, MIRA), true],
            [keyFor(ANN, PAVEL), false],
        ]);
        // Mira's quiet, Pavel's the one sound of the window's end.
        expect(n.quiet).toEqual([keyFor(ANN, MIRA)]);
        expect(sounds()).toBe(2);
    });
});
