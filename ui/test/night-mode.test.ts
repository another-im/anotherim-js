// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AimAppShell } from '../src/views/app-shell.js';
import { chooseTheme, setNightMode } from '../src/state/theme.js';
import { flush } from './fake-transport.js';
import { openDrawer } from './drawer-helper.js';
import { chatRow, seededStore } from './seeded-store.js';

/*
 * Night mode in the drawer (the owner, 2026-12-12, Telegram's): a quick
 * switch of this window's theme, kept on this device per window
 * (state/theme.ts `setNightMode`), never a synced setting.
 */

const KEY = 'anotherim.theme.windows';
const ACC = 'ann@another.im';

async function fresh(search = '') {
    vi.resetModules();
    vi.stubGlobal('location', { ...location, search });
    // Day by the system, so Night is an override.
    vi.stubGlobal('matchMedia', (q: string) => ({ matches: q.includes('light'), media: q, addEventListener() {}, removeEventListener() {} }));
    return import('../src/state/theme.js');
}

afterEach(() => {
    vi.unstubAllGlobals();
    localStorage.clear();
});

describe("a window's Night mode", () => {
    it('knows each window by what the app already keys windows by: main, an undocked record, a New window', async () => {
        expect((await fresh('')).themeWindowId()).toBe('main');
        expect((await fresh('?window=3&acc=ann%40another.im&view=w1')).themeWindowId()).toBe('view:w1');
        expect((await fresh('?window=4&acc=ann%40another.im')).themeWindowId()).toBe('window:4');
    });

    it('overrides the Settings theme for this window alone, kept in this device storage only', async () => {
        const theme = await fresh();
        expect(theme.currentTheme()).toBe('day');
        theme.setNightMode(true);
        expect(theme.currentTheme()).toBe('night');
        expect(document.documentElement.dataset.theme).toBe('night');
        expect(JSON.parse(localStorage.getItem(KEY)!)).toEqual({ main: 'night' });
        // The Settings pick is untouched: Settings still shows the global choice.
        expect(theme.followsSystem()).toBe(true);
        expect(theme.pickedTheme()).toBe('day');
        expect(localStorage.getItem('anotherim.theme')).toBeNull();
    });

    it('lets two windows differ, each remembering its own', async () => {
        const theme = await fresh();
        theme.useThemeWindow('main');
        theme.setNightMode(true);
        theme.useThemeWindow('view:w1');
        expect(theme.currentTheme()).toBe('day');
        theme.chooseTheme('night');
        theme.setNightMode(false);
        expect(theme.currentTheme()).toBe('day');
        expect(JSON.parse(localStorage.getItem(KEY)!)).toEqual({ main: 'night', 'view:w1': 'day' });
        // The main window, read again from storage (another window of this device).
        const again = await fresh();
        expect(again.windowTheme()).toBe('night');
        again.useThemeWindow('view:w1');
        expect(again.currentTheme()).toBe('day');
    });

    it('clears the override when switched back to what the window would show anyway, and on a pick in Settings', async () => {
        const theme = await fresh();
        theme.setNightMode(true);
        theme.setNightMode(false);
        expect(theme.windowTheme()).toBeNull();
        expect(localStorage.getItem(KEY)).toBeNull();
        theme.setNightMode(true);
        theme.chooseTheme('day');
        expect(theme.windowTheme()).toBeNull();
        expect(theme.currentTheme()).toBe('day');
    });

    it('stands over a workspace in front with a theme of its own', async () => {
        const theme = await fresh();
        theme.setThemeOverride('night');
        expect(theme.currentTheme()).toBe('night');
        theme.setNightMode(false);
        expect(theme.currentTheme()).toBe('day');
        theme.setNightMode(true);
        // Night is what the workspace says: no override is kept.
        expect(theme.windowTheme()).toBeNull();
        theme.setThemeOverride(null);
    });
});

describe('the drawer’s Night mode row', () => {
    it('is the last row, a moon and a switch, flips this window and stays open, sending nothing to the backend', async () => {
        // The theme module the drawer imported, not a fresh one.
        chooseTheme('day');
        const { store, transport } = await seededStore({ [ACC]: [chatRow({ jid: 'reed@example.net', name: 'Reed' })] });
        const shell = new AimAppShell();
        shell.store = store;
        document.body.replaceChildren(shell);
        await shell.updateComplete;
        await flush();
        const drawer = await openDrawer(shell);
        const root = drawer.shadowRoot!;
        const row = () => root.querySelector<HTMLButtonElement>('.items button.row.night')!;
        expect([...root.querySelectorAll('.items li')].at(-1)!.contains(row())).toBe(true);
        expect(row().getAttribute('role')).toBe('switch');
        expect(row().querySelector('svg[data-icon=moon]')).not.toBeNull();
        expect(row().textContent!.trim()).toBe('Night mode');
        expect(row().getAttribute('aria-checked')).toBe('false');
        const before = transport.sent.length;
        row().click();
        await drawer.updateComplete;
        expect(document.documentElement.dataset.theme).toBe('night');
        expect(row().getAttribute('aria-checked')).toBe('true');
        expect(drawer.isConnected).toBe(true);
        // Local only: nothing for the account's settings, nothing synced.
        expect(transport.sent.slice(before).filter(([m]) => m === 'setting' || m === 'sync')).toEqual([]);
        setNightMode(false);
        await drawer.updateComplete;
        expect(row().getAttribute('aria-checked')).toBe('false');
    });
});
