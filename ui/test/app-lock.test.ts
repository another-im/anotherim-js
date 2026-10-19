import { afterEach, describe, expect, it, vi } from 'vitest';
import { AppLock } from '../src/state/app-lock.js';
import type { SystemLock } from '../src/state/system-lock.js';
import { fakeSystem } from './fake-system-lock.js';
import { Store } from '../src/state/store.js';
import { fakeBackend, flush } from './fake-transport.js';

const OLD_RECORD = 'pbkdf2-sha256$2000$MDEyMzQ1Njc4OWFiY2RlZg==$eKWy8DzFzQL9he2FU13IcUJThHKgkryLvMOf6Ah4rDA=';

async function lockWith(stored: Record<string, string>, system: SystemLock | null = fakeSystem()) {
    const { transport, backend } = await fakeBackend();
    const store = new Store(backend);
    const lock = new AppLock(store, system);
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

    it('reads the switch, the timeout and the old PIN keys, and is known once they and the system answered', async () => {
        const { transport, lock } = await lockWith({});
        expect(transport.calls('setting', 'get').map(([a]) => a.key)).toEqual([
            'app_lock_system',
            'app_lock_timeout',
            'app_lock_pin',
            'app_lock_biometrics',
            'app_lock_failures',
            'app_lock_retry_at',
        ]);
        expect(lock.known).toBe(true);
        expect(lock.available).toBe(true);
        expect(lock.on).toBe(false);
        expect(lock.locked).toBe(false);
        expect(lock.timeoutSeconds).toBe(300);
        // Nothing old to wipe: nothing written.
        expect(writes(transport)).toEqual([]);
    });

    it('wipes an old PIN and its counters, and puts the system lock in its place', async () => {
        const { transport, lock } = await lockWith({ app_lock_pin: OLD_RECORD, app_lock_failures: '2', app_lock_retry_at: '1790000000' });
        expect(writes(transport)).toEqual(['app_lock_pin=', 'app_lock_failures=', 'app_lock_retry_at=', 'app_lock_system=1']);
        expect(lock.on).toBe(true);
        // Whoever had a PIN meets the lock at this start too.
        expect(lock.locked).toBe(true);
    });

    it('wipes an old PIN on a device with no lock, has no gate there, and says so once', async () => {
        const { transport, store, lock } = await lockWith({ app_lock_pin: OLD_RECORD }, fakeSystem(false));
        expect(writes(transport)).toEqual(['app_lock_pin=']);
        expect(lock.available).toBe(false);
        expect(lock.on).toBe(false);
        expect(lock.locked).toBe(false);
        const d = store.ui.state.dialog;
        expect(d?.type === 'confirm' && d.title).toBe('Your PIN is gone');
    });

    it('keeps the old PIN and the switch when the system could not be asked, and stays locked: an error is not "no lock"', async () => {
        const broken: SystemLock = { kind: 'windows', available: () => Promise.reject(new Error('command not allowed')), ask: async () => '' };
        const pin = await lockWith({ app_lock_pin: OLD_RECORD }, broken);
        expect(writes(pin.transport)).toEqual([]);
        expect(pin.lock.available).toBeNull();
        const on = await lockWith({ app_lock_system: '1' }, { ...broken });
        expect(on.lock.available).toBeNull();
        expect(on.lock.active).toBe(true);
        expect(on.lock.locked).toBe(true);
        // Unlock still tries the prompt, and the owner's answer opens it.
        await expect(on.lock.unlock()).resolves.toBe(true);
        expect(on.lock.locked).toBe(false);
    });

    it('puts the gate down at startup when the switch is on, and lifts it when the system says it was the owner', async () => {
        const system = fakeSystem(true, ['cancelled', 'error:Too many attempts']);
        const { lock } = await lockWith({ app_lock_system: '1', app_lock_timeout: '60' }, system);
        expect(lock.locked).toBe(true);
        expect(lock.timeoutSeconds).toBe(60);
        // A cancel stays locked without a word.
        await expect(lock.unlock()).resolves.toBe(false);
        expect(lock.locked).toBe(true);
        expect(lock.error).toBe('');
        // A refusal is said, in the system's words.
        await expect(lock.unlock()).resolves.toBe(false);
        expect(lock.error).toBe('Too many attempts');
        await expect(lock.unlock()).resolves.toBe(true);
        expect(lock.locked).toBe(false);
        expect(lock.error).toBe('');
        expect(system.asked).toEqual(['Unlock another.im', 'Unlock another.im', 'Unlock another.im']);
    });

    it('has no gate with the switch on but no lock on the device: nobody could lift it', async () => {
        const { lock } = await lockWith({ app_lock_system: '1' }, fakeSystem(false));
        expect(lock.on).toBe(true);
        expect(lock.active).toBe(false);
        expect(lock.locked).toBe(false);
        lock.lock();
        expect(lock.locked).toBe(false);
    });

    it('puts the prompt up by itself once per lock', async () => {
        const system = fakeSystem(true, ['cancelled']);
        const { lock } = await lockWith({ app_lock_system: '1' }, system);
        lock.promptOnce();
        await flush();
        lock.promptOnce();
        await flush();
        expect(system.asked).toHaveLength(1);
        expect(lock.locked).toBe(true);
        await lock.unlock();
        lock.lock();
        lock.promptOnce();
        await flush();
        expect(system.asked).toHaveLength(3);
        expect(lock.locked).toBe(false);
    });

    it('refuses a second prompt while one is up', async () => {
        let answer!: (a: string) => void;
        const system: SystemLock = { kind: 'windows', available: async () => true, ask: () => new Promise((r) => (answer = r)) };
        const { lock } = await lockWith({ app_lock_system: '1' }, system);
        const first = lock.unlock();
        expect(lock.asking).toBe(true);
        await expect(lock.unlock()).resolves.toBe(false);
        answer('');
        await expect(first).resolves.toBe(true);
        expect(lock.locked).toBe(false);
    });

    it('switches on and off only after the system prompt, without locking the person who did it', async () => {
        const system = fakeSystem(true, ['cancelled']);
        const { transport, lock } = await lockWith({}, system);
        await expect(lock.setOn(true)).resolves.toBe(false);
        expect(lock.on).toBe(false);
        expect(writes(transport)).toEqual([]);
        await expect(lock.setOn(true)).resolves.toBe(true);
        expect(writes(transport)).toEqual(['app_lock_system=1']);
        expect(lock.on).toBe(true);
        expect(lock.locked).toBe(false);
        // The store's echo of the write is not a startup.
        transport.event('setting', 'Changed', { key: 'app_lock_system', value: '1' });
        expect(lock.locked).toBe(false);
        await expect(lock.setOn(false)).resolves.toBe(true);
        expect(writes(transport).at(-1)).toBe('app_lock_system=');
        expect(system.asked).toEqual(['Turn on the app lock', 'Turn on the app lock', 'Turn off the app lock']);
    });

    it('cannot be switched on where the device has no lock', async () => {
        const { transport, lock } = await lockWith({}, null);
        expect(lock.available).toBe(false);
        await expect(lock.setOn(true)).resolves.toBe(false);
        expect(writes(transport)).toEqual([]);
    });

    it('locks again after the timeout away, at once for 0, and never for -1', async () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(new Date('2026-09-23T12:00:00Z'));
        const { lock, transport } = await lockWith({ app_lock_system: '1', app_lock_timeout: '60' });
        await lock.unlock();
        lock.suspended();
        vi.advanceTimersByTime(59_000);
        lock.resumed();
        expect(lock.locked).toBe(false);
        lock.suspended();
        vi.advanceTimersByTime(60_000);
        lock.resumed();
        expect(lock.locked).toBe(true);

        await lock.unlock();
        lock.setTimeoutSeconds(0);
        expect(writes(transport).at(-1)).toBe('app_lock_timeout=0');
        lock.suspended();
        expect(lock.locked).toBe(true);

        await lock.unlock();
        lock.setTimeoutSeconds(-1);
        lock.suspended();
        vi.advanceTimersByTime(3_600_000);
        lock.resumed();
        expect(lock.locked).toBe(false);
        await flush();
    });

    it('locks on return when the person left with a prompt of the open app up and it was cancelled', async () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(new Date('2026-09-23T12:00:00Z'));
        let answer!: (a: string) => void;
        const system: SystemLock = { kind: 'android', available: async () => true, ask: () => new Promise((r) => (answer = r)) };
        const { lock } = await lockWith({ app_lock_system: '1', app_lock_timeout: '60' }, system);
        const first = lock.unlock();
        answer('');
        await first;
        // In Preferences: turning it off brings the prompt, then Home.
        const off = lock.setOn(false);
        lock.suspended();
        expect(lock.locked).toBe(false);
        vi.advanceTimersByTime(2 * 3_600_000);
        answer('cancelled');
        await off;
        lock.resumed();
        expect(lock.locked).toBe(true);
    });

    it('lets go of a prompt that never answered once the page comes back, so Unlock can ask again', async () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(new Date('2026-09-23T12:00:00Z'));
        const system: SystemLock = { kind: 'android', available: async () => true, ask: () => new Promise(() => {}) };
        const { lock } = await lockWith({ app_lock_system: '1' }, system);
        void lock.unlock();
        expect(lock.asking).toBe(true);
        lock.resumed();
        expect(lock.asking).toBe(true);
        vi.advanceTimersByTime(61_000);
        lock.resumed();
        expect(lock.asking).toBe(false);
        expect(lock.locked).toBe(true);
    });

    it('goes down for a call answered over the lock screen, with the switch off too, until the owner unlocks', async () => {
        const system = fakeSystem(true, ['cancelled']);
        const { lock } = await lockWith({}, system);
        expect(lock.on).toBe(false);
        lock.lockOverLockScreen();
        expect(lock.locked).toBe(true);
        await expect(lock.unlock()).resolves.toBe(false);
        expect(lock.locked).toBe(true);
        await expect(lock.unlock()).resolves.toBe(true);
        expect(lock.locked).toBe(false);
        // Lifted, the switch still off: no gate again until asked.
        lock.lock();
        expect(lock.locked).toBe(false);
    });

    it('cannot be forced down on a device with no lock to lift it', async () => {
        const { lock } = await lockWith({}, fakeSystem(false));
        lock.lockOverLockScreen();
        expect(lock.locked).toBe(false);
    });

    it('relocks a window left in sight with nobody at it, after the timeout since the last activity', async () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(new Date('2026-09-23T12:00:00Z'));
        const { lock } = await lockWith({ app_lock_system: '1', app_lock_timeout: '60' });
        await lock.unlock();
        vi.advanceTimersByTime(50_000);
        lock.activity();
        vi.advanceTimersByTime(50_000);
        lock.idle();
        expect(lock.locked).toBe(false);
        vi.advanceTimersByTime(11_000);
        lock.idle();
        expect(lock.locked).toBe(true);
        // "Lock on leaving" has no idle relock: only leaving counts.
        await lock.unlock();
        lock.setTimeoutSeconds(0);
        vi.advanceTimersByTime(3_600_000);
        lock.idle();
        expect(lock.locked).toBe(false);
    });

    it('does not count the prompt hiding the page as time away', async () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(new Date('2026-09-23T12:00:00Z'));
        let answer!: (a: string) => void;
        const system: SystemLock = { kind: 'android', available: async () => true, ask: () => new Promise((r) => (answer = r)) };
        const { lock } = await lockWith({ app_lock_system: '1', app_lock_timeout: '0' }, system);
        const done = lock.unlock();
        // The phone's prompt pauses the activity under it.
        lock.suspended();
        vi.advanceTimersByTime(5_000);
        answer('');
        await done;
        lock.resumed();
        expect(lock.locked).toBe(false);
    });
});

