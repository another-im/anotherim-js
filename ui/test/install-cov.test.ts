import { afterEach, describe, expect, it, vi } from 'vitest';
import { InstallPrompt, type BeforeInstallPromptEvent, type InstallHost } from '../src/state/install.js';

/*
 * "Install app" where the browser lets it down: no matchMedia to ask about
 * standalone (the action is still offered), and an install dialog that
 * fails to open (unavailable, and spent).
 */

afterEach(() => vi.restoreAllMocks());

function host(matchMedia: () => MediaQueryList) {
    const target = new EventTarget();
    return {
        addEventListener: target.addEventListener.bind(target),
        matchMedia,
        dispatchEvent: target.dispatchEvent.bind(target),
    } as InstallHost & { dispatchEvent(e: Event): boolean };
}

describe('Install app, when the browser lets it down', () => {
    it('offers the action where matchMedia throws, and says unavailable when the dialog fails, spent', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        const h = host(() => {
            throw new Error('not supported');
        });
        const p = new InstallPrompt(h);
        expect(p.standalone).toBe(false);
        const e = new Event('beforeinstallprompt', { cancelable: true }) as BeforeInstallPromptEvent;
        Object.assign(e, { prompt: async () => Promise.reject(new Error('NotAllowedError')), userChoice: Promise.resolve({ outcome: 'accepted' }) });
        h.dispatchEvent(e);
        expect(e.defaultPrevented).toBe(true);
        expect(p.available).toBe(true);
        expect(await p.install()).toBe('unavailable');
        expect(warn).toHaveBeenCalledWith('anotherim: the install prompt failed', expect.any(Error));
        expect(p.available).toBe(false);
        expect(await p.install()).toBe('unavailable');
    });
});
