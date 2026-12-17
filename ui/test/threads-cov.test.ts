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

/*
 * Item 7 of 0.10.1: under load libtacky tells a room send of ours
 * <Confirmed> twice: first on the stream's ack, with no stanza-id, then on
 * the room's reflection, with it (message.tcl TellServerId). A room's
 * thread is named by the stanza-id alone, so `message thread_id` asked
 * after the first answers "": "Reply in thread" on a message just sent
 * must wait for the <Confirmed> that carries the stanza-id, not say the
 * message has no id.
 */
describe('a thread opened on a room message of ours just sent', () => {
    const ROOM = 'tacky@conference.another.im';

    async function inRoom() {
        r = await rig();
        const rr = r;
        let sid = '';
        const asked: string[] = [];
        const request = rr.backend.request.bind(rr.backend);
        vi.spyOn(rr.backend, 'request').mockImplementation(((m: string, n: string, a?: Args) => {
            if (m === 'message' && n === 'thread_id') {
                asked.push(sid);
                return Promise.resolve({ thread: sid, parent: '' });
            }
            return request(m, n, a);
        }) as typeof rr.backend.request);
        rr.store.settings.set(USE_THREADS, '1');
        await rr.store.openChat(ROOM);
        await tick(20);
        const ts = 1_700_000_000_000_123;
        const sent = { id: 'own-just-sent', own_id: 'own-just-sent', origin_id: 'org-just-sent', timestamp: ts, is_outgoing: true, from_jid: `${ROOM}/ann`, nick: 'ann', server_status: '', edited: false, edited_ts: 0, retracted: false, reply_to_ts: 0, reactions: {}, content: { type: 'text', body: 'hi' } } as never;
        const confirmed = (server_id: string, moved = ts) => rr.transport.event('message', 'Confirmed', { acc: rr.acc, jid: ROOM, timestamp: ts, newtimestamp: moved, server_status: '', ...(server_id ? { server_id } : {}) });
        return { store: rr.store, sent, confirmed, asked, stanza: (s: string) => void (sid = s) };
    }

    it('waits through the first <Confirmed> (no stanza-id) for the second, and opens the thread under the stanza-id', async () => {
        const { store, sent, confirmed, asked, stanza } = await inRoom();
        const opening = threads(store).open(sent);
        await tick(5);
        // The stream's ack: confirmed, no stanza-id yet.
        confirmed('');
        await tick(5);
        expect(threads(store).pane).toBeNull();
        // The room's reflection: the stanza-id.
        stanza('sid-just-sent');
        confirmed('sid-just-sent');
        await opening;
        expect(store.ui.state.toast).not.toBe('This message has no id yet, so it cannot open a thread.');
        expect(threads(store).pane?.thread).toBe('sid-just-sent');
        expect(asked.at(-1)).toBe('sid-just-sent');
    });

    it("someone else's room row with no stanza-id is not waited for", async () => {
        const { store, sent } = await inRoom();
        await threads(store).open({ ...(sent as object), is_outgoing: false, from_jid: `${ROOM}/reed`, nick: 'reed' } as never);
        expect(store.ui.state.toast).toBe('This message has no id yet, so it cannot open a thread.');
        expect(threads(store).pane).toBeNull();
    });
});

