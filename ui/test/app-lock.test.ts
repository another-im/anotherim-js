import { afterEach, describe, expect, it, vi } from 'vitest';
import {
    AppLock,
    ITERATIONS,
    makeRecord,
    matchesRecord,
    strengthProblem,
    waitAfter,
} from '../src/state/app-lock.js';
import { Store } from '../src/state/store.js';
import { fakeBackend, flush } from './fake-transport.js';

/*
 * The record is `AppLock.cpp`'s, byte for byte: a PIN set in the Qt client on
 * one profile must open this one, and the other way round. The vectors below
 * are standard PBKDF2-HMAC-SHA256 (RFC 8018), which is what
 * `QPasswordDigestor::deriveKeyPbkdf2` computes, worked out independently
 * (Python's hashlib) rather than by the code under test.
 */
const SALT_ASCII = new TextEncoder().encode('0123456789abcdef');
const VECTOR_2000 = 'pbkdf2-sha256$2000$MDEyMzQ1Njc4OWFiY2RlZg==$eKWy8DzFzQL9he2FU13IcUJThHKgkryLvMOf6Ah4rDA=';
const VECTOR_100K = 'pbkdf2-sha256$100000$c2FsdHNhbHRzYWx0c2FsdA==$xrBZFpgd1qZXYmlRcnEIIcc1wv0PK94CqveGm+oWydg=';

describe('the PIN record', () => {
    it('is AppLock::makeRecord, byte for byte', async () => {
        await expect(makeRecord('482915', SALT_ASCII, 2000)).resolves.toBe(VECTOR_2000);
    });

    it('opens a record the Qt client wrote at the real iteration count', async () => {
        expect(ITERATIONS).toBe(100_000);
        await expect(matchesRecord('482915', VECTOR_100K)).resolves.toBe(true);
        await expect(matchesRecord('482916', VECTOR_100K)).resolves.toBe(false);
    });

    it('refuses garbage and a record under 1000 iterations, as matchesRecord does', async () => {
        await expect(matchesRecord('482915', VECTOR_2000)).resolves.toBe(true);
        await expect(matchesRecord('482916', VECTOR_2000)).resolves.toBe(false);
        await expect(matchesRecord('482915', 'garbage')).resolves.toBe(false);
        await expect(matchesRecord('482915', await makeRecord('482915', SALT_ASCII, 10))).resolves.toBe(false);
        // A key of the wrong length, and a foreign algorithm.
        await expect(matchesRecord('482915', 'pbkdf2-sha256$2000$MDEy$AAAA')).resolves.toBe(false);
        await expect(matchesRecord('482915', VECTOR_2000.replace('sha256', 'sha1'))).resolves.toBe(false);
    });
});

describe('strengthProblem', () => {
    it('refuses what tst_applock refuses, and passes what it passes', () => {
        for (const bad of ['000000', '777777', '123456', '654321', '012345', '890123', '12345', '1234567', '12a456']) {
            expect(strengthProblem(bad), bad).not.toBe('');
        }
        expect(strengthProblem('482915')).toBe('');
        expect(strengthProblem('121212')).toBe('');
    });
});

describe('the backoff', () => {
    it('lets three misses go free, then waits 30 s doubling, capped at 15 minutes', () => {
        expect([1, 2].map(waitAfter)).toEqual([0, 0]);
        expect([3, 4, 5, 6, 7, 8, 9, 20].map(waitAfter)).toEqual([30, 60, 120, 240, 480, 900, 900, 900]);
    });
});

async function lockWith(stored: Record<string, string>) {
    const { transport, backend } = await fakeBackend();
    const store = new Store(backend);
    const lock = new AppLock(store);
    const ready = lock.refresh();
    for (const [args, token] of transport.calls('setting', 'get')) {
        transport.deliver(['result', token!, stored[String(args.key)] ?? '']);
    }
    await ready;
    return { transport, store, lock };
}

/** The `setting set` notifies sent, as key=value. */
function writes(transport: Awaited<ReturnType<typeof fakeBackend>>['transport']): string[] {
    return transport.calls('setting', 'set').map(([a]) => `${String(a.key)}=${String(a.value)}`);
}

