// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { HISTORY } from '../src/protocol/mock/fixtures.js';
import type { Message } from '../src/protocol/model.js';
import { Store } from '../src/state/store.js';
import { roomThreads } from '../src/state/room-threads.js';
import { threads } from '../src/state/threads.js';
import { USE_THREADS } from '../src/state/preferences.js';
import '../src/views/threads.js';
import { WAIT } from './timing.js';

/* How often the open chat's threads' list is asked again while thread messages come, and what the Threads sheet draws before its whole list is in. */

const ACC = 'ann@another.im';
const MIRA = 'mira@example.org';
const ROOM = 'tacky@conference.another.im';
const IN_THREAD: Record<string, Message> = {
    [ROOM]: HISTORY[ROOM]!.find((m) => m.thread === 'sid-tcl9')!,
    [MIRA]: HISTORY[MIRA]!.find((m) => m.thread === 'oid-mallard')!,
};
const settle = (ms = 80) => new Promise((r) => setTimeout(r, ms));

async function onMock() {
    const backend = new Backend(new MockTransport({ autoScript: false }), { timeoutMs: 2000 });
    await backend.start();
    const store = new Store(backend);
    await store.begin();
    store.settings.set(USE_THREADS, '1');
    threads(store);
    roomThreads(store);
    const lists: Array<Record<string, unknown>> = [];
    let hold: Promise<void> | null = null;
    const request = backend.request.bind(backend);
    vi.spyOn(backend, 'request').mockImplementation(async (m, n, a) => {
        if (`${m}.${n}` === 'message.threads') {
            lists.push(a ?? {});
            if (!a?.light && hold) await hold;
        }
        return request(m, n, a);
    });
    const emit = (name: string, args: Record<string, unknown>) =>
        backend.notify('mock', 'emit', { module: 'message', name, args: { acc: ACC, ...args } } as never);
    // A thread message as libtacky tells it: the row, then the moved list.
    const threadMessage = (jid: string, i: number) => {
        const m = IN_THREAD[jid]!;
        emit('New', { jid, message: { ...m, id: 9000 + i, server_id: `sid-burst-${i}`, timestamp: m.timestamp + i } });
        emit('Threads', { jid });
    };
    const holdWhole = () => {
        let release = () => {};
        hold = new Promise<void>((r) => (release = r));
        return () => {
            hold = null;
            release();
        };
    };
    return { backend, store, lists, threadMessage, holdWhole };
}

afterEach(() => {
    document.body.replaceChildren();
    vi.restoreAllMocks();
});

describe('the open chat’s threads’ list asked again', () => {
    it('once for a thread message in a room read as a timeline, not once at once and once after the burst', async () => {
        const { backend, store, lists, threadMessage } = await onMock();
        await store.openChat(ROOM);
        await vi.waitFor(() => expect(lists.length).toBe(1), WAIT);
        await settle(400);
        lists.length = 0;
        threadMessage(ROOM, 1);
        await settle(700);
        expect(lists).toEqual([{ acc: ACC, chat: ROOM, light: true }]);
        await backend.stop();
    });

    it('while thread messages keep coming closer together than the wait, not only once they stop', async () => {
        const { backend, store, lists, threadMessage } = await onMock();
        await store.openChat(MIRA);
        await vi.waitFor(() => expect(lists.length).toBe(1), WAIT);
        await settle(400);
        lists.length = 0;
        // 2.4 s of one message every 120 ms: under the 250 ms wait each time.
        for (let i = 0; i < 20; i++) {
            threadMessage(MIRA, i);
            await settle(120);
        }
        expect(lists.length).toBeGreaterThanOrEqual(1);
        await backend.stop();
    });
});

describe('the Threads sheet', () => {
    it('draws no "Thread <id>" rows from the light list while the whole one is on its way', async () => {
        const { backend, store, lists, holdWhole } = await onMock();
        await store.openChat(ROOM);
        await vi.waitFor(() => expect(threads(store).list.length).toBeGreaterThan(0), WAIT);
        const release = holdWhole();
        const sheet = document.createElement('aim-threads-sheet');
        Object.assign(sheet, { store });
        document.body.appendChild(sheet);
        await vi.waitFor(() => expect(lists.some((a) => !a.light)).toBe(true), WAIT);
        await sheet.updateComplete;
        const text = () => sheet.shadowRoot!.textContent ?? '';
        expect(text()).not.toContain('Thread sid-');
        expect(text()).not.toContain('No threads in this chat yet.');
        release();
        await vi.waitFor(() => expect(sheet.shadowRoot!.querySelectorAll('li').length).toBeGreaterThan(0), WAIT);
        expect(text()).not.toContain('Thread sid-');
        await backend.stop();
    });
});
