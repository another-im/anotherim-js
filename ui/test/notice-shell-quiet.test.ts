// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/*
 * The desktop shell's say over the notice sound and its Reply box (the
 * shell audit of 2026-11-02, windows-2 and windows-5): on Windows the toast
 * goes up without a banner and the page plays no sound while the user is
 * busy (a full-screen app, a presentation, Do Not Disturb), which
 * `notify_show` answers; a chat's toast carries a Reply box whose text the
 * page sends to that chat.
 */
const shell = vi.hoisted(() => ({
    on: new Map<string, (e: { payload: Record<string, string> }) => void>(),
}));
vi.mock('@tauri-apps/api/event', () => ({
    listen: async (name: string, fn: (e: { payload: Record<string, string> }) => void) => {
        shell.on.set(name, fn);
        return () => undefined;
    },
}));
const invoke = vi.fn(async (_cmd: string, _args?: unknown) => undefined as unknown);

import { drafts } from '../src/state/drafts.js';
import { NOTIFY_ANSWER_MS, Notifications, SUMMARY_KEY, TauriNotifier, keyFor, type Alert, type Notifier } from '../src/state/notifications.js';
import { chatRow, seededStore } from './seeded-store.js';
import { flush } from './fake-transport.js';
import { WAIT } from './timing.js';

const ANN = 'ann@another.im';
const MIRA = 'mira@example.net';

function alert(over: Partial<Alert> = {}): Alert {
    return { acc: ANN, jid: MIRA, title: 'Mira', body: 'hi', unread: 1, mention: false, ...over };
}

/** A notifier whose shell answers `sounds` for each notice. */
class Answering implements Notifier {
    shown: string[] = [];
    constructor(public sounds: boolean | undefined) {}
    ready() {
        return true;
    }
    show(key: string): Promise<boolean> {
        this.shown.push(key);
        return Promise.resolve(this.sounds !== false);
    }
    withdraw() {}
}

async function wired(sounds: boolean | undefined) {
    const seeded = await seededStore({ [ANN]: [chatRow({ jid: MIRA, name: 'Mira' })] });
    const n = new Answering(sounds);
    let played = 0;
    const notifications = new Notifications(seeded.store, n, () => false, { sound: () => void played++ });
    const message = (body: string, extra: Record<string, unknown> = {}) =>
        seeded.transport.event('notify', 'Notify', { acc: ANN, jid: MIRA, nick: 'mira', body, unread: 1, ...extra });
    return { ...seeded, n, notifications, message, played: () => played };
}

describe('the notice sound as the shell says', () => {
    it('plays once the shell says yes', async () => {
        const { n, message, played } = await wired(true);
        message('tea?');
        await vi.waitFor(() => expect(played()).toBe(1), WAIT);
        expect(n.shown).toEqual([keyFor(ANN, MIRA)]);
    });

    it('stays quiet when the shell says the user is busy, the notice still shown', async () => {
        const { n, message, played } = await wired(false);
        message('tea?');
        for (let i = 0; i < 5; i++) await flush();
        expect(n.shown).toEqual([keyFor(ANN, MIRA)]);
        expect(played()).toBe(0);
    });

    it('a message sent quietly asks nothing and plays nothing', async () => {
        const { message, played } = await wired(true);
        message('sh', { silent: true });
        for (let i = 0; i < 5; i++) await flush();
        expect(played()).toBe(0);
    });
});

describe("a reply typed into a chat's notice", () => {
    it('is sent to that chat; an empty one is not', async () => {
        const { store, notifications } = await wired(true);
        const send = vi.spyOn(store.api, 'messageSend').mockResolvedValue(1);
        notifications.reply(ANN, MIRA, 'on my way');
        notifications.reply(ANN, MIRA, '   ');
        notifications.reply('', MIRA, 'nobody');
        expect(send.mock.calls).toEqual([[ANN, MIRA, 'on my way']]);
    });

    it('a refused send is given back: the reason logged, the words in the composer', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        const { store, notifications } = await wired(true);
        vi.spyOn(store.api, 'messageSend').mockRejectedValue(new Error('offline'));
        notifications.reply(ANN, MIRA, 'hi');
        await vi.waitFor(() => expect(warn).toHaveBeenCalledWith('anotherim: a reply from a notice was not sent', 'offline'), WAIT);
        expect(drafts(store).get(ANN, MIRA).text).toBe('hi');
        warn.mockRestore();
    });
});

