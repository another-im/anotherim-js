// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AimAppShell } from '../src/views/app-shell.js';
import { keptColumnWidth } from '../src/state/sizes.js';
import { flush } from './fake-transport.js';
import { openDrawer } from './drawer-helper.js';
import { chatRow, seededStore } from './seeded-store.js';

/*
 * The drawer's inner edge on a desk (views/drawer.ts): it drags the drawer
 * wider, the width kept as `drawer` (state/sizes.ts), and a double-click
 * gives the list's width back; at phone width there is no edge.
 */

const ACC = 'ann@another.im';

function width(narrow: boolean) {
    vi.stubGlobal('matchMedia', (q: string) => ({ matches: narrow && q.includes('720'), media: q, addEventListener() {}, removeEventListener() {} }));
    vi.stubGlobal('innerWidth', narrow ? 360 : 1280);
}

async function drawer() {
    const { store } = await seededStore({ [ACC]: [chatRow({ jid: 'reed@example.net', name: 'Reed' })] });
    const shell = new AimAppShell();
    shell.store = store;
    document.body.replaceChildren(shell);
    await shell.updateComplete;
    await flush();
    return openDrawer(shell);
}

afterEach(() => {
    document.body.replaceChildren();
    localStorage.clear();
    vi.unstubAllGlobals();
});

describe('the drawer on a desk', () => {
    it('widens by its edge, kept, and goes back to its own width on a double-click', async () => {
        width(false);
        localStorage.setItem('anotherim.columnWidths', '{"drawer":300}');
        const d = await drawer();
        const edge = d.shadowRoot!.querySelector('aim-column-divider')!;
        expect(edge.grows).toBe('right');
        expect(edge.width).toBe(300);
        expect(d.style.getPropertyValue('--drawer-width')).toBe('300px');
        edge.dispatchEvent(new CustomEvent('resize-column', { detail: { width: 420 }, bubbles: true, composed: true }));
        await d.updateComplete;
        expect(d.style.getPropertyValue('--drawer-width')).toBe('420px');
        expect(keptColumnWidth('drawer')).toBe(420);
        edge.dispatchEvent(new CustomEvent('reset-column', { bubbles: true, composed: true }));
        await d.updateComplete;
        expect(keptColumnWidth('drawer')).toBe(0);
        // happy-dom lays nothing out: with no width measured, no edge is drawn and none is set.
        expect(d.style.getPropertyValue('--drawer-width')).toBe('');
    });

    it('has no edge at phone width', async () => {
        width(true);
        localStorage.setItem('anotherim.columnWidths', '{"drawer":300}');
        const d = await drawer();
        expect(d.shadowRoot!.querySelector('aim-column-divider')).toBeNull();
        expect(d.style.getPropertyValue('--drawer-width')).toBe('');
    });
});
