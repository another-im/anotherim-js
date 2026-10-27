// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BOOT_RETRY_KEY, BOOT_RETRY_MS, showBootFailure, type BootFailureEnv } from '../src/state/boot-failure.js';

/** The page a failed boot leaves (main.ts): its Retry, and its one retry of its own per launch. */
function env(storage: BootFailureEnv['storage'] = () => sessionStorage) {
    const timers: Array<[() => void, number]> = [];
    const e: BootFailureEnv = {
        doc: document,
        reload: vi.fn(),
        storage,
        setTimeout: (fn, ms) => void timers.push([fn, ms]),
    };
    return { e, timers };
}

afterEach(() => {
    sessionStorage.clear();
    document.body.replaceChildren();
});

describe('the boot failure page', () => {
    it('says what failed and reloads on Retry', () => {
        const { e } = env();
        showBootFailure(new Error('conn.set_online: backend not started'), e);
        expect(document.body.textContent).toContain('another.im failed to start: conn.set_online: backend not started');
        const retry = document.body.querySelector('button')!;
        expect(retry.textContent).toBe('Retry');
        retry.click();
        expect(e.reload).toHaveBeenCalledTimes(1);
    });

    it('retries by itself once per launch, after a few seconds', () => {
        const first = env();
        showBootFailure(new Error('x'), first.e);
        expect(first.timers).toHaveLength(1);
        expect(first.timers[0]![1]).toBe(BOOT_RETRY_MS);
        expect(document.body.textContent).toContain('Trying again in a few seconds…');
        first.timers[0]![0]();
        expect(first.e.reload).toHaveBeenCalledTimes(1);
        expect(sessionStorage.getItem(BOOT_RETRY_KEY)).toBe('1');
        // The reloaded page fails again: Retry only.
        const second = env();
        showBootFailure(new Error('x'), second.e);
        expect(second.timers).toHaveLength(0);
        expect(document.body.querySelector('button')).toBeTruthy();
    });

    it('never retries by itself without storage, or for a store another tab holds', () => {
        const none = env(() => {
            throw new Error('SecurityError');
        });
        showBootFailure(new Error('x'), none.e);
        expect(none.timers).toHaveLength(0);
        expect(document.body.querySelector('button')).toBeTruthy();
        const busy = env();
        showBootFailure(Object.assign(new Error('busy'), { code: 'store-busy' }), busy.e);
        expect(busy.timers).toHaveLength(0);
        expect(document.body.textContent).toContain('already open in another tab');
        expect(sessionStorage.getItem(BOOT_RETRY_KEY)).toBeNull();
    });
});
