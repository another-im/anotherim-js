import { androidCallbacks } from '../../state/android-shell.js';
import type { DeviceUnlockShell, PinState } from '../../state/storage.js';

/**
 * The Android shell's app PIN over the stand-in key store of
 * `?keyring=android` (state/storage.ts `mockDeviceUnlockShell`), for the
 * smoke checks and the dev server: `?pin=none` a phone with no PIN yet,
 * `?pin=set` one whose PIN is 123456, `?pin=bio` the fingerprint beside it;
 * `pinwait` the ms left to wait already, `biofail` the word the
 * fingerprint's prompt answers, `pinfail` the one a new PIN's prompts do
 * (the screen lock's too). With `?storage=call&keyonly&pin=none` it is an
 * install updated from before the PIN. Wrong entries wait as PinUnlock.kt's do.
 */
export function withAppPin(shell: DeviceUnlockShell, kind: string, opts: { wait?: number; biofail?: string; pinfail?: string; canBiometrics?: boolean } = {}): DeviceUnlockShell {
    let kept = kind === 'none' ? '' : '123456';
    const state: PinState = { set: !!kept, biometrics: kind === 'bio', canBiometrics: opts.canBiometrics ?? true, wait: 0, fails: opts.wait ? 5 : 0, min: 6, max: 12 };
    let until = opts.wait ? performance.now() + opts.wait : 0;
    const left = () => Math.max(0, Math.round(until - performance.now()));
    const answer = (why: string) => queueMicrotask(() => androidCallbacks().__anotherDeviceUnlock?.(why));
    /** '' for the right PIN, else why not. */
    const check = (pin: string): string => {
        if (!kept) return 'pin:none';
        if (left()) return 'pin:wait';
        if (pin === kept) {
            state.fails = 0;
            return '';
        }
        state.fails++;
        until = performance.now() + ([30_000, 60_000, 300_000, 900_000][state.fails - 5] ?? (state.fails > 8 ? 3_600_000 : 0));
        return 'pin:wrong';
    };
    /** Run `next`, which answers for itself, and set the state once it is done. */
    const then = (next: () => void, done: () => void) => {
        const cb = androidCallbacks().__anotherDeviceUnlock;
        androidCallbacks().__anotherDeviceUnlock = (why) => {
            if (!why) done();
            if (cb) androidCallbacks().__anotherDeviceUnlock = cb;
            cb?.(why);
        };
        next();
    };
    return {
        ...shell,
        pinWords: () => undefined,
        pinState: () => JSON.stringify({ ...state, wait: left() }),
        pin: (action, a, b) => {
            switch (action) {
                case 'create':
                case 'create-credential': {
                    if (opts.pinfail) return answer(opts.pinfail);
                    const made = () => {
                        kept = a;
                        state.set = true;
                        state.biometrics = b === '1' || state.biometrics;
                        state.fails = 0;
                    };
                    if (shell.deviceUnlockSaved()) {
                        made();
                        return answer('');
                    }
                    return then(() => shell.deviceUnlockEncrypt!(), made);
                }
                case 'open': {
                    const why = check(a);
                    return why ? answer(why) : shell.deviceUnlock('open-main-credential');
                }
                case 'open-bio':
                    return opts.biofail ? answer(opts.biofail) : shell.deviceUnlock('open-main');
                case 'check':
                    return answer(check(a));
                case 'check-bio':
                    if (!state.biometrics) return answer('pin:bio-gone');
                    if (!opts.biofail) state.fails = until = 0;
                    return answer(opts.biofail ?? '');
                case 'change': {
                    // With no old PIN the fingerprint releases the key: only where it is on.
                    const why = a ? check(a) : state.biometrics ? '' : 'pin:wrong';
                    if (!why) kept = b;
                    return answer(why);
                }
                case 'bio-on': {
                    const why = check(a);
                    if (!why) state.biometrics = true;
                    return answer(why);
                }
                case 'bio-off': {
                    const why = check(a);
                    if (!why) state.biometrics = false;
                    return answer(why);
                }
            }
        },
    };
}