describe('TauriNotifier: the Reply box and the answer', () => {
    const g = globalThis as { __TAURI_INTERNALS__?: unknown };
    const asked = () => invoke.mock.calls.filter(([c]) => c === 'notify_show').map(([, a]) => a);

    beforeEach(() => {
        invoke.mockReset();
        invoke.mockImplementation(async () => true);
        g.__TAURI_INTERNALS__ = { invoke };
        shell.on.clear();
    });
    afterEach(() => {
        delete g.__TAURI_INTERNALS__;
    });

    it("offers a Reply box on a chat's notice, not on a sealed one or the summary", async () => {
        const tauri = new TauriNotifier(() => undefined, () => undefined);
        await tauri.show(keyFor(ANN, MIRA), alert());
        await tauri.show(keyFor(ANN, MIRA), alert({ sealed: true }));
        await tauri.show(SUMMARY_KEY, alert({ acc: '', jid: '' }));
        expect(asked()).toEqual([
            { key: keyFor(ANN, MIRA), title: 'Mira', body: 'hi', icon: null, acc: ANN, jid: MIRA, replyLabel: 'Reply', replyHint: 'Write a message…' },
            { key: keyFor(ANN, MIRA), title: 'Mira', body: 'hi', icon: null, acc: ANN, jid: MIRA },
            { key: SUMMARY_KEY, title: 'Mira', body: 'hi', icon: null },
        ]);
    });

    it('offers Mark read beside the Reply box where it is handled, and hands the press to the chat', async () => {
        const reads: Array<[string, string, string | undefined, boolean | undefined]> = [];
        const tauri = new TauriNotifier(() => undefined, () => undefined, undefined, (acc, jid, row, named) => void reads.push([acc, jid, row, named]));
        await vi.waitFor(() => expect(shell.on.has('notification://read')).toBe(true), WAIT);
        await tauri.show(keyFor(ANN, MIRA), alert({ row: 'm7' }));
        await tauri.show(keyFor(ANN, MIRA), alert({ sealed: true }));
        expect(asked()).toEqual([
            { key: keyFor(ANN, MIRA), title: 'Mira', body: 'hi', icon: null, acc: ANN, jid: MIRA, replyLabel: 'Reply', replyHint: 'Write a message…', readLabel: 'Mark read', row: 'm7', actions: true },
            { key: keyFor(ANN, MIRA), title: 'Mira', body: 'hi', icon: null, acc: ANN, jid: MIRA },
        ]);
        const read = shell.on.get('notification://read')!;
        // The sealed notice replaced the alert kept for the key: it names no message.
        await tauri.show(keyFor(ANN, MIRA), alert({ row: 'm8' }));
        read({ payload: { key: keyFor(ANN, MIRA), acc: ANN, jid: MIRA } });
        // One from before the page loaded: the chat as the shell names it; the summary names none.
        read({ payload: { key: keyFor(ANN, 'old@example.net'), acc: ANN, jid: 'old@example.net' } });
        read({ payload: { key: SUMMARY_KEY, acc: '', jid: '' } });
        expect(reads).toEqual([
            [ANN, MIRA, 'm8', undefined],
            [ANN, 'old@example.net', undefined, true],
        ]);
    });

    it('offers none without a reply handler', async () => {
        const tauri = new TauriNotifier(() => undefined);
        await tauri.show(keyFor(ANN, MIRA), alert());
        expect(asked()).toEqual([{ key: keyFor(ANN, MIRA), title: 'Mira', body: 'hi', icon: null, acc: ANN, jid: MIRA }]);
    });

    it("answers the shell's say, yes from a shell that does not say or fails", async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        const tauri = new TauriNotifier(() => undefined);
        invoke.mockImplementationOnce(async () => false);
        expect(await tauri.show(keyFor(ANN, MIRA), alert())).toBe(false);
        invoke.mockImplementationOnce(async () => null);
        expect(await tauri.show(keyFor(ANN, MIRA), alert())).toBe(true);
        invoke.mockRejectedValueOnce(new Error('no bus'));
        expect(await tauri.show(keyFor(ANN, MIRA), alert())).toBe(true);
        warn.mockRestore();
    });

    it('warns once when the shell does not answer a show in time, and not when it does', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        vi.useFakeTimers();
        try {
            const tauri = new TauriNotifier(() => undefined);
            let answer!: (v: boolean) => void;
            invoke.mockImplementationOnce(() => new Promise((r) => (answer = r)));
            const shown = tauri.show(keyFor(ANN, MIRA), alert());
            await vi.advanceTimersByTimeAsync(NOTIFY_ANSWER_MS - 1);
            expect(warn).not.toHaveBeenCalled();
            await vi.advanceTimersByTimeAsync(1);
            expect(warn.mock.calls).toEqual([['anotherim: notify_show not answered', keyFor(ANN, MIRA)]]);
            await vi.advanceTimersByTimeAsync(NOTIFY_ANSWER_MS * 3);
            expect(warn).toHaveBeenCalledTimes(1);
            // Answered late: still waited for, and its word kept.
            answer(false);
            expect(await shown).toBe(false);
            // Answered in time: nothing said.
            warn.mockClear();
            expect(await tauri.show(keyFor(ANN, MIRA), alert())).toBe(true);
            await vi.advanceTimersByTimeAsync(NOTIFY_ANSWER_MS * 2);
            expect(warn).not.toHaveBeenCalled();
        } finally {
            vi.useRealTimers();
            warn.mockRestore();
        }
    });

    it('hands a reply to the chat whose notice it came from, and nothing for one withdrawn or unknown', async () => {
        const replies: Array<[string, string, string, string | undefined]> = [];
        const tauri = new TauriNotifier(() => undefined, (acc, jid, text, row) => void replies.push([acc, jid, text, row]));
        await vi.waitFor(() => expect(shell.on.has('notification://reply')).toBe(true), WAIT);
        await tauri.show(keyFor(ANN, MIRA), alert({ row: 'm1761900000123456' }));
        const room = 'lobby@rooms.example.net';
        await tauri.show(keyFor(ANN, room), alert({ jid: room }));
        tauri.withdraw(keyFor(ANN, room));
        const reply = shell.on.get('notification://reply')!;
        reply({ payload: { key: keyFor(ANN, MIRA), text: 'soon' } });
        reply({ payload: { key: keyFor(ANN, room), text: 'late' } });
        reply({ payload: { key: 'never shown', text: 'x' } });
        reply({ payload: { key: keyFor(ANN, MIRA), text: '' } });
        expect(replies).toEqual([[ANN, MIRA, 'soon', 'm1761900000123456']]);
        await vi.waitFor(() => expect(invoke.mock.calls.some(([c]) => c === 'notify_withdraw')).toBe(true), WAIT);
    });

    it('hands a reply from a notice it did not post to the chat the shell names: one from before the page reloaded', async () => {
        const replies: Array<[string, string, string, string | undefined, boolean | undefined]> = [];
        new TauriNotifier(() => undefined, (acc, jid, text, row, named) => void replies.push([acc, jid, text, row, named]));
        await vi.waitFor(() => expect(shell.on.has('notification://reply')).toBe(true), WAIT);
        const reply = shell.on.get('notification://reply')!;
        reply({ payload: { key: keyFor(ANN, MIRA), text: 'soon', acc: ANN, jid: MIRA } });
        // The throttle's summary names no chat, and an empty box sends nothing.
        reply({ payload: { key: SUMMARY_KEY, text: 'x', acc: '', jid: '' } });
        reply({ payload: { key: keyFor(ANN, MIRA), text: '', acc: ANN, jid: MIRA } });
        expect(replies).toEqual([[ANN, MIRA, 'soon', undefined, true]]);
    });
});
