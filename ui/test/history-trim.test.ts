import { describe, expect, it, vi } from 'vitest';
import { TackyApi } from '../src/protocol/api.js';
import type { JsonValue } from '../src/protocol/frames.js';
import { keyOf } from '../src/protocol/message-key.js';
import type { Message } from '../src/protocol/model.js';
import { ChatHistory, KEEP_AROUND, PAGE, TRIM_AT } from '../src/state/history.js';
import { fakeBackend, flush } from './fake-transport.js';

/*
 * The window of a long read is bounded (history `trim`): past TRIM_AT rows
 * those more than KEEP_AROUND beyond the screen go, and paging brings them
 * back. Every page passed used to stay, pictures and all, which an iPhone's
 * tab did not survive (2026-11-17).
 */

const ACC = 'ann@another.im';
const CHAT = 'pavel@another.im';
const row = (ts: number): Message =>
    ({ timestamp: ts, is_outgoing: false, edited: false, edited_ts: 0, retracted: false, reply_to_ts: 0, reactions: {}, content: { type: 'text', body: `m${ts}` } }) as Message;
const rows = (from: number, n: number) => Array.from({ length: n }, (_, i) => row(from + i));
const json = (r: Message[]) => r as unknown as JsonValue;
const ts = (h: ChatHistory) => h.state.messages.map((m) => m.timestamp);

/** A window of `pages` pages, paged back from the newest: 1000.. */
async function long(pages = 5, onDropped = vi.fn()) {
    const { transport, backend } = await fakeBackend();
    const history = new ChatHistory(backend, new TackyApi(backend), { onDropped });
    const done = history.open(ACC, CHAT, false);
    const top = 1000 + pages * PAGE;
    transport.answer('message', 'history', json(rows(top - PAGE, PAGE)));
    await done;
    for (let p = 2; p <= pages; p++) {
        history.loadOlder();
        transport.answer('message', 'history', json(rows(top - p * PAGE, PAGE)));
        await flush();
    }
    return { transport, history, onDropped };
}

describe('ChatHistory trim', () => {
    it('keeps a short window whole', async () => {
        const { history, onDropped } = await long(3);
        const m = history.state.messages;
        history.trim(keyOf(m[0]!), keyOf(m[10]!));
        expect(history.state.messages).toHaveLength(3 * PAGE);
        expect(onDropped).not.toHaveBeenCalled();
    });

    it('read back to the oldest page: the newest go, the tail is no longer held, and paging forward brings them', async () => {
        const { transport, history, onDropped } = await long(5);
        expect(history.state.messages.length).toBeGreaterThan(TRIM_AT);
        const m = history.state.messages;
        history.trim(keyOf(m[0]!), keyOf(m[12]!));
        expect(ts(history)).toEqual(rows(1000, 13 + KEEP_AROUND).map((r) => r.timestamp));
        expect(history.state.atTail).toBe(false);
        expect(onDropped.mock.calls[0]![0]).toHaveLength(5 * PAGE - 13 - KEEP_AROUND);
        // Forward from the newest kept row.
        history.loadNewer();
        expect(transport.calls('message', 'history').at(-1)![0]).toMatchObject({ after: 1000 + 12 + KEEP_AROUND, tag: `${CHAT}/new` });
    });

    it('not while an older page is out: it would land past a hole', async () => {
        const { history } = await long(5);
        history.loadOlder();
        // (no answer: an older page out keeps the older side whole)
        const m = history.state.messages;
        const n = m.length;
        history.trim(keyOf(m[n - 10]!), keyOf(m[n - 1]!));
        expect(history.state.messages).toHaveLength(n);
    });

    it('drops the older side, keeps the tail, and un-latches a dry archive', async () => {
        const { transport, history } = await long(5);
        history.loadOlder();
        transport.answer('message', 'history', []);
        await flush();
        expect(history.state.olderExhausted).toBe(true);
        const m = history.state.messages;
        const n = m.length;
        history.trim(keyOf(m[n - 10]!), keyOf(m[n - 1]!));
        expect(history.state.messages).toHaveLength(10 + KEEP_AROUND);
        expect(history.state.atTail).toBe(true);
        expect(history.state.olderExhausted).toBe(false);
    });

    it('keeps the search hit and the jump target, and every row between them and the screen', async () => {
        const { history } = await long(5);
        const m = history.state.messages;
        history.highlightMatches(keyOf(m[5]!), [{ offset: 0, length: 1 }]);
        const n = m.length;
        history.trim(keyOf(m[n - 10]!), keyOf(m[n - 1]!));
        expect(history.state.messages[0]).toBe(m[5]);
        expect(history.state.messages.at(-1)).toBe(m[n - 1]);
    });
});
