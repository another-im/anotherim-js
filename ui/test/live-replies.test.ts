import { describe, expect, it } from 'vitest';
import { TackyApi } from '../src/protocol/api.js';
import type { JsonValue } from '../src/protocol/frames.js';
import type { Message } from '../src/protocol/model.js';
import { ChatHistory } from '../src/state/history.js';
import { fakeBackend, flush } from './fake-transport.js';

// Issue #171: a reply (or any message) that came while the chat was open
// showed only after leaving the chat and opening it again. Tapping a
// reply's quote jumps the window to the message it answers; coming back
// (the arrow's "Back to where you were reading", or scrolling down) left a
// window that held the chat's newest row but did not claim the tail, and
// every live <New> after that was dropped.

const ACC = 'ann@another.im';
const CHAT = 'pavel@another.im';

function row(ts: number, over: Partial<Message> = {}): Message {
    return {
        timestamp: ts,
        is_outgoing: false,
        edited: false,
        edited_ts: 0,
        retracted: false,
        reply_to_ts: 0,
        reactions: {},
        content: { type: 'text', body: `m${ts}` },
        ...over,
    };
}

const json = (rows: Message[]) => rows as unknown as JsonValue;
const ts = (h: ChatHistory) => h.state.messages.map((m) => m.timestamp);
const reply = (at: number, to: number) => row(at, { reply_id: `id${to}`, reply_to_ts: to, reply_body: `m${to}` }) as unknown as JsonValue;

async function opened(first: Message[]) {
    const { transport, backend } = await fakeBackend();
    const history = new ChatHistory(backend, new TackyApi(backend));
    const done = history.open(ACC, CHAT, false);
    transport.answer('message', 'history', json(first));
    await done;
    return { transport, history };
}

/** A jump to the row at `to`, landing on a slice the window does not hold, as the quote's tap does. */
async function jumped(transport: Awaited<ReturnType<typeof opened>>['transport'], history: ChatHistory, to: number, slice: Message[], flash = true) {
    history.gotoTimestamp(to, 'local', flash);
    transport.answer('message', 'goto', { anchor: to, messages: json(slice) });
    await flush();
}

describe('live rows after a jump (issue #171)', () => {
    it('asks libtacky for the chat tail when it opens the chat', async () => {
        const { transport } = await opened([row(200), row(300)]);
        expect(transport.calls('message', 'pull').map((c) => c[0])).toContainEqual({ acc: ACC, event: 'Tail', jid: CHAT });
    });

    it('a window put back on a slice that holds the newest row takes a live reply', async () => {
        const { transport, history } = await opened([row(200), row(300)]);
        // What the pull answers: the chat's newest row.
        transport.event('message', 'Tail', { acc: ACC, jid: CHAT, timestamp: 300, thread: '' });
        // A quote's jump to an older message, then the reader's place put back
        // (`flash` false), both slices reaching the newest row.
        await jumped(transport, history, 100, [row(50), row(100), row(200), row(300)]);
        await jumped(transport, history, 250, [row(220), row(250), row(300)], false);
        expect(history.state.atTail).toBe(true);
        transport.event('message', 'New', { acc: ACC, jid: CHAT, timestamp: 400, message: reply(400, 250) });
        transport.event('message', 'Tail', { acc: ACC, jid: CHAT, timestamp: 400, thread: '' });
        expect(ts(history)).toEqual([220, 250, 300, 400]);
    });

    it('a row dropped while the window held the newest row off the tail is read in at its <Tail>', async () => {
        const { transport, history } = await opened([row(200), row(300)]);
        transport.event('message', 'Tail', { acc: ACC, jid: CHAT, timestamp: 300, thread: '' });
        // A jump whose slice stops short of the tail is not claimed as it.
        await jumped(transport, history, 100, [row(50), row(100), row(200)]);
        expect(history.state.atTail).toBe(false);
        // Paged down to the newest row as the reader scrolls...
        history.loadNewer();
        transport.answer('message', 'history', json([row(300)]));
        await flush();
        expect(history.state.atTail).toBe(true);
        // ... so a reply now is shown live.
        transport.event('message', 'New', { acc: ACC, jid: CHAT, timestamp: 400, message: reply(400, 100) });
        expect(ts(history)).toEqual([50, 100, 200, 300, 400]);
    });

    it('an empty page past the newest row held is the tail, with no <Tail> heard', async () => {
        const { transport, history } = await opened([row(200), row(300)]);
        await jumped(transport, history, 100, [row(50), row(100), row(200), row(300)]);
        history.loadNewer();
        const ask = transport.calls('message', 'history').at(-1)![0];
        expect(ask).toMatchObject({ after: 300, tag: `${CHAT}/new` });
        transport.answer('message', 'history', json([]));
        await flush();
        expect(history.state.atTail).toBe(true);
        transport.event('message', 'New', { acc: ACC, jid: CHAT, timestamp: 400, message: reply(400, 300) });
        expect(ts(history)).toEqual([50, 100, 200, 300, 400]);
    });

    it('the tail heard after a jump that reached it claims it, and the next reply is shown', async () => {
        const { transport, history } = await opened([row(200), row(300)]);
        // The pull's answer late: the slice lands first, the tail after.
        await jumped(transport, history, 100, [row(50), row(100), row(200), row(300)]);
        transport.event('message', 'Tail', { acc: ACC, jid: CHAT, timestamp: 300, thread: '' });
        expect(history.state.atTail).toBe(true);
        transport.event('message', 'New', { acc: ACC, jid: CHAT, timestamp: 400, message: reply(400, 100) });
        expect(ts(history)).toEqual([50, 100, 200, 300, 400]);
    });
});
