// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { Store } from '../src/state/store.js';
import { preferences } from '../src/state/preferences.js';
import { currentPalette, followsSystem, followSystem } from '../src/state/theme.js';
import { menuItems } from '../src/views/menus.js';
import { dispatchShortcut } from '../src/views/shortcuts.js';
import { clampListWidth } from '../src/views/pane-divider.js';
import { fakeBackend } from './fake-transport.js';
import '../src/views/overlays.js';
import type { AimOverlays } from '../src/views/overlays.js';

/** A store over the mock, opened, with the overlays drawn -- the sheets live there. */
async function opened() {
    const backend = new Backend(new MockTransport({ autoScript: false }), { timeoutMs: 2000 });
    await backend.start();
    const store = new Store(backend);
    await store.begin();
    const overlays = document.createElement('aim-overlays') as AimOverlays;
    overlays.store = store;
    document.body.replaceChildren(overlays);
    await overlays.updateComplete;
    return { backend, store, overlays };
}

/** The element a sheet kind drew, rendered. */
async function sheet<T extends HTMLElement>(overlays: AimOverlays, tag: string): Promise<T> {
    await overlays.updateComplete;
    const el = overlays.shadowRoot!.querySelector(tag) as T & { updateComplete: Promise<unknown> };
    await el.updateComplete;
    return el;
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('the preferences sheet', () => {
    afterEach(() => followSystem());

    it('opens from the app menu, and each option writes its setting at once', async () => {
        const { backend, store, overlays } = await opened();
        await wait(30);
        menuItems('app', {}, store).find((i) => i.label === 'Preferences…')!.run();
        const el = await sheet<HTMLElement & { updateComplete: Promise<unknown> }>(overlays, 'aim-preferences');
        const root = el.shadowRoot!;
        const checked = (group: string) =>
            root.querySelector(`[data-group="${group}"] [aria-checked="true"]`)?.getAttribute('data-value');
        expect(checked('autofetch')).toBe('contacts');
        expect(checked('autofetch-max')).toBe('5242880');
        expect(checked('log-level')).toBe('warning');

        root.querySelector<HTMLButtonElement>('[data-group="autofetch"] [data-value="never"]')!.click();
        root.querySelector<HTMLButtonElement>('[data-group="autofetch-max"] [data-value="0"]')!.click();
        await wait(20);
        await el.updateComplete;
        expect(checked('autofetch')).toBe('never');
        expect(await store.api.settingGet('attachment_autofetch')).toBe('never');
        expect(await store.api.settingGet('attachment_autofetch_max')).toBe('0');

        const avatars = root.querySelector<HTMLInputElement>('.chat-avatars')!;
        expect(avatars.checked).toBe(true);
        avatars.checked = false;
        avatars.dispatchEvent(new Event('change'));
        await wait(20);
        expect(await store.api.settingGet('chat_avatars')).toBe('0');
        await backend.stop();
    });

    it('hides what a browser has no use for: the log file, native loggers; and offers no media backend choice', async () => {
        const { backend, store, overlays } = await opened();
        await wait(30);
        store.ui.open('preferences');
        const el = await sheet<HTMLElement & { updateComplete: Promise<unknown> }>(overlays, 'aim-preferences');
        await wait(30);
        await el.updateComplete;
        const root = el.shadowRoot!;
        expect(root.querySelector('.log-to-file')).toBeFalsy();
        // The mock's getnativelevel errors, which is what says there are none.
        expect(preferences(store).nativeLogs).toBe(false);
        expect(root.querySelector('.log-native')).toBeFalsy();
        // happy-dom has no RTCPeerConnection, so the mock says `native`.
        expect(store.state.mediaEngine).toBe('native');
        expect(root.querySelector('.calls')).toBeTruthy();
        // Not a choice: the shell is built for libwebrtc (ROBOTS.md §10.80).
        expect(root.querySelector('.media-fixed')?.textContent).toContain('libwebrtc');
        expect(root.querySelector('.media-running')).toBeFalsy();
        expect(root.querySelectorAll('.calls .option').length).toBe(0);
        await backend.stop();
    });

    it('picks a palette by hand, and back to the system', async () => {
        const { backend, store, overlays } = await opened();
        store.ui.open('preferences');
        const el = await sheet<HTMLElement & { updateComplete: Promise<unknown> }>(overlays, 'aim-preferences');
        const root = el.shadowRoot!;
        expect(root.querySelectorAll('.chip')).toHaveLength(10);
        expect(root.querySelector('.chip[data-palette="system"]')?.getAttribute('aria-checked')).toBe('true');
        root.querySelector<HTMLButtonElement>('.chip[data-palette="plum"]')!.click();
        await el.updateComplete;
        expect(document.documentElement.dataset.theme).toBe('plum');
        expect(followsSystem()).toBe(false);
        expect(root.querySelector('.chip[data-palette="plum"]')?.getAttribute('aria-checked')).toBe('true');
        // Each chip is drawn in its own palette.
        expect(root.querySelector('.chip[data-palette="duck"]')?.getAttribute('data-theme')).toBe('duck');
        root.querySelector<HTMLButtonElement>('.chip[data-palette="system"]')!.click();
        expect(followsSystem()).toBe(true);
        await backend.stop();
    });

    it('asks before requesting encryption, and offers to cancel it once pending', async () => {
        const { backend, store, overlays } = await opened();
        store.ui.open('preferences');
        const el = await sheet<HTMLElement & { updateComplete: Promise<unknown> }>(overlays, 'aim-preferences');
        const root = el.shadowRoot!;
        const action = () => root.querySelector<HTMLButtonElement>('.storage-action')!;
        expect(action().textContent).toContain('Encrypt local storage');
        action().click();
        const d = store.ui.state.dialog!;
        expect(d.type === 'confirm' && d.text).toContain('no way to recover');
        if (d.type === 'confirm') d.resolve(true);
        await wait(50);
        await el.updateComplete;
        expect(store.state.storageStatus).toBe('pending-encrypt');
        expect(store.state.storageBlocked).toBe(false);
        expect(action().textContent).toContain('Cancel pending encryption');
        action().click();
        await wait(50);
        expect(store.state.storageStatus).toBe('plaintext');
        await backend.stop();
    });
});

describe('Ctrl+T', () => {
    afterEach(() => followSystem());

    it('cycles the palettes in Theme.qml order', async () => {
        const { backend } = await fakeBackend();
        const store = new Store(backend);
        followSystem();
        const from = currentPalette();
        dispatchShortcut(new KeyboardEvent('keydown', { key: 't', ctrlKey: true }), store);
        expect(currentPalette()).not.toBe(from);
        expect(followsSystem()).toBe(false);
    });
});

describe('the list divider', () => {
    it('keeps the list between 220px and half the window', () => {
        expect(clampListWidth(100, 1200)).toBe(220);
        expect(clampListWidth(400, 1200)).toBe(400);
        expect(clampListWidth(900, 1200)).toBe(600);
    });
});
