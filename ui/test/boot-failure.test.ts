// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { takeNoticeChat } from '../src/boot.js';
import { BOOT_RETRY_KEY, BOOT_RETRY_MS, hideBootStall, isNewerStore, showBootFailure, showBootStall, showNewerStore, type BootFailureEnv } from '../src/state/boot-failure.js';
import { takeDeepLink } from '../src/state/deep-link.js';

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

    it('says the data is a newer version\'s, with no Retry and no retry of its own (#162)', () => {
        const { e, timers } = env();
        const err = new Error('storage.unlock: cannot open x: the store was written by a newer libtacky (1.4); this build (1.3 line) does not read it. It is left as it was: open it with that version again');
        expect(isNewerStore(err)).toBe(true);
        expect(isNewerStore(new Error('x'))).toBe(false);
        showBootFailure(err, e);
        expect(document.body.textContent).toBe('This data is from a newer version of another.im. Install the newer version again.');
        expect(document.body.querySelector('button')).toBeNull();
        expect(timers).toHaveLength(0);
        // Shown once, whichever request met the refusal.
        showNewerStore(e);
        expect(document.body.querySelectorAll('.newer-store')).toHaveLength(1);
    });
});

describe('a link in the address of a start that failed', () => {
    const here = () => location.pathname + location.search + location.hash;
    const LINK = '/i/?log=debug#xmpp%3Astranger%40example.org%3Fmessage';
    const busy = () => Object.assign(new Error('busy'), { code: 'store-busy' });
    const open = (address: string) => {
        hideBootStall();
        history.replaceState(null, '', address);
    };

    it('is back once the failure is said, for any reload', () => {
        for (const address of [LINK, '/m/room@mux.example.org/token', '/#m/token']) {
            open(address);
            expect(takeDeepLink()).not.toBeNull();
            expect(here()).not.toBe(address);
            showBootFailure(busy(), env().e);
            expect(here()).toBe(address);
        }
        open('/#acc=ann@example.org&chat=bob@example.org');
        expect(takeNoticeChat()).toEqual({ acc: 'ann@example.org', chat: 'bob@example.org' });
        expect(here()).toBe('/');
        showBootFailure(busy(), env().e);
        expect(here()).toBe('/#acc=ann@example.org&chat=bob@example.org');
    });

    it('is back before a stalled start reloads, by itself or by Retry, and not while it may still get there', () => {
        for (const go of [(e: ReturnType<typeof env>) => e.timers[0]![0](), () => document.querySelector<HTMLButtonElement>('#boot-stall button')!.click()]) {
            sessionStorage.clear();
            open(LINK);
            takeDeepLink();
            const at = env();
            const seen: string[] = [];
            at.e.reload = () => void seen.push(here());
            showBootStall('shell', at.e);
            expect(here()).toBe('/i/?log=debug');
            go(at);
            expect(seen).toEqual([LINK]);
        }
    });

    it('is not put back once the start is through', () => {
        open(LINK);
        takeDeepLink();
        hideBootStall();
        showBootFailure(new Error('later'), env().e);
        expect(here()).toBe('/i/?log=debug');
    });
});
