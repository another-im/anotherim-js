import { afterEach, describe, expect, it } from 'vitest';
import { rig, tick, type Rig } from './state-cov-helpers-a.js';

/*
 * The open chat's window hearing the connection drop (it goes offline
 * until the session is back) and a message's reactions replaced whole by
 * <Reactions>; and whether a direction has a request out.
 */

const PAVEL = 'pavel@another.im';

let r: Rig | null = null;
afterEach(async () => {
    await r?.stop();
    r = null;
});

describe("the open chat's window", () => {
    it('goes offline on a dropped connection, and online again with the session', async () => {
        r = await rig();
        r.transport.event('conn', 'State', { acc: r.acc, state: 'connected' });
        await r.store.openChat(PAVEL);
        const h = r.store.history;
        expect(h.state.online).toBe(true);
        r.transport.event('conn', 'Disconnected', { acc: r.acc });
        expect(h.state.online).toBe(false);
        // Another account's drop is not this window's.
        r.transport.event('conn', 'State', { acc: r.acc, state: 'connected' });
        r.transport.event('conn', 'ConnError', { acc: 'other@example.org' });
        expect(h.state.online).toBe(true);
        r.transport.event('conn', 'AuthError', { acc: r.acc });
        expect(h.state.online).toBe(false);
        await tick(10);
        expect(h.inflight('old')).toBe(false);
    });

    it("takes a message's reactions whole from <Reactions>", async () => {
        r = await rig();
        await r.store.openChat(PAVEL);
        const row = r.store.history.state.messages.at(-1)!;
        r.transport.event('message', 'Reactions', { acc: r.acc, jid: PAVEL, timestamp: row.timestamp, reactions: { '👍': ['ann@another.im'] } });
        const now = r.store.history.state.messages.find((m) => m.timestamp === row.timestamp)!;
        expect(now.reactions).toEqual({ '👍': ['ann@another.im'] });
    });
});
