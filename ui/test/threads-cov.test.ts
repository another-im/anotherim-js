import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Args } from '../src/protocol/frames.js';
import { HISTORY } from '../src/protocol/mock/fixtures.js';
import { keyOf } from '../src/protocol/message-key.js';
import { USE_THREADS } from '../src/state/preferences.js';
import { threads } from '../src/state/threads.js';
import { rig, tick, type Rig } from './state-cov-helpers-a.js';
import { WAIT } from './timing.js';

/*
 * Threads when the backend does not cooperate: the list of threads or a
 * thread's repliers not read (the console says so, the chat goes on), a
 * message whose thread cannot be asked for or that has no id yet (a toast
 * says so), and a reply in the pane taken back.
 */

const MIRA = 'mira@example.org';
const ROOT = HISTORY[MIRA]!.find((m) => m.own_id === 'oid-mallard')!;

let r: Rig | null = null;
afterEach(async () => {
    vi.restoreAllMocks();
    await r?.stop();
    r = null;
});

/** The mock with threads on and Mira's chat open; `fail` names requests that reject, `answer` ones answered here. */
async function withThreads(fail: string[] = [], answer: Record<string, unknown> = {}) {
    r = await rig();
    const request = r.backend.request.bind(r.backend);
    vi.spyOn(r.backend, 'request').mockImplementation(((m: string, n: string, a?: Args) => {
        const key = `${m}.${n}${m === 'message' && n === 'history' && a?.thread ? '#thread' : ''}`;
        if (fail.includes(key)) return Promise.reject(new Error(`${key} refused`));
        if (key in answer) return Promise.resolve(answer[key]);
        return request(m, n, a);
    }) as typeof r.backend.request);
    r.store.settings.set(USE_THREADS, '1');
    await r.store.openChat(MIRA);
    await tick(20);
    return r.store;
}

describe('threads the backend will not list', () => {
    it('keeps the chat going when the threads cannot be read, and says so in the console', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        const store = await withThreads(['message.threads']);
        await threads(store).refresh();
        await vi.waitFor(() => expect(warn).toHaveBeenCalledWith('anotherim: message threads failed:', 'message.threads refused'), WAIT);
        expect(threads(store).list).toEqual([]);
    });

    it('keeps a thread faceless when its repliers cannot be read', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        const store = await withThreads(['message.history#thread']);
        await threads(store).refresh();
        // The repliers are asked for once the list is in, and refused a turn later.
        await vi.waitFor(
            () => expect(warn).toHaveBeenCalledWith('anotherim: message history (thread repliers) failed:', 'message.history#thread refused'),
            WAIT,
        );
        expect(threads(store).list.length).toBeGreaterThan(0);
        expect(threads(store).summaryFor(ROOT)).toMatchObject({ thread: 'oid-mallard', repliers: [] });
    });
});

describe('opening a thread', () => {
    it("toasts the backend's words when the thread cannot be asked for", async () => {
        const store = await withThreads(['message.thread_id']);
        await threads(store).open(ROOT);
        expect(store.ui.state.toast).toBe('message.thread_id refused');
        expect(threads(store).pane).toBeNull();
    });

    it('toasts that a message with no id yet cannot open a thread', async () => {
        const store = await withThreads([], { 'message.thread_id': { thread: '', parent: '' } });
        await threads(store).open(ROOT);
        expect(store.ui.state.toast).toBe('This message has no id yet, so it cannot open a thread.');
        expect(threads(store).pane).toBeNull();
    });

    it('takes back a reply in the pane, and only tells when there was one', async () => {
        const store = await withThreads();
        await threads(store).open(ROOT);
        const t = threads(store);
        expect(t.pane?.thread).toBeTruthy();
        const told = vi.fn();
        t.subscribe(told);
        t.cancelReply();
        expect(told).not.toHaveBeenCalled();
        t.replyTo(ROOT);
        expect(t.reply?.key).toBe(keyOf(ROOT));
        t.cancelReply();
        expect(t.reply).toBeNull();
        expect(told).toHaveBeenCalledTimes(2);
    });
});
