// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { Store } from '../src/state/store.js';
import { forgetTheme } from '../src/state/theme.js';
import '../src/views/features.js';
import '../src/views/overlays.js';
import type { AimOverlays } from '../src/views/overlays.js';

/*
 * Settings' GIF autoplay row (issue #251, K170): its line "Off, a GIF
 * waits for a tap" is true only while the switch is off, so it is shown
 * only then.
 */
describe('the GIF autoplay row', () => {
    afterEach(() => {
        forgetTheme();
        document.body.replaceChildren();
    });

    const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

    it('says a GIF waits for a tap while off, and nothing of the kind once on', async () => {
        const backend = new Backend(new MockTransport({ autoScript: false }), { timeoutMs: 2000 });
        await backend.start();
        const store = new Store(backend);
        await store.begin();
        const overlays = document.createElement('aim-overlays') as AimOverlays;
        overlays.store = store;
        document.body.replaceChildren(overlays);
        await overlays.updateComplete;
        await wait(30);
        store.ui.open('preferences', { section: 'appearance' });
        await overlays.updateComplete;
        const el = overlays.shadowRoot!.querySelector('aim-preferences') as HTMLElement & { updateComplete: Promise<unknown> };
        await el.updateComplete;
        await wait(30);
        await el.updateComplete;
        const root = el.shadowRoot!;
        const toggle = () => root.querySelector<HTMLButtonElement>('.gif-autoplay')!;
        const sub = () => toggle().closest('.row')!.querySelector('.sub')?.textContent ?? null;
        expect(toggle().getAttribute('aria-checked')).toBe('false');
        expect(sub()).toBe('Off, a GIF waits for a tap');
        toggle().click();
        await wait(20);
        await el.updateComplete;
        expect(toggle().getAttribute('aria-checked')).toBe('true');
        expect(sub()).toBeNull();
        await backend.stop();
    });
});
