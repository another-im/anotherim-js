// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { Store } from '../src/state/store.js';
import {
    captureInstallPrompt,
    installPrompt,
    resetInstallPrompt,
    type BeforeInstallPromptEvent,
    type InstallHost,
} from '../src/state/install.js';
import { menuItems } from '../src/views/menus.js';
import '../src/views/overlays.js';
import '../src/views/preferences.js';
import type { AimOverlays } from '../src/views/overlays.js';

/*
 * "Install app" (state/install.ts; the user: "please serve our app as PWA
 * too"): offered only once the browser fires `beforeinstallprompt`, which is
 * caught and kept; gone after `appinstalled` or when the page runs as the
 * installed app; never in the Tauri shells.
 */

/** A window of our own: its events, and a display-mode the test sets. */
function host(opts: { standalone?: boolean; iosStandalone?: boolean } = {}) {
    const target = new EventTarget();
    const mq = Object.assign(new EventTarget(), { matches: !!opts.standalone, media: '(display-mode: standalone)' });
    const h = {
        addEventListener: target.addEventListener.bind(target),
        matchMedia: () => mq as unknown as MediaQueryList,
        navigator: opts.iosStandalone ? { standalone: true } : {},
        dispatchEvent: target.dispatchEvent.bind(target),
        mq,
    };
    return h as typeof h & InstallHost;
}

/** A synthetic `beforeinstallprompt`, answering `outcome`. */
function offer(outcome: 'accepted' | 'dismissed' = 'accepted') {
    const e = new Event('beforeinstallprompt', { cancelable: true }) as BeforeInstallPromptEvent;
    const prompt = vi.fn(async () => undefined);
    Object.assign(e, { prompt, userChoice: Promise.resolve({ outcome, platform: 'web' }) });
    return { e, prompt };
}

const install = (store: Store) => menuItems('settings', {}, store).find((i) => i.label === 'Install app');

async function opened() {
    const backend = new Backend(new MockTransport({ autoScript: false }), { timeoutMs: 2000 });
    await backend.start();
    const store = new Store(backend);
    await store.begin();
    const overlays = document.createElement('aim-overlays') as AimOverlays;
    overlays.store = store;
    document.body.replaceChildren(overlays);
    await overlays.updateComplete;
    return { store, overlays };
}

async function preferencesRoot(store: Store, overlays: AimOverlays) {
    // Install app sits at the foot of the categories, over the version lines (2026-11-01).
    store.ui.open('preferences');
    await overlays.updateComplete;
    const el = overlays.shadowRoot!.querySelector('aim-preferences') as HTMLElement & { updateComplete: Promise<unknown> };
    await el.updateComplete;
    return el;
}

