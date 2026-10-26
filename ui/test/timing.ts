import { vi } from 'vitest';

/**
 * The bound of a condition wait (`vi.waitFor`) in these tests.
 *
 * The mock answers every call on a timer, and a machine loaded several times
 * over its cores runs those timers late: a test waits for the state it then
 * asserts, never for a fixed time, and this bound is generous enough that
 * load never decides the outcome (vi.waitFor's own default, one second, was
 * seen to). It returns as soon as the condition holds, so a quiet machine
 * pays nothing for it.
 */
export const WAIT: { readonly timeout: number; readonly interval: number } = { timeout: 10_000, interval: 5 };

/**
 * Until `done()` holds: vi.waitFor over a plain predicate, for the loops
 * that polled a fixed number of times with a sleep between (a real-time
 * bound of 200 ms to a second, which a loaded machine outran).
 */
export async function waitUntil(done: () => boolean): Promise<void> {
    await vi.waitFor(() => {
        if (!done()) throw new Error('not yet');
    }, WAIT);
}
