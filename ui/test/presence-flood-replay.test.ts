// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { frameTimer, setBatchSchedule } from '../src/state/batch.js';
import { SETTLE_QUIET_MS } from '../src/state/last-presence.js';
import { chatRow, seededStore } from './seeded-store.js';

/*
 * The presence flood of a fresh bind as the Android log of 2026-11-03 has it
 * (06:25:33-06:25:41, after the unlock's fresh bind at 06:25:31): 520
 * presence stanzas in nine seconds over a list of 230 contacts, the
 * per-second counts below. Each is replayed as the worst the backend can
 * say of it -- a `presence <Changed>` and a `chatlist <Item>` -- with the
 * production schedule, and the store is to publish its list a few times a
 * second (state/batch.ts steadyTimer), not once per event, while every row
 * keeps its last known presence until the flood says it again
 * (state/last-presence.ts).
 */

const ANN = 'ann@another.im';
const PER_SECOND = [111, 86, 37, 7, 8, 55, 90, 125, 1];
const CONTACTS = 230;
const jid = (i: number) => `c${i}@example.net`;

afterEach(() => {
    vi.useRealTimers();
});

describe('a fresh bind’s presence flood, replayed', () => {
    it('publishes the list a few times a second and keeps every dot through it', async () => {
        const was = setBatchSchedule(frameTimer);
        try {
            const rows = Array.from({ length: CONTACTS }, (_, i) => chatRow({ jid: jid(i), presence: i % 3 ? 'available' : 'away', last_activity: i }));
            const { transport, store } = await seededStore({ [ANN]: rows });
            vi.useFakeTimers();
            // The rebuilt client: connected, its list has no presence yet.
            transport.event('conn', 'State', { acc: ANN, state: 'connected' });
            for (let i = 0; i < CONTACTS; i++) transport.event('chatlist', 'Item', { acc: ANN, item: chatRow({ jid: jid(i), presence: '', last_activity: i }) as never });
            await vi.advanceTimersByTimeAsync(300);
            const blank = () => store.state.chats.filter((c) => !c.presence).length;
            expect(blank()).toBe(0);

            let published = 0;
            store.subscribe(() => void published++);
            let events = 0;
            let n = 0;
            let worst = 0;
            for (const count of PER_SECOND) {
                const step = 1000 / count;
                for (let k = 0; k < count; k++) {
                    const i = (n++ * 7) % CONTACTS;
                    // Every tenth contact stays offline: a room's occupant speaks instead.
                    if (i % 10 === 0) {
                        transport.event('presence', 'Changed', { acc: ANN, jid: 'lobby@rooms.example.net', show: 'available' });
                        events += 1;
                    } else {
                        transport.event('presence', 'Changed', { acc: ANN, jid: jid(i), show: 'available' });
                        transport.event('chatlist', 'Item', { acc: ANN, item: chatRow({ jid: jid(i), presence: 'available', last_activity: i }) as never });
                        events += 2;
                    }
                    await vi.advanceTimersByTimeAsync(step);
                    worst = Math.max(worst, blank());
                }
            }
            const seconds = PER_SECOND.length;
            console.info(`presence flood replay: ${events} events in ${seconds} s (${Math.round(events / seconds)}/s), ${published} list publishes (${(published / seconds).toFixed(1)}/s), rows without a dot at any point: ${worst}`);
            // steadyTimer: a run at most every 250 ms while the stream goes on.
            expect(published).toBeLessThanOrEqual(seconds * 4 + 2);
            expect(worst).toBe(0);
            // The flood over and quiet: the rows the flood did not name are offline now.
            await vi.advanceTimersByTimeAsync(SETTLE_QUIET_MS + 300);
            const offline = store.state.chats.filter((c) => !c.presence).map((c) => c.jid);
            expect(offline.sort()).toEqual(rows.filter((_, i) => i % 10 === 0).map((r) => r.jid).sort());
            expect(store.state.chats.some((c) => c.presence_stale)).toBe(false);
        } finally {
            setBatchSchedule(was);
        }
    });
});