describe('the install prompt', () => {
    afterEach(() => resetInstallPrompt());

    it('is not offered until the browser fires beforeinstallprompt, and is kept, its infobar prevented', () => {
        const h = host();
        const p = captureInstallPrompt(h, {})!;
        expect(p.available).toBe(false);
        const { e } = offer();
        h.dispatchEvent(e);
        expect(e.defaultPrevented).toBe(true);
        expect(p.available).toBe(true);
        expect(installPrompt()).toBe(p);
    });

    it('calls prompt() and answers with the choice; the event is spent either way', async () => {
        const h = host();
        const p = captureInstallPrompt(h, {})!;
        const told = vi.fn();
        p.subscribe(told);
        const { e, prompt } = offer('dismissed');
        h.dispatchEvent(e);
        expect(await p.install()).toBe('dismissed');
        expect(prompt).toHaveBeenCalledOnce();
        expect(p.available).toBe(false);
        expect(told).toHaveBeenCalled();
        expect(await p.install()).toBe('unavailable');
        expect(prompt).toHaveBeenCalledOnce();
        // Offered again only when the browser offers again.
        const again = offer('accepted');
        h.dispatchEvent(again.e);
        expect(await p.install()).toBe('accepted');
        expect(again.prompt).toHaveBeenCalledOnce();
    });

    it('is gone after appinstalled', () => {
        const h = host();
        const p = captureInstallPrompt(h, {})!;
        h.dispatchEvent(offer().e);
        expect(p.available).toBe(true);
        h.dispatchEvent(new Event('appinstalled'));
        expect(p.available).toBe(false);
        // A later offer from the same page load does not bring it back.
        h.dispatchEvent(offer().e);
        expect(p.available).toBe(false);
    });

    it('is never offered when running as the installed app', () => {
        const h = host({ standalone: true });
        const p = captureInstallPrompt(h, {})!;
        h.dispatchEvent(offer().e);
        expect(p.available).toBe(false);
        resetInstallPrompt();
        const ios = host({ iosStandalone: true });
        const q = captureInstallPrompt(ios, {})!;
        ios.dispatchEvent(offer().e);
        expect(q.available).toBe(false);
    });

    it('goes when the display mode turns standalone', () => {
        const h = host();
        const p = captureInstallPrompt(h, {})!;
        const told = vi.fn();
        p.subscribe(told);
        h.dispatchEvent(offer().e);
        h.mq.matches = true;
        h.mq.dispatchEvent(new Event('change'));
        expect(told).toHaveBeenCalledTimes(2);
        expect(p.available).toBe(false);
    });

    it('listens to nothing in the Tauri shell, so nothing is ever offered there', () => {
        const h = host();
        const add = vi.spyOn(h, 'addEventListener');
        expect(captureInstallPrompt(h, { __TAURI_INTERNALS__: {} })).toBeNull();
        expect(add).not.toHaveBeenCalled();
        const { e } = offer();
        h.dispatchEvent(e);
        expect(e.defaultPrevented).toBe(false);
        expect(installPrompt()).toBeNull();
    });
});

describe('"Install app" in the app menu and at the foot of the settings list', () => {
    afterEach(() => resetInstallPrompt());

    it('is hidden by default, shown after beforeinstallprompt, prompts on click, hidden after appinstalled', async () => {
        const h = host();
        captureInstallPrompt(h, {});
        const { store, overlays } = await opened();
        const el = await preferencesRoot(store, overlays);
        const row = () => el.shadowRoot!.querySelector<HTMLButtonElement>('.card.install .install-app');
        expect(install(store)).toBeUndefined();
        expect(row()).toBeNull();

        const { e, prompt } = offer();
        h.dispatchEvent(e);
        await el.updateComplete;
        expect(install(store)).toBeDefined();
        expect(row()).not.toBeNull();
        expect(row()!.textContent).toContain('Install app');
        // Last at the foot: the version lines are Expert settings' since 2026-11-04.
        expect(row()!.closest('.card')!.nextElementSibling).toBeNull();

        row()!.click();
        await el.updateComplete;
        expect(prompt).toHaveBeenCalledOnce();
        expect(row()).toBeNull();

        h.dispatchEvent(offer().e);
        await el.updateComplete;
        expect(row()).not.toBeNull();
        install(store)!.run();
        h.dispatchEvent(new Event('appinstalled'));
        await el.updateComplete;
        expect(row()).toBeNull();
        expect(install(store)).toBeUndefined();
    });

    it('is not drawn in standalone mode', async () => {
        const h = host({ standalone: true });
        captureInstallPrompt(h, {});
        h.dispatchEvent(offer().e);
        const { store, overlays } = await opened();
        const el = await preferencesRoot(store, overlays);
        expect(el.shadowRoot!.querySelector('.install-app')).toBeNull();
        expect(install(store)).toBeUndefined();
    });

    it('is never drawn in the Tauri shell', async () => {
        const h = host();
        captureInstallPrompt(h, { __TAURI_INTERNALS__: {} });
        h.dispatchEvent(offer().e);
        const { store, overlays } = await opened();
        const el = await preferencesRoot(store, overlays);
        expect(el.shadowRoot!.querySelector('.install-app')).toBeNull();
        expect(install(store)).toBeUndefined();
    });
});
