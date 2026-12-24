import { vi } from 'vitest';
import type { Backend } from '../src/protocol/backend.js';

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

const realTurn = setImmediate;

/** `p` once it is done, under `vi.useFakeTimers`: the clock goes on 5 ms at a time meanwhile, what is no timer (a module loading) getting its turn. */
export async function soon<T>(p: Promise<T>): Promise<T> {
    let over = false;
    const end = () => void (over = true);
    p.then(end, end);
    while (!over) {
        await vi.advanceTimersByTimeAsync(5);
        await new Promise<void>((r) => void realTurn(r));
    }
    return p;
}

/**
 * The knocks the mock stages after `connected` even with its script off,
 * Lena's 800 ms on (mock/contacts.ts) and the Telegram gateway's 1600 ms on
 * (mock/people.ts), each a `roster <Subscribe>`.
 */
const STAGED_KNOCKS = ['lena@example.org', 'telegram.example.org'];

/**
 * Whether everything the mock's boot sends of itself for `acc` has landed:
 * each `conn <State>` (the mock's own `connecting` and, 400 ms on,
 * `connected`, and the echo of each `conn pull State` accounts.ts sends,
 * `connected` again) and each staged knock with the answer to the vCard
 * fetch it makes a request row read, where there is one (state/requests.ts,
 * the shell's). The store patches `connState` on each State, and a knock
 * redraws the shell and its chat list, so one landing while a test counts
 * patches or redraws is counted though nothing the test did caused it (a
 * loaded machine delays them past any number of event-loop turns).
 * Install before `backend.start()`; wait on the predicate it returns.
 */
export function bootLanded(backend: Backend, acc: string): () => boolean {
    const connected = connLanded(backend, acc);
    const knocks = new Set<string>();
    const asked = new Set<string>();
    const fetched = new Set<string>();
    const ask = backend.request.bind(backend);
    backend.request = ((m: string, n: string, a?: Record<string, unknown>) => {
        const p = ask(m, n, a as never);
        if (m === 'vcard' && n === 'fetch') {
            const jid = String(a?.jid ?? '');
            asked.add(jid);
            void p.finally(() => fetched.add(jid)).catch(() => undefined);
        }
        return p;
    }) as Backend['request'];
    backend.on('roster', 'Subscribe', (args) => {
        if (args.acc === acc) knocks.add(String(args.jid ?? ''));
    });
    return () =>
        connected() &&
        STAGED_KNOCKS.every((jid) => knocks.has(jid) && (!asked.has(jid) || fetched.has(jid)));
}

/**
 * Whether every `conn <State>` the mock's boot sends for `acc` has landed:
 * its own `connecting` and, 400 ms on, `connected`, and the echo of each
 * `conn pull State` accounts.ts sends. Each `connected` makes the adapters
 * that cache per connection forget, so one landing after a test put a
 * state in with `mock emit` alone puts the mock's older state back -- on a
 * quiet machine a short test is over before the 400 ms, on a loaded one (or under V8's
 * coverage) it lands in the middle. `pulled`: whether the page sends a
 * pull (state/accounts.ts, once a shell or an accounts view is up); a bare
 * Store sends none, and its boot is the mock's two. Install before
 * `backend.start()`.
 */
export function connLanded(backend: Backend, acc: string, pulled = true): () => boolean {
    let pulls = 0;
    let states = 0;
    const tell = backend.notify.bind(backend);
    backend.notify = (m, n, a) => {
        if (m === 'conn' && n === 'pull' && a?.acc === acc && a?.event === 'State') pulls++;
        tell(m, n, a);
    };
    backend.on('conn', 'State', (args) => {
        if (args.acc === acc) states++;
    });
    return () => (pulls > 0 || !pulled) && states === pulls + 2;
}
