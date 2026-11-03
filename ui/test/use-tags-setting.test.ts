// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { Store } from '../src/state/store.js';
import { DEFAULTS, USE_TAGS, useTags } from '../src/state/preferences.js';
import { sectionId } from '../src/views/preferences.js';
import '../src/views/overlays.js';
import type { AimOverlays } from '../src/views/overlays.js';
import { WAIT } from './timing.js';

/*
 * "Use tags" in Settings' Appearance (the user, 2026-11-03: "Remove "tag"
 * button - add "Use tags" to Appearance in Settings"): the profile's
 * `use_tags`, on by default.
 */

afterEach(() => {
    document.body.replaceChildren();
});

describe('Use tags', () => {
    it('is on by default, off only at 0', () => {
        expect(DEFAULTS[USE_TAGS]).toBe('1');
        expect(useTags(null)).toBe(true);
    });

    it('is a switch in Appearance that writes use_tags', async () => {
        const backend = new Backend(new MockTransport({ autoScript: false }), { timeoutMs: 2000 });
        await backend.start();
        const store = new Store(backend);
        await store.begin();
        const overlays = document.createElement('aim-overlays') as AimOverlays;
        overlays.store = store;
        document.body.replaceChildren(overlays);
        await overlays.updateComplete;
        store.ui.open('preferences');
        await overlays.updateComplete;
        const el = overlays.shadowRoot!.querySelector('aim-preferences') as HTMLElement & { updateComplete: Promise<unknown> };
        await el.updateComplete;
        const root = el.shadowRoot!;
        root.querySelector<HTMLButtonElement>(`.category[data-section="${sectionId('appearance')}"]`)!.click();
        await el.updateComplete;
        const sw = () => root.querySelector<HTMLButtonElement>('.appearance button.switch.use-tags')!;
        await vi.waitFor(() => expect(sw()).toBeTruthy(), WAIT);
        expect(sw().getAttribute('aria-label')).toBe('Use tags');
        expect(sw().getAttribute('aria-checked')).toBe('true');
        expect(sw().closest('.row')!.textContent).toContain('Tags as tabs over the chat list.');
        sw().click();
        await vi.waitFor(async () => {
            await el.updateComplete;
            expect(await store.api.settingGet(USE_TAGS)).toBe('0');
            expect(useTags(store)).toBe(false);
            expect(sw().getAttribute('aria-checked')).toBe('false');
        }, WAIT);
        sw().click();
        await vi.waitFor(async () => {
            await el.updateComplete;
            expect(await store.api.settingGet(USE_TAGS)).toBe('1');
            expect(sw().getAttribute('aria-checked')).toBe('true');
        }, WAIT);
    });
});
