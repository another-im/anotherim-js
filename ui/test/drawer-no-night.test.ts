// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AimAppShell } from '../src/views/app-shell.js';
import { flush } from './fake-transport.js';
import { openDrawer } from './drawer-helper.js';
import { chatRow, seededStore } from './seeded-store.js';

/*
 * The drawer has no Night mode any more (the owner, 2026-12-14: the side
 * menu did not fit a Pixel); the theme is Settings → Appearance's alone,
 * and a window's old override (`anotherim.theme.windows`) is ignored. Its
 * entries are the row primitive's compact rows.
 */

const ACC = 'ann@another.im';

async function fresh() {
    vi.resetModules();
    // Day by the system.
    vi.stubGlobal('matchMedia', (q: string) => ({ matches: q.includes('light'), media: q, addEventListener() {}, removeEventListener() {} }));
    return import('../src/state/theme.js');
}

afterEach(() => {
    vi.unstubAllGlobals();
    localStorage.clear();
});

describe('the theme without the drawer’s Night mode', () => {
    it('ignores a window override kept by an older version', async () => {
        localStorage.setItem('anotherim.theme.windows', JSON.stringify({ main: 'night' }));
        const theme = await fresh();
        theme.applyTheme();
        expect(theme.currentTheme()).toBe('day');
        expect(document.documentElement.dataset.theme).toBe('day');
        theme.chooseTheme('night');
        expect(theme.currentTheme()).toBe('night');
    });
});

describe('the drawer', () => {
    it('has no Night mode row, and its entries are compact rows', async () => {
        const { store } = await seededStore({ [ACC]: [chatRow({ jid: 'reed@example.net', name: 'Reed' })] });
        const shell = new AimAppShell();
        shell.store = store;
        document.body.replaceChildren(shell);
        await shell.updateComplete;
        await flush();
        const drawer = await openDrawer(shell);
        const root = drawer.shadowRoot!;
        expect(root.querySelector('.row.night, svg[data-icon=moon]')).toBeNull();
        expect(root.textContent).not.toContain('Night mode');
        const rows = [...root.querySelectorAll<HTMLButtonElement>('.items button.row')];
        expect(rows.length).toBeGreaterThan(10);
        expect(rows.every((r) => r.classList.contains('compact'))).toBe(true);
        expect([...root.querySelectorAll('.items li')].at(-1)!.textContent!.trim()).toBe('Settings');
    });
});
