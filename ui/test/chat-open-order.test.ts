// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { Store } from '../src/state/store.js';
import { roomThreads } from '../src/state/room-threads.js';
import { threads } from '../src/state/threads.js';
import { USE_THREADS } from '../src/state/preferences.js';
import '../src/views/features.js';
import '../src/views/chat-view.js';

/* What a chat's opening waits for: its page first, the threads' list after it is on screen, its visible rows before the rest. */

const ACC = 'ann@another.im';
const MIRA = 'mira@example.org';
const ROOM = 'tacky@conference.another.im';
const settle = (ms = 80) => new Promise((r) => setTimeout(r, ms));

async function onMock(useThreads: boolean) {
    const backend = new Backend(new MockTransport({ autoScript: false }), { timeoutMs: 2000 });
    await backend.start();
    const store = new Store(backend);
    await store.begin();
    if (useThreads) store.settings.set(USE_THREADS, '1');
    threads(store);
    roomThreads(store);
    const asked: Array<{ what: string; args: Record<string, unknown> }> = [];
    const request = backend.request.bind(backend);
    vi.spyOn(backend, 'request').mockImplementation((m, n, a) => {
        asked.push({ what: `${m}.${n}`, args: a ?? {} });
        return request(m, n, a);
    });
    return { backend, store, asked, lists: () => asked.filter((x) => x.what === 'message.threads') };
}

afterEach(() => {
    document.body.replaceChildren();
    vi.restoreAllMocks();
});

describe('the threads’ list of a chat opened', () => {
    it('is asked for after the chat’s page, once for both its readers, and light', async () => {
        const { backend, store, asked, lists } = await onMock(true);
        await store.openChat(ROOM);
        await settle();
        expect(lists().map((x) => x.args)).toEqual([{ acc: ACC, chat: ROOM, light: true }]);
        const at = (w: string) => asked.findIndex((x) => x.what === w);
        expect(at('message.history')).toBeLessThan(at('message.threads'));
        expect(threads(store).list.length).toBeGreaterThan(0);
        // As libtacky 1.4.0 answers `light`: title and unread left out, not "" and 0.
        for (const r of threads(store).list) {
            expect(r).not.toHaveProperty('title');
            expect(r).not.toHaveProperty('unread');
            expect(r).not.toHaveProperty('root');
            expect(r).not.toHaveProperty('last');
            expect(r.root_ts).toBe(0);
        }
        expect(roomThreads(store).offered(ACC, ROOM)).toBe(true);
        await backend.stop();
    });

    it('is not asked for a chat left at once', async () => {
        const { backend, store, lists } = await onMock(true);
        void store.openChat(ROOM);
        await store.openChat(MIRA);
        await settle();
        expect(lists().map((x) => x.args.chat)).toEqual([MIRA]);
        expect(threads(store).list.every((r) => r.thread !== 'sid-tcl9')).toBe(true);
        await backend.stop();
    });

    it('is the whole one for a room turned to its threads, which opens on General', async () => {
        const { backend, store, lists } = await onMock(false);
        await store.openChat(ROOM);
        await settle();
        const rt = roomThreads(store);
        rt.setMode(ACC, ROOM, 'threads');
        expect(rt.current(ACC, ROOM)).toBe('');
        await settle();
        expect(lists().at(-1)!.args).toEqual({ acc: ACC, chat: ROOM, general: true });
        expect(rt.list(ACC, ROOM).some((r) => r.thread === '' && r.last)).toBe(true);
        rt.setMode(ACC, ROOM, 'timeline');
        await backend.stop();
    });
});
