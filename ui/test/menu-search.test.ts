// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { Store } from '../src/state/store.js';
import type { MenuItem } from '../src/state/ui.js';
import '../src/views/features.js';
import '../src/views/overlays.js';
import type { AimOverlays } from '../src/views/overlays.js';

/*
 * A menu's search field and its keeping above where it opened upwards from
 * (MenuSpec.search, MenuSpec.keepAbove): asked for by Send as with many
 * accounts (the user, 2026-11-30); no other menu has them.
 */

afterEach(() => document.body.replaceChildren());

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

const NAMES = ['ann', 'test', 'lapacho', 'bmt', 'work', 'home', 'alt', 'old', 'news', 'dev', 'qa', 'spare'];

function items(picked: string[]): MenuItem[] {
    return NAMES.map((n) => ({ label: n, subtitle: `${n}@example.org`, run: () => picked.push(n) }));
}

/** The magnifier at the title's end tapped: the field comes, with the focus. */
async function openSearch(o: AimOverlays): Promise<HTMLInputElement> {
    expect(o.shadowRoot!.querySelector('input.menu-search')).toBeNull();
    o.shadowRoot!.querySelector<HTMLButtonElement>('.menu-title button.find')!.click();
    await o.updateComplete;
    await new Promise((r) => setTimeout(r, 0));
    return o.shadowRoot!.querySelector<HTMLInputElement>('input.menu-search')!;
}

const shown = (o: AimOverlays) => [...o.shadowRoot!.querySelectorAll<HTMLButtonElement>('.menu button.item:not([hidden])')].map((b) => b.querySelector('.label')?.textContent?.trim() ?? b.textContent!.trim());

describe("a menu's search field", () => {
    it('filters the items by label or subtitle as typed, says when none is left, and Enter picks the first left', async () => {
        const { backend, store, overlays } = await opened();
        const picked: string[] = [];
        store.ui.menu({ x: 10, y: 400, up: true, search: 'Find an account', title: 'Send as', items: items(picked) });
        await overlays.updateComplete;
        const root = overlays.shadowRoot!;
        // Shut by default: a magnifier at the title's end (the user, 2026-11-30).
        expect(root.querySelector('.menu-title button.find')!.getAttribute('aria-label')).toBe('Find an account');
        const field = await openSearch(overlays);
        expect(field.placeholder).toBe('Find an account');
        expect(root.activeElement).toBe(field);
        expect(shown(overlays)).toHaveLength(12);
        const type = async (q: string) => {
            field.value = q;
            field.dispatchEvent(new Event('input'));
            await overlays.updateComplete;
        };
        await type('LAP');
        expect(shown(overlays)).toHaveLength(1);
        expect(shown(overlays)[0]).toMatch(/^lapacho/);
        // The subtitle counts too.
        await type('qa@');
        expect(shown(overlays)).toHaveLength(1);
        await type('zzz');
        expect(shown(overlays)).toEqual([]);
        expect(root.querySelector('.menu-empty')!.textContent).toBe('Nothing matches.');
        await type('bm');
        // Letters typed in the field stay the field's (no jump to an item); Enter picks the first left.
        field.dispatchEvent(new KeyboardEvent('keydown', { key: 'b', bubbles: true, composed: true }));
        field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, composed: true, cancelable: true }));
        expect(picked).toEqual(['bmt']);
        await backend.stop();
    });

    it('starts empty with each new menu, and a menu without one has none', async () => {
        const { backend, store, overlays } = await opened();
        store.ui.menu({ x: 10, y: 400, title: 'Send as', search: 'Find an account', items: items([]) });
        await overlays.updateComplete;
        const field = await openSearch(overlays);
        field.value = 'lap';
        field.dispatchEvent(new Event('input'));
        await overlays.updateComplete;
        store.ui.menu({ x: 10, y: 400, title: 'Send as', search: 'Find an account', items: items([]) });
        await overlays.updateComplete;
        // A new menu: the field shut and empty, every item back.
        expect(shown(overlays)).toHaveLength(12);
        expect((await openSearch(overlays)).value).toBe('');
        store.ui.menu({ x: 10, y: 400, items: items([]) });
        await overlays.updateComplete;
        expect(overlays.shadowRoot!.querySelector('input.menu-search')).toBeNull();
        expect(overlays.shadowRoot!.querySelector('button.find')).toBeNull();
        await backend.stop();
    });

    it('Escape in the field shuts it and brings every item back, the menu staying up', async () => {
        const { backend, store, overlays } = await opened();
        store.ui.menu({ x: 10, y: 400, title: 'Send as', search: 'Find an account', items: items([]) });
        await overlays.updateComplete;
        const field = await openSearch(overlays);
        field.value = 'lap';
        field.dispatchEvent(new Event('input'));
        await overlays.updateComplete;
        expect(shown(overlays)).toHaveLength(1);
        field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, composed: true, cancelable: true }));
        await overlays.updateComplete;
        expect(store.ui.state.menu).not.toBeNull();
        expect(overlays.shadowRoot!.querySelector('input.menu-search')).toBeNull();
        expect(shown(overlays)).toHaveLength(12);
        await backend.stop();
    });
});

describe('a menu kept above where it opened upwards from', () => {
    it('is no taller than the room above the point; any other menu keeps the window\'s height', async () => {
        const { backend, store, overlays } = await opened();
        store.ui.menu({ x: 10, y: 300, up: true, keepAbove: true, items: items([]) });
        await overlays.updateComplete;
        await new Promise((r) => setTimeout(r, 0));
        const menu = () => overlays.shadowRoot!.querySelector<HTMLElement>('.menu')!;
        expect(menu().style.maxHeight).toBe('292px');
        store.ui.menu({ x: 10, y: 300, up: true, items: items([]) });
        await overlays.updateComplete;
        await new Promise((r) => setTimeout(r, 0));
        expect(menu().style.maxHeight).toBe('');
        await backend.stop();
    });
});
