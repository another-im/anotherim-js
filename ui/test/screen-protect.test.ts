// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';

const invoke = vi.fn(async (_cmd: string, _args?: unknown) => undefined);
vi.mock('@tauri-apps/api/core', () => ({ invoke }));

import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { Store } from '../src/state/store.js';
import { appLock } from '../src/state/app-lock.js';
import { SCREEN_PROTECT } from '../src/state/screen-protect.js';
import type { SystemLock } from '../src/state/system-lock.js';
import '../src/views/app-lock.js';
import '../src/views/overlays.js';
import type { AimAppLock } from '../src/views/app-lock.js';
import type { AimOverlays } from '../src/views/overlays.js';
import { sectionId } from '../src/views/preferences.js';
import { fakeSystem } from './fake-system-lock.js';
import { fakeAndroidShell } from './android-shell-fake.js';
import { flush } from './fake-transport.js';

/**
 * Screenshot protection: its switch in Preferences on Android and macOS, and
 * what the window is told -- FLAG_SECURE through the Android shell, the
 * windows' content protection on macOS -- following the app lock until the
 * switch is first used.
 */
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const g = globalThis as { AndroidShell?: unknown; __TAURI_INTERNALS__?: unknown };
const agent = navigator.userAgent;

function asMac() {
    g.__TAURI_INTERNALS__ = {};
    Object.defineProperty(navigator, 'userAgent', { value: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15', configurable: true });
}

afterEach(() => {
    delete g.AndroidShell;
    delete g.__TAURI_INTERNALS__;
    Object.defineProperty(navigator, 'userAgent', { value: agent, configurable: true });
    invoke.mockClear();
    document.body.replaceChildren();
});

async function opened(system: SystemLock) {
    const backend = new Backend(new MockTransport({ autoScript: false }), { timeoutMs: 2000 });
    await backend.start();
    const store = new Store(backend);
    const lock = appLock(store, system);
    await store.begin();
    await wait(30);
    return { backend, store, lock };
}

async function gate(store: Store) {
    const el = document.createElement('aim-app-lock') as AimAppLock;
    el.store = store;
    document.body.replaceChildren(el);
    await el.updateComplete;
    await wait(10);
}

type Prefs = HTMLElement & { updateComplete: Promise<unknown> };

/** Preferences › Privacy, where the lock and encryption card is. */
async function privacy(store: Store) {
    const overlays = document.createElement('aim-overlays') as AimOverlays;
    overlays.store = store;
    document.body.replaceChildren(overlays);
    await overlays.updateComplete;
    store.ui.open('preferences');
    await overlays.updateComplete;
    const el = overlays.shadowRoot!.querySelector('aim-preferences') as Prefs;
    await wait(30);
    await el.updateComplete;
    el.shadowRoot!.querySelector<HTMLButtonElement>(`.category[data-section="${sectionId('privacy')}"]`)?.click();
    await el.updateComplete;
    return el;
}

describe('screenshot protection on Android', () => {
    it('follows the app lock until switched, then keeps to the switch whatever the lock does', async () => {
        const secure: boolean[] = [];
        g.AndroidShell = fakeAndroidShell({ setSecure: (on: boolean) => secure.push(on) });
        const { backend, store, lock } = await opened(fakeSystem(true, ['', '']));
        await gate(store);
        expect(secure).toEqual([false]);
        await lock.setOn(true);
        await wait(10);
        expect(secure).toEqual([false, true]);
        // Off by its own switch, the lock still on.
        store.settings.set(SCREEN_PROTECT, '0');
        expect(secure).toEqual([false, true, false]);
        await lock.setOn(false);
        await wait(10);
        expect(secure).toEqual([false, true, false]);
        // On with no lock at all.
        store.settings.set(SCREEN_PROTECT, '1');
        expect(secure).toEqual([false, true, false, true]);
        await flush();
        await backend.stop();
    });

    it('is a switch in the lock and encryption card that shows the lock\'s state until used', async () => {
        g.AndroidShell = fakeAndroidShell({ setSecure: () => undefined });
        const { backend, store, lock } = await opened(fakeSystem(true, ['']));
        await lock.setOn(true);
        const el = await privacy(store);
        const toggle = () => el.shadowRoot!.querySelector<HTMLButtonElement>('.screen-protect')!;
        expect(toggle().closest('.card')!.getAttribute('aria-label')).toBe('Lock and encryption');
        expect(toggle().closest('.row')!.textContent).toContain('recent-apps preview');
        expect(toggle().getAttribute('aria-checked')).toBe('true');
        toggle().click();
        await el.updateComplete;
        expect(store.settings.get(SCREEN_PROTECT)).toBe('0');
        expect(toggle().getAttribute('aria-checked')).toBe('false');
        toggle().click();
        await el.updateComplete;
        expect(store.settings.get(SCREEN_PROTECT)).toBe('1');
        await flush();
        await backend.stop();
    });
});

describe('screenshot protection elsewhere', () => {
    it('on macOS protects the windows through the shell, and says so in its words', async () => {
        asMac();
        const { backend, store } = await opened(fakeSystem(true));
        store.settings.set(SCREEN_PROTECT, '1');
        await gate(store);
        await wait(10);
        expect(invoke).toHaveBeenCalledWith('screen_protect', { on: true });
        const el = await privacy(store);
        expect(el.shadowRoot!.querySelector('.screen-protect')!.closest('.row')!.textContent).toContain('screen sharing');
        await flush();
        await backend.stop();
    });

    it('has no switch in a browser, and tells nothing', async () => {
        const { backend, store } = await opened(fakeSystem(true));
        await gate(store);
        const el = await privacy(store);
        expect(el.shadowRoot!.querySelector('.screen-protect')).toBeNull();
        expect(invoke).not.toHaveBeenCalledWith('screen_protect', expect.anything());
        await flush();
        await backend.stop();
    });
});
