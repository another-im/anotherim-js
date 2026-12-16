// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AimAppShell } from '../src/views/app-shell.js';
import { chooseTheme, followSystem, followsSystem, pickedTheme } from '../src/state/theme.js';
import { flush } from './fake-transport.js';
import { openDrawer } from './drawer-helper.js';
import { chatRow, seededStore } from './seeded-store.js';

/*
 * Night mode in the drawer, right under Settings (the owner, 2026-12-17,
 * back after 2026-12-14): the same theme as Settings → Appearance. On as
 * the theme in force is Night, the system's included; a tap picks Day or
 * Night by hand. Its row is compact like the others. A window's old
 * override (`anotherim.theme.windows`) stays ignored.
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

describe('the theme', () => {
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

describe('the drawer’s Night mode row', () => {
    async function drawerOpen() {
        const { store, transport } = await seededStore({ [ACC]: [chatRow({ jid: 'reed@example.net', name: 'Reed' })] });
        const shell = new AimAppShell();
        shell.store = store;
        document.body.replaceChildren(shell);
        await shell.updateComplete;
        await flush();
        const drawer = await openDrawer(shell);
        return { drawer, transport };
    }

    it('comes right under Settings: a moon, a switch, a compact row like the others', async () => {
        chooseTheme('day');
        const { drawer } = await drawerOpen();
        const root = drawer.shadowRoot!;
        const items = [...root.querySelectorAll('.items li')].map((l) => l.textContent!.trim());
        expect(items.slice(-2)).toEqual(['Settings', 'Night mode']);
        const row = root.querySelector<HTMLButtonElement>('.items button.row.night')!;
        expect(row.getAttribute('role')).toBe('switch');
        expect(row.querySelector('svg[data-icon=moon]')).not.toBeNull();
        expect(row.querySelector('.switch')).not.toBeNull();
        const rows = [...root.querySelectorAll<HTMLButtonElement>('.items button.row')];
        expect(rows.every((r) => r.classList.contains('compact'))).toBe(true);
    });

    it('sets the Settings theme by hand and stays open, sending nothing to the backend', async () => {
        chooseTheme('day');
        const { drawer, transport } = await drawerOpen();
        const row = () => drawer.shadowRoot!.querySelector<HTMLButtonElement>('.items button.row.night')!;
        expect(row().getAttribute('aria-checked')).toBe('false');
        const before = transport.sent.length;
        row().click();
        await drawer.updateComplete;
        expect(document.documentElement.dataset.theme).toBe('night');
        expect(pickedTheme()).toBe('night');
        expect(followsSystem()).toBe(false);
        expect(row().getAttribute('aria-checked')).toBe('true');
        expect(drawer.isConnected).toBe(true);
        expect(transport.sent.slice(before).filter(([m]) => m === 'setting' || m === 'sync')).toEqual([]);
        row().click();
        await drawer.updateComplete;
        expect(pickedTheme()).toBe('day');
        expect(row().getAttribute('aria-checked')).toBe('false');
    });

    it('shows the system’s theme while following it, and a tap picks the other one by hand', async () => {
        vi.stubGlobal('matchMedia', (q: string) => ({ matches: q.includes('dark'), media: q, addEventListener() {}, removeEventListener() {} }));
        followSystem();
        const { drawer } = await drawerOpen();
        const row = () => drawer.shadowRoot!.querySelector<HTMLButtonElement>('.items button.row.night')!;
        expect(followsSystem()).toBe(true);
        expect(row().getAttribute('aria-checked')).toBe(document.documentElement.dataset.theme === 'night' ? 'true' : 'false');
        const was = document.documentElement.dataset.theme;
        row().click();
        await drawer.updateComplete;
        expect(followsSystem()).toBe(false);
        expect(document.documentElement.dataset.theme).not.toBe(was);
        expect(pickedTheme()).toBe(document.documentElement.dataset.theme);
    });
});
