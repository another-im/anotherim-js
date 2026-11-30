// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';

const invoke = vi.fn(async (_cmd: string, _args?: unknown) => undefined);
vi.mock('@tauri-apps/api/core', () => ({ invoke }));

import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { Store } from '../src/state/store.js';
import { SCREEN_PROTECT } from '../src/state/screen-protect.js';
import '../src/state/device-lock.js';
import '../src/views/overlays.js';
import type { AimOverlays } from '../src/views/overlays.js';
import { sectionId } from '../src/views/preferences.js';
import { fakeAndroidShell } from './android-shell-fake.js';
import { flush } from './fake-transport.js';

/**
 * Screenshot protection: its switch in Preferences on Android and macOS, and
 * what the window is told -- FLAG_SECURE through the Android shell, the
 * windows' content protection on macOS -- as the store opens and whenever
 * the switch moves (state/device-lock.ts). Off until switched on; the app
 * lock it followed before is gone (2026-10-25), and an install whose lock
 * was on keeps it on (device-lock.test.ts).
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

async function opened() {
    const backend = new Backend(new MockTransport({ autoScript: false }), { timeoutMs: 2000 });
    await backend.start();
    const store = new Store(backend);
    await store.begin();
    await wait(30);
    return { backend, store };
}

type Prefs = HTMLElement & { updateComplete: Promise<unknown> };

/** Preferences › Privacy, where the encryption card is. */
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
    it('is off until switched on, and the window follows the switch', async () => {
        const secure: boolean[] = [];
        g.AndroidShell = fakeAndroidShell({ setSecure: (on: boolean) => secure.push(on) });
        const { backend, store } = await opened();
        expect(secure).toEqual([false]);
        store.settings.set(SCREEN_PROTECT, '1');
        expect(secure).toEqual([false, true]);
        store.settings.set(SCREEN_PROTECT, '0');
        expect(secure).toEqual([false, true, false]);
        await flush();
        await backend.stop();
    });

    it("is a switch on Privacy and security's Encryption card (which came there from Data and storage, 2026-11-29)", async () => {
        g.AndroidShell = fakeAndroidShell({ setSecure: () => undefined });
        const { backend, store } = await opened();
        const el = await privacy(store);
        const toggle = () => el.shadowRoot!.querySelector<HTMLButtonElement>('.screen-protect')!;
        expect(toggle().closest('.card')!.getAttribute('aria-label')).toBe('Encryption');
        expect(toggle().closest('.card')!.classList.contains('database')).toBe(true);
        expect(toggle().closest('.row')!.textContent).toContain('a blank preview in recent apps');
        expect(toggle().getAttribute('aria-checked')).toBe('false');
        toggle().click();
        await el.updateComplete;
        expect(store.settings.get(SCREEN_PROTECT)).toBe('1');
        expect(toggle().getAttribute('aria-checked')).toBe('true');
        toggle().click();
        await el.updateComplete;
        expect(store.settings.get(SCREEN_PROTECT)).toBe('0');
        await flush();
        await backend.stop();
    });
});

describe('screenshot protection elsewhere', () => {
    it('on macOS protects the windows through the shell, and says so in its words', async () => {
        asMac();
        const { backend, store } = await opened();
        store.settings.set(SCREEN_PROTECT, '1');
        await wait(10);
        expect(invoke).toHaveBeenCalledWith('screen_protect', { on: true });
        const el = await privacy(store);
        expect(el.shadowRoot!.querySelector('.screen-protect')!.closest('.row')!.textContent).toContain('screen sharing');
        await flush();
        await backend.stop();
    });

    it('has no switch in a browser, and tells nothing', async () => {
        const { backend, store } = await opened();
        const el = await privacy(store);
        expect(el.shadowRoot!.querySelector('.screen-protect')).toBeNull();
        expect(invoke).not.toHaveBeenCalledWith('screen_protect', expect.anything());
        await flush();
        await backend.stop();
    });
});