describe('AppLock', () => {
    afterEach(() => vi.useRealTimers());

    it('reads its five keys and is known once they answered, unlocked with no PIN', async () => {
        const { transport, lock } = await lockWith({});
        expect(transport.calls('setting', 'get').map(([a]) => a.key)).toEqual([
            'app_lock_pin',
            'app_lock_timeout',
            'app_lock_biometrics',
            'app_lock_failures',
            'app_lock_retry_at',
        ]);
        expect(lock.known).toBe(true);
        expect(lock.pinSet).toBe(false);
        expect(lock.locked).toBe(false);
        expect(lock.timeoutSeconds).toBe(300);
    });

    it('puts the gate down at startup when a stored PIN comes to light, and lifts it on the right one', async () => {
        const { transport, lock } = await lockWith({ app_lock_pin: VECTOR_2000, app_lock_timeout: '60' });
        expect(lock.locked).toBe(true);
        expect(lock.timeoutSeconds).toBe(60);
        await expect(lock.verify('000000')).resolves.toBe(false);
        expect(lock.error).toBe('Wrong PIN.');
        expect(writes(transport)).toEqual(['app_lock_failures=1', 'app_lock_retry_at=']);
        await expect(lock.verify('482915')).resolves.toBe(true);
        expect(lock.locked).toBe(false);
        // A success clears the count it had.
        expect(writes(transport).slice(-2)).toEqual(['app_lock_failures=0', 'app_lock_retry_at=']);
    });

    it('starts a wait on the third miss and refuses, uncounted, while it runs', async () => {
        vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
        vi.setSystemTime(new Date('2026-09-23T12:00:00Z'));
        const t0 = Math.floor(Date.now() / 1000);
        const { transport, lock } = await lockWith({ app_lock_pin: VECTOR_2000, app_lock_failures: '2' });
        await lock.verify('111111');
        expect(lock.failures).toBe(3);
        expect(lock.retryAfter).toBe(30);
        expect(writes(transport)).toEqual(['app_lock_failures=3', `app_lock_retry_at=${t0 + 30}`]);
        expect(lock.error).toBe('Wrong PIN. Try again in 30 seconds.');
        // Even the right PIN is turned away until the wait is over.
        await expect(lock.verify('482915')).resolves.toBe(false);
        expect(lock.failures).toBe(3);
        vi.advanceTimersByTime(31_000);
        expect(lock.retryAfter).toBe(0);
        await expect(lock.verify('482915')).resolves.toBe(true);
    });

    it('refuses a guess made while another is still being checked', async () => {
        const { lock } = await lockWith({ app_lock_pin: VECTOR_2000, app_lock_failures: '2' });
        const guesses = ['111111', '222222', '482915'].map((pin) => lock.verify(pin));
        await expect(Promise.all(guesses)).resolves.toEqual([false, false, false]);
        // Only the first was worked out: one miss counted, and the wait it started stands.
        expect(lock.failures).toBe(3);
        expect(lock.retryAfter).toBeGreaterThan(0);
        expect(lock.locked).toBe(true);
    });

    it('sets a PIN without locking the person who set it, and clears it with the biometric flag', async () => {
        const { transport, lock } = await lockWith({});
        await lock.setPin('482915');
        const record = writes(transport).find((w) => w.startsWith('app_lock_pin='))!.slice('app_lock_pin='.length);
        expect(record.startsWith('pbkdf2-sha256$100000$')).toBe(true);
        await expect(matchesRecord('482915', record)).resolves.toBe(true);
        expect(lock.pinSet).toBe(true);
        expect(lock.locked).toBe(false);
        // The store's echo of the write is not a startup.
        transport.event('setting', 'Changed', { key: 'app_lock_pin', value: record });
        expect(lock.locked).toBe(false);

        lock.clearPin();
        expect(writes(transport).slice(-4)).toEqual([
            'app_lock_pin=',
            'app_lock_biometrics=0',
            'app_lock_failures=0',
            'app_lock_retry_at=',
        ]);
        expect(lock.pinSet).toBe(false);
    });

    it('locks again after the timeout away, at once for 0, and never for -1', async () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(new Date('2026-09-23T12:00:00Z'));
        const { lock, transport } = await lockWith({ app_lock_pin: VECTOR_2000, app_lock_timeout: '60' });
        await lock.verify('482915');
        lock.suspended();
        vi.advanceTimersByTime(59_000);
        lock.resumed();
        expect(lock.locked).toBe(false);
        lock.suspended();
        vi.advanceTimersByTime(60_000);
        lock.resumed();
        expect(lock.locked).toBe(true);

        await lock.verify('482915');
        lock.setTimeoutSeconds(0);
        expect(writes(transport).at(-1)).toBe('app_lock_timeout=0');
        lock.suspended();
        expect(lock.locked).toBe(true);

        await lock.verify('482915');
        lock.setTimeoutSeconds(-1);
        lock.suspended();
        vi.advanceTimersByTime(3_600_000);
        lock.resumed();
        expect(lock.locked).toBe(false);
        await flush();
    });
});
