// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import { macDesktop, noticeShellContext, noticeShellSync } from '../src/state/notice-shell.js';
import { keyFor } from '../src/state/notifications.js';
import { unreadableWords } from '../src/protocol/model.js';
import { syncStore } from '../src/state/sync.js';
import { chatRow, seededStore } from './seeded-store.js';

/*
 * What the Mac's shell is told of the notices (state/notice-shell.ts,
 * macos-2 and macos-8): the chats' names and quiet, the throttle, the
 * sound, the actions' words; told at once, then once per burst of changes,
 * and only when it changed.
 */

const ANN = 'ann@another.im';
const MIRA = 'mira@example.net';
const ROOM = 'lobby@rooms.example.net';

describe('the notice context for the Mac shell', () => {
    it("names every chat, a room's quiet, the sound and the words", async () => {
        const { store } = await seededStore({ [ANN]: [chatRow({ jid: MIRA, name: 'Mira Kask' }), chatRow({ jid: ROOM, name: 'Lobby', groupchat: true })] });
        const ctx = JSON.parse(noticeShellContext(store)) as {
            chats: Record<string, { name: string; room: boolean; quiet: number }>;
            throttle: boolean;
            sound: string;
            words: Record<string, unknown>;
        };
        expect(ctx.chats[keyFor(ANN, MIRA)]).toEqual({ name: 'Mira Kask', room: false, quiet: 0 });
        // A room alerts on mentions only unless set to every message.
        expect(ctx.chats[keyFor(ANN, ROOM)]).toEqual({ name: 'Lobby', room: true, quiet: 1 });
        expect(ctx.throttle).toBe(false);
        expect(ctx.sound).toBe('rising-pair');
        expect(ctx.words).toEqual({ reply: 'Reply', read: 'Mark read', send: 'Send', placeholder: 'Message', unreadable: unreadableWords(), files: { picture: 'Picture', video: 'Video', voice: 'Voice message', audio: 'Audio', file: 'File', app: 'App' } });
        store.settings.set('notify_sound', '0');
        store.settings.set('notify_throttle', '30');
        const off = JSON.parse(noticeShellContext(store)) as { throttle: boolean; sound: string };
        expect(off).toMatchObject({ throttle: true, sound: '' });
    });

    it('leaves a secret chat and a room with somebody hidden to the page', async () => {
        const otr = `${MIRA}/phone`;
        const { store, transport } = await seededStore({
            [ANN]: [chatRow({ jid: MIRA }), chatRow({ jid: otr, name: 'Mira', kind: 'secret' }), chatRow({ jid: ROOM, groupchat: true })],
        });
        const chats = () => (JSON.parse(noticeShellContext(store)) as { chats: Record<string, { page?: boolean }> }).chats;
        expect(chats()[keyFor(ANN, otr)]?.page).toBe(true);
        expect(chats()[keyFor(ANN, MIRA)]?.page).toBeUndefined();
        expect(chats()[keyFor(ANN, ROOM)]?.page).toBeUndefined();
        syncStore(store);
        transport.event('sync', 'Changed', { acc: ANN, ns: 'shared', key: `hide/${ROOM}/nick:Bob`, value: '{"nick":"Bob","at":1}', deleted: false, ts: 1, remote: true });
        await vi.waitFor(() => expect(chats()[keyFor(ANN, ROOM)]?.page).toBe(true));
    });

    /** Timers the test runs by hand. */
    function handTimers() {
        let due: (() => void) | null = null;
        return {
            timers: {
                setTimeout: ((fn: () => void) => {
                    due = fn;
                    return 1;
                }) as unknown as typeof setTimeout,
                clearTimeout: (() => {
                    due = null;
                }) as unknown as typeof clearTimeout,
            },
            run() {
                const fn = due;
                due = null;
                fn?.();
            },
            get pending() {
                return due !== null;
            },
        };
    }

    it('tells the shell at once, then once per burst of changes, and nothing unchanged', async () => {
        const { store } = await seededStore({ [ANN]: [chatRow({ jid: MIRA, name: 'Mira' })] });
        const t = handTimers();
        const told: string[] = [];
        const stop = noticeShellSync(store, { context: (json) => void told.push(json) }, t.timers);
        expect(told).toHaveLength(1);
        store.settings.set('notify_sound_name', 'bell');
        store.settings.set('notify_sound_name', 'drop');
        expect(told).toHaveLength(1);
        t.run();
        expect(told).toHaveLength(2);
        expect(JSON.parse(told[1]!).sound).toBe('drop');
        // A change that changes nothing the shell reads is not told.
        store.settings.set('notify_throttle', '0');
        t.run();
        expect(told).toHaveLength(2);
        store.settings.set('notify_sound_name', 'chime');
        expect(t.pending).toBe(true);
        stop();
        expect(t.pending).toBe(false);
        expect(told).toHaveLength(2);
    });

    it('tells again after a refusal, and warns', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        try {
            const { store } = await seededStore({ [ANN]: [] });
            const t = handTimers();
            let calls = 0;
            noticeShellSync(
                store,
                {
                    context: () => {
                        calls++;
                        if (calls === 1) throw new Error('no shell');
                    },
                },
                t.timers,
            );
            expect(warn).toHaveBeenCalled();
            // Nothing changed, but the last one never arrived: told again.
            store.settings.set('notify_throttle', '0');
            t.run();
            expect(calls).toBe(2);
        } finally {
            warn.mockRestore();
        }
    });

    it('runs on a Mac only', () => {
        expect(macDesktop('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15')).toBe(true);
        expect(macDesktop('Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15')).toBe(false);
        expect(macDesktop('Mozilla/5.0 (Windows NT 10.0; Win64; x64)')).toBe(false);
    });
});