/*
 * The split vault (the design of 2026-10-20): the storage gate's prompt for
 * the presence key is the person proving it is them, so the app lock takes
 * that yes as its own and the start asks once.
 */
describe('AppLock.grantFromStore', () => {
    it('lifts a gate that is down without a prompt of its own', async () => {
        const system = fakeSystem();
        const { lock } = await lockWith({ app_lock_system: '1' }, system);
        expect(lock.locked).toBe(true);
        lock.grantFromStore();
        expect(lock.locked).toBe(false);
        expect(system.asked).toEqual([]);
        // The gate's own prompt is not due any more either.
        lock.promptOnce();
        expect(system.asked).toEqual([]);
    });

    it('given before the switch comes to light, the start does not lock again', async () => {
        const system = fakeSystem();
        const { transport, backend } = await fakeBackend();
        const store = new Store(backend);
        const lock = new AppLock(store, system);
        lock.grantFromStore();
        const ready = lock.refresh();
        for (const [args, token] of transport.calls('setting', 'get')) {
            transport.deliver(['result', token!, String(args.key) === 'app_lock_system' ? '1' : '']);
        }
        await ready;
        expect([lock.on, lock.locked]).toEqual([true, false]);
        expect(system.asked).toEqual([]);
        // The lock after time away is as before.
        lock.lock();
        expect(lock.locked).toBe(true);
    });

    it('while a grant is expected the start does not lock; a dropped one locks as the start would have (the review of 2026-10-20)', async () => {
        for (const outcome of ['grant', 'drop'] as const) {
            const system = fakeSystem();
            const { transport, backend } = await fakeBackend();
            const store = new Store(backend);
            const lock = new AppLock(store, system);
            lock.expectGrant();
            const ready = lock.refresh();
            for (const [args, token] of transport.calls('setting', 'get')) {
                transport.deliver(['result', token!, String(args.key) === 'app_lock_system' ? '1' : '']);
            }
            await ready;
            // The switch is on and read, and still no gate and no prompt.
            expect([lock.known, lock.on, lock.locked]).toEqual([true, true, false]);
            lock.promptOnce();
            expect(system.asked).toEqual([]);
            if (outcome === 'grant') {
                lock.grantFromStore();
                expect(lock.locked).toBe(false);
            } else {
                lock.dropGrant();
                expect(lock.locked).toBe(true);
                lock.promptOnce();
                expect(system.asked).toEqual(['Unlock another.im']);
            }
        }
    });

    it('a grant dropped before the switch is read leaves the start’s lock to the switch', async () => {
        const { transport, backend } = await fakeBackend();
        const store = new Store(backend);
        const lock = new AppLock(store, fakeSystem());
        lock.expectGrant();
        lock.dropGrant();
        const ready = lock.refresh();
        for (const [args, token] of transport.calls('setting', 'get')) {
            transport.deliver(['result', token!, String(args.key) === 'app_lock_system' ? '1' : '']);
        }
        await ready;
        expect(lock.locked).toBe(true);
    });

    it('lifts the lock forced by a call answered over the lock screen', async () => {
        const { lock } = await lockWith({});
        lock.lockOverLockScreen();
        expect(lock.locked).toBe(true);
        lock.grantFromStore();
        expect(lock.locked).toBe(false);
    });
});
