// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { replay } from './catchup-replay.js';

/*
 * A catch-up through the whole page at the phone's pace (the user,
 * 2026-10-12: 4,242 stanzas in five minutes, the phone hot, the XML console
 * open): one stanza every 70 ms, each its own task. The chat list, the
 * unread counts and the console are redrawn for a stretch of the stream,
 * not for every stanza in it, and nothing is asked of the backend per
 * message but the open chat's read point. catchup-bench.test.ts times the
 * same replay at 5,000 stanzas (CATCHUP_BENCH=1).
 */
describe('a catch-up through the whole page', () => {
    it('redraws the list and the console for a stretch of the stream, not for every stanza', async () => {
        const n = 600;
        const r = await replay({ n, console: true, paceMs: 70 });
        // 600 stanzas over 42 s: 400 messages, 200 receipts.
        expect(r.messages).toBe(400);
        const list = r.updates['aim-chat-list'] ?? 0;
        const console = r.updates['aim-xml-console'] ?? 0;
        // One redraw per STEADY_MS at most, give or take the ends: 42 s / 250 ms.
        expect(list).toBeGreaterThan(0);
        expect(list).toBeLessThanOrEqual(190);
        expect(console).toBeGreaterThan(0);
        expect(console).toBeLessThanOrEqual(190);
        expect(r.publishes).toBeLessThanOrEqual(190);
        // Asked per message: only the open chat's read point (one message in 41).
        expect(Object.keys(r.requests).filter((k) => k !== 'chats.view' && k !== 'vcard.fetch')).toEqual([]);
        expect(r.requests['chats.view'] ?? 0).toBeLessThanOrEqual(Math.ceil(r.messages / 41));
        // A catch-up puts up no notices of its own (libtacky keeps it quiet).
        expect(r.notices).toBe(0);
    }, 60_000);
});
